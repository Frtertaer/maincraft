import { stepStale } from "./stepctl.js";
import { act, bump, getAct } from "./runstate.js";
import { frameHasEye, columnScan } from "./insurance.js";
import pkgPathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";

const { goals, Movements } = pkgPathfinder;

// While a container window is open the server addresses slot updates to it,
// not window 0 — bot.inventory drifts (crafted items look missing). The open
// window's inventory range is the fresh view.
function invItems(bot) {
  const win = bot.currentWindow;
  // the cursor-held item lives on window.selectedItem, outside slots — a
  // crafted result sits there until its placement confirms, so count it or
  // "did not increase inventory" false-negatives fire on every slow ack
  const cursor = win?.selectedItem ? [win.selectedItem] : (bot.inventory?.selectedItem ? [bot.inventory.selectedItem] : []);
  if (
    win &&
    win !== bot.inventory &&
    typeof win.inventoryStart === "number" &&
    win.inventoryStart < (win.slots?.length || 0)
  ) {
    return win.slots.slice(win.inventoryStart).filter(Boolean).concat(cursor);
  }
  return bot.inventory.items().concat(cursor);
}

// A craft aborted mid-click (timeout, thrown error) strands ingredients in
// the grid slots and on the cursor — invisible to findInventoryItem and to
// every later craft. Drag every grid slot and the cursor item back into the
// inventory range before the next attempt.
async function cleanCraftArea(bot) {
  const win = bot.currentWindow || bot.inventory;
  const gridEnd = win === bot.inventory ? 4 : Math.min(9, (win.inventoryStart || 10) - 1);
  for (let s = 1; s <= gridEnd; s += 1) {
    if (win.slots?.[s]) {
      try {
        // mineflayer's clickWindow awaits a server transaction ack — a
        // dropped confirm hangs the whole run, so bound every click
        await raceCraftAbort(bot, withTimeout(bot.clickWindow(s, 0, 1), 6000, "click timeout")); // shift-click → moves to inventory range
      } catch {
        /* slot already moved */
      }
    }
  }
  // cursor may still hold an item — drop it onto any inventory slot it fits in
  for (let tries = 0; tries < 4 && win.selectedItem; tries += 1) {
    const empty = win.firstEmptyInventorySlot?.() ?? win.slots.findIndex((s, i) => !s && i >= (win.inventoryStart || 0));
    const target = empty >= 0 ? empty : win.slots.findIndex((s, i) => s && i >= (win.inventoryStart || 0) && s.type === win.selectedItem.type && s.count < 64);
    if (target < 0) break;
    try {
      await raceCraftAbort(bot, withTimeout(bot.simpleClick.leftMouse(target), 6000, "click timeout"));
    } catch {
      break;
    }
  }
}

function craftAbortError(bot) {
  const until = Number(bot?._netherCraftAbortUntil || 0);
  if (!Number.isFinite(until) || until <= Date.now()) return null;
  return new Error(`craft aborted: ${bot?._netherCraftAbortReason || "combat"}`);
}

function throwIfCraftAborted(bot) {
  const err = craftAbortError(bot);
  if (err) throw err;
}

function raceCraftAbort(bot, promise) {
  if (!promise || typeof promise.then !== "function" || !bot?._netherCraftAbortArmed) return promise;
  let timer = null;
  const abort = new Promise((_, reject) => {
    timer = setInterval(() => {
      const err = craftAbortError(bot);
      if (err) {
        clearInterval(timer);
        reject(err);
      }
    }, 50);
    if (timer.unref) timer.unref();
  });
  return Promise.race([promise, abort]).finally(() => clearInterval(timer));
}

// Zombie-free shaped craft. mineflayer's bot.craft parks forever inside
// waitForWindowUpdate (no timeout) when a grid click is swallowed; an external
// timeout then abandons a pending updateSlot:0 listener that resolves inside
// the NEXT craft's window and corrupts it — the recurring "did not increase"
// desync chain. Here every await is bounded, the window is opened fresh per
// call and closed at the end, and the result slot is verified server-side
// before it is taken.
async function craftDirect(bot, recipe, count, craftingTable) {
  const CLICK_MS = 8000;
  throwIfCraftAborted(bot);
  let win = null;
  try {
    if (recipe.requiresTable) {
      if (!craftingTable) throw new Error("recipe requires craftingTable");
      win = await raceCraftAbort(bot, withTimeout(bot.openBlock(craftingTable), 10000, "open table"));
      if (!win || !String(win.type || "").startsWith("minecraft:crafting")) {
        throw new Error(`non-crafting window: ${win?.type || "none"}`);
      }
      // re-anchor stateId: a stale counter makes the server silently drop
      // every ingredient click — the whole craft then never happens
      if (bot._syncWindow) await withTimeout(bot._syncWindow(win), 6000, "sync table").catch(() => {});
    } else {
      win = bot.inventory;
    }
    const w = recipe.requiresTable ? 3 : 2;
    const slotAt = (x, y) => 1 + x + w * y;
    const pick = async (ing) => {
      throwIfCraftAborted(bot);
      if (
        !win.selectedItem ||
        win.selectedItem.type !== ing.id ||
        (ing.metadata != null && win.selectedItem.metadata !== ing.metadata)
      ) {
        // ingredients stranded in the crafting grid/result slots by an
        // aborted earlier craft count in inventory totals but sit outside
        // findInventoryItem's range — check those cells too before failing
        const src =
          win.findInventoryItem(ing.id, ing.metadata) ||
          win.findItemRange(0, win.inventoryStart, ing.id, ing.metadata);
        if (!src) throw new Error("missing ingredient");
        await raceCraftAbort(bot, withTimeout(bot.clickWindow(src.slot, 0, 0), CLICK_MS, "pick"));
      }
    };
    // place with verification: a stale stateId makes the server silently
    // reject a grid click — the cell stays empty while the cursor keeps the
    // stack, and the whole recipe then fails as an "empty grid". Confirm
    // each cell actually fills; resync + re-pick once when it doesn't.
    const placeAt = async (dest, ing) => {
      for (let t = 0; t < 2; t++) {
        await pick(ing);
        await raceCraftAbort(bot, withTimeout(bot.clickWindow(dest, 1, 0), CLICK_MS, "place"));
        for (let w2 = 0; w2 < 8; w2++) {
          await sleep(120);
          const s = win.slots[dest];
          if (s && (ing.id == null || ing.id === -1 || s.type === ing.id)) return;
        }
        if (bot._syncWindow) await withTimeout(bot._syncWindow(win), 6000, "sync").catch(() => {});
      }
      const got = win.slots[dest]?.name || "air";
      throw new Error(`craft place rejected @${dest} want=${ing.id} got=${got}`);
    };
    for (let rep = 0; rep < count; rep += 1) {
      throwIfCraftAborted(bot);
      if (recipe.inShape) {
        for (let y = 0; y < recipe.inShape.length; y += 1) {
          const row = recipe.inShape[y];
          for (let x = 0; x < row.length; x += 1) {
            const ing = row[x];
            if (!ing || ing.id === -1) continue;
            await placeAt(slotAt(x, y), ing);
          }
        }
      } else if (recipe.ingredients) {
        const free = [];
        for (let y = 0; y < w; y += 1) for (let x = 0; x < w; x += 1) free.push(slotAt(x, y));
        for (const ing of recipe.ingredients) {
          const dest = free.pop();
          if (dest == null) throw new Error("grid full");
          await placeAt(dest, ing);
        }
      }
      // verify the server really produced the result — never click empty air
      for (let t = 0; t < 24 && !win.slots[0]; t += 1) await sleep(150);
      if (!win.slots[0]) throw new Error("craft result slot empty — server rejected the recipe");
      // take the result — but a stale stateId makes the server reject the
      // click and send a full-window correction that restores slots[0].
      // Confirm the item landed in the inventory section, resync+retry once.
      const want = win.slots[0].name;
      const secCount = () =>
        win.slots.slice(win.inventoryStart).reduce((n, s) => n + (s && s.name === want ? s.count : 0), 0) +
        (win.selectedItem?.name === want ? win.selectedItem.count : 0);
      const baseSec = secCount();
      let taken = false;
      for (let tries = 0; tries < 2 && !taken; tries += 1) {
        throwIfCraftAborted(bot);
        await raceCraftAbort(bot, withTimeout(bot.clickWindow(0, 0, 1), CLICK_MS, "result")); // shift-click → inventory
        for (let t = 0; t < 10 && !taken; t += 1) {
          await sleep(130);
          // decide only after ~1 RTT: optimistic slot edits are indistinguishable
          // from a confirmed take until the server's answer lands
          if (t < 4) continue;
          if (secCount() > baseSec) taken = true;                        // item really landed
          else if (win.slots[0]?.name === want) break;                   // preview restored = rejected
        }
        if (!taken && bot._syncWindow) {
          await withTimeout(bot._syncWindow(win), 6000, "sync").catch(() => {});
        }
      }
      if (!taken) {
        const desc = recipe.inShape ? "shape" : "shapeless";
        const grid = win.slots
          .slice(1, 1 + w * w)
          .map((s) => (s ? s.name : null))
          .join("|");
        throw new Error(`craft take rejected: ${want} [${desc}${recipe.requiresTable ? "+table" : ""} grid=${grid}]`);
      }
    }
    if (win.selectedItem) {
      await bot.putSelectedItemRange(win.inventoryStart, win.inventoryEnd, win, null).catch(() => {});
    }
    if (win !== bot.inventory) {
      await bot._syncWindow(win).catch(() => {});
      bot.closeWindow(win);
    }
  } catch (err) {
    try {
      if (win && win !== bot.inventory) bot.closeWindow(win);
    } catch {
      /* already closed */
    }
    throw err;
  }
}

const CONTAINER_BLOCKS = new Set([
  "chest",
  "trapped_chest",
  "barrel",
  "ender_chest",
  "shulker_box",
  "hopper",
  "dispenser",
  "dropper",
]);

const FURNACE_BLOCKS = new Set(["furnace", "blast_furnace", "smoker"]);

const FUEL_CAPACITY = [
  [/lava_bucket$/, 100],
  [/coal_block$/, 80],
  [/dried_kelp_block$/, 20],
  [/blaze_rod$/, 12],
  [/^(coal|charcoal)$/, 8],
  [/(?:_log|_wood|_planks)$/, 1.5],
  [/stick$/, 0.5],
  [/bamboo$/, 0.25],
];

/** Normalize an LLM-provided item/action count without accepting NaN or negatives. */
export function normalizeActionCount(value, defaultValue = 1, max = 64) {
  const n = Number(value ?? defaultValue);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.floor(n), max);
}

/** Mineflayer craft() expects recipe repetitions, not the desired result count. */
export function computeCraftPlan(recipe, requestedCount) {
  const requested = normalizeActionCount(requestedCount, 1, 64);
  if (!requested) return null;
  const outputPerCraft = normalizeActionCount(recipe?.result?.count, 1, 64) || 1;
  const repetitions = Math.ceil(requested / outputPerCraft);
  return {
    requested,
    outputPerCraft,
    repetitions,
    expectedOutput: repetitions * outputPerCraft,
  };
}

/** Pure target selector used by the bounded combat action and unit tests. */
export function selectNearestCombatTarget(entities, origin, options = {}) {
  const wanted = normalizeEntityName(options.name);
  const maxDistance = finiteNumber(options.maxDistance, 16, 2, 64);
  const allowPlayers = options.allowPlayers === true;
  const selfUsername = options.selfUsername;
  let best = null;
  let bestDistance = Infinity;

  for (const entity of Object.values(entities || {})) {
    if (!entity || !entity.position || entity.username === selfUsername) continue;
    const isPlayer = entity.type === "player" || Boolean(entity.username);
    const isMob = entity.type === "mob" || /mob/i.test(String(entity.kind || ""));
    const isAttackableObject = /end(?:er)?_?crystal/i.test(String(entity.name || entity.displayName || ""));
    if ((!isMob && !isAttackableObject && !isPlayer) || (isPlayer && !allowPlayers)) continue;

    const labels = [entity.username, entity.name, entity.displayName].map(normalizeEntityName).filter(Boolean);
    if (wanted && !labels.includes(wanted)) continue;
    if (WATER_CRITTERS.test(labels[0] || "")) continue;
    if (entity.id != null && options.skipIds?.has(entity.id)) continue;
    const distance = distanceBetween(origin, entity.position);
    if (!Number.isFinite(distance) || distance > maxDistance || distance >= bestDistance) continue;
    best = entity;
    bestDistance = distance;
  }
  return best;
}

function normalizeEntityName(value) {
  return String(value || "").trim().toLowerCase().replaceAll(" ", "_");
}

// run 101157 stall: a mob parked in the place target refuses the put with "still air"
export function findBlockingEntity(bot, cellPos) {
  if (!cellPos) return null;
  const cx = Number(cellPos.x) + 0.5;
  const cz = Number(cellPos.z) + 0.5;
  const y = Number(cellPos.y);
  if (![cx, cz, y].every(Number.isFinite)) return null;
  let best = null;
  let bestDist = Infinity;
  for (const e of Object.values(bot.entities || {})) {
    if (!e || e === bot.entity || !e.position || e.isValid === false) continue;
    const dxz = Math.hypot(e.position.x - cx, e.position.z - cz);
    if (dxz > 1.6 || dxz >= bestDist) continue;
    if (e.position.y < y - 1.5 || e.position.y > y + 2.0) continue;
    best = e;
    bestDist = dxz;
  }
  return best;
}

/**
 * Execute one high-level action. Returns { ok, message }.
 */
