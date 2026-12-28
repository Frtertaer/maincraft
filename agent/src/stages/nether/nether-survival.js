import { mostWornStonePickaxe } from "../../core/equip.js";
import { craftEquipmentItem, dropJunkIfNeeded, stonePickCraftMaterials } from "./equipment.js";
import { acted } from "../../planner/stage.js";
import { countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";

const WOOD_TYPES = new Set(["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry", "crimson", "warped"]);
const COBBLE_NAMES = new Set(["cobblestone", "blackstone", "cobbled_deepslate"]);
const AIR_RE = /^(air|cave_air|void_air)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|bubble_column)$/;
const GOLD_ITEMS = ["gold_nugget", "raw_gold", "gold_ingot", "nether_gold_ore", "golden_helmet", "gold_helmet"];
const PICK_FAIL_COOLDOWN_MS = 20000, GOLD_BAN_MS = 120000, GOLD_COOLDOWN_MS = 45000;
const GOLD_STALL_PER_KEY = 3, GOLD_STALL_TOTAL = 6, GOLD_PROGRESS_MARGIN = 0.5;
const MACRO_START_DIST = 4, MACRO_OUT_BONUS = 6, MACRO_IN_PENALTY = 10, MACRO_HARD_PENALTY = 20;

function invItems(bot) {
  try { return bot?.inventory?.items?.() || []; } catch { return []; }
}
const itemName = (item) => normalizeName(item?.name);
function itemCount(item) { const n = Number(item?.count); return Number.isFinite(n) && n > 0 ? n : 1; }
const countName = (items, name) => items.reduce((sum, it) => (itemName(it) === name ? sum + itemCount(it) : sum), 0);
const countCobble = (items) => items.reduce((sum, it) => (COBBLE_NAMES.has(itemName(it)) ? sum + itemCount(it) : sum), 0);
const countPlanks = (items) => items.reduce((sum, it) => (/_planks$/.test(itemName(it)) ? sum + itemCount(it) : sum), 0);
const freeSlots = (bot) => 36 - invItems(bot).length;

function logPlanksName(item) {
  const match = /^(?:stripped_)?([a-z_]+)_(log|stem|wood)$/.exec(itemName(item));
  return match && WOOD_TYPES.has(match[1]) ? `${match[1]}_planks` : null;
}
function woodStock(items) {
  const byWood = new Map();
  for (const item of items) {
    const plankName = logPlanksName(item);
    if (plankName) byWood.set(plankName, (byWood.get(plankName) || 0) + itemCount(item));
  }
  let best = { plankName: null, logs: 0 };
  for (const [plankName, logs] of byWood.entries()) if (logs > best.logs) best = { plankName, logs };
  return best;
}
function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
function blockAt(bot, x, y, z) {
  const me = bot?.entity?.position;
  if (!me) return null;
  const point = typeof me.offset === "function"
    ? me.offset(x - Math.floor(Number(me.x)), y - Math.floor(Number(me.y)), z - Math.floor(Number(me.z)))
    : { x, y, z };
  try { return bot?.blockAt?.(point); } catch { return null; }
}
function hasNearbyTable(bot, maxDistance) {
  try { return !!bot?.findBlock?.({ matching: (b) => normalizeName(b?.name) === "crafting_table", maxDistance }); } catch { return false; }
}
function hasDryPlacementSpot(bot) {
  const me = bot?.entity?.position;
  if (!me) return false;
  const fx = Math.floor(Number(me.x)), fy = Math.floor(Number(me.y)), fz = Math.floor(Number(me.z));
  for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) {
    if (!dx && !dz) continue;
    for (const dy of [0, -1, 1, -2]) {
      const cell = blockAt(bot, fx + dx, fy + dy, fz + dz);
      if (!cell || !AIR_RE.test(normalizeName(cell.name))) continue;
      const below = blockAt(bot, fx + dx, fy + dy - 1, fz + dz);
      if (below && below.boundingBox === "block" && !HOT_RE.test(normalizeName(below.name))) return true;
    }
  }
  return false;
}
function markPickCraftFail(state, now) {
  if (state && typeof state === "object") state._netherPickCraftFailUntil = now + PICK_FAIL_COOLDOWN_MS;
  return null;
}

