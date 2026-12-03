import { Vec3 } from "vec3";
import { executeAction, cheapestAdequatePick, equipBestShield } from "./actions.js";

const AIR = new Set(["air", "cave_air", "void_air"]);

// One worn gold piece pacifies piglins. Boots are the cheap craft (4);
// a helmet (5) is optional and only after boots already exist.
export function goldArmorPlan({ nuggets = 0, ingots = 0, boots = 0, helmet = 0, wearing = false } = {}) {
  if (wearing) return "done";
  if (boots > 0 && helmet <= 0 && ingots >= 5) return "craft_helmet";
  if (boots > 0 || helmet > 0) return "equip";
  if (ingots >= 4) return "craft_boots";
  if (nuggets >= 9) return "craft_ingot";
  return "mine";
}

function bound(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function countNamed(bot, name) {
  let n = 0;
  const seen = new Set();
  const add = (it) => {
    if (!it || it.name !== name) return;
    const id = it.slot != null ? `s${it.slot}` : it;
    if (seen.has(id)) return;
    seen.add(id);
    n += Number(it.count) || 1;
  };
  try {
    for (const it of bot.inventory?.items?.() || []) add(it);
  } catch {
    /* bag unreadable */
  }
  const slots = bot.inventory?.slots;
  if (slots) for (let s = 5; s <= 8; s++) add(slots[s]);
  return n;
}

function wearingGold(bot) {
  const slots = bot.inventory?.slots;
  if (!slots) return false;
  for (let s = 5; s <= 8; s++) {
    if (String(slots[s]?.name || "").startsWith("golden_")) return true;
  }
  return false;
}

function goldSnapshot(bot) {
  return {
    nuggets: countNamed(bot, "gold_nugget"),
    ingots: countNamed(bot, "gold_ingot"),
    boots: countNamed(bot, "golden_boots"),
    helmet: countNamed(bot, "golden_helmet"),
    wearing: wearingGold(bot),
  };
}

function findItem(bot, name) {
  try {
    return (bot.inventory?.items?.() || []).find((i) => i && i.name === name) || null;
  } catch {
    return null;
  }
}

function blaze(ok, message, done) {
  return { ok: !!ok, phase: "blaze", message, done: !!done };
}

async function closeUi(bot) {
  const win = bot.currentWindow;
  if (!win || win === bot.inventory) return;
  try {
    bot.closeWindow(win);
  } catch {
    /* already closed */
  }
}

async function equipNamed(bot, name, dest) {
  const item = findItem(bot, name);
  if (!item || typeof bot.equip !== "function") return false;
  await closeUi(bot);
  await bound(Promise.resolve(bot.equip(item, dest)), 6000);
  return true;
}

function solidFloor(block) {
  if (!block || AIR.has(block.name)) return false;
  if (/lava|water|fire|magma|bubble|kelp|seagrass|campfire/.test(block.name || "")) return false;
  if (block.boundingBox && block.boundingBox !== "block") return false;
  return true;
}

function tableSpot(bot) {
  const pos = bot.entity?.position;
  if (!pos) return null;
  const feet = typeof pos.floored === "function"
    ? pos.floored()
    : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (const [dx, dz] of dirs) {
    const target = feet.offset(dx, 0, dz);
    const at = bot.blockAt?.(target);
    const below = bot.blockAt?.(target.offset(0, -1, 0));
    if (at && AIR.has(at.name) && solidFloor(below)) return target;
  }
  return null;
}

async function ensureTable(bot, mcData) {
  const near = bot.findBlock?.({
    matching: (b) => b && b.name === "crafting_table",
    maxDistance: 6,
  });
  if (near) return near;
  if (!findItem(bot, "crafting_table")) return null;
  const target = tableSpot(bot);
  if (!target) return null;
  const placed = await executeAction(
    bot,
    { type: "place", item: "crafting_table", x: target.x, y: target.y, z: target.z, face: "top" },
    mcData
  ).catch(() => ({ ok: false }));
  if (placed?.ok) return bot.blockAt?.(target) || target;
  const below = bot.blockAt?.(target.offset(0, -1, 0));
  const carried = findItem(bot, "crafting_table");
  if (!below || !carried) return null;
  try {
    await closeUi(bot);
    await bound(Promise.resolve(bot.equip(carried, "hand")), 4000);
    await bound(Promise.resolve(bot.placeBlock(below, new Vec3(0, 1, 0))), 5000);
  } catch {
    return null;
  }
  return bot.findBlock?.({
    matching: (b) => b && b.name === "crafting_table",
    maxDistance: 6,
  }) || bot.blockAt?.(target) || null;
}

async function craftPiece(bot, mcData, item, count) {
  await ensureTable(bot, mcData);
  return executeAction(bot, { type: "craft", item, count }, mcData).catch((err) => ({
    ok: false,
    message: err?.message || String(err),
  }));
}

function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") {
    try {
      return a.distanceTo(b);
    } catch {
      /* plain coords */
    }
  }
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0), (a.z || 0) - (b.z || 0));
}

function mobName(entity) {
  return String(entity?.name || entity?.displayName || "")
    .toLowerCase()
    .replace(/^minecraft:/, "")
    .replace(/ /g, "_");
}

function piglinNear(bot, pos) {
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const name = mobName(e);
    if (name !== "piglin" && name !== "piglin_brute") continue;
    if (dist(pos, e.position) <= 10) return true;
  }
  return false;
}

