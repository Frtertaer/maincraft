import { executeAction } from "../../actions.js";
import { mostWornStonePickaxe, toolRemainingUses } from "../../core/equip.js";
import { awaitCraftSlotGain, craftEquipmentItem, dropJunkIfNeeded } from "./equipment.js";
import { tableDrop, tableStep } from "./tunnel-recovery.js";
import { controlled } from "../../planner/control.js";
import { acted } from "../../planner/stage.js";
import { countExact, inventoryCounts, isNetherDimension, normalizeName } from "../../planner/snapshot.js";

const COBBLE_NAMES = new Set(["cobblestone", "blackstone", "cobbled_deepslate"]);
const AIR_RE = /^(air|cave_air|void_air)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|bubble_column)$/;
const GOLD_UNITS = Object.entries({
  gold_nugget: 1, raw_gold: 9, nether_gold_ore: 9, gold_ingot: 9, golden_helmet: 45, gold_helmet: 45, gold_block: 81,
});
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

function woodStock(items) {
  const logEntries = [];
  let totalPlanks = countPlanks(items);
  for (const item of items) {
    const name = itemName(item), match = /^(?:stripped_)?([a-z_]+)_(?:log|stem|wood)$/.exec(name);
    if (!match) continue;
    const count = itemCount(item);
    logEntries.push({ name, plankName: `${match[1]}_planks`, count });
    totalPlanks += 4 * count;
  }
  return { logEntries, totalPlanks };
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
function hasNearbyTable(bot) {
  try {
    const table = bot?.findBlock?.({ matching: (b) => itemName(b) === "crafting_table", maxDistance: 4 });
    return itemName(table) === "crafting_table";
  } catch { return false; }
}
function dryTableSpot(bot) {
  const me = bot?.entity?.position;
  if (!me) return null;
  const fx = Math.floor(Number(me.x)), fy = Math.floor(Number(me.y)), fz = Math.floor(Number(me.z));
  let best = null, nearest = Infinity;
  for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) {
    if (!dx && !dz) continue;
    for (const dy of [0, -1, 1, -2]) {
      const x = fx + dx, y = fy + dy, z = fz + dz;
      if (Math.abs(x + 0.5 - me.x) < 0.8 && Math.abs(z + 0.5 - me.z) < 0.8) continue;
      const distance = Math.hypot(x + 0.5 - me.x, y - me.y, z + 0.5 - me.z);
      if (distance >= nearest || Math.hypot(x - me.x, y - me.y, z - me.z) > 4) continue;
      if (Math.hypot(x - me.x, y - 1 - me.y, z - me.z) > 4.2) continue;
      if (!AIR_RE.test(itemName(blockAt(bot, x, y, z)))) continue;
      const below = blockAt(bot, x, y - 1, z);
      if (below?.boundingBox !== "block" || HOT_RE.test(itemName(below)) || below.waterlogged || below.isWaterlogged) continue;
      best = { x, y, z };
      nearest = distance;
    }
  }
  return best;
}
function markPickCraftFail(state) {
  if (state) state._netherPickCraftFailUntil = Date.now() + PICK_FAIL_COOLDOWN_MS;
  return null;
}

// Even a failed 2x2 recipe normally enters ensureCraftingTable. Stop at the
// first action boundary, before equipment can dig a niche to recraft this pick.
const singleCraftControl = {
  async exec(ctx, run) {
    const result = await controlled(ctx.control, ctx.token, run);
    if (!result?.ok) throw new Error(result?.message || "Nether craft refused");
    return result;
  },
};