/** Safe Nether-local stone_pickaxe recraft. Never touches the Overworld. */
export async function ensureNetherStonePickStep(bot, ctx) {
  if (!isNetherDimension(bot)) return null;
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  const now = Date.now();
  if (Number(state?._netherPickCraftFailUntil) > now) return null;
  if (mostWornStonePickaxe(bot)) return null;
  const items = invItems(bot);
  const cobble = countCobble(items);
  if (cobble < 3) return null;
  const sticks0 = countName(items, "stick"), planks0 = countPlanks(items), wood0 = woodStock(items);
  const tableCarried0 = countName(items, "crafting_table") > 0;
  const tableAvailable0 = tableCarried0 || hasNearbyTable(bot, 16);
  if (!(stonePickCraftMaterials(bot) || (!!wood0.plankName && wood0.logs > 0))) return null;
  const sticksGoal0 = cobble >= 6 && (planks0 > 0 || wood0.logs > 0) ? 4 : 2;
  const neededPlanks0 = (sticks0 < sticksGoal0 ? 2 : 0) + (tableAvailable0 ? 0 : 4);
  if (planks0 + wood0.logs * 4 < neededPlanks0) return null;

  if (freeSlots(bot) <= 2) {
    try { await dropJunkIfNeeded(bot, ctx); } catch { /* junk drop best-effort */ }
  }

  const hadLock = Object.prototype.hasOwnProperty.call(bot, "_toolLock");
  const prevLock = bot._toolLock;
  bot._toolLock = true;
  try {
    const tryCraft = async (itemKey, count) => {
      try { return await craftEquipmentItem(bot, ctx, itemKey, count, { depth: 1 }); } catch { return { ok: false }; }
    };

    let planks = countPlanks(invItems(bot)), sticks = countName(invItems(bot), "stick");
    const wood = woodStock(invItems(bot));
    const tableReady = countName(invItems(bot), "crafting_table") > 0 || hasNearbyTable(bot, 16);
    const sticksGoal = cobble >= 6 && (planks > 0 || wood.logs > 0) ? 4 : 2;
    const neededPlanks = (sticks < sticksGoal ? 2 : 0) + (tableReady ? 0 : 4);

    if (planks < neededPlanks) {
      const deficit = neededPlanks - planks;
      if (!wood.plankName || wood.logs <= 0 || wood.logs * 4 < deficit) return markPickCraftFail(state, now);
      if (!(await tryCraft(wood.plankName, deficit))?.ok) return markPickCraftFail(state, now);
      planks = countPlanks(invItems(bot));
      if (planks < neededPlanks) {
        if (!(await tryCraft(wood.plankName, neededPlanks - planks))?.ok) return markPickCraftFail(state, now);
        planks = countPlanks(invItems(bot));
      }
      if (planks < neededPlanks) return markPickCraftFail(state, now);
    }
    if (sticks < sticksGoal) {
      if (countPlanks(invItems(bot)) < 2) return markPickCraftFail(state, now);
      if (!(await tryCraft("stick", 1))?.ok) return markPickCraftFail(state, now);
      sticks = countName(invItems(bot), "stick");
      if (sticks < Math.min(2, sticksGoal)) return markPickCraftFail(state, now);
    }
    if (!hasNearbyTable(bot, 4) && !hasDryPlacementSpot(bot)) return markPickCraftFail(state, now);
    const targetCount = cobble >= 6 && sticks >= 4 ? 2 : 1;
    await tryCraft("stone_pickaxe", targetCount);
  } finally {
    if (hadLock || prevLock !== undefined) bot._toolLock = prevLock;
    else delete bot._toolLock;
  }

  if (mostWornStonePickaxe(bot)) {
    if (state) state._netherPickCraftFailUntil = 0;
    return acted("crafted nether stone_pickaxe from Nether materials", { phase: "nether_prep", reason: "craft-nether-pick" });
  }
  return markPickCraftFail(state, now);
}

/** Remember the macro origin on the first tunnel activation; reset owns the rest. */
export function updateMacroOrigin(course, pos) {
  if (!course || typeof course !== "object") return null;
  const origin = posOf(pos);
  if (!course.macroEscapeOrigin && origin) course.macroEscapeOrigin = { x: origin.x, y: origin.y, z: origin.z };
  course.everTunneled = true;
  return course.macroEscapeOrigin || null;
}