export async function executeAction(bot, action, mcData) {
  // an orphaned (watchdog-cancelled) step must not keep acting: its own
  // pre-checks (harvest, path) ran before any guarded bot call and kept it
  // fighting the next step over the held item
  if (stepStale(arguments[0])) return { ok: false, message: "step cancelled (watchdog)" };
  if (!action || typeof action !== "object") {
    return { ok: false, message: "empty action" };
  }
  const type = String(action.type || "").toLowerCase();
  // leaf tags for the benchmark time breakdown: long blocking verbs the
  // caller wants named separately from the phase function that issued them
  if (type === "smelt") act("smelt");

  // mineflayer-collectblock swaps in its own bare Movements for the duration
  // of a collect — afterwards every pathfind runs with wrong config. Restore
  // our configured movements whenever that happened (tagged via _ours).
  if (mcData && bot.pathfinder && !bot.pathfinder.movements?._ours) {
    try {
      setupMovements(bot, mcData);
    } catch {
      /* ignore */
    }
  }
  tuneFragile(bot);
  installNetherCliffControlLock(bot);
  installBlazePackMoveGuard(bot);

  // a leaked container/craft window remaps slot numbering — equip/moveSlotItem
  // then silently hit the WRONG slots (e.g. place keeps the pickaxe held and
  // the server refuses every block). Close anything left open before acting.
  if (bot.currentWindow && bot.currentWindow !== bot.inventory) {
    try {
      bot.closeWindow(bot.currentWindow);
      await sleep(120);
    } catch {
      /* already closed */
    }
  }

  try {
    switch (type) {
      case "chat":
      case "say": {
        const text = String(action.text || action.message || "").slice(0, 256);
        if (!text) return { ok: false, message: "chat empty" };
        bot.chat(text);
        return { ok: true, message: `said: ${text}` };
      }

      case "wait": {
        const ms = finiteNumber(action.ms ?? (action.seconds != null ? Number(action.seconds) * 1000 : null), 1000, 200, 15000);
        await sleep(ms);
        return { ok: true, message: `waited ${ms}ms` };
      }

      case "stop": {
        bot.pathfinder.setGoal(null);
        bot.clearControlStates();
        return { ok: true, message: "stopped movement" };
      }

      case "look": {
        if (action.yaw != null && action.pitch != null) {
          await bot.look(Number(action.yaw), Number(action.pitch), true);
        } else if (action.x != null) {
          await bot.lookAt(new Vec3(Number(action.x), Number(action.y), Number(action.z)));
        }
        return { ok: true, message: "looked" };
      }

      case "look_at_player": {
        const name = action.player || action.username || action.name;
        const player = name ? bot.players[name]?.entity : nearestPlayer(bot);
        if (!player) return { ok: false, message: `player not found: ${name || "?"}` };
        await bot.lookAt(player.position.offset(0, player.height ?? 1.6, 0));
        return { ok: true, message: `looking at ${player.username || name}` };
      }

      case "emote": {
        // Social gesture: wave/point/bow → arm swing; sit/crouch → brief sneak.
        const kind = String(action.kind || "wave").toLowerCase();
        const name = action.player || action.username;
        const player = name ? bot.players[name]?.entity : nearestPlayer(bot);
        if (player) {
          try {
            await bot.lookAt(player.position.offset(0, player.height ?? 1.6, 0));
          } catch {
            /* ignore */
          }
        }
        if (kind === "sit" || kind === "crouch" || kind === "sneak") {
          bot.setControlState("sneak", true);
          await sleep(1200);
          bot.setControlState("sneak", false);
        } else if (kind === "jump") {
          bot.setControlState("jump", true);
          await sleep(350);
          bot.setControlState("jump", false);
        } else {
          bot.swingArm("right");
        }
        return { ok: true, message: `emote ${kind}` };
      }

      case "goto":
      case "go": {
        let x = Number(action.x);
        let y = action.y != null ? Number(action.y) : bot.entity.position.y;
        let z = Number(action.z);
        const range = finiteNumber(action.range, 1, 0.5, 16);
        if (![x, y, z].every(Number.isFinite)) return { ok: false, message: "goto needs finite x,y,z" };
        if (!action.allowWet) {
          // the dedup key is the REQUESTED cell — the caller re-issues that,
          // not whatever heading the steer rotated to
          const ask = { x, y, z };
          const steered = steerDryGoal(bot, x, y, z);
          if (!steered) {
            return wetGoalRejected(bot, ask.x, ask.y, ask.z, "wet goal rejected");
          }
          x = steered.x;
          y = steered.y;
          z = steered.z;
          // a dry endpoint can still mean a soaked march — the pond wedge
          // that spun the food trek for 250+ steps had a dry goal 5m away.
          // Sample the route every 5 blocks and refuse to swim blind.
          if (routeWet(bot, x, y, z)) {
            return wetGoalRejected(bot, ask.x, ask.y, ask.z, "wet goal rejected (route)");
          }
        }
        const gotoGoal = new goals.GoalNear(x, y, z, range);
        const controlledSpawnerApproach = action.blazePackControlledSpawnerApproach === true;
        gotoGoal.blazePackControlledSpawnerApproach = controlledSpawnerApproach;
        if (controlledSpawnerApproach) {
          const mePos = bot?.entity?.position;
          const goalD = mePos ? Math.hypot(Number(x) - Number(mePos.x), Number(y) - Number(mePos.y), Number(z) - Number(mePos.z)) : Infinity;
          gotoGoal.blazePackGuardExactStep = action.blazePackGuardExactStep === true || goalD <= 1.9;
          gotoGoal.blazePackGuardContactStep = action.blazePackGuardContactStep === true;
        }
        const w = await goto(bot, gotoGoal, action.timeoutMs ?? 45000, action.netherExploreGuard);
        if (w?.ok === false) return w;
        bot._wetGoalRej = null; // a landed goal clears the repeat-reject streak
        return { ok: true, message: `went near ${Math.round(x)} ${Math.round(y)} ${Math.round(z)}` };
      }

      case "follow": {
        const name = action.player || action.username || action.name;
        const player = name ? bot.players[name]?.entity : nearestPlayer(bot);
        if (!player) return { ok: false, message: `player not found: ${name || "?"}` };
        const dist = Number(action.distance ?? 3);
        const followVeto = cancelBlazePackMove(bot, null, player?.position || null);
        if (followVeto) return { ok: false, reason: "blaze-pack-guard", message: `blaze pack guard b24=${followVeto.b24}` };
        bot.pathfinder.setGoal(new goals.GoalFollow(player, dist), true);
        return { ok: true, message: `following ${player.username || name}` };
      }

      case "come": {
        const name = action.player || action.username || action.name;
        const player = name ? bot.players[name]?.entity : nearestPlayer(bot);
        if (!player) return { ok: false, message: "no player to come to" };
        const p = player.position;
        const w = await goto(bot, new goals.GoalNear(p.x, p.y, p.z, 2), 45000);
        if (w?.ok === false) return w;
        return { ok: true, message: `came to ${player.username || name}` };
      }

      case "dig":
      case "mine": {
        const blockName = action.block || action.name;
        const maxDistance = Number(action.maxDistance ?? 32);
        const timeoutMs = finiteNumber(action.timeoutMs, 20000, 3000, 120000);
        let block = null;
        if (action.x != null) {
          block = bot.blockAt(new Vec3(Number(action.x), Number(action.y), Number(action.z)));
        } else if (blockName) {
          block = bot.findBlock({
            matching: (b) =>
              b &&
              (b.name === blockName || b.name.includes(blockName)) &&
              (!ORE_RE.test(b.name) || !oreBlacklisted(bot, b.position)),
            maxDistance,
          });
        }
        if (!block) return { ok: false, message: `block not found: ${blockName || "coords"}` };
        // a struck-out cell stays dead for 2min — the next scan must move on
        // to fresh ore instead of re-picking the same unreachable cube
        if (ORE_RE.test(block.name) && oreBlacklisted(bot, block.position)) {
          return { ok: false, message: `ore cell blacklisted ${oreCellKey(block.position)}` };
        }
        const isOre = ORE_RE.test(block.name);
        // equip can park forever on a dropped window-transaction ack — bound
        // it; the harvest check below still gates digging with the wrong tool
        await withTimeout(equipBestTool(bot, block), 9000, "equip tool timeout").catch(() => {});
        // equipForBlock is best-effort and left the bot bare-handed on ore
        // (run 154222: the fist still broke the cube, the drop was lost) —
        // on ore, seat the best bag pick that REALLY harvests it
        if (isOre && !block.canHarvest(bot.heldItem?.type ?? null)) {
          const pick = bestHarvestPick(bot, block);
          if (pick) {
            try {
              await withTimeout(bot.equip(pick, "hand"), 6000, "equip pick timeout");
            } catch {
              /* the harvest gate below makes the final call */
            }
          }
        }
        const dist = bot.entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5));
        if (dist > 4.2) {
          try {
            const w = await goto(bot, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 3), Math.min(timeoutMs, 15000));
            if (w?.ok === false) {
              if (isOre) oreStrike(bot, block.position);
              return { ok: false, reason: w.reason, message: `path to dig: ${w.message || w.reason}` };
            }
          } catch (err) {
            if (isOre) oreStrike(bot, block.position);
            return { ok: false, message: `path to dig: ${err.message || err}` };
          }
        }
        block = bot.blockAt(block.position);
        if (!block || block.name === "air") return { ok: false, message: "block gone" };
        // forceDig bypasses the harvest gate for life-or-death tunneling —
        // vanilla still breaks stone bare-handed (slow, no drops), and the
        // starvation-trap escapes dig exactly that kind of hole. A starving
        // bot (food<=5) forces it on every dig so shaftUp/stairwayUp also
        // crack stone by fist — the y=33 pocket's shafts all died to this
        // same gate ("cannot harvest stone with hand").
        const starving = (bot.food ?? 20) <= 5;
        // ...but that hatch is for STONE, never ore: a fist breaks the cube,
        // destroys the drop, and the cell then reads mined-out to every
        // later scan (154222's 4-min diamond loop started exactly like that)
        if (
          ORE_RE.test(block.name) &&
          (action.forceDig || (starving && bot._forceDig)) &&
          !block.canHarvest(bot.heldItem?.type ?? null)
        ) {
          return { ok: false, message: `refusing to fist-mine ${block.name} (needs a real pick)` };
        }
        if (!action.forceDig && !(starving && bot._forceDig) && !block.canHarvest(bot.heldItem?.type ?? null)) {
          return { ok: false, message: `cannot harvest ${block.name} with ${bot.heldItem?.name || "hand"}` };
        }
        const beforeType = block.type;
        try {
          // submerged digging is ~5x slower — a caller budget sized for a dry
          // dig aborts an in-progress underwater one (the flooded-basin dig
          // timeouts all came from this)
          // bare-handed escape digs crack deepslate ~4x slower than a pick —
          // give forceDig (or pickless) digs the stretched budget too
          const noPick = !bot.inventory.items().some((i) => i.name.includes("pickaxe"));
          const digBudget =
            bot.entity.isInWater || action.forceDig || (starving && bot._forceDig) || noPick
              ? Math.min(timeoutMs * 5, 120000)
              : timeoutMs;
          await withTimeout(bot.dig(block), digBudget, `dig ${block.name} timeout`);
        } catch (err) {
          // a timed-out dig leaves mineflayer's blockUpdate listener hanging —
          // stopDigging cancels the abandoned dig and removes it
          try {
            bot.stopDigging();
          } catch {
            /* no dig in flight */
          }
          try {
            bot.pathfinder.setGoal(null);
            bot.clearControlStates();
          } catch {
            /* ignore */
          }
          if (isOre) oreStrike(bot, block.position);
          return { ok: false, message: err.message || String(err) };
        }
        const after = bot.blockAt(block.position);
        if (after?.type === beforeType) {
          if (isOre) oreStrike(bot, block.position);
          return { ok: false, message: `${block.name} was not broken` };
        }
        if (!action.noVacuum) {
          for (const target of dropVacuumTargets(bot, block.position)) {
            try {
              await goto(bot, new goals.GoalNear(target.x, target.y, target.z, 1), 5000);
            } catch {
              /* drop unreachable; leave it */
            }
          }
        }
        return { ok: true, message: `dug ${block.name}` };
      }

      case "collect": {
        const blockName = action.block || action.name;
        const count = normalizeActionCount(action.count, 8, 64);
        const maxDistance = finiteNumber(action.maxDistance, 48, 2, 64);
        const timeoutMs = finiteNumber(action.timeoutMs, 45000, 5000, 180000);
        if (!blockName) return { ok: false, message: "collect needs block name" };
        if (!count) return { ok: false, message: "collect count must be a positive integer" };
        if (!bot.collectBlock) return { ok: false, message: "collectBlock plugin missing" };
        const targets = bot.findBlocks({
          matching: (b) => b && (b.name === blockName || b.name.includes(blockName)),
          maxDistance,
          count: Math.max(count, 24),
        });
        if (!targets.length) return { ok: false, message: `no ${blockName} nearby` };
        const invTypes = [null, ...bot.inventory.items().map((i) => i.type)];
        const canHarvest = (b) => {
          try {
            return invTypes.some((t) => b.canHarvest(t));
          } catch {
            return true;
          }
        };
        const exposed = (b) => {
          for (const [dx, dy, dz] of [
            [1, 0, 0],
            [-1, 0, 0],
            [0, 1, 0],
            [0, -1, 0],
            [0, 0, 1],
            [0, 0, -1],
          ]) {
            const nb = bot.blockAt(b.position.offset(dx, dy, dz));
            if (nb && (nb.boundingBox === "empty" || /air|water|grass|fern|flower|sapling|snow|vine/.test(nb.name))) {
              return true;
            }
          }
          return false;
        };
        // targets that already returned ok with zero gain keep winning the
        // scan — after two misses each is skipped so collect moves to
        // genuinely different blocks instead of ping-ponging the same stump
        const badK = (p) => `${p.x},${p.y},${p.z}`;
        const blocks = targets
          .map((p) => bot.blockAt(p))
          .filter(
            (b) =>
              b &&
              canHarvest(b) &&
              exposed(b) &&
              (bot._badCollect?.get(badK(b.position)) || 0) < 2 &&
              (!ORE_RE.test(b.name) || !oreBlacklisted(bot, b.position)) &&
              (typeof action.filter !== "function" || action.filter(b))
          );
        if (!blocks.length) {
          // every same-name ore target got filtered out (buried, wrong tool,
          // strike-skip) — count the miss on those cells too, or a vein that
          // never becomes reachable burns the in-call _badCollect skip at 2
          // and never reaches the timed blacklist (154222's test vein)
          if (ORE_RE.test(blockName)) {
            for (const p of targets.slice(0, 6)) {
              const b = bot.blockAt(p);
              if (b && ORE_RE.test(b.name)) oreStrike(bot, b.position);
            }
          }
          return { ok: false, message: `no reachable ${blockName} (buried or missing tool)` };
        }
        // belt-and-suspenders: collectBlock runs its own equipForBlock yet
        // still dug the vein bare-handed (154222) — on ore, seat the best
        // bag pick that really harvests a target before handing over control
        const oreTargets = blocks.filter((b) => ORE_RE.test(b.name));
        if (oreTargets.length && !oreTargets.some((b) => canHarvestType(b, bot.heldItem?.type ?? null))) {
          const pick = bestHarvestPick(bot, oreTargets);
          if (pick) {
            try {
              await withTimeout(bot.equip(pick, "hand"), 6000, "equip pick timeout");
            } catch {
              /* the held-item re-check below makes the final call */
            }
          }
          const heldType = bot.heldItem?.type ?? null;
          if (heldType == null || !oreTargets.some((b) => canHarvestType(b, heldType))) {
            return { ok: false, message: `no harvest tool for ${blockName}` };
          }
        }
        // Collect pathfinds internally — mark the window so the combat reflex
        // can't steal the pathfinder to chase (it may still hit/kite/flee).
        bot._phaseMove = true;
        const nameRe = new RegExp(blockName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        // ore drops rarely share the block's name (deepslate_diamond_ore
        // yields a "diamond" item, iron_ore "raw_iron") — count the blocks'
        // drop items too or every productive ore dig reads as a 0-gain miss.
        // Anchored so "diamond" can't match a diamond_pickaxe in the bag.
        const dropRes = [];
        for (const b of blocks) {
          for (const d of b?.drops || []) {
            const id = typeof d === "number" ? d : (d?.item ?? d?.id ?? d?.drop);
            const n = mcData?.items?.[id]?.name || mcData?.itemsById?.[id]?.name;
            if (n) dropRes.push(new RegExp(`^${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
          }
        }
        const countNamed = () =>
          bot.inventory
            .items()
            .filter((i) => nameRe.test(i.name) || dropRes.some((re) => re.test(i.name)))
            .reduce((n, i) => n + i.count, 0);
        const before = countNamed();
        try {
          await withTimeout(bot.collectBlock.collect(blocks), timeoutMs, `collect ${blockName} timeout`);
        } catch (err) {
          // cancel pathfinder so next step is not stuck mid-goal
          try {
            bot.pathfinder.setGoal(null);
            bot.clearControlStates();
          } catch {
            /* ignore */
          }
          return { ok: false, message: err.message || String(err) };
        } finally {
          if (bot._phaseMove === true) bot._phaseMove = null;
        }
        if (countNamed() <= before) {
          bot._badCollect = bot._badCollect || new Map();
          for (const b of blocks.slice(0, 6)) {
            const k = badK(b.position);
            bot._badCollect.set(k, (bot._badCollect.get(k) || 0) + 1);
            if (ORE_RE.test(b.name)) oreStrike(bot, b.position);
          }
          // a dry collect used to report ok — every caller that checked r.ok
          // then logged a fake success (phaseDiamond looped 4min on "got
          // diamond ore" after the fist-broken vein). All audited callers
          // treat !ok as "move on", which is what a 0-gain run really is.
          return { ok: false, message: `collected 0 ${blockName}` };
        }
        return { ok: true, message: `collected ~${blocks.length} ${blockName}` };
      }

      case "craft": {
        throwIfCraftAborted(bot);
        const itemName = action.item || action.name;
        const count = normalizeActionCount(action.count, 1, 64);
        if (!itemName) return { ok: false, message: "craft needs item" };
        if (!count) return { ok: false, message: "craft count must be a positive integer" };
        const item = mcData.itemsByName[itemName];
        if (!item) return { ok: false, message: `unknown item ${itemName}` };

        // Prefer a table within 6 for EVERY recipe — 2x2 crafts work in the
        // 3x3 grid too, and the table gives us the resync-retry path (a
        // reopened window forces the server to resend all slots). Inventory
        // 2x2 is the fallback when no table is in reach.
        let craftingTable =
          typeof bot.findBlock === "function"
            ? bot.findBlock({
                matching: (b) => b && b.name === "crafting_table",
                maxDistance: 6,
              })
            : null;
        let recipes = craftingTable ? bot.recipesFor(item.id, null, 1, craftingTable) : [];
        if (!recipes.length) {
          craftingTable = null;
          recipes = bot.recipesFor(item.id, null, 1, null);
        }
        if (!recipes.length) {
          // Prefer closest table within 6, then 16 — avoid pathing across map to stale tables
          bot._badTables = bot._badTables || new Set();
          // the palette-level matcher gets a Block with position=null —
          // guard it; the per-block matcher sees the real position
          const reach = (b) =>
            b && b.name === "crafting_table" &&
            !(b.position && bot._badTables.has(`${b.position.x},${b.position.y},${b.position.z}`));
          craftingTable =
            bot.findBlock({ matching: reach, maxDistance: 6 }) ||
            bot.findBlock({ matching: reach, maxDistance: 16 });
          if (!craftingTable) {
            return {
              ok: false,
              message: `no recipe for ${itemName} (need crafting_table in world for 3x3)`,
            };
          }
          craftingTable = bot.blockAt(craftingTable.position) || craftingTable;
          recipes = bot.recipesFor(item.id, null, 1, craftingTable);
          if (!recipes.length) {
            return {
              ok: false,
              message: `no craftable recipe for ${itemName} at table (missing materials?)`,
            };
          }
        } else if (!craftingTable) {
          // even for a 2x2 recipe, prefer a nearby real table: its window
          // opens with server-authoritative slots, while the always-open
          // player inventory can carry stale state (the desync class that
          // produces phantom "missing ingredient" failures)
          const nearby = bot.findBlock?.({ matching: (b) => b && b.name === "crafting_table" &&
            !(b.position && (bot._badTables || new Set()).has(`${b.position.x},${b.position.y},${b.position.z}`)), maxDistance: 16 });
          if (nearby) {
            craftingTable = bot.blockAt(nearby.position) || nearby;
            const tableRecipes = bot.recipesFor(item.id, null, 1, craftingTable);
            if (tableRecipes.length) recipes = tableRecipes;
          }
        }

        if (craftingTable) {
          const dist = bot.entity.position.distanceTo(craftingTable.position.offset(0.5, 0.5, 0.5));
          if (dist > 3.2) {
            try {
              const w = await goto(
                bot,
                new goals.GoalNear(craftingTable.position.x, craftingTable.position.y, craftingTable.position.z, 2),
                12000
              );
              if (w?.ok === false) {
                const err = new Error(w.message || w.reason);
                err.reason = w.reason;
                throw err;
              }
            } catch (err) {
              // If already reasonably close, try craft anyway (open table range ~4)
              if (bot.entity.position.distanceTo(craftingTable.position) > 4.5) {
                // unreachable table (sealed pocket, cliff): blacklist it so the
                // next craft call walks to a different table instead of stalling
                // on this same one forever
                (bot._badTables = bot._badTables || new Set()).add(
                  `${craftingTable.position.x},${craftingTable.position.y},${craftingTable.position.z}`
                );
                const out = { ok: false, message: `path to table: ${err.message || err}` };
                if (err?.reason) out.reason = err.reason;
                return out;
              }
            }
          }
          craftingTable = bot.blockAt(craftingTable.position) || craftingTable;
        }

        // prefer a recipe whose concrete ingredient ids are actually in the
        // inventory — tag-based recipes can carry placeholder ids that pass
        // the delta check but fail findInventoryItem at click time
        const recipeFits = (r) => {
          const need = {};
          const add = (ing) => {
            if (ing && ing.id != null && ing.id !== -1) need[ing.id] = (need[ing.id] || 0) + 1;
          };
          if (r.inShape) r.inShape.forEach((row) => row.forEach(add));
          if (r.ingredients) r.ingredients.forEach(add);
          return Object.entries(need).every(([id, n]) => bot.inventory.count(+id, null) >= n);
        };
        const recipe = recipes.find(recipeFits) || recipes[0];
        const plan = computeCraftPlan(recipe, count);
        if (!plan) return { ok: false, message: `bad craft plan for ${itemName}` };

        const before = invItems(bot).reduce((n, i) => (i.name === itemName ? n + i.count : n), 0);
        // One resync-retry for "missing ingredient": a desynced client can
        // think it lacks items the server knows it has. Reopening the table
        // forces a full slot resend, then the craft goes through.
        let craftErr = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          craftErr = null;
          // a stale half-open table window from an aborted prior craft makes
          // every later click land in the wrong window — close it first
          if (bot.currentWindow && bot.currentWindow !== bot.inventory) {
            try {
              bot.closeWindow(bot.currentWindow);
              await sleep(200);
            } catch {
              /* already closed */
            }
          }
          // a previous aborted craft may have left ingredients in the grid or
          // on the cursor — evacuate before every attempt
          await cleanCraftArea(bot).catch(() => {});
          await craftDirect(bot, recipe, plan.repetitions, craftingTable).catch((err) => {
            craftErr = err;
          });
          if (!craftErr) break;
          if (craftAbortError(bot)) break;
          if (attempt === 0) {
            try {
              await cleanCraftArea(bot);
              if (craftingTable) {
                const w = await withTimeout(bot.openBlock(craftingTable), 8000, "open table timeout");
                if (bot._syncWindow) await withTimeout(bot._syncWindow(w), 6000, "sync table").catch(() => {});
                await sleep(300);
                if (w) bot.closeWindow(w);
              } else {
                // no table for 2x2 — a pick+drop click forces the server to
                // resend the player-window slots, repairing desynced state
                const inv = bot.inventory;
                const slot = inv.slots.findIndex((s) => s);
                if (slot >= 0) {
                  await withTimeout(bot.clickWindow(slot, 0, 0), 6000, "click timeout");
                  await withTimeout(bot.clickWindow(slot, 0, 0), 6000, "click timeout");
                }
              }
              await sleep(300);
              continue;
            } catch {
              /* resync failed — report the original craft error */
            }
          }
        }
        if (craftErr) {
          const inv = invItems(bot)
            .map((i) => `${i.name}x${i.count}`)
            .join(",");
          throw new Error(`${craftErr?.message || craftErr} | inv=[${inv}] table=${craftingTable ? "yes" : "no"}`);
        }
        // Server-side inventory sync lags table crafts: every set_slot went
        // to the table window while it was open, so bot.inventory only
        // catches up on the next resend. For a table craft, force that
        // resend NOW — reopen+close so every later countItem reads truth.
        throwIfCraftAborted(bot);
        if (!craftErr && craftingTable) {
          try {
            throwIfCraftAborted(bot);
            const w = await withTimeout(bot.openBlock(craftingTable), 8000, "resync open");
            if (bot._syncWindow) await withTimeout(bot._syncWindow(w), 6000, "sync table").catch(() => {});
            await sleep(350);
            if (w) bot.closeWindow(w);
            await sleep(250);
          } catch {
            /* resync best-effort — the poll below still gets a chance */
          }
        }
        let after = before;
        for (let i = 0; i < 60 && after <= before; i++) {
          throwIfCraftAborted(bot);
          await sleep(150);
          after = invItems(bot).reduce((n, it) => (it.name === itemName ? n + it.count : n), 0);
        }
        // Still no change: the client may have dropped window packets entirely.
        // Re-opening the crafting table forces the server to resend all slots,
        // which repairs a desynced inventory before we declare failure.
        if (after <= before) {
          try {
            if (craftingTable) {
              const win = await withTimeout(bot.openBlock(craftingTable), 8000, "open table timeout");
              await sleep(400);
              if (win) bot.closeWindow(win);
            } else {
              const slot = bot.inventory.slots.findIndex((s) => s);
              if (slot >= 0) {
                await withTimeout(bot.clickWindow(slot, 0, 0), 6000, "click timeout");
                await withTimeout(bot.clickWindow(slot, 0, 0), 6000, "click timeout");
              }
            }
            for (let i = 0; i < 30 && after <= before; i++) {
              await sleep(150);
              after = invItems(bot).reduce((n, it) => (it.name === itemName ? n + it.count : n), 0);
            }
          } catch {
            /* resync failed — fall through to the failure verdict */
          }
        }
        if (after <= before) {
          // final grace: the server's set_slot burst can land well after the
          // resync — one long sleep + recount catches stragglers before a
          // false-negative verdict burns a retry and a stuck tick
          await sleep(2500);
          after = invItems(bot).reduce((n, it) => (it.name === itemName ? n + it.count : n), 0);
        }
        if (after <= before) {
          const win = bot.currentWindow;
          const winDump = win
            ? ` win=${win.type} slots=[${(win.slots || [])
                .map((s, i) => (s ? `${i}:${s.name}x${s.count}` : null))
                .filter(Boolean)
                .join(",")}]`
            : " win=none";
          return {
            ok: false,
            message: `craft ${itemName} did not increase inventory (before=${before} after=${after})${winDump}`,
          };
        }
        return {
          ok: true,
          message: `crafted ${itemName}: +${after - before} (have ${after})`,
        };
      }

      case "equip": {
        const itemName = action.item || action.name;
        const dest = action.destination || "hand";
        const item = bot.inventory.items().find((i) => i.name === itemName || i.name.includes(itemName));
        if (!item) return { ok: false, message: `no item ${itemName}` };
        await withTimeout(bot.equip(item, dest), 8000, "equip timeout");
        return { ok: true, message: `equipped ${item.name} -> ${dest}` };
      }

      case "toss":
      case "drop": {
        const itemName = action.item || action.name;
        const count = Number(action.count ?? 1);
        const item = bot.inventory.items().find((i) => i.name === itemName || i.name.includes(itemName));
        if (!item) return { ok: false, message: `no item ${itemName}` };
        await bot.toss(item.type, null, Math.min(count, item.count));
        return { ok: true, message: `tossed ${item.name}` };
      }

      case "eat": {
        // full bar: never start a consume — a hung use would still block the step
        if (typeof bot.food === "number" && bot.food >= 20) {
          return { ok: true, message: "already full" };
        }
        const FOOD =
          /cooked|beef|pork|bread|apple|carrot|potato|baked|chicken|cod|salmon|cookie|melon|pie|stew|soup|berries|mutton|rabbit(?!_foot|_hide)|beetroot(?!_seeds)|dried_kelp|honey_bottle|chorus_fruit|rotten_flesh/;
        const wanted = action.item ? String(action.item) : null;
        const foods = bot.inventory
          .items()
          .filter((i) => bot.food < 20 && FOOD.test(i.name) && (!wanted || i.name === wanted));
        const food = foods[0];
        if (!food) {
          bot._lastEatFailureReason = { reason: "no-food", at: Date.now() };
          return { ok: false, message: "no food" };
        }
        // a pillar hop owns the hand mid-air — equipping food now makes its
        // place reject; eat resumes the tick the lift ends
        if (bot._placingTower) return { ok: false, message: "lift holds the hand" };
        // the combat reflex eats on the same hand — a second consume() call
        // cancels the first (mineflayer hard-cancels), and the two lanes
        // cancel each other forever: 20:33 run logged "ate" 7x while food
        // stayed 13. A shared busy flag serialises both callers.
        if (bot._eating || (bot._eatBusyUntil && Date.now() < bot._eatBusyUntil) || (bot._eatingUntil && Date.now() < bot._eatingUntil)) {
          bot._lastEatFailureReason = { reason: "busy", at: Date.now() };
          return { ok: true, message: "eat already in progress" };
        }
        // tag only a real eat, and hand the tag back afterwards — the prologue
        // used to set act("eat") before the bag check, so a no-food early-out
        // billed every following second to a phantom eat (runstate actTimes)
        const prevAct = getAct();
        act("eat");
        // hold the hand across the equip too — combat swaps a sword in before
        // consume() and cancels the bite. consumeFood refreshes the same flags.
        bot._eating = true;
        bot._eatBusyUntil = Date.now() + 4000;
        const eatGuardUntil = Date.now() + 4200;
        bot._eatingUntil = eatGuardUntil;
        try {
          await withTimeout(bot.equip(food, "hand"), 8000, "equip timeout");
          const ate = await consumeFood(bot, food);
          if (ate.ok) return { ok: true, message: `ate ${food.name}` };
          const reason = /^(equip-timeout|consume-cancelled|blocked-by-melee|no-food|busy)$/.test(String(ate?.reason || "")) ? ate.reason : "consume-cancelled";
          bot._lastEatFailureReason = { reason, at: Date.now() };
          return { ok: false, message: `eat timeout reason=${reason}` };
        } catch (err) {
          const reason = /equip timeout/i.test(String(err?.message || err)) ? "equip-timeout" : "consume-cancelled";
          bot._lastEatFailureReason = { reason, at: Date.now() };
          return { ok: false, message: `eat timeout reason=${reason}` };
        } finally {
          bot._eating = false;
          bot._eatBusyUntil = 0;
          if (bot._eatingUntil === eatGuardUntil) bot._eatingUntil = 0;
          act(prevAct);
        }
      }

      case "attack": {
        return await boundedCombat(bot, action);
      }

      case "smelt":
      case "furnace": {
        return await smeltItems(bot, action);
      }

      case "use_item":
      case "activate_item": {
        return await useHeldItem(bot, action);
      }

      case "use_block":
      case "activate_block": {
        return await useWorldBlock(bot, action);
      }

      case "sleep": {
        return await sleepInBed(bot, action);
      }

      case "wake": {
        if (typeof bot.wake !== "function") return { ok: false, message: "wake is unavailable" };
        await withTimeout(Promise.resolve(bot.wake()), 8000, "wake timeout");
        return { ok: true, message: "woke up" };
      }

      case "container_list":
      case "container_take":
      case "container_withdraw":
      case "container_put":
      case "container_deposit": {
        return await useContainer(bot, action, type);
      }

      case "place": {
        const itemName = action.item || action.block || action.name;
        // exact name before substring: "obsidian" must never pick up a
        // crying_obsidian stack — it places fine and is not frame material
        const item =
          bot.inventory.items().find((i) => i.name === itemName) ||
          bot.inventory.items().find((i) => i.name.includes(itemName));
        if (!item) return { ok: false, message: `no block ${itemName}` };
        // tools/weapons aren't placeable — a confused caller (LLM) picking a
        // sword as filler gets a readable failure, not a server refuse. Use the
        // bot's own registry — always present — not the caller-supplied mcData
        const blocksByName = bot.registry?.blocksByName || mcData?.blocksByName;
        if (blocksByName && !blocksByName[item.name]) {
          return { ok: false, message: `${item.name} is not a placeable block` };
        }
        const direction = faceVec(action.face || "top");
        const target = placementTarget(bot, action, direction);
        if (!target) return { ok: false, message: "no safe placement target; provide x,y,z" };
        const existing = bot.blockAt(target);
        if (existing && !["air", "cave_air", "void_air"].includes(existing.name)) {
          return { ok: false, message: `placement target occupied by ${existing.name}` };
        }
        const ref = bot.blockAt(target.minus(direction));
        if (!ref) return { ok: false, message: "no reference block" };
        if (["air", "cave_air", "void_air"].includes(ref.name)) {
          return { ok: false, message: "reference block is air" };
        }
        if (ref.position.distanceTo(bot.entity.position) > 4.2) {
          const w = await goto(bot, new goals.GoalNear(ref.position.x, ref.position.y, ref.position.z, 3), 30000);
          if (w?.ok === false) return w;
        }
        await withTimeout(bot.equip(item, "hand"), 6000, "equip timeout");
        // equip resolves before the server swaps the held slot — placing
        // with a stale item (e.g. wooden_sword in hand) makes the server
        // refuse, and mineflayer's error names heldItem, not our item
        if (bot.heldItem?.name !== item.name) {
          await sleep(120);
          if (bot.heldItem?.name !== item.name) {
            try {
              await withTimeout(bot.equip(item, "hand"), 6000, "equip timeout");
              await sleep(120);
            } catch {
              /* fall through to the desync check */
            }
          }
        }
        // equip resolved but the held slot never changed — the move was
        // silently rejected (stale window state, leaked container). Bail with
        // the real cause instead of a guaranteed server refuse.
        if (bot.heldItem?.name !== item.name) {
          return { ok: false, message: `equip desync: held=${bot.heldItem?.name || "empty"} want=${item.name}` };
        }
        const isAir = (b) => !b || ["air", "cave_air", "void_air"].includes(b.name);
        try {
          await bot.placeBlock(ref, direction);
        } catch (e) {
          // "Server refused … still air" is often just a late block update or
          // a click while moving/falling: settle, recheck, retry once
          if (!/refused|timeout|did not fire/i.test(String(e?.message || e))) throw e;
          for (const k of ["forward", "back", "left", "right", "sprint", "jump"]) bot.setControlState(k, false);
          await new Promise((r) => setTimeout(r, 450));
          if (isAir(bot.blockAt(target))) {
            // combat-reflex can swap a sword into the hand between the equip
            // check and placeBlock — the server then refuses naming the
            // sword (live: "refused to place stone_sword"). Re-equip and
            // retry once instead of rethrowing the stale-item error.
            if (bot.heldItem?.name !== item.name) {
              try {
                await withTimeout(bot.equip(item, "hand"), 6000, "equip timeout");
                await sleep(120);
              } catch {
                /* still wrong item — the refuse stands */
              }
              if (bot.heldItem?.name !== item.name) throw e;
            }
            await bot.lookAt(ref.position.offset(0.5 + direction.x * 0.5, 0.5 + direction.y * 0.5, 0.5 + direction.z * 0.5), true).catch(() => {});
            await bot.placeBlock(ref, direction);
          }
        }
        const placed = bot.blockAt(target);
        if (isAir(placed)) {
          return { ok: false, message: `${item.name} placement was not confirmed` };
        }
        return { ok: true, message: `placed ${placed.name} at ${formatPos(target)}` };
      }

      case "set_goal": {
        return { ok: true, message: "goal handled by brain", meta: { goal: action.goal || action.text } };
      }

      case "none":
      case "idle":
        bot.pathfinder.setGoal(null);
        return { ok: true, message: "idle" };

      default:
        return { ok: false, message: `unknown action type: ${type}` };
    }
  } catch (err) {
    if (err?.stack) console.error(`[actions] ${type}${action?.item || action?.name ? ` ${action.item || action.name}` : ""} crash: ${err.stack}`);
    const out = { ok: false, message: err.message || String(err) };
    if (err?.reason) out.reason = err.reason;
    return out;
  }
}

function faceVec(face) {
  switch (face) {
    case "bottom":
      return new Vec3(0, -1, 0);
    case "north":
      return new Vec3(0, 0, -1);
    case "south":
      return new Vec3(0, 0, 1);
    case "west":
      return new Vec3(-1, 0, 0);
    case "east":
      return new Vec3(1, 0, 0);
    default:
      return new Vec3(0, 1, 0);
  }
}

function dropVacuumTargets(bot, origin) {
  const targets = [origin.floored().offset(0.5, 0, 0.5)];
  for (const entity of Object.values(bot.entities)) {
    if (!entity?.position || typeof entity.getDroppedItem !== "function") continue;
    try {
      if (!entity.getDroppedItem()) continue;
    } catch {
      continue;
    }
    if (entity.position.distanceTo(origin) > 7) continue;
    if (entityInWater(bot, entity)) continue;
    targets.push(entity.position.floored().offset(0.5, 0, 0.5));
    if (targets.length >= 4) break;
  }
  return targets;
}

function nearestPlayer(bot) {
  let best = null;
  let bestD = Infinity;
  for (const p of Object.values(bot.players)) {
    if (!p.entity || p.username === bot.username) continue;
    const d = p.entity.position.distanceTo(bot.entity.position);
    if (d < bestD) {
      bestD = d;
      best = p.entity;
    }
  }
  return best;
}

// Shared live blaze-pack movement guard (iter218). The count is intentionally
// read from the live entity table at every decision point: an expired spawner
// demote must never resurrect permission to walk into a dense pack.
export function blazeLivePackSnapshot(bot, radius = 24) {
  const me = bot?.entity?.position;
  if (!me) return { count: 0, nearest: null, nearestD: Infinity, core: null, coreD: Infinity, list: [] };
  const list = [];
  let nearest = null;
  let nearestD = Infinity;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const name = String(e?.name || e?.displayName || "").toLowerCase().replace(/^minecraft:/, "");
    if (name !== "blaze") continue;
    const d = Math.hypot(Number(e.position.x) - Number(me.x), Number(e.position.y) - Number(me.y), Number(e.position.z) - Number(me.z));
    if (!Number.isFinite(d) || d > radius) continue;
    list.push(e);
    if (d < nearestD) {
      nearestD = d;
      nearest = e;
    }
  }
  let core = null;
  let coreD = Infinity;
  if (list.length) {
    const cx = list.reduce((n, e) => n + Number(e.position.x || 0), 0) / list.length;
    const cy = list.reduce((n, e) => n + Number(e.position.y || 0), 0) / list.length;
    const cz = list.reduce((n, e) => n + Number(e.position.z || 0), 0) / list.length;
    core = { x: cx, y: cy, z: cz };
    coreD = Math.hypot(cx - Number(me.x), cy - Number(me.y), cz - Number(me.z));
  }
  return { count: list.length, nearest, nearestD, core, coreD, list };
}

function blazePackPointMetrics(snap, point) {
  let nearest = null;
  let nearestD = Infinity;
  for (const blaze of snap?.list || []) {
    const bp = blaze?.position;
    if (!bp) continue;
    const d = Math.hypot(Number(point.x) - Number(bp.x), Number(point.y) - Number(bp.y), Number(point.z) - Number(bp.z));
    if (d < nearestD) {
      nearestD = d;
      nearest = blaze;
    }
  }
  const coreD = snap?.core ? Math.hypot(Number(point.x) - Number(snap.core.x), Number(point.y) - Number(snap.core.y), Number(point.z) - Number(snap.core.z)) : Infinity;
  return { nearest, nearestD, coreD };
}

function blazePackFinitePoint(point) {
  if (!point) return null;
  const x = Number(point.x);
  const y = Number(point.y);
  const z = Number(point.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function blazePackPathNodePoint(node) {
  if (!node) return null;
  return blazePackFinitePoint(node) || blazePackFinitePoint(node.pos) || blazePackFinitePoint(node.position);
}

function blazePackRoutePoints(bot, destPos = null, opts = null) {
  const me = bot?.entity?.position;
  if (!me) return [];
  const controlled = opts?.controlledSpawnerApproach === true;
  const maxAhead = Math.max(1, Math.min(12, Number(opts?.maxAhead ?? (controlled ? 1 : 2))));
  const out = [];
  const seen = new Set();
  const push = (point) => {
    const p = blazePackFinitePoint(point);
    if (!p) return;
    const key = `${Math.floor(p.x * 4)},${Math.floor(p.y * 4)},${Math.floor(p.z * 4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };
  const explicitPath = bot?.pathfinder?.path;
  const livePath = bot?._blazePackRouteLivePath;
  const capturedPath = bot?._blazePackRoutePath;
  const rawPath = explicitPath || livePath || capturedPath;
  const rawNodes = Array.isArray(rawPath) ? rawPath : Array.isArray(rawPath?.nodes) ? rawPath.nodes : Array.isArray(rawPath?.path) ? rawPath.path : [];
  const nodes = [];
  for (const node of rawNodes) {
    const p = blazePackPathNodePoint(node);
    if (p) nodes.push(p);
  }
  if (nodes.length) {
    const hintedCursor = Number(bot?.pathfinder?.pathCursor ?? bot?.pathfinder?.pathIndex ?? rawPath?.cursor ?? rawPath?.index);
    let startIx = Number.isFinite(hintedCursor)
      ? Math.max(0, Math.min(nodes.length, Math.floor(hintedCursor)))
      : rawPath === capturedPath
        ? Math.max(0, Math.min(nodes.length, Math.floor(Number(bot?._blazePackRouteCursor) || 0)))
        : 0;
    // The captured path_update array still contains nodes already walked
    // past. Do not judge the backward node as the next edge: once the bot
    // has crossed it toward the following node, the forward edge is the one
    // that matters. This is what lets a same-snapshot outward retreat pass.
    for (let step = 0; step < 3 && startIx < nodes.length; step++) {
      const a = nodes[startIx];
      const reached = Math.abs(Number(a.x) - Number(me.x)) <= 0.35
        && Math.abs(Number(a.z) - Number(me.z)) <= 0.35
        && Math.abs(Number(a.y) - Number(me.y)) < 1;
      let advance = reached;
      if (!advance && startIx + 1 < nodes.length) {
        const b = nodes[startIx + 1];
        const vx = Number(b.x) - Number(a.x);
        const vz = Number(b.z) - Number(a.z);
        const len2 = vx * vx + vz * vz;
        if (len2 > 0.0001) {
          const along = ((Number(me.x) - Number(a.x)) * vx + (Number(me.z) - Number(a.z)) * vz) / len2;
          const dA = Math.hypot(Number(a.x) - Number(me.x), Number(a.y) - Number(me.y), Number(a.z) - Number(me.z));
          const dB = Math.hypot(Number(b.x) - Number(me.x), Number(b.y) - Number(me.y), Number(b.z) - Number(me.z));
          advance = along > 0.55 && dB < dA - 0.05;
        }
      }
      if (!advance) break;
      startIx += 1;
    }
    if (rawPath === capturedPath) {
      try { bot._blazePackRouteCursor = startIx; } catch {}
    }
    for (let i = startIx; i < nodes.length && out.length < maxAhead; i++) push(nodes[i]);
  }
  if (!out.length) {
    let dx = 0;
    let dz = 0;
    const vx = Number(bot?.entity?.velocity?.x || 0);
    const vz = Number(bot?.entity?.velocity?.z || 0);
    if (Math.hypot(vx, vz) > 0.05) {
      dx = vx;
      dz = vz;
    } else {
      const cs = bot?.controlState || bot?.controlStates || bot?._controls || {};
      const forward = (cs.forward === true ? 1 : 0) - (cs.back === true ? 1 : 0);
      const strafe = (cs.right === true ? 1 : 0) - (cs.left === true ? 1 : 0);
      if (forward || strafe) {
        const yaw = Number(bot?.entity?.yaw || 0);
        const fx = -Math.sin(yaw);
        const fz = -Math.cos(yaw);
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);
        dx = fx * forward + rx * strafe;
        dz = fz * forward + rz * strafe;
      }
    }
    const len = Math.hypot(dx, dz);
    if (len > 0.01) {
      push({
        x: Number(me.x) + dx / len * 0.9,
        y: Number(me.y),
        z: Number(me.z) + dz / len * 0.9,
      });
    }
  }
  return out.slice(0, maxAhead);
}

export function blazeLivePackMoveVeto(bot, destPos = null, opts = null) {
  const snap = blazeLivePackSnapshot(bot, 24);
  const controlled = opts?.controlledSpawnerApproach === true;
  const contactStep = controlled && opts?.contactStep === true;
  if ((!contactStep && snap.count < 4) || !snap.nearest?.position) return null;
  const dest = blazePackFinitePoint(destPos);
  const routePoints = Array.isArray(opts?.routePoints)
    ? opts.routePoints.map(blazePackFinitePoint).filter(Boolean)
    : blazePackRoutePoints(bot, dest, { controlledSpawnerApproach: controlled, maxAhead: controlled ? 1 : 8 });
  const candidates = [];
  const seen = new Set();
  const addCandidate = (point) => {
    const p = blazePackFinitePoint(point);
    if (!p) return;
    const key = `${Math.floor(p.x * 8)},${Math.floor(p.y * 8)},${Math.floor(p.z * 8)}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(p);
  };
  for (const point of routePoints) addCandidate(point);
  if (!(controlled && opts?.exactStep !== true)) addCandidate(dest);
  if (!candidates.length) return null;
  for (const candidate of candidates) {
    const next = blazePackPointMetrics(snap, candidate);
    const destNearestD = next.nearestD;
    const destCoreD = next.coreD;
    const deepens = destNearestD < snap.nearestD - 0.05 || destCoreD < snap.coreD - 0.05;
    if (controlled) {
      // A long controlled spawner approach goal can legitimately point at the
      // cage centre: the live tracker judges the next walked edge on this same
      // entity snapshot. Contact steps remain hard-capped at 2.75m.
      if (opts?.exactStep !== true && candidates.indexOf(candidate) > 0) continue;
      if (opts?.contactStep === true) {
        if (snap.nearestD <= 2.75 || destNearestD <= 2.75) {
          return {
            reason: "pack-contact",
            b24: snap.count,
            nearest: snap.nearestD,
            destNearest: destNearestD,
            coreD: snap.coreD,
            destCore: destCoreD,
            controlled: true,
          };
        }
        continue;
      }
      const curClose = snap.nearestD <= 6.5;
      const destClose = destNearestD <= 6.5;
      if ((!curClose && destClose) || (curClose && deepens)) {
        return {
          reason: !curClose && destClose ? "pack-close-entry" : "pack-deepen",
          b24: snap.count,
          nearest: snap.nearestD,
          destNearest: destNearestD,
          coreD: snap.coreD,
          destCore: destCoreD,
          controlled: true,
        };
      }
      continue;
    }
    const curOccupied = snap.nearestD <= 4.5 || snap.coreD <= 4.0;
    const destOccupied = destNearestD <= 4.5 || destCoreD <= 4.0;
    if ((destOccupied && !curOccupied) || (snap.nearestD <= 6.5 && deepens)) {
      return {
        reason: destOccupied && !curOccupied ? "pack-zone" : "pack-deepen",
        b24: snap.count,
        nearest: snap.nearestD,
        destNearest: destNearestD,
        coreD: snap.coreD,
        destCore: destCoreD,
      };
    }
  }
  return null;
}

function blazeLivePackControlledTickVeto(bot, track, opts = null) {
  const snap = blazeLivePackSnapshot(bot, 24);
  const contactStep = opts?.contactStep === true;
  if ((!contactStep && snap.count < 4) || !snap.nearest?.position) {
    track.armed = false;
    track.inside = false;
    return null;
  }
  const nextPos = blazePackFinitePoint(opts?.nextPos) || blazePackRoutePoints(bot, opts?.destPos || null, { controlledSpawnerApproach: true, maxAhead: 1 })[0] || null;
  track.armed = true;
  track.inside = contactStep ? snap.nearestD <= 2.75 : snap.nearestD <= 6.5;
  track.nearest = snap.nearestD;
  track.coreD = snap.coreD;
  if (!nextPos) return null;
  const next = blazePackPointMetrics(snap, nextPos);
  if (contactStep) {
    if (snap.nearestD <= 2.75 || next.nearestD <= 2.75) {
      return {
        reason: "pack-contact",
        b24: snap.count,
        nearest: snap.nearestD,
        destNearest: next.nearestD,
        coreD: snap.coreD,
        destCore: next.coreD,
        controlled: true,
      };
    }
    return null;
  }
  const curClose = snap.nearestD <= 6.5;
  const nextClose = next.nearestD <= 6.5;
  const deepens = next.nearestD < snap.nearestD - 0.05 || next.coreD < snap.coreD - 0.05;
  if ((!curClose && nextClose) || (curClose && deepens)) {
    return {
      reason: !curClose && nextClose ? "pack-close-entry" : "pack-deepen",
      b24: snap.count,
      nearest: snap.nearestD,
      destNearest: next.nearestD,
      coreD: snap.coreD,
      destCore: next.coreD,
      controlled: true,
    };
  }
  return null;
}

function blazePackGoalPoint(goal) {
  if (!goal) return null;
  const entityPos = blazePackFinitePoint(goal.entity?.position);
  if (entityPos) return entityPos;
  const x = Number(goal.x);
  const y = Number(goal.y);
  const z = Number(goal.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function cancelBlazePackMotion(bot) {
  try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder best-effort */ }
  try { bot.clearControlStates?.(); } catch { /* controls best-effort */ }
}

function cancelBlazePackMove(bot, goal, destPos = null) {
  const veto = blazeLivePackMoveVeto(bot, destPos || blazePackGoalPoint(goal));
  if (!veto) return null;
  cancelBlazePackMotion(bot);
  return veto;
}

export function installBlazePackMoveGuard(bot) {
  if (!bot || bot._blazePackMoveGuardInstalled === true || typeof bot.on !== "function") return false;
  bot._blazePackMoveGuardInstalled = true;
  bot._blazePackRoutePath = Array.isArray(bot._blazePackRoutePath) ? bot._blazePackRoutePath : [];
  bot.on("path_update", (result) => {
    try {
      const nodes = Array.isArray(result?.path) ? result.path : [];
      bot._blazePackRouteLivePath = Array.isArray(result?.path) ? result.path : null;
      bot._blazePackRouteCursor = 0;
      bot._blazePackRoutePath = nodes.map((node) => {
        const p = blazePackPathNodePoint(node);
        return p ? { x: p.x, y: p.y, z: p.z } : null;
      }).filter(Boolean);
    } catch {
      bot._blazePackRoutePath = [];
    }
  });
  bot.on("path_reset", () => {
    try {
      bot._blazePackRoutePath = [];
      bot._blazePackRouteLivePath = null;
      bot._blazePackRouteCursor = 0;
    } catch {}
  });
  bot.on("physicsTick", () => {
    try {
      const goal = bot.pathfinder?.goal || null;
      if (!goal || goal._blazePackGotoManaged === true) return;
      const controlled = goal.blazePackControlledSpawnerApproach === true;
      let veto = null;
      if (controlled) {
        goal._blazePackControlledTrack = goal._blazePackControlledTrack || { armed: false, inside: false, nearest: Infinity, coreD: Infinity };
        veto = blazeLivePackControlledTickVeto(bot, goal._blazePackControlledTrack, {
          contactStep: goal.blazePackGuardContactStep === true,
          destPos: blazePackGoalPoint(goal),
        });
      } else {
        veto = blazeLivePackMoveVeto(bot, blazePackGoalPoint(goal));
      }
      if (!veto) return;
      cancelBlazePackMotion(bot);
      bot._blazePackMoveGuardVeto = { at: Date.now(), reason: veto.reason, b24: veto.b24, nearest: veto.nearest };
    } catch {
      /* guard is best-effort and must never break physics */
    }
  });
  return true;
}

async function boundedCombat(bot, action) {
  // prey hunts legitimately pass 48-60m (food field reach) — the old 32 cap
  // made every chicken past 32m "no safe target nearby" while starving
  const maxDistance = finiteNumber(action.maxDistance, 16, 3, 60);
  const maxDurationMs = finiteNumber(action.maxDurationMs ?? action.timeoutMs, 12000, 1000, 60000);
  const cooldownMs = finiteNumber(action.cooldownMs, 700, 450, 1500);
  const fleeAtHealth = finiteNumber(action.fleeAtHealth, 6, 1, 19);
  const options = {
    name: action.name || action.mob || action.entity,
    maxDistance,
    allowPlayers: action.allowPlayers === true,
    selfUsername: bot.username,
  };
  // prey that burned a whole chase with 0 hits is unreachable — ban that
  // entity for 3min so the next hunt tries a different animal instead of
  // re-timing-out on the same one (the 6x 0-hit chicken loop)
  bot._attackBan = bot._attackBan || new Map();
  for (const [id, until] of bot._attackBan) if (until < Date.now()) bot._attackBan.delete(id);
  let target = selectNearestCombatTarget(bot.entities, bot.entity.position, { ...options, skipIds: bot._attackBan });
  if (!target) return { ok: false, message: `no safe target nearby: ${options.name || "mob"}` };
  const targetName = String(target.name || target.username || "").toLowerCase();
  const waterCritter = WATER_CRITTERS.test(targetName);
  const drownedWet = targetName === "drowned" && entityInWater(bot, target);
  if (waterCritter || drownedWet) {
    bot._attackBan.set(target.id, Date.now() + 60000);
    return { ok: false, message: `water target refused: ${targetName}` };
  }
  // the flee gate exists for hostiles — passive prey can't hurt us, and a
  // starving 1hp bot that refuses to swing at a chicken starves standing on
  // a field of food (the food=0 stall: every hunt silently "combat refused")
  const PREY = /cow|pig|sheep|rabbit|chicken|horse|donkey|mule|llama|goat|squid|cod|salmon|mooshroom|villager|golem|frog|turtle|bee/;
  const isPrey = PREY.test(String(target.name || target.username || "").toLowerCase());
  if (!isPrey && Number(bot.health) <= fleeAtHealth) {
    return { ok: false, message: `combat refused at low health (${bot.health})` };
  }
  const hp0 = Number(bot.health ?? 20);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  const hurtAbort = () =>
    action.abortOnHurt === true &&
    !isPrey &&
    (Number(bot.health ?? hp0) < hp0 - 0.05 || Number(bot?._lastHurtAt || 0) > hurtAt0);

  await equipBestWeapon(bot, action.weapon);
  const targetId = target.id;
  const label = target.username || target.name || String(target.displayName || "mob");
  const deadline = Date.now() + maxDurationMs;
  // The 10s clock starts in melee. A chicken 40m away needs the walk first;
  // starting it at the chase aborted every hunt in this life at 0 hits.
  let swingDeadline = 0;
  let hits = 0;
  let lastIntercept = null;
  let lastDist = null;
  let closeDist = null;
  let closeAt = Date.now();

  try {
    while (Date.now() < deadline) {
      if (hurtAbort()) {
        try { bot.pathfinder.setGoal(null); } catch { }
        return { ok: false, message: `retreated from ${label}: hurt, health=${bot.health}, hits=${hits}` };
      }
      if (!isPrey && Number(bot.health) <= fleeAtHealth) {
        return { ok: false, message: `retreated from ${label}: health=${bot.health}, hits=${hits}` };
      }
      target = bot.entities[targetId];
      if (!target || target.isValid === false) {
        // "gone" is a kill only when the entity vanished inside melee reach —
        // the same state also fires when the target unloads past render
        // range (~60m+), which is an ESCAPE not a kill. A fleeing sheep
        // outruns a starving walker and unloads; reporting ok there prints
        // "sheep down" with wool=0 and drop-walks a corpse that doesn't exist
        if (hits > 0 && lastDist != null && lastDist <= 8) {
          return { ok: true, message: `target ${label} gone after ${hits} hit(s)` };
        }
        return { ok: false, message: `target ${label} disappeared before attack` };
      }

      const distance = distanceBetween(bot.entity.position, target.position);
      lastDist = distance;
      if (distance > 3.1) {
        if (closeDist == null || distance < closeDist - 0.8) {
          closeDist = distance;
          closeAt = Date.now();
        } else if (hits === 0 && Date.now() - closeAt > 8000) {
          bot._attackBan.set(targetId, Date.now() + 60000);
          try { bot.pathfinder.setGoal(null); } catch { }
          if (!isPrey) await dropLosWall(bot, target?.position || null);
          return { ok: false, message: `combat abort chase stalled against ${label}` };
        }
      } else if (hits === 0) {
        if (!swingDeadline) swingDeadline = Date.now() + 10000;
        if (Date.now() > swingDeadline) {
          bot._attackBan.set(targetId, Date.now() + 60000);
          try { bot.pathfinder.setGoal(null); } catch { }
          if (!isPrey) await dropLosWall(bot, target?.position || null);
          return { ok: false, message: `combat abort 0 hits in 10s against ${label}` };
        }
      }
      // passive prey sprints when hit — the ~36m escape leash is how every
      // sheep hunt ends with zero wool. persistent hunts hold the chase and
      // only give up when the target is truly gone (despawned / 60m out)
      const leash = action.persistent ? 60 : maxDistance + 4;
      if (!Number.isFinite(distance) || distance > leash) {
        if (isPrey && hits === 0) bot._attackBan.set(targetId, Date.now() + 180000);
        return { ok: false, message: `target ${label} escaped (${round1(distance)}m)` };
      }
      if (distance > 3.1) {
        if (isPrey && target.velocity) {
          // intercept: a fleeing animal always wins a tail-chase — its flee
          // speed ~2.5-3m/s vs our walk 4.3 barely closes. Aiming at where it
          // WILL BE (pos + velocity×lead) cuts the corner on every panic zig
          const lead = Math.min(distance / 5.6, 1.2);
          const ip = target.position.offset(
            target.velocity.x * lead,
            0,
            target.velocity.z * lead
          );
          // re-issuing the goal every tick forces a fresh A* replan — a
          // wandering chicken shifts the intercept constantly, so the bot
          // stutter-steps and never closes (the starving "0 hits" chicken
          // timeouts). Only replan when the intercept actually moved
          if (!lastIntercept || lastIntercept.distanceTo(ip) > 2.5) {
            lastIntercept = ip;
            bot.pathfinder.setGoal(new goals.GoalNear(ip.x, ip.y, ip.z, 1.5), true);
          }
        } else {
          const followVeto = cancelBlazePackMove(bot, null, target?.position || null);
          if (followVeto) {
            return { ok: false, message: `blaze pack guard b24=${followVeto.b24} nearest=${round1(followVeto.nearest)}` };
          }
          bot.pathfinder.setGoal(new goals.GoalFollow(target, 2.4), true);
        }
        await sleep(150);
        const afterFollowVeto = cancelBlazePackMove(bot, null, target?.position || null);
        if (afterFollowVeto) {
          return { ok: false, message: `blaze pack guard b24=${afterFollowVeto.b24} nearest=${round1(afterFollowVeto.nearest)}` };
        }
        continue;
      }

      bot.pathfinder.setGoal(null);
      const aim = target.position.offset(0, Math.max(0.5, (target.height || 1.6) * 0.7), 0);
      await bot.lookAt(aim, true);
      // hostile swing: land the hit while falling for the +50% crit bonus —
      // a stone axe crit two-shots a zombie/skeleton where flat swings need
      // 4-5. Jump ~400ms before the hit so we're descending when it lands.
      if (!isPrey) {
        bot.setControlState("jump", true);
        await sleep(240);
        bot.setControlState("jump", false);
        await sleep(160);
      }
      await Promise.resolve(bot.attack(target));
      hits += 1;
      await sleep(cooldownMs);
    }
    if (isPrey && hits === 0) bot._attackBan.set(targetId, Date.now() + 180000);
    return { ok: false, message: `combat timeout against ${label} after ${hits} hit(s)` };
  } finally {
    bot.pathfinder.setGoal(null);
  }
}

// ---- one-shot livestock hunting -------------------------------------------
// A fleeing animal always wins a tail-chase: the boundedCombat loop poked
// 1-2dmg swings inside the cooldown, panic-fled the animal, then burned the
// whole chase at "combat abort chase stalled". Livestock instead dies to ONE
// charged hit — so every swing here waits out the full attack cooldown.
export const HUNT_CRIT = 1250; // ms between swings AND after equip — full charge or don't swing
export const PREY_HP = { cow: 10, pig: 10, sheep: 8, chicken: 4, rabbit: 8 };
// JE 1.21.1 attack damage — axes beat same-tier swords, so a hunt arms an
// axe even when a better sword sits in the bag (stone/iron axe 9 > sword 6)
const HUNT_WEAPON_DMG = {
  netherite_axe: 10,
  stone_axe: 9,
  iron_axe: 9,
  diamond_axe: 9,
  netherite_sword: 8,
  wooden_axe: 7,
  golden_axe: 7,
  diamond_sword: 7,
  iron_sword: 6,
  stone_sword: 5,
  wooden_sword: 4,
  golden_sword: 4,
};

// hunt weapon order: stone_axe > iron_axe > any axe (by dmg) > any sword —
// the 9dmg axe line is what turns a chase into a single swing
export function pickHuntWeapon(items) {
  const names = new Set((items || []).map((i) => i?.name).filter(Boolean));
  for (const want of ["stone_axe", "iron_axe"]) if (names.has(want)) return want;
  const best = (suffix) =>
    [...names]
      .filter((n) => n.endsWith(suffix) && HUNT_WEAPON_DMG[n] != null)
      .sort((a, b) => HUNT_WEAPON_DMG[b] - HUNT_WEAPON_DMG[a])[0] || null;
  return best("_axe") || best("_sword");
}

export function huntWeaponDamage(weaponName) {
  return HUNT_WEAPON_DMG[weaponName] ?? 1; // bare hands
}

// a jump crit multiplies a charged hit by 1.5 — axe crit 13.5 one-shots
// cow/pig (10hp); the flat 9 already clears sheep (8) and chicken (4)
export function huntOneShot(weaponName, preyName, crit = false) {
  const hp = PREY_HP[preyName];
  return Number.isFinite(hp) && huntWeaponDamage(weaponName) * (crit ? 1.5 : 1) >= hp;
}

// walk each drop near the kill once — goto range 1 vacuums at arm's reach
async function huntPickup(bot, mcData, label, log) {
  const me = bot.entity.position;
  const drops = Object.values(bot.entities || {})
    .filter((e) => e && e !== bot.entity && e.name === "item" && e.position && e.position.distanceTo(me) < 12)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))
    .slice(0, 4);
  for (const d of drops) {
    await executeAction(
      bot,
      { type: "goto", x: Math.floor(d.position.x), y: Math.floor(d.position.y), z: Math.floor(d.position.z), range: 1, timeoutMs: 4000 },
      mcData
    ).catch(() => ({ ok: false }));
  }
  log?.(`[hunt] ${label} down${drops.length ? `, swept ${drops.length} drop(s)` : ""}`);
  return { ok: true, message: `${label} down` };
}

// Land-prey safety: a farm animal is only a bad target when it is standing
// in water (a swimming chicken can't be meleed from shore) or at a cliff lip
// the kill knockback and drops would go over. Everything else the hunt used
// to weigh — stale attack bans, "is it calm", approach bands — is how the
// bot starved beside a herd logging "no safe target nearby: cow".
function preyInWater(bot, entity) {
  return entity?.isInWater === true || entityInWater(bot, entity);
}

// the chase pushes prey away from us — a >6 drop in the column ~2 blocks
// past it is a lip the animal (and then the drops) go over
function preyAtCliffEdge(bot, entity) {
  if (!entity?.position || typeof bot.blockAt !== "function") return false;
  const me = bot.entity?.position;
  const p = entity.position;
  if (!me) return false;
  let dx = p.x - me.x;
  let dz = p.z - me.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.8) return false; // already on top of it — no flee direction
  dx /= len;
  dz /= len;
  const fx = Math.floor(p.x + dx * 2.0);
  const fz = Math.floor(p.z + dz * 2.0);
  const top = Math.floor(p.y);
  let open = 0;
  for (let y = top - 1; y >= top - 7; y--) {
    const b = bot.blockAt(new Vec3(fx, y, fz));
    if (!b) return false; // unloaded chunk — can't judge, don't reject
    if (!PASSABLE_BLOCK.test(b.name || "")) return false; // solid ground — no drop
    open += 1;
  }
  return open >= 6;
}

// Nearest named prey worth chasing: name + radius are the query, the only
// rejects are water and cliff edge. The attack ban drops to a soft
// preference — a 0-swing timeout banned the only cow in range, and every
// later hunt printed "no safe target" while it stood beside the starving bot.
function pickHuntPrey(bot, wanted, maxDistance, skipIds) {
  const me = bot.entity.position;
  let banned = null;
  const ranked = Object.values(bot.entities || {})
    .filter((e) => e && e !== bot.entity && e.position && e.isValid !== false)
    .filter((e) => e.type !== "player" && !e.username)
    .filter((e) => {
      const labels = [e.name, e.displayName].map(normalizeEntityName).filter(Boolean);
      if (!wanted || !labels.includes(wanted)) return false;
      if (WATER_CRITTERS.test(labels[0] || "")) return false;
      return true;
    })
    .map((e) => ({ e, d: distanceBetween(me, e.position) }))
    .filter((c) => Number.isFinite(c.d) && c.d <= maxDistance)
    .sort((a, b) => a.d - b.d);
  for (const c of ranked) {
    if (preyInWater(bot, c.e) || preyAtCliffEdge(bot, c.e)) continue;
    if (c.e.id != null && skipIds?.has(c.e.id)) {
      if (!banned) banned = c.e;
      continue;
    }
    return c.e;
  }
  return banned;
}

// One-shot prey hunt: sprint-follow the animal (GoalFollow 1.2) and swing
// the moment it sits inside 3.0m with the attack meter charged (~1.25s —
// HUNT_CRIT). Two charged stone_axe hits drop a cow/pig (9dmg vs 10hp); no
// jump-crit gate — needing to be airborne was how hunts logged "timed out
// after 0 swing(s)". The chase stays bounded on purpose: off after
// maxSwings or once it leaks past the leash, because rotating to the next
// prey beats a 60s tail-chase. Same {ok,message} contract as
// executeAction({type:"attack"}) so hunt loops drop it in unchanged.
export async function huntPassive(bot, action, mcData, log) {
  const wanted = normalizeEntityName(action.name || action.mob || action.entity);
  const maxDistance = finiteNumber(action.maxDistance, 32, 3, 60);
  // ~12s total: the approach plus up to 3 charged swings. A longer leash is
  // just a slower stall — hit #4 never lands on a sprinting animal.
  const boundMs = Math.min(finiteNumber(action.maxDurationMs ?? action.timeoutMs, 12000, 1000, 60000), 12000);
  bot._attackBan = bot._attackBan || new Map();
  for (const [id, until] of bot._attackBan) if (until < Date.now()) bot._attackBan.delete(id);
  let target = pickHuntPrey(bot, wanted, maxDistance, bot._attackBan);
  if (!target) return { ok: false, message: `no safe target nearby: ${wanted || "prey"}` };
  const label = target.username || target.name || wanted || "prey";
  const targetId = target.id;

  const weaponName = pickHuntWeapon(bot.inventory.items());
  if (weaponName) {
    try {
      const item = findInventoryItem(bot, weaponName);
      if (item && bot.heldItem?.name !== weaponName) {
        await withTimeout(bot.equip(item, "hand"), 5000, "hunt equip timeout");
      }
    } catch {
      /* hunt on with whatever is held */
    }
  }
  // 3 swings covers every real kill: charged axe = one-shot, a surviving
  // 10hp animal takes exactly 2. Bare hands need ~hp pokes on a chicken —
  // keep a small cap and let the 12s bound do the rest.
  const maxSwings = weaponName ? 3 : Math.min(Math.ceil((PREY_HP[wanted] ?? 10) / 1) + 2, 6);
  const deadline = Date.now() + boundMs;
  // the cooldown also gates the FIRST swing — equipping mid-charge does not
  // reset the meter, and an early poke is the panic trigger being removed
  let nextSwingAt = Date.now() + HUNT_CRIT;
  let swings = 0;
  let closedOnce = false; // 25m abort leash arms only after first contact —
  // otherwise a 50m basin chicken would abort before we ever reach it
  let followAt = 0; // re-issue throttle: the dynamic GoalFollow tracks a
  // moving animal between refreshes — spamming setGoal every 140ms forced a
  // fresh A* each tick and the bot stutter-stepped at 0 swings forever
  let sprintOn = false;
  const setSprint = (on) => {
    if (sprintOn === on) return;
    sprintOn = on;
    try {
      bot.setControlState("sprint", on);
    } catch {
      /* no control */
    }
  };
  try {
    while (Date.now() < deadline) {
      target = bot.entities[targetId];
      if (!target || target.isValid === false) {
        // vanished right after a swing = the kill landed; gone from afar is
        // a despawn/unload — there is no corpse to sweep
        if (swings > 0) return await huntPickup(bot, mcData, label, log);
        return { ok: false, message: `prey ${label} disappeared` };
      }
      const dist = distanceBetween(bot.entity.position, target.position);
      if (dist <= 3.1) closedOnce = true;
      const leash = closedOnce ? 25 : maxDistance + 4;
      if (!Number.isFinite(dist) || dist > leash) {
        bot._attackBan.set(targetId, Date.now() + 60000);
        return { ok: false, message: `prey ${label} escaped (${round1(dist)}m)` };
      }
      if (preyInWater(bot, target)) {
        // it bolted into a lake mid-chase — melee can't follow a swimmer,
        // the same reject the pick filter applies
        bot._attackBan.set(targetId, Date.now() + 60000);
        return { ok: false, message: `prey ${label} took to water` };
      }
      if (dist > 3.0) {
        // follow the animal itself, sprint: GoalFollow tracks a moving
        // target every physics tick — the old re-issued GoalNear aimed at a
        // stale intercept point and never closed the last meter
        if (Date.now() >= followAt) {
          bot.pathfinder.setGoal(new goals.GoalFollow(target, 1.2), true);
          followAt = Date.now() + 800;
        }
        setSprint(true);
        await sleep(120);
        continue;
      }
      setSprint(false); // sprint hits fling prey — flat charged swings keep it close
      bot.pathfinder.setGoal(null);
      if (Date.now() < nextSwingAt) {
        // meter still charging — recheck distance each chunk so a drifting
        // animal re-enters the follow instead of idling the bot in place
        await sleep(Math.min(nextSwingAt - Date.now(), 200));
        continue;
      }
      const aim = target.position.offset(0, Math.max(0.5, (target.height || 1.2) * 0.7), 0);
      await bot.lookAt(aim, true).catch(() => {});
      await Promise.resolve(bot.attack(target));
      swings += 1;
      nextSwingAt = Date.now() + HUNT_CRIT;
      await sleep(300); // let the server resolve the kill and spawn the drops
      const alive = bot.entities[targetId] && bot.entities[targetId].isValid !== false;
      if (!alive) return await huntPickup(bot, mcData, label, log);
      if (swings >= maxSwings) {
        bot._attackBan.set(targetId, Date.now() + 60000);
        return { ok: false, message: `prey ${label} survived ${swings} swing(s)` };
      }
    }
    // ban whatever outlasted the budget — a retry should pick the next
    // nearest animal, not re-walk the same 55m it just failed to reach
    bot._attackBan.set(targetId, Date.now() + 60000);
    return { ok: false, message: `hunt ${label} timed out after ${swings} swing(s)` };
  } finally {
    setSprint(false);
    try {
      bot.pathfinder.setGoal(null);
    } catch {
     
    }
  }
}

async function smeltItems(bot, action) {
  const inputName = action.input || action.item || action.name;
  const requested = normalizeActionCount(action.count, 1, 16);
  if (!inputName) return { ok: false, message: "smelt needs input item" };
  if (!requested) return { ok: false, message: "smelt count must be 1..16" };

  const furnaceBlock = findActionBlock(bot, action, FURNACE_BLOCKS, action.furnace || "furnace", 32);
  if (!furnaceBlock) return { ok: false, message: "no furnace/blast_furnace/smoker nearby" };
  await approachBlock(bot, furnaceBlock, 30000);

  let furnace = null;
  try {
    furnace = await withTimeout(Promise.resolve(bot.openFurnace(furnaceBlock)), 8000, "open furnace timeout");

    // A retry should recover completed output before trying to add another batch.
    const ready = furnace.outputItem();
    if (ready) {
      const expected = String(action.output || "");
      if (expected && !itemNameMatches(ready.name, expected)) {
        return { ok: false, message: `furnace output is ${ready.name}, expected ${expected}` };
      }
      const taken = await withTimeout(furnace.takeOutput(), 8000, "take furnace output timeout");
      return { ok: true, message: `took smelted ${taken?.name || ready.name} x${taken?.count || ready.count}` };
    }

    const existingInput = furnace.inputItem();
    if (existingInput && !itemNameMatches(existingInput.name, inputName)) {
      return { ok: false, message: `furnace is busy with ${existingInput.name}` };
    }
    const inventoryInput = findInventoryItem(bot, inputName);
    const addCount = inventoryInput ? Math.min(requested, inventoryInput.count) : 0;
    const batchCount = addCount || Math.min(requested, existingInput?.count || 0);
    if (!batchCount) return { ok: false, message: `no ${inputName} to smelt` };

    const existingFuel = furnace.fuelItem();
    const fuel = chooseFuel(bot, action.fuel, existingFuel?.name);
    // burn math in SMELT units: the lit item covers alreadyBurningFor, the
    // stacked fuel covers fuelAlready*existingCap, and only the rest comes
    // out of the added stack at its own rate. Counting fuelNeeded in the
    // existing fuel's units over-buys (stick left in the box -> 7 planks for
    // 4 smelts) or under-fuels (coal left + planks added) and the batch
    // times out.
    const existingCap = fuelCapacity(existingFuel?.name);
    const addCap = fuelCapacity(fuel?.name);
    const alreadyBurningFor = Math.max(0, Math.floor((Number(furnace.fuelSeconds) || 0) / 10));
    const covered = alreadyBurningFor + (existingFuel?.count || 0) * existingCap;
    const uncovered = Math.max(0, batchCount - covered);
    const fuelToAdd = uncovered > 0 ? Math.ceil(uncovered / Math.max(addCap, 0.25)) : 0;
    if (fuelToAdd > 0 && (!fuel || fuel.count < fuelToAdd)) {
      return { ok: false, message: `not enough fuel for ${batchCount} ${inputName}` };
    }

    if (fuelToAdd > 0 && fuel?.count >= fuelToAdd) {
      await withTimeout(furnace.putFuel(fuel.type, fuel.metadata, fuelToAdd), 8000, "put fuel timeout");
    }
    if (addCount > 0) {
      await withTimeout(
        furnace.putInput(inventoryInput.type, inventoryInput.metadata, addCount),
        8000,
        "put furnace input timeout"
      );
    }

    const timeoutMs = finiteNumber(action.timeoutMs, batchCount * 11000 + 15000, 15000, 180000);
    // the cook can sit 3min inside a hostile cave — a cave spider ate the
    // bot mid-smelt at 131,-48,94 (run_20261120_1129) because the wait
    // loop never looked at hp. Any fresh damage ends the wait; the batch
    // keeps burning and a retry picks the output back up.
    const hpSmelt = bot.health ?? 20;
    let hurt = false;
    try {
      await waitFor(
        () => {
          if ((bot.health ?? hpSmelt) < hpSmelt) { hurt = true; return true; }
          const output = furnace.outputItem();
          return output && output.count >= batchCount;
        },
        timeoutMs,
        500,
        `smelting timeout for ${inputName}`
      );
    } catch (err) {
      if (hurt) return { ok: false, message: `hurt interrupt while smelting ${inputName}`, hurt: true };
      throw err;
    }
    if (hurt) return { ok: false, message: `hurt interrupt while smelting ${inputName}`, hurt: true };
    const output = furnace.outputItem();
    const expected = String(action.output || "");
    if (expected && output && !itemNameMatches(output.name, expected)) {
      return { ok: false, message: `smelt produced ${output.name}, expected ${expected}` };
    }
    const taken = await withTimeout(furnace.takeOutput(), 8000, "take furnace output timeout");
    return { ok: true, message: `smelted ${inputName} -> ${taken?.name || output?.name} x${taken?.count || output?.count}` };
  } finally {
    try {
      furnace?.close();
    } catch {
      /* ignore close errors */
    }
  }
}

// -- Bucket source/swap predicates ------------------------------------------
// 1.21.1 fluid states carry `level` inside the block state (0=source,
// 1-7 flowing, 8-15 falling). stateProperties||getProperties() is that
// field; `metadata===0` is a legacy id that no longer means "source" and
// false-positives on cells the server refuses to scoop.
export function fluidLevelOf(block) {
  const p = block?.stateProperties || block?.getProperties?.() || {};
  const n = Number(p.level);
  return Number.isFinite(n) ? n : null;
}

export function isWaterSource(block) {
  return block?.name === "water" && fluidLevelOf(block) === 0;
}

export function isLavaSource(block) {
  return block?.name === "lava" && fluidLevelOf(block) === 0;
}

// The inventory swap a bucket click must produce, or null when the click
// carries no bucket contract: empty `bucket` on water/lava -> `<fluid>_bucket`;
// a filled *_bucket emptied anywhere -> `bucket`. Milk is excluded on
// purpose: drinking is aborted by deactivateItem before it returns a bucket.
export function bucketSwapTarget(itemName, blockName) {
  const item = String(itemName || "").toLowerCase();
  const block = String(blockName || "").toLowerCase();
  if (item === "bucket" && /^(water|lava)$/.test(block)) return `${block}_bucket`;
  if (/^(water|lava|powder_snow|cod|salmon|pufferfish|tropical_fish|axolotl|tadpole)_bucket$/.test(item)) return "bucket";
  return null;
}

// Buckets that empty back into `bucket` when poured (use_item scoop targets
// this set too — fish buckets land as water).
const FILLED_BUCKET_RE = /^(water|lava|powder_snow|cod|salmon|pufferfish|tropical_fish|axolotl|tadpole)_bucket$/;

// equip() resolves before the server confirms the held-slot swap, so a stale
// hand clicks the world with the previous item — the interaction does
// nothing and the desynced click still looked like a use. Re-check heldItem,
// re-equip once, then let the caller decide (same recheck `place` does).
async function equipVerified(bot, item, dest = "hand") {
  await withTimeout(bot.equip(item, dest), 6000, "equip timeout");
  if (dest !== "hand") return true; // heldItem mirrors the main hand only
  if (bot.heldItem?.name === item.name) return true;
  await sleep(150);
  if (bot.heldItem?.name === item.name) return true;
  try {
    await withTimeout(bot.equip(item, dest), 6000, "equip timeout");
    await sleep(150);
  } catch {
    /* fall through to the verdict */
  }
  return bot.heldItem?.name === item.name;
}

function countInv(bot, name) {
  return bot.inventory.items().filter((i) => i.name === name).reduce((n, i) => n + i.count, 0);
}

async function useHeldItem(bot, action) {
  const itemName = action.item || action.name;
  let item = null;
  if (itemName) {
    item = findInventoryItem(bot, itemName);
    if (!item) return { ok: false, message: `no item ${itemName}` };
    if (!(await equipVerified(bot, item, action.offHand ? "off-hand" : "hand"))) {
      return { ok: false, message: `equip desync: held=${bot.heldItem?.name || "empty"} want=${item.name}` };
    }
  }
  if (!bot.heldItem && !action.offHand) return { ok: false, message: "no held item to use" };

  const target = vecFromAction(action);
  if (target) await bot.lookAt(target.offset(0.5, 0.5, 0.5), true);
  // A bucket's use_item is only "done" when the inventory swap lands — the
  // server re-raycasts the scoop/pour itself and silently ignores a click
  // whose aim or held slot is wrong, so it is verified like useWorldBlock.
  const heldName = item?.name || bot.heldItem?.name || "";
  const filledCount = () => bot.inventory.items().filter((i) => FILLED_BUCKET_RE.test(i.name)).reduce((n, i) => n + i.count, 0);
  const beforeEmpty = countInv(bot, "bucket");
  const beforeFilled = filledCount();
  await Promise.resolve(bot.activateItem(Boolean(action.offHand)));
  const durationMs = finiteNumber(action.durationMs, 120, 50, 5000);
  await sleep(durationMs);
  bot.deactivateItem();
  if (heldName === "bucket") {
    for (let t = 0; t < 8 && filledCount() <= beforeFilled && countInv(bot, "bucket") >= beforeEmpty; t++) await sleep(150);
    if (filledCount() <= beforeFilled && countInv(bot, "bucket") >= beforeEmpty) {
      return { ok: false, message: "bucket did not fill (no fluid source in the use ray)" };
    }
  } else if (FILLED_BUCKET_RE.test(heldName)) {
    for (let t = 0; t < 8 && countInv(bot, "bucket") <= beforeEmpty; t++) await sleep(150);
    if (countInv(bot, "bucket") <= beforeEmpty) {
      return { ok: false, message: `${heldName} was not poured out` };
    }
  }
  return { ok: true, message: `used ${itemName || bot.heldItem?.name || "held item"}` };
}

// Enclosed lava pools read in findBlocks but give the scoop no shore and
// no path — every deepslate-depth pool banned "unscoopable" in the
// run_20261120 series. Drill a keyhole instead: stand on an open cube
// STRICTLY above the pool's surface level within ~4m of the source, open
// the <=3 solid cells the aim ray passes through, then let the caller's
// reach+LOS check pass and scoop down through the window. Staying above
// the lava level means drilled cells can only fill with lava BELOW the
// bot's floor — the keyhole can flood and the feet stay dry.
const KEYHOLE_NO_DIG = /^(obsidian|crying_obsidian|bedrock|reinforced_deepslate|end_portal|end_portal_frame|barrier|command_block|structure_block|structure_void|jigsaw|spawner|trial_spawner|vault|chest|.*_chest|furnace|.*shulker|respawn_anchor|lodestone|beacon|conduit|enchanting_table|ender_chest|decorated_pot|suspicious_gravel|suspicious_sand)$/;
async function lavaKeyhole(bot, src, aimClear, hurt = null) {
  if (!bot?.entity?.position) return false;
  const eye0 = bot.entity.position.offset(0, 1.62, 0);
  const dst = src.offset(0.5, 0.5, 0.5);
  const cands = [];
  bot._keyholeNote = "no stand";
  for (let dx = -4; dx <= 4; dx++) {
    for (let dy = -1; dy <= 4; dy++) {
      for (let dz = -4; dz <= 4; dz++) {
        const p = src.offset(dx, dy, dz).floored();
        if (p.y < src.y) continue; // never beside/below pool level — lava floods sideways
        if (p.offset(0.5, 0.5, 0.5).distanceTo(dst) > 4.0) continue;
        const b = bot.blockAt(p);
        if (!b || b.boundingBox === "block" || /^(lava|water)$/.test(b.name)) continue;
        const under = bot.blockAt(p.offset(0, -1, 0));
        if (!under || under.boundingBox !== "block" || under.name === "lava") continue;
        const head = bot.blockAt(p.offset(0, 1, 0));
        if (!head || head.boundingBox === "block") continue;
        // a same-level stand must not touch lava on any flat side — the
        // source spreads into open neighbors, so a lip cell floods
        if (p.y === src.y) {
          let flooded = false;
          for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nb2 = bot.blockAt(p.offset(fx, 0, fz));
            if (nb2 && nb2.name === "lava") { flooded = true; break; }
          }
          if (flooded) continue;
        }
        cands.push(p);
      }
    }
  }
  cands.sort((a, b) => a.offset(0.5, 0.5, 0.5).distanceTo(eye0) - b.offset(0.5, 0.5, 0.5).distanceTo(eye0));
  for (const stand of cands.slice(0, 5)) {
    // ray-march the stand's eye to the source centre — collect the solid
    // cells blocking the aim; 1-3 diggable cells = a drillable window
    const eye = stand.offset(0.5, 1.62, 0.5);
    const len = dst.distanceTo(eye);
    if (len < 0.75) continue;
    const steps = Math.ceil(len * 2);
    const wall = [];
    let bad = false;
    for (let i = 1; i < steps; i += 1) {
      const p = eye.offset((dst.x - eye.x) * (i / steps), (dst.y - eye.y) * (i / steps), (dst.z - eye.z) * (i / steps)).floored();
      if (p.equals(stand) || p.equals(src) || p.equals(stand.offset(0, -1, 0))) continue;
      const b = bot.blockAt(p);
      if (b && b.boundingBox === "block" && !/^(lava|water)$/.test(b.name)) {
        if (KEYHOLE_NO_DIG.test(b.name)) { bad = true; break; }
        if (!wall.some((w) => w.equals(p))) wall.push(p);
        if (wall.length > 3) { bad = true; break; }
      }
    }
    if (bad) { bot._keyholeNote = "thick/bad wall"; continue; }
    // no wall cells = the stand already sees the source — just go scoop
    if (!wall.length) {
      const w0 = await goto(bot, new goals.GoalNear(stand.x, stand.y, stand.z, 1), 8000).catch((e) => ({ ok: false, message: e?.message || String(e) }));
      if (bot.entity?.isInLava || hurt?.()) { bot._keyholeNote = "hurt"; return false; }
      const nb0 = bot.blockAt(src);
      if (nb0 && nb0.name === "lava" && aimClear(nb0.position)) { bot._keyholeNote = "sightline"; return true; }
      bot._keyholeNote = "los read off";
      continue;
    }
    // every window cell must be inside arm's reach of the stand
    if (wall.some((w) => w.offset(0.5, 0.5, 0.5).distanceTo(eye) > 4.3)) { bot._keyholeNote = "wall far"; continue; }
    // same-level stands need a >=2-cell buffer between the drilled window
    // and the feet — drilled lava flows ~1.5s/cell, so 2 open cells buys
    // ~3s for the scoop before the corridor floods the bot
    if (stand.y === src.y && wall.some((w) => Math.abs(w.x - stand.x) + Math.abs(w.z - stand.z) + Math.abs(w.y - stand.y) < 2)) {
      bot._keyholeNote = "window too close";
      continue;
    }
    const w = await goto(bot, new goals.GoalNear(stand.x, stand.y, stand.z, 1), 8000).catch((e) => ({ ok: false, message: e?.message || String(e) }));
    if (bot.entity?.isInLava || hurt?.()) { bot._keyholeNote = "hurt"; return false; }
    if (bot.entity?.position?.floored().distanceTo(stand) > 1.9) { bot._keyholeNote = "no path"; continue; }
    // drill near-first so the window opens progressively toward the lava.
    // bot.dig — NOT the dig action: its GoalNear(block,3) wander walked the
    // bot onto the pool lip and it died in lava (run_20261120_0921 death at
    // 136,-55,116). Staying on the stand keeps the feet where the scan put
    // them. Bail the moment the bot is standing in lava.
    wall.sort((a, b) => a.offset(0.5, 0.5, 0.5).distanceTo(eye) - b.offset(0.5, 0.5, 0.5).distanceTo(eye));
    for (const c of wall) {
      if (bot.entity?.isInLava || hurt?.()) { bot._keyholeNote = "hurt"; return false; }
      const cb = bot.blockAt(c);
      if (!cb || cb.boundingBox !== "block" || /^(lava|water)$/.test(cb.name)) continue;
      try {
        await withTimeout(equipBestTool(bot, cb), 8000, "equip tool timeout").catch(() => {});
        await withTimeout(bot.dig(cb), 20000, "keyhole dig timeout");
      } catch {
        /* an unexposed face or a slow cube just stays solid */
      }
    }
    // window live = source still a source and the aim ray is clear of solids
    const nb = bot.blockAt(src);
    if (nb && nb.name === "lava" && aimClear(nb.position)) { bot._keyholeNote = `drilled ${wall.length}`; return true; }
    bot._keyholeNote = "drill blocked";
  }
  return false;
}

async function useWorldBlock(bot, action) {
  const wanted = action.block || action.target || action.name;
  const itemName = action.item;
  const wantedL = String(wanted || "").toLowerCase();
  const itemL = String(itemName || "").toLowerCase();
  const direction = faceVec(action.face || "top");
  const isSource = (b) => (wantedL === "water" ? isWaterSource(b) : wantedL === "lava" ? isLavaSource(b) : false);
  // Scooping a fluid with an empty bucket only works on a SOURCE block
  // (level 0): the server's bucket ray ignores flowing cells, so a plain
  // name match clicked river edges and reported ok with the bucket still
  // empty — the caller then looped the dip forever. Each attempt re-verifies
  // source+reach+LOS, and a miss retries on a DIFFERENT source cell.
  if (/^(water|lava)$/.test(wantedL) && itemL === "bucket") {
    const filledAs = `${wantedL}_bucket`;
    const maxDistance = finiteNumber(action.maxDistance, 32, 2, 64);
    const at = vecFromAction(action);
    const candidates = at
      ? [bot.blockAt(at)].filter(Boolean)
      : (bot.findBlocks({
          matching: (b) => {
            if (!b || b.name !== wantedL || !isSource(b)) return false;
            if (wantedL !== "water") return true;
            const p = b.position;
            // isBlockInSection calls this with section block entries that
            // have no position — the name+level match already passed, so
            // let the geometric pass re-check the real block later
            if (!p) return true;
            // scoopable from where the bot already stands: no walk, so no
            // shore is needed at all — a visible open pool within reach is
            // the safest source there is (and keeps mocks/tests honest)
            const dst0 = p.offset(0.5, 0.5, 0.5);
            const eye0 = bot.entity?.position?.offset(0, 1.62, 0);
            if (eye0 && dst0.distanceTo(eye0) <= 4.2) {
              const steps0 = Math.ceil(dst0.distanceTo(eye0) * 2);
              let clear0 = true;
              for (let i = 1; i < steps0; i += 1) {
                const q = eye0.offset((dst0.x - eye0.x) * (i / steps0), (dst0.y - eye0.y) * (i / steps0), (dst0.z - eye0.z) * (i / steps0)).floored();
                const hb = bot.blockAt(q);
                if (hb && hb.boundingBox === "block") { clear0 = false; break; }
              }
              if (clear0) return true;
            }
            // Nearest-first. The fall at 93,-44,123 is unreachable and has
            // no stand; it filled the attempt budget before the open pool.
            let shore = false;
            for (let dy = -1; dy <= 1 && !shore; dy++) {
              for (let dx = -2; dx <= 2 && !shore; dx++) {
                for (let dz = -2; dz <= 2 && !shore; dz++) {
                  let n = null;
                  let body = null;
                  let under = null;
                  let head = null;
                  try {
                    n = bot.blockAt(p.offset(dx, dy, dz));
                    // a lava cell disqualifies THAT offset as a stand —
                    // it must not veto the whole source: pool-edge water
                    // always sits next to lava somewhere in the scan box
                    if (n && /lava|magma|fire/.test(n.name || "")) continue;
                    body = bot.blockAt(p.offset(dx, dy, dz));
                    under = bot.blockAt(p.offset(dx, dy - 1, dz));
                    head = bot.blockAt(p.offset(dx, dy + 1, dz));
                  } catch {
                    continue;
                  }
                  if (!body || !under) continue;
                  if (body.boundingBox === "block") continue;
                  if (/lava|water|bubble|kelp|seagrass/.test(body.name || "")) continue;
                  if (under.boundingBox !== "block" || /lava|water/.test(under.name || "")) continue;
                  if (head && head.boundingBox === "block") continue;
                  shore = true;
                }
              }
            }
            return shore;
          },
          maxDistance,
          count: 8,
        }) || []).map((p) => bot.blockAt(p)).filter(Boolean);
    // The waterfall at 94,-45,123 sits on lava — scooping it walked the bot
    // into the pocket. Safety lives in the dry-stand requirement above plus
    // the approach's own lava abort; a separate per-source lava veto also
    // blacklists every staged mold re-dip (that water is lava-adjacent BY
    // CONSTRUCTION — the cast pours water onto lava), which starved live
    // sheets to "no safe water source within 32m".
    const usable = candidates;
    if (!usable.length) {
      return {
        ok: false,
        message: at ? `no safe ${wantedL} source at ${formatPos(at)}` : `no safe ${wantedL} source within ${maxDistance}m`,
      };
    }
    // exact name: findInventoryItem's substring fallback would click the
    // lake with a water_bucket — only a bare empty bucket scoops.
    const item = bot.inventory.items().find((i) => i.name === "bucket");
    if (!item) return { ok: false, message: "no empty bucket" };
    const tried = new Set();
    let keyholeTried = false;
    let hpWatch = bot.health ?? 20;
    let last = `no usable ${wantedL} source`;
    // Fluids have no collision shape — canSeeBlock's raycast passes through
    // the source's empty bounding box and reports the cell behind it, so
    // every plainly-visible source read "unreachable". Fluids are ray-
    // transparent themselves: LOS here only means "no full block in the
    // aim line".
    const aimClear = (pos) => {
      const eye = bot.entity.position.offset(0, 1.62, 0);
      const dst = pos.offset(0.5, 0.5, 0.5);
      const len = dst.distanceTo(eye);
      if (len < 0.75) return true;
      const steps = Math.ceil(len * 2);
      for (let i = 1; i < steps; i += 1) {
        const p = eye.offset((dst.x - eye.x) * (i / steps), (dst.y - eye.y) * (i / steps), (dst.z - eye.z) * (i / steps)).floored();
        const b = bot.blockAt(p);
        if (b && b.boundingBox === "block" && !b.position.equals(pos)) return false;
      }
      return true;
    };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const me = bot.entity.position;
      const fresh = usable
        .filter((b) => b?.position && (at || !tried.has(formatPos(b.position))))
        .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
      if (!fresh.length) break;
      let block = bot.blockAt(fresh[0].position) || fresh[0];
      // run_20261120_0953: a zombie chewed hp 18→0 inside the 30-60s scoop
      // sequence — the walk/drill/click chain had no hurt watch. Any hp
      // loss hands the tick back to the caller's defense.
      if ((bot.health ?? hpWatch) < hpWatch) { last = "hurt interrupt"; break; }
      hpWatch = bot.health ?? hpWatch;
      tried.add(formatPos(block.position));
      // live re-read: the scanned source may have been drained or replaced
      // between the findBlocks pass and this attempt
      if (!isSource(block)) {
        last = `${block?.name || "air"} at ${formatPos(block.position)} is not a source`;
        continue;
      }
      // reach + LOS: a dip through a wall or past 4.2m sends a click the
      // server ignores — the old code then reported ok anyway. Bounded walk
      // first, then gate the click on what the bot can actually see.
      if (distanceBetween(me, block.position.offset(0.5, 0.5, 0.5)) > 4.2) {
        // Never goal ON the source cell (run_20261120_034436): GoalNear(2)
        // to a pool source lands the bot inside the lava — every approach
        // bailed "touched lava" while 5 m of pool edge sat unscooped. Walk
        // the nearest STANDABLE shore cell inside click reach instead:
        // open cube over a solid non-lava floor within ~3.4 m of the source.
        const src = block.position.offset(0.5, 0.5, 0.5);
        const meF = bot.entity.position.floored();
        let shore = null;
        let shScore = Infinity;
        for (let dx = -3; dx <= 3; dx++) {
          for (let dz = -3; dz <= 3; dz++) {
            for (let dy = -1; dy <= 2; dy++) {
              const p = block.position.offset(dx, dy, dz).floored();
              const b = bot.blockAt(p);
              // Water is not a shore. GoalNear onto the source cell is how
              // the dip at 107,-55,126 fell into the column and never filled.
              if (!b || b.boundingBox === "block" || /lava|water|bubble|kelp|seagrass/.test(b.name || "")) continue;
              const under = bot.blockAt(p.offset(0, -1, 0));
              if (!under || under.boundingBox !== "block" || /lava|water/.test(under.name || "")) continue;
              const head = bot.blockAt(p.offset(0, 1, 0));
              if (!head || head.boundingBox === "block") continue;
              const sd = p.offset(0.5, 0.5, 0.5).distanceTo(src);
              if (sd > 3.4) continue;
              const score = meF.distanceTo(p) + Math.abs(dy) * 2;
              if (score < shScore) {
                shScore = score;
                shore = p;
              }
            }
          }
        }
        if (shore) {
          await goto(bot, new goals.GoalNear(shore.x, shore.y, shore.z, 1.5), 15000).catch(() => {});
        } else if (wantedL !== "water") {
          await goto(bot, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 2), 15000).catch(() => {});
        } else {
          last = `no dry shore for ${formatPos(block.position)}`;
          continue;
        }
        block = bot.blockAt(block.position) || block;
        // the walk to a lava edge can drop straight into the pool — the
        // step-in is this scoop's failure, not a re-path reason
        if (bot.entity?.isInLava) {
          last = `approach touched lava near ${formatPos(block.position)}`;
          break;
        }
        if ((bot.health ?? hpWatch) < hpWatch) { last = "hurt interrupt"; break; }
        hpWatch = bot.health ?? hpWatch;
      }
      const dist = distanceBetween(bot.entity.position, block.position.offset(0.5, 0.5, 0.5));
      const los = aimClear(block.position);
      if ((!isSource(block) || dist > 4.2 || !los) && wantedL === "lava" && !keyholeTried) {
        keyholeTried = true;
        // enclosed pool: drill a <=3-cell window above pool level into the
        // aim ray, then fall through to the same reach check
        const hp0 = bot.health ?? 20;
        await lavaKeyhole(bot, block.position, aimClear, () => (bot.health ?? hp0) < hp0).catch(() => false);
        block = bot.blockAt(block.position) || block;
        if ((bot.health ?? hpWatch) < hpWatch) { last = "hurt interrupt"; break; }
        hpWatch = bot.health ?? hpWatch;
      }
      const dist2 = distanceBetween(bot.entity.position, block.position.offset(0.5, 0.5, 0.5));
      const los2 = aimClear(block.position);
      if (!isSource(block) || dist2 > 4.2 || !los2) {
        last = `source at ${formatPos(block.position)} unreachable (d=${round1(dist2)} los=${los2}${bot._keyholeNote ? ` kh=${bot._keyholeNote}` : ""})`;
        continue;
      }
      if (!(await equipVerified(bot, item, "hand"))) {
        return { ok: false, message: `equip desync: held=${bot.heldItem?.name || "empty"} want=bucket` };
      }
      const before = countInv(bot, filledAs);
      const beforeWater = countInv(bot, "water_bucket");
      const beforeLava = countInv(bot, "lava_bucket");
      // the server's use-ray treats a source fluid as a hit — aiming at
      // the centre can land on a water source or a different face first,
      // which fills the WRONG bucket and reads as "did not fill"
      // (run_20261120_0954: 3 cells refused). Walk candidate aim points
      // inside the cell and click only where the first ray hit is a
      // matching fluid source.
      const aimPoints = [block.position.offset(0.5, 0.5, 0.5)];
      for (const [ox, oy, oz] of [[0.5, 0.75, 0.5], [0.5, 0.25, 0.5], [0.25, 0.5, 0.5], [0.75, 0.5, 0.5], [0.5, 0.5, 0.25], [0.5, 0.5, 0.75]]) {
        aimPoints.push(block.position.offset(ox, oy, oz));
      }
      const firstHit = (ap) => {
        const eye = bot.entity.position.offset(0, 1.62, 0);
        const len = ap.distanceTo(eye);
        if (len < 0.75) return null;
        const steps = Math.ceil(len * 4);
        for (let i = 1; i <= steps; i += 1) {
          const p = eye.offset((ap.x - eye.x) * (i / steps), (ap.y - eye.y) * (i / steps), (ap.z - eye.z) * (i / steps)).floored();
          const b = bot.blockAt(p);
          if (!b) continue;
          if (b.boundingBox === "block") return b;
          if ((b.name === "lava" || b.name === "water") && fluidLevelOf(b) === 0) return b;
        }
        return null;
      };
      let aimed = null;
      let blocker = null;
      for (const ap of aimPoints) {
        const hit = firstHit(ap);
        if (hit && hit.name === wantedL && isSource(hit)) { aimed = ap; break; }
        if (hit && !blocker) blocker = hit;
      }
      if (!aimed) {
        last = `no aim into source: first hit ${blocker ? `${blocker.name}@${formatPos(blocker.position)}` : "none"}`;
        continue;
      }
      // The scoop is a held-item use: aim at the source centre and
      // activateItem — the server raycasts the use itself. Paper ignores
      // activateBlock on a fluid entirely, which was the live failure.
      // The ~2s hold on the swim-up reflex keeps an in-water click from
      // being dragged off the source (same convention fillWaterBucket uses).
      bot._airHoldUntil = Date.now() + 2500;
      if (typeof bot.activateItem === "function") {
        try {
          await bot.lookAt?.(aimed, true);
          bot.activateItem();
          await sleep(120);
          bot.deactivateItem?.();
        } catch (err) {
          last = err.message || String(err);
        }
        for (let t = 0; t < 8 && countInv(bot, filledAs) <= before; t++) await sleep(150);
        if (countInv(bot, filledAs) > before) {
          return { ok: true, message: `filled ${filledAs} on ${block.name} at ${formatPos(block.position)}` };
        }
        if (countInv(bot, "water_bucket") > beforeWater && wantedL !== "water") {
          last = `scooped water instead of ${wantedL} at ${formatPos(block.position)}`;
          continue;
        }
        if (countInv(bot, "lava_bucket") > beforeLava && wantedL !== "lava") {
          last = `scooped lava instead of ${wantedL} at ${formatPos(block.position)}`;
          continue;
        }
      }
      for (let t = 0; t < 8 && countInv(bot, filledAs) <= before; t++) await sleep(150);
      if (countInv(bot, filledAs) <= before) {
        // last resort for a server that still takes a block click on the
        // fluid cell — harmless where such clicks are ignored
        try {
          await withTimeout(
            Promise.resolve(bot.activateBlock(block, direction, new Vec3(0.5, 0.5, 0.5))),
            5000,
            "use block timeout"
          );
        } catch {
          /* a refused click falls through to the fill check */
        }
        for (let t = 0; t < 6 && countInv(bot, filledAs) <= before; t++) await sleep(150);
      }
      if (countInv(bot, filledAs) > before) {
        return { ok: true, message: `filled ${filledAs} on ${block.name} at ${formatPos(block.position)}` };
      }
      last = `bucket did not fill on ${block.name} at ${formatPos(block.position)}`;
    }
    return { ok: false, message: `${wantedL} fill failed on ${tried.size} cell(s): ${last}` };
  }

  const block = findActionBlock(bot, action, null, wanted, finiteNumber(action.maxDistance, 32, 2, 64));
  if (!block || block.name === "air") return { ok: false, message: `block not found: ${wanted || "coords"}` };
  await approachBlock(bot, block, 30000);
  let item = null;
  if (itemName) {
    item = findInventoryItem(bot, itemName);
    if (!item) return { ok: false, message: `no item ${itemName}` };
    if (!(await equipVerified(bot, item, action.offHand ? "off-hand" : "hand"))) {
      return { ok: false, message: `equip desync: held=${bot.heldItem?.name || "empty"} want=${item.name}` };
    }
  }
  const expectSwap = item ? bucketSwapTarget(item.name, block.name) : null;
  const beforeEmpty = expectSwap === "bucket" ? countInv(bot, "bucket") : 0;
  await withTimeout(
    Promise.resolve(bot.activateBlock(block, direction, new Vec3(0.5, 0.5, 0.5))),
    8000,
    "use block timeout"
  );
  if (expectSwap === "bucket") {
    // Emptying a filled bucket (water pour for obsidian, lava pour into a
    // frame mold): the server re-raycasts the click target itself, so a
    // desynced hand or a blocked ray leaves the world unchanged while the
    // client still "clicked". Verify the swap AND that the fluid landed in
    // the cell the clicked face points at.
    const fluidName =
      item.name === "water_bucket" ? "water"
      : item.name === "lava_bucket" ? "lava"
      : item.name === "powder_snow_bucket" ? "powder_snow"
      : "water"; // fish buckets empty as water too
    const destPos = block.position.plus(direction);
    for (let t = 0; t < 8 && countInv(bot, "bucket") <= beforeEmpty; t++) await sleep(150);
    if (countInv(bot, "bucket") <= beforeEmpty) {
      return { ok: false, message: `${item.name} pour failed: bucket not emptied on ${block.name} at ${formatPos(block.position)}` };
    }
    for (let t = 0; t < 6 && bot.blockAt(destPos)?.name !== fluidName; t++) await sleep(150);
    if (bot.blockAt(destPos)?.name !== fluidName) {
      const got = bot.blockAt(destPos)?.name || "?";
      return {
        ok: false,
        message: `${item.name} poured ${got} not ${fluidName} at ${formatPos(destPos)} (face ${action.face || "top"} of ${formatPos(block.position)})`,
      };
    }
  }
  // activateBlock resolves on the click, not the result: an ender_eye that
  // didn't seat (stale reach, off-face click) still "succeeded". The frame's
  // own eye state is the only proof — poll briefly so the caller can retry.
  if (block.name === "end_portal_frame" && item?.name === "ender_eye") {
    let seated = frameHasEye(bot.blockAt(block.position));
    for (let t = 0; t < 8 && !seated; t++) {
      await sleep(150);
      seated = frameHasEye(bot.blockAt(block.position));
    }
    if (!seated) {
      return { ok: false, message: `eye not seated in frame at ${formatPos(block.position)}` };
    }
  }
  return {
    ok: true,
    message: `activated ${block.name} with ${itemName || "hand"} at ${formatPos(block.position)}; no placement is implied`,
  };
}

async function sleepInBed(bot, action) {
  let bed = null;
  const at = vecFromAction(action);
  if (at) bed = bot.blockAt(at);
  if (!bed) {
    bed = bot.findBlock({
      matching: (block) => block && (bot.isABed?.(block) || block.name.endsWith("_bed")),
      maxDistance: finiteNumber(action.maxDistance, 32, 2, 64),
    });
  }
  if (!bed || !(bot.isABed?.(bed) || bed.name.endsWith("_bed"))) {
    return { ok: false, message: "no bed nearby" };
  }
  await approachBlock(bot, bed, 30000);
  await withTimeout(Promise.resolve(bot.sleep(bed)), 10000, "sleep timeout");
  return { ok: true, message: `sleeping in ${bed.name} at ${formatPos(bed.position)}` };
}

async function useContainer(bot, action, type) {
  const wanted = action.container || action.block;
  const block = findActionBlock(
    bot,
    action,
    CONTAINER_BLOCKS,
    wanted,
    finiteNumber(action.maxDistance, 32, 2, 64)
  );
  if (!block) return { ok: false, message: `container not found: ${wanted || "nearest"}` };
  await approachBlock(bot, block, 30000);

  let window = null;
  try {
    window = await withTimeout(Promise.resolve(bot.openContainer(block)), 8000, "open container timeout");
    if (type === "container_list") {
      const contents = summarizeItems(window.containerItems());
      return {
        ok: true,
        message: `${block.name} contents: ${contents.length ? contents.join(", ") : "empty"}`,
        meta: { contents },
      };
    }

    const itemName = action.item || action.name;
    const count = normalizeActionCount(action.count, 1, 64);
    if (!itemName) return { ok: false, message: `${type} needs item` };
    if (!count) return { ok: false, message: `${type} count must be positive` };

    if (type === "container_take" || type === "container_withdraw") {
      const item = findNamedItem(window.containerItems(), itemName);
      if (!item) return { ok: false, message: `container has no ${itemName}` };
      const moved = Math.min(count, totalItemCount(window.containerItems(), item.type, item.metadata));
      await withTimeout(window.withdraw(item.type, item.metadata, moved, null), 10000, "container withdraw timeout");
      return { ok: true, message: `took ${item.name} x${moved} from ${block.name}` };
    }

    const item = findInventoryItem(bot, itemName);
    if (!item) return { ok: false, message: `inventory has no ${itemName}` };
    const moved = Math.min(count, totalItemCount(bot.inventory.items(), item.type, item.metadata));
    await withTimeout(window.deposit(item.type, item.metadata, moved, null), 10000, "container deposit timeout");
    return { ok: true, message: `put ${item.name} x${moved} into ${block.name}` };
  } finally {
    try {
      window?.close();
    } catch {
      /* ignore close errors */
    }
  }
}

function findActionBlock(bot, action, allowedNames, wantedName, maxDistance, extra) {
  const at = vecFromAction(action);
  if (at) return bot.blockAt(at);
  const wanted = String(wantedName || "").toLowerCase();
  return bot.findBlock({
    matching: (block) => {
      if (!block) return false;
      if (extra && !extra(block)) return false;
      if (wanted && itemNameMatches(block.name, wanted)) return true;
      if (!allowedNames) return false;
      return allowedNames.has(block.name) || (allowedNames === CONTAINER_BLOCKS && block.name.endsWith("_shulker_box"));
    },
    maxDistance,
  });
}

async function approachBlock(bot, block, timeoutMs) {
  if (distanceBetween(bot.entity.position, block.position) <= 3.5) return;
  const w = await goto(bot, new goals.GoalNear(block.position.x, block.position.y, block.position.z, 3), timeoutMs);
  if (w?.ok === false) {
    const err = new Error(w.message || w.reason);
    err.reason = w.reason;
    throw err;
  }
}

function findInventoryItem(bot, wantedName) {
  return findNamedItem(bot.inventory.items(), wantedName);
}

function findNamedItem(items, wantedName) {
  const wanted = String(wantedName || "").toLowerCase();
  return (
    items.find((item) => String(item.name || "").toLowerCase() === wanted) ||
    items.find((item) => String(item.name || "").toLowerCase().includes(wanted)) ||
    null
  );
}

function totalItemCount(items, type, metadata) {
  return items
    .filter((item) => item.type === type && (metadata == null || item.metadata === metadata))
    .reduce((sum, item) => sum + item.count, 0);
}

function summarizeItems(items) {
  const counts = new Map();
  for (const item of items || []) counts.set(item.name, (counts.get(item.name) || 0) + item.count);
  return [...counts.entries()].slice(0, 24).map(([name, count]) => `${name} x${count}`);
}

function itemNameMatches(actual, wanted) {
  const a = String(actual || "").toLowerCase();
  const w = String(wanted || "").toLowerCase();
  return Boolean(w) && (a === w || a.includes(w));
}

function fuelCapacity(name) {
  for (const [pattern, capacity] of FUEL_CAPACITY) {
    if (pattern.test(String(name || ""))) return capacity;
  }
  return 0;
}

function chooseFuel(bot, requestedName, existingName) {
  if (requestedName) return findInventoryItem(bot, requestedName);
  if (existingName) {
    const same = findInventoryItem(bot, existingName);
    if (same) return same;
  }
  const preferred = ["coal", "charcoal", "coal_block", "dried_kelp_block", "blaze_rod"];
  for (const name of preferred) {
    const item = findInventoryItem(bot, name);
    if (item) return item;
  }
  return bot.inventory.items().find((item) => fuelCapacity(item.name) > 0) || null;
}

const WEAPON_RANK = [
  "netherite_sword", "diamond_sword", "iron_sword", "stone_sword",
  "netherite_axe", "diamond_axe", "iron_axe", "stone_axe",
  "golden_sword", "wooden_sword", "golden_axe", "wooden_axe",
];
const TOOL_MAX_USES = {
  wooden: 59, golden: 32, stone: 131, iron: 250, diamond: 1561, netherite: 2031, shield: 336,
};
const WEAPON_RESERVE_USES = 48;

export function toolRemainingUses(item) {
  const name = String(item?.name || "");
  const material = name.split("_")[0];
  const max = Number(item?.maxDurability) || TOOL_MAX_USES[material] || 131;
  if (item?.durabilityUsed != null) return Math.max(0, max - Number(item.durabilityUsed));
  if (item?.durability != null) return Number(item.durability);
  return max;
}

export async function equipBestWeapon(bot, requestedName) {
  const requested = requestedName ? findInventoryItem(bot, requestedName) : null;
  if (requestedName && !requested) throw new Error(`no weapon ${requestedName}`);
  const candidates = bot.inventory.items().filter((item) => /_(sword|axe)$/.test(item.name));
  candidates.sort((a, b) => {
    const aLow = toolRemainingUses(a) <= WEAPON_RESERVE_USES;
    const bLow = toolRemainingUses(b) <= WEAPON_RESERVE_USES;
    if (aLow !== bLow) return aLow ? 1 : -1;
    const ia = WEAPON_RANK.indexOf(a.name);
    const ib = WEAPON_RANK.indexOf(b.name);
    const rank = (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return rank || toolRemainingUses(b) - toolRemainingUses(a);
  });
  const weapon = requested || candidates[0];
  if (weapon) await withTimeout(bot.equip(weapon, "hand"), 6000, "equip timeout");
  await equipBestShield(bot);
  return weapon || null;
}

export async function equipBestShield(bot) {
  const shield = bot.inventory.items()
    .filter((item) => item.name === "shield")
    .sort((a, b) => toolRemainingUses(b) - toolRemainingUses(a))[0] || null;
  if (!shield) return null;
  try {
    await withTimeout(bot.equip(shield, "off-hand"), 6000, "equip timeout");
    return shield;
  } catch {
    return null;
  }
}

function stopItemUse(bot) {
  try {
    if (typeof bot?.deactivateItem !== "function") return;
    const r = bot.deactivateItem();
    if (r && typeof r.then === "function") r.catch(() => {});
  } catch {
    /* already idle */
  }
}

function foodWentUp(before, after) {
  return typeof before === "number" && typeof after === "number" && after > before;
}

function holdingFood(bot, item) {
  const held = bot?.heldItem;
  if (!held || !item) return false;
  if (held === item) return true;
  return Boolean(item.name) && held.name === item.name;
}

// Eat animation is 1.6s. A weapon swap or shield raise cancels the use and
// bot.consume() never settles — race 2.8s (unqualified setTimeout so
// SELFTEST_FAST's global clamp still applies) and retry exactly once.
function raceConsume(bot, timeoutMs = 2800) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const consumeP = Promise.resolve()
    .then(() => (typeof bot.consume === "function" ? bot.consume() : Promise.reject(new Error("no consume"))))
    .then(() => "done")
    .catch(() => "error");
  return Promise.race([consumeP, timeout]).then((outcome) => {
    if (outcome === "timeout") stopItemUse(bot);
    return outcome;
  }).finally(() => clearTimeout(timer));
}

export async function consumeFood(bot, item, opts = null) {
  const foodBefore = bot.food;
  const name = item?.name || "food";
  const consumeMs = Number.isFinite(opts?.consumeTimeoutMs) ? Math.max(300, opts.consumeTimeoutMs) : 2800;
  const allowRetry = opts?.allowRetry !== false;
  bot._eating = true;
  bot._eatBusyUntil = Date.now() + Math.max(1200, consumeMs + 800);
  let eatGuardUntil = 0;
  const armEatGuard = () => {
    eatGuardUntil = Date.now() + Math.max(2200, consumeMs + 500);
    bot._eatingUntil = eatGuardUntil;
  };
  const noteEatFailure = (reason) => {
    try {
      bot._lastEatFailureReason = { reason, at: Date.now() };
    } catch {}
    return reason;
  };
  armEatGuard();
  try {
    const before = bot.food;
    await raceConsume(bot, consumeMs);
    if (foodWentUp(before, bot.food)) {
      return { ok: true, foodBefore, foodAfter: bot.food, message: `ate ${name}` };
    }
    stopItemUse(bot);
    if (!allowRetry) {
      const reason = noteEatFailure("consume-cancelled");
      return { ok: false, reason, foodBefore, foodAfter: bot.food, message: "eat timeout" };
    }
    let reEquipFailed = false;
    if (item && !holdingFood(bot, item)) {
      try {
        await withTimeout(bot.equip(item, "hand"), 4000, "equip timeout");
      } catch {
        reEquipFailed = true;
        /* second consume still runs; a failed re-equip fails the food check */
      }
    }
    const retryBefore = bot.food;
    armEatGuard();
    await raceConsume(bot, consumeMs);
    if (foodWentUp(retryBefore, bot.food) || foodWentUp(foodBefore, bot.food)) {
      return { ok: true, foodBefore, foodAfter: bot.food, message: `ate ${name}` };
    }
    stopItemUse(bot);
    const reason = noteEatFailure(reEquipFailed ? "equip-timeout" : "consume-cancelled");
    return { ok: false, reason, foodBefore, foodAfter: bot.food, message: "eat timeout" };
  } finally {
    bot._eating = false;
    bot._eatBusyUntil = 0;
    if (bot._eatingUntil === eatGuardUntil) bot._eatingUntil = 0;
  }
}

export function pickBestFood(bot) {
  const preferred = [
    "golden_apple",
    "enchanted_golden_apple",
    "cooked_beef",
    "cooked_porkchop",
    "cooked_mutton",
    "cooked_chicken",
    "cooked_salmon",
    "cooked_cod",
    "bread",
    "baked_potato",
    "apple",
    "carrot",
    "cooked_rabbit",
  ];
  const items = bot.inventory.items();
  for (const name of preferred) {
    const hit = items.find((i) => i.name === name);
    if (hit) return hit;
  }
  return items.find((i) => /^(cooked_|bread|apple|carrot|potato|melon|berry|stew|soup)/.test(i.name)) || null;
}

function placementTarget(bot, action, direction) {
  const explicit = vecFromAction(action);
  if (explicit) return explicit;
  if (direction.x !== 0 || direction.y !== 1 || direction.z !== 0) return null;
  const base = bot.entity.position.floored();
  for (const [dx, dz] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    const target = base.offset(dx, 0, dz);
    const at = bot.blockAt(target);
    const below = bot.blockAt(target.offset(0, -1, 0));
    if (
      ["air", "cave_air", "void_air"].includes(at?.name) &&
      below &&
      !["air", "cave_air", "void_air"].includes(below.name)
    ) {
      return target;
    }
  }
  return null;
}

function vecFromAction(action) {
  if (action.x == null || action.y == null || action.z == null) return null;
  const x = Number(action.x);
  const y = Number(action.y);
  const z = Number(action.z);
  if (![x, y, z].every(Number.isFinite)) return null;
  return new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
}

function finiteNumber(value, fallback, min = -Infinity, max = Infinity) {
  const n = Number(value ?? fallback);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function distanceBetween(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") return a.distanceTo(b);
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

function round1(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : "?";
}

function formatPos(pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
}

async function waitFor(predicate, timeoutMs, intervalMs, timeoutMessage) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(intervalMs);
  }
  throw new Error(timeoutMessage);
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

// Stone-family host rock is cheap-pick work at every depth. The iron pick
// stays reserved for blocks a stone pick cannot harvest (diamond, emerald,
// gold, redstone, obsidian). run_20261119_132437 ground the only iron pick
// on soft stone y=70→38; run_20261120_135123 did the same on deepslate
// y=0→-54, then the missing pick climbed into lava. Stone harvests deepslate.
const SOFT_STONE_RE = /^(stone|cobblestone|mossy_cobblestone|granite|diorite|andesite|tuff|calcite|dripstone_block|deepslate|cobbled_deepslate|polished_deepslate|chiseled_deepslate|deepslate_bricks|deepslate_tiles|cracked_deepslate_bricks|cracked_deepslate_tiles|smooth_basalt|basalt|blackstone|netherrack|magma_block|nether_gold_ore|nether_quartz_ore|nether_bricks|red_nether_bricks|nether_brick_stairs|red_nether_brick_stairs|nether_brick_fence|nether_brick_wall|nether_brick_slab|red_nether_brick_slab)$/;
const IRON_HARVEST_RE = /(diamond_ore|emerald_ore|gold_ore|redstone_ore|ancient_debris|obsidian)/;
function softStoneDig(block) {
  if (!block) return false;
  const name = block.name || "";
  if (IRON_HARVEST_RE.test(name)) return false;
  return SOFT_STONE_RE.test(name);
}

// Universal pick-tier rule: ordinary rock never spends a precious pick when
// any cheaper pick can harvest it. minecraft-data's canHarvest is the source
// of truth when available; the small tier fallback covers mock blocks and the
// vanilla ore requirements (stone for coal/iron/copper/lapis, iron for
// gold/redstone/diamond/emerald, diamond for obsidian-grade cells).
const PICK_TIER_BY_MATERIAL = { golden_pickaxe: 0, wooden_pickaxe: 0, stone_pickaxe: 1, iron_pickaxe: 2, diamond_pickaxe: 3, netherite_pickaxe: 4 };
const PICK_COST_RANK = { stone_pickaxe: 0, wooden_pickaxe: 1, golden_pickaxe: 2, iron_pickaxe: 3, diamond_pickaxe: 4, netherite_pickaxe: 5 };
const PICK_NEED_DIAMOND_RE = /^(obsidian|crying_obsidian|ancient_debris|respawn_anchor)$/;
const PICK_NEED_IRON_RE = /^(?:deepslate_)?(?:diamond|emerald|gold|redstone)_ore$/;
const PICK_NEED_STONE_RE = /^(?:deepslate_)?(?:coal|iron|copper|lapis)_ore$/;

export function requiredPickTier(blockOrName) {
  const name = String(typeof blockOrName === "string" ? blockOrName : blockOrName?.name || "");
  if (PICK_NEED_DIAMOND_RE.test(name)) return 3;
  if (PICK_NEED_IRON_RE.test(name)) return 2;
  if (PICK_NEED_STONE_RE.test(name)) return 1;
  return 0;
}

export function pickHarvestsBlock(item, blockOrName) {
  const name = String(item?.name || "");
  if (!/_pickaxe$/.test(name)) return false;
  if ((PICK_TIER_BY_MATERIAL[name] ?? 0) < requiredPickTier(blockOrName)) return false;
  const block = typeof blockOrName === "object" ? blockOrName : null;
  if (block && typeof block.canHarvest === "function" && item?.type != null) {
    try {
      return !!block.canHarvest(item.type);
    } catch {
      /* fall back to the tier rule */
    }
  }
  return true;
}

export function cheapestAdequatePickFromItems(items, blockOrName) {
  const seen = new Set();
  const picks = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !/_pickaxe$/.test(String(item.name || ""))) continue;
    const id = item.slot != null ? `s${item.slot}` : item;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!pickHarvestsBlock(item, blockOrName)) continue;
    picks.push(item);
  }
  picks.sort((a, b) =>
    (PICK_COST_RANK[a.name] ?? 90) - (PICK_COST_RANK[b.name] ?? 90) ||
    (b.durabilityUsed ?? 0) - (a.durabilityUsed ?? 0)
  );
  return picks[0] || null;
}

export function cheapestAdequatePick(bot, blockOrName) {
  let items = [];
  try {
    items = bot.inventory?.items?.() || [];
  } catch {
    items = [];
  }
  return cheapestAdequatePickFromItems(items, blockOrName);
}

export async function equipBestTool(bot, block) {
  // best-effort: pickaxe / axe / shovel by name. For pick work choose the
  // cheapest pick that can actually harvest the block BEFORE delegating to
  // mineflayer-tool — its speed-ranking otherwise prefers diamond/netherite
  // and grinds portal-grade tools on ordinary netherrack/blackstone/basalt.
  const name = block?.name || "";
  let prefer = "pickaxe";
  if (/log|wood|plank|leaves|bamboo/.test(name)) prefer = "axe";
  if (/dirt|sand|gravel|clay|soul|grass|mud|snow|farmland/.test(name)) prefer = "shovel";
  const oreLike = ORE_RE.test(name);
  if (prefer === "pickaxe" && !oreLike) {
    const adequate = cheapestAdequatePick(bot, block);
    if (adequate) {
      if (bot.heldItem === adequate || bot.heldItem?.name === adequate.name) return;
      try {
        await withTimeout(bot.equip(adequate, "hand"), 6000, "equip adequate pick");
        return;
      } catch {
        /* fall through to the generic best-tool path */
      }
    }
  }
  try {
    if (bot.tool?.equipForBlock) {
      await withTimeout(bot.tool.equipForBlock(block, { requireHarvest: true }), 8000, "equipForBlock timeout");
      if (prefer === "pickaxe") {
        // Keep the requireHarvest routing (ores need it), then correct the
        // seated tool to the cheapest adequate pick: mineflayer-tool ranks
        // speed and can otherwise leave diamond on iron-tier/ordinary ore.
        const adequate = cheapestAdequatePick(bot, block);
        if (adequate && bot.heldItem?.name !== adequate.name) {
          try {
            await withTimeout(bot.equip(adequate, "hand"), 6000, "equip adequate pick");
          } catch {
            /* the plugin's harvest-valid choice remains acceptable */
          }
        }
      }
      return;
    }
  } catch {
    /* fallthrough */
  }
  let tool = null;
  if (prefer === "pickaxe") {
    const needsDiamond = requiredPickTier(block) >= 3;
    const needsIron = !needsDiamond && requiredPickTier(block) >= 2;
    const order = needsDiamond
      ? ["diamond", "netherite", "iron", "stone", "wooden", "golden"]
      : needsIron
        ? ["iron", "diamond", "netherite", "stone", "wooden", "golden"]
        : ["stone", "wooden", "golden", "iron", "diamond", "netherite"];
    const picks = bot.inventory.items().filter((i) => /_pickaxe$/.test(i.name));
    picks.sort((a, b) => {
      const ra = order.indexOf(a.name.split("_")[0]);
      const rb = order.indexOf(b.name.split("_")[0]);
      return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || (b.durabilityUsed ?? 0) - (a.durabilityUsed ?? 0);
    });
    tool = picks.find((i) => needsDiamond || !/^(diamond|netherite)_pickaxe$/.test(i.name) || toolRemainingUses(i) > 256) || null;
  } else {
    tool = bot.inventory.items().find((i) => i.name.includes(prefer));
  }
  if (tool) {
    try {
      await withTimeout(bot.equip(tool, "hand"), 6000, "equip timeout");
    } catch {
      /* ignore */
    }
  }
}

// Ore cells that keep failing get a 120s strike-out — run 154222 looped 4
// minutes on one diamond vein: every failed retry looked identical to the
// next scan, so the same unreachable/fist-broken block won it every time.
const ORE_RE = /(_ore$|^(obsidian|crying_obsidian)$)/;
const ORE_BLACKLIST_MS = 120000;

function oreCellKey(p) {
  return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}

// lazy expiry — a stale entry reads as clear and is dropped on the way out
function oreBlacklisted(bot, pos) {
  const m = bot._failedOreBlocks;
  if (!m || !pos) return false;
  const k = oreCellKey(pos);
  const exp = m.get(k);
  if (exp == null) return false;
  if (Date.now() < exp) return true;
  m.delete(k);
  return false;
}

// one more failure on an ore cell; at 3 the cell is blacklisted so the next
// scan moves on to a different block instead of re-picking the dead one
function oreStrike(bot, pos) {
  bot._oreFailCounts = bot._oreFailCounts || new Map();
  bot._failedOreBlocks = bot._failedOreBlocks || new Map();
  const k = oreCellKey(pos);
  const n = (bot._oreFailCounts.get(k) || 0) + 1;
  bot._oreFailCounts.set(k, n);
  if (n >= 3) bot._failedOreBlocks.set(k, Date.now() + ORE_BLACKLIST_MS);
  return n;
}

// canHarvest that can't kill the caller — mirrors the collect filter's
// lenient throw→true so a weird block isn't filtered out by its own check
function canHarvestType(block, type) {
  try {
    return block.canHarvest(type);
  } catch {
    return true;
  }
}

// the bag pick that REALLY harvests this block — equipForBlock is
// best-effort and demonstrably left the bot bare-handed on diamond ore (a
// fist still breaks the cube, the drop is just destroyed). For diamond-tier
// ore canHarvest already rejects stone/hand, so preference order only picks
// among real harvesters: diamond>netherite>iron, like phaseDiamond's entry.
function bestHarvestPick(bot, blocks) {
  const list = Array.isArray(blocks) ? blocks : [blocks];
  let best = null;
  for (const block of list) {
    const pick = cheapestAdequatePick(bot, block);
    if (!pick) continue;
    if (!best || (PICK_COST_RANK[pick.name] ?? 90) < (PICK_COST_RANK[best.name] ?? 90)) best = pick;
  }
  return best;
}

// At half a heart a 4-block drop is fatal, and parkour onto a tree is how
// the wood gather died at y=73. Full health keeps the normal drop and jump.
// This runs on EVERY executeAction — so it must also keep the nether caps
// setupMovements installs, or the first action after spawn re-arms parkour,
// 1x1 towers and a 4-block drop on a lava-rim walker.
function tuneFragile(bot) {
  const m = bot.pathfinder?.movements;
  if (!m) return;
  const fragile = (bot.health ?? 20) <= 6;
  const inNether = /nether/i.test(String(bot.game?.dimension || ""));
  m.maxDropDown = fragile ? 1 : inNether ? 2 : 4;
  m.allowParkour = !fragile && !inNether;
  m.allow1by1towers = !fragile && !inNether;
  if (inNether) {
    m.allowFreeMotion = false;
    m.allowSprinting = false;
    m.lavaCost = 10000;
  }
  // A lake step must lose to any land detour inside the search radius.
  // Nether prices lava the same way — 1000 re-opens the lava-sea shortcut.
  m.liquidCost = inNether ? 10000 : 1000;
}

// run 071413 pick-stone reserve: the cobble family are pick HEADS first —
// a stone_pickaxe recraft needs 3 (a reserve of 12 = three backups plus
// the one being worn out). Once the family runs <=12 while soft fill
// still rides the bag, every spend pool (pathfinder scaffolds, defensive
// walls) must stop seeing them or a bridge leg decks away the last
// recraft material — the run held blackstone x54, spent it all on
// covers/walls, and ended with 0 pickaxes.
const PICK_STONE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
// fills the scaffold pool can actually serve after the gate — these are
// the non-pick-stone ids setupMovements seeds/pushes (dirt + the nether
// pair). planks/soul_soil are wall-usable but never scaffold pool.
const PICK_STONE_ALT_RE = /^(netherrack|basalt|dirt)$/;

function pickStoneReserveLow(bot) {
  let stone = 0;
  let alt = 0;
  try {
    for (const it of bot.inventory?.items?.() || []) {
      if (!it) continue;
      if (PICK_STONE_RE.test(it.name)) stone += it.count || 0;
      else if (PICK_STONE_ALT_RE.test(it.name)) alt += it.count || 0;
    }
  } catch {
    return false;
  }
  return stone <= 12 && alt > 0;
}

// Live filter over a movements.scafoldingBlocks list. The pool is a list
// of item ids read at path time, so a getter can hide the pick-stone ids
// only while the reserve is actually low — alternatives still in the pool
// keep bridge/tower plans legal, and countScaffoldingItems stops billing
// heads it is no longer allowed to place. Mutations through the property
// (preferDeepslate's splice/unshift) land on the captured base when the
// gate is off and harmlessly drop on the filtered copy when it is on.
function gateScaffoldReserve(bot, movements) {
  if (!movements || movements._reserveGated || !Array.isArray(movements.scafoldingBlocks)) return;
  const inner = movements.scafoldingBlocks.slice();
  const dropIds = new Set(
    ["cobblestone", "cobbled_deepslate", "blackstone"]
      .map((n) => bot.registry?.itemsByName?.[n]?.id)
      .filter((id) => id != null)
  );
  if (!dropIds.size) return;
  movements._reserveGated = true;
  Object.defineProperty(movements, "scafoldingBlocks", {
    configurable: true,
    enumerable: true,
    get() {
      try {
        if (pickStoneReserveLow(bot)) return inner.filter((id) => !dropIds.has(id));
      } catch {
        /* fall through to the full pool */
      }
      return inner;
    },
    set(v) {
      inner.length = 0;
      if (Array.isArray(v)) inner.push(...v);
    },
  });
}

const WET_BLOCK = /water|kelp|seagrass|bubble_column/;
const PASSABLE_BLOCK = /^(air|cave_air|void_air|short_grass|tall_grass|grass|fern|snow|vine|dead_bush)$/;
const WATER_CRITTERS = /^(cod|salmon|squid|glow_squid|tropical_fish|pufferfish)$/;

// A marked flood zone is strictly 3D: it vetoes a goal only when the goal
// sits inside its radius horizontally AND within ~6 of the depth where the
// water was actually met. A surface basin (y≈62) must not bar the dry
// stope levels under it — run 074734 stacked 356 wet_goals_rejected while
// strip-mining at y=3..18 beneath a marked lake. Zones registered without
// a recorded y (legacy marks) keep the old 2D-only match so an aged mark
// still protects instead of going silent.
export const FLOOD_ZONE_YBAND = 6;

// Single place for the zone rule — exported so progression.js applies the
// same band to marks it keeps on `state` (state.floodZone mirrors into
// bot._floodZone at every step boundary).
export function floodZoneHit(f, x, z, y = null) {
  if (!f || !Number.isFinite(x) || !Number.isFinite(z)) return false;
  if (Number.isFinite(y) && Number.isFinite(f.y) && Math.abs(y - f.y) > FLOOD_ZONE_YBAND) return false;
  return Math.hypot(x - f.x, z - f.z) < (Number.isFinite(f.r) ? f.r : 24);
}

function floodZoneAt(bot, x, z, y = null) {
  const fz = bot?._floodZone;
  if (floodZoneHit(fz, x, z, y)) return fz;
  // fine-grained swim-stall marks: each entry is a spot the bot physically
  // failed to leave (a 2-high shore, a wedged column) — much tighter than
  // the whole-basin guess in _floodZone, and just as worth routing around
  return (bot?._floodZones || []).find((f) => floodZoneHit(f, x, z, y)) || null;
}

export function inFlood(bot, x, z, y = null) {
  return floodZoneAt(bot, x, z, y) != null;
}

function standingWet(bot, x, y, z) {
  for (let dy = 1; dy >= -2; dy--) {
    const b = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y) + dy, Math.floor(z)));
    if (!b || PASSABLE_BLOCK.test(b.name || "")) continue;
    return WET_BLOCK.test(b.name || "");
  }
  return false;
}

function deepWet(bot, x, y, z) {
  const feet = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  const under = bot.blockAt(new Vec3(Math.floor(x), Math.floor(y) - 1, Math.floor(z)));
  return !!(feet && WET_BLOCK.test(feet.name || "") && under && WET_BLOCK.test(under.name || ""));
}

function shoreBeyond(bot, x, y, z, dx, dz) {
  const len = Math.hypot(dx, dz) || 1;
  for (let s = 2; s <= 6; s += 2) {
    const sx = x + (dx / len) * s;
    const sz = z + (dz / len) * s;
    if (!standingWet(bot, sx, y, sz) && !inFlood(bot, sx, sz, y)) return true;
  }
  return false;
}

// A surface goal is forbidden when it is deep water, a wide wet ray, or a
// step into a marked basin. One-block wading is allowed only when a dry
// shore is already visible past that cell.
export function goalForbidden(bot, x, y, z) {
  if (!bot?.entity || typeof bot.blockAt !== "function") return false;
  const me = bot.entity.position;
  const destWet = standingWet(bot, x, y, z);
  // the 3D rule rides on the goal's own y — a basin marked at the surface
  // no longer vetoes a stope goal 40m under it, and a flooded-cave mark at
  // depth no longer vetoes walking the ground above
  const destZone = floodZoneAt(bot, x, z, y);
  const hereZone = floodZoneAt(bot, me.x, me.z, me.y);
  if (deepWet(bot, x, y, z)) return true;
  if (destZone && !hereZone) return true;
  if (destZone && hereZone) {
    // inside the marked water the only free moves are the ones that gain
    // distance from the destination zone's centre — sideways or inward
    // steps are treading, not leaving
    const here = Math.hypot(me.x - destZone.x, me.z - destZone.z);
    const there = Math.hypot(x - destZone.x, z - destZone.z);
    if (there < here + 1) return true;
  }
  if (destWet && !shoreBeyond(bot, x, y, z, x - me.x, z - me.z)) return true;
  const dist = Math.hypot(x - me.x, z - me.z);
  const steps = Math.max(1, Math.ceil(dist / 2));
  let wetRun = 0;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = me.x + (x - me.x) * t;
    const py = me.y + (y - me.y) * t;
    const pz = me.z + (z - me.z) * t;
    if (deepWet(bot, px, py, pz)) return true;
    if (standingWet(bot, px, py, pz)) {
      wetRun += 1;
      if (wetRun >= 2) return true;
    } else wetRun = 0;
  }
  return false;
}

// Water anywhere along the march, not just at the destination. Samples the
// straight-line vector every ~4 blocks and probes TWO height bands at each
// stop: the overworld sea-level band (surface water always tops out at
// y≈62 — a trek leg issued at plateau height reads air at the route's own
// y and still drowns the march, which is why the old y±1 probe let the
// 215425 lake leg through with wet_goals_rejected=0) plus a band around
// the interpolated route height for elevated pools and cave water.
// Unloaded chunks read null and are skipped (can't judge what can't be
// seen). Returns the first wet point {x,y,z}, or null when the leg is dry.
export function routeWet(bot, x, y, z) {
  const me = bot.entity?.position;
  if (!me) return null;
  const dx = x - me.x;
  const dz = z - me.z;
  const len = Math.hypot(dx, dz);
  if (len < 8) return null;
  const n = Math.min(14, Math.floor(len / 4));
  const seaY = 62;
  // Both ends deep underground: the march never leaves the rock column, so
  // a surface lake tens of blocks overhead is not on the route — probing
  // the sea band there is exactly how a y≈62 pond vetoed every underground
  // leg in run 074734 (356 wet_goals_rejected mining y=3..18). Only the
  // route's own height band is checked; cave water and flooded aquifers at
  // the marching depth still veto the leg. The ±6 gap below the lowest sea
  // probe matches the flood-zone y band.
  const deepRoute = me.y < seaY - 2 - FLOOD_ZONE_YBAND && y < seaY - 2 - FLOOD_ZONE_YBAND;
  for (let i = 1; i <= n; i++) {
    const sx = Math.floor(me.x + (dx * i * 4) / len);
    const sz = Math.floor(me.z + (dz * i * 4) / len);
    const ry = Math.floor(me.y + ((y - me.y) * i * 4) / len);
    const bands = deepRoute ? [ry - 1, ry, ry + 1] : [seaY - 2, seaY - 1, seaY, seaY + 1, seaY + 2, ry - 1, ry, ry + 1];
    for (const sy of bands) {
      const b = bot.blockAt(new Vec3(sx, sy, sz));
      if (b && (b.waterlogged === true || b.getProperties?.().waterlogged === true || WET_BLOCK.test(b.name || "")))
        return { x: sx, y: sy, z: sz };
    }
  }
  return null;
}

// Wet-goal dedup: a blocked target re-issued every loop stacked 356
// rejects in one run while the bot idled — the counter exists to detect
// "every heading is a wall", not to recount one dead cell. Rejects of the
// same rounded goal cell count three times; after that the goal is refused
// cheaply (no rescan, no bump) with a distinct reason so the caller moves
// to a different heading. A different cell — or one successful goto —
// starts the count fresh.
function wetGoalRejected(bot, x, y, z, msg) {
  const key = `${Math.round(x)},${Math.round(y)},${Math.round(z)}`;
  const wr = bot._wetGoalRej || (bot._wetGoalRej = { key: null, n: 0 });
  if (wr.key === key) wr.n += 1;
  else {
    wr.key = key;
    wr.n = 1;
  }
  if (wr.n > 3) {
    return { ok: false, reason: "wet_goal_repeat", message: `${msg} — same cell dropped, pick a new heading` };
  }
  bump("wet_goals_rejected");
  return { ok: false, reason: "wet_goal", message: msg };
}

export function steerDryGoal(bot, x, y, z) {
  if (!goalForbidden(bot, x, y, z)) return { x, y, z, turned: false };
  const me = bot.entity.position;
  const dx = x - me.x;
  const dz = z - me.z;
  const len = Math.hypot(dx, dz) || 1;
  const ux = dx / len;
  const uz = dz / len;
  const step = Math.min(12, Math.max(3, len));
  const angles = [90, -90, 70, -70, 110, -110, 45, -45, 135, -135, 160, -160, 180];
  for (const deg of angles) {
    const a = (deg * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const rx = ux * c - uz * s;
    const rz = ux * s + uz * c;
    const nx = me.x + rx * step;
    const nz = me.z + rz * step;
    if (!goalForbidden(bot, nx, y, nz)) return { x: nx, y, z: nz, turned: true };
  }
  return null;
}

function entityInWater(bot, entity) {
  if (!entity?.position || typeof bot.blockAt !== "function") return false;
  const p = entity.position.floored?.() || entity.position;
  const feet = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  const under = bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
  return !!((feet && WET_BLOCK.test(feet.name || "")) || (under && WET_BLOCK.test(under.name || "")));
}

export async function dropLosWall(bot, fromPos) {
  const items = bot.inventory.items();
  // run 071413 pick-stone reserve: a panic wall is defense, but a pickless
  // run is already lost — under the 12-stone floor the cobble family is
  // pick heads, so the wall spends the soft fill that still rides the bag
  const item = pickStoneReserveLow(bot)
    ? items.find(
        (i) =>
          (PICK_STONE_ALT_RE.test(i.name) || /^(polished_basalt|smooth_basalt|soul_soil)$/.test(i.name) || /_planks$/.test(i.name)) &&
          !PICK_STONE_RE.test(i.name)
      )
    : items.find((i) => /^(cobblestone|dirt|cobbled_deepslate)$/.test(i.name) || /_planks$/.test(i.name));
  if (!item || !fromPos || !bot.entity) return false;
  const me = bot.entity.position;
  const dx = fromPos.x - me.x;
  const dz = fromPos.z - me.z;
  const bx = Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) || 1 : 0;
  const bz = bx === 0 ? Math.sign(dz) || 1 : 0;
  const feet = me.floored();
  try {
    await withTimeout(bot.equip(item, "hand"), 4000, "equip timeout");
  } catch {
    return false;
  }
  let placed = 0;
  for (const dy of [0, 1]) {
    const dst = feet.offset(bx, dy, bz);
    const at = bot.blockAt(dst);
    const ref = bot.blockAt(dst.offset(0, -1, 0));
    if (!at || at.name !== "air" || !ref || /air|cave_air|void_air/.test(ref.name)) continue;
    try {
      await bot.placeBlock(ref, new Vec3(0, 1, 0));
      const now = bot.blockAt(dst);
      if (now && now.name !== "air") placed += 1;
    } catch {
      /* the next face may still take the block */
    }
  }
  return placed > 0;
}

// Bridge/edge guard for the goto poll: should the bot hold sneak right now?
// True while a placement is in flight, while momentum points over a lethal
// column (the un-bridged gap ahead — sneak is what keeps the walker from
// overshooting the lip before the next block lands), or while the footing
// is a knife-edge — lethal columns on 2+ sides with NO survivable descent,
// i.e. a 1-wide bridge over lava/void. A "drop" column (open cell with a
// floor inside 4) vetoes: it's the descent the path may already want, and
// sneak would freeze the bot on the lip waiting to fall.
function netherCliffColumn(bot, x, y, z) {
  const at = (xx, yy, zz) => bot.blockAt(new Vec3(xx, yy, zz));
  const solid = (b) => b && b.boundingBox === "block";
  const hot = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(b?.name || "");
  for (const oy of [1, 2]) {
    const b = at(x, y - oy, z);
    if (solid(b) && !hot(b)) return false;
  }
  let open = 0;
  for (let yy = y - 1; yy >= y - 7; yy--) {
    const b = at(x, yy, z);
    if (hot(b)) return true;
    if (solid(b)) return open >= 3;
    open++;
  }
  return open >= 3;
}

function netherCliffAhead(bot) {
  try {
    if (!/nether/i.test(String(bot.game?.dimension || ""))) return false;
    const p = bot.entity?.position;
    if (!p) return false;
    const v = bot.entity?.velocity || { x: 0, z: 0 };
    let hx = v.x || 0;
    let hz = v.z || 0;
    if (Math.hypot(hx, hz) < 0.03) {
      const yaw = bot.entity?.yaw ?? p.yaw ?? 0;
      hx = -Math.sin(yaw);
      hz = -Math.cos(yaw);
    }
    const n = Math.hypot(hx, hz) || 1;
    hx /= n; hz /= n;
    const y = Math.floor(p.y);
    // 0.8/1.2 catch the lip under the boots; 2.0 is the shallow lava-sea
    // apron. A one-block step-down cell is itself standable, but when the
    // cell beyond it opens onto the y=31 sea the walker needs the brake
    // BEFORE entering that apron — sneak at the lip is already too late.
    for (const lead of [0.8, 1.2, 2.0]) {
      const x = Math.floor(p.x + hx * lead);
      const z = Math.floor(p.z + hz * lead);
      if (netherCliffColumn(bot, x, y, z)) return true;
    }
  } catch {
  }
  return false;
}

function installNetherCliffControlLock(bot) {
  if (!bot || bot._cliffLockInstalled || typeof bot.setControlState !== "function") return;
  bot._cliffLockInstalled = true;
  const raw = bot.setControlState.bind(bot);
  bot._cliffRawSetControlState = raw;
  const locked = () => bot._cliffSneakLock === true || ((bot._netherGotoActive === true || bot._netherGotoActive > 0) && netherCliffAhead(bot));
  bot.setControlState = (k, v) => {
    if (locked()) {
      if (k === "sneak" && v === false) v = true;
      if (k === "sprint" && v === true) v = false;
      if (k === "jump" && v === true) v = false;
      if (bot._cliffSneakLock !== true && k === "forward" && v === true && netherCliffAhead(bot)) v = false;
    }
    return raw(k, v);
  };
  if (typeof bot.on === "function") {
    bot.on("physicsTick", () => {
      const force = (k, v) => {
        try { raw(k, v); } catch { }
      };
      if (bot._cliffSneakReleasePending === true) {
        const v = bot.entity?.velocity || {};
        if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.02) {
          bot._cliffSneakReleasePending = false;
          bot._cliffSneakLock = false;
          force("sneak", false);
          return;
        }
      }
      if (!locked()) return;
      force("sneak", true);
      force("sprint", false);
      force("jump", false);
      if (netherCliffAhead(bot) && bot._cliffSneakLock !== true) {
        try { bot.pathfinder?.setGoal?.(null); } catch { }
        force("forward", false);
      }
    });
  }
}

export async function sneakStepTo(bot, tx, ty, tz, timeoutMs = 3200) {
  const p0 = bot.entity?.position;
  if (!p0) return false;
  const cellDx = tx - Math.floor(p0.x);
  const cellDz = tz - Math.floor(p0.z);
  if (Math.floor(p0.y) !== ty || Math.abs(cellDx) + Math.abs(cellDz) !== 1) return false;
  installNetherCliffControlLock(bot);
  bot._cliffSneakReleasePending = false;
  bot._cliffSneakLock = true;
  try { bot.pathfinder?.setGoal?.(null); } catch { }
  const raw = bot._cliffRawSetControlState || bot.setControlState.bind(bot);
  for (const k of ["back", "left", "right"]) {
    try { raw(k, false); } catch { }
  }
  const until = Date.now() + timeoutMs;
  let centered = false;
  let settled = false;
  try {
    const brakeEnd = Math.min(until, Date.now() + 650);
    while (Date.now() < brakeEnd) {
      const v = bot.entity?.velocity || {};
      raw("sneak", true); raw("sprint", false); raw("jump", false); raw("forward", false);
      if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.08) break;
      await sleep(35);
    }
    while (Date.now() < until) {
      const p = bot.entity?.position;
      if (!p) break;
      const dx = tx + 0.5 - p.x;
      const dz = tz + 0.5 - p.z;
      const d = Math.hypot(dx, dz);
      raw("sneak", true); raw("sprint", false); raw("jump", false);
      if (d > 0.25) {
        const yaw = Math.atan2(-dx, -dz);
        try { await bot.lookAt(new Vec3(tx + 0.5, ty, tz + 0.5)); } catch { }
        try { await bot.look(yaw, 0, true); } catch { }
        raw("forward", true);
      } else {
        centered = true;
        raw("forward", false);
        const v = bot.entity?.velocity || {};
        if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.02) {
          settled = true;
          break;
        }
      }
      await sleep(45);
    }
  } finally {
    raw("forward", false);
    for (const k of ["back", "left", "right"]) {
      try { raw(k, false); } catch { }
    }
    raw("sneak", true);
    const end = Date.now() + 700;
    while (Date.now() < end) {
      const v = bot.entity?.velocity || {};
      if (bot.entity?.onGround !== false && Math.hypot(v.x || 0, v.z || 0) < 0.02) {
        settled = true;
        break;
      }
      raw("sneak", true); raw("sprint", false); raw("jump", false);
      await sleep(45);
    }
    if (settled && bot.entity?.onGround !== false) {
      bot._cliffSneakLock = false;
      raw("sneak", false);
    } else {
      bot._cliffSneakReleasePending = true;
      try { raw("sneak", true); } catch { }
    }
  }
  return centered && settled;
}

function edgeGuardSneak(bot) {
  try {
    if (!bot?.entity?.position) return false;
    if (bot.pathfinder?.isBuilding?.()) return true;
    const p = bot.entity.position.floored();
    const at = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const v = bot.entity.velocity || { x: 0, z: 0 };
    const sx = Math.abs(v.x) > 0.06 ? Math.sign(v.x) : 0;
    const sz = Math.abs(v.z) > 0.06 ? Math.sign(v.z) : 0;
    const leads = new Set();
    if (sx) leads.add(`${sx},0`);
    if (sz) leads.add(`0,${sz}`);
    if (sx && sz) leads.add(`${sx},${sz}`);
    const seen = new Set();
    let lethal = 0;
    let drops = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [sx, sz]]) {
      if ((!dx && !dz) || seen.has(`${dx},${dz}`)) continue;
      seen.add(`${dx},${dz}`);
      const s = columnScan(at, p.x + dx, p.y, p.z + dz, 4);
      if (s === "hot" || s === "void") {
        lethal += 1;
        if (leads.has(`${dx},${dz}`)) return true;
      } else if (s === "drop") drops += 1;
    }
    return drops === 0 && lethal >= 2;
  } catch {
    return false;
  }
}

// Nether corner-cut veto: a diagonal step sweeps the two adjacent corner
// cells — (dir.x,0) and (0,dir.z) — at the move's foot level. When either
// corner column is open for more than maxDropDown(=2) cells below that
// level, the walker's hitbox can slip over the lip mid-diagonal — a fall
// the cardinal drop-checks never see (getMoveDiagonal never consults
// maxDropDown). Refuse the diagonal before its A* cost runs; the cardinal
// steps into the same columns still belong to the drop/forward moves.
// Installed per-instance (getNeighbors calls this.getMoveDiagonal) and
// only ever attached to the nether-tuned movements.
function netherCornerVeto(movements) {
  if (movements._cornerVeto) return;
  const orig = movements.getMoveDiagonal.bind(movements);
  movements._cornerVeto = true;
  movements.getMoveDiagonal = function (node, dir, neighbors) {
    try {
      // mirror getMoveDiagonal's own foot level: 1 when the landing cell
      // is a solid step-up, else 0
      const stepY = movements.getBlock(node, dir.x, 0, dir.z).physical ? 1 : 0;
      for (const [cx, cz] of [[dir.x, 0], [0, dir.z]]) {
        let open = 0;
        for (let dy = stepY - 1; dy >= stepY - 3; dy--) {
          const b = movements.getBlock(node, cx, dy, cz);
          if (b?.physical) break; // floor inside 2 — corner is ride-over
          open += 1; // air/liquid/unloaded all count as void below
        }
        if (open > 2) return; // >maxDropDown void under a corner — no cut
      }
    } catch {
      /* a probing failure must not hang the A* — fall through to orig */
    }
    return orig(node, dir, neighbors);
  };
}

function setupMovements(bot, mcData) {
  const movements = new Movements(bot, mcData);
  movements.canDig = true;
  movements.allowSprinting = true;
  // infested_* blocks hatch a silverfish when broken — the staircase diggers
  // already refuse them, but canDig also lets every goto tunnel through an
  // egg on the way to its goal. Mark the whole family unbreakable.
  for (const b of bot.registry?.blocksArray || []) {
    if (b?.name?.startsWith("infested_")) movements.blocksCantBreak.add(b.id);
  }
  // default liquidCost=1 makes a lake a free shortcut: 3 drownings + a
  // drowned kill in one hour all came from paths routed through water
  // 40 still walked a trek into a river. 1000 loses to any land detour
  // inside the search radius, so A* does not treat a lake as a shortcut.
  // Nether lava is priced like a wall: water evaporates, so a lake path
  // is never a shortcut. Overworld stays at 1000.
  const inNether = /the_nether/i.test(String(bot.game?.dimension || ""));
  movements.liquidCost = inNether ? 10000 : 1000;
  if (inNether) movements.lavaCost = 10000;
  if (inNether && "maxDropDown" in movements) movements.maxDropDown = 2;
  // nether rims kill on a 2-block hop — no parkour jumps, no sprint strides,
  // no pillar towers off a ledge, no free-motion straight lines to entities
  if (inNether) {
    movements.allowParkour = false;
    movements.allowSprinting = false;
    movements.allow1by1towers = false;
    movements.allowFreeMotion = false;
    netherCornerVeto(movements);
  }
  // the constructor's avoid list knows "fire" but not its blue twin — a
  // soul-valley detour through a soul_fire patch ignites the walker
  if (bot.registry.blocksByName.soul_fire) movements.blocksToAvoid.add(bot.registry.blocksByName.soul_fire.id);
  // the constructor seeds only dirt+cobblestone as bridge stock — nether
  // legs live on netherrack/blackstone, and running dry mid-lake is fatal.
  // cobbled_deepslate is unshifted first: ghast fireballs don't melt it.
  for (const n of ["netherrack", "blackstone", "basalt"]) {
    if (bot.registry.itemsByName[n]) movements.scafoldingBlocks.push(bot.registry.itemsByName[n].id);
  }
  if (inNether && bot.registry.itemsByName.cobbled_deepslate) {
    movements.scafoldingBlocks.unshift(bot.registry.itemsByName.cobbled_deepslate.id);
  }
  // pick-stone reserve: the pool stops seeing the cobble family once the
  // bank runs <=12 — a bridge leg must not deck away pick heads (run 071413)
  gateScaffoldReserve(bot, movements);
  // A scaffolded bridge over lava is legal but only pays when no rock route
  // exists: one ghast fireball or misstep ends the run mid-lake. Price lava
  // underfoot so solid ground wins inside the search radius — 50 stays under
  // the 100 move-cap, so a true only-way crossing still resolves. magma is
  // the survivable cousin — it drains a shieldless walker over a patch, so
  // it gets a smaller price rather than a ban.
  const hotUnder = (block) => {
    try {
      if (!block?.position) return 0;
      const under = bot.blockAt(new Vec3(block.position.x, block.position.y - 1, block.position.z));
      if (!under) return 0;
      if (under.name === "lava") return 50;
      if (under.name === "magma_block") return 30;
      return 0;
    } catch {
      return 0;
    }
  };
  movements.exclusionAreasStep.push(hotUnder);
  movements._ours = true;
  bot.pathfinder.setMovements(movements);
  // mineflayer-collectblock swaps in ITS OWN bare Movements inside collect()
  // — liquidCost=1, no lava pricing, dontCreateFlow=false. Re-key that
  // instance too so an ore grab along a lava shelf keeps the same hazard
  // pricing; the two dig flags it flips per-collect stay as the plugin
  // sets them. Tagged _hardened, NOT _ours: after the collect ends the
  // executeAction prologue must still restore OUR configured movements.
  const cbMove = bot.collectBlock?.movements;
  if (cbMove && !cbMove._hardened) {
    cbMove.liquidCost = inNether ? 10000 : 1000;
    if (inNether) cbMove.lavaCost = 10000;
    if (inNether && "maxDropDown" in cbMove) cbMove.maxDropDown = 2;
    if (inNether) {
      cbMove.allowParkour = false;
      cbMove.allowSprinting = false;
      cbMove.allow1by1towers = false;
      cbMove.allowFreeMotion = false;
      netherCornerVeto(cbMove);
    }
    for (const n of ["netherrack", "blackstone", "basalt"]) {
      if (bot.registry.itemsByName[n]) cbMove.scafoldingBlocks.push(bot.registry.itemsByName[n].id);
    }
    if (inNether && bot.registry.itemsByName.cobbled_deepslate && Array.isArray(cbMove.scafoldingBlocks)) {
      cbMove.scafoldingBlocks.unshift(bot.registry.itemsByName.cobbled_deepslate.id);
    }
    cbMove.exclusionAreasStep.push(hotUnder);
    cbMove._hardened = true;
  } else if (cbMove && inNether) {
    cbMove.liquidCost = 10000;
    cbMove.lavaCost = 10000;
    if ("maxDropDown" in cbMove) cbMove.maxDropDown = 2;
    cbMove.allowParkour = false;
    cbMove.allowSprinting = false;
    cbMove.allow1by1towers = false;
    cbMove.allowFreeMotion = false;
    if (bot.registry.itemsByName.cobbled_deepslate && Array.isArray(cbMove.scafoldingBlocks)) {
      const id = bot.registry.itemsByName.cobbled_deepslate.id;
      const at = cbMove.scafoldingBlocks.indexOf(id);
      if (at > 0) cbMove.scafoldingBlocks.splice(at, 1);
      if (at !== 0) cbMove.scafoldingBlocks.unshift(id);
    }
  }
  // collectBlock's own pool keeps the same reserve rule
  if (cbMove) gateScaffoldReserve(bot, cbMove);
  tuneFragile(bot);
  // tuneFragile is now nether-aware and keeps the caps itself — re-apply
  // anyway so an older call-site ordering can't leave a lava shortcut open.
  if (inNether) {
    movements.lavaCost = 10000;
    movements.liquidCost = 10000;
    if ("maxDropDown" in movements) movements.maxDropDown = 2;
    movements.allowParkour = false;
    movements.allowSprinting = false;
    movements.allow1by1towers = false;
    movements.allowFreeMotion = false;
  }
  // mineflayer-tool bug: equipForBlock recurses forever when the bot owns no
  // item that can harvest the target and getFromChest is set — retrieveTools
  // resolves instantly on an empty chest list, so each recursion level leaves a
  // suspended async frame until the process OOMs. Strip getFromChest when no
  // chests are configured so it errors out instead of recursing.
  if (bot.tool?.equipForBlock && !bot.tool._equipPatched) {
    const orig = bot.tool.equipForBlock.bind(bot.tool);
    bot.tool.equipForBlock = (block, options = {}, cb) => {
      if (options.getFromChest && !(bot.tool.chestLocations?.length)) {
        const { getFromChest, ...rest } = options;
        options = rest;
      }
      return orig(block, options, cb);
    };
    bot.tool._equipPatched = true;
  }
  // Unbounded A* search in dense 3D terrain (jungle canopy, caves) explodes the
  // node space until the process OOMs — cap cost radius and think time; all our
  // goals are local.
  bot.pathfinder.searchRadius = 48;
  bot.pathfinder.thinkTimeout = 2500;
}

async function goto(bot, goal, timeoutMs, netherExploreGuard = null) {
  return new Promise((resolve, reject) => {
    const netherish = /nether/i.test(String(bot.game?.dimension || ""));
    // Opt-in from explore nether only. Other gotos pass no guard and keep the old poll.
    const guard = netherExploreGuard && typeof netherExploreGuard === "object" ? netherExploreGuard : null;
    const guardStartHp = Number(guard?.startHp);
    const guardMaxDrop = Number.isFinite(Number(guard?.maxHpDrop)) ? Number(guard.maxHpDrop) : 6;
    const guardBlazeDist = Number.isFinite(Number(guard?.blazeDist)) ? Number(guard.blazeDist) : 6;
    const guardCx = Number(guard?.demotedCenter?.x);
    const guardCz = Number(guard?.demotedCenter?.z);
    const guardHasCenter = Number.isFinite(guardCx) && Number.isFinite(guardCz);
    const guardStartPos = bot?.entity?.position;
    const guardStartDH = guardHasCenter && guardStartPos
      ? Math.hypot(Number(guardStartPos.x) - guardCx, Number(guardStartPos.z) - guardCz)
      : NaN;
    let done = false;
    let timer = null;
    let poll = null;
    let packTick = null;
    let sneakHeld = false;
    let gotoMarked = false;
    const setSneak = (v) => {
      if (v === sneakHeld) return;
      sneakHeld = v;
      try {
        bot.setControlState("sneak", v);
      } catch {
        /* entity gone */
      }
    };
    const finish = (fn) => {
      if (done) return;
      done = true;
      if (bot._phaseMove === goal) bot._phaseMove = null;
      if (gotoMarked) {
        gotoMarked = false;
        bot._netherGotoActive = Math.max(0, (Number(bot._netherGotoActive) || 0) - 1);
      }
      clearTimeout(timer);
      clearInterval(poll);
      setSneak(false);
      bot.removeListener?.("goal_reached", onReached);
      bot.removeListener?.("path_update", onPath);
      if (packTick) {
        bot.removeListener?.("physicsTick", packTick);
        packTick = null;
      }
      fn();
    };
    timer = setTimeout(() => {
      // a throwing setGoal (pathfinder torn down mid-walk) skipped finish()
      // and left this promise unsettled — the owning step then burned its
      // whole 100s budget. Resolve a recoverable fail instead; "no path"
      // below stays a reject so the two stay distinguishable.
      try {
        bot.pathfinder.setGoal(null);
      } catch {
       
      }
      finish(() => resolve({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }));
    }, finiteNumber(timeoutMs, 45000, 1000, 180000));
    // goal_reached fires for ANY goal that completes — resolve only on ours,
    // or a combat-reflex goal finishing masquerades as our move succeeding.
    const onReached = (g) => {
      if (g === goal) finish(() => resolve());
    };
    const onPath = (r) => {
      if (r?.status === "noPath" && bot.pathfinder.goal === goal) {
        bot.pathfinder.setGoal(null);
        finish(() => reject(new Error("no path")));
      }
    };
    bot.on("goal_reached", onReached);
    bot.on("path_update", onPath);
    // Mark a phase-owned move in flight: the combat reflex must not steal the
    // pathfinder to chase while one is active (it may still hit/kite/flee).
    bot._phaseMove = goal;
    // Nether drop guard (run_20261121_0128): a walk that slips off a rim
    // falls into the y~29 lava sea — the feet-lava check below only fires
    // after contact. Killing the path at -3m leaves a survivable hop.
    const y0 = bot.entity?.position?.y;
    if (netherish) {
      gotoMarked = true;
      bot._netherGotoActive = (Number(bot._netherGotoActive) || 0) + 1;
    }
    const controlledSpawnerApproach = goal?.blazePackControlledSpawnerApproach === true;
    if (goal && typeof goal === "object") goal._blazePackGotoManaged = true;
    const packGuardOpts = controlledSpawnerApproach
      ? { controlledSpawnerApproach: true, exactStep: goal?.blazePackGuardExactStep === true, contactStep: goal?.blazePackGuardContactStep === true }
      : null;
    const controlledPackTrack = { armed: false, inside: false, nearest: Infinity, coreD: Infinity };
    const initialPackVeto = controlledSpawnerApproach && goal?.blazePackGuardExactStep !== true
      ? null
      : blazeLivePackMoveVeto(bot, blazePackGoalPoint(goal), packGuardOpts);
    if (initialPackVeto) {
      finish(() => resolve({ ok: false, reason: "blaze-pack-guard", message: `blaze pack guard b24=${initialPackVeto.b24} nearest=${round1(initialPackVeto.nearest)}` }));
      return;
    }
    const abortBlazePackGuard = () => {
      if (done) return false;
      const veto = controlledSpawnerApproach
        ? blazeLivePackControlledTickVeto(bot, controlledPackTrack, { contactStep: goal?.blazePackGuardContactStep === true, destPos: blazePackGoalPoint(goal) })
        : blazeLivePackMoveVeto(bot, blazePackGoalPoint(goal));
      if (!veto) return false;
      cancelBlazePackMotion(bot);
      finish(() => resolve({ ok: false, reason: "blaze-pack-guard", message: `blaze pack guard b24=${veto.b24} nearest=${round1(veto.nearest)}` }));
      return true;
    };
    if (typeof bot.on === "function") {
      packTick = () => {
        abortBlazePackGuard();
      };
      bot.on("physicsTick", packTick);
    }
    const abortExploreGuard = () => {
      if (done || !guard) return false;
      const hpNow = Number(bot?.health);
      if (Number.isFinite(guardStartHp) && Number.isFinite(hpNow) && guardStartHp - hpNow >= guardMaxDrop) {
        try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder already down */ }
        try { bot.clearControlStates?.(); } catch { /* entity gone */ }
        finish(() => resolve({ ok: false, reason: "nether-hp-drop", message: "nether hp drop" }));
        return true;
      }
      const me = bot?.entity?.position;
      if (!me || !guardHasCenter || !Number.isFinite(guardStartDH)) return false;
      const dH = Math.hypot(Number(me.x) - guardCx, Number(me.z) - guardCz);
      const goalX = Number(goal?.x);
      const goalZ = Number(goal?.z);
      const goalDH = Number.isFinite(goalX) && Number.isFinite(goalZ)
        ? Math.hypot(goalX - guardCx, goalZ - guardCz)
        : NaN;
      // Leaving the cage (dH grew, or the goal is farther and we have not
      // closed) is not an approach. Closing inside 14m still aborts below.
      const movingOut = dH > guardStartDH + 0.25
        || (Number.isFinite(goalDH) && goalDH > dH && dH + 1e-3 >= guardStartDH);
      if (movingOut) return false;
      if (!(dH < 14) || !(dH < guardStartDH - 0.05)) return false;
      const blazeClose = Object.values(bot?.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity || e.isValid === false) return false;
        const n = String(e?.name || "").toLowerCase().replace(/^minecraft:/, "");
        if (n !== "blaze") return false;
        const dx = Number(e.position.x) - Number(me.x);
        const dy = Number(e.position.y) - Number(me.y);
        const dz = Number(e.position.z) - Number(me.z);
        return [dx, dy, dz].every(Number.isFinite) && Math.hypot(dx, dy, dz) <= guardBlazeDist;
      });
      if (!blazeClose) return false;
      try { bot.pathfinder?.setGoal?.(null); } catch { /* pathfinder already down */ }
      try { bot.clearControlStates?.(); } catch { /* entity gone */ }
      finish(() => resolve({ ok: false, reason: "nether-demoted-approach", message: "nether demoted spawner approach" }));
      return true;
    };
    try {
      bot.pathfinder.setGoal(goal);
    } catch (err) {
      finish(() => reject(err));
      return;
    }
    poll = setInterval(() => {
      if (abortBlazePackGuard()) return;
      if (abortExploreGuard()) return;
      // iter38 run-50: the per-tick hazard watcher pinned an abort — bail the
      // goto on the next poll instead of riding the move into the lava for
      // the rest of the step. The watcher already nulled the goal (which the
      // superseded check below also catches); this covers the case where the
      // goal somehow survived or was re-set before the consumer stepped in.
      if (bot._hazardAbort) {
        try {
          bot.pathfinder.setGoal(null);
        } catch {
         
        }
        finish(() => reject(new Error("hazard abort")));
        return;
      }
      // Our goal was cleared or replaced (combat reflex, stop, another goto)
      if (bot.pathfinder.goal !== goal) finish(() => reject(new Error("goal superseded")));
      // Require real falling speed — a walked-down staircase sits below the
      // start too, but its vy barely dips under -0.3 while a ledge drop
      // accelerates past -0.4 within the first second.
      const vy = bot.entity?.velocity?.y ?? 0;
      if (
        !done &&
        netherish &&
        typeof y0 === "number" &&
        bot.entity?.position &&
        bot.entity.position.y < y0 - 1.8 &&
        vy < -0.35
      ) {
        bot.pathfinder.setGoal(null);
        bot.clearControlStates?.();
        finish(() => reject(new Error("nether drop")));
      }
      try {
        const oxy = bot.oxygenLevel;
        const feet = bot.entity ? bot.blockAt(bot.entity.position.floored()) : null;
        const head = bot.entity ? bot.blockAt(bot.entity.position.floored().offset(0, 1, 0)) : null;
        const under = bot.entity ? bot.blockAt(bot.entity.position.floored().offset(0, -1, 0)) : null;
        if (feet && /lava/.test(feet.name || "") || head && /lava/.test(head.name || "")) {
          bot.pathfinder.setGoal(null);
          finish(() => reject(new Error("lava")));
        } else if (
          feet && WET_BLOCK.test(feet.name || "") && under && WET_BLOCK.test(under.name || "")
        ) {
          bot.pathfinder.setGoal(null);
          finish(() => reject(new Error("deep water")));
        } else if (typeof oxy === "number" && oxy < 6 && head && /water|bubble|kelp/.test(head.name || "")) {
          bot.pathfinder.setGoal(null);
          finish(() => reject(new Error("low air")));
        } else if ((bot.health ?? 20) <= 6 && bot.entity) {
          // Velocity, not look direction. A yaw check cancelled every stair
          // the moment the eyes pointed at a drop.
          const vx = bot.entity.velocity?.x ?? 0;
          const vz = bot.entity.velocity?.z ?? 0;
          const sx = Math.abs(vx) >= Math.abs(vz) && Math.abs(vx) > 0.06 ? Math.sign(vx) : 0;
          const sz = sx === 0 && Math.abs(vz) > 0.06 ? Math.sign(vz) : 0;
          if (sx || sz) {
            const f = bot.entity.position.floored();
            let air = 0;
            for (let dy = 1; dy <= 4; dy++) {
              const b = bot.blockAt(f.offset(sx, -dy, sz));
              if (!b || /^(air|cave_air|void_air)$/.test(b.name)) air++;
              else break;
            }
            if (air >= 4) {
              bot.pathfinder.setGoal(null);
              bot.clearControlStates();
              finish(() => reject(new Error("ledge")));
            }
          }
        }
        // Bridge guard: the pathfinder sneaks only while it is placing —
        // walking the just-placed line between nodes happens at full speed,
        // and sprint over a 1-wide lava crossing ends in the lake. Hold
        // sneak while the footing is a knife-edge instead.
        const edge = edgeGuardSneak(bot);
        setSneak(edge);
        if (edge) {
          // a ghast in fireball range makes a bridge leg a losing bet —
          // its shots shatter the netherrack line under the walker. Bail
          // off the edge toward cover instead of finishing the crossing.
          const ghast = Object.values(bot.entities || {}).find(
            (e) =>
              e?.position &&
              e !== bot.entity &&
              String(e.name || "") === "ghast" &&
              e.position.distanceTo(bot.entity.position) < 40
          );
          if (ghast) {
            setSneak(false);
            bump("nether_bails");
            try {
              bot.pathfinder.setGoal(
                new goals.GoalInvert(new goals.GoalNear(ghast.position.x, ghast.position.y, ghast.position.z, 30)),
                true
              );
            } catch {
              /* still bail the goto itself */
            }
            finish(() => reject(new Error("ghast over bridge")));
            // stop this tick's remaining checks — a "hostile close" abort
            // here would clear the retreat goal we just handed the bot
            return;
          }
        }
        const armedNow = bot.inventory?.items().some((i) => /_sword|_axe/.test(i.name));
        if (!armedNow && bot.entity) {
          const me = bot.entity.position;
          const threat = Object.values(bot.entities || {}).some((e) => {
            if (!e?.position || e === bot.entity) return false;
            const n = String(e.name || "");
            if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(n)) return false;
            if (Math.abs(e.position.y - me.y) > 8) return false;
            const d = e.position.distanceTo(me);
            const ranged = /skeleton|stray|pillager|witch/.test(n);
            return d < (ranged ? 16 : 8);
          });
          if (threat) {
            // A flee goal is farther from the shooter than we are. Cancelling
            // that goto pinned the bot in crossbow range (the pillager shot).
            const goal = bot.pathfinder.goal;
            const gx = goal?.x;
            const gz = goal?.z;
            let fleeing = false;
            if (Number.isFinite(gx) && Number.isFinite(gz)) {
              let near = null;
              let best = 1e9;
              for (const e of Object.values(bot.entities || {})) {
                if (!e?.position || e === bot.entity) continue;
                if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || ""))) continue;
                const d = e.position.distanceTo(me);
                if (d < best) {
                  best = d;
                  near = e;
                }
              }
              if (near) {
                const goalD = Math.hypot(gx - near.position.x, gz - near.position.z);
                if (goalD > best + 4) fleeing = true;
              }
            }
            if (!fleeing) {
              bot.pathfinder.setGoal(null);
              bot.clearControlStates();
              finish(() => reject(new Error("hostile close")));
            }
          }
        }
      } catch {
        /* air check is best-effort */
      }
    }, 250);
    abortExploreGuard();
  });
}

function sleep(ms) {
  const k = process.env.SELFTEST_FAST === "1" ? 20 : 1;
  return new Promise((r) => setTimeout(r, Math.ceil(ms / k)));
}

export { setupMovements };
