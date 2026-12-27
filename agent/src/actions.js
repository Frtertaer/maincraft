import { stepStale } from "./stepctl.js";
import { act, bump, getAct } from "./runstate.js";
import { frameHasEye } from "./insurance.js";
import pkgPathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import {
  FLOOD_ZONE_YBAND,
  floodZoneHit,
  inFlood,
  goalForbidden,
  routeWet,
  wetGoalRejected,
  steerDryGoal,
  dropLosWall,
  fluidLevelOf,
  isWaterSource,
  isLavaSource,
  entityInWater,
  PASSABLE_BLOCK,
  installNetherCliffControlLock,
} from "./core/hazards.js";
import {
  toolRemainingUses,
  requiredPickTier,
  pickHarvestsBlock,
  cheapestAdequatePickFromItems,
  cheapestAdequatePick,
  equipBestTool,
  bestHarvestPick,
  ORE_RE,
} from "./core/equip.js";
import { oreBlacklisted, oreStrike, canHarvestType, tuneFragile, runDigAction } from "./core/dig.js";
import {
  setupMovements,
  sneakStepTo,
  goto,
  sleep,
  cancelBlazePackMove,
  blazeLivePackSnapshot,
  blazeLivePackMoveVeto,
  installBlazePackMoveGuard,
} from "./core/move.js";

const { goals } = pkgPathfinder;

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
        return await runDigAction(bot, action, { goto });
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

const WEAPON_RESERVE_USES = 48;

const WEAPON_RANK = [
  "netherite_sword", "diamond_sword", "iron_sword", "stone_sword",
  "netherite_axe", "diamond_axe", "iron_axe", "stone_axe",
  "golden_sword", "wooden_sword", "golden_axe", "wooden_axe",
];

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

const WATER_CRITTERS = /^(cod|salmon|squid|glow_squid|tropical_fish|pufferfish)$/;

export {
  FLOOD_ZONE_YBAND,
  floodZoneHit,
  inFlood,
  goalForbidden,
  routeWet,
  steerDryGoal,
  dropLosWall,
  fluidLevelOf,
  isWaterSource,
  isLavaSource,
  toolRemainingUses,
  requiredPickTier,
  pickHarvestsBlock,
  cheapestAdequatePickFromItems,
  cheapestAdequatePick,
  equipBestTool,
  sneakStepTo,
  setupMovements,
  blazeLivePackSnapshot,
  blazeLivePackMoveVeto,
  installBlazePackMoveGuard,
};