/** Anti-return score bias for tunnel candidates away from the macro origin/portal. */
export function macroEscapeAdjust(candidate, ctx = {}) {
  const course = ctx.course && typeof ctx.course === "object" ? ctx.course : {};
  const me = posOf(ctx.me);
  const macro = posOf(course.macroEscapeOrigin) || posOf(course.portalPos);
  if (!candidate || !me || !macro) return 0;
  const meDist = Math.hypot(me.x - macro.x, me.z - macro.z);
  if (meDist < MACRO_START_DIST) return 0;
  const nx = Number(candidate.nx), nz = Number(candidate.nz);
  const ax = Number(candidate.anchor?.x ?? candidate.nx), az = Number(candidate.anchor?.z ?? candidate.nz);
  if (![nx, nz, ax, az].every(Number.isFinite)) return 0;
  const nextDist = Math.hypot(nx + 0.5 - macro.x, nz + 0.5 - macro.z);
  const anchorDist = Math.hypot(ax + 0.5 - macro.x, az + 0.5 - macro.z);
  const delta = nextDist - meDist;
  let adjust = 0;
  if (delta > 0.05) adjust += MACRO_OUT_BONUS * Math.min(2, delta);
  else if (delta < -0.05) adjust -= MACRO_IN_PENALTY * Math.min(2, -delta);
  if (nextDist < meDist - 1.5 || anchorDist < meDist - 1.5) adjust -= MACRO_HARD_PENALTY;
  const portal = posOf(course.portalPos);
  if (portal) {
    const mePortal = Math.hypot(me.x - portal.x, me.z - portal.z);
    if (mePortal >= MACRO_START_DIST) {
      const nextPortal = Math.hypot(nx + 0.5 - portal.x, nz + 0.5 - portal.z);
      const anchorPortal = Math.hypot(ax + 0.5 - portal.x, az + 0.5 - portal.z);
      if (nextPortal < mePortal - 0.05) adjust -= MACRO_IN_PENALTY * Math.min(2, mePortal - nextPortal);
      if (nextPortal < mePortal - 1.5 || anchorPortal < mePortal - 1.5) adjust -= MACRO_HARD_PENALTY;
    }
  }
  return adjust;
}

/** True when the nearest gold ore must not attract the tunnel back toward origin. */
export function suppressGoldBonus(gold, me, course = {}, bannedGoldKeys = null) {
  const g = posOf(gold), m = posOf(me);
  if (!g || !m) return false;
  const key = `${Math.floor(g.x)},${Math.floor(g.y)},${Math.floor(g.z)}`;
  const bans = bannedGoldKeys || course?.bannedGoldKeys || course?._bannedGoldKeys || null;
  if (bans && typeof bans === "object") {
    const until = Number(bans[key]);
    if (Number.isFinite(until) && until > Date.now()) return true;
  }
  const macro = posOf(course?.macroEscapeOrigin) || posOf(course?.portalPos);
  if (!macro) return false;
  const meDist = Math.hypot(m.x - macro.x, m.z - macro.z);
  if (meDist < MACRO_START_DIST) return false;
  if (Math.hypot(g.x - macro.x, g.z - macro.z) < meDist - 2) return true;
  return (g.x - m.x) * (m.x - macro.x) + (g.z - m.z) * (m.z - macro.z) < 0;
}

const goldTotal = (bot) => GOLD_ITEMS.reduce((sum, name) => sum + countExact(bot, name), 0);

function goldStallState(ctx) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  if (!state) return null;
  let stall = state._netherGoldStall;
  if (!stall || typeof stall !== "object" || Array.isArray(stall)) {
    stall = state._netherGoldStall = { keys: {}, totalStalls: 0, lastGoldTotal: null, bannedKeys: {}, cooldownUntil: 0 };
  }
  if (!stall.keys || typeof stall.keys !== "object" || Array.isArray(stall.keys)) stall.keys = {};
  if (!stall.bannedKeys || typeof stall.bannedKeys !== "object" || Array.isArray(stall.bannedKeys)) stall.bannedKeys = {};
  return stall;
}
function refreshGoldStall(bot, ctx) {
  const stall = goldStallState(ctx);
  if (!stall) return null;
  const total = goldTotal(bot);
  if (stall.lastGoldTotal == null) stall.lastGoldTotal = total;
  else if (total > stall.lastGoldTotal) {
    stall.lastGoldTotal = total;
    stall.totalStalls = 0;
    stall.keys = {};
    stall.cooldownUntil = 0;
  }
  return stall;
}
function goldHelmetReady(bot, ctx) {
  if (ctx?.snapshot?.armor?.hasGoldHelmet === true) return true;
  if (countExact(bot, "golden_helmet") > 0 || countExact(bot, "gold_helmet") > 0) return true;
  return countExact(bot, "gold_ingot") + Math.floor(countExact(bot, "gold_nugget") / 9) >= 5;
}