// Soft rock (netherrack, nether_gold_ore) digs fine on a stone-tier pick —
// those get the weakest-adequate order so diamond/netherite swings stay
// reserved for basalt and fortress blocks.
const SOFT_DIG = /^(nether_gold_ore|netherrack)$/;
const PICK_TIER = {
  wooden_pickaxe: 0,
  golden_pickaxe: 1,
  stone_pickaxe: 2,
  iron_pickaxe: 3,
  diamond_pickaxe: 4,
  netherite_pickaxe: 5,
};

async function equipPick(bot, target) {
  const items = (() => {
    try {
      return bot.inventory?.items?.() || [];
    } catch {
      return [];
    }
  })();
  const picks = items.filter((i) => typeof i?.name === "string" && i.name.endsWith("_pickaxe"));
  const pick = cheapestAdequatePick(bot, { name: String(target || "") }) || picks[0];
  if (!pick || bot.heldItem?.name === pick.name) return;
  try {
    await closeUi(bot);
    await bound(Promise.resolve(bot.equip(pick, "hand")), 6000);
  } catch {
    /* dig still tries to seat a pick */
  }
}

function droppedName(entity) {
  try {
    return entity?.getDroppedItem?.()?.name || "";
  } catch {
    return "";
  }
}

async function scoopNuggets(bot, mcData, t0) {
  // actions.js has no item-pickup verb — walk onto the drop.
  const drops = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || !bot.entity?.position) continue;
    if (droppedName(e) !== "gold_nugget") continue;
    const d = dist(bot.entity.position, e.position);
    if (d > 8) continue;
    drops.push({ e, d });
  }
  drops.sort((a, b) => a.d - b.d);
  for (const { e } of drops.slice(0, 2)) {
    if (Date.now() - t0 > 16000) break;
    await executeAction(
      bot,
      { type: "goto", x: e.position.x, y: e.position.y, z: e.position.z, range: 1, timeoutMs: 3000 },
      mcData
    ).catch(() => null);
  }
}