async function reclaimCraftingTable(bot, ctx, pos) {
  const guard = fn => controlled(ctx.control, ctx.token, fn);
  const run = action => (ctx.executeAction || executeAction)(bot, action, ctx.mcData);
  const step = (target, pickup) => guard(() => tableStep(bot, ctx, target, pickup, run));
  const inReach = () => {
    const p = bot.entity?.position;
    if (!p || Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z) > 3.8) return false;
    return Math.hypot(p.x - pos.x - 0.5, p.y - pos.y - 0.5, p.z - pos.z - 0.5) <= 3.8;
  };
  if (!inReach() && (!await step(pos, false) || !inReach())) return false;
  const tool = mostWornStonePickaxe(bot) || invItems(bot).find(it =>
    /^(stone|wooden)_axe$/.test(itemName(it)) && toolRemainingUses(it) > 0);
  if (tool) await guard(() => bot.equip(tool, "hand"));
  if (bot.heldItem && (!tool || itemName(bot.heldItem) !== itemName(tool))) {
    if (bot.unequip) await guard(() => bot.unequip("hand"));
    if (bot.heldItem) {
      const empty = bot.inventory?.slots?.findIndex((it, i) => i >= 36 && i < 45 && !it) ?? -1;
      const safe = invItems(bot).find(it => !/_(pickaxe|axe|sword|hoe|shovel)$/.test(itemName(it)));
      if (empty >= 0 && bot.setQuickBarSlot) await guard(() => bot.setQuickBarSlot(empty - 36));
      else if (safe) await guard(() => bot.equip(safe, "hand"));
    }
  }
  const before = countExact(bot, "crafting_table");
  const dug = await guard(() => {
    if (!inReach() || itemName(blockAt(bot, pos.x, pos.y, pos.z)) !== "crafting_table") return;
    const held = bot.heldItem;
    if (itemName(held) === "iron_pickaxe") return;
    if (held && tool && (itemName(held) !== itemName(tool) || toolRemainingUses(held) <= 0)) return;
    return run({ type: "dig", ...pos, timeoutMs: 9000 });
  });
  if (!dug?.ok) return false;
  if (countExact(bot, "crafting_table") <= before) await step(tableDrop(bot, pos), true);
  return await awaitCraftSlotGain(bot, "crafting_table", before, 1500) > 0;
}

/** Safe Nether-local stone_pickaxe recraft. Never touches the Overworld. */
export async function ensureNetherStonePickStep(bot, ctx) {
  if (!isNetherDimension(bot)) return null;
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  if (Number(state?._netherPickCraftFailUntil) > Date.now()) return null;
  if (mostWornStonePickaxe(bot)) return null;
  const items = invItems(bot);
  const cobble = countCobble(items);
  if (cobble < 3) return null;
  const sticks = countName(items, "stick"), { totalPlanks, logEntries } = woodStock(items);
  const hasTable = countName(items, "crafting_table") > 0 || hasNearbyTable(bot);
  const tablePlanks = hasTable ? 0 : 4;
  const planksNeed1 = tablePlanks + (sticks < 2 ? 2 : 0);
  if (totalPlanks < planksNeed1) return null;
  const planksNeed2 = tablePlanks + (sticks < 4 ? 2 : 0);
  const targetCount = cobble >= 6 && totalPlanks >= planksNeed2 ? 2 : 1;
  const needPlanks = targetCount === 2 ? planksNeed2 : planksNeed1;

  if (freeSlots(bot) <= 2) {
    try { await dropJunkIfNeeded(bot, ctx); } catch { /* junk drop best-effort */ }
  }

  const hadLock = Object.prototype.hasOwnProperty.call(bot, "_toolLock");
  const prevLock = bot._toolLock;
  let placed = null;
  bot._toolLock = true;
  try {
    const craftCtx = { ...ctx, control: singleCraftControl, token: ctx };
    const craft = (item, count) => craftEquipmentItem(bot, craftCtx, item, count, { depth: 1 });
    for (const { plankName, count } of logEntries) {
      const deficit = needPlanks - countPlanks(invItems(bot));
      if (deficit <= 0) break;
      await craft(plankName, Math.min(4 * count, deficit));
    }
    if (countPlanks(invItems(bot)) < needPlanks) return markPickCraftFail(state);
    if (tablePlanks) await craft("crafting_table", 1);
    if (sticks < targetCount * 2) await craft("stick", 1);
    if (countName(invItems(bot), "stick") < targetCount * 2) return markPickCraftFail(state);

    if (!hasNearbyTable(bot)) {
      const pos = dryTableSpot(bot);
      if (!pos || !countName(invItems(bot), "crafting_table")) return markPickCraftFail(state);
      const action = { type: "place", item: "crafting_table", ...pos, face: "top" };
      const result = await controlled(ctx.control, ctx.token, () => (ctx.executeAction || executeAction)(bot, action, ctx.mcData));
      if (itemName(blockAt(bot, pos.x, pos.y, pos.z)) === "crafting_table") placed = pos;
      if (!result?.ok || !placed || !hasNearbyTable(bot)) return markPickCraftFail(state);
    }
    await craft("stone_pickaxe", targetCount);
  } catch {
    return markPickCraftFail(state);
  } finally {
    try {
      if (placed && !await reclaimCraftingTable(bot, ctx, placed)) ctx.log?.("[nether] crafting_table not recovered");
    } catch (err) {
      ctx.log?.(`[nether] crafting_table reclaim failed: ${err.message}`);
    } finally {
      if (hadLock) bot._toolLock = prevLock;
      else delete bot._toolLock;
    }
  }

  if (mostWornStonePickaxe(bot)) {
    if (state) state._netherPickCraftFailUntil = 0;
    return acted("crafted nether stone_pickaxe from Nether materials", { phase: "nether_prep", reason: "craft-nether-pick" });
  }
  return markPickCraftFail(state);
}