/** True while the gold-ore-approach loop is cooling down and no helmet is craftable. */
export function netherGoldApproachBlocked(bot, ctx) {
  if (!isNetherDimension(bot) && !isNetherDimension(ctx?.snapshot?.dimension)) return false;
  const stall = refreshGoldStall(bot, ctx);
  if (!stall) return false;
  if (goldHelmetReady(bot, ctx)) return false;
  const now = Date.now();
  for (const key of Object.keys(stall.bannedKeys)) if (!(Number(stall.bannedKeys[key]) > now)) delete stall.bannedKeys[key];
  return Number(stall.cooldownUntil) > now;
}

function banGoldOreInEquipmentState(ctx, key, now) {
  const state = ctx?.state;
  if (!state || typeof state !== "object") return;
  if (!state._oreFailBan || typeof state._oreFailBan !== "object" || Array.isArray(state._oreFailBan)) state._oreFailBan = {};
  state._oreFailBan[key] = Math.max(Number(state._oreFailBan[key]) || 0, now + GOLD_BAN_MS);
  if (!state.memory || typeof state.memory !== "object") state.memory = {};
  const memory = state.memory.unreachableIronOres;
  if (!memory || typeof memory !== "object" || Array.isArray(memory)) state.memory.unreachableIronOres = {};
  state.memory.unreachableIronOres[key] = Math.max(Number(state.memory.unreachableIronOres[key]) || 0, now + GOLD_BAN_MS);
}

/** Account one gold-ore approach result; returns true when the bot must redirect. */
export function recordNetherGoldStep(bot, ctx, res) {
  const stall = refreshGoldStall(bot, ctx);
  if (!stall) return false;
  if (String(res?.reason || "") !== "gold-ore-approach") return false;
  const message = String(res?.message || "");
  const at = /at\s+(-?\d+)\s*,\s*(-?\d+)\s*,\s*(-?\d+)/.exec(message);
  const dist = /\(\s*(-?\d+(?:\.\d+)?)\s*m?\s*->\s*(-?\d+(?:\.\d+)?)\s*m?\s*\)/.exec(message);
  const key = at ? `${Number(at[1])},${Number(at[2])},${Number(at[3])}` : "any";
  const d1 = dist ? Number(dist[2]) : null;
  const now = Date.now();
  let rec = stall.keys[key];
  if (!rec || typeof rec !== "object") {
    rec = stall.keys[key] = { best: d1 != null && Number.isFinite(d1) ? d1 : Infinity, stalls: 0 };
  }
  if (d1 != null && Number.isFinite(d1) && d1 < rec.best - GOLD_PROGRESS_MARGIN) {
    rec.best = d1;
    rec.stalls = 0;
    stall.totalStalls = 0;
  } else {
    rec.stalls = (Number(rec.stalls) || 0) + 1;
    stall.totalStalls = (Number(stall.totalStalls) || 0) + 1;
  }
  if (rec.stalls >= GOLD_STALL_PER_KEY || stall.totalStalls >= GOLD_STALL_TOTAL) {
    stall.bannedKeys[key] = now + GOLD_BAN_MS;
    if (at) banGoldOreInEquipmentState(ctx, key, now);
    stall.cooldownUntil = now + GOLD_COOLDOWN_MS;
    stall.totalStalls = 0;
    rec.stalls = 0;
    const state = ctx?.state;
    if (state && typeof state === "object") {
      state._forceTunnelRelocate = true;
      if (!state.memory || typeof state.memory !== "object") state.memory = {};
      state.memory._forceTunnelRelocate = true;
    }
    return true;
  }
  return false;
}