async function mineOre(bot, mcData) {
  const t0 = Date.now();
  const me = bot.entity?.position;
  const feet = me && (typeof me.floored === "function"
    ? me.floored()
    : new Vec3(Math.floor(me.x), Math.floor(me.y), Math.floor(me.z)));
  // run_20261121_1531: the 32m/count32 findBlocks scan cost ~3.5s SYNC per
  // call (every 6-9s tick-drift spike ended ~3.5s after "[nether-gold]
  // mine") and still dug nothing — the dig leash was 4.2m all along, so
  // 234/394 loop iterations ended as "dug nuggets=5" no-ops that claimed
  // the step and starved travel. Probe the actual reach straight through
  // blockAt (~405 cells, no chunk scan) instead.
  const positions = [];
  if (feet) {
    for (let dx = -4; dx <= 4; dx++) {
      for (let dz = -4; dz <= 4; dz++) {
        for (let dy = -1; dy <= 4; dy++) {
          if (dx * dx + dy * dy + dz * dz > 4.2 * 4.2) continue;
          const b = bot.blockAt?.(feet.offset(dx, dy, dz));
          if (b && b.name === "nether_gold_ore") positions.push(b.position || feet.offset(dx, dy, dz));
        }
      }
    }
  }
  if (!positions.length) return blaze(false, "no nether_gold_ore in reach", false);
  // A goto onto a cliff lip or off the safe cell over a cavern is not a
  // mine. Same-column ore (no XZ step) stays in reach.
  const kept = [];
  let cliffFns = null;
  for (const orePos of positions) {
    const ox = Math.floor(orePos.x);
    const oy = Math.floor(orePos.y);
    const oz = Math.floor(orePos.z);
    if (feet && (ox !== feet.x || oz !== feet.z)) {
      if (!cliffFns) cliffFns = await import("./nether-fortress.js");
      const dir = { dx: Math.sign(ox - feet.x), dz: Math.sign(oz - feet.z) };
      const exposed =
        cliffFns.isCliffExposedCell?.(bot, ox, oy, oz, dir) ||
        cliffFns.isCliffExposedCell?.(bot, feet.x, feet.y, feet.z, dir) ||
        cliffFns.deepShaftColumn?.(bot, ox, feet.y, oz);
      if (exposed) continue;
    }
    kept.push(orePos);
  }
  positions.length = 0;
  positions.push(...kept);
  if (!positions.length) return blaze(false, "nether gold ore guarded", false);
  // Faces that already failed a verified dig stay poison for 60s — a face
  // the dig action cannot break must not be re-swung every step.
  bot._oreFail = bot._oreFail || new Map();
  const now = Date.now();
  const safe = positions
    .filter((p) => p && !piglinNear(bot, p))
    .filter((p) => {
      const t = bot._oreFail.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`);
      return !(t != null && now - t < 60000);
    })
    .map((p) => ({ p, d: dist(me, p) }))
    .sort((a, b) => a.d - b.d);
  if (!safe.length) return blaze(false, "nether gold ore guarded", false);
  await equipPick(bot, "nether_gold_ore");
  const tried = new Set();
  let dug = 0;
  for (const { p } of safe) {
    if (dug >= 4) break;
    if (Date.now() - t0 > 12000) break;
    const block = bot.blockAt?.(p);
    const x = Math.floor(block?.position?.x ?? p.x);
    const y = Math.floor(block?.position?.y ?? p.y);
    const z = Math.floor(block?.position?.z ?? p.z);
    const key = `${x},${y},${z}`;
    if (tried.has(key)) continue;
    tried.add(key);
    if (block && block.name && block.name !== "nether_gold_ore") continue;
    if (piglinNear(bot, block?.position || p)) continue;
    // run_20261121_0131: digging ore 30m out sent the goto over a rim into
    // the lava sea. Only mine what is already in arm's reach — the climb
    // and tunnel legs keep surfacing new ore as they travel.
    if (dist(me, { x, y, z }) > 4.2) continue;
    const left = 15000 - (Date.now() - t0);
    if (left < 3500) break;
    const d = await executeAction(
      bot,
      { type: "dig", x, y, z, timeoutMs: Math.min(8000, left) },
      mcData
    ).catch(() => null);
    // 19,41,10: an unreachable ore face returned ok:true forever with
    // nuggets=0. A dig counts only when the cell verifiably stopped being
    // ore; anything else poisons the face for a minute via _oreFail.
    const after = bot.blockAt?.(new Vec3(x, y, z));
    if (d?.ok !== false && after && after.name !== "nether_gold_ore") {
      dug += 1;
    } else {
      bot._oreFail.set(key, Date.now());
    }
  }
  const held = countNamed(bot, "gold_nugget");
  await scoopNuggets(bot, mcData, t0);
  const n = countNamed(bot, "gold_nugget");
  // Only real work claims the caller's step: a verified break, or nuggets
  // actually picked off the ground. Everything else falls through to the
  // travel step (and can arm the forfeit) behind the /guarded/ message —
  // the old unconditional "dug nuggets=" claim was the livelock.
  if (dug > 0 || n > held) {
    return blaze(true, `nether gold ore dug nuggets=${n}`, false);
  }
  return blaze(false, "nether gold ore guarded", false);
}

// ── everlasting pick + table return ──────────────────────────────────

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function invItems(bot) {
  try {
    return bot.inventory?.items?.() || [];
  } catch {
    return [];
  }
}

function countWhere(bot, pred) {
  let n = 0;
  for (const i of invItems(bot)) {
    if (i && pred(i)) n += Number(i.count) || 1;
  }
  return n;
}

// Wood that still crafts to planks (nether stems and hyphae included);
// stripped_* is build stock only — it never makes planks.
const CRAFTABLE_WOOD = (i) =>
  /(_log|_stem|_wood|_hyphae)$|^bamboo$|^bamboo_block$/.test(String(i?.name || "")) &&
  !String(i?.name || "").startsWith("stripped_");
const PLANKS = (i) => /_planks$/.test(String(i?.name || ""));

function plankNameFor(srcName) {
  const n = String(srcName || "");
  if (n.includes("crimson")) return "crimson_planks";
  if (n.includes("warped")) return "warped_planks";
  if (n.includes("spruce")) return "spruce_planks";
  if (n.includes("birch")) return "birch_planks";
  if (n.includes("jungle")) return "jungle_planks";
  if (n.includes("acacia")) return "acacia_planks";
  if (n.includes("dark_oak")) return "dark_oak_planks";
  if (n.includes("mangrove")) return "mangrove_planks";
  if (n.includes("cherry")) return "cherry_planks";
  if (n.includes("pale_oak")) return "pale_oak_planks";
  if (n.includes("bamboo")) return "bamboo_planks";
  return "oak_planks";
}

// vanilla caps for when a pick's maxDurability is not exposed
const PICK_MAX = {
  golden_pickaxe: 32,
  wooden_pickaxe: 59,
  stone_pickaxe: 131,
  iron_pickaxe: 250,
  diamond_pickaxe: 1561,
  netherite_pickaxe: 2031,
};

// Remaining uses = maxDurability - durabilityUsed when exposed (a bare
// `durability` field also reads as remaining); presence alone = fresh.
function pickRemaining(it) {
  const max = Number(it?.maxDurability) || PICK_MAX[String(it?.name || "")] || 131;
  if (it?.durabilityUsed != null) return Math.max(0, max - Number(it.durabilityUsed));
  if (it?.durability != null) return Number(it.durability);
  return max;
}

function scanPicks(bot) {
  const seen = new Set();
  const picks = [];
  const add = (it) => {
    if (!it || !/_pickaxe$/.test(String(it.name || ""))) return;
    const id = it.slot != null ? `s${it.slot}` : it;
    if (seen.has(id)) return;
    seen.add(id);
    picks.push({ item: it, name: it.name, remaining: pickRemaining(it) });
  };
  for (const it of invItems(bot)) add(it);
  add(bot.heldItem);
  return picks;
}

// the dug table's drop slides off the cell on a slope — chase the live
// item entity nearest the old cell (progression.pullTable's hard-won fix)
function tableDropNear(bot, mcData, cx, cy, cz) {
  let best = null;
  let bd = 8;
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.name !== "item") continue;
    let named = droppedName(e) === "crafting_table";
    if (!named && mcData) {
      const metas = Array.isArray(e.metadata) ? e.metadata : Object.values(e.metadata || {});
      for (const m of metas) {
        const id = m?.itemId ?? m?.item_id;
        if (id == null) continue;
        if ((mcData.itemsById?.[id]?.name || mcData.items?.[id]?.name) === "crafting_table") {
          named = true;
          break;
        }
      }
    }
    if (!named) continue;
    const d = dist(e.position, { x: cx, y: cy, z: cz });
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

// One log/stem (or 4 loose planks) rebuilds a lost table in the 2x2 grid
// so later crafts keep working.
async function recraftTable(bot, mcData) {
  const planks = () => countWhere(bot, PLANKS);
  const logIt = invItems(bot).find((i) => CRAFTABLE_WOOD(i)) || null;
  if (planks() < 4) {
    if (!logIt) return;
    await executeAction(bot, { type: "craft", item: plankNameFor(logIt.name), count: 4 }, mcData).catch(() => null);
    if (planks() < 4) return;
  }
  await executeAction(bot, { type: "craft", item: "crafting_table", count: 1 }, mcData).catch(() => null);
}

// A nether craft leaves its station standing in the world — dig the
// crafting_table back up and walk onto the drop until the bag has it.
// When the drop escapes and wood is aboard, recraft the table outright.
async function recoverTable(bot, mcData) {
  try {
    if (countNamed(bot, "crafting_table") >= 1) return;
    const t = bot.findBlock?.({
      matching: (b) => b && b.name === "crafting_table",
      maxDistance: 8,
    });
    if (t?.position) {
      const cx = t.position.x + 0.5;
      const cy = t.position.y + 0.5;
      const cz = t.position.z + 0.5;
      await executeAction(
        bot,
        { type: "dig", x: t.position.x, y: t.position.y, z: t.position.z, timeoutMs: 8000 },
        mcData
      ).catch(() => null);
      const dl = Date.now();
      while (countNamed(bot, "crafting_table") < 1 && Date.now() - dl < 3000) {
        const drop = tableDropNear(bot, mcData, cx, cy, cz);
        const at = drop?.position || { x: cx, y: cy, z: cz };
        await executeAction(
          bot,
          {
            type: "goto",
            x: Math.floor(at.x) + 0.5,
            y: Math.floor(at.y),
            z: Math.floor(at.z) + 0.5,
            range: 1,
            timeoutMs: 1200,
          },
          mcData
        ).catch(() => null);
        await sleep(200);
      }
    }
    if (countNamed(bot, "crafting_table") < 1) await recraftTable(bot, mcData);
  } catch {
    /* keep it for the next craft */
  }
}

// Cut `want` sticks from carried wood: log/stem -> planks -> sticks. Only
// runs when at least one wood source is aboard — no wood, no handles.
async function ensureNetherSticks(bot, mcData, want = 4) {
  const planks = () => countWhere(bot, PLANKS);
  if (countNamed(bot, "stick") >= want) return;
  if (planks() < Math.ceil(want / 2)) {
    const logIt = invItems(bot).find((i) => CRAFTABLE_WOOD(i)) || null;
    if (logIt) {
      const logs = countWhere(bot, CRAFTABLE_WOOD);
      const sets = Math.min(logs, Math.max(1, Math.ceil((Math.ceil(want / 2) - planks()) / 4)));
      await executeAction(bot, { type: "craft", item: plankNameFor(logIt.name), count: sets * 4 }, mcData).catch(() => null);
    }
  }
  if (planks() >= 2 && countNamed(bot, "stick") < want) {
    await executeAction(bot, { type: "craft", item: "stick", count: Math.max(4, want) }, mcData).catch(() => null);
  }
}

// ~6 pick-head blocks (blackstone + the cobble family) inside arm's
// reach — blackstone pockets sit inside the netherrack these steps
// already dig, so the dying pick mines its own replacement heads.
const FIRM_BLOCK = /^(blackstone|cobblestone|cobbled_deepslate)$/;

async function mineFirmStone(bot, mcData, n = 6) {
  const me = bot.entity?.position;
  if (!me) return 0;
  const feet = typeof me.floored === "function"
    ? me.floored()
    : new Vec3(Math.floor(me.x), Math.floor(me.y), Math.floor(me.z));
  const spots = [];
  for (let dx = -4; dx <= 4; dx++) {
    for (let dz = -4; dz <= 4; dz++) {
      for (let dy = -1; dy <= 4; dy++) {
        if (dx * dx + dy * dy + dz * dz > 4.2 * 4.2) continue;
        const b = bot.blockAt?.(feet.offset(dx, dy, dz));
        if (b && FIRM_BLOCK.test(b.name || "")) spots.push(b.position || feet.offset(dx, dy, dz));
      }
    }
  }
  if (!spots.length) return 0;
  spots.sort((a, b) => dist(me, a) - dist(me, b));
  await equipPick(bot, "netherrack");
  let dug = 0;
  const t0 = Date.now();
  for (const p of spots) {
    if (dug >= n || Date.now() - t0 > 9000) break;
    const b = bot.blockAt?.(p);
    if (!b || !FIRM_BLOCK.test(b.name || "")) continue;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    const d = await executeAction(
      bot,
      { type: "dig", x, y, z, timeoutMs: Math.min(6000, Math.max(1500, 9500 - (Date.now() - t0))) },
      mcData
    ).catch(() => null);
    const after = bot.blockAt?.(new Vec3(x, y, z));
    if (d?.ok !== false && after && !FIRM_BLOCK.test(after.name || "")) dug += 1;
  }
  return dug;
}

function roofGoldContext(bot, state) {
  const y = bot?.entity?.position?.y ?? 0;
  if (y >= 88) return true;
  if (!state || typeof state !== "object") return false;
  if (state._roofMode || state._roofBypass || state._descentLock) return true;
  if (state._fortressSite && y >= 88) return true;
  return false;
}

function haltGoldChase(bot) {
  try { bot.pathfinder?.setGoal?.(null); } catch { /* no pathfinder */ }
  for (const k of ["forward", "back", "left", "right", "sprint", "jump"]) {
    try { bot.setControlState?.(k, false); } catch { /* controls gone */ }
  }
}

export async function ensureNetherGoldArmor(bot, mcData, log, state = null) {
  const snap = goldSnapshot(bot);
  // Already pacified — fortress travel can start. No barter stockpile here.
  if (snap.wearing) return blaze(true, "gold armor on", true);
  const plan = goldArmorPlan(snap);
  // iter81 run-99: [nether-gold] mine is logged on the roof bore and the
  // dig vacuum / nugget scoop is an ordinary pathfinder.goto with no
  // cliff-lock. During the roof highway the step stays on the safe cell.
  if (plan === "mine" && roofGoldContext(bot, state)) {
    haltGoldChase(bot);
    if (typeof log === "function") log("[nether-gold] roof-hold");
    return blaze(true, "gold roof hold", true);
  }
  if (typeof log === "function") log(`[nether-gold] ${plan}`);
  if (plan === "done") return blaze(true, "gold armor on", true);

  if (plan === "equip") {
    try {
      if (findItem(bot, "golden_boots")) await equipNamed(bot, "golden_boots", "feet");
      else if (findItem(bot, "golden_helmet")) await equipNamed(bot, "golden_helmet", "head");
    } catch {
      /* stay unarmored this tick */
    }
    const on = wearingGold(bot);
    // Caller contract (progression.js): only a message with done===false
    // claims the step — a failed equip returning done:false retried the
    // same broken action every iteration and starved travel. done:true
    // falls through, same convention as "gold armor on".
    if (!on) return { ok: false, done: true, message: "equipped gold armor" };
    return blaze(true, "equipped gold armor", true);
  }

  if (plan === "craft_ingot") {
    const count = Math.min(4, Math.floor(countNamed(bot, "gold_nugget") / 9));
    if (count < 1) return { ok: false, done: true, message: "nuggets to ingots" };
    const crafted = await craftPiece(bot, mcData, "gold_ingot", count);
    // the station rides in the bag — dig the placed table back up
    await recoverTable(bot, mcData);
    if (!crafted?.ok) return { ok: false, done: true, message: "nuggets to ingots" };
    return blaze(true, "nuggets to ingots", false);
  }

  if (plan === "craft_boots") {
    const crafted = await craftPiece(bot, mcData, "golden_boots", 1);
    // run 25's bug: the table stayed in the world after the boots craft
    // and every later 3x3 craft starved — take it back
    await recoverTable(bot, mcData);
    if (crafted?.ok) {
      try {
        await equipNamed(bot, "golden_boots", "feet");
      } catch {
        /* next tick equips from the bag */
      }
    }
    const on = wearingGold(bot);
    if (!(crafted?.ok && on)) return { ok: false, done: true, message: "golden_boots" };
    return blaze(true, "golden_boots", true);
  }

  if (plan === "craft_helmet") {
    if (!((snap.boots > 0 || snap.wearing) && snap.ingots >= 5)) return { ok: false, done: true, message: "golden_helmet" };
    const crafted = await craftPiece(bot, mcData, "golden_helmet", 1);
    await recoverTable(bot, mcData);
    try {
      if (findItem(bot, "golden_helmet")) await equipNamed(bot, "golden_helmet", "head");
      if (!wearingGold(bot) && findItem(bot, "golden_boots")) await equipNamed(bot, "golden_boots", "feet");
    } catch {
      /* piece stays in the bag */
    }
    const on = wearingGold(bot);
    if (!(!!crafted?.ok || on)) return { ok: false, done: true, message: "golden_helmet" };
    return blaze(true, "golden_helmet", on);
  }

  // A forfeit is sticky — otherwise every fifth step still burns ~15s of
  // dead swings. Fresh nuggets/ingots picked up along a tunnel leg clear
  // it and the craft plan takes over again.
  if (bot._goldForfeit && snap.nuggets < 1 && snap.ingots < 1) {
    // run 044623: a basalt-deltas dry hole stayed forfeited through a biome
    // change — wart forest/wastes ore scrolled past unmined while the step
    // went dark. >=40m from the forfeit spot with gold armor still not worn
    // (snap.wearing is already false past the check above) earns a retry.
    const pos = bot.entity?.position;
    const fp = bot._goldForfeitPos;
    const far = !!(pos && fp && dist(pos, fp) >= 40);
    if (!(far && !snap.wearing)) return blaze(true, "gold hunt forfeited", true);
    if (typeof log === "function") log(`[nether-gold] forfeit lifted ${Math.round(dist(pos, fp))}m out — retrying ore`);
  }
  bot._goldForfeit = false;
  bot._goldForfeitPos = null;
  const mined = await mineOre(bot, mcData);
  // 19,41,10: ore inside 32m but every pass came back nuggets=0 — the
  // faces were unreachable and the drops burn in the rim lava. Claiming
  // the step forever starves the fortress hunt; five dry calls forfeit
  // the armor errand (tunnel legs still surface fresh ore on the way).
  if (/\bnuggets=0\b/.test(String(mined?.message || ""))) {
    bot._goldDry = (bot._goldDry || 0) + 1;
    if (bot._goldDry >= 5) {
      bot._goldDry = 0;
      bot._goldForfeit = true;
      // run 044623: remember where the ore went dry — 40m of travel under
      // a new biome lifts the forfeit (checked at the top of this step)
      const gp = bot.entity?.position;
      bot._goldForfeitPos = gp && Number.isFinite(gp.x) ? { x: gp.x, y: gp.y, z: gp.z } : null;
      return blaze(true, "gold hunt dry — unarmored", true);
    }
  } else {
    bot._goldDry = 0;
  }
  return mined;
}

function netherHostilesNear(bot, maxDistance = 16) {
  const me = bot?.entity?.position;
  if (!me) return [];
  const now = Date.now();
  const out = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity || e.isValid === false) continue;
    const name = mobName(e);
    let hostile = /^(blaze|wither_skeleton|ghast|magma_cube|hoglin|zoglin|piglin_brute|zombified_piglin)$/.test(name);
    if (!hostile && name === "piglin") {
      let baby = e?.baby === true || e?.isBaby === true;
      try {
        const ix = bot?.registry?.entitiesByName?.piglin?.metadataKeys?.indexOf("baby") ?? -1;
        if (ix >= 0) baby = !!e?.metadata?.[ix];
      } catch {}
      hostile = !baby && (!wearingGold(bot) || now - Number(bot?._lastHurtAt || 0) <= 6000);
    }
    if (!hostile) continue;
    const d = dist(me, e.position);
    if (Number.isFinite(d) && d <= maxDistance) out.push({ e, d, name });
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

function netherSpawnerMemory(bot, state) {
  const out = new Map();
  const add = (p) => {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
    const x = Math.floor(p.x);
    const y = Number.isFinite(p.y) ? Math.floor(p.y) : Math.floor(bot?.entity?.position?.y ?? 0);
    const z = Math.floor(p.z);
    out.set(`${x},${y},${z}`, { x, y, z });
  };
  add(state?._split5Spawner);
  add(state?._scSpawner);
  add(state?._split5SpawnerDemoted);
  add(state?._blazeSpawnerApproach);
  if (state?._split5SpawnerKnown && typeof state._split5SpawnerKnown === "object") {
    for (const p of Object.values(state._split5SpawnerKnown)) add(p);
  }
  if (bot?._blazeSpawnerTargetKeys && typeof bot._blazeSpawnerTargetKeys === "object") {
    for (const key of Object.keys(bot._blazeSpawnerTargetKeys)) {
      const [x, y, z] = key.split(",").map(Number);
      add({ x, y, z });
    }
  }
  return [...out.values()];
}

// Crafting-table maintenance is never worth a blaze crossfire. The gate is
// deliberately shared by the split5 owner, legacy phase fallback and the
// soft-rock pick protection: a verified cage inside 18m (while rods are
// still being farmed), any close nether hostile, low hp, recent hurt or an
// active combat owner all make the pick service wait for a safer cell.
export function netherCraftSafety(bot, state = {}) {
  const me = bot?.entity?.position;
  const now = Date.now();
  const hp = Number(bot?.health ?? 20);
  const rods = countNamed(bot, "blaze_rod");
  const reasons = [];
  let nearestSpawner = null;
  if (me && rods < 7) {
    for (const p of netherSpawnerMemory(bot, state)) {
      const d = dist(me, p);
      if (!nearestSpawner || d < nearestSpawner.d) nearestSpawner = { ...p, d };
    }
  }
  const hostiles = netherHostilesNear(bot, 16);
  const recentHurt = now - Number(bot?._lastHurtAt || 0) < 8000;
  const combatActive = [
    bot?._combatReflexUntil,
    bot?._combatInterruptUntil,
    bot?._split5BlazeSafetyUntil,
    bot?._split5BlazeMeleeUntil,
  ].some((until) => Number(until || 0) > now);
  if (nearestSpawner && nearestSpawner.d <= 18) reasons.push(`spawner@${nearestSpawner.d.toFixed(1)}m`);
  if (hostiles.length) reasons.push(`hostile:${hostiles[0].name}@${hostiles[0].d.toFixed(1)}m`);
  if (hp <= 16) reasons.push(`hp=${Math.round(hp * 10) / 10}`);
  if (recentHurt) reasons.push("recent-hurt");
  if (combatActive) reasons.push("combat-active");
  return {
    safe: reasons.length === 0,
    reasons,
    rods,
    hp,
    hostiles,
    hostileCount: hostiles.length,
    nearestHostile: hostiles[0] || null,
    nearestSpawner,
    recentHurt,
    combatActive,
  };
}

function startNetherPickAbortGuard(bot) {
  try { bot._netherCraftAbortArmed = true; } catch {}
  const hp0 = Number(bot?.health ?? 20);
  const hurtAt0 = Number(bot?._lastHurtAt || 0);
  let reason = null;
  let stopped = false;
  let notify = null;
  const abortPromise = new Promise((resolve) => {
    notify = resolve;
  });
  const restoreShield = () => {
    const raise = () => {
      try {
        if (typeof bot?.activateItem === "function" && bot?.inventory?.slots?.[45]?.name === "shield") {
          bot.activateItem(true);
          bot._shieldUseActive = true;
          bot.usingHeldItem = true;
        }
      } catch {}
    };
    try {
      if (bot?.inventory?.slots?.[45]?.name === "shield") raise();
      else if (typeof equipBestShield === "function") {
        Promise.resolve(equipBestShield(bot)).catch(() => null).finally(raise);
      }
    } catch {}
  };
  const trip = (why) => {
    if (reason || stopped) return reason;
    reason = why;
    try {
      bot._netherCraftAbortUntil = Date.now() + 2500;
      bot._netherCraftAbortReason = why;
    } catch {}
    try { void closeUi(bot); } catch {}
    try { bot.pathfinder?.setGoal?.(null); } catch {}
    try { bot.stopDigging?.(); } catch {}
    restoreShield();
    try { notify(); } catch {}
    return reason;
  };
  const check = () => {
    if (reason || stopped) return reason;
    const hp = Number(bot?.health ?? hp0);
    if (hp < hp0 - 0.05 || Number(bot?._lastHurtAt || 0) > hurtAt0) return trip("hurt");
    const hostile = netherHostilesNear(bot, 10)[0] || null;
    if (hostile) return trip(`hostile:${hostile.name}`);
    return null;
  };
  const timer = setInterval(check, 90);
  if (timer.unref) timer.unref();
  return {
    check,
    reason: () => reason,
    race(promise) {
      if (!promise || typeof promise.then !== "function") return promise;
      return Promise.race([
        promise,
        abortPromise.then(() => {
          throw new Error(`nether pick abort ${reason || "combat"}`);
        }),
      ]);
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

// run 071413 Mineflayer gap: the 1.21.1 book carries all three
// stone_pickaxe rows (blackstone / cobbled_deepslate / cobblestone), but
// recipesFor can still return nothing usable while the bag holds the
// heads — the run carried blackstone x54 + two tables, crafted its
// sticks, then never a pick. The server resolves a hand-filled grid on
// its own, so this drives the table window directly: 3 firm heads in
// grid slots 1,2,3 and 2 sticks in slots 5,8, then take result slot 0.
async function directStonePickCraft(bot, mcData, want = 1, log = null, guard = null) {
  const HEAD = /^(blackstone|cobbled_deepslate|cobblestone)$/;
  const made0 = countNamed(bot, "stone_pickaxe");
  const guardRace = (promise) => (guard && typeof guard.race === "function" ? guard.race(promise) : promise);
  const guardCheck = () => {
    const why = guard && typeof guard.check === "function" ? guard.check() : null;
    if (why) throw new Error(`nether pick abort ${why}`);
  };
  // a crammed pocket drops the result on the floor — borrow the bag sweep
  // for >=3 free slots before the window opens (run 071413 sat 34/36).
  // Lazy import: progression.js statically imports this module, so a
  // top-level edge would close a require cycle — same contract as
  // nether-fortress.js's dynamic ensureNetherPick pull.
  try {
    const prog = await import("./progression.js");
    const free =
      typeof prog.freeSlots === "function"
        ? prog.freeSlots(bot)
        : Math.max(0, 36 - (invItems(bot).length || 0));
    if (free < 3 && typeof prog.clearInventoryPressure === "function") {
      await prog.clearInventoryPressure(bot, mcData, log, 3);
    }
  } catch {
    /* the sweep is best-effort — the craft still tries */
  }
  const table = await ensureTable(bot, mcData);
  const tPos = table?.position || (table && Number.isFinite(table?.x) ? table : null);
  const tBlock = tPos ? bot.blockAt?.(tPos) : null;
  if (!tBlock || tBlock.name !== "crafting_table" || typeof bot.openBlock !== "function") return 0;
  // openBlock reach is ~4m — close in first or the open rejects on range
  const me = bot.entity?.position;
  if (me && dist(me, tBlock.position) > 3.5) {
    await executeAction(
      bot,
      { type: "goto", x: tBlock.position.x, y: tBlock.position.y, z: tBlock.position.z, range: 2, timeoutMs: 12000 },
      mcData
    ).catch(() => null);
  }
  let win = null;
  try {
    await closeUi(bot);
    guardCheck();
    win = await guardRace(bound(Promise.resolve(bot.openBlock(tBlock)), 10000));
    if (!win || !String(win.type || "").startsWith("minecraft:crafting")) {
      throw new Error("non-crafting window");
    }
    // re-anchor stateId: a stale counter makes the server silently drop
    // every ingredient click (same resync rule craftDirect lives by)
    if (bot._syncWindow) await bound(Promise.resolve(bot._syncWindow(win)), 6000).catch(() => null);
    const invStart = typeof win.inventoryStart === "number" ? win.inventoryStart : 10;
    const invEnd = typeof win.inventoryEnd === "number" ? win.inventoryEnd : win.slots?.length || 46;
    const inWin = (re) => {
      let n = 0;
      for (let s = invStart; s < invEnd; s += 1) {
        const it = win.slots?.[s];
        if (it && re.test(it.name || "")) n += it.count || 0;
      }
      // a cursor-held remainder is still usable material — rep 2 fills
      // straight off the cursor without a fresh source click
      if (win.selectedItem && re.test(win.selectedItem.name || "")) n += win.selectedItem.count || 0;
      return n;
    };
    const srcSlot = (re) => {
      for (let s = invStart; s < invEnd; s += 1) {
        const it = win.slots?.[s];
        if (it && re.test(it.name || "")) return s;
      }
      return -1;
    };
    const cursorIs = (re) => !!(win.selectedItem && re.test(win.selectedItem.name || ""));
    // pick a matching stack (or keep the cursor's) then right-click ONE
    // unit into the grid cell — same click pair craftDirect verifies by
    const placeOne = async (dest, re) => {
      if (!cursorIs(re)) {
        const s = srcSlot(re);
        if (s < 0) throw new Error("missing pick material");
        await guardRace(bound(Promise.resolve(bot.clickWindow(s, 0, 0)), 8000));
      }
      await guardRace(bound(Promise.resolve(bot.clickWindow(dest, 1, 0)), 8000));
    };
    for (let rep = 0; rep < want; rep += 1) {
      guardCheck();
      if (inWin(HEAD) < 3 || inWin(/^stick$/) < 2) break;
      for (const dest of [1, 2, 3]) await placeOne(dest, HEAD);
      for (const dest of [5, 8]) await placeOne(dest, /^stick$/);
      for (let t = 0; t < 16 && win.slots?.[0]?.name !== "stone_pickaxe"; t += 1) {
        guardCheck();
        await sleep(150);
      }
      if (win.slots?.[0]?.name !== "stone_pickaxe") break;
      await guardRace(bound(Promise.resolve(bot.clickWindow(0, 0, 1)), 8000)); // shift-click → inventory
    }
    if (win.selectedItem && typeof bot.putSelectedItemRange === "function") {
      await bound(Promise.resolve(bot.putSelectedItemRange(invStart, invEnd, win, null)), 6000).catch(() => null);
    }
  } catch {
    /* close + recount decides */
  }
  try {
    if (win && win !== bot.inventory) bot.closeWindow(win);
  } catch {
    /* already closed */
  }
  const made = Math.max(0, countNamed(bot, "stone_pickaxe") - made0);
  if (made > 0 && typeof log === "function") log(`[nether-gold] direct stone_pickaxe x${made} (recipesFor gap)`);
  return made;
}

// Everlasting pick: a pickless bag (or the last pick under ~25 uses)
// rebuilds on a placed crafting_table — 2x stone_pickaxe from
// cobbled_deepslate|blackstone|cobblestone + auto-cut sticks, or 1x
// iron_pickaxe when >=3 ingots ride the bag. While the last pick still
// has <40 uses it first tops the firm bank toward the 12-stone reserve
// line so the craft has heads before the pick snaps. Returns a
// blaze-style step result while it does work, null/false when nothing
// is needed.
export async function ensureNetherPick(bot, mcData, state, log) {
  const gate = netherCraftSafety(bot, state || {});
  if (!gate.safe) return null;
  const guard = startNetherPickAbortGuard(bot);
  try {
    const firm = () =>
      countNamed(bot, "cobbled_deepslate") + countNamed(bot, "blackstone") + countNamed(bot, "cobblestone");
    let picks = scanPicks(bot);
    let dug = 0;

    // pre-mine: a live pick under 40 uses digs its own replacement heads
    // before it dies — top the firm bank up to the 12-stone reserve line
    // so a bridge/wall spend can never starve the next pick craft outright
    // (run 071413: 54 blackstone aboard, 0 pickaxes at the end — every
    // head had been decked away before this could fire at firm<3)
    const cheapReady = () => picks.some((p) => /^(stone|iron)_pickaxe$/.test(p.name));
    const preciousOnly = () => !cheapReady() && picks.some((p) => /^(diamond|netherite)_pickaxe$/.test(p.name));
    const live = picks.reduce((m, p) => Math.max(m, p.remaining), 0);
    const serviceSoon = live < 40;
    const preMineWant = serviceSoon ? 12 : 3;
    if (picks.length >= 1 && (serviceSoon || preciousOnly()) && firm() < preMineWant) {
      dug = await mineFirmStone(bot, mcData, preMineWant - firm());
      picks = scanPicks(bot);
      if (guard.check()) return null;
    }

    const bestRemaining = picks.reduce((m, p) => Math.max(m, p.remaining), 0);
    // Craft the spare before the last cheap pick enters the same long dig
    // that can consume its final dozen uses; pre-mining without the craft
    // still let the run go pickless mid-step.
    const lastDying = picks.length > 0 && bestRemaining < 40;
    const protectPrecious = preciousOnly();
    if (picks.length > 0 && !lastDying && !protectPrecious) return dug > 0 ? blaze(true, "nether pick", false) : null;

    // head material: 3 iron ingots beat cobble — else the firm stack
    const iron = countNamed(bot, "iron_ingot") >= 3;
    if (!iron && firm() < 3) return dug > 0 ? blaze(true, "nether pick", false) : null;

    // handles: 4 sticks for the stone pair, 2 for the iron pick — cut
    // them from any carried log/plank
    const wantSticks = iron ? 2 : 4;
    if (countNamed(bot, "stick") < wantSticks) {
      const wood = countWhere(bot, (i) => CRAFTABLE_WOOD(i) || PLANKS(i));
      if (wood >= 1) await ensureNetherSticks(bot, mcData, wantSticks);
      if (guard.check()) return null;
    }
    if (countNamed(bot, "stick") < 2) return dug > 0 ? blaze(true, "nether pick", false) : null;

    // the pick craft is 3x3 — when no table stands near and none rides
    // the bag, rebuild one from carried wood so the craft can run
    if (
      !findItem(bot, "crafting_table") &&
      !bot.findBlock?.({ matching: (b) => b && b.name === "crafting_table", maxDistance: 6 })
    ) {
      await recraftTable(bot, mcData);
      if (guard.check()) return null;
    }

    // A carried pick (even a precious one being saved) needs one cheap
    // replacement, not a duplicate pair. Only a truly pickless bag keeps the
    // old two-craft reserve behavior.
    const stoneWant = picks.length === 0 ? Math.min(2, Math.max(1, Math.floor(firm() / 3))) : 1;
    if (guard.check()) return null;
    let crafted = iron
      ? await craftPiece(bot, mcData, "iron_pickaxe", 1)
      : await craftPiece(bot, mcData, "stone_pickaxe", stoneWant);
    if (guard.check()) return null;
    // run 071413 Mineflayer gap: recipesFor can return nothing usable for
    // the blackstone/cobbled_deepslate stone_pickaxe rows while the bag
    // holds the material (the run carried blackstone x54 + two tables,
    // crafted its sticks, then never a pick). Drive the grid by hand when
    // the normal craft fails — the server resolves the shape itself.
    if (!crafted?.ok && !iron && firm() >= 3 && countNamed(bot, "stick") >= 2) {
      const made = await directStonePickCraft(bot, mcData, stoneWant, log, guard).catch(() => 0);
      if (made > 0) crafted = { ok: true, message: `direct stone_pickaxe x${made}` };
    }
    // the station is ours — back in the bag whether the craft landed or not
    if (!guard.reason()) await recoverTable(bot, mcData);
    if (crafted?.ok || dug > 0) {
      if (typeof log === "function") log(`[nether-gold] nether pick ${crafted?.ok ? "recrafted" : "recraft failed"}`);
      return blaze(true, "nether pick", false);
    }
    return null;
  } catch {
    return null;
  } finally {
    guard.stop();
  }
}