/** Remember the macro origin on the first tunnel activation; reset owns the rest. */
export function updateMacroOrigin(course, pos) {
  if (!course || typeof course !== "object") return null;
  const origin = posOf(pos);
  if (!course.macroEscapeOrigin && origin) course.macroEscapeOrigin = { x: origin.x, y: origin.y, z: origin.z };
  course.everTunneled = true;
  return course.macroEscapeOrigin || null;
}

const horizontalDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
function activeOrigins(course, me) {
  const macro = posOf(course?.macroEscapeOrigin), portal = posOf(course?.portalPos);
  const origins = [];
  if (macro) origins.push(macro);
  if (portal && (!macro || horizontalDistance(portal, macro) > 0.5)) origins.push(portal);
  return origins.filter(origin => horizontalDistance(me, origin) >= MACRO_START_DIST);
}

/** Anti-return score bias for tunnel candidates away from the macro origin/portal. */
export function macroEscapeAdjust(candidate, ctx = {}) {
  const me = posOf(ctx.me);
  if (!candidate || !me) return 0;
  const nx = Number(candidate.nx), nz = Number(candidate.nz);
  const ax = Number(candidate.anchor?.x ?? candidate.nx), az = Number(candidate.anchor?.z ?? candidate.nz);
  if (![nx, nz, ax, az].every(Number.isFinite)) return 0;
  let adjust = 0;
  for (const origin of activeOrigins(ctx.course, me)) {
    const meDist = horizontalDistance(me, origin);
    const nextDist = Math.hypot(nx + 0.5 - origin.x, nz + 0.5 - origin.z);
    const anchorDist = Math.hypot(ax + 0.5 - origin.x, az + 0.5 - origin.z);
    const delta = nextDist - meDist;
    if (delta > 0.05) adjust += MACRO_OUT_BONUS * Math.min(2, delta);
    else if (delta < -0.05) adjust -= MACRO_IN_PENALTY * Math.min(2, -delta);
    if (nextDist < meDist - 1.5 || anchorDist < meDist - 1.5) adjust -= MACRO_HARD_PENALTY;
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
  return activeOrigins(course, m).some(origin =>
    horizontalDistance(g, origin) < horizontalDistance(m, origin) ||
    (g.x - m.x) * (m.x - origin.x) + (g.z - m.z) * (m.z - origin.z) < 0);
}

function goldInventoryTotal(bot) {
  const { exact } = inventoryCounts(bot);
  return GOLD_UNITS.reduce((sum, [name, units]) => sum + (exact[name] || 0) * units, 0);
}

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
function syncGoldGrowth(bot, stall) {
  const total = goldInventoryTotal(bot);
  const grew = stall.lastGoldTotal != null && total > stall.lastGoldTotal;
  stall.lastGoldTotal = total;
  if (grew) {
    stall.totalStalls = 0;
    stall.keys = {};
    stall.cooldownUntil = 0;
  }
  return grew;
}
function goldHelmetReady(bot, ctx) {
  if (ctx?.snapshot?.armor?.hasGoldHelmet === true) return true;
  if (countExact(bot, "golden_helmet") > 0 || countExact(bot, "gold_helmet") > 0) return true;
  return countExact(bot, "gold_ingot") + Math.floor(countExact(bot, "gold_nugget") / 9) >= 5;
}

/** True while the gold-ore-approach loop is cooling down and no helmet is craftable. */
export function netherGoldApproachBlocked(bot, ctx) {
  if (!isNetherDimension(bot) && !isNetherDimension(ctx?.snapshot?.dimension)) return false;
  const stall = goldStallState(ctx);
  if (!stall) return false;
  syncGoldGrowth(bot, stall);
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
  const stall = goldStallState(ctx);
  if (!stall || syncGoldGrowth(bot, stall)) return false;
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
