import { Vec3 } from "vec3";
import { executeAction, isWaterSource } from "../../actions.js";
import { armorPoints, FOOD_NUTRITION, ironFuelPick } from "../../insurance.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, done, waiting, yielded, STAGE_STATUS } from "../../planner/stage.js";
import { carriedItems, countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { ASCENT_DIRS, ascentClass, ascentLateralFluid, isAscentFluid } from "../overworld/ascent.js";
import { dropJunkIfNeeded, dropJunkInline, findOpenSurfaceIron, junkDropDue, smeltIronTurbo, tossJunkEntry, turboSmeltTarget } from "./economy-turbo.js";
export { dropJunkIfNeeded };
import { SPEEDRUN_MOLD_PLAN } from "../overworld/speedrun-cast.js";
export function activeSpeedrunCast(state) { return Boolean(state?._speedrunCast?.site); }
export function speedrunPhaseWaterKeys(state) {
  const keys = new Set(), site = activeSpeedrunCast(state) ? state._speedrunCast.site : null;
  if (site) for (const ph of SPEEDRUN_MOLD_PLAN.phases) { const [u, v, w] = ph.water; keys.add(`${site.ox + u * site.ux + w * site.wx},${site.oy + v},${site.oz + u * site.uz + w * site.wz}`); }
  return keys;
}

// m2f: the expedition kit is iron_chestplate + iron_leggings (8+7 ingots,
// 6+5 = 11 armour points). Run #12 paid 4 ingots for iron_boots first (5
// ingots banked -> boots at 10.6m), which left the chestplate for last and
// turned the 15-ingot kit into 19 ingots, three smelts and a 12.3-minute
// second trip. 11 points with two strong pieces can only be chest + legs
// (every other two-piece metal combo is <= 8), so the boots are not required
// and the feet slot stays free for golden_boots in the Nether.
export const EXPEDITION_MIN_ARMOR_POINTS = 11;
export const EXPEDITION_MIN_FOOD_POINTS = 16;
export const GOLD_HELMET_INGOT_COST = 5;

// One shared portal/surface supply contract. Every stage that can hand the bot
// to the surface (expedition, portal, ascent) reads these thresholds instead of
// re-inventing its own partial kit check.
export const PORTAL_SUPPLY_MIN = Object.freeze({
  armor: EXPEDITION_MIN_ARMOR_POINTS,
  // m2f: 11 points + 2 strong pieces is exactly chestplate + leggings.
  strongArmorPieces: 2,
  food: EXPEDITION_MIN_FOOD_POINTS,
  hp: 16,
  ironPickUses: 64,
  stonePickNetherUses: 96,
  stonePickAscentUses: 160,
  // m2a: two logs (8 planks) already carry the whole remaining chain — a
  // 4-plank bench, 2 planks of sticks and 2 spare. Run #7 held 2 logs + 2
  // planks (10 units) yet climbed the shaft for a phantom 12-unit hoard and
  // deadlocked at y=48. The surface trip is only for a real wood deficit.
  woodUnits: 8,
  sticks: 4,
  craftingTables: 1,
  cobblestone: 64,
  waterBuckets: 1,
  buckets: 1,
  coal: 5,
});
// m2k5: once the ready kit is already in the bag one log (4 planks) pays for
// the bench and the sticks. Run #18D held exactly that and still treated the
// missing 1.5 plank-equivalents as a reason to stop climbing at y=58.
export const PORTAL_SUPPLY_READY_WOOD_UNITS = 4;
// m2k5: two whole stone picks (>= 180 uses) carry the climb and the nether
// entry; a third pick is never worth a log. Run #18D crafted twelve of them.
// m2k6: this is a use floor, never a count cap — three nearly broken picks must
// still be allowed to craft.
export const STONE_PICK_HARD_CAP_USES = 180;
export const STONE_PICK_ASCENT_USES = PORTAL_SUPPLY_MIN.stonePickAscentUses;
// m2k6: on open sky the only stone-pick work left is the m2m clean-up, so 40
// uses are enough. Underground the same bot still owes the climb and the
// nether entry, which is the 160-use ascent reserve below.
export const STONE_PICK_SURFACE_USES = 40;
export const IRON_PICK_RESERVE_USES = PORTAL_SUPPLY_MIN.ironPickUses;

// m2k10: natural HP regeneration needs food >= 18 and fast saturation regen
// needs a full bar (20). While portal supply still reports `hp`, any carried
// safe ration must be eaten actively instead of sitting in a passive wait.
export const HP_REGEN_FOOD_MIN = 18;
export const HP_REGEN_FOOD_FULL = 20;
export const ARMOR_SOFT_BAILOUT_BEATS = 20, ARMOR_SOFT_BAILOUT_MS = 210000, ARMOR_SOFT_BYPASS_TTL_MS = 1800000;
const IRON_BANK_SMELT_BEATS = 8, IRON_BANK_SMELT_MS = 45000;
const EQUIP_STEP_BUDGET_MS = 25000, EQUIP_STEP_RESERVE_MS = 5000;
function equipStepReset(ctx) { if (ctx && typeof ctx === "object") ctx._equipStepStart = performance.now(); }
function equipStepElapsed(ctx) { if (ctx && typeof ctx === "object" && !Number.isFinite(ctx._equipStepStart)) ctx._equipStepStart = performance.now(); return performance.now() - (ctx && typeof ctx === "object" ? ctx._equipStepStart : performance.now()); }
function equipBudgetLeft(ctx) { return equipStepElapsed(ctx) < EQUIP_STEP_BUDGET_MS - EQUIP_STEP_RESERVE_MS; }
export const PORTAL_HP_BYPASS_MIN = 14;
const PORTAL_HP_HOLD_CYCLES = 3;
const PORTAL_HP_HOLD_MS = 25000;
const PORTAL_HP_HOLD_MOVE_M = 2;
const PORTAL_HP_BYPASS_TTL_MS = 60000;
const SAFE_RATION_PRIORITY = [
  "cooked_beef",
  "cooked_porkchop",
  "cooked_mutton",
  "cooked_chicken",
  "cooked_rabbit",
  "cooked_cod",
  "cooked_salmon",
  "bread",
  "baked_potato",
  "golden_carrot",
  "golden_apple",
  "apple",
  "carrot",
  "potato",
  "beetroot",
  "melon_slice",
  "sweet_berries",
  "dried_kelp",
];
const SAFE_RATION_RE = new RegExp(`^(?:${SAFE_RATION_PRIORITY.join("|")})$`);
const HOSTILE_MOB_RE =
  /^(zombie|husk|drowned|skeleton|stray|bogged|creeper|spider|cave_spider|enderman|witch|pillager|vindicator|ravager|slime|magma_cube|phantom|zoglin|piglin_brute|wither_skeleton|blaze|ghast)$/;

const ARMOR_SLOT = { helmet: "head", chestplate: "torso", leggings: "legs", boots: "feet" };
const ARMOR_COST = { chestplate: 8, leggings: 7, boots: 4, helmet: 5 };
const MATERIAL_TIER = { leather: 1, golden: 2, chainmail: 3, iron: 4, diamond: 5, netherite: 6 };

function itemPoints(item) {
  try {
    return armorPoints([item]);
  } catch {
    return 0;
  }
}

function armorSort(a, b) {
  const points = itemPoints(b) - itemPoints(a);
  if (points) return points;
  return (MATERIAL_TIER[String(b?.name || "").split("_")[0]] || 0) - (MATERIAL_TIER[String(a?.name || "").split("_")[0]] || 0);
}

function inventoryItems(bot) {
  try {
    return bot?.inventory?.items?.() || [];
  } catch {
    return [];
  }
}

function findCarried(bot, name) {
  const wanted = normalizeName(name);
  const slots = bot?.inventory?.slots || [];
  for (const slot of [5, 6, 7, 8, 45]) if (normalizeName(slots[slot]?.name) === wanted) return slots[slot];
  return inventoryItems(bot).find((item) => normalizeName(item.name) === wanted) || null;
}

function hasCarried(bot, name) {
  return !!findCarried(bot, name);
}

function snapshotCounts(snapshot, bot) {
  return snapshot?.inventory?.exact || null;
}

function count(snapshot, bot, name) {
  const counts = snapshotCounts(snapshot, bot);
  if (counts) return Number(counts[normalizeName(name)]) || 0;
  return countExact(bot, name);
}

/** Equipment facts used by every expedition sub-step. */
function strongArmorPieceName(name) {
  return /^(iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/.test(normalizeName(name));
}

export function strongArmorPiecesWorn(snapshot) {
  const slots = snapshot?.armor?.slots || {};
  return [slots.head, slots.torso, slots.legs, slots.feet].filter((piece) => strongArmorPieceName(piece?.name)).length;
}

function armorSoftCoreReady(bot, snapshot) {
  const snap = snapshot || {}, items = supplyItems(bot, snap);
  const pick = supplyPickUses(items, /^(iron|diamond|netherite)_pickaxe$/) > 0 || count(snap, bot, "iron_pickaxe") + count(snap, bot, "diamond_pickaxe") + count(snap, bot, "netherite_pickaxe") > 0;
  const shield = snap.armor?.shieldOffhand === true || count(snap, bot, "shield") > 0;
  const bucket = count(snap, bot, "bucket") + count(snap, bot, "water_bucket") > 0;
  return (Number(snap.armor?.points) || 0) >= 6 && strongArmorPiecesWorn(snap) >= 1 && pick && shield && bucket && (Number(snap.inventory?.foodPoints) || 0) >= EXPEDITION_MIN_FOOD_POINTS;
}
function armorSoftBypassActive(bot, snapshot, state = null) {
  const snap = snapshot || {};
  const until = Math.max(Number(snap._armorSoftBypassUntil) || 0, Number(bot?._armorSoftBypassUntil) || 0, Number(state?.memory?.armorSoftBypass?.until) || Number(state?._armorSoftBypassUntil) || 0);
  const armorFull = (Number(snap.armor?.points) || 0) >= EXPEDITION_MIN_ARMOR_POINTS && strongArmorPiecesWorn(snap) >= 2;
  return until > Date.now() && !isNetherDimension(snap.dimension) && !armorFull && armorSoftCoreReady(bot, snap);
}

export function equipmentDeficits(snapshot, options = {}) {
  const missing = [];
  const armor = Number(snapshot?.armor?.points) || 0;
  const strongPieces = strongArmorPiecesWorn(snapshot);
  const foodPoints = Number(snapshot?.inventory?.foodPoints) || 0;
  // Nether entry needs a real two-piece metal kit (chestplate + leggings),
  // not armor points padded out by leather or boots. Diamond/netherite count
  // as iron-or-better; m2f: 11 points is the chest+legs contract.
  if ((armor < EXPEDITION_MIN_ARMOR_POINTS || strongPieces < 2) && !armorSoftBypassActive(options.bot || null, snapshot, options.state || null)) missing.push("armor");
  if (snapshot?.armor?.shieldOffhand !== true) missing.push("shield");
  if (foodPoints < EXPEDITION_MIN_FOOD_POINTS) missing.push("food");
  const coreMissing = [...missing];
  if (snapshot?.armor?.hasGoldHelmet !== true) missing.push("gold_helmet");
  return {
    missing,
    coreMissing,
    ready: missing.length === 0,
    coreReady: coreMissing.length === 0,
    armor,
    strongPieces,
    foodPoints,
  };
}

export function equipmentAdmission(snapshot) {
  const deficits = equipmentDeficits(snapshot);
  return { ok: deficits.ready, reasons: deficits.missing, deficits };
}

function supplyItems(bot, snapshot) {
  const fromSnapshot = snapshot?.inventory?.items;
  if (Array.isArray(fromSnapshot)) return fromSnapshot;
  return carriedItems(bot);
}

function supplyItemCount(items, re) {
  return items.reduce((sum, item) => sum + (re.test(normalizeName(item?.name)) ? Number(item.count) || 0 : 0), 0);
}

function supplyExact(bot, snapshot, name) {
  return count(snapshot || null, bot, name);
}

function supplyPickUses(items, re) {
  let best = 0;
  for (const item of items) {
    if (!re.test(normalizeName(item?.name))) continue;
    best = Math.max(best, pickRemainingUses(item));
  }
  return best;
}

function supplyStonePickUses(items) {
  return items.reduce(
    (sum, item) => sum + (normalizeName(item?.name) === "stone_pickaxe" ? pickRemainingUses(item) : 0),
    0
  );
}

const SKY_AIR_RE = /^(air|cave_air|void_air)$/;
const SKY_FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const SKY_CANOPY_RE = /^(.*_leaves|.*_log|.*_wood|.*_stem|.*_hyphae)$/;
const SKY_SCAN_MAX = 160;

// m2k6: portalSupplyDeficits() is synchronous (planner estimates and the
// snapshot-only canRun contract), so it cannot await supplySkyOpen(). This is
// the same dry, loaded, skyLight-15 column test as portal.js skyExit, read
// directly from bot.blockAt. A missing chunk is still not sky.
export function isOnOpenSurface(bot) {
  const feet = bot?.entity?.position;
  if (!feet || typeof bot?.blockAt !== "function") return false;
  const x = Math.floor(Number(feet.x));
  const y = Math.floor(Number(feet.y));
  const z = Math.floor(Number(feet.z));
  if (![x, y, z].every(Number.isFinite)) return false;
  let foot;
  let head;
  try {
    foot = bot.blockAt(new Vec3(x, y, z));
    head = bot.blockAt(new Vec3(x, y + 1, z));
  } catch {
    return false;
  }
  if (!foot || !head) return false;
  if (foot.boundingBox === "block" || head.boundingBox === "block") return false;
  if (SKY_FLUID_RE.test(normalizeName(foot?.name))) return false;
  if (SKY_FLUID_RE.test(normalizeName(head?.name))) return false;
  for (let dy = 2; dy <= SKY_SCAN_MAX; dy += 1) {
    let block;
    try {
      block = bot.blockAt(new Vec3(x, y + dy, z));
    } catch {
      return false;
    }
    if (!block) return false;
    const name = normalizeName(block.name);
    if (SKY_FLUID_RE.test(name)) return false;
    if (SKY_AIR_RE.test(name)) {
      if (Number(block.skyLight) >= 15) return true;
      continue;
    }
    if (SKY_CANOPY_RE.test(name)) continue;
    return false;
  }
  return false;
}

/**
 * m2k6: the single stone-pickaxe requirement used by both the portal supply
 * contract and the crafting step. `entryUses` gates the nether entry (the
 * historical 96-use floor underground), `targetUses` is the reserve the
 * recovery ladder must reach (160 underground, 40 on open sky).
 */
export function getStonePickaxeRequirement(bot, { onSurface = null } = {}) {
  const surface = onSurface == null ? isOnOpenSurface(bot) : onSurface === true;
  return {
    onSurface: surface,
    entryUses: surface ? STONE_PICK_SURFACE_USES : PORTAL_SUPPLY_MIN.stonePickNetherUses,
    targetUses: surface ? STONE_PICK_SURFACE_USES : PORTAL_SUPPLY_MIN.stonePickAscentUses,
    ascentUses: PORTAL_SUPPLY_MIN.stonePickAscentUses,
  };
}

export function hasSufficientStonePickaxes(botOrItems, { onSurface = null, targetUses = null } = {}) {
  const uses = Array.isArray(botOrItems) ? supplyStonePickUses(botOrItems) : stonePickTotalUses(botOrItems);
  const target =
    targetUses != null ? Number(targetUses) : getStonePickaxeRequirement(null, { onSurface }).targetUses;
  return uses >= target;
}

function lighterUsable(item) {
  const name = normalizeName(item?.name);
  if (name === "fire_charge") return true;
  if (name !== "flint_and_steel") return false;
  const max = Number(item?.maxDurability) || 64;
  if (item?.durabilityUsed != null) return Math.max(0, max - Number(item.durabilityUsed)) > 0;
  if (item?.durability != null) return Number(item.durability) > 0;
  return true;
}

/**
 * The single overworld → surface → portal resource contract. Read-only and
 * snapshot-friendly: both planner admission (snapshot only) and stage recovery
 * (live bot) use the same numbers. `ready` gates portal entry; `ascentReady`
 * additionally demands the reserve stone pick for the climb.
 */
export function portalSupplyDeficits(bot, snapshot, { onSurface = null, state = null } = {}) {
  const snap = snapshot || {};
  const items = supplyItems(bot, snap);
  // m2b23: snapshot-only admission (planner canRun/estimate) must read the same
  // surface floor as the live-bot step. The planner stamps _onSurface from the
  // bot, so a 40-use surface pick is not re-judged at the underground 96 floor.
  const surfaceHint = onSurface != null ? onSurface : bot ? null : snap?._onSurface ?? null;
  const stoneRequirement = getStonePickaxeRequirement(bot, { onSurface: surfaceHint });
  const armor = Number(snap?.armor?.points) || 0;
  const strongPieces = strongArmorPiecesWorn(snap);
  const foodPoints = Number(snap?.inventory?.foodPoints) || 0;
  const hp = Number(snap?.hp ?? bot?.health ?? 0);
  const shield = snap?.armor?.shieldOffhand === true || supplyExact(bot, snap, "shield") > 0;
  const logs = supplyItemCount(items, /(?:_log|_wood)$/);
  const planks = supplyItemCount(items, /_planks$/);
  const woodUnits = logs * 4 + planks;
  const sticks = supplyItemCount(items, /^stick$/);
  // m2a: sticks are already-crafted planks (2 planks -> 4 sticks). Counting
  // only logs+planks made the supplied sticks lower the reserve, so a bot that
  // spent 2 planks on the required sticks fell below the wood gate and climbed
  // for a phantom refill. Sticks keep their half-plank value here.
  const woodEquiv = woodUnits + sticks * 0.5;
  const craftingTables = supplyItemCount(items, /^crafting_table$/);
  const cobble = items.reduce(
    (sum, item) => sum + (COBBLE_INPUTS.includes(normalizeName(item?.name)) ? Number(item.count) || 0 : 0),
    0
  );
  const waterBuckets = supplyExact(bot, snap, "water_bucket");
  const buckets = supplyExact(bot, snap, "bucket");
  const lighter = items.some((item) => lighterUsable(item));
  const coal = supplyExact(bot, snap, "coal") + supplyExact(bot, snap, "charcoal");
  const ironPickUses = supplyPickUses(items, /^(iron|diamond|netherite)_pickaxe$/);
  const stonePickUses = supplyStonePickUses(items);

  const missing = [];
  const ascentMissing = [];
  const hpBypassUntil = Math.max(
    Number(bot?._portalHpBypassUntil) || 0,
    Number(snap?._portalHpBypassUntil) || 0
  );
  const hpBypassed =
    hp < PORTAL_SUPPLY_MIN.hp && hp >= PORTAL_HP_BYPASS_MIN && hpBypassUntil > Date.now();
  const foodBypassed = portalFoodSoftBypass(bot, snapshot, state);
  if ((armor < PORTAL_SUPPLY_MIN.armor || strongPieces < PORTAL_SUPPLY_MIN.strongArmorPieces) && !armorSoftBypassActive(bot, snap, state)) missing.push("armor");
  if (!shield) missing.push("shield");
  if (foodPoints < PORTAL_SUPPLY_MIN.food && !foodBypassed) missing.push("food");
  if (hp < PORTAL_SUPPLY_MIN.hp && !hpBypassed) missing.push("hp");
  if (ironPickUses < PORTAL_SUPPLY_MIN.ironPickUses) missing.push("iron_pickaxe");
  // m2k6: one predicate for the entry floor and the ascent reserve. The
  // surface floor is 40 uses (m2m clean-up only); underground the entry still
  // needs 96 and the climb needs the full 160.
  if (stonePickUses < stoneRequirement.entryUses) missing.push("stone_pickaxe");
  else if (stonePickUses < stoneRequirement.ascentUses) ascentMissing.push("stone_pickaxe_reserve");
  // m2k5: the wood floor follows the kit. With a bench, the full armor, a
  // shield, the iron pick and the lighter already carried, one log is a real
  // reserve — demanding two logs turned the #18D surface exit into a phantom
  // 1.5-plank deficit that outranked the climb.
  const kitCoreReady =
    (armor >= PORTAL_SUPPLY_MIN.armor || armorSoftBypassActive(bot, snap, state)) &&
    (strongPieces >= PORTAL_SUPPLY_MIN.strongArmorPieces || armorSoftBypassActive(bot, snap, state)) &&
    shield &&
    ironPickUses >= PORTAL_SUPPLY_MIN.ironPickUses &&
    lighter;
  const kitReady = craftingTables >= PORTAL_SUPPLY_MIN.craftingTables && kitCoreReady;
  const woodFloor = kitReady || (kitCoreReady && planks >= PORTAL_SUPPLY_READY_WOOD_UNITS) ? PORTAL_SUPPLY_READY_WOOD_UNITS : PORTAL_SUPPLY_MIN.woodUnits;
  if (woodEquiv < woodFloor) missing.push("wood");
  if (sticks < PORTAL_SUPPLY_MIN.sticks) missing.push("sticks");
  if (craftingTables < PORTAL_SUPPLY_MIN.craftingTables) missing.push("crafting_table");
  if (cobble < PORTAL_SUPPLY_MIN.cobblestone) missing.push("cobblestone");
  if (waterBuckets < PORTAL_SUPPLY_MIN.waterBuckets && !(activeSpeedrunCast(state) && buckets >= 1)) missing.push("water_bucket");
  if (buckets < PORTAL_SUPPLY_MIN.buckets) missing.push("bucket");
  if (!lighter) missing.push("flint_and_steel");

  return {
    ready: missing.length === 0,
    ascentReady: missing.length === 0 && ascentMissing.length === 0,
    missing,
    ascentMissing,
    armor,
    strongPieces,
    foodPoints,
    hp,
    hpBypassed,
    foodBypassed,
    ironPickUses,
    stonePickUses,
    stonePickTarget: stoneRequirement.targetUses,
    stonePickEntryUses: stoneRequirement.entryUses,
    onSurface: stoneRequirement.onSurface,
    logs,
    planks,
    woodUnits,
    woodEquiv,
    woodFloor,
    kitReady,
    sticks,
    craftingTables,
    cobble,
    waterBuckets,
    buckets,
    lighter,
    coal,
  };
}

function botFoodLevel(bot, snapshot) {
  const botFood = Number(bot?.food);
  if (Number.isFinite(botFood)) return botFood;
  const snapFood = Number(snapshot?.food);
  return Number.isFinite(snapFood) ? snapFood : 0;
}

export function pickSafePortalRation(bot, snapshot) {
  const items = supplyItems(bot, snapshot || {});
  const have = new Map();
  for (const it of items) {
    const name = normalizeName(it?.name);
    const points = Number(FOOD_NUTRITION[name]) || 0;
    if ((Number(it?.count) || 0) > 0 && points > 0) have.set(name, points);
  }
  for (const name of SAFE_RATION_PRIORITY) if (have.has(name)) return name;
  let best = null;
  for (const [name, points] of have) if (!best || points > best.points) best = { name, points };
  return best ? best.name : null;
}

export function portalFoodSoftBypass(bot, snapshot, state = null) {
  if (!state || typeof state !== "object") return false;
  const snap = snapshot || {};
  const bank = Number(snap?.inventory?.foodPoints) || 0;
  if (bank >= PORTAL_SUPPLY_MIN.food) return false;
  const hp = Number(snap?.hp ?? bot?.health ?? 0);
  const food = botFoodLevel(bot, snap);
  if (!(hp >= PORTAL_HP_BYPASS_MIN && food >= 14)) return false;
  const atCast = !!(state._lavaMold || state._portalPoolChoice || activeSpeedrunCast(state) || Number(state._portalOwnedUntil || 0) > Date.now());
  if (!atCast) return false;
  const ration = pickSafePortalRation(bot, snap);
  const points = ration ? Number(FOOD_NUTRITION[ration]) || 0 : 0;
  const reaches18 = food < HP_REGEN_FOOD_MIN && !!ration && food + points >= HP_REGEN_FOOD_MIN;
  return !reaches18;
}

export function portalHpRegenPlan(bot, snapshot, supply = null) {
  const snap = snapshot || {};
  const hpRaw = snap.hp != null ? Number(snap.hp) : Number(bot?.health);
  const hp = Number.isFinite(hpRaw) ? hpRaw : 0;
  const food = botFoodLevel(bot, snap);
  const hpDeficit =
    (Array.isArray(supply?.missing) && supply.missing.includes("hp")) ||
    hp < PORTAL_SUPPLY_MIN.hp;
  const foodName = pickSafePortalRation(bot, snap);
  return {
    hp,
    hpTarget: PORTAL_SUPPLY_MIN.hp,
    food,
    hpDeficit,
    foodName,
    shouldEat: hpDeficit && food < HP_REGEN_FOOD_FULL && !!foodName,
    canRegen: food >= HP_REGEN_FOOD_MIN,
  };
}

function nearbyHostileThreat(bot, maxDistance = 8) {
  try {
    const me = bot?.entity?.position;
    if (!me) return false;
    for (const entity of Object.values(bot?.entities || {})) {
      if (!entity || entity === bot.entity || entity.isValid === false) continue;
      const name = normalizeName(entity.name || entity.username || "");
      if (!HOSTILE_MOB_RE.test(name)) continue;
      const pos = entity.position;
      if (!pos) continue;
      if (Math.hypot(pos.x - me.x, pos.y - me.y, pos.z - me.z) <= maxDistance) return true;
    }
  } catch {
    /* threat scan is best-effort */
  }
  return false;
}

function trackSupplyHpHold(memory, bot, hp, nowMs) {
  const pos = bot?.entity?.position;
  const x = Number(pos?.x) || 0;
  const y = Number(pos?.y) || 0;
  const z = Number(pos?.z) || 0;
  const prev = memory.supplyHpHold && typeof memory.supplyHpHold === "object" ? memory.supplyHpHold : null;
  const stationary =
    !!prev &&
    Math.hypot(x - Number(prev.x), y - Number(prev.y), z - Number(prev.z)) < PORTAL_HP_HOLD_MOVE_M;
  const hpRose = !!prev && hp > Number(prev.hp) + 0.05;
  const hold =
    !stationary || hpRose
      ? { x, y, z, hp, cycles: 1, firstAt: nowMs, lastAt: nowMs }
      : {
          x: Number(prev.x) || 0,
          y: Number(prev.y) || 0,
          z: Number(prev.z) || 0,
          hp: Number(prev.hp) || hp,
          cycles: (Number(prev.cycles) || 0) + 1,
          firstAt: Number(prev.firstAt) || nowMs,
          lastAt: nowMs,
        };
  memory.supplyHpHold = hold;
  const stalled = hold.cycles >= PORTAL_HP_HOLD_CYCLES || nowMs - hold.firstAt >= PORTAL_HP_HOLD_MS;
  return { hold, stalled };
}

async function consumePortalRation(bot, ctx, foodName) {
  const beforeFood = botFoodLevel(bot, ctx.snapshot);
  const result = await runEquipmentAction(bot, ctx, {
    type: "eat",
    item: foodName,
    timeoutMs: 8000,
  }).catch(() => ({ ok: false }));
  const afterFood = botFoodLevel(bot, ctx.snapshot);
  const foodRose = afterFood > beforeFood;
  const ok = result?.ok === true && (foodRose || /^ate\b/.test(String(result?.message || "")));
  return { ok, foodRose, foodBefore: beforeFood, foodAfter: afterFood, result };
}

export async function equipArmorPreservingGold(bot, control = null, token = null) {
  const equipped = [];
  const slots = bot?.inventory?.slots || [];
  const slotIndex = { head: 5, torso: 6, legs: 7, feet: 8 };
  const items = inventoryItems(bot).filter((item) => /_(helmet|chestplate|leggings|boots)$/.test(normalizeName(item?.name)));
  const wornGoldHead = normalizeName(slots[5]?.name) === "golden_helmet";
  for (const [kind, dest] of Object.entries(ARMOR_SLOT)) {
    if (dest === "head" && wornGoldHead) continue;
    const candidates = items.filter((item) => normalizeName(item.name).endsWith(`_${kind}`)).sort(armorSort);
    if (!candidates.length) continue;
    let chosen = candidates[0];
    if (dest === "head") {
      const golden = candidates.find((item) => normalizeName(item.name) === "golden_helmet");
      if (golden) chosen = golden;
    }
    const current = slots[slotIndex[dest]];
    if (current && normalizeName(current.name) === normalizeName(chosen.name)) continue;
    if (dest !== "head" && current && itemPoints(current) >= itemPoints(chosen)) continue;
    // In the Nether the golden helmet is a piglin-admission device, not a
    // downgrade to be avoided: it overrides even diamond/netherite helmets.
    if (dest === "head" && current && normalizeName(current.name) !== "golden_helmet" && normalizeName(chosen.name) !== "golden_helmet" && itemPoints(current) > itemPoints(chosen)) continue;
    await controlled(control, token, async () => {
      await bot.equip(chosen, dest);
    });
    equipped.push({ item: chosen, dest });
  }
  return equipped;
}

async function equipShieldIfCarried(bot, snapshot, control, token) {
  if (snapshot?.armor?.shieldOffhand) return false;
  const shield = inventoryItems(bot).find((item) => normalizeName(item.name) === "shield");
  if (!shield) return false;
  await controlled(control, token, async () => {
    await bot.equip(shield, "off-hand");
  });
  return true;
}

function missingIronArmorPieces(bot) {
  const slots = bot?.inventory?.slots || [];
  // m2f: chestplate first, leggings second, boots never. Run #12 crafted the
  // cheapest affordable piece every time (5 ingots -> boots at 10.6m, 7 ->
  // leggings at 13.7m, 8 -> chestplate at 26.0m) because the list below held
  // all three and `craftableArmorPiece` took the first one that fit.
  const pieces = [
    ["iron_chestplate", slots[6]],
    ["iron_leggings", slots[7]],
  ];
  const missing = [];
  for (const [name, worn] of pieces) {
    const kind = name.split("_")[1];
    const targetPoints = itemPoints({ name });
    if (itemPoints(worn) >= targetPoints) continue;
    const carriedBetter = inventoryItems(bot).some(
      (item) => normalizeName(item.name).endsWith(`_${kind}`) && itemPoints(item) >= targetPoints
    );
    if (carriedBetter) continue; // equip pass owns this piece
    missing.push({ name, cost: ARMOR_COST[kind], kind });
  }
  return missing;
}

function craftableArmorPiece(bot, snapshot) {
  const ingots = count(snapshot, bot, "iron_ingot");
  return missingIronArmorPieces(bot).find((piece) => ingots >= piece.cost) || null;
}

function blockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

// m2k audit #2 #8: `null` from blockAt means "column not loaded", never air.
// An ore whose six neighbours cannot all be proved non-lava is not safe to cut
// — at a chunk border the missing face can hide a source that floods the
// pocket the moment the block is removed.
function safeOreCell(bot, block) {
  const p = block?.position;
  if (!p) return false;
  const hazard = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(normalizeName(b?.name));
  for (const [dx, dy, dz] of SIX_NEIGHBOR_DIRS) {
    const neighbor = blockAt(bot, p.x + dx, p.y + dy, p.z + dz);
    if (!neighbor) return false;
    if (hazard(neighbor)) return false;
  }
  return true;
}

const GOLD_ORE_RE = /^(nether_gold_ore|gold_ore|deepslate_gold_ore)$/;

function hostileNearOre(bot, block, radius = 6) {
  const p = block?.position;
  const me = bot?.entity?.position;
  if (!p) return false;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity?.position || entity === bot?.entity || entity.isValid === false) continue;
    if (!/^(zombie|zombified_piglin|piglin|piglin_brute|skeleton|wither_skeleton|blaze|ghast|magma_cube|hoglin|zoglin)$/i.test(normalizeName(entity.name))) continue;
    const from = p || me;
    if (Math.hypot(entity.position.x - from.x, entity.position.y - from.y, entity.position.z - from.z) <= radius) return true;
  }
  return false;
}

// Nether gold sits in the same lava-shelf walls as iron. A palette entry has
// no position, so the matcher may only inspect the name; every coordinate is
// re-read as a real block and filtered through safeOreCell (lava above/side,
// floor support, reachability, hostiles).
function safeGoldOreCell(bot, block) {
  const p = block?.position;
  if (!p) return false;
  if (!safeOreCell(bot, block)) return false;
  const above = blockAt(bot, p.x, p.y + 1, p.z);
  if (/^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(normalizeName(above?.name))) return false;
  const floor = blockAt(bot, p.x, p.y - 1, p.z);
  if (floor && floor.boundingBox !== "block") return false;
  if (hostileNearOre(bot, block)) return false;
  return oreExposedOrClose(bot, block);
}

function exposedOreScore(bot, block) {
  const p = block?.position;
  const me = bot?.entity?.position;
  if (!p || !me) return Infinity;
  const distance = Math.hypot(Number(p.x) + 0.5 - Number(me.x), Number(p.y) + 0.5 - Number(me.y), Number(p.z) + 0.5 - Number(me.z));
  const air = oreOpenFaces(bot, block);
  return distance - Math.min(3, air) * 0.75 + (air === 0 ? 6 : 0);
}

// Failed coal/gold veins share the iron blacklist (state.memory.unreachableIronOres,
// TTL 5 min) so a blocked vein in one beat cannot be re-picked every beat.
function safeOreWithBlacklist(bot, re, maxDistance, state, accept, score = null) {
  const memory = state ? pruneUnreachableIronOres(unreachableIronOreMemory(state)) : null;
  const matcher = (block) => re.test(normalizeName(block?.name));
  const take = (hit) => {
    if (!hit?.position) return null;
    if (memory && ironOreBlacklisted(memory, hit.position)) return null;
    if (oreFailBanned(bot, state, hit.position)) return null;
    if (oreRouteBanned(state, hit.position)) return null;
    return accept(hit) ? hit : null;
  };
  const candidates = [];
  // m2k #5: the blacklist is applied INSIDE the findBlocks search (useExtraInfo
  // gets real positions), never inside `matching`: mineflayer 4.39 calls the
  // matcher with positionless palette probes, so a position test there would
  // hide whole sections. Filtering before the count is what stops 32 banned
  // cells from hiding the 33rd available block.
  const failBan = state && typeof state === "object" ? state._oreFailBan : bot?._oreFailBan;
  const routeBan = state && typeof state === "object" ? oreRouteBan(state) : null;
  const extraInfo = memory || failBan || routeBan
    ? (hit) => !!hit?.position && !(memory && ironOreBlacklisted(memory, hit.position)) && !oreFailBanned(bot, state, hit.position) && !oreRouteBanned(state, hit.position)
    : undefined;
  try {
    if (typeof bot?.findBlocks === "function") {
      const positions = bot.findBlocks({ matching: matcher, maxDistance, count: 32, ...(extraInfo ? { useExtraInfo: extraInfo } : {}) }) || [];
      for (const pos of positions) {
        const hit = blockAt(bot, pos.x, pos.y, pos.z);
        const accepted = take(hit);
        if (accepted) candidates.push(accepted);
      }
    }
  } catch {
    /* fall through to findBlock */
  }
  if (!candidates.length && typeof bot?.findBlock === "function") {
    try {
      const fallback = take(bot.findBlock({ matching: matcher, maxDistance, ...(extraInfo ? { useExtraInfo: extraInfo } : {}) }));
      if (fallback) candidates.push(fallback);
    } catch {
      return null;
    }
  }
  if (!candidates.length) return null;
  if (!score || candidates.length === 1) return candidates[0];
  candidates.sort((a, b) => score(bot, a) - score(bot, b));
  return candidates[0];
}

export function findSafeGoldOre(bot, maxDistance = 32, state = null) {
  return safeOreWithBlacklist(
    bot,
    GOLD_ORE_RE,
    maxDistance,
    state,
    (hit) => validSafeOre(bot, GOLD_ORE_RE, hit) && safeGoldOreCell(bot, hit)
  );
}

const GOLD_APPROACH_MAX_FAILS = 2;
function goldOreSafeStand(bot, cell) {
  const foot = blockAt(bot, cell.x, cell.y, cell.z), head = blockAt(bot, cell.x, cell.y + 1, cell.z), floor = blockAt(bot, cell.x, cell.y - 1, cell.z);
  const bad = (b) => !b || PROBE_UNSAFE_RE.test(normalizeName(b.name)) || normalizeName(b.name) === "nether_portal";
  return !!foot && !!head && !!floor && foot.boundingBox !== "block" && head.boundingBox !== "block" && floor.boundingBox === "block" && !bad(foot) && !bad(head) && !bad(floor) && !FALLING_BLOCK_RE.test(normalizeName(floor.name));
}
async function approachExposedGoldOre(bot, ctx, ore) {
  const p = ore?.position, cell = p ? { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) } : null, d0 = cell ? cellCenterDistance(bot, cell) : Infinity;
  if (!cell || ![cell.x, cell.y, cell.z].every(Number.isFinite) || d0 <= MINE_REACH + APPROACH_TUNNEL_REACH_SLACK) return null;
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null, key = caveTargetKey(cell), rec = state ? (state._goldOreApproach && typeof state._goldOreApproach === "object" ? state._goldOreApproach : (state._goldOreApproach = { key, n: 0 })) : null;
  if (rec && rec.key !== key) { rec.key = key; rec.n = 0; }
  const fail = (why) => {
    if (rec) rec.n = (Number(rec.n) || 0) + 1;
    if (rec && rec.n >= GOLD_APPROACH_MAX_FAILS && state) { blacklistOreVein(bot, state, ore, GOLD_ORE_RE); banOreFailCell(bot, state, cell); rec.key = null; rec.n = 0; return blocked(`gold ore approach failed: ${why}; vein blacklisted`, { reason: "gold-shortage" }); }
    return blocked(`gold ore approach failed: ${why}`, { reason: "gold-shortage" });
  };
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!me) return fail("no position");
  const dx = cell.x - me.x, dz = cell.z - me.z, h = Math.max(0.01, Math.hypot(dx, dz)), eyeH = Number(bot?.entity?.eyeHeight) > 0 ? Number(bot.entity.eyeHeight) : EYE_HEIGHT;
  let stand = null; for (let s = Math.min(10, Math.max(1, h - MINE_REACH + 0.5)); s >= 1 && !stand; s -= 1) for (const yy of [me.y, me.y + 1, me.y - 1, me.y + 2, me.y - 2]) {
    const cand = { x: Math.floor(me.x + (dx / h) * s), y: yy, z: Math.floor(me.z + (dz / h) * s) };
    if (goldOreSafeStand(bot, cand) && Math.hypot(cell.x + 0.5 - (cand.x + 0.5), cell.y + 0.5 - (cand.y + eyeH), cell.z + 0.5 - (cand.z + 0.5)) < d0 - 0.5) { stand = cand; break; }
  }
  if (!stand || !supplyGotoBudget(ctx)) return fail(stand ? "goto budget spent" : "no safe dry stand toward the ore");
  const moved = await withoutPathDigging(bot, () => runEquipmentAction(bot, ctx, { type: "goto", x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5, range: 1.5, timeoutMs: 12000, allowWet: false })).catch(() => null);
  const d1 = cellCenterDistance(bot, cell);
  if (moved?.ok && d1 < d0 - 0.5) { if (rec) { rec.key = key; rec.n = 0; } if (state) { state._forceTunnelRelocate = false; if (state.memory && typeof state.memory === "object") state.memory._forceTunnelRelocate = false; } return acted(`approached nether_gold_ore at ${cell.x},${cell.y},${cell.z} (${d0.toFixed(1)}m -> ${d1.toFixed(1)}m)`, { phase: "nether_prep", reason: "gold-ore-approach" }); }
  return fail(moved?.message || "no path");
}

export function findSafeCoalOre(bot, maxDistance = 32, state = null) {
  return safeOreWithBlacklist(
    bot,
    COAL_ORE_RE,
    maxDistance,
    state,
    (hit) => validSafeOre(bot, COAL_ORE_RE, hit) && safeOreCell(bot, hit) && oreHeightSelectable(bot, hit),
    exposedOreScore
  );
}

/** Hide nether_portal blocks from a legacy supply delegate until the core kit
 * is complete. The legacy phase machine may otherwise run its portal-entering
 * branch as a side effect of an overworld resupply call. */
export function portalSuppressedBot(bot) {
  if (!bot) return bot;
  return new Proxy(bot, {
    get(target, prop, receiver) {
      if (prop === "findBlock") {
        return (opts = {}) => {
          const hit = target.findBlock?.(opts);
          return normalizeName(hit?.name) === "nether_portal" ? null : hit;
        };
      }
      if (prop === "findBlocks") {
        return (opts = {}) => {
          const hits = target.findBlocks?.(opts) || [];
          return hits.filter((pos) => {
            try {
              return normalizeName(target.blockAt?.(pos)?.name) !== "nether_portal";
            } catch {
              return true;
            }
          });
        };
      }
      if (prop === "blockAt") {
        return (...args) => {
          const block = target.blockAt?.(...args);
          if (normalizeName(block?.name) !== "nether_portal") return block;
          return { ...block, name: "air", boundingBox: "empty" };
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}

export function goldIngotsCraftableFromNuggets(snapshot, bot) {
  return Math.floor(count(snapshot, bot, "gold_nugget") / 9);
}

export async function craftGoldIngotFromNuggets(bot, ctx) {
  if (goldIngotsCraftableFromNuggets(ctx.snapshot, bot) < 1) return null;
  if (!ctx.mcData?.itemsByName?.gold_ingot) return null;
  // 9 nuggets -> 1 ingot is a 3x3 recipe: the direct action only succeeds when
  // a table is already in reach. craftEquipmentItem owns the confirmed world
  // table placement and reclaims the carried table afterwards.
  const crafted = await craftEquipmentItem(bot, ctx, "gold_ingot", 1);
  return crafted?.ok ? crafted : null;
}

const RAW_IRON_INPUTS = ["raw_iron", "iron_ore", "deepslate_iron_ore"];
const COBBLE_INPUTS = ["cobblestone", "cobbled_deepslate", "blackstone"];
const FURNACE_BLOCK_RE = /^(furnace|blast_furnace|smoker)$/;
const IRON_ORE_RE = /^(iron_ore|deepslate_iron_ore)$/;
const COAL_ORE_RE = /^(coal_ore|deepslate_coal_ore)$/;
const IRON_TUNNEL_DIRECTIONS = [
  { name: "N", dx: 0, dz: -1 },
  { name: "E", dx: 1, dz: 0 },
  { name: "S", dx: 0, dz: 1 },
  { name: "W", dx: -1, dz: 0 },
];
const IRON_TUNNEL_MIN_Y = 14;
const IRON_TUNNEL_MAX_Y = 24;
const IRON_TUNNEL_TARGET_Y = 16;
const IRON_TUNNEL_DESCENT_DONE_Y = 16;
const IRON_TUNNEL_CELLS_PER_STEP = 16;
const IRON_DESCEND_CELLS_PER_STEP = 6;
const IRON_RELOCATE_MIN_Y = 14;
const IRON_RELOCATE_MAX_Y = 32;
const IRON_RELOCATE_CELLS = 5;
const IRON_RELOCATE_PREFER_UP_MAX_Y = 18;
const IRON_ASCEND_TARGET_Y = 18;
const IRON_ASCEND_CELLS_PER_STEP = 6;
// m2d: run #10 spent 4.4 minutes in a one-deep shoreline pocket at 133,62,103.
// All four descent bearings were water; the east face was refused only because
// the bot's own cell was wet, and the dead-end path had no dry-surface escape.
const IRON_SURFACE_RELOCATE_MIN_Y = 56;
const IRON_SURFACE_PREFERRED_Y = 64;
const IRON_SURFACE_SCAN_MIN_RADIUS = 6;
const IRON_SURFACE_SCAN_MAX_RADIUS = 24;
const IRON_SURFACE_SCAN_UP = 12;
const IRON_SURFACE_SCAN_DOWN = 3;
const IRON_SURFACE_GOTO_TIMEOUT_MS = 15000;
const IRON_SURFACE_GOTO_ATTEMPTS = 2;
const IRON_SURFACE_BAN_TTL_MS = 120000;
const IRON_SURFACE_BAN_MAX = 32;
const IRON_SURFACE_RELOCATE_COOLDOWN_MS = 20000;
const IRON_SURFACE_ESCAPE_CELLS = 3;
const IRON_SURFACE_LIQUID_COST = 1000;
const IRON_TUNNEL_BYPASS_CELLS = 4;
const IRON_TUNNEL_HAZARD_TTL_MS = 120000;
const IRON_TUNNEL_HAZARD_MAX = 64;
// m2k9: the planner records a flooded column/breach in state._waterHazardCols
// (180s) exactly like m2k4's collapse columns. The miner must never probe that
// face again, and a wet start retreats along the dry corridor before tunneling.
const WATER_HAZARD_TTL_MS = 180000;
const WATER_HAZARD_MAX = 128;
const WATER_RETREAT_MIN_M = 4;
const WATER_RETREAT_MAX_M = 8;
const WATER_RETREAT_STEP_MS = 4200;
const DRY_NICHE_ROCK_RE = /^(stone|deepslate|tuff|andesite|diorite|granite|dirt|cobblestone|cobbled_deepslate)$/;
const AQUIFER_ZONE_RADIUS = 16;
const AQUIFER_ZONE_TTL_MS = 300000;
const AQUIFER_LOWAIR_LIMIT = 3;
const AQUIFER_BANNED_LIMIT = 4;
const AQUIFER_RELOCATE_LIMIT = 2;
const AQUIFER_RESITE_DISTANCE = 18;
// m1y: run 20261212_081042 retried the same unreachable upward step for 26
// beats. Two failed canDig=false gotos quarantine that stair for a minute; if
// every upward stair is a hazard, the ascent retreats along the trail instead
// of feeding route-cooldown in one spot.
const ASCENT_MOVE_FAIL_LIMIT = 2;
const ASCENT_MOVE_FAIL_COOLDOWN_MS = 60000;
const ASCENT_ESCAPE_COOLDOWN_MS = 15000;
const IRON_TRAIL_LIMIT = 96;
const IRON_CAVE_MIN_Y = 12;
const IRON_CAVE_MAX_Y = 44;
const IRON_CAVE_ZONE_RADIUS = 12;
const IRON_CAVE_COOLDOWN_MS = 30000;
const IRON_CAVE_MIN_TARGET_DISTANCE = 6;
const IRON_CAVE_MEMORY_LIMIT = 128;
const IRON_VEIN_RADIUS = 4;
const IRON_VEIN_MAX_BLOCKS = 8;
const IRON_DROP_VACUUM_RADIUS = 8;
// m1u: run 20261212_041234 filed 206 `goto: no path` rejections in 10 minutes.
// Every coal beat re-walked every accumulated drop (42 ore blocks mined, 3 coal
// banked), so the pile itself fed the storm. One drop gets a bounded walk; a
// cell pathfinder cannot reach is remembered instead of retried.
const DROP_VACUUM_MAX_ATTEMPTS = 4;
const DROP_VACUUM_FAIL_TTL_MS = 120000;
const DROP_VACUUM_FAIL_MAX = 128;
// m2k7: run #18H dug 19 iron_ore and banked only 7 because every drop inside a
// 1x1 alcove had a stone ceiling and the goto could never stand on its cell.
// The vein vacuum now walks the live item entities around every dug cell,
// opens the alcove ceiling with the stone pick and waits one slot window.
const ORE_DROP_ENTITY_RADIUS = 6;
const ORE_DROP_REACH = 0.5;
const ORE_DROP_SLOT_WAIT_MS = 750;
const ORE_BAG_MIN_FREE_SLOTS = 2;
const ORE_TARGET_DROP = {
  iron_ore: "raw_iron",
  deepslate_iron_ore: "raw_iron",
  coal_ore: "coal",
  deepslate_coal_ore: "coal",
  nether_gold_ore: "raw_gold",
};
// m2k7: the #18H tunnel walked a cumulative 577 blocks in 23 minutes, mostly
// straight legs 40+ cells long with no new raw iron. A straight leg is capped
// and the driver shifts sideways then returns on a fresh parallel branch.
const IRON_TUNNEL_LEG_MAX_CELLS = 40;
const IRON_TUNNEL_ANCHOR_RADIUS = 96;
const IRON_BRANCH_SHIFT_CELLS = 5;
const IRON_BRANCH_GRACE_CELLS = 16;
const IRON_HEADING_SCAN_RADIUS = 32;
const IRON_HEADING_MIN_Y = 12;
const IRON_HEADING_MAX_Y = 24;
const IRON_HEADING_MIN_DISTANCE = 3;
// m1u: a coal vein one or two blocks behind rock is reached by a short 1x2 step
// tunnel; anything farther belongs to the iron-band tunnel, never to a loop of
// canDig=false gotos into rock.
const APPROACH_TUNNEL_MAX_STEPS = 3;
const APPROACH_TUNNEL_REACH_SLACK = 2.2;
// m2k3: run #18B filed 17 `no visible face` refusals on ore within four blocks
// (129,30,95 from 128,30,96 was one block away). A nearby vein is exposed with
// a bounded 1x2 cut of up to three safe stone/dirt blockers instead of being
// blacklisted; water/lava/null beside any blocker still refuses the opening.
const ORE_APPROACH_MAX_CHEB = 4;
const ORE_APPROACH_MAX_DY = 2;
const ORE_APPROACH_MAX_BLOCKERS = 3;
const NEARBY_ORE_RE = /^(iron_ore|deepslate_iron_ore|coal_ore|deepslate_coal_ore)$/;
// m2k11: #18R stopped at vein=1/8 after the first ore because the follow-up
// cells had no visible face behind the aperture corner. The corner-peel is now
// bounded per ore cell and per vein, the ore dig timeout is sized for the
// vanilla ~1.15s iron cut instead of 12s, and a failed coordinate is banned
// briefly so the same blocked cell is never retried in a loop.
const ORE_CORNER_PEEL_PER_ORE_MAX = ORE_APPROACH_MAX_BLOCKERS;
const ORE_CORNER_PEEL_PER_VEIN_MAX = 6;
const ORE_FAIL_BAN_TTL_MS = 170000;
const ORE_FAIL_BAN_MAX = 256;
const ORE_DIG_TIMEOUT_MS = 4400;
const ORE_STEP_IN_MIN_DISTANCE = 3.6;
const ORE_NICHE_STEP_MAX_M = 2.5;
const ORE_DIG_TARGET_RE = /^(?:(?:deepslate_)?(?:iron|coal|copper|gold|redstone|lapis|diamond|emerald)_ore|nether_gold_ore|nether_quartz_ore)$/;
// m2k3: settle the ascent pick reserve before the first stair. Run #18B paid a
// 25s craft detour at y=53 because the pre-climb check only asked for "some
// pick"; >= 180 uses is enough, below it exactly the two-pick reserve is made.
const ASCENT_PICK_PRESTART_MAX_Y = 32;
const ASCENT_PICK_RESERVE_MIN_USES = 180;
const ASCENT_PICK_RESERVE_TARGET_USES = 200;
const ASCENT_PICK_WHOLE_USES = 131;
// m1u: reachable iron outranks the hunt for the five-coal reserve. m2a: one
// coal is already a full batch (cap 8, IRON_SMELT_BATCH_MAX 8), so a single
// banked coal must outrank another coal hunt instead of waiting for two —
// Run #7 spent the 00:00..17:42 window chasing coal with iron ready.
const COAL_IRON_PREFERENCE_MIN = 1;
const COAL_DRY_BEATS_BEFORE_REFUSE = 2;
const IRON_ORE_BLACKLIST_RADIUS = 4;
const IRON_ORE_BLACKLIST_TTL_MS = 300000;
const IRON_ORE_BLACKLIST_MAX = 512;
const IRON_ORE_MAX_ATTEMPTS_PER_STEP = 3;
const ORE_ROUTE_FAIL_LIMIT = 3;
const ORE_ROUTE_FAIL_RADIUS = 8;
const ORE_ROUTE_FAIL_TTL_MS = 90000;
const IRON_ORE_SCAN_CELLS = 4;
const IRON_TUNNEL_STEP_RANGE = 0.75;
const IRON_TUNNEL_STEP_TIMEOUT_MS = 3500;
const IRON_TUNNEL_PICK_MIN_USES = 8;
const IRON_SMELT_BATCH_MAX = 8;
// m2k3: the two-piece kit is 15 raw iron. With both coal banked that whole
// remainder is one trip; the furnace only starts early when no open vein is
// selectable.
const IRON_FULL_TRIP_MIN_COAL = 2;
const IRON_FULL_TRIP_MAX_RAW = 16;
const SMELT_PLANKS_CAPACITY = 1.5;
const SMELT_WOOD_RESERVE_PLANKS = 4;
const STONE_PICK_CRAFT_BATCH = 2;
const PROBE_UNSAFE_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|bubble_column)$/;
const PROBE_NO_DIG_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest|furnace|blast_furnace|smoker|infested_[a-z0-9_]+)$/;
// A descent step carved under gravel/sand is a burial: the column above the
// new void drops straight onto the bot (death @140,38,103).
// m2k4: one gravity table for every caller. The old regex missed anvils,
// dripstone and the coloured concrete powders; a falling block is never a
// legal tunnel face, a legal m2k3 blocker, or a legal support to stand under.
const GRAVITY_BLOCK_RE = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|pointed_dripstone|[a-z_]+_concrete_powder)$/;
const FALLING_BLOCK_RE = GRAVITY_BLOCK_RE;
const SUFFOCATION_HAZARD_TTL_MS = 180000;
const SUFFOCATION_HAZARD_MAX = 128;
const GRAVITY_ENTITY_RADIUS = 2.5;
const GRAVITY_CLEAR_LIMIT = 6;
const GRAVITY_CLEAR_PAUSE_MS = 300;

export function isGravityBlock(block) {
  const name = normalizeName(typeof block === "string" ? block : block?.name);
  return !!name && GRAVITY_BLOCK_RE.test(name);
}

function fallingBlockEntityNear(bot, x, y, z, ceilingDepth = 3) {
  const cx = Math.floor(Number(x)) + 0.5;
  const cz = Math.floor(Number(z)) + 0.5;
  const low = Number(y) - 0.5;
  const high = Number(y) + Math.max(1, Number(ceilingDepth) || 3) + 3;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity || entity === bot?.entity) continue;
    const name = normalizeName(entity.name || entity.displayName || entity.type);
    if (name !== "falling_block") continue;
    const pos = entity.position;
    if (!pos) continue;
    const px = Number(pos.x);
    const py = Number(pos.y);
    const pz = Number(pos.z);
    if (![px, py, pz].every(Number.isFinite)) continue;
    if (Math.hypot(px - cx, pz - cz) > GRAVITY_ENTITY_RADIUS) continue;
    if (py >= low && py <= high) return true;
  }
  return false;
}

// True when the column above (x,y,z) carries a gravity block or a live
// falling_block entity. Tunnels, ascents and ore blockers must never remove a
// support under such a column.
export function hasGravityOverhead(bot, x, y, z, ceilingDepth = 3) {
  const depth = Math.max(1, Math.floor(Number(ceilingDepth) || 3));
  for (let dy = 1; dy <= depth; dy += 1) {
    const block = blockAt(bot, x, y + dy, z);
    if (isGravityBlock(block)) return true;
  }
  return fallingBlockEntityNear(bot, x, y, z, depth);
}
// m2k: dig reach is what mineflayer's canDigBlock measures — from the eyes to
// the block centre (<= 5.1), not from the feet. Keeping the gates on the eye
// ray is what makes "visible from here" and "can cut from here" one number.
const EYE_HEIGHT = 1.62;
const CAN_DIG_REACH = 4.85;
// m2k audit #2 #8: the six orthogonal neighbours are re-read immediately
// before the strike. A neighbour that was not loaded at selection time is
// never assumed safe, and a freshly loaded lava face cancels the cut.
const SIX_NEIGHBOR_DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
// m2k #2: Paper's goal_reached can arrive mid-fall (run #17 tick 7 at Y=19.922,
// onGround=false). Starting the 22.5s airborne dig both wastes the cut and
// feeds the unreachable carousel; wait for a stable landing instead.
const DIG_GROUND_WAIT_MS = 700;
const DIG_GROUND_POLL_MS = 40;
const DIG_ALIGN_TIMEOUT_MS = 1200;
// m2k #6: the drop spawns a tick or more after the dig promise resolves. Wait
// for the inventory slot delta, not for a bare goto success.
const DIG_PICKUP_WAIT_MS = 800;
const DIG_PICKUP_POLL_MS = 50;
// m2k #5: ore farther than a single canDigBlock reach only justifies leaving
// the tunnel when a dry stand is already within reach of it and the short pass
// stays inside six blocks.
const ORE_SHORT_PASS_BLOCKS = 6;

async function runEquipmentAction(bot, ctx, action) {
  const exec = ctx.executeAction || executeAction;
  return await controlled(ctx.control, ctx.token, async () => {
    try {
      return await exec(bot, action, ctx.mcData);
    } catch (err) {
      return { ok: false, message: err?.message || String(err) };
    }
  });
}

// Pathfinder canDig is a footgun inside pre-dug tunnels: a failed node can
// silently spend the reserved iron pick through a wall. Nested movement for
// hauling, crafting-table approach and support placement always runs with it
// off; callers restore the previous value.
async function withoutPathDigging(bot, run) {
  const movements = bot?.pathfinder?.movements;
  const previous = movements?.canDig;
  if (movements) movements.canDig = false;
  try {
    return await run();
  } finally {
    if (movements && previous !== undefined) movements.canDig = previous;
  }
}

function countAny(snapshot, bot, names) {
  return names.reduce((sum, name) => sum + count(snapshot, bot, name), 0);
}

function countInventoryRegex(bot, re) {
  return inventoryItems(bot).reduce((sum, item) => sum + (re.test(normalizeName(item?.name)) ? item.count || 0 : 0), 0);
}

function shieldStillMissing(bot, snapshot) {
  return snapshot?.armor?.shieldOffhand !== true && !hasCarried(bot, "shield");
}

function plankCraftFromLog(bot) {
  const logItem = inventoryItems(bot).find((item) => /(?:_log|_wood)$/.test(normalizeName(item?.name)));
  if (!logItem) return null;
  return `${normalizeName(logItem.name).replace(/_(log|wood)$/, "")}_planks`;
}

function findPlacedBlock(bot, re, maxDistance = 16) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => re.test(normalizeName(block?.name)),
      maxDistance,
    });
  } catch {
    return null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function craftPosKey(pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  return [x, y, z].every(Number.isFinite) ? `${x},${y},${z}` : "unknown";
}

function craftPlacementMemory(bot, ctx) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  if (state) {
    state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
    state.memory.craftPlacement = state.memory.craftPlacement && typeof state.memory.craftPlacement === "object" ? state.memory.craftPlacement : {};
    const memory = state.memory.craftPlacement;
    memory.failures = memory.failures && typeof memory.failures === "object" && !Array.isArray(memory.failures) ? memory.failures : {};
    memory.dirIndex = Math.max(0, Number(memory.dirIndex) || 0);
    return memory;
  }
  bot._craftPlacementMemory = bot._craftPlacementMemory && typeof bot._craftPlacementMemory === "object" ? bot._craftPlacementMemory : { failures: {}, dirIndex: 0 };
  bot._craftPlacementMemory.failures = bot._craftPlacementMemory.failures && typeof bot._craftPlacementMemory.failures === "object" ? bot._craftPlacementMemory.failures : {};
  return bot._craftPlacementMemory;
}

function isWaterCraftBlock(block) {
  return /^(water|flowing_water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(normalizeName(block?.name));
}

function isSolidCraftSupport(block) {
  const name = normalizeName(block?.name);
  return (
    !!block &&
    !isAirBlock(block) &&
    !isWaterCraftBlock(block) &&
    block.boundingBox === "block" &&
    !/^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(name)
  );
}

// m2k #5: both reach helpers measure from the eye position, exactly like
// mineflayer's canDigBlock (entity.position + eyeHeight). Measuring from the
// feet understated the real reach by ~1.6m and made visible ore look farther
// than the pick can cut.
function eyePosition(bot) {
  const me = bot?.entity?.position;
  if (!me) return null;
  const eyeHeight = Number(bot?.entity?.eyeHeight);
  return { x: Number(me.x), y: Number(me.y) + (Number.isFinite(eyeHeight) && eyeHeight > 0 ? eyeHeight : EYE_HEIGHT), z: Number(me.z) };
}

function blockCenterDistance(bot, block) {
  const eye = eyePosition(bot);
  const p = block?.position;
  if (!eye || !p) return Infinity;
  return Math.hypot(p.x + 0.5 - eye.x, p.y + 0.5 - eye.y, p.z + 0.5 - eye.z);
}

// Reach is measured against the requested cell, not block.position: a palette
// probe (and a test double) may carry an unrelated position.
function cellCenterDistance(bot, cell) {
  const eye = eyePosition(bot);
  if (!eye || !cell) return Infinity;
  const x = Math.floor(Number(cell.x));
  const y = Math.floor(Number(cell.y));
  const z = Math.floor(Number(cell.z));
  if (![x, y, z].every(Number.isFinite)) return Infinity;
  return Math.hypot(x + 0.5 - eye.x, y + 0.5 - eye.y, z + 0.5 - eye.z);
}

// m2k #5: leaving the tunnel is only honest when the ore can actually be cut
// from where the bot stands or after a short (<= 6 block) dry pass. A dry
// stand inside the ore's own canDigBlock reach is that proof; farther picks
// stay for the tunnel to approach.
function oreApproachReady(bot, block) {
  const p = block?.position;
  if (!p) return false;
  const cell = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  if (![cell.x, cell.y, cell.z].every(Number.isFinite)) return false;
  const distance = cellCenterDistance(bot, cell);
  if (distance <= CAN_DIG_REACH) return true;
  if (distance > CAN_DIG_REACH + ORE_SHORT_PASS_BLOCKS) return false;
  return digStandCandidates(bot, cell).length > 0;
}

// m2b7: a dry stand in a sealed pocket is not a route; flood only open dry cells reachable from the bot.
function dryReachCells(bot, maxNodes = 512) {
  const start = flooredEntityPosition(bot?.entity?.position);
  const set = new Set();
  if (!start || !digStandCellOpen(bot, start) || !isFinite(start.x) || !isFinite(start.y) || !isFinite(start.z)) return set;
  set.add(caveTargetKey(start)); const queue = [start];
  const dirs = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
  while (queue.length && set.size < maxNodes) {
    const cur = queue.shift();
    for (const [dx, dy, dz] of dirs) {
      const next = { x: cur.x + dx, y: cur.y + dy, z: cur.z + dz }, key = caveTargetKey(next);
      if (!key || set.has(key) || !digStandCellOpen(bot, next)) continue;
      if (dy === 1) { const lid = blockAt(bot, cur.x, cur.y + 2, cur.z); if (!lid || lid.boundingBox === "block" || PROBE_UNSAFE_RE.test(normalizeName(lid.name))) continue; }
      set.add(key); queue.push(next);
    }
  }
  return set;
}
// m2b7-fix: a one-step carve only counts when the ore is directly mineable
// from the resulting stand, not merely because the step itself is safe.
function stepReachesOre(bot, step, cell) {
  const eyeH = Number(bot?.entity?.eyeHeight);
  const eye = { x: step.x + 0.5, y: step.y + (Number.isFinite(eyeH) && eyeH > 0 ? eyeH : EYE_HEIGHT), z: step.z + 0.5 };
  const dx = cell.x + 0.5 - eye.x, dy = cell.y + 0.5 - eye.y, dz = cell.z + 0.5 - eye.z;
  const dist = Math.hypot(dx, dy, dz);
  if (!(dist <= MINE_REACH)) return false;
  const skip = new Set([caveTargetKey(step), caveTargetKey({ x: step.x, y: step.y + 1, z: step.z }), caveTargetKey(cell)]);
  const samples = Math.max(1, Math.ceil(dist / 0.25));
  for (let i = 1; i < samples; i += 1) {
    const t = i / samples;
    const c = { x: Math.floor(eye.x + dx * t), y: Math.floor(eye.y + dy * t), z: Math.floor(eye.z + dz * t) };
    if (skip.has(caveTargetKey(c))) continue;
    const b = blockAtPosition(bot, c);
    if (!b || b.boundingBox === "block") return false;
  }
  return true;
}
// m2b7: direct reach, a reachable dry stand, or one carveable 1x2 step inside reach.
function oreAccessible(bot, block, drySet) {
  const p = block?.position;
  const cell = p ? { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) } : null;
  if (!cell || !oreApproachReady(bot, block) || !oreHeightSelectable(bot, block)) return false;
  const distance = cellCenterDistance(bot, cell);
  if (distance <= MINE_REACH) return true;
  if (!drySet || !drySet.size) return true;
  if (digStandCandidates(bot, cell).some((s) => drySet.has(caveTargetKey(s)))) return true;
  if (distance > MINE_REACH + APPROACH_TUNNEL_REACH_SLACK) return false;
  const step = approachStepCell(bot, cell);
  if (!step || cellCenterDistance(bot, step) > MINE_REACH) return false;
  if (!stepReachesOre(bot, step, cell)) return false;
  return [step, { x: step.x, y: step.y + 1, z: step.z }].every((c) => {
    const b = blockAtPosition(bot, c);
    return b && (isAirBlock(b) || /^(stone|deepslate|cobblestone|cobbled_deepslate|granite|andesite|diorite|tuff|dirt)$/.test(normalizeName(b.name)));
  });
}

// m2k3: an ore more than two blocks above/below the bot's feet is not a
// same-trip target. Run #18B kept selecting 130,21,43 (dy=+5) and then filed
// it as `no visible face`; the height is now refused before a target is
// chosen, unless an already-open dry stand inside dig reach proves a route.
function oreHeightSelectable(bot, block) {
  const p = block?.position;
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!p || !me) return false;
  const dy = Math.abs(Math.floor(Number(p.y)) - me.y);
  if (dy <= ORE_APPROACH_MAX_DY) return true;
  const cell = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  if (![cell.x, cell.y, cell.z].every(Number.isFinite)) return false;
  return cellCenterDistance(bot, cell) <= CAN_DIG_REACH && digStandCandidates(bot, cell).length > 0;
}

// The nearby-ore exposure only owns targets inside a short 1x2 pass: Chebyshev
// <= 4 horizontally and |dy| <= 2 from the feet.
function oreNearbyEnough(bot, block) {
  const p = block?.position;
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!p || !me) return false;
  const dx = Math.abs(Math.floor(Number(p.x)) - me.x);
  const dy = Math.abs(Math.floor(Number(p.y)) - me.y);
  const dz = Math.abs(Math.floor(Number(p.z)) - me.z);
  return dx <= ORE_APPROACH_MAX_CHEB && dz <= ORE_APPROACH_MAX_CHEB && dy <= ORE_APPROACH_MAX_DY;
}

// m2k #6: a dry-drop strike belongs to one vein/cluster, not to the whole
// label. Four-block cells make the key stable while the cluster is mined and
// keep two unrelated veins from sharing a strike.
function oreClusterKey(label, position) {
  const x = Math.floor(Number(position?.x));
  const y = Math.floor(Number(position?.y));
  const z = Math.floor(Number(position?.z));
  if (![x, y, z].every(Number.isFinite)) return String(label);
  const cell = IRON_ORE_BLACKLIST_RADIUS;
  return `${label}@${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
}

// m2k audit #2 #8: the six neighbours are re-read at the last moment. The
// approach walk can load a chunk that was absent at selection time, and a
// lava face that appeared then must cancel the strike before the first packet.
function sixNeighborDigHazard(bot, block) {
  const p = block?.position;
  if (!p) return { reason: "no-position", message: "dig target has no position" };
  for (const [dx, dy, dz] of SIX_NEIGHBOR_DIRS) {
    const neighbor = blockAt(bot, p.x + dx, p.y + dy, p.z + dz);
    if (!neighbor) {
      return { reason: "neighbor-unloaded", message: `unloaded neighbour ${p.x + dx},${p.y + dy},${p.z + dz}` };
    }
    const name = normalizeName(neighbor.name);
    if (name === "lava" || name === "flowing_lava") {
      return { reason: "neighbor-lava", message: `lava neighbour ${p.x + dx},${p.y + dy},${p.z + dz}` };
    }
  }
  return null;
}

function eyeLevelWet(bot) {
  const me = bot?.entity?.position;
  if (!me) return false;
  const height = Number(bot?.entity?.eyeHeight);
  const eyeY = Number(me.y) + (Number.isFinite(height) && height > 0 ? height : EYE_HEIGHT);
  return WATER_BLOCK_RE.test(normalizeName(blockAt(bot, me.x, eyeY, me.z)?.name));
}

function botGroundKnown(bot) {
  return typeof bot?.entity?.onGround === "boolean";
}

// m2k #2: a stable landing, not one lucky packet. Two consecutive polls of
// onGround === true with dry eyes. Bots without a physics tick (legacy test
// doubles) keep the old behaviour: unknown is not evidence of a fall.
async function waitForGroundedDigReady(bot, block, timeoutMs = DIG_GROUND_WAIT_MS) {
  if (!botGroundKnown(bot)) {
    let digTime = null;
    try {
      digTime = typeof bot?.digTime === "function" ? bot.digTime(block) : null;
    } catch {
      digTime = null;
    }
    return { ready: true, trusted: false, digTime };
  }
  const until = Date.now() + Math.max(DIG_GROUND_POLL_MS, Number(timeoutMs) || DIG_GROUND_WAIT_MS);
  let stable = 0;
  while (Date.now() < until) {
    if (bot.entity.onGround === true && !eyeLevelWet(bot)) {
      stable += 1;
      if (stable >= 2) break;
    } else {
      stable = 0;
    }
    await sleep(DIG_GROUND_POLL_MS);
  }
  let digTime = null;
  try {
    digTime = typeof bot?.digTime === "function" ? bot.digTime(block) : null;
  } catch {
    digTime = null;
  }
  return {
    ready: stable >= 2 && bot.entity.onGround === true && !eyeLevelWet(bot),
    trusted: true,
    digTime,
    grounded: bot.entity.onGround === true,
    wetEye: eyeLevelWet(bot),
  };
}

// m2k #6: a goto that lands on the drop cell is only half the pickup — Paper
// updates the inventory slot on its own tick. Exit the moment the count moves.
async function awaitInventoryGain(bot, itemRe, before, timeoutMs = DIG_PICKUP_WAIT_MS) {
  const until = Date.now() + Math.max(DIG_PICKUP_POLL_MS, Number(timeoutMs) || DIG_PICKUP_WAIT_MS);
  while (true) {
    const gained = dropItemCount(bot, itemRe) - before;
    if (gained > 0) return gained;
    if (Date.now() >= until) return 0;
    await sleep(DIG_PICKUP_POLL_MS);
  }
}

function blockAtPosition(bot, pos) {
  return pos ? blockAt(bot, pos.x, pos.y, pos.z) : null;
}

function sameCraftPosition(a, b) {
  return !!a && !!b && Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y) && Math.floor(a.z) === Math.floor(b.z);
}

async function confirmPlacedBlock(bot, itemName, target = null) {
  const wanted = normalizeName(itemName);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (target) {
      const exact = blockAtPosition(bot, target);
      if (normalizeName(exact?.name) === wanted) return exact;
    }
    const found = findPlacedBlock(bot, new RegExp(`^${wanted}$`), 6);
    if (found?.position && (!target || blockCenterDistance({ entity: { position: { x: target.x, y: target.y, z: target.z } } }, found) <= 6)) {
      return blockAtPosition(bot, found.position) || found;
    }
    if (attempt < 2) await sleep(90);
  }
  return null;
}

function supportedCraftPlacementCandidates(bot, { includeWater = false } = {}) {
  const feet = flooredEntityPosition(bot?.entity?.position);
  if (!feet) return [];
  const candidates = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      if (!dx && !dz) continue;
      for (const dy of [0, -1, 1, -2]) {
        const target = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
        const cell = blockAtPosition(bot, target);
        const wet = isWaterCraftBlock(cell);
        if (!isAirBlock(cell) && !(includeWater && wet)) continue;
        const below = blockAt(bot, target.x, target.y - 1, target.z);
        if (!isSolidCraftSupport(below)) continue;
        const horizontal = Math.hypot(dx, dz);
        candidates.push({ ...target, wet, score: horizontal + Math.abs(dy) * 0.35 + (wet ? 3 : 0) });
      }
    }
  }
  return candidates.sort((a, b) => a.score - b.score);
}

async function directPlaceSupportedBlock(bot, ctx, itemName, target) {
  const carried = inventoryItems(bot).find((entry) => normalizeName(entry?.name) === normalizeName(itemName));
  const reference = blockAt(bot, target.x, target.y - 1, target.z);
  if (!carried || !reference?.position || typeof bot?.placeBlock !== "function") {
    return { ok: false, message: `cannot directly place ${itemName}: missing item or support` };
  }
  try {
    await controlled(ctx.control, ctx.token, async () => {
      await bot.equip(carried, "hand");
      if (normalizeName(bot.heldItem?.name) !== normalizeName(itemName)) {
        await sleep(120);
        if (normalizeName(bot.heldItem?.name) !== normalizeName(itemName)) await bot.equip(carried, "hand");
      }
      await bot.lookAt?.(reference.position.offset(0.5, 1, 0.5), true).catch(() => {});
      await boundedCraftPromise(bot.placeBlock(reference, new Vec3(0, 1, 0)), 6000, `${itemName} direct placement timeout`);
    });
  } catch (err) {
    return { ok: false, message: err?.message || String(err) };
  }
  const confirmed = await confirmPlacedBlock(bot, itemName, target);
  return confirmed
    ? { ok: true, block: confirmed, message: `directly placed ${itemName} at ${target.x},${target.y},${target.z}` }
    : { ok: false, message: `${itemName} direct placement was not confirmed` };
}

async function tryPlaceSupportedBlock(bot, ctx, itemName, candidates, maxAttempts = 2) {
  let attempts = 0;
  let lastMessage = "no solid support";
  for (const target of candidates.slice(0, maxAttempts)) {
    attempts += 1;
    if (target.wet) {
      const direct = await directPlaceSupportedBlock(bot, ctx, itemName, target);
      lastMessage = direct?.message || "underwater placement failed";
      if (direct?.ok) return { ok: true, block: direct.block, target, attempts, message: direct.message };
      continue;
    }
    const placed = await runEquipmentAction(bot, ctx, { type: "place", item: itemName, x: target.x, y: target.y, z: target.z, face: "top" });
    lastMessage = placed?.message || "placement failed";
    if (!placed?.ok) continue;
    const confirmed = await confirmPlacedBlock(bot, itemName, target);
    if (confirmed) return { ok: true, block: confirmed, target, attempts, message: placed.message };
    lastMessage = `${itemName} placement was not confirmed in the world`;
  }
  return { ok: false, attempts, message: lastMessage };
}

function craftNicheDiggable(block) {
  const name = normalizeName(block?.name);
  return !!block && !isAirBlock(block) && !isWaterCraftBlock(block) && !PROBE_UNSAFE_RE.test(name) && !PROBE_NO_DIG_RE.test(name);
}

async function digCraftTableNiche(bot, ctx, digOptions = null) {
  const feet = flooredEntityPosition(bot?.entity?.position);
  if (!feet) return null;
  // The niche is exactly the 2 blocks guardedDig → ensureStonePickaxeStep →
  // craftEquipmentItem → ensureCraftingTable came back to dig. Re-entering the
  // recraft ladder here is the recursive deadlock: the remainder of the worn
  // stone pick (1..12 uses) is enough for these 2 cells, so mark the nested
  // dig and never recraft from inside it.
  const nestedOptions = {
    ...(digOptions || {}),
    skipPickaxeRecraft: true,
    depth: (Number(digOptions?.depth) || 0) + 1,
  };
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const foot = { x: feet.x + dx, y: feet.y, z: feet.z + dz };
    const head = { x: foot.x, y: foot.y + 1, z: foot.z };
    const footBlock = blockAtPosition(bot, foot);
    const headBlock = blockAtPosition(bot, head);
    if (!footBlock || !headBlock) continue;
    if (!craftNicheDiggable(footBlock) && !isAirBlock(footBlock)) continue;
    if (!craftNicheDiggable(headBlock) && !isAirBlock(headBlock)) continue;
    if (!craftNicheDiggable(footBlock) && !craftNicheDiggable(headBlock)) continue;
    const below = blockAt(bot, foot.x, foot.y - 1, foot.z);
    if (!isSolidCraftSupport(below)) continue;
    if ([foot, head].some((cell) => {
      const block = blockAt(bot, cell.x, cell.y, cell.z);
      if (!block || blockerNeighbourHazard(bot, block)) return true;
      if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, cell.y === feet.y ? 2 : 1)) return true;
      return SIX_NEIGHBOR_DIRS.some(([dx, dy, dz]) => {
        const neighbour = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz);
        return !neighbour || isGravityBlock(neighbour);
      });
    })) continue;
    const dug = await digTunnelTarget(bot, ctx, foot, nestedOptions);
    if (!dug?.ok) continue;
    const opened = blockAtPosition(bot, foot);
    const openedHead = blockAtPosition(bot, head);
    if (isAirBlock(opened) && isAirBlock(openedHead)) return { ...foot, niche: true };
  }
  return null;
}

function dryCraftStandCell(bot, cell) {
  const foot = blockAtPosition(bot, cell);
  const head = blockAt(bot, cell.x, cell.y + 1, cell.z);
  const floor = blockAt(bot, cell.x, cell.y - 1, cell.z);
  return isAirBlock(foot) && isAirBlock(head) && isSolidCraftSupport(floor);
}

function findCraftRelocationCell(bot, memory) {
  const feet = flooredEntityPosition(bot?.entity?.position);
  if (!feet) return null;
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const rotated = [...directions.slice(memory.dirIndex % directions.length), ...directions.slice(0, memory.dirIndex % directions.length)];
  const candidates = [];
  for (const distance of [4, 5, 6]) {
    for (const [dx, dz] of rotated) {
      for (const dy of [1, 0, 2, -1]) {
        const cell = { x: feet.x + dx * distance, y: feet.y + dy, z: feet.z + dz * distance };
        if (!dryCraftStandCell(bot, cell)) continue;
        candidates.push({ ...cell, score: distance + Math.abs(dy) * 1.5 + (dy < 0 ? 4 : 0) });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || null;
}

async function relocateCraftNeighbor(bot, ctx, feet, why) {
  let tried = 0; const cells = []; for (const r of [1, 2]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) { const cell = { x: feet.x + dx * r, y: feet.y + dy, z: feet.z + dz * r }; if (dryCraftStandCell(bot, cell)) cells.push(cell); }
  for (const cell of cells) { if (tried >= 2 || !supplyGotoBudget(ctx)) break; tried += 1; const moved = await withoutPathDigging(bot, () => runEquipmentAction(bot, ctx, { type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 1, timeoutMs: 5000, allowWet: false })); const end = flooredEntityPosition(bot?.entity?.position); if (moved?.ok === true && end && end.x === cell.x && end.y === cell.y && end.z === cell.z) return { ok: true, target: cell, shifted: Math.hypot(cell.x - feet.x, cell.y - feet.y, cell.z - feet.z), message: `${why} — relocate-for-craft adjacent dry cell ${cell.x},${cell.y},${cell.z}` }; }
  const stone = mostWornStonePick(bot); if (!stone) return null;
  const hadLock = !!bot._toolLock; bot._toolLock = true;
  try { const equipped = await runEquipmentAction(bot, ctx, { type: "equip", item: "stone_pickaxe", destination: "hand" }).catch(() => null); if (!samePickItem(bot?.heldItem, stone) && typeof bot?.equip === "function" && equipped?.ok !== false) await bot.equip(stone, "hand").catch(() => {}); if (!samePickItem(bot?.heldItem, stone)) return null; const niche = await digCraftTableNiche(bot, ctx, { stoneOnly: true }); return niche ? { ok: true, target: niche, shifted: 0, niche: true, message: `${why} — relocate-for-craft stone-pickaxe niche at ${niche.x},${niche.y},${niche.z} (0 iron_pickaxe hits)` } : null; } finally { bot._toolLock = hadLock; }
}
async function relocateForCraft(bot, ctx, memory, why = "craft cell unusable") {
  const feet = flooredEntityPosition(bot?.entity?.position);
  if (!feet) return { ok: false, message: "no entity position" };
  const directions = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const dir = directions[memory.dirIndex % directions.length];
  memory.dirIndex = (memory.dirIndex + 1) % directions.length;
  const safe = findCraftRelocationCell(bot, memory);
  const target = safe || { x: feet.x + dir[0] * 5, y: feet.y + 1, z: feet.z + dir[1] * 5, blind: true };
  const start = bot?.entity?.position;
  const moved = supplyGotoBudget(ctx) ? await withoutPathDigging(bot, () => runEquipmentAction(bot, ctx, {
    type: "goto",
    x: target.x + 0.5,
    y: target.y,
    z: target.z + 0.5,
    range: 1,
    timeoutMs: 9000,
    allowWet: true,
  })) : { ok: false, message: "relocate goto budget spent" };
  const end = bot?.entity?.position;
  const shifted = start && end ? Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z) : 0;
  if (!moved?.ok || (shifted < 1 && !target.blind)) {
    const nearby = await relocateCraftNeighbor(bot, ctx, feet, why);
    if (nearby?.ok) return nearby;
    return { ok: false, message: moved?.message || (moved?.ok ? "relocate produced no movement" : "relocate move failed"), target };
  }
  return {
    ok: true,
    target,
    shifted,
    message: `${why} — relocate-for-craft ${Math.max(1, Math.round(shifted))}m toward ${target.x},${target.y},${target.z}`,
  };
}

async function placeUtilityBlock(bot, ctx, itemName, { niche = false, digOptions = null } = {}) {
  const candidates = supportedCraftPlacementCandidates(bot);
  let result = await tryPlaceSupportedBlock(bot, ctx, itemName, candidates);
  let nicheTarget = null;
  if (!result.ok && niche) {
    nicheTarget = await digCraftTableNiche(bot, ctx, digOptions);
    if (nicheTarget) result = await tryPlaceSupportedBlock(bot, ctx, itemName, [nicheTarget], 1);
  }
  if (!result.ok && result.attempts === 0) {
    const memory = craftPlacementMemory(bot, ctx);
    if (!findCraftRelocationCell(bot, memory)) {
      const wetCandidates = supportedCraftPlacementCandidates(bot, { includeWater: true }).filter((target) => target.wet);
      if (wetCandidates.length) result = await tryPlaceSupportedBlock(bot, ctx, itemName, wetCandidates, 1);
    }
  }
  if (!result.ok && result.attempts === 0) {
    const placed = await runEquipmentAction(bot, ctx, { type: "place", item: itemName, face: "top" });
    result.attempts = 1;
    result.message = placed?.message || result.message;
    if (placed?.ok) {
      const confirmed = await confirmPlacedBlock(bot, itemName, null);
      if (confirmed) return { ok: true, block: confirmed, attempts: result.attempts, message: placed.message };
      result.message = `${itemName} placement was not confirmed in the world`;
    }
  }
  return {
    ...result,
    candidateCount: candidates.length,
    environmentBlocked: candidates.length === 0 && !nicheTarget,
  };
}


function craftTableKey(pos) {
  return pos ? `${Math.floor(Number(pos.x))},${Math.floor(Number(pos.y))},${Math.floor(Number(pos.z))}` : null;
}

function badCraftTables(bot) {
  if (!(bot._badTables instanceof Set)) bot._badTables = new Set();
  return bot._badTables;
}

function findWorldCraftingTable(bot, maxDistance = 16) {
  const bad = badCraftTables(bot);
  const matcher = (block) =>
    block?.name === "crafting_table" &&
    !(block.position && bad.has(craftTableKey(block.position)));
  try {
    if (typeof bot?.findBlock === "function") return bot.findBlock({ matching: matcher, maxDistance }) || null;
  } catch {
    /* fall through to the generic scan */
  }
  const found = findPlacedBlock(bot, /^crafting_table$/, maxDistance);
  return found?.position && bad.has(craftTableKey(found.position)) ? null : found;
}

async function ensureCraftingTable(bot, ctx, digOptions = null) {
  let table = findWorldCraftingTable(bot, 16);
  if (table?.position) {
    table = blockAtPosition(bot, table.position) || table;
    if (blockCenterDistance(bot, table) > 3) {
      const approached = await withoutPathDigging(bot, () =>
        runEquipmentAction(bot, ctx, {
          type: "goto",
          x: table.position.x + 0.5,
          y: table.position.y,
          z: table.position.z + 0.5,
          range: 2,
          timeoutMs: 9000,
          allowWet: true,
        })
      );
      const close = findWorldCraftingTable(bot, 4);
      if (close?.position) table = blockAtPosition(bot, close.position) || close;
      if ((!approached?.ok || blockCenterDistance(bot, table) > 3.2) && approached?.ok === false) {
        badCraftTables(bot).add(craftTableKey(table.position));
      }
    }
    if (blockCenterDistance(bot, table) <= 3.2) return { ok: true, block: table, placed: false };
  }

  let tableCarried = countExact(bot, "crafting_table") > 0;
  if (!tableCarried) {
    if (countInventoryRegex(bot, /_planks$/) < 4) {
      const plankName = plankCraftFromLog(bot);
      if (!plankName) return { ok: false, reason: "crafting-table-missing", message: "need planks for crafting_table" };
      const needed = Math.max(1, 4 - countInventoryRegex(bot, /_planks$/));
      const planks = await runEquipmentAction(bot, ctx, { type: "craft", item: plankName, count: needed });
      if (!planks?.ok) return { ok: false, reason: "crafting-table-missing", message: planks?.message || "plank craft failed" };
    }
    if (countInventoryRegex(bot, /_planks$/) >= 4) {
      const tableCraft = await runEquipmentAction(bot, ctx, { type: "craft", item: "crafting_table", count: 1 });
      if (!tableCraft?.ok) return { ok: false, reason: "crafting-table-missing", message: tableCraft?.message || "crafting_table craft failed" };
      tableCarried = true;
    }
  }
  if (!tableCarried) return { ok: false, reason: "crafting-table-missing", message: "no crafting_table in inventory" };

  const memory = craftPlacementMemory(bot, ctx);
  const feetKey = craftPosKey(bot?.entity?.position);
  const placed = await placeUtilityBlock(bot, ctx, "crafting_table", { niche: true, digOptions });
  if (placed.ok) {
    delete memory.failures[feetKey];
    return { ok: true, block: placed.block, placed: true };
  }

  const environmentalRefusals = placed.environmentBlocked ? 2 : 0;
  const refusals = Math.max(placed.attempts || 0, environmentalRefusals, 1);
  memory.failures[feetKey] = (memory.failures[feetKey] || 0) + refusals;
  if (memory.failures[feetKey] >= 2) {
    const relocated = await relocateForCraft(bot, ctx, memory, `crafting_table placement failed (${placed.message || "no solid support"})`);
    if (relocated.ok) {
      delete memory.failures[feetKey];
      return { ok: false, reason: "relocate-for-craft", message: relocated.message, relocated: true, target: relocated.target };
    }
    return {
      ok: false,
      reason: "crafting-table-place-failed",
      message: `${placed.message || "crafting_table placement failed"}; relocate failed: ${relocated.message || "no route"}`,
    };
  }
  return { ok: false, reason: "crafting-table-place-failed", message: placed.message || "crafting_table placement failed" };
}

function craftRecipeFits(bot, recipe, repetitions = 1) {
  if (typeof bot?.inventory?.count !== "function") return true;
  const n = Math.max(1, Number(repetitions) || 1);
  const need = {};
  const add = (ing) => {
    if (ing && ing.id != null && ing.id !== -1) need[ing.id] = (need[ing.id] || 0) + 1;
  };
  if (recipe?.inShape) recipe.inShape.forEach((row) => row.forEach(add));
  if (recipe?.ingredients) recipe.ingredients.forEach(add);
  return Object.entries(need).every(([id, count]) => bot.inventory.count(+id, null) >= count * n);
}

function boundedCraftPromise(promise, timeoutMs, message) {
  const wrapped = Promise.resolve(promise);
  wrapped.catch(() => {});
  let timer = null;
  return Promise.race([
    wrapped,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

// A table craft moves its result out of slot 0 while the table window is
// still open, so bot.inventory can stay stale until the next full resend.
// Run 20261212_060921 declared "craft stone_pickaxe did not increase
// inventory" at 06:16:32 and the retry crafted it 3s later from the same bag.
// Reopen the table on the same block to force that resend before deciding.
async function resyncCraftingTable(bot, table) {
  if (!table?.position || typeof bot?.openBlock !== "function") return;
  let win = null;
  try {
    if (bot.currentWindow && bot.currentWindow !== bot.inventory) {
      try {
        bot.closeWindow(bot.currentWindow);
      } catch {
        /* already closed */
      }
    }
    win = await boundedCraftPromise(bot.openBlock(table), 6000, "craft resync open timeout");
    if (win && typeof bot._syncWindow === "function") {
      await boundedCraftPromise(bot._syncWindow(win), 5000, "craft resync timeout").catch(() => {});
    }
    await sleep(150);
  } catch {
    /* the inventory poll below still reads whatever the server sent */
  } finally {
    try {
      if (win && win !== bot.inventory) bot.closeWindow(win);
    } catch {
      /* window may be gone with the socket */
    }
  }
}

// m2k2 #4: Paper can deliver the crafted slot 100-400ms after bot.craft
// resolves. Wait a bounded 600ms and leave the instant the count grows; the
// longer 300ms+resync path below remains the fallback for a lost update.
const CRAFT_SLOT_WAIT_MS = 600;
const CRAFT_SLOT_POLL_MS = 40;
export async function awaitCraftSlotGain(bot, itemName, before, timeoutMs = CRAFT_SLOT_WAIT_MS) {
  const until = Date.now() + Math.max(CRAFT_SLOT_POLL_MS, Number(timeoutMs) || CRAFT_SLOT_WAIT_MS);
  while (true) {
    const after = countExact(bot, itemName);
    if (after > before) return after - before;
    if (Date.now() >= until) return 0;
    await sleep(CRAFT_SLOT_POLL_MS);
  }
}

async function craftAtConfirmedTable(bot, ctx, itemName, countNeeded, tableBlock) {
  const table = tableBlock?.position ? blockAtPosition(bot, tableBlock.position) || tableBlock : null;
  const item = ctx.mcData?.itemsByName?.[itemName];
  if (!table || !item || typeof bot.recipesFor !== "function" || typeof bot.craft !== "function") {
    return await runEquipmentAction(bot, ctx, { type: "craft", item: itemName, count: countNeeded });
  }
  // m2c: minResultCount=1 so a batch request (two stone picks) still finds
  // the one-output recipe; repetitions use the full countNeeded.
  const recipes = bot.recipesFor(item.id, null, 1, table) || [];
  if (!recipes.length) return { ok: false, message: `no craftable recipe for ${itemName} at confirmed crafting_table` };
  const options = recipes.map((candidate) => {
    const outputPerCraft = Math.max(1, Number(candidate?.result?.count) || 1);
    return { candidate, repetitions: Math.max(1, Math.ceil(countNeeded / outputPerCraft)) };
  });
  const chosen = options.find(({ candidate, repetitions }) => craftRecipeFits(bot, candidate, repetitions)) || options[0];
  const recipe = chosen.candidate;
  const repetitions = chosen.repetitions;
  const attempt = async () => {
    const before = countExact(bot, itemName);
    try {
      await controlled(ctx.control, ctx.token, async () => {
        await boundedCraftPromise(bot.craft(recipe, repetitions, table), 15000, `craft ${itemName} timeout`);
      });
    } catch (err) {
      return { error: err?.message || String(err), before, after: before };
    }
    // Exit on the first real slot delta; only a missing update pays the longer
    // resync path.
    const immediateGain = await awaitCraftSlotGain(bot, itemName, before);
    if (immediateGain > 0) return { before, after: before + immediateGain };
    // Let the final click settle, then force the server-authoritative resend
    // before the verdict; the old 15x100ms poll never recovered a lost slot.
    await sleep(300);
    await resyncCraftingTable(bot, table);
    let after = countExact(bot, itemName);
    for (let i = 0; i < 14 && after <= before; i += 1) {
      await sleep(150);
      after = countExact(bot, itemName);
    }
    return { before, after };
  };
  let result = await attempt();
  if (!result.error && result.after <= result.before) {
    // One fresh-window retry: a result swallowed by a stale updateSlot
    // listener (the actions.js desync chain) must not become a hard failure.
    await sleep(250);
    await resyncCraftingTable(bot, table);
    result = await attempt();
  }
  if (result.error) return { ok: false, message: result.error };
  if (result.after <= result.before) return { ok: false, message: `craft ${itemName} did not increase inventory at confirmed crafting_table` };
  return { ok: true, message: `crafted ${itemName}: +${result.after - result.before} (have ${result.after})` };
}

// A bench we placed ourselves must come back to the bag: the shaft otherwise
// keeps one table per 3x3 craft and the Nether entry has none.
async function reclaimCraftingTable(bot, ctx, tableBlock) {
  const pos = tableBlock?.position;
  if (!pos) return false;
  const block = blockAt(bot, pos.x, pos.y, pos.z);
  if (normalizeName(block?.name) !== "crafting_table") return false;
  const before = countExact(bot, "crafting_table");
  // m2a: a niche table is up to 3.2m away while item pickup is ~1.4m. Digging
  // from there let the drop despawn (Run #7 lost three of four benches and
  // re-crafted each from four planks). Step onto the bench cell first.
  const me = bot?.entity?.position;
  if (me && Math.hypot(me.x - (pos.x + 0.5), me.y - (pos.y + 0.5), me.z - (pos.z + 0.5)) > 1.4) {
    await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, {
        type: "goto",
        x: pos.x + 0.5,
        y: pos.y,
        z: pos.z + 0.5,
        range: 0.8,
        timeoutMs: 3000,
        allowWet: true,
      })
    );
  }
  const dug = await runEquipmentAction(bot, ctx, { type: "dig", x: pos.x, y: pos.y, z: pos.z, timeoutMs: 9000 });
  if (!dug?.ok) return false;
  // Paper spawns the drop a tick or more after the dig promise resolves; the
  // old immediate count read declared the table lost and re-crafted it.
  for (let i = 0; i < 10; i += 1) {
    if (countExact(bot, "crafting_table") > before) return true;
    await sleep(120);
  }
  return false;
}

export async function craftEquipmentItem(bot, ctx, itemName, countNeeded = 1, digOptions = null) {
  const first = await runEquipmentAction(bot, ctx, { type: "craft", item: itemName, count: countNeeded });
  if (first?.ok) return first;
  const tableReady = await ensureCraftingTable(bot, ctx, digOptions).catch((err) => ({ ok: false, message: err?.message || String(err) }));
  if (!tableReady?.ok) {
    if (tableReady?.reason === "relocate-for-craft") return { ok: false, ...tableReady };
    return {
      ok: false,
      reason: tableReady?.reason || "crafting-table-unavailable",
      message: tableReady?.message || first?.message || "crafting_table unavailable",
    };
  }
  const crafted = await craftAtConfirmedTable(bot, ctx, itemName, countNeeded, tableReady.block);
  if (crafted?.ok) {
    const reclaimed = tableReady.placed === true && (await reclaimCraftingTable(bot, ctx, tableReady.block));
    return reclaimed ? { ...crafted, message: `${crafted.message}; crafting_table reclaimed` } : crafted;
  }
  return { ...crafted, message: crafted?.message || first?.message || "craft failed" };
}

function relocateCraftStage(crafted) {
  if (crafted?.reason !== "relocate-for-craft" || crafted?.relocated !== true) return null;
  return acted(crafted.message || "relocated for 3x3 craft", { phase: "nether_prep", reason: "relocate-for-craft" });
}

function cobbleCount(snapshot, bot) {
  return countAny(snapshot, bot, COBBLE_INPUTS);
}

async function ensureFurnace(bot, ctx) {
  const existing = findPlacedBlock(bot, FURNACE_BLOCK_RE, 24);
  if (existing) return { ok: true, block: existing, placed: false, crafted: false };
  let furnaceCarried = countExact(bot, "furnace") > 0;
  let craftedNow = false;
  if (!furnaceCarried) {
    if (cobbleCount(ctx.snapshot, bot) < 8) {
      return { ok: false, reason: "cobble-shortage", message: "need 8 cobblestone for furnace" };
    }
    const crafted = await craftEquipmentItem(bot, ctx, "furnace", 1);
    if (!crafted?.ok) {
      return {
        ok: false,
        reason: crafted?.reason || "furnace-craft-failed",
        message: crafted?.message || "furnace craft failed",
        relocated: crafted?.relocated === true,
      };
    }
    furnaceCarried = true;
    craftedNow = true;
  }
  if (!furnaceCarried) {
    return { ok: false, reason: "furnace-missing", message: "furnace did not enter inventory" };
  }
  const placed = await placeUtilityBlock(bot, ctx, "furnace");
  if (!placed?.ok) {
    const memory = craftPlacementMemory(bot, ctx);
    const feetKey = craftPosKey(bot?.entity?.position);
    const environmentalRefusals = placed.environmentBlocked ? 2 : 0;
    memory.failures[feetKey] = (memory.failures[feetKey] || 0) + Math.max(placed.attempts || 0, environmentalRefusals, 1);
    if (memory.failures[feetKey] >= 2) {
      const relocated = await relocateForCraft(bot, ctx, memory, `furnace placement failed (${placed.message || "no solid support"})`);
      if (relocated.ok) {
        delete memory.failures[feetKey];
        return { ok: false, reason: "relocate-for-craft", message: relocated.message, relocated: true, target: relocated.target };
      }
    }
    return { ok: false, reason: "furnace-place-failed", message: placed?.message || "furnace placement failed" };
  }
  const block = placed.block || findPlacedBlock(bot, FURNACE_BLOCK_RE, 10);
  if (block?.position && ctx.state && typeof ctx.state === "object") {
    ctx.state._plannerTemporaryFurnace = { x: block.position.x, y: block.position.y, z: block.position.z };
  }
  return { ok: true, block, placed: true, crafted: craftedNow };
}

function rawIronInput(snapshot, bot) {
  let total = 0;
  let best = null;
  for (const name of RAW_IRON_INPUTS) {
    const n = count(snapshot, bot, name);
    total += n;
    if (n > 0 && n > (best?.count || 0)) best = { name, count: n };
  }
  return { ...(best || { name: "raw_iron", count: 0 }), total };
}

// Iron must never be smelted on the expedition's structural wood: logs, planks,
// sticks and buckets are the surface/portal supply, not fuel. Only coal and
// charcoal are allowed, so a missing fuel beat gathers coal instead of quietly
// eating the crafting table's last log.
export function directIronFuel(bot, ctx) {
  const items = carriedItems(bot)
    .filter((item) => /^(coal|charcoal)$/.test(normalizeName(item?.name)))
    .map((item) => ({ ...item }));
  return ironFuelPick(items, { planks: 0, sticks: 0 });
}

// m2k8: #18I lost 19 minutes between the two batches to coal-ore-unreachable
// while 6 raw iron waited in the bag. Coal/charcoal still wins, but with no
// coal at all a planks batch may run as long as it leaves the 4-plank
// expedition reserve (one log) untouched for the portal supply.
function woodFuelPool(bot) {
  const planks = [];
  const logs = [];
  for (const item of inventoryItems(bot)) {
    const name = normalizeName(item?.name);
    if (/_planks$/.test(name)) planks.push({ ...item, name });
    else if (/(?:_log|_wood)$/.test(name)) logs.push({ ...item, name });
  }
  const plankCount = planks.reduce((sum, entry) => sum + (Number(entry.count) || 0), 0);
  const logCount = logs.reduce((sum, entry) => sum + (Number(entry.count) || 0), 0);
  return { planks, logs, plankCount, logCount, woodEquiv: plankCount + logCount * 4 };
}

function planksFuelPlan(bot, batch) {
  const smelts = Math.max(1, Math.floor(Number(batch) || 0));
  const need = Math.ceil(smelts / SMELT_PLANKS_CAPACITY - 1e-9);
  const pool = woodFuelPool(bot);
  if (pool.woodEquiv - need < SMELT_WOOD_RESERVE_PLANKS) return null;
  const perName = new Map();
  for (const entry of pool.planks) perName.set(entry.name, (perName.get(entry.name) || 0) + (Number(entry.count) || 0));
  for (const entry of pool.logs) {
    const plank = entry.name.replace(/_(log|wood)$/, "_planks");
    perName.set(plank, (perName.get(plank) || 0) + 4 * (Number(entry.count) || 0));
  }
  // smeltItems burns the FIRST stack of the chosen name, so the plan may only
  // pick a name whose single stack really covers the batch (like ironFuelPick).
  for (const [name, total] of perName) {
    if (total < need) continue;
    const carried = pool.planks
      .filter((entry) => entry.name === name)
      .reduce((sum, entry) => sum + (Number(entry.count) || 0), 0);
    const matchingLogs = pool.logs
      .filter((entry) => entry.name.replace(/_(log|wood)$/, "_planks") === name)
      .reduce((sum, entry) => sum + (Number(entry.count) || 0), 0);
    const missing = need - carried;
    const craftReps = missing > 0 ? Math.ceil(missing / 4) : 0;
    if (craftReps > matchingLogs) continue;
    return { name, need, craftReps, reserveAfter: pool.woodEquiv - need };
  }
  return null;
}

function woodFuelFallback(bot, ctx, plan) {
  if (!plan || plan.coalsInBag > 0 || plan.minStart < 1) return false;
  const input = rawIronInput(ctx?.snapshot, bot);
  if (input.total < plan.minStart) return false;
  const batch = turboSmeltTarget(bot, input.count, plan.rawNeeded) || Math.max(1, Math.min(input.count, plan.rawNeeded, IRON_SMELT_BATCH_MAX));
  return !!planksFuelPlan(bot, batch);
}

function oreOpenFaces(bot, block) {
  const p = block?.position;
  if (!p) return 0;
  let air = 0;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    if (isAirBlock(blockAt(bot, p.x + dx, p.y + dy, p.z + dz))) air += 1;
  }
  return air;
}

function oreExposedOrClose(bot, block) {
  const p = block?.position;
  if (!p) return false;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
    if (isAirBlock(blockAt(bot, p.x + dx, p.y + dy, p.z + dz))) return true;
  }
  const me = bot?.entity?.position;
  if (!me) return false;
  const distance = Math.hypot(p.x + 0.5 - me.x, p.y + 0.5 - me.y, p.z + 0.5 - me.z);
  return distance <= 6.5;
}

function validSafeOre(bot, re, block) {
  return !!block?.position && re.test(normalizeName(block?.name)) && safeOreCell(bot, block) && oreExposedOrClose(bot, block);
}

function unreachableIronOreMemory(state) {
  const holder = state && typeof state === "object" ? state : {};
  holder.memory = holder.memory && typeof holder.memory === "object" ? holder.memory : {};
  const existing = holder.memory.unreachableIronOres;
  const memory = existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {};
  holder.memory.unreachableIronOres = memory;
  return memory;
}

function pruneUnreachableIronOres(memory, now = Date.now()) {
  for (const key of Object.keys(memory)) {
    if (!(Number(memory[key]) > now)) delete memory[key];
  }
  return memory;
}

function ironOreBlacklisted(memory, position) {
  const key = caveTargetKey(position);
  if (!key || !memory) return false;
  const until = Number(memory[key]) || 0;
  if (until > Date.now()) return true;
  if (key in memory) delete memory[key];
  return false;
}

function oreFailBanMemory(bot, state = null) {
  if (state && typeof state === "object") {
    let memory = state._oreFailBan;
    if (!memory || typeof memory !== "object" || Array.isArray(memory)) {
      memory = {};
      state._oreFailBan = memory;
    }
    return memory;
  }
  const holder = bot && typeof bot === "object" ? bot : null;
  let memory = holder?._oreFailBan;
  if (!memory || typeof memory !== "object" || Array.isArray(memory)) {
    memory = {};
    if (holder) holder._oreFailBan = memory;
  }
  return memory;
}

function pruneOreFailBan(memory, now = Date.now()) {
  for (const key of Object.keys(memory)) {
    if (!(Number(memory[key]) > now)) delete memory[key];
  }
  return memory;
}

function oreFailBanned(bot, state, position) {
  const key = caveTargetKey(position);
  if (!key) return false;
  const memory = state && typeof state === "object" ? state._oreFailBan : bot?._oreFailBan;
  if (!memory || typeof memory !== "object") return false;
  const until = Number(memory[key]) || 0;
  if (until > Date.now()) return true;
  if (key in memory) delete memory[key];
  return false;
}

function banOreFailCell(bot, state, position) {
  const key = caveTargetKey(position);
  if (!key) return false;
  const memory = oreFailBanMemory(bot, state);
  const now = Date.now();
  memory[key] = now + ORE_FAIL_BAN_TTL_MS;
  pruneOreFailBan(memory, now);
  const keys = Object.keys(memory);
  if (keys.length > ORE_FAIL_BAN_MAX) {
    keys.sort((a, b) => (Number(memory[a]) || 0) - (Number(memory[b]) || 0));
    for (const stale of keys.slice(0, keys.length - ORE_FAIL_BAN_MAX)) delete memory[stale];
  }
  return true;
}

function oreRouteBan(state) { const b = state && typeof state === "object" ? state._oreRouteBan : null; if (!b) return null; if (Number(b.until) > Date.now()) return b; delete state._oreRouteBan; return null; }
function oreRouteBanned(state, pos) { const b = oreRouteBan(state); return !!(b && pos && Math.hypot(Number(pos.x) - b.x, Number(pos.z) - b.z) <= b.radius && Math.abs(Number(pos.y) - b.y) <= b.radius); }
function noteOreRouteFailure(state, pos) { if (!state || typeof state !== "object" || !pos) return null; const now = Date.now(), x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z)); let f = state._oreRouteFail;
if (!f || now - (Number(f.at) || 0) > ORE_ROUTE_FAIL_TTL_MS || Math.hypot(x - f.x, z - f.z) > ORE_ROUTE_FAIL_RADIUS) f = state._oreRouteFail = { x, y, z, n: 0, at: now };
f.n = (Number(f.n) || 0) + 1; f.at = now; f.x = x; f.y = y; f.z = z;
if (f.n < ORE_ROUTE_FAIL_LIMIT) return null; state._oreRouteFail = null;
return (state._oreRouteBan = { x, y, z, radius: ORE_ROUTE_FAIL_RADIUS, until: now + ORE_ROUTE_FAIL_TTL_MS }); }
function clearOreRouteFailure(state) { if (state && typeof state === "object") state._oreRouteFail = null; }

function collectOreVeinCells(bot, ore, re = IRON_ORE_RE, radius = IRON_ORE_BLACKLIST_RADIUS) {
  const origin = {
    x: Math.floor(Number(ore?.position?.x)),
    y: Math.floor(Number(ore?.position?.y)),
    z: Math.floor(Number(ore?.position?.z)),
  };
  if (![origin.x, origin.y, origin.z].every(Number.isFinite)) return [];
  const originKey = caveTargetKey(origin);
  const seen = new Set([originKey]);
  // m1u: the failing cell is usually already air — a beat that broke its block
  // and then lost the drop bans a dug hole, and the old seed saw no ore at the
  // origin and returned nothing, so the rest of the vein stayed selectable.
  // Seed the 26 neighbours too, so the whole live vein inside the radius is
  // booked either way.
  const queue = [{ ...origin }];
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        if (!dx && !dy && !dz) continue;
        const next = { x: origin.x + dx, y: origin.y + dy, z: origin.z + dz };
        const key = caveTargetKey(next);
        if (!key || seen.has(key)) continue;
        const block = blockAt(bot, next.x, next.y, next.z);
        if (!block || !re.test(normalizeName(block.name))) continue;
        seen.add(key);
        queue.push(next);
      }
    }
  }
  const cells = [];
  while (queue.length && cells.length < IRON_ORE_BLACKLIST_MAX) {
    const cur = queue.shift();
    if (Math.hypot(cur.x - origin.x, cur.y - origin.y, cur.z - origin.z) > radius + 0.001) continue;
    const block = blockAt(bot, cur.x, cur.y, cur.z);
    if (!block || !re.test(normalizeName(block.name))) continue;
    cells.push({ x: cur.x, y: cur.y, z: cur.z });
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          if (!dx && !dy && !dz) continue;
          const next = { x: cur.x + dx, y: cur.y + dy, z: cur.z + dz };
          if (Math.hypot(next.x - origin.x, next.y - origin.y, next.z - origin.z) > radius + 0.001) continue;
          const key = caveTargetKey(next);
          if (!key || seen.has(key)) continue;
          const neighbor = blockAt(bot, next.x, next.y, next.z);
          if (!neighbor || !re.test(normalizeName(neighbor.name))) continue;
          seen.add(key);
          queue.push(next);
        }
      }
    }
  }
  return cells;
}

function blacklistOreVein(bot, state, ore, re = IRON_ORE_RE) {
  const memory = unreachableIronOreMemory(state);
  const now = Date.now();
  const cells = collectOreVeinCells(bot, ore, re);
  if (!cells.length && caveTargetKey(ore?.position)) {
    cells.push({ x: Math.floor(Number(ore.position.x)), y: Math.floor(Number(ore.position.y)), z: Math.floor(Number(ore.position.z)) });
  }
  const until = now + IRON_ORE_BLACKLIST_TTL_MS;
  for (const cell of cells) {
    const key = caveTargetKey(cell);
    if (key) memory[key] = until;
  }
  pruneUnreachableIronOres(memory, now);
  const keys = Object.keys(memory);
  if (keys.length > IRON_ORE_BLACKLIST_MAX) {
    keys.sort((a, b) => (Number(memory[a]) || 0) - (Number(memory[b]) || 0));
    for (const key of keys.slice(0, keys.length - IRON_ORE_BLACKLIST_MAX)) delete memory[key];
  }
  return cells.length;
}

function blacklistIronOreVein(bot, state, ore) {
  return blacklistOreVein(bot, state, ore, IRON_ORE_RE);
}

// Far ore below Y=10 sits in the dark cave shelves the night descent falls
// through (run 180726 mined at Y=2 over a 25-block shaft and died to fall
// damage). Keep deep ore local; distant scans belong in the Y>=12 work band
// with a small vertical step from the bot.
function ironOreDepthOk(bot, block) {
  const p = block?.position;
  const me = bot?.entity?.position;
  if (!p || !me) return false;
  const distance = Math.hypot(Number(p.x) + 0.5 - Number(me.x), Number(p.y) + 0.5 - Number(me.y), Number(p.z) + 0.5 - Number(me.z));
  return Number(p.y) >= 10 || distance <= 5;
}

function ironOreChoiceScore(bot, block) {
  const p = block.position;
  const me = bot.entity.position;
  const distance = Math.hypot(Number(p.x) + 0.5 - Number(me.x), Number(p.y) + 0.5 - Number(me.y), Number(p.z) + 0.5 - Number(me.z));
  const dy = Math.abs(Number(p.y) + 0.5 - Number(me.y));
  let score = distance;
  if (Number(p.y) >= 12 && dy <= 6) score -= 2.5;
  else if (Number(p.y) < 12) score += 4;
  if (dy > 6) score += 4;
  // m2c: distance alone sent run #9 into sealed pockets three blocks away
  // (0/6 air, |dy| >= 3) instead of ore already open in the tunnel. An air
  // face is a straight cut; a deeply sealed pocket means a blind approach.
  const air = oreOpenFaces(bot, block);
  score -= Math.min(3, air) * 0.5;
  if (air === 0 && dy >= 3) score += 6;
  // m2f: an ore that sits in or beside water is a 5x dig and a drifting drop.
  // Prefer dry veins; a wet one stays selectable as the last resort.
  if (oreWet(bot, block)) score += 8;
  return score;
}

export function findSafeIronOre(bot, maxDistance = 32, state = null) {
  const memory = state ? pruneUnreachableIronOres(unreachableIronOreMemory(state)) : null;
  const seen = new Set();
  const candidates = [];
  // Position-independent: mineflayer@4.39.0 also probes the palette with
  // `Block.fromStateId(stateId, 0)` (position null). Any coordinate test here
  // makes the section prefilter return false and hides every ore in it.
  const matching = (block) => IRON_ORE_RE.test(normalizeName(block?.name));
  // m2k #5: blacklist + lava faces + depth run inside the search, so the
  // count of 32 is spent on usable cells and 32 banned coords can never hide
  // the 33rd available block. Reachability (the expensive part) is checked on
  // the ranked finalists only.
  const accept = (hit) => {
    if (!hit?.position) return false;
    if (memory && ironOreBlacklisted(memory, hit.position)) return false;
    if (oreFailBanned(bot, state, hit.position)) return false;
    if (oreRouteBanned(state, hit.position)) return false;
    if (!oreHeightSelectable(bot, hit)) return false;
    if (!validSafeOre(bot, IRON_ORE_RE, hit)) return false;
    return ironOreDepthOk(bot, hit);
  };
  const collect = (entries) => {
    for (const entry of entries || []) {
      // findBlocks returns Vec3 coordinates; findBlock returns a Block whose
      // coordinates live under .position. Re-read coordinates as live blocks,
      // but keep a position-carrying ore Block when blockAt is a coarser
      // double: a palette probe (no position) never takes this path.
      const p = entry?.position || entry;
      const live = p ? blockAt(bot, p.x, p.y, p.z) : null;
      const hit = live?.position && IRON_ORE_RE.test(normalizeName(live.name)) ? live : entry?.position ? entry : live;
      if (!hit?.position) continue;
      const key = caveTargetKey(hit.position);
      if (!key || seen.has(key)) continue;
      if (!accept(hit)) continue;
      seen.add(key);
      candidates.push(hit);
    }
  };
  try {
    if (typeof bot?.findBlocks === "function") {
      collect(bot.findBlocks({ matching, maxDistance, count: 32, useExtraInfo: accept }));
    }
  } catch {
  }
  if (!candidates.length && typeof bot?.findBlock === "function") {
    try {
      collect([bot.findBlock({ matching, maxDistance, useExtraInfo: accept })]);
    } catch {
      return null;
    }
  }
  if (!candidates.length) return null;
  // m2b7: direct/reachable-stand ore first, then carveable short-approach ore.
  const drySet = dryReachCells(bot);
  const usable = candidates.filter((candidate) => oreAccessible(bot, candidate, drySet));
  if (!usable.length) return null;
  const rank = (candidate) => (cellCenterDistance(bot, candidate.position) <= MINE_REACH ? 0 : 1);
  usable.sort((a, b) => rank(a) - rank(b) || ironOreChoiceScore(bot, a) - ironOreChoiceScore(bot, b));
  return usable[0];
}

function findIronOreVein(bot, ore, radius = IRON_VEIN_RADIUS, limit = IRON_VEIN_MAX_BLOCKS, state = null) {
  const origin = {
    x: Math.floor(Number(ore?.position?.x)),
    y: Math.floor(Number(ore?.position?.y)),
    z: Math.floor(Number(ore?.position?.z)),
  };
  if (![origin.x, origin.y, origin.z].every(Number.isFinite)) return [];
  const originKey = caveTargetKey(origin);
  const seen = new Set([originKey]);
  const queue = [{ ...origin }];
  const vein = [];
  while (queue.length && vein.length < limit) {
    const cur = queue.shift();
    if (Math.hypot(cur.x - origin.x, cur.y - origin.y, cur.z - origin.z) > radius + 0.001) continue;
    const block = blockAt(bot, cur.x, cur.y, cur.z);
    if (!block || !IRON_ORE_RE.test(normalizeName(block.name))) continue;
    if (safeOreCell(bot, block) && !oreFailBanned(bot, state, cur)) vein.push(block);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          if (!dx && !dy && !dz) continue;
          const next = { x: cur.x + dx, y: cur.y + dy, z: cur.z + dz };
          if (Math.hypot(next.x - origin.x, next.y - origin.y, next.z - origin.z) > radius + 0.001) continue;
          const key = caveTargetKey(next);
          if (!key || seen.has(key)) continue;
          const neighbor = blockAt(bot, next.x, next.y, next.z);
          if (!neighbor || !IRON_ORE_RE.test(normalizeName(neighbor.name))) continue;
          seen.add(key);
          queue.push(next);
        }
      }
    }
  }
  return vein;
}

// m2k7: a live item entity is enough to claim a drop even before Paper fills in
// getDroppedItem; an `object` entity only counts when the metadata names the
// item, so a boat/minecart in the tunnel is never walked to as raw iron.
function liveDropEntityItem(entity) {
  if (!entity || entity.isValid === false) return { item: false, name: null };
  let dropped = null;
  try {
    dropped = typeof entity.getDroppedItem === "function" ? entity.getDroppedItem() : null;
  } catch {
    return { item: false, name: null };
  }
  const entityName = normalizeName(entity.name || entity.displayName);
  const typeName = normalizeName(entity.type);
  const namedItem = entityName === "item" || typeName === "item";
  // getDroppedItem itself is proof of an item entity (real mineflayer, and the
  // action-double drops used by the existing planner contracts); name/type are
  // only needed when Paper has not sent the item metadata yet.
  if (!namedItem && !dropped) return { item: false, name: null };
  return { item: true, name: normalizeName(dropped?.name) || null };
}

// m2k7: the #18H veins were cut from one stand while their drops sat in other
// 1x1 cells, so a single broken-cell scan missed every one. Origins are now the
// whole dug vein (or any cell list) and every live drop within six metres of any
// of them is a target.
function dropTargetsNear(bot, origin, itemRe, maxDistance = IRON_DROP_VACUUM_RADIUS) {
  const me = bot?.entity?.position;
  const cells = (Array.isArray(origin) ? origin : [origin]).filter((cell) => cell && [cell.x, cell.y, cell.z].every((v) => Number.isFinite(Number(v))));
  if (!cells.length) return [];
  const out = [];
  const seen = new Set();
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity || entity === bot?.entity || entity.isValid === false) continue;
    const { item, name } = liveDropEntityItem(entity);
    if (!item) continue;
    if (name && !itemRe.test(name)) continue;
    const pos = flooredEntityPosition(entity.position);
    if (!pos) continue;
    const near = cells.some((cell) =>
      Math.hypot(pos.x - Math.floor(Number(cell.x)), pos.y - Math.floor(Number(cell.y)), pos.z - Math.floor(Number(cell.z))) <= maxDistance
    );
    if (!near) continue;
    const key = caveTargetKey(pos);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const distance = me ? Math.hypot(pos.x - me.x, pos.y - me.y, pos.z - me.z) : 0;
    out.push({ ...pos, distance });
  }
  return out.sort((a, b) => a.distance - b.distance).slice(0, IRON_VEIN_MAX_BLOCKS);
}

function dropTargets(bot, origin, itemRe, maxDistance = IRON_DROP_VACUUM_RADIUS) {
  return dropTargetsNear(bot, origin, itemRe, maxDistance);
}

// m2k7: a drop cell is only walkable after its 1x1 alcove ceiling is opened.
// The head must be ordinary safe rock, all six neighbours loaded and dry, and
// no gravity block/falling entity above it. Anything else stays untouched.
function dropAlcovePlan(bot, cell) {
  const target = { x: Math.floor(Number(cell?.x)), y: Math.floor(Number(cell?.y)), z: Math.floor(Number(cell?.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return null;
  if (digStandCellOpen(bot, target)) return { ready: true, cell: target };
  const foot = blockAt(bot, target.x, target.y, target.z);
  const head = blockAt(bot, target.x, target.y + 1, target.z);
  const floor = blockAt(bot, target.x, target.y - 1, target.z);
  if (!foot || !head || !floor) return null;
  if (foot.boundingBox === "block" || PROBE_UNSAFE_RE.test(normalizeName(foot.name))) return null;
  if (floor.boundingBox !== "block" || PROBE_UNSAFE_RE.test(normalizeName(floor.name))) return null;
  if (!isAirBlock(head)) {
    if (head.boundingBox !== "block") return null;
    const name = normalizeName(head.name);
    if (!SAFE_DIG_BLOCKER_RE.test(name)) return null;
    if (isGravityBlock(head)) return null;
    if (hasGravityOverhead(bot, target.x, target.y + 1, target.z, 2)) return null;
    if (blockerNeighbourHazard(bot, head)) return null;
    const headCell = { x: target.x, y: target.y + 1, z: target.z };
    if (cellCenterDistance(bot, headCell) > MINE_REACH) return null;
    return { ready: false, cell: target, headCell, headBlock: head };
  }
  return null;
}

function dropStandCandidates(bot, drop) {
  const out = [];
  const center = { x: Math.floor(Number(drop?.x)), y: Math.floor(Number(drop?.y)), z: Math.floor(Number(drop?.z)) };
  if (![center.x, center.y, center.z].every(Number.isFinite)) return out;
  for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [0, 1, -1]) {
      const cell = { x: center.x + dx, y: center.y + dy, z: center.z + dz };
      if (!digStandCellOpen(bot, cell)) continue;
      const magnet = Math.hypot(cell.x + 0.5 - (center.x + 0.5), cell.y - center.y, cell.z + 0.5 - (center.z + 0.5));
      if (magnet > 1.2) continue;
      out.push({ ...cell, magnet });
    }
  }
  // m2k7: the exact drop cell is preferred; an adjacent 2-high stand within the
  // 1.2m magnet is the fallback for a ledge whose own ceiling cannot be cut.
  out.sort((a, b) => (a.x === center.x && a.z === center.z ? -1 : 0) - (b.x === center.x && b.z === center.z ? -1 : 0) || a.magnet - b.magnet);
  return out;
}

async function awaitBlockAir(bot, cell, timeoutMs = 500) {
  const until = Date.now() + Math.max(50, Number(timeoutMs) || 500);
  while (true) {
    if (isAirBlock(blockAt(bot, cell.x, cell.y, cell.z))) return true;
    if (Date.now() >= until) return false;
    await sleep(50);
  }
}

// m2k7: do not trust the dig promise alone. A Paper write can land while the
// client promise times out; the block read is the honest verdict. A block that
// is still solid after ok=true gets exactly one calibrated retry.
async function verifiedOreDig(bot, ctx, cell, options = {}) {
  // Action doubles without bot.dig have no world write to read back; their
  // executor's ok is the only available proof. Real digs always verify.
  const canVerify = typeof bot?.dig === "function";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const dug = await guardedDig(bot, ctx, cell, options);
    if (dug.result) return dug;
    if (!canVerify) return dug;
    if (dug.ok) {
      if (await awaitBlockAir(bot, cell)) return dug;
      if (attempt === 0) continue;
      return { ...dug, ok: false, dug: 0, reason: "dig-rollback", message: `block ${cell.x},${cell.y},${cell.z} stayed solid after the dig` };
    }
    if (await awaitBlockAir(bot, cell, 200)) return { ...dug, ok: true, dug: 1, verified: true };
    return dug;
  }
  return { ok: false, dug: 0, reason: "dig-rollback", message: `block ${cell.x},${cell.y},${cell.z} stayed solid after the dig` };
}

async function openDropAlcove(bot, ctx, cell) {
  const plan = dropAlcovePlan(bot, cell);
  if (!plan) return { ok: false, reason: "no-alcove-plan" };
  if (plan.ready) return { ok: true, ready: true };
  const stone = bestStonePick(bot);
  if (!stone || pickRemainingUses(stone) <= 0) return { ok: false, reason: "stone-pick-missing" };
  const dug = await guardedDig(bot, ctx, plan.headCell, { timeoutMs: 8000, noApproach: true, action: "dig" });
  if (dug.result) return { ok: false, result: dug.result, message: dug.message };
  if (dug.ok && (await awaitBlockAir(bot, plan.headCell))) return { ok: true, opened: true };
  if (await awaitBlockAir(bot, plan.headCell, 200)) return { ok: true, opened: true, verified: true };
  return { ok: false, reason: dug.reason || "alcove-dig-failed", message: dug.message };
}

function dropItemCount(bot, itemRe) {
  return inventoryItems(bot).reduce(
    (sum, item) => sum + (itemRe.test(normalizeName(item?.name)) ? Number(item.count) || 0 : 0),
    0
  );
}

// m2k7: a broken ore whose drop has nowhere to land is a deleted block, not
// progress. Before the first cut (and before every later one) the bag must have
// a free slot or a partial stack of the target drop; a full bag is emptied of
// junk first, exactly like run #18H should have done at 36/36.
function dropStackRoom(bot, dropName, minFree = 1) {
  const stackSize = Number(bot?.registry?.itemsByName?.[dropName]?.stackSize) || 64;
  const free = inventoryFreeSlots(bot);
  const partial = inventoryItems(bot).some(
    (entry) => normalizeName(entry?.name) === dropName && (Number(entry?.count) || 0) < stackSize
  );
  return { free, partial, ok: free >= minFree || partial };
}

async function ensureOreDropSpace(bot, ctx, oreName) {
  const dropName = ORE_TARGET_DROP[normalizeName(oreName)];
  if (!dropName) return { ok: true, free: inventoryFreeSlots(bot), partial: true };
  const before = dropStackRoom(bot, dropName);
  // m2k8: a partial target stack or two free slots already receive the drop;
  // the pre-dig bag check must never spend the beat on a junk toss then.
  if (before.ok || inventoryFreeSlots(bot) >= ORE_BAG_MIN_FREE_SLOTS) {
    return { ok: true, free: inventoryFreeSlots(bot), partial: before.partial };
  }
  const dropped = await dropJunkInline(bot, ctx).catch(() => false);
  const after = dropStackRoom(bot, dropName, ORE_BAG_MIN_FREE_SLOTS);
  if (after.ok) return { ok: true, dropped, ...after };
  return {
    ok: false,
    dropped,
    free: after.free,
    message: `bag full: no free slot and no partial ${dropName} stack`,
  };
}

// m1t M2: Paper may spawn the drop a tick (or a few events) after the dig
// promise resolves. Reading the entity list once declared drops=0 while the
// coal/gold nugget was still being created. Wait up to ~1s for either an
// inventory gain or a nearby drop entity, then vacuum.
// m2k8: #18I banked 0 of 8 drops from the 146,17,112 vein although the stone
// pick cut every block: Paper names the item entity a few ticks after the
// break, so the entity is invisible to liveDropEntityItem until then. The
// window gets the extra 250ms, and a pickup no longer discards the live
// targets that are already on the floor.
const DROP_SPAWN_WAIT_MS = 950;
const DROP_SPAWN_POLL_MS = 50;
async function awaitDropSpawn(bot, origin, itemRe, before, maxDistance = IRON_DROP_VACUUM_RADIUS) {
  const until = Date.now() + DROP_SPAWN_WAIT_MS;
  let targets = dropTargetsNear(bot, origin, itemRe, maxDistance);
  while (!targets.length && Date.now() < until) {
    await sleep(DROP_SPAWN_POLL_MS);
    targets = dropTargetsNear(bot, origin, itemRe, maxDistance);
    // A banked item proves this cut's drop arrived, but any other live drop
    // around the origin is still a target: end the wait without dropping it.
    if (dropItemCount(bot, itemRe) > before) break;
  }
  return targets;
}

// m1u: `no path` to a drop cell is final for the moment — remember it so the
// next beat does not spend its walk budget on the same dead item.
function failedDropCells(bot) {
  if (!(bot._failedDropCells instanceof Map)) bot._failedDropCells = new Map();
  return bot._failedDropCells;
}

function dropCellBlocked(bot, cell) {
  const key = caveTargetKey(cell);
  if (!key) return false;
  const failed = failedDropCells(bot);
  const until = Number(failed.get(key)) || 0;
  if (until > Date.now()) return true;
  if (failed.has(key)) failed.delete(key);
  return false;
}

function noteFailedDropCell(bot, cell) {
  const key = caveTargetKey(cell);
  if (!key) return;
  const failed = failedDropCells(bot);
  failed.set(key, Date.now() + DROP_VACUUM_FAIL_TTL_MS);
  if (failed.size > DROP_VACUUM_FAIL_MAX) {
    const now = Date.now();
    for (const [k, until] of failed) {
      if (!(Number(until) > now)) failed.delete(k);
    }
  }
}

// Guarded drops stay on the ground until the bot really walks onto them:
// the pre/post inventory delta proves the pickup, a bare goto success does not.
// The walk is bounded: a growing pile of lost drops must not become one goto
// per item per beat.
async function vacuumDrops(bot, ctx, origin, itemRe, before = null) {
  // m2k #6: the caller passes the count sampled strictly before the dig.
  // Re-sampling here would treat an auto-pickup as a fresh zero baseline.
  const base = before == null ? dropItemCount(bot, itemRe) : before;
  let reached = 0;
  const targets = await awaitDropSpawn(bot, origin, itemRe, base);
  let attempts = 0;
  for (const target of targets) {
    if (attempts >= DROP_VACUUM_MAX_ATTEMPTS) break;
    if (dropCellBlocked(bot, target)) continue;
    attempts += 1;
    // m2k #6: stand on the drop cell, not one block away from it.
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, {
        type: "goto",
        x: target.x,
        y: target.y,
        z: target.z,
        range: 0.5,
        timeoutMs: 5000,
      })
    );
    if (moved?.ok) {
      reached += 1;
      const at = flooredEntityPosition(bot?.entity?.position);
      if (at) noteIronTunnelTrail(ironTunnelMemory(ctx.state || {}), at);
      // The server updates the slot on its own tick: wait for the count, and
      // leave the moment it moves.
      if ((await awaitInventoryGain(bot, itemRe, base)) > 0) break;
      continue;
    }
    // A failed walk ends this beat: retrying the remaining drops is exactly the
    // 20261212_041234 storm (206 no-path gotos for 3 banked coal).
    noteFailedDropCell(bot, target);
    break;
  }
  const gained = Math.max(0, dropItemCount(bot, itemRe) - base);
  return { reached, gained };
}

// m2f: run #12's 80 iron_ore cuts each took 4.55s against 0.77s for stone —
// mineflayer multiplies digTime by 5 while the bot entity is in water — and
// only 30 raw_iron ever reached the bag. A wet stand is both the 5x tax and
// the reason the drop drifts away: never start an ore cut from one.
function botWet(bot) {
  if (bot?.entity?.isInWater === true) return true;
  const at = flooredEntityPosition(bot?.entity?.position);
  if (!at) return false;
  return [0, 1].some((dy) => WATER_BLOCK_RE.test(normalizeName(blockAt(bot, at.x, at.y + dy, at.z)?.name)));
}

function oreWet(bot, block) {
  const p = block?.position;
  if (!p) return false;
  for (const [dx, dy, dz] of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
    if (WATER_BLOCK_RE.test(normalizeName(blockAt(bot, p.x + dx, p.y + dy, p.z + dz)?.name))) return true;
  }
  return false;
}

// m2f: run #12 broke 80 iron_ore for 30 banked raw_iron (18 smelted + 12 in the
// bag): the vein vacuum ran once, after the last block, and vacuumDrops ends
// the beat on the first failed walk, so every drop left behind a pillar was
// abandoned. Step onto the cell that was just broken — safeOreCell already
// proved no lava under or beside the ore — and read the bag delta before the
// next target is even considered. `before` is the count from before the cut,
// so an automatic pickup counts as banked instead of as a miss.
// m2k7: the vein vacuum walks every live drop around every dug cell, opens the
// 1x1 alcove ceiling when the drop cell cannot be entered, then stands on the
// exact centre with range 0.5 and waits one bounded slot window. One banked
// item never ends the vein: the remaining drops still get their walk.
// m2k8: a drop cell whose own 1x1 ceiling is unsafe (water/gravity/out of
// reach) used to end the walk: dropStandCandidates only sees stands that are
// already open. The four horizontal neighbours are opened as safe 1x1 alcoves,
// so a stand on the drop's own level exists without touching the unsafe cell.
function dropAlcoveCells(target) {
  const cells = [target];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    cells.push({ x: target.x + dx, y: target.y, z: target.z + dz });
  }
  return cells;
}

async function walkToDropStand(bot, ctx, stand, itemRe) {
  const atStart = dropItemCount(bot, itemRe);
  const moved = await withoutPathDigging(bot, () =>
    runEquipmentAction(bot, ctx, {
      type: "goto",
      x: stand.x + 0.5,
      y: stand.y,
      z: stand.z + 0.5,
      range: ORE_DROP_REACH,
      timeoutMs: 4000,
    })
  );
  if (moved?.ok === false) return { walked: false, gained: 0 };
  const at = flooredEntityPosition(bot?.entity?.position);
  if (at) noteIronTunnelTrail(ironTunnelMemory(ctx.state || {}), at);
  await awaitInventoryGain(bot, itemRe, atStart, ORE_DROP_SLOT_WAIT_MS);
  return { walked: true, gained: Math.max(0, dropItemCount(bot, itemRe) - atStart) };
}

async function collectDropTargets(bot, ctx, origins, itemRe, before, options = {}) {
  const cells = (Array.isArray(origins) ? origins : [origins]).filter(Boolean);
  if (!cells.length) return { gained: 0, reached: 0, attempts: 0 };
  const base = before == null ? dropItemCount(bot, itemRe) : before;
  const banked = () => Math.max(0, dropItemCount(bot, itemRe) - base);
  const expected = Math.max(0, Number(options.expected) || 0);
  const targets = await awaitDropSpawn(bot, cells, itemRe, base, ORE_DROP_ENTITY_RADIUS);
  const tried = new Set();
  let reached = 0;
  let attempts = 0;
  for (const target of targets) {
    if (attempts >= IRON_VEIN_MAX_BLOCKS) break;
    if (dropCellBlocked(bot, target)) continue;
    // m2k7: the drop's own cell is the contract (range <= 0.5). A neighbouring
    // tunnel stand is only the fallback for a 1x1 alcove whose ceiling is
    // unsafe (gravity column); it is never the first choice.
    const exactStand = { x: target.x, y: target.y, z: target.z };
    if (!digStandCellOpen(bot, exactStand)) await openDropAlcove(bot, ctx, target);
    let targetWalked = false;
    let bankedHere = false;
    for (let round = 0; round < 2 && !bankedHere; round += 1) {
      if (round === 1) {
        for (const cell of dropAlcoveCells(target)) await openDropAlcove(bot, ctx, cell).catch(() => ({ ok: false }));
      }
      const stands = dropStandCandidates(bot, target).filter((stand) => !tried.has(`${stand.x},${stand.y},${stand.z}`));
      if (!stands.length) continue;
      for (const stand of stands.slice(0, 2)) {
        if (attempts >= IRON_VEIN_MAX_BLOCKS) break;
        tried.add(`${stand.x},${stand.y},${stand.z}`);
        attempts += 1;
        const walk = await walkToDropStand(bot, ctx, stand, itemRe);
        if (!walk.walked) continue;
        targetWalked = true;
        if (walk.gained > 0) {
          bankedHere = true;
          break;
        }
      }
    }
    if (!targetWalked) {
      // m2k8: never abandon a drop silently. The log makes the next forensics
      // possible; the cell is not banned, because an unnamed Paper entity is
      // still a real drop on the floor.
      ctx.log?.(`[vacuum] no reachable stand for drop at ${target.x},${target.y},${target.z}`);
      noteFailedDropCell(bot, target);
      break;
    }
    reached += 1;
  }
  // m2k8: #18I banked 0/8 because Paper had not named the item entities yet, so
  // liveDropEntityItem saw no target. The server magnet does not need that
  // metadata: walking the dug vein cells (and the dy=+-1 origins) banks a drop
  // that an entity target could not see.
  if (options.sweepCells === true && expected > banked()) {
    const swept = new Set();
    for (const cell of cells) {
      if (banked() >= expected || attempts >= IRON_VEIN_MAX_BLOCKS * 2) break;
      if (!isAirBlock(blockAt(bot, cell.x, cell.y, cell.z))) continue;
      for (const stand of dropStandCandidates(bot, cell).slice(0, 2)) {
        if (banked() >= expected || attempts >= IRON_VEIN_MAX_BLOCKS * 2) break;
        const key = `${stand.x},${stand.y},${stand.z}`;
        if (swept.has(key) || tried.has(key)) continue;
        swept.add(key);
        attempts += 1;
        const walk = await walkToDropStand(bot, ctx, stand, itemRe);
        if (walk.walked) reached += 1;
      }
    }
  }
  return { gained: banked(), reached, attempts };
}

// m2k8: a drop can land one cell above or below the cut (a 2-3 block pocket).
// The vein-wide pass feeds every dug cell plus its dy=+-1 neighbours to the
// sweep; only air cells become walk targets.
function oreDropSweepOrigins(cells) {
  const out = [];
  const seen = new Set();
  for (const cell of Array.isArray(cells) ? cells : [cells]) {
    if (!cell) continue;
    const x = Math.floor(Number(cell.x));
    const y = Math.floor(Number(cell.y));
    const z = Math.floor(Number(cell.z));
    if (![x, y, z].every(Number.isFinite)) continue;
    for (const dy of [0, -1, 1]) {
      const key = `${x},${y + dy},${z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ x, y: y + dy, z });
    }
  }
  return out;
}

async function vacuumBrokenOreCell(bot, ctx, cell, itemRe, before) {
  const target = { x: Math.floor(Number(cell?.x)), y: Math.floor(Number(cell?.y)), z: Math.floor(Number(cell?.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return { gained: 0, reached: 0 };
  return await collectDropTargets(bot, ctx, [target], itemRe, before);
}

const COAL_DROP_RE = /^coal$/;
const GOLD_DROP_RE = /^(raw_gold|gold_nugget)$/;
const IRON_DROP_RE = /^raw_iron$/;
const WATER_BLOCK_RE = /^(water|flowing_water|bubble_column)$/;

function hostileVeinThreat(bot) {
  const me = bot?.entity?.position;
  if (!me) return null;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity || entity === bot?.entity || !entity.position) continue;
    const name = normalizeName(entity.name);
    if (!name) continue;
    const distance = entity.position.distanceTo(me);
    if (!Number.isFinite(distance)) continue;
    if (/creeper/.test(name) && distance <= 8) return `creeper ${distance.toFixed(1)}m`;
    if (/skeleton|zombie|spider|stray|husk|drowned/.test(name) && distance <= 6) return `${name} ${distance.toFixed(1)}m`;
  }
  return null;
}

function fallHazardUnderFeet(bot) {
  const feet = bot?.entity?.position;
  if (!feet || typeof bot?.blockAt !== "function") return null;
  const x = Math.floor(Number(feet.x));
  const y = Math.floor(Number(feet.y));
  const z = Math.floor(Number(feet.z));
  if (![x, y, z].every(Number.isFinite)) return null;
  const support = blockAt(bot, x, y - 1, z);
  if (support && /^(lava|flowing_lava|magma_block|fire|soul_fire)$/.test(normalizeName(support.name))) return "lava under feet";
  let voidBlocks = 0;
  for (let dy = 1; dy <= 3; dy += 1) {
    const below = blockAt(bot, x, y - dy, z);
    if (below && /^(air|cave_air|void_air)$/.test(normalizeName(below.name))) voidBlocks += 1;
  }
  return voidBlocks >= 3 ? `${voidBlocks}-block drop under feet` : null;
}

function veinMiningThreat(bot, ctx, hpAtStart) {
  if (ctx?.control && ctx?.token && !ctx.control.isOwner(ctx.token)) return "movement ownership lost";
  const hp = Number(bot?.health ?? 20);
  if (hp < hpAtStart) return `hp ${hp}/${hpAtStart}`;
  const hostile = hostileVeinThreat(bot);
  if (hostile) return hostile;
  return fallHazardUnderFeet(bot);
}

async function mineIronOreVeinStep(bot, ctx, ore) {
  // m2k #1: no branch may mine iron when the arithmetic says the kit no
  // longer needs it. The check runs before the vein and again before every
  // block, because a pickup mid-vein can close the gap.
  const openingPlan = computeIronAndFuelPlan(bot);
  if (openingPlan.ironNeed <= 0) {
    return acted("iron deficit already covered; no iron_ore is cut", { phase: "nether_prep", reason: "iron-deficit-covered" });
  }
  const openingSpace = await ensureOreDropSpace(bot, ctx, "iron_ore");
  if (!openingSpace.ok) {
    return waiting(`iron-ore dig deferred — ${openingSpace.message}`, { phase: "nether_prep", reason: "iron-ore-bag-full" });
  }
  const vein = findIronOreVein(bot, ore, IRON_VEIN_RADIUS, IRON_VEIN_MAX_BLOCKS, ctx?.state);
  const targets = (vein.length ? vein : [ore]).filter((block) => block?.position).slice(0, IRON_VEIN_MAX_BLOCKS);
  const totalTargets = targets.length;
  const clusterKey = oreClusterKey("iron-ore", ore?.position);
  const veinBefore = dropItemCount(bot, IRON_DROP_RE);
  const dugCells = [];
  let mined = 0;
  let banked = 0;
  let wetRefusal = null;
  let positioningRefusal = null;
  let lavaRefusal = null;
  let failure = null;
  let covered = false;
  let bannedAny = false;
  let failureBooked = false;
  const peelBudget = { remaining: ORE_CORNER_PEEL_PER_VEIN_MAX, byCell: {} };
  const hpAtStart = Number(bot?.health ?? 20);
  const remaining = targets.slice();
  while (remaining.length) {
    if (mined > 0 && !equipBudgetLeft(ctx)) break;
    const liveRemaining = remaining.filter((block) => {
      const p = block?.position;
      if (!p) return false;
      const live = blockAt(bot, p.x, p.y, p.z);
      if (!live || isAirBlock(live)) return false;
      if (oreFailBanned(bot, ctx?.state, p)) return false;
      return true;
    });
    if (!liveRemaining.length) break;
    remaining.length = 0;
    remaining.push(...liveRemaining);
    // m2k11: front-to-back order — visible open faces first, then nearest —
    // so cutting the front layer naturally opens the deeper cells.
    const ranked = remaining
      .map((block) => {
        const p = block.position;
        const live = blockAt(bot, p.x, p.y, p.z) || block;
        const visible = IRON_ORE_RE.test(normalizeName(live?.name)) && findVisibleDigFace(bot, live) ? 0 : 1;
        const dist = cellCenterDistance(bot, { x: p.x, y: p.y, z: p.z });
        return { block, visible, dist };
      })
      .sort((a, b) => a.visible - b.visible || a.dist - b.dist);
    const target = ranked[0].block;
    remaining.splice(remaining.indexOf(target), 1);
    if (computeIronAndFuelPlan(bot).ironNeed <= 0) {
      covered = true;
      break;
    }
    const threat = veinMiningThreat(bot, ctx, hpAtStart);
    if (threat) {
      return yielded(`iron-ore vein mining aborted — ${threat}`, { phase: "nether_prep", reason: "vein-mining-aborted" });
    }
    const space = await ensureOreDropSpace(bot, ctx, "iron_ore");
    if (!space.ok) {
      failure = space.message;
      break;
    }
    const targetCell = {
      x: Math.floor(Number(target.position.x)),
      y: Math.floor(Number(target.position.y)),
      z: Math.floor(Number(target.position.z)),
    };
    if (cellCenterDistance(bot, targetCell) > ORE_STEP_IN_MIN_DISTANCE) {
      await stepIntoOreNiche(bot, ctx, targetCell).catch(() => ({ ok: false }));
    }
    const beforeCut = dropItemCount(bot, IRON_DROP_RE);
    let dug = await verifiedOreDig(bot, ctx, targetCell, {
      timeoutMs: ORE_DIG_TIMEOUT_MS,
      requireDryStand: true,
      orePeelBudget: peelBudget,
    });
    if (dug.result) return dug.result;
    if (
      !dug.ok &&
      !(mined > 0 && dug.reason === "pick-not-in-hand") &&
      dug.reason !== "wet-stand" &&
      dug.reason !== "neighbor-lava" &&
      dug.reason !== "not-grounded" &&
      dug.reason !== "neighbor-unloaded"
    ) {
      // m2k11: after the aperture opened, one short 1-2 block safe step into
      // the 2-high niche closes the acute angle / distance gap before giving
      // up on the cell.
      const stepped = await stepIntoOreNiche(bot, ctx, targetCell).catch(() => ({ ok: false }));
      if (stepped.ok) {
        dug = await verifiedOreDig(bot, ctx, targetCell, {
          timeoutMs: ORE_DIG_TIMEOUT_MS,
          requireDryStand: true,
          orePeelBudget: peelBudget,
        });
        if (dug.result) return dug.result;
      }
    }
    if (!dug.ok) {
      if (mined > 0 && dug.reason === "pick-not-in-hand") break;
      if (dug.reason === "wet-stand") {
        wetRefusal = dug.message;
        break;
      }
      // m2k #2/#8: a bad stance or a not-yet-loaded face is transient. Never
      // file the vein for it; one alignment attempt already ran inside the
      // dig guard, and the next beat retries from the new position.
      if (dug.reason === "not-grounded" || dug.reason === "neighbor-unloaded") {
        positioningRefusal = dug.message;
        break;
      }
      if (dug.reason === "neighbor-lava") {
        lavaRefusal = dug.message;
        break;
      }
      // m2b7: first cannot-reach/no-route refusal books the whole 26-connected vein.
      // m2b71: no-visible-face is cell-local (another side of the vein can still open).
      banOreFailCell(bot, ctx?.state, targetCell);
      bannedAny = true;
      failure = dug?.message || "no route";
      if (dug?.reason !== "no-visible-face") blacklistIronOreVein(bot, ctx?.state, ore);
      noteOreRouteFailure(ctx?.state, ore.position);
      failureBooked = true;
      break;
    }
    mined += 1;
    dugCells.push(targetCell);
    const at = flooredEntityPosition(bot?.entity?.position);
    if (at) noteIronTunnelTrail(ironTunnelMemory(ctx.state || {}), at);
    // m2f: bank this block's drop before the next target is considered.
    const pickups = await vacuumBrokenOreCell(bot, ctx, target.position, IRON_DROP_RE, beforeCut);
    banked += pickups.gained;
    // m2k7: a real raw_iron pickup resets the straight-leg counter.
    if (pickups.gained > 0) resetIronTunnelLeg(ironTunnelMemory(ctx.state || {}));
  }
  // m2k7: the per-cell pass can miss drops that landed in a neighbouring
  // alcove; one vein-wide pass over every dug cell collects the remainder.
  // m2k8: the pass walks the dug cells themselves (dy=+-1 included), so a drop
  // whose Paper entity has no name yet is still banked by the server magnet.
  const finalVacuum = dugCells.length
    ? await collectDropTargets(bot, ctx, oreDropSweepOrigins(dugCells), IRON_DROP_RE, veinBefore, {
        expected: mined,
        sweepCells: true,
      })
    : null;
  if (finalVacuum) banked = Math.max(banked, Number(finalVacuum.gained) || 0);
  if (finalVacuum?.gained > 0) resetIronTunnelLeg(ironTunnelMemory(ctx.state || {}));
  if (banked > 0 && !botWet(bot)) { const tunnel = ctx?.state?.memory?.ironTunnel; if (tunnel) delete tunnel._aquiferEscalate; clearOreRouteFailure(ctx?.state); }
  // A wet stand is the same 5x dig the tunnel already refuses to enter: drop
  // the vein for the blacklist TTL and let the dry tunnel find another one.
  if (wetRefusal) {
    blacklistIronOreVein(bot, ctx?.state, ore);
    return blocked(`iron-ore wet stand refused: ${wetRefusal}`, { phase: "nether_prep", reason: "iron-ore-wet" });
  }
  if (lavaRefusal) {
    blacklistIronOreVein(bot, ctx?.state, ore);
    return blocked(`iron-ore lava guard refused the strike: ${lavaRefusal}`, { phase: "nether_prep", reason: "iron-ore-lava" });
  }
  if (positioningRefusal) {
    return waiting(`iron-ore dig deferred — ${positioningRefusal}`, { phase: "nether_prep", reason: "iron-ore-not-grounded" });
  }
  if (failure) {
    if (!failureBooked) {
      blacklistIronOreVein(bot, ctx?.state, ore);
      if (!mined) noteOreRouteFailure(ctx?.state, ore.position);
    }
  } else if (!mined) {
    banOreFailCell(bot, ctx?.state, ore.position);
    blacklistIronOreVein(bot, ctx?.state, ore);
    noteOreRouteFailure(ctx?.state, ore.position);
  }
  // A superseded/aborted dig is combat preemption, not a bad vein: record
  // the vein and hand the tick back to the reflex instead of mining blind.
  if (failure && /superseded|aborted/i.test(String(failure))) {
    return yielded(`iron-ore vein mining aborted — ${failure}`, { phase: "nether_prep", reason: "vein-mining-aborted" });
  }
  if (!mined) {
    return blocked(`iron-ore dig failed: ${failure || "no route"}`, { reason: "iron-ore-unreachable" });
  }
  // m2k #6: the no-drop strike belongs to this cluster only, and the honest
  // number is the whole vein's inventory delta (auto-pickups included), not a
  // per-block guess that can miss a drop landing after the next cut.
  const veinGained = Math.max(0, dropItemCount(bot, IRON_DROP_RE) - veinBefore);
  const misses = oreDropMisses(ctx?.state);
  if (veinGained < 1) {
    misses[clusterKey] = (Number(misses[clusterKey]) || 0) + 1;
    if (misses[clusterKey] >= COAL_DRY_BEATS_BEFORE_REFUSE) {
      delete misses[clusterKey];
      blacklistIronOreVein(bot, ctx?.state, ore);
      return blocked(`iron-ore broke ${mined} block(s) but no raw_iron reached the bag`, {
        phase: "nether_prep",
        reason: "iron-ore-no-drop",
      });
    }
  } else {
    delete misses[clusterKey];
  }
  if (junkDropDue(bot, ctx)) await dropJunkInline(bot, ctx);
  const veinText = totalTargets > 1 ? ` vein=${mined}/${totalTargets}` : "";
  const pickupText = ` raw_iron_pickups=${Math.max(banked, veinGained)}/${mined}`;
  const coveredText = covered ? "; iron deficit covered" : "";
  const failureText = failure ? `; remaining vein blocked: ${failure}` : "";
  return acted(`mining iron-ore at ${ore.position.x},${ore.position.y},${ore.position.z}${veinText}${pickupText}${coveredText}${failureText}`, {
    phase: "nether_prep",
    reason: "mine-iron-ore",
  });
}

// m1u: run 20261212_041234 returned acted for 21 coal beats because the ore
// block really broke, while the coal counter never moved past 3 — the block was
// progress, the lost drop was not, and the coal gate stayed open forever. A
// beat that breaks its block but cannot bank the drop gets one more chance;
// after that the vein is refused so the run tunnels, smelts iron or moves on.
function oreDropMisses(state) {
  const holder = state && typeof state === "object" ? state : {};
  const all = holder._oreDropMisses && typeof holder._oreDropMisses === "object" ? holder._oreDropMisses : {};
  holder._oreDropMisses = all;
  return all;
}

export async function mineOreStep(bot, ctx, ore, label) {
  if (label === "iron-ore") return await mineIronOreVeinStep(bot, ctx, ore);
  const reason = label === "iron-ore" ? "mine-iron-ore" : label === "coal-ore" ? "mine-coal-ore" : `mine-${label}`;
  const oreRe = label === "coal-ore" ? COAL_ORE_RE : label === "nether_gold_ore" || label === "gold-ore" ? GOLD_ORE_RE : null;
  const dropRe = label === "coal-ore" ? COAL_DROP_RE : label === "nether_gold_ore" || label === "gold-ore" ? GOLD_DROP_RE : null;
  // m2k7: empty a full bag before the cut, never after the drop is already on
  // the floor. Coal and nether gold use the same pre-dig contract as iron.
  const oreSourceName = normalizeName(ore?.name) ||
    (label === "coal-ore" ? "coal_ore" : label === "gold-ore" || label === "nether_gold_ore" ? "nether_gold_ore" : "");
  const space = await ensureOreDropSpace(bot, ctx, oreSourceName);
  if (!space.ok) {
    return waiting(`${label} dig deferred — ${space.message}`, { phase: "nether_prep", reason: `${label}-bag-full` });
  }
  // m2k #6: sample the bag strictly before the strike. Sampling after the dig
  // promise loses an auto-pickup that already happened and turns a banked drop
  // into a false no-drop strike.
  if (label === "coal-ore" && ore?.position) {
    const target = { x: Math.floor(Number(ore.position.x)), y: Math.floor(Number(ore.position.y)), z: Math.floor(Number(ore.position.z)) };
    const block = blockAt(bot, target.x, target.y, target.z);
    if (cellCenterDistance(bot, target) > MINE_REACH + APPROACH_TUNNEL_REACH_SLACK && !(block && findVisibleDigFace(bot, block)) && !digStandCandidates(bot, target).length) {
      blacklistOreVein(bot, ctx?.state, ore, oreRe);
      banOreFailCell(bot, ctx?.state, ore.position);
      return blocked(`${label} dig failed: cannot reach the dig target with canDig=false`, { reason: `${label}-unreachable` });
    }
  }
  const beforeCut = dropRe ? dropItemCount(bot, dropRe) : 0;
  const dug = await verifiedOreDig(bot, ctx, { x: ore.position.x, y: ore.position.y, z: ore.position.z }, { timeoutMs: ORE_DIG_TIMEOUT_MS });
  if (dug.result) return dug.result;
  if (dug?.ok) {
    const at = flooredEntityPosition(bot?.entity?.position);
    if (at) noteIronTunnelTrail(ironTunnelMemory(ctx.state || {}), at);
    // guardedDig mines with noVacuum: the dropped coal/gold sits inside the
    // fresh 1x2 pocket and must be walked onto, exactly like raw iron.
    const pickups = dropRe ? await vacuumDrops(bot, ctx, ore.position, dropRe, beforeCut) : null;
    const pickupText = pickups ? ` drops=${pickups.gained}(${pickups.reached})` : "";
    if (dropRe) {
      const clusterKey = oreClusterKey(label, ore?.position);
      const misses = oreDropMisses(ctx?.state);
      if (pickups.gained < 1) {
        misses[clusterKey] = (Number(misses[clusterKey]) || 0) + 1;
        if (misses[clusterKey] >= COAL_DRY_BEATS_BEFORE_REFUSE) {
          delete misses[clusterKey];
          if (oreRe) blacklistOreVein(bot, ctx?.state, ore, oreRe);
          return blocked(`${label} broke a block but no drop reached the bag${pickupText}`, { reason: `${label}-unreachable` });
        }
      } else {
        delete misses[clusterKey];
      }
    }
    if (pickups?.gained > 0) clearOreRouteFailure(ctx?.state);
    return acted(`mining ${label} at ${ore.position.x},${ore.position.y},${ore.position.z}${pickupText}`, { phase: "nether_prep", reason });
  }
  if (dug.reason === "not-grounded" || dug.reason === "neighbor-unloaded") {
    return waiting(`${label} dig deferred — ${dug?.message || "waiting for a stable stance"}`, {
      phase: "nether_prep",
      reason: `${label}-not-grounded`,
    });
  }
  if (oreRe) blacklistOreVein(bot, ctx?.state, ore, oreRe);
  banOreFailCell(bot, ctx?.state, ore.position);
  noteOreRouteFailure(ctx?.state, ore.position);
  return blocked(`${label} dig failed: ${dug?.message || "no route"}`, { reason: `${label}-unreachable` });
}

// m2k #1: one arithmetic source for the whole iron economy. Every branch that
// can pick an iron target reads this plan; there is no second, softer
// "ironCovered" definition that a drop or an equip beat can bypass.
//
// The kit is chestplate (8) + leggings (7), plus the shield's single ingot
// when the offhand is still empty. rawNeeded is the ingot gap after the bag,
// ironNeed is what still has to be mined after the raw iron already carried.
// coalsNeeded counts the smelt batches that gap needs (8 ore per coal, the
// furnace is torn down between batches so leftover heat is lost): 0, 1 or 2
// for the expedition kit. minStart is the smallest input that may begin a
// batch — a 4-ore load of a 14-ore shortfall would burn an extra coal.
export function computeIronAndFuelPlan(bot, snapshot = null) {
  const missingPieces = missingIronArmorPieces(bot);
  const shieldNeed = shieldStillMissing(bot, snapshot) ? 1 : 0;
  const bucketNeed = missingPieces.length === 0 && shieldNeed === 0 && count(snapshot, bot, "bucket") < PORTAL_SUPPLY_MIN.buckets ? 3 : 0;
  const lighterNeed = missingPieces.length === 0 && shieldNeed === 0 && count(snapshot, bot, "flint") >= 1 && !supplyItems(bot, snapshot).some(lighterUsable) ? 1 : 0;
  const ingotsNeeded = missingPieces.reduce((sum, piece) => sum + piece.cost, 0) + shieldNeed + bucketNeed + lighterNeed;
  const ingotsInBag = count(snapshot, bot, "iron_ingot");
  const rawIronInBag = rawIronInput(snapshot, bot).total;
  const rawNeeded = Math.max(0, ingotsNeeded - ingotsInBag);
  const ironNeed = Math.max(0, rawNeeded - rawIronInBag);
  const coalsInBag = count(snapshot, bot, "coal") + count(snapshot, bot, "charcoal");
  const coalsNeeded = rawNeeded > 0 ? Math.ceil(rawNeeded / IRON_SMELT_BATCH_MAX) : 0;
  const nextPieceCost = missingPieces.length
    ? Math.min(...missingPieces.map((piece) => piece.cost))
    : shieldNeed
      ? 1
      : bucketNeed || (lighterNeed ? 1 : 0);
  const minStart = rawNeeded <= 0
    ? 0
    : rawNeeded <= IRON_SMELT_BATCH_MAX
      ? rawNeeded
      : Math.max(1, Math.min(nextPieceCost || IRON_SMELT_BATCH_MAX, IRON_SMELT_BATCH_MAX));
  return {
    missingPieces,
    shieldNeed,
    ingotsNeeded,
    ingotsInBag,
    rawIronInBag,
    rawNeeded,
    ironNeed,
    coalsInBag,
    coalsNeeded,
    coalNeed: Math.max(0, coalsNeeded - coalsInBag),
    minStart,
    nextPieceCost,
  };
}

async function smeltIronIfPossible(bot, ctx, deficit, nextCost = 1, plan = null) {
  const snapshot = ctx.snapshot;
  const input = rawIronInput(snapshot, bot);
  const ingots = count(snapshot, bot, "iron_ingot");
  if (input.total < 1 && ctx.state) delete ctx.state._ironBankWait;
  if (input.total < 1 || ingots >= deficit) return null;
  // m2k #1: the batch may only start when it can carry a planned piece (or is
  // the exact tail of the deficit). 4 ore against a 14-ore gap used to cook as
  // a 6+4+4 sequence and burn three coal; it now waits for the 7/8-load.
  const rawNeeded = Math.max(0, deficit - ingots);
  const startNeed = plan
    ? plan.minStart
    : rawNeeded <= IRON_SMELT_BATCH_MAX
      ? rawNeeded
      : Math.max(1, Math.min(nextCost || IRON_SMELT_BATCH_MAX, IRON_SMELT_BATCH_MAX));
  if (input.total < startNeed) {
    const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null, now = equipmentNow(ctx);
    const prev = state?._ironBankWait, same = prev && prev.raw === input.total && prev.start === startNeed;
    const beats = same ? (Number(prev.beats) || 0) + 1 : 1, since = same ? Number(prev.since) || now : now;
    if (state && input.total > 0) state._ironBankWait = { raw: input.total, start: startNeed, since, beats };
    if (!(state && input.total > 0 && (beats >= IRON_BANK_SMELT_BEATS || now - since >= IRON_BANK_SMELT_MS))) return { unmet: "batch", message: `waiting for a ${startNeed}-ore batch (${input.total}/${rawNeeded})` };
  }
  const turboTarget = turboSmeltTarget(bot, input.count, rawNeeded);
  let fuel = directIronFuel(bot, ctx);
  let woodReserve = null;
  if (!fuel) {
    // m2k8: no coal in the bag and enough raw iron for the planned piece is
    // exactly the #18I 19-minute stall. Burn planks only when the 4-plank
    // reserve survives; a single log cannot pay for a 6-ore batch.
    const candidate = turboTarget || Math.max(1, Math.min(input.count, rawNeeded, IRON_SMELT_BATCH_MAX));
    const wood = planksFuelPlan(bot, candidate);
    if (wood) {
      if (wood.craftReps > 0) {
        const crafted = await craftEquipmentItem(bot, ctx, wood.name, wood.craftReps);
        if (!crafted?.ok) return { unmet: "fuel" };
      }
      const carriedPlanks = inventoryItems(bot)
        .filter((item) => normalizeName(item?.name) === wood.name)
        .reduce((sum, item) => sum + (Number(item?.count) || 0), 0);
      if (carriedPlanks >= wood.need) {
        fuel = { name: wood.name, count: wood.need, cap: SMELT_PLANKS_CAPACITY };
        woodReserve = wood.reserveAfter;
      }
    }
  }
  if (!fuel) return { unmet: "fuel" };
  const furnace = await ensureFurnace(bot, ctx);
  if (!furnace.ok) {
    if (furnace.reason === "cobble-shortage") return { unmet: "cobble", message: furnace.message };
    if (furnace.reason === "relocate-for-craft" && furnace.relocated) {
      return acted(furnace.message || "relocated for furnace craft", { phase: "nether_prep", reason: "relocate-for-craft" });
    }
    return blocked(`furnace unavailable: ${furnace.message || furnace.reason}`, { reason: furnace.reason || "furnace-unavailable" });
  }
  if (furnace.placed) {
    return acted(`${furnace.crafted ? "crafted" : "placed"} furnace for iron smelting`, {
      phase: "nether_prep",
      reason: "craft-furnace",
    });
  }
  const fuelSmelts = Math.max(1, Math.floor((fuel.cap || 0) * (fuel.count || 0) + 1e-9));
  const batch = Math.max(1, Math.min(input.count, rawNeeded, IRON_SMELT_BATCH_MAX, fuelSmelts));
  const pos = furnace.block?.position;
  const temporary = ctx.state?._plannerTemporaryFurnace;
  const temporaryAtPos = !!(pos && temporary && temporary.x === pos.x && temporary.y === pos.y && temporary.z === pos.z);
  const turboBackoff = Number(ctx.state?._turboSmeltBackoffUntil) || 0;
  if (turboTarget >= 6 && Date.now() >= turboBackoff) {
    const turboStarted = performance.now();
    const turbo = await smeltIronTurbo(bot, ctx, {
      input: input.name, fuel, rawCount: turboTarget, baseFurnace: furnace.block,
      reclaimBase: furnace.placed || temporaryAtPos,
      craftFurnace: (count) => craftEquipmentItem(bot, ctx, "furnace", count),
    });
    if (turbo?.handled) {
      if (turbo.ok && temporaryAtPos && turbo.reclaimed) delete ctx.state._plannerTemporaryFurnace;
      if (turbo.ok && ctx.state) delete ctx.state._ironBankWait;
      if (!turbo.ok) return blocked(`iron smelt failed: ${turbo.message || "no result"}`, { reason: "iron-smelt-failed" });
      return acted(`${turbo.message}${turbo.reclaimed ? "; furnaces reclaimed" : ""}`, {
        phase: "nether_prep",
        reason: "smelt-iron",
        milestone: "EXPEDITION_IRON_SMELT",
      });
    }
    if (performance.now() - turboStarted > 3000 && ctx.state && typeof ctx.state === "object") ctx.state._turboSmeltBackoffUntil = Date.now() + 120000;
  }
  if (equipStepElapsed(ctx) > 5000) return waiting("iron smelt deferred — step time budget", { phase: "nether_prep", reason: "smelt-iron-deferred" });
  const stepLeft = Math.max(30000, 90000 - Math.round(equipStepElapsed(ctx)));
  const action = {
    type: "smelt",
    input: input.name,
    output: "iron_ingot",
    fuel: fuel.name,
    count: batch,
    timeoutMs: Math.min(batch * 11000 + 15000, stepLeft),
  };
  if (pos) Object.assign(action, { x: pos.x, y: pos.y, z: pos.z });
  ctx.log?.(`[fuel] ${fuel.name} fuelSmelts=${fuelSmelts} batch=${batch} iron=${input.name}${woodReserve != null ? ` woodReserve=${woodReserve}` : ""}`);
  const smelted = await runEquipmentAction(bot, ctx, action);
  let reclaimed = false;
  if (smelted?.ok && (furnace.placed || temporaryAtPos) && pos && equipStepElapsed(ctx) < 75000) {
    const dig = await runEquipmentAction(bot, ctx, { type: "dig", x: pos.x, y: pos.y, z: pos.z, timeoutMs: 10000 });
    reclaimed = dig?.ok === true;
    if (reclaimed && temporaryAtPos) delete ctx.state._plannerTemporaryFurnace;
  }
  if (smelted?.ok) {
    if (ctx.state) delete ctx.state._ironBankWait;
    return acted(`${smelted.message || `smelted ${input.name}`}${reclaimed ? "; furnace reclaimed" : ""}`, {
      phase: "nether_prep",
      reason: "smelt-iron",
      milestone: "EXPEDITION_IRON_SMELT",
    });
  }
  return blocked(`iron smelt failed: ${smelted?.message || "no result"}; furnace left in place for resume`, { reason: "iron-smelt-failed" });
}

// m2k audit #2 #8: a missing block is an unloaded cell, never air. Every
// safety check that used `isAirBlock(blockAt(...))` would otherwise treat an
// unknown neighbour as an open, harmless face.
function isAirBlock(block) {
  if (!block) return false;
  return ["air", "cave_air", "void_air"].includes(normalizeName(block.name));
}

function flooredEntityPosition(pos) {
  if (!pos) return null;
  if (typeof pos.floored === "function") return pos.floored();
  const x = Math.floor(Number(pos.x));
  const y = Math.floor(Number(pos.y));
  const z = Math.floor(Number(pos.z));
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function tunnelHazardReason(name) {
  const normalized = normalizeName(name);
  if (/lava/.test(normalized)) return "lava";
  if (/water/.test(normalized)) return "water";
  if (/^(fire|soul_fire)$/.test(normalized)) return "fire";
  return normalized || "hazard";
}

function ironTunnelMemory(state) {
  const holder = state && typeof state === "object" ? state : {};
  holder.memory = holder.memory && typeof holder.memory === "object" ? holder.memory : {};
  let tunnel = holder.memory.ironTunnel;
  if (!tunnel || typeof tunnel !== "object") {
    tunnel = {
      dirIndex: 0, distance: 0, rotations: 0, targetY: IRON_TUNNEL_TARGET_Y, visited: {}, caveBlocked: {}, visitedCaves: {},
      caveCooldownUntil: 0, lastCaveSeek: null, trail: [], lastDirIndex: null, junkDrop: null,
      hazardCells: {}, surfaceBans: {}, surfaceRelocateCooldownUntil: 0, bypassCooldownUntil: 0,
    };
    holder.memory.ironTunnel = tunnel;
  }
  const rawDir = Number(tunnel.dirIndex);
  tunnel.dirIndex = Number.isFinite(rawDir) ? ((Math.floor(rawDir) % IRON_TUNNEL_DIRECTIONS.length) + IRON_TUNNEL_DIRECTIONS.length) % IRON_TUNNEL_DIRECTIONS.length : 0;
  const rawLastDir = Number(tunnel.lastDirIndex);
  tunnel.lastDirIndex = tunnel.lastDirIndex != null && Number.isFinite(rawLastDir)
    ? ((Math.floor(rawLastDir) % IRON_TUNNEL_DIRECTIONS.length) + IRON_TUNNEL_DIRECTIONS.length) % IRON_TUNNEL_DIRECTIONS.length
    : null;
  tunnel.distance = Math.max(0, Number(tunnel.distance) || 0);
  tunnel.rotations = Math.max(0, Number(tunnel.rotations) || 0);
  tunnel.targetY = IRON_TUNNEL_TARGET_Y;
  tunnel.visited = tunnel.visited && typeof tunnel.visited === "object" && !Array.isArray(tunnel.visited) ? tunnel.visited : {};
  tunnel.caveBlocked = tunnel.caveBlocked && typeof tunnel.caveBlocked === "object" && !Array.isArray(tunnel.caveBlocked) ? tunnel.caveBlocked : {};
  if (Array.isArray(tunnel.visitedCaves)) {
    const normalizedCaves = {};
    for (const point of tunnel.visitedCaves) {
      const key = caveTargetKey(point);
      if (key) normalizedCaves[key] = { x: Math.floor(Number(point?.x)), y: Math.floor(Number(point?.y)), z: Math.floor(Number(point?.z)), at: Math.max(0, Number(point?.at) || 0) };
    }
    tunnel.visitedCaves = normalizedCaves;
  } else {
    tunnel.visitedCaves = tunnel.visitedCaves && typeof tunnel.visitedCaves === "object" ? tunnel.visitedCaves : {};
  }
  tunnel.caveCooldownUntil = Math.max(0, Number(tunnel.caveCooldownUntil) || 0);
  tunnel.lastCaveSeek = tunnel.lastCaveSeek && typeof tunnel.lastCaveSeek === "object" && !Array.isArray(tunnel.lastCaveSeek) ? tunnel.lastCaveSeek : null;
  tunnel.trail = Array.isArray(tunnel.trail)
    ? tunnel.trail
        .map((p) => ({ x: Math.floor(Number(p?.x)), y: Math.floor(Number(p?.y)), z: Math.floor(Number(p?.z)) }))
        .filter((p) => [p.x, p.y, p.z].every(Number.isFinite))
    : [];
  if (tunnel.trail.length > IRON_TRAIL_LIMIT) {
    tunnel.trail = [tunnel.trail[0], ...tunnel.trail.slice(-(IRON_TRAIL_LIMIT - 1))];
  }
  tunnel.junkDrop = tunnel.junkDrop && typeof tunnel.junkDrop === "object" && !Array.isArray(tunnel.junkDrop) ? tunnel.junkDrop : null;
  tunnel.hazardCells = tunnel.hazardCells && typeof tunnel.hazardCells === "object" && !Array.isArray(tunnel.hazardCells) ? tunnel.hazardCells : {};
  tunnel.surfaceBans = tunnel.surfaceBans && typeof tunnel.surfaceBans === "object" && !Array.isArray(tunnel.surfaceBans) ? tunnel.surfaceBans : {};
  tunnel.surfaceRelocateCooldownUntil = Math.max(0, Number(tunnel.surfaceRelocateCooldownUntil) || 0);
  tunnel.bypassCooldownUntil = Math.max(0, Number(tunnel.bypassCooldownUntil) || 0);
  // m2k7: the branch-mining anchor and the straight-leg counter survive beats
  // in state.memory; a malformed value never disables the bound.
  const anchor = tunnel.anchor;
  tunnel.anchor = anchor && [anchor.x, anchor.z].every((v) => Number.isFinite(Number(v)))
    ? { x: Math.floor(Number(anchor.x)), y: Math.floor(Number(anchor.y)) || 0, z: Math.floor(Number(anchor.z)) }
    : null;
  tunnel.legCells = Math.max(0, Number(tunnel.legCells) || 0);
  const rawLegDir = Number(tunnel.legDirIndex);
  tunnel.legDirIndex = Number.isFinite(rawLegDir)
    ? ((Math.floor(rawLegDir) % IRON_TUNNEL_DIRECTIONS.length) + IRON_TUNNEL_DIRECTIONS.length) % IRON_TUNNEL_DIRECTIONS.length
    : null;
  tunnel.branches = Math.max(0, Number(tunnel.branches) || 0);
  tunnel.branchGrace = Math.max(0, Number(tunnel.branchGrace) || 0);
  tunnel.headingBiased = tunnel.headingBiased === true;
  return tunnel;
}

// m2k7: one straight leg is 52 cells. A raw_iron pickup, a turn or a completed
// branch starts a fresh leg; the anchor radius is the hard outer bound.
function resetIronTunnelLeg(memory) {
  if (!memory || typeof memory !== "object") return;
  memory.legCells = 0;
  memory.legDirIndex = null;
  memory.legStart = null;
  memory.headingBiased = false;
}

function noteIronTunnelLegStep(memory, dirIndex, from) {
  if (!memory || typeof memory !== "object") return;
  if (memory.legDirIndex !== dirIndex) {
    memory.legCells = 0;
    memory.legDirIndex = dirIndex;
    memory.legStart = from ? { x: from.x, y: from.y, z: from.z } : null;
  }
  memory.legCells = (Number(memory.legCells) || 0) + 1;
  memory.branchGrace = Math.max(0, (Number(memory.branchGrace) || 0) - 1);
}

function ironTunnelBranchReason(memory, cur) {
  if (!memory?.anchor) return null;
  if ((Number(memory.branchGrace) || 0) > 0) return null;
  const anchorDistance = Math.hypot(cur.x - memory.anchor.x, cur.z - memory.anchor.z, cur.y - (Number(memory.anchor.y) || cur.y));
  if (anchorDistance >= IRON_TUNNEL_ANCHOR_RADIUS) return "anchor-radius";
  if ((Number(memory.legCells) || 0) >= IRON_TUNNEL_LEG_MAX_CELLS) return "leg-limit";
  return null;
}

function rotateIronTunnel(tunnel) {
  tunnel.dirIndex = (tunnel.dirIndex + 1) % IRON_TUNNEL_DIRECTIONS.length;
  tunnel.rotations = (tunnel.rotations || 0) + 1;
}

function reverseIronDirection(index) {
  return Number.isFinite(index) ? (index + 2) % IRON_TUNNEL_DIRECTIONS.length : null;
}

function orderedIronDirections(startIndex = 0) {
  const start = ((Math.floor(Number(startIndex)) % IRON_TUNNEL_DIRECTIONS.length) + IRON_TUNNEL_DIRECTIONS.length) % IRON_TUNNEL_DIRECTIONS.length;
  return IRON_TUNNEL_DIRECTIONS.map((_, offset) => (start + offset) % IRON_TUNNEL_DIRECTIONS.length);
}

// m2d: a full four-bearing rotation used to hand the next planner beat the same
// wet cell order, so @133,62,103 re-probed 133,61,102 every ~20s. A hazard cell
// is remembered for two minutes; the ban only skips a known-bad probe, it never
// relaxes a safety check or allows a dig.
function ironTunnelHazardTable(memory) {
  if (!memory.hazardCells || typeof memory.hazardCells !== "object" || Array.isArray(memory.hazardCells)) memory.hazardCells = {};
  return memory.hazardCells;
}

function ironTunnelCellBanned(memory, foot, now) {
  const key = caveTargetKey(foot);
  if (!key) return false;
  const table = ironTunnelHazardTable(memory);
  const at = Number(table[key]) || 0;
  if (!at) return false;
  if (now - at < IRON_TUNNEL_HAZARD_TTL_MS) return true;
  delete table[key];
  return false;
}

function banIronTunnelHazardCell(memory, foot, now) {
  const key = caveTargetKey(foot);
  if (!key) return;
  const table = ironTunnelHazardTable(memory);
  table[key] = now;
  const entries = Object.entries(table);
  if (entries.length > IRON_TUNNEL_HAZARD_MAX) {
    entries.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
    entries.slice(0, entries.length - IRON_TUNNEL_HAZARD_MAX).forEach(([oldKey]) => delete table[oldKey]);
  }
}

function noteIronTunnelHazardFailures(memory, failures, now) {
  for (const failure of failures || []) {
    if (!failure?.foot) continue;
    if (!["water", "lava", "fire", "falling-block", "gravity-banned", "no-dig", "collapse"].includes(failure.reason)) continue;
    banIronTunnelHazardCell(memory, failure.foot, now);
  }
}

// m2k4: a suffocation collapse bans the whole column, not one foot cell. The
// planner records every column it had to escape in state._suffocationHazardCols
// (TTL 180s); equipment re-reads that table before a dig or a tunnel step so
// the miner can never climb back into the column that buried it.
function suffocationHazardColumnKey(x, z) {
  const cx = Math.floor(Number(x));
  const cz = Math.floor(Number(z));
  return [cx, cz].every(Number.isFinite) ? `${cx},${cz}` : null;
}

function suffocationHazardTable(state) {
  if (!state || typeof state !== "object") return null;
  if (!state._suffocationHazardCols || typeof state._suffocationHazardCols !== "object" || Array.isArray(state._suffocationHazardCols)) {
    state._suffocationHazardCols = {};
  }
  return state._suffocationHazardCols;
}

function suffocationHazardBanned(ctx, x, z, now = equipmentNow(ctx)) {
  const key = suffocationHazardColumnKey(x, z);
  if (!key) return false;
  const table = ctx?.state?._suffocationHazardCols;
  if (!table || typeof table !== "object" || Array.isArray(table)) return false;
  const at = Number(table[key]) || 0;
  if (!at) return false;
  if (now - at < SUFFOCATION_HAZARD_TTL_MS) return true;
  delete table[key];
  return false;
}

function banSuffocationHazardColumn(ctx, x, z, options = {}) {
  const state = ctx?.state;
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : equipmentNow(ctx);
  const key = suffocationHazardColumnKey(x, z);
  let banned = 0;
  if (key) {
    const table = suffocationHazardTable(state);
    if (table) {
      table[key] = now;
      banned = 1;
    }
    if (options.memory && Number.isFinite(Number(options.y))) {
      banIronTunnelHazardCell(options.memory, { x: Math.floor(Number(x)), y: Math.floor(Number(options.y)), z: Math.floor(Number(z)) }, now);
    }
  }
  if (state && typeof state === "object") {
    state._forceTunnelRelocate = true;
    state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
    state.memory._forceTunnelRelocate = true;
    state.memory._gravityHazardAt = { x: Math.floor(Number(x)), z: Math.floor(Number(z)), at: now };
    state.memory.suffocationHazardBans = (Number(state.memory.suffocationHazardBans) || 0) + banned;
  }
  const table = suffocationHazardTable(state);
  if (table) {
    const entries = Object.entries(table);
    for (const [key, at] of entries) if (now - (Number(at) || 0) >= SUFFOCATION_HAZARD_TTL_MS) delete table[key];
    const live = Object.entries(table);
    if (live.length > SUFFOCATION_HAZARD_MAX) {
      live.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
      live.slice(0, live.length - SUFFOCATION_HAZARD_MAX).forEach(([oldKey]) => delete table[oldKey]);
    }
  }
  return banned;
}

// m2k9: water-hazard table shared with the planner. Columns are keyed x,z and
// expire after 180s; a cell-level entry also lands in memory.ironTunnel so the
// existing ironTunnelCellBanned rotation skips the exact wet foot cell.
function waterHazardTable(state) {
  if (!state || typeof state !== "object") return null;
  if (!state._waterHazardCols || typeof state._waterHazardCols !== "object" || Array.isArray(state._waterHazardCols)) {
    state._waterHazardCols = {};
  }
  return state._waterHazardCols;
}

function waterHazardColumnBanned(ctx, x, z, now = equipmentNow(ctx)) {
  const key = suffocationHazardColumnKey(x, z);
  if (!key) return false;
  const table = ctx?.state?._waterHazardCols;
  if (!table || typeof table !== "object" || Array.isArray(table)) return false;
  const at = Number(table[key]) || 0;
  if (!at) return false;
  if (now - at < WATER_HAZARD_TTL_MS) return true;
  delete table[key];
  return false;
}

function banWaterHazardColumn(ctx, x, z, options = {}) {
  const state = ctx?.state;
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : equipmentNow(ctx);
  const key = suffocationHazardColumnKey(x, z);
  let banned = 0;
  if (key) {
    const table = waterHazardTable(state);
    if (table) {
      table[key] = now;
      banned = 1;
    }
    if (options.memory && Number.isFinite(Number(options.y))) {
      banIronTunnelHazardCell(options.memory, { x: Math.floor(Number(x)), y: Math.floor(Number(options.y)), z: Math.floor(Number(z)) }, now);
    }
  }
  if (state && typeof state === "object") {
    state._forceTunnelRelocate = true;
    state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
    state.memory._forceTunnelRelocate = true;
    state.memory._waterHazardAt = { x: Math.floor(Number(x)), z: Math.floor(Number(z)), at: now };
    state.memory.waterHazardBans = (Number(state.memory.waterHazardBans) || 0) + banned;
  }
  const table = waterHazardTable(state);
  if (table) {
    for (const [entryKey, at] of Object.entries(table)) {
      if (now - (Number(at) || 0) >= WATER_HAZARD_TTL_MS) delete table[entryKey];
    }
    const live = Object.entries(table);
    if (live.length > WATER_HAZARD_MAX) {
      live.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
      live.slice(0, live.length - WATER_HAZARD_MAX).forEach(([oldKey]) => delete table[oldKey]);
    }
  }
  return banned;
}

function tunnelCellVisitKey(pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  if ([x, y, z].every(Number.isFinite)) return `cell:${x},${y},${z}`;
  return [x, z].every(Number.isFinite) ? `cell:${x},${z}` : null;
}

function legacyTunnelCellVisitKey(pos) {
  const x = Math.floor(Number(pos?.x));
  const z = Math.floor(Number(pos?.z));
  return [x, z].every(Number.isFinite) ? `cell:${x},${z}` : null;
}

function tunnelCellKeyParts(key) {
  if (!String(key || "").startsWith("cell:")) return null;
  const parts = String(key).slice(5).split(",").map((part) => Number(part));
  if (parts.length === 2 && parts.every(Number.isFinite)) return { x: parts[0], y: null, z: parts[1], legacy: true };
  if (parts.length === 3 && parts.every(Number.isFinite)) return { x: parts[0], y: parts[1], z: parts[2], legacy: false };
  return null;
}

function markIronTunnelVisited(tunnel, pos, dir = null) {
  const x = Math.floor(Number(pos?.x));
  const z = Math.floor(Number(pos?.z));
  if (![x, z].every(Number.isFinite)) return;
  const cellKey = tunnelCellVisitKey(pos);
  if (!cellKey) return;
  tunnel.visited[cellKey] = 1;
  tunnel.visited[`chunk:${Math.floor(x / 16)},${Math.floor(z / 16)}`] = 1;
  if (dir) {
    const axis = dir.dx ? "ew" : "ns";
    const fixed = dir.dx ? z : x;
    const along = dir.dx ? x : z;
    tunnel.visited[`corridor:${axis}:${fixed}:${Math.floor(along / 16)}`] = 1;
  }
}

function ironTunnelCellVisited(tunnel, pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  if (![x, z].every(Number.isFinite)) return false;
  const visited = tunnel.visited || {};
  if (visited[legacyTunnelCellVisitKey({ x, z })]) return true;
  if (Number.isFinite(y)) return !!visited[`cell:${x},${y},${z}`];
  for (const key of Object.keys(visited)) {
    const parts = tunnelCellKeyParts(key);
    if (parts && !parts.legacy && parts.x === x && parts.z === z) return true;
  }
  return false;
}

function clearIronTunnelVisitedNear(tunnel, center, radius = 8) {
  const cx = Math.floor(Number(center?.x));
  const cy = Math.floor(Number(center?.y));
  const cz = Math.floor(Number(center?.z));
  if (![cx, cz].every(Number.isFinite)) return 0;
  let cleared = 0;
  for (const key of Object.keys(tunnel.visited || {})) {
    const parts = tunnelCellKeyParts(key);
    if (!parts) continue;
    const nearXZ = Math.abs(parts.x - cx) <= radius && Math.abs(parts.z - cz) <= radius;
    const nearY = parts.y == null || !Number.isFinite(cy) || Math.abs(parts.y - cy) <= radius;
    if (nearXZ && nearY) {
      delete tunnel.visited[key];
      cleared += 1;
    }
  }
  return cleared;
}

function sameTrailPoint(a, b) {
  return a && b && a.x === b.x && a.y === b.y && a.z === b.z;
}

function noteIronTunnelTrail(tunnel, pos) {
  const point = {
    x: Math.floor(Number(pos?.x)),
    y: Math.floor(Number(pos?.y)),
    z: Math.floor(Number(pos?.z)),
  };
  if (![point.x, point.y, point.z].every(Number.isFinite)) return;
  tunnel.trail = Array.isArray(tunnel.trail) ? tunnel.trail : [];
  const last = tunnel.trail[tunnel.trail.length - 1];
  if (sameTrailPoint(last, point)) return;
  for (let i = tunnel.trail.length - 2; i >= 0; i -= 1) {
    if (sameTrailPoint(tunnel.trail[i], point)) {
      tunnel.trail = tunnel.trail.slice(0, i + 1);
      return;
    }
  }
  tunnel.trail.push(point);
  if (tunnel.trail.length > IRON_TRAIL_LIMIT) {
    // The surface entry is the return anchor: never slice it away. Keep the
    // oldest point plus the newest run instead of dropping the route's head.
    tunnel.trail = [tunnel.trail[0], ...tunnel.trail.slice(-(IRON_TRAIL_LIMIT - 1))];
  }
}

function caveTargetKey(pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  return [x, y, z].every(Number.isFinite) ? `${x},${y},${z}` : null;
}

function equipmentNow(ctx) {
  const value = Number(ctx?.now);
  return Number.isFinite(value) && value > 0 ? value : Date.now();
}

function caveEntryPoint(key, value) {
  const source = value && typeof value === "object" ? value : {};
  let x = Math.floor(Number(source.x));
  let y = Math.floor(Number(source.y));
  let z = Math.floor(Number(source.z));
  if (![x, y, z].every(Number.isFinite) && typeof key === "string") {
    const parts = key.split(",").map((part) => Number(part));
    if (parts.length === 3 && parts.every(Number.isFinite)) [x, y, z] = parts;
  }
  if (![x, y, z].every(Number.isFinite)) return null;
  return { x, y, z, at: Math.max(0, Number(source.at) || 0) };
}

function visitedCaveEntries(tunnel) {
  const source = tunnel?.visitedCaves;
  if (Array.isArray(source)) return source.map((value, index) => caveEntryPoint(null, value) || caveEntryPoint(String(index), value)).filter(Boolean);
  if (!source || typeof source !== "object") return [];
  return Object.entries(source).map(([key, value]) => caveEntryPoint(key, value)).filter(Boolean);
}

function noteVisitedCave(tunnel, pos, at) {
  const key = caveTargetKey(pos);
  if (!key) return null;
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  if (!tunnel.visitedCaves || typeof tunnel.visitedCaves !== "object" || Array.isArray(tunnel.visitedCaves)) tunnel.visitedCaves = {};
  const point = { x, y, z, at: Math.max(0, Number(at) || 0) };
  tunnel.visitedCaves[key] = point;
  const entries = Object.entries(tunnel.visitedCaves);
  if (entries.length > IRON_CAVE_MEMORY_LIMIT) {
    entries
      .sort((a, b) => (Number(a[1]?.at) || 0) - (Number(b[1]?.at) || 0))
      .slice(0, entries.length - IRON_CAVE_MEMORY_LIMIT)
      .forEach(([oldKey]) => delete tunnel.visitedCaves[oldKey]);
  }
  return point;
}

function caveZoneVisited(tunnel, pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  if (![x, y, z].every(Number.isFinite)) return false;
  return visitedCaveEntries(tunnel).some((point) =>
    Math.hypot(x - point.x, y - point.y, z - point.z) <= IRON_CAVE_ZONE_RADIUS
  );
}

function traversedTunnelZoneVisited(tunnel, pos) {
  const x = Math.floor(Number(pos?.x));
  const y = Math.floor(Number(pos?.y));
  const z = Math.floor(Number(pos?.z));
  if (![x, y, z].every(Number.isFinite)) return false;
  return (Array.isArray(tunnel?.trail) ? tunnel.trail : []).some((point) =>
    Math.hypot(x - point.x, y - point.y, z - point.z) <= IRON_CAVE_ZONE_RADIUS
  );
}

function caveAirOpenness(bot, pos) {
  let open = 0;
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        if (!dx && !dy && !dz) continue;
        const neighbor = blockAt(bot, pos.x + dx, pos.y + dy, pos.z + dz);
        if (neighbor && isAirBlock(neighbor)) open += 1;
      }
    }
  }
  return open;
}

function caveCavityBlockMatches(bot, me, blockedTargets, tunnelMemory, block) {
  if (!block || !isAirBlock(block)) return false;
  const p = block.position;
  const x = Math.floor(Number(p?.x));
  const y = Math.floor(Number(p?.y));
  const z = Math.floor(Number(p?.z));
  if (![x, y, z].every(Number.isFinite) || y < IRON_CAVE_MIN_Y || y > IRON_CAVE_MAX_Y) return false;
  const key = caveTargetKey({ x, y, z });
  if (key && blockedTargets?.[key]) return false;
  if (tunnelMemory && ironTunnelCellVisited(tunnelMemory, { x, z })) return false;
  if (tunnelMemory && caveZoneVisited(tunnelMemory, { x, y, z })) return false;
  if (tunnelMemory && traversedTunnelZoneVisited(tunnelMemory, { x, y, z })) return false;
  if (me && Math.hypot(x - me.x, y - me.y, z - me.z) < IRON_CAVE_MIN_TARGET_DISTANCE) return false;
  return caveAirOpenness(bot, { x, y, z }) >= 7;
}

function findOpenCaveCavity(bot, maxDistance = 16, blockedTargets = {}, tunnelMemory = null) {
  const me = flooredEntityPosition(bot?.entity?.position);
  if (typeof bot?.findBlocks === "function") {
    let positions = [];
    try {
      positions = bot.findBlocks({
        matching: (block) => !!block && isAirBlock(block),
        maxDistance,
        count: 512,
      }) || [];
    } catch {
      positions = [];
    }
    for (const pos of positions) {
      const block = blockAt(bot, pos.x, pos.y, pos.z);
      if (caveCavityBlockMatches(bot, me, blockedTargets, tunnelMemory, block)) return block;
    }
  }
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => caveCavityBlockMatches(bot, me, blockedTargets, tunnelMemory, block),
      maxDistance,
    });
  } catch {
    return null;
  }
}

function wetBlock(b) {
  return !b || PROBE_UNSAFE_RE.test(normalizeName(b?.name)) || b?.getProperties?.()?.waterlogged === true || b?._properties?.waterlogged === true || b?.stateProperties?.waterlogged === true;
}
export function gravityColumnPlan(bot, cells) {
  const grav = cells.map((c) => ({ x: Math.floor(c.x), y: Math.floor(c.y), z: Math.floor(c.z) })).find((c) => isGravityBlock(blockAt(bot, c.x, c.y, c.z)));
  if (!grav) return { ok: false, column: [] };
  const column = [];
  for (let y = grav.y; ; y += 1) {
    const b = blockAt(bot, grav.x, y, grav.z);
    if (!b) return { ok: false, column, reason: "unloaded" };
    if (!isGravityBlock(b)) break;
    column.push({ x: grav.x, y, z: grav.z });
    if (column.length > GRAVITY_CLEAR_LIMIT) return { ok: false, column, reason: "too-tall" };
  }
  const topY = grav.y + column.length;
  if (wetBlock(blockAt(bot, grav.x, topY, grav.z))) return { ok: false, column, reason: "fluid" };
  for (const c of [...column, { x: grav.x, y: topY, z: grav.z }]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (wetBlock(blockAt(bot, c.x + dx, c.y, c.z + dz))) return { ok: false, column, reason: "fluid" };
  return { ok: true, column };
}
export async function clearDryGravityColumn(bot, ctx, foot, vertical, options = {}) {
  const me = typeof bot?.dig === "function" ? flooredEntityPosition(bot?.entity?.position) : null;
  const cells = [foot, { x: foot.x, y: foot.y + 1, z: foot.z }, { x: foot.x, y: foot.y + 2, z: foot.z }];
  const blocks = cells.map((c) => blockAt(bot, c.x, c.y, c.z));
  if (!me) return { ok: false };
  if (!blocks.some((b) => isGravityBlock(b))) return { ok: true };
  if (vertical === 0 && !isGravityBlock(blocks[0]) && !isAirBlock(blocks[0])) return { ok: false };
  if (Math.hypot(me.x - foot.x - 0.5, me.z - foot.z - 0.5) > 2.5) return { ok: false };
  const settleMs = Math.max(0, Number(options.settleMs ?? ctx?.gravityClearSettleMs ?? GRAVITY_CLEAR_PAUSE_MS));
  const validTool = () => { const n = normalizeName(bot?.heldItem?.name); return (n === "stone_shovel" || n === "stone_pickaxe") && pickRemainingUses(bot?.heldItem) > 0; };
  const ensureTool = async () => { if (validTool()) return true; const t = inventoryItems(bot).find((i) => { const n = normalizeName(i?.name); return (n === "stone_shovel" || n === "stone_pickaxe") && pickRemainingUses(i) > 0; }); if (!t) return false; await runEquipmentAction(bot, ctx, { type: "equip", item: t.name, destination: "hand" }); return validTool(); };
  const gate = (target) => { const cur = flooredEntityPosition(bot?.entity?.position); if (!cur || (cur.x === foot.x && cur.z === foot.z)) return { ok: false, reason: "inside-column" }; const floor = blockAt(bot, cur.x, cur.y - 1, cur.z); if (!floor || floor.boundingBox !== "block" || wetBlock(floor)) return { ok: false, reason: "unsafe-stand" }; if (cellCenterDistance(bot, target) > MINE_REACH) return { ok: false, reason: "out-of-reach" }; return { ok: true }; };
  const settle = async (target) => { let reverted = false; const listener = (pos, block) => { if (pos && Math.floor(pos.x) === target.x && Math.floor(pos.y) === target.y && Math.floor(pos.z) === target.z && block && !isAirBlock(block)) reverted = true; }; if (typeof bot?.on === "function") bot.on("blockUpdate", listener); try { if (settleMs > 0) await sleep(settleMs); } finally { if (typeof bot?.removeListener === "function") bot.removeListener("blockUpdate", listener); } return reverted; };
  const clean = (cell, depth) => isAirBlock(blockAt(bot, cell.x, cell.y, cell.z)) && !fallingBlockEntityNear(bot, cell.x, cell.y, cell.z, depth) && !hasGravityOverhead(bot, cell.x, cell.y, cell.z, depth);
  let plan = gravityColumnPlan(bot, cells);
  if (!plan.ok || !plan.column.length) return { ok: false, reason: plan.reason || "no-column" };
  let depth = Math.max(6, plan.column.length + 2);
  const initial = gate(plan.column[plan.column.length - 1]);
  if (!initial.ok) return initial;
  if (!(await ensureTool())) return { ok: false, reason: "no-stone-tool" };
  for (let pass = 0; pass < GRAVITY_CLEAR_LIMIT; pass += 1) {
    if (pass > 0) { plan = gravityColumnPlan(bot, cells); if (!plan.ok || !plan.column.length) break; depth = Math.max(6, plan.column.length + 2); }
    const top = plan.column[plan.column.length - 1];
    let cleared = false;
    for (let attempt = 0; attempt < 2 && !cleared; attempt += 1) {
      const block = blockAt(bot, top.x, top.y, top.z);
      if (!block || !isGravityBlock(block)) { cleared = clean(top, depth); break; }
      const g = gate(top); if (!g.ok) return g;
      if (!(await ensureTool())) return { ok: false, reason: "no-stone-tool" };
      const hadLock = !!bot._toolLock; bot._toolLock = true;
      try { await controlled(ctx.control, ctx.token, async () => { try { await bot.dig(block, true); } catch { /* gone */ } }); } finally { bot._toolLock = hadLock; }
      cleared = !(await settle(top)) && clean(top, depth);
    }
    if (!cleared) return { ok: false };
  }
  return { ok: ![0, 1, 2, 3].some((dy) => isGravityBlock(blockAt(bot, foot.x, foot.y + dy, foot.z))) && !hasGravityOverhead(bot, foot.x, foot.y, foot.z, depth) };
}

function tunnelCellCheck(bot, foot) {
  const head = { x: foot.x, y: foot.y + 1, z: foot.z };
  const floor = { x: foot.x, y: foot.y - 1, z: foot.z };
  const blocks = {};
  for (const [key, cell] of [["foot", foot], ["head", head], ["floor", floor]]) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { safe: false, reason: "unloaded", message: `unloaded tunnel cell ${cell.x},${cell.y},${cell.z}` };
    blocks[key] = block;
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name)) {
      const reason = tunnelHazardReason(name);
      return { safe: false, reason, message: `${reason} in tunnel cell ${cell.x},${cell.y},${cell.z}` };
    }
  }
  for (const [key, cell] of [["foot", foot], ["head", head]]) {
    if (isGravityBlock(blocks[key])) {
      return { safe: false, reason: "falling-block", gravityKind: "self", message: `gravity block in tunnel cell ${cell.x},${cell.y},${cell.z}` };
    }
  }
  if (hasGravityOverhead(bot, foot.x, foot.y, foot.z, 2)) {
    return { safe: false, reason: "falling-block", gravityKind: "overhead", message: `gravity column above tunnel cell ${foot.x},${foot.y},${foot.z}` };
  }
  if (isAirBlock(blocks.floor)) {
    return { safe: false, reason: "open-drop", message: `open drop ahead at ${foot.x},${foot.y},${foot.z}` };
  }
  const ceiling = blockAt(bot, foot.x, foot.y + 2, foot.z);
  if (!ceiling) return { safe: false, reason: "unloaded", message: `unloaded tunnel ceiling ${foot.x},${foot.y + 2},${foot.z}` };
  const ceilingName = normalizeName(ceiling.name);
  if (PROBE_UNSAFE_RE.test(ceilingName)) {
    const reason = tunnelHazardReason(ceilingName);
    return { safe: false, reason, message: `${reason} above tunnel cell ${foot.x},${foot.y},${foot.z}` };
  }
  if (isGravityBlock(ceiling)) {
    return { safe: false, reason: "falling-block", gravityKind: "overhead", message: `${ceilingName} ceiling above tunnel cell ${foot.x},${foot.y},${foot.z}` };
  }
  for (const [key, cell] of [["foot", foot], ["head", head]]) {
    const block = blocks[key];
    if (!isAirBlock(block) && PROBE_NO_DIG_RE.test(normalizeName(block.name))) {
      return { safe: false, reason: "no-dig", message: `impassable ${normalizeName(block.name)} at ${cell.x},${cell.y},${cell.z}` };
    }
  }
  for (const base of [foot, head]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = base.x + dx;
      const z = base.z + dz;
      const side = blockAt(bot, x, base.y, z);
      if (!side) return { safe: false, reason: "unloaded", message: `unloaded tunnel side ${x},${base.y},${z}` };
      const name = normalizeName(side.name);
      if (PROBE_UNSAFE_RE.test(name)) {
        const reason = tunnelHazardReason(name);
        return { safe: false, reason, message: `${reason} beside tunnel cell ${x},${base.y},${z}` };
      }
    }
  }
  return { safe: true };
}

function descentColumnHazard(bot, foot, from = null) {
  // The step itself (curY-1 and curY) plus the upper clearance cell (curY+1)
  // and the ceiling above it (curY+2, i.e. foot.y+3): that ceiling is the
  // first block a vertical dig opens and nothing checked it before m1v.
  const step = [
    { x: foot.x, y: foot.y + 2, z: foot.z },
    { x: foot.x, y: foot.y + 1, z: foot.z },
    { x: foot.x, y: foot.y, z: foot.z },
  ];
  const ceiling = { x: foot.x, y: foot.y + 3, z: foot.z };
  for (const cell of [ceiling, ...step]) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { reason: "unloaded", message: `unloaded descent cell ${cell.x},${cell.y},${cell.z}` };
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name)) {
      const reason = tunnelHazardReason(name);
      return { reason, message: `${reason} in descent column ${cell.x},${cell.y},${cell.z}` };
    }
    if (FALLING_BLOCK_RE.test(name)) {
      return { reason: "falling-block", message: `${name} would collapse into the descent step ${cell.x},${cell.y},${cell.z}` };
    }
  }
  // m2g: a vertical descent also carves the upper clearance cell (foot.y+2),
  // but only the column itself was checked. Run #13 @142,55,100 opened
  // 143,56,100 while the river source at 144,56,100 sat against its east face;
  // the water flooded the pocket from head height. Refuse a step whose opened
  // clearance cell has a water/lava side instead of rotating into the aquifer.
  // A straight-down step has clearance == the bot's current head cell, which is
  // already open: removing it exposes no new face, so that case is skipped.
  const clearance = { x: foot.x, y: foot.y + 2, z: foot.z };
  const fromHead = from
    ? { x: Math.floor(Number(from.x)), y: Math.floor(Number(from.y)) + 1, z: Math.floor(Number(from.z)) }
    : null;
  if (fromHead && clearance.x === fromHead.x && clearance.y === fromHead.y && clearance.z === fromHead.z) return null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const side = blockAt(bot, clearance.x + dx, clearance.y, clearance.z + dz);
    if (!side) return { reason: "unloaded", message: `unloaded descent clearance side ${clearance.x + dx},${clearance.y},${clearance.z + dz}` };
    const sideName = normalizeName(side.name);
    if (PROBE_UNSAFE_RE.test(sideName)) {
      const reason = tunnelHazardReason(sideName);
      return { reason, message: `${reason} beside descent clearance cell ${clearance.x + dx},${clearance.y},${clearance.z + dz}` };
    }
  }
  return null;
}

export async function digTunnelTarget(bot, ctx, foot, options = {}) {
  let dug = 0;
  const head = { x: foot.x, y: foot.y + 1, z: foot.z };
  const cells = [head, foot];
  const vertical = Number(options.vertical) || 0;
  // An upward tunnel step is a pathfinder jump: the body first rises through
  // the cell above the CURRENT head (curY+2), so a solid roof there would make
  // the canDig=false goto fail even after both destination cells are carved.
  if (vertical > 0 && options.from) {
    const headroom = await clearAscendHeadroom(bot, ctx, options.from);
    if (!headroom.ok) return { ok: false, reason: headroom.reason, message: headroom.message, result: headroom.result };
    dug += headroom.dug || 0;
  }
  // A one-block descent is a pathfinder drop move: getMoveDropDown checks the
  // destination column's (curY+1, curY, curY-1) triple. With foot = curY-1 the
  // missing upper cell is foot.y+2; leaving it closed makes the descent fail
  // even though both body cells are open.
  if (vertical < 0) {
    cells.unshift({ x: foot.x, y: foot.y + 2, z: foot.z });
    // Descending opens the ceiling of the whole 3-cell column, so water/lava
    // one cell higher (curY+2) floods the step from above and gravel/sand in
    // the column drops onto the bot. Refuse the direction instead of digging.
    const hazard = descentColumnHazard(bot, foot, options.from);
    if (hazard) return { ok: false, reason: hazard.reason, message: hazard.message };
  }
  for (const cell of cells) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { ok: false, reason: "unloaded", message: `unloaded tunnel block ${cell.x},${cell.y},${cell.z}` };
    if (isAirBlock(block)) continue;
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name) || PROBE_NO_DIG_RE.test(name)) {
      return { ok: false, reason: "no-dig", message: `cannot dig ${name} at ${cell.x},${cell.y},${cell.z}` };
    }
    // m2k4: never cut a gravity block or the support under one. The head cell's
    // +1 is the tunnel ceiling; the foot cell needs both the head and ceiling.
    if (isGravityBlock(block)) {
      return { ok: false, reason: "falling-block", gravityKind: "self", message: `cannot dig gravity block ${name} at ${cell.x},${cell.y},${cell.z}` };
    }
    if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, cell.y === foot.y ? 2 : 1)) {
      return { ok: false, reason: "falling-block", gravityKind: "overhead", message: `gravity column above ${cell.x},${cell.y},${cell.z}` };
    }
    // m2k #1: a blind tunnel face may hit iron_ore. With the iron deficit at
    // zero that block is not a legal tunnel cell; report no-dig so the driver
    // rotates instead of silently mining the ore it is not allowed to cut.
    if (IRON_ORE_RE.test(name) && computeIronAndFuelPlan(bot).ironNeed <= 0) {
      return { ok: false, reason: "no-dig", message: `${name} is not needed; the tunnel turns away from it` };
    }
    const stonePick = typeof bot?.dig === "function" ? bestStonePick(bot) : null;
    if (typeof bot?.dig === "function" && (!stonePick || pickRemainingUses(stonePick) <= 0)) {
      const crafted = await ensureStonePickaxeStep(bot, ctx, IRON_PICK_RESERVE_USES, { stoneOnly: true, depth: Math.max(0, Number(options.depth) || 0) });
      return crafted ? { ok: false, reason: "no-dig", message: crafted.message || "stone pickaxe crafted for the tunnel", result: crafted } : { ok: false, reason: "stone-pick-missing", message: `tunnel needs a stone_pickaxe; ${name} stays untouched` };
    }
    if (typeof bot?.dig === "function" && normalizeName(bot?.heldItem?.name) !== "stone_pickaxe") {
      const hadLock = !!bot._toolLock; bot._toolLock = true;
      try { const equipped = await runEquipmentAction(bot, ctx, { type: "equip", item: "stone_pickaxe", destination: "hand" }); if (normalizeName(bot?.heldItem?.name) !== "stone_pickaxe" && typeof bot?.equip === "function" && equipped?.ok !== false) await bot.equip(stonePick, "hand").catch(() => {}); } finally { bot._toolLock = hadLock; }
      if (normalizeName(bot?.heldItem?.name) !== "stone_pickaxe") return { ok: false, reason: "stone-pick-missing", message: `stone_pickaxe is not in hand for ${name}; tunnel turns away` };
    }
    // m2b16: iron-tier ores cannot be cut by the stone pick; rotate instead of a stationary hold.
    if (requiredPickTierForBlock(name) > 1) return { ok: false, reason: "no-dig", message: `${name} needs an iron-tier pick; the tunnel turns away to keep the iron_pickaxe pristine` };
    const mined = await guardedDig(bot, ctx, cell, { timeoutMs: 12000, stoneOnly: true, ...options });
    if (mined.result) return { ok: false, reason: activatedReason(mined.reason), message: mined.message, result: mined.result };
    if (!mined.ok) {
      // m2k #2/#8: keep the stance/neighbour verdict so callers neither rotate
      // blindly nor blacklist a vein for a transient unloaded face.
      const guardReason = /^(not-grounded|neighbor-unloaded|neighbor-lava|no-visible-face)$/.test(String(mined.reason)) ? mined.reason : "dig-failed";
      return { ok: false, reason: guardReason, message: mined?.message || "tunnel dig failed" };
    }
    dug += mined.dug || 0;
  }
  return { ok: true, dug };
}

function activatedReason(reason) {
  return reason === "pick-recraft" || reason === "stone-pick-missing" ? "tool-recovery" : reason || "dig-failed";
}

function ironTunnelFoot(dir, cur, vertical = 0) {
  return { x: cur.x + dir.dx, y: cur.y + vertical, z: cur.z + dir.dz };
}

function descentStepRefilled(bot, foot) {
  // Only a fresh falling block turns a successfully carved step into a trap;
  // a world read that never updated (mock/short race) must not fake one.
  for (const y of [foot.y + 2, foot.y + 1, foot.y]) {
    const block = blockAt(bot, foot.x, y, foot.z);
    if (isAirBlock(block)) continue;
    const name = normalizeName(block?.name);
    if (FALLING_BLOCK_RE.test(name)) return name;
  }
  return null;
}

async function moveIntoIronTunnelCell(bot, ctx, foot, dir, vertical) {
  const now = equipmentNow(ctx);
  if (suffocationHazardBanned(ctx, foot.x, foot.z, now)) {
    return { ok: false, reason: "gravity-banned", message: `suffocation-banned tunnel column ${foot.x},${foot.z}` };
  }
  if (waterHazardColumnBanned(ctx, foot.x, foot.z, now)) {
    return { ok: false, reason: "water-banned", message: `water-banned tunnel column ${foot.x},${foot.z}` };
  }
  if (hasGravityOverhead(bot, foot.x, foot.y, foot.z, 2)) {
    return { ok: false, reason: "falling-block", message: `gravity column above tunnel cell ${foot.x},${foot.y},${foot.z}` };
  }
  const directFlatStep = vertical === 0 && bot?._client && typeof bot.setControlState === "function" && typeof bot.look === "function";
  if (directFlatStep) {
    const centerX = foot.x + 0.5;
    const centerZ = foot.z + 0.5;
    const closeEnough = () => {
      const pos = bot.entity?.position;
      return !!pos && Math.hypot(pos.x - centerX, pos.z - centerZ) <= 0.38 && Math.abs(pos.y - foot.y) <= 0.35;
    };
    if (!closeEnough()) {
      const yaw = Math.atan2(-dir.dx, -dir.dz);
      const direct = await controlled(ctx.control, ctx.token, async () => {
        try {
          await bot.look(yaw, 0, false);
          bot.setControlState("forward", true);
          bot.setControlState("sprint", true);
          const end = Date.now() + 700;
          while (!closeEnough() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 40));
          return closeEnough();
        } catch {
          return false;
        } finally {
          try {
            bot.setControlState("forward", false);
            bot.setControlState("sprint", false);
          } catch {
          }
        }
      });
      if (direct) return { ok: true, direct: true };
    } else {
      return { ok: true, direct: true };
    }
  }
  if (gotoBudgetLeft(ctx) <= 0) return { ok: false, reason: "goto-budget", message: "iron tunnel goto budget spent" };
  return await withoutPathDigging(bot, () =>
    runEquipmentAction(bot, ctx, {
      type: "goto",
      x: foot.x,
      y: foot.y,
      z: foot.z,
      range: IRON_TUNNEL_STEP_RANGE,
      timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS,
      allowWet: false,
    })
  );
}

async function tryIronTunnelCell(bot, ctx, dir, cur, vertical, memory, options = {}) {
  const foot = ironTunnelFoot(dir, cur, vertical);
  const minY = Number.isFinite(Number(options.minY)) ? Number(options.minY) : IRON_TUNNEL_MIN_Y;
  const maxY = Number.isFinite(Number(options.maxY)) ? Number(options.maxY) : Infinity;
  if (foot.y < minY) return { ok: false, rotate: false, reason: "iron-band-floor", message: "iron tunnel would leave the safe descent floor", foot };
  if (foot.y > maxY) return { ok: false, rotate: false, reason: "iron-band-too-high", message: "iron tunnel would leave the safe relocation ceiling", foot };
  const now = equipmentNow(ctx);
  if (aquiferZoneBanned(memory, foot, now, ctx)) {
    return { ok: false, rotate: true, reason: "aquifer-banned", message: `aquifer-banned tunnel cell ${foot.x},${foot.y},${foot.z}`, foot };
  }
  if (!options.ignoreVisited && ironTunnelCellVisited(memory, foot)) {
    return { ok: false, rotate: true, reason: "visited-corridor", message: `visited tunnel corridor ${foot.x},${foot.z}`, foot };
  }
  if (suffocationHazardBanned(ctx, foot.x, foot.z, now)) {
    return { ok: false, rotate: true, reason: "gravity-banned", message: `suffocation-banned tunnel column ${foot.x},${foot.z}`, foot };
  }
  if (waterHazardColumnBanned(ctx, foot.x, foot.z, now)) {
    const e = aquiferRead(memory);
    const at = Number(ctx?.state?._waterHazardCols?.[`${Math.floor(foot.x)},${Math.floor(foot.z)}`]) || 0;
    if (!e?.center || at > (Number(e.center.at) || 0)) aquiferNote(ctx, memory, "banned", foot, now);
    return { ok: false, rotate: true, reason: "water-banned", message: `water-banned tunnel column ${foot.x},${foot.z}`, foot };
  }
  if (ironTunnelCellBanned(memory, foot, now)) {
    const e = aquiferRead(memory);
    const hadCenter = !!e?.center;
    const at = Number(memory.hazardCells?.[caveTargetKey(foot)]) || 0;
    if (!hadCenter || at > (Number(e.center.at) || 0)) {
      const noted = aquiferNote(ctx, memory, "banned", foot, now);
      if (!hadCenter && noted?.center) noted.center.at = 0;
    }
    return { ok: false, rotate: true, reason: "hazard-banned", message: `hazard-banned tunnel cell ${foot.x},${foot.y},${foot.z}`, foot };
  }
  const banTunnelGravity = () => { if (typeof bot?.dig === "function") banSuffocationHazardColumn(ctx, foot.x, foot.z, { memory, y: foot.y, now }); else banIronTunnelHazardCell(memory, foot, now); };
  let check = tunnelCellCheck(bot, foot);
  if (!check.safe && check.reason === "falling-block") {
    const cleared = await clearDryGravityColumn(bot, ctx, foot, vertical);
    if (cleared.ok) check = tunnelCellCheck(bot, foot);
  }
  if (!check.safe) {
    if (check.reason === "falling-block") banTunnelGravity(check.gravityKind);
    return { ok: false, rotate: check.reason !== "unloaded", reason: check.reason, gravityKind: check.gravityKind, message: check.message, foot };
  }
  const dug = await digTunnelTarget(bot, ctx, foot, { vertical, from: cur });
  if (!dug.ok) {
    if (dug.reason === "falling-block") banTunnelGravity(dug.gravityKind);
    else if (dug.reason === "collapse") banSuffocationHazardColumn(ctx, foot.x, foot.z, { memory, y: foot.y, now });
    const rotate = ["water", "lava", "fire", "falling-block", "gravity-banned", "collapse", "no-visible-face"].includes(dug.reason) || dug.reason === "no-dig";
    return { ok: false, rotate, reason: dug.reason || "dig-failed", gravityKind: dug.gravityKind, message: dug.message || "tunnel dig failed", result: dug.result, dug: dug.dug, foot };
  }
  // A stepped-in/refilled falling block can land between the dig and the move;
  // never walk into a cell that is no longer open under a gravity column.
  const refilled = descentStepRefilled(bot, foot);
  if (refilled) {
    banSuffocationHazardColumn(ctx, foot.x, foot.z, { memory, y: foot.y, now });
    return { ok: false, rotate: true, reason: "collapse", message: `${refilled} collapsed into tunnel cell ${foot.x},${foot.y},${foot.z}`, dug: dug.dug, foot };
  }
  if (hasGravityOverhead(bot, foot.x, foot.y, foot.z, 2)) {
    banSuffocationHazardColumn(ctx, foot.x, foot.z, { memory, y: foot.y, now });
    return { ok: false, rotate: true, reason: "falling-block", gravityKind: "overhead", message: `gravity column above tunnel cell ${foot.x},${foot.y},${foot.z}`, dug: dug.dug, foot };
  }
  const moved = await moveIntoIronTunnelCell(bot, ctx, foot, dir, vertical);
  if (!moved?.ok) {
    if (moved?.reason === "gravity-banned" || moved?.reason === "falling-block") {
      if (moved.reason === "falling-block") banSuffocationHazardColumn(ctx, foot.x, foot.z, { memory, y: foot.y, now });
      return { ok: false, rotate: true, reason: moved.reason, gravityKind: moved.reason === "falling-block" ? "overhead" : undefined, message: moved.message, dug: dug.dug, foot };
    }
    // A move that fails twice along the same bearing is a blocked tunnel, not
    // a bad tick: rotate instead of returning rotate:false and waiting forever
    // on the identical cell.
    memory.moveFailures = memory.moveFailures && typeof memory.moveFailures === "object" ? memory.moveFailures : {};
    const dirKey = dir?.name || String(memory.dirIndex);
    memory.moveFailures[dirKey] = (Number(memory.moveFailures[dirKey]) || 0) + 1;
    const rotate = memory.moveFailures[dirKey] >= 2;
    if (rotate) delete memory.moveFailures[dirKey];
    return { ok: false, rotate, reason: "move-failed", message: moved?.message || "tunnel move failed", dug: dug.dug, foot };
  }
  if (memory.moveFailures && typeof memory.moveFailures === "object") delete memory.moveFailures[dir?.name || String(memory.dirIndex)];
  return { ok: true, foot, dug: dug.dug };
}

function preferredNonReverseDirection(candidates, memory) {
  if (!candidates.length) return null;
  const reverse = memory.lastDirIndex != null ? reverseIronDirection(memory.lastDirIndex) : null;
  const fresh = candidates.find((index) => index !== reverse && index !== memory.lastDirIndex);
  if (fresh != null) return fresh;
  const nonReverse = candidates.find((index) => index !== reverse);
  return nonReverse ?? candidates[0] ?? null;
}

function chooseVisitedResetCandidate(bot, cur, vertical, memory, failures, options = {}) {
  const visitedOnly = [];
  for (const failure of failures || []) {
    if (failure?.reason !== "visited-corridor") continue;
    if (!visitedOnly.includes(failure.dirIndex)) visitedOnly.push(failure.dirIndex);
  }
  if (!visitedOnly.length) return null;
  const reverse = memory.lastDirIndex != null ? reverseIronDirection(memory.lastDirIndex) : null;
  const novel = visitedOnly.filter((index) => index !== reverse && index !== memory.lastDirIndex);
  const ordered = [...novel, ...visitedOnly.filter((index) => !novel.includes(index) && index !== reverse)];
  const minY = Number.isFinite(Number(options.minY)) ? Number(options.minY) : IRON_TUNNEL_MIN_Y;
  const maxY = Number.isFinite(Number(options.maxY)) ? Number(options.maxY) : Infinity;
  for (const dirIndex of ordered) {
    const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
    const foot = ironTunnelFoot(dir, cur, vertical);
    if (foot.y < minY || foot.y > maxY) continue;
    if (tunnelCellCheck(bot, foot).safe) return dirIndex;
  }
  return null;
}

function relocationSafeDirections(bot, cur, vertical) {
  const safe = [];
  for (let dirIndex = 0; dirIndex < IRON_TUNNEL_DIRECTIONS.length; dirIndex += 1) {
    const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
    const foot = ironTunnelFoot(dir, cur, vertical);
    if (foot.y < IRON_RELOCATE_MIN_Y || foot.y > IRON_RELOCATE_MAX_Y) continue;
    if (tunnelCellCheck(bot, foot).safe) safe.push(dirIndex);
  }
  return safe;
}

async function driveIronHeightRelocation(bot, ctx, start, memory, vertical, shift) {
  const cur = { x: start.x, y: start.y, z: start.z };
  let advanced = 0;
  let dug = 0;
  let failures = 0;

  while (advanced < shift) {
    if (gotoBudgetLeft(ctx) <= 0 || (advanced > 0 && !equipBudgetLeft(ctx))) break;
    let moved = false;
    for (const dirIndex of orderedIronDirections(memory.dirIndex)) {
      const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
      const trial = await tryIronTunnelCell(bot, ctx, dir, cur, vertical, memory, {
        ignoreVisited: true,
        minY: IRON_RELOCATE_MIN_Y,
        maxY: IRON_RELOCATE_MAX_Y,
      });
      if (trial.ok) {
        cur.x = trial.foot.x;
        cur.y = trial.foot.y;
        cur.z = trial.foot.z;
        advanced += 1;
        dug += trial.dug || 0;
        memory.distance = (memory.distance || 0) + 1;
        memory.dirIndex = dirIndex;
        memory.lastDirIndex = dirIndex;
        markIronTunnelVisited(memory, trial.foot, dir);
        noteIronTunnelTrail(memory, trial.foot);
        moved = true;
        break;
      }
      dug += trial.dug || 0;
      failures += 1;
    }
    if (!moved) break;
    const ore = computeIronAndFuelPlan(bot).ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
    if (ore?.position) return await mineOreStep(bot, ctx, ore, "iron-ore");
    if (junkDropDue(bot, ctx)) break;
  }

  if (advanced <= 0) return null;
  const dir = IRON_TUNNEL_DIRECTIONS[memory.dirIndex % IRON_TUNNEL_DIRECTIONS.length];
  return acted(`relocated iron band ${vertical < 0 ? "down" : "up"} ${dir.name} +${advanced}m y=${cur.y} dug=${dug}${failures ? ` probes=${failures}` : ""}`, {
    phase: "nether_prep",
    reason: "relocate-iron-band",
  });
}

async function relocateIronBandByHeight(bot, ctx, cur, memory) {
  const verticalOrder = cur.y > IRON_RELOCATE_PREFER_UP_MAX_Y ? [-1, 1] : [1, -1];
  for (const vertical of verticalOrder) {
    const available = vertical < 0 ? cur.y - IRON_RELOCATE_MIN_Y : IRON_RELOCATE_MAX_Y - cur.y;
    const shift = Math.min(IRON_RELOCATE_CELLS, available);
    if (shift < 4) continue;
    const safeDirections = relocationSafeDirections(bot, cur, vertical);
    if (!safeDirections.length) continue;
    const chosen = preferredNonReverseDirection(safeDirections, memory);
    if (chosen == null) continue;
    memory.dirIndex = chosen;
    const relocated = await driveIronHeightRelocation(bot, ctx, cur, memory, vertical, shift);
    if (relocated) return relocated;
  }
  return null;
}

function columnDescentPlanSafe(bot, cur, shift) {
  const x = Math.floor(Number(cur?.x));
  const y = Math.floor(Number(cur?.y));
  const z = Math.floor(Number(cur?.z));
  if (![x, y, z].every(Number.isFinite) || shift < 1) return false;
  for (let depth = 1; depth <= shift; depth += 1) {
    const cy = y - depth;
    const block = blockAt(bot, x, cy, z);
    if (!block) return false;
    const name = normalizeName(block.name);
    if (isAirBlock(block) || PROBE_UNSAFE_RE.test(name) || PROBE_NO_DIG_RE.test(name)) return false;
    if (isGravityBlock(block) || hasGravityOverhead(bot, x, cy, z, 1)) return false;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const side = blockAt(bot, x + dx, cy, z + dz);
      if (!side || PROBE_UNSAFE_RE.test(normalizeName(side.name)) || isGravityBlock(side)) return false;
    }
  }
  const floor = blockAt(bot, x, y - shift - 1, z);
  if (!floor || isAirBlock(floor) || PROBE_UNSAFE_RE.test(normalizeName(floor.name)) || isGravityBlock(floor)) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const side = blockAt(bot, x + dx, y - shift - 1, z + dz);
    if (!side || PROBE_UNSAFE_RE.test(normalizeName(side.name))) return false;
  }
  return true;
}

async function relocateIronColumnDown(bot, ctx, start, memory) {
  const available = start.y - IRON_RELOCATE_MIN_Y;
  const shift = Math.min(IRON_RELOCATE_CELLS, available);
  if (shift < 4 || !columnDescentPlanSafe(bot, start, shift)) return null;
  const cur = { x: start.x, y: start.y, z: start.z };
  let advanced = 0;
  let dug = 0;
  while (advanced < shift) {
    if (gotoBudgetLeft(ctx) <= 0 || (advanced > 0 && !equipBudgetLeft(ctx))) break;
    const target = { x: cur.x, y: cur.y - 1, z: cur.z };
    if (!columnDescentPlanSafe(bot, cur, 1)) break;
    const mined = await digTunnelTarget(bot, ctx, target, { vertical: -1, from: cur });
    if (mined.result) return mined.result;
    if (!mined?.ok) break;
    dug += mined.dug || 1;
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, { type: "goto", x: target.x, y: target.y, z: target.z, range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS })
    );
    if (!moved?.ok) break;
    cur.y = target.y;
    advanced += 1;
    memory.distance = (memory.distance || 0) + 1;
    markIronTunnelVisited(memory, cur);
    noteIronTunnelTrail(memory, cur);
    if (junkDropDue(bot, ctx)) break;
  }
  if (!advanced) return null;
  const baseDirection = memory.lastDirIndex != null ? memory.lastDirIndex : memory.dirIndex;
  memory.dirIndex = (baseDirection + 1) % IRON_TUNNEL_DIRECTIONS.length;
  return acted(`relocated iron band down shaft +${advanced}m y=${cur.y} dug=${dug}; turned ${IRON_TUNNEL_DIRECTIONS[memory.dirIndex].name}`, {
    phase: "nether_prep",
    reason: "relocate-iron-band",
  });
}

function retreatCellSafe(bot, pos) {
  const foot = blockAt(bot, pos.x, pos.y, pos.z);
  const head = blockAt(bot, pos.x, pos.y + 1, pos.z);
  const floor = blockAt(bot, pos.x, pos.y - 1, pos.z);
  if (!foot || !head || !floor) return false;
  if (PROBE_UNSAFE_RE.test(normalizeName(foot.name)) || PROBE_UNSAFE_RE.test(normalizeName(head.name)) || PROBE_UNSAFE_RE.test(normalizeName(floor.name))) return false;
  if (isGravityBlock(foot) || isGravityBlock(head) || isGravityBlock(floor)) return false;
  if (hasGravityOverhead(bot, pos.x, pos.y, pos.z, 2)) return false;
  return !isAirBlock(floor);
}

// m2k4: an open dry 1x2 stand whose ceiling and the cells above it are free of
// gravity blocks/falling entities. Used by the collapse evacuation, never as a
// relaxation of the tunnel checks.
function gravitySafeStand(bot, ctx, cell, now = equipmentNow(ctx)) {
  const foot = blockAt(bot, cell.x, cell.y, cell.z);
  const head = blockAt(bot, cell.x, cell.y + 1, cell.z);
  const floor = blockAt(bot, cell.x, cell.y - 1, cell.z);
  if (!foot || !head || !floor) return false;
  if (!isAirBlock(foot) || !isAirBlock(head)) return false;
  if (isAirBlock(floor) || isGravityBlock(floor)) return false;
  if (PROBE_UNSAFE_RE.test(normalizeName(foot.name)) || PROBE_UNSAFE_RE.test(normalizeName(head.name)) || PROBE_UNSAFE_RE.test(normalizeName(floor.name))) return false;
  if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, 3)) return false;
  if (suffocationHazardBanned(ctx, cell.x, cell.z, now)) return false;
  return true;
}

function nichePlan(bot, feet, opts = {}) { if (!feet) return null; const now = opts.now ?? equipmentNow(opts.ctx || {});
for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { for (const dy of opts.dy || [0]) {
const foot = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz }; const head = { x: foot.x, y: foot.y + 1, z: foot.z };
const floor = blockAt(bot, foot.x, foot.y - 1, foot.z); const ceiling = blockAt(bot, foot.x, foot.y + 2, foot.z);
const footBlock = blockAt(bot, foot.x, foot.y, foot.z); const headBlock = blockAt(bot, head.x, head.y, head.z);
if (!floor || !ceiling || !footBlock || !headBlock || cellCenterDistance(bot, foot) > MINE_REACH || cellCenterDistance(bot, head) > MINE_REACH) continue;
if (isAirBlock(floor) || wetBlock(floor) || wetBlock(ceiling) || (opts.solidCeiling && isAirBlock(ceiling))) continue;
if (isGravityBlock(floor) || isGravityBlock(footBlock) || isGravityBlock(headBlock) || isGravityBlock(ceiling)) continue;
if (hasGravityOverhead(bot, foot.x, foot.y, foot.z, 3)) continue;
if (opts.ctx && suffocationHazardBanned(opts.ctx, foot.x, foot.z, now)) continue; let ok = true, solid = 0;
for (const [cell, block] of [[foot, footBlock], [head, headBlock]]) { if (!isAirBlock(block)) { solid += 1; const name = normalizeName(block.name);
ok = block.boundingBox === "block" && !PROBE_NO_DIG_RE.test(name) && !wetBlock(block) && !isGravityBlock(block) && (!opts.rockRe || opts.rockRe.test(name));
} if (!ok) break; for (const [ddx, ddy, ddz] of SIX_NEIGHBOR_DIRS) { const nx = cell.x + ddx, ny = cell.y + ddy, nz = cell.z + ddz;
if (nx === feet.x && nz === feet.z && (ny === feet.y || ny === feet.y + 1)) continue; const side = blockAt(bot, nx, ny, nz);
if (!side || wetBlock(side) || /water|lava|bubble_column|kelp|seagrass/.test(normalizeName(side.name))) { ok = false; break; } } if (!ok) break;
} if (ok && (!opts.solidRock || solid > 0)) return { foot, head }; } } return null; } function gravityNichePlan(bot, ctx, feet, now = equipmentNow(ctx)) {
return nichePlan(bot, feet, { ctx, now }); } function waterNichePlan(bot, feet) {
return nichePlan(bot, feet, { dy: [0, 1], rockRe: DRY_NICHE_ROCK_RE, solidCeiling: true, solidRock: true }); }
async function carveDryNiche(bot, ctx, niche) { let carved = 0; for (const cell of [niche.head, niche.foot]) {
const block = blockAt(bot, cell.x, cell.y, cell.z); if (!block) return { ok: false, carved }; if (isAirBlock(block)) continue;
const stone = bestStonePick(bot); if (!stone || pickRemainingUses(stone) <= 0) return { ok: false, carved };
if (normalizeName(bot?.heldItem?.name) !== "stone_pickaxe") {
await runEquipmentAction(bot, ctx, { type: "equip", item: "stone_pickaxe", destination: "hand" }).catch(() => null); }
if (normalizeName(bot?.heldItem?.name) !== "stone_pickaxe" || pickRemainingUses(bot.heldItem) <= 0) return { ok: false, carved };
const hadLock = !!bot._toolLock; bot._toolLock = true; try { if (typeof bot?.dig === "function") {
const ms = Math.max(3000, Math.min(20000, (Number(bot.digTime?.(block)) || 6000) + 2000));
await boundedCraftPromise(Promise.resolve().then(() => bot.dig(block, true)), ms, "dry niche dig timeout");
} else await runEquipmentAction(bot, ctx, { type: "dig", x: cell.x, y: cell.y, z: cell.z, timeoutMs: 9000 }); } catch {
return { ok: false, carved }; } finally { bot._toolLock = hadLock; } if (isAirBlock(blockAt(bot, cell.x, cell.y, cell.z))) carved += 1; }
const open = [niche.head, niche.foot].every((c) => isAirBlock(blockAt(bot, c.x, c.y, c.z))); return { ok: open, carved }; }

async function evacuateGravityColumn(bot, ctx, cur, memory) {
  const now = equipmentNow(ctx);
  if (suffocationHazardBanned(ctx, cur.x, cur.z, now) || hasGravityOverhead(bot, cur.x, cur.y, cur.z, 3)) {
    banSuffocationHazardColumn(ctx, cur.x, cur.z, { memory, y: cur.y, now });
  }
  rotateIronTunnel(memory);
  memory.moveFailures = {};
  clearIronTunnelVisitedNear(memory, cur, 4);
  const corridor = await relocateIronTunnelCorridor(bot, ctx, cur, memory, { maxSteps: 6 });
  if (corridor) return corridor;
  const stands = [];
  for (let dx = -3; dx <= 3; dx += 1) {
    for (let dz = -3; dz <= 3; dz += 1) {
      if (!dx && !dz) continue;
      const distance = Math.hypot(dx, dz);
      if (distance > 3.05) continue;
      const cell = { x: cur.x + dx, y: cur.y, z: cur.z + dz };
      if (!gravitySafeStand(bot, ctx, cell, now)) continue;
      stands.push({ ...cell, distance });
    }
  }
  stands.sort((a, b) => a.distance - b.distance);
  for (const target of stands.slice(0, 4)) {
    if (gotoBudgetLeft(ctx) <= 0) break;
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, {
        type: "goto", x: target.x, y: target.y, z: target.z,
        range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS,
      })
    );
    if (!moved?.ok) continue;
    const at = flooredEntityPosition(bot?.entity?.position) || target;
    if (hasGravityOverhead(bot, at.x, at.y, at.z, 3) || suffocationHazardBanned(ctx, at.x, at.z, equipmentNow(ctx))) continue;
    noteIronTunnelTrail(memory, at);
    clearIronTunnelVisitedNear(memory, at, 2);
    return acted(`evacuated gravity column to ${at.x},${at.y},${at.z}`, {
      phase: "nether_prep",
      reason: "relocate-iron-band",
    });
  }
  const niche = gravityNichePlan(bot, ctx, cur, now);
  if (niche) {
    let failed = false;
    for (const cell of [niche.head, niche.foot]) {
      if (isAirBlock(blockAt(bot, cell.x, cell.y, cell.z))) continue;
      const dug = await guardedDig(bot, ctx, cell, { timeoutMs: 8000, skipApproach: true, noApproach: true, action: "dig" });
      if (!dug.ok && !isAirBlock(blockAt(bot, cell.x, cell.y, cell.z))) {
        failed = true;
        break;
      }
    }
    if (!failed && gotoBudgetLeft(ctx) > 0) {
      const moved = await withoutPathDigging(bot, () =>
        runEquipmentAction(bot, ctx, {
          type: "goto", x: niche.foot.x, y: niche.foot.y, z: niche.foot.z,
          range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS,
        })
      );
      if (moved?.ok) {
        const at = flooredEntityPosition(bot?.entity?.position) || niche.foot;
        noteIronTunnelTrail(memory, at);
        clearIronTunnelVisitedNear(memory, at, 2);
        return acted(`carved a gravity niche at ${at.x},${at.y},${at.z}`, {
          phase: "nether_prep",
          reason: "relocate-iron-band",
        });
      }
    }
  }
  return null;
}

async function relocateIronTunnelCorridor(bot, ctx, cur, memory, options = {}) {
  const trail = Array.isArray(memory.trail) ? memory.trail : [];
  let currentIndex = -1;
  for (let i = trail.length - 1; i >= 0; i -= 1) {
    if (sameTrailPoint(trail[i], cur)) {
      currentIndex = i;
      break;
    }
  }
  // m2k2 #2: a wet pocket can drop the bot one cell below its recorded trail
  // (153,16,78 -> 153,15,78). Exact-Y equality then loses the whole corridor
  // and every escape returns null. A cell within one step of the trail is the
  // same trail.
  if (currentIndex < 0) {
    for (let i = trail.length - 1; i >= 0; i -= 1) {
      const point = trail[i];
      if (Math.hypot(point.x - cur.x, point.y - cur.y, point.z - cur.z) <= 1.6) {
        currentIndex = i;
        break;
      }
    }
  }
  if (currentIndex < 1) return null;
  // A retreat walks cells the bot already stood on, so the safe-band floor
  // must not trap it at y=13 (run 20261212_081042): never go below the current
  // level, but do not refuse the escape from below IRON_RELOCATE_MIN_Y either.
  const retreatFloorY = Number.isFinite(Number(options.minY))
    ? Number(options.minY)
    : Math.min(IRON_RELOCATE_MIN_Y, Math.floor(Number(cur?.y)) || IRON_RELOCATE_MIN_Y);
  // m2g: the band ceiling used to cap every retreat at y=32, so a flooded
  // descent at y=55 could not walk back up its own dry trail. A wet escape
  // passes a local maxY instead of relaxing the band invariant globally.
  const maxY = Number.isFinite(Number(options.maxY)) ? Number(options.maxY) : IRON_RELOCATE_MAX_Y;
  const requestedSteps = Number(options.maxSteps);
  const maxSteps = Math.min(Number.isFinite(requestedSteps) ? Math.max(1, Math.floor(requestedSteps)) : 10, currentIndex);
  let moved = 0;
  let skippedWet = 0;
  let endIndex = currentIndex;
  for (let index = currentIndex - 1; index >= 0 && moved < maxSteps; index -= 1) {
    if (gotoBudgetLeft(ctx) <= 0 || (moved > 0 && !equipBudgetLeft(ctx))) break;
    const target = trail[index];
    if (target.y < retreatFloorY || target.y > maxY) break;
    if (!retreatCellSafe(bot, target)) {
      // m2k2 #2: one flooded cell between the bot and its dry corridor is a
      // step to swim through, not a wall. Skip a bounded number of wet trail
      // cells and aim at the next dry one; lava/void still stops the retreat.
      if (floodedAt(bot, target) && skippedWet < 2) {
        skippedWet += 1;
        continue;
      }
      break;
    }
    const step = await withoutPathWater(bot, () =>
      runEquipmentAction(bot, ctx, { type: "goto", x: target.x, y: target.y, z: target.z, range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS })
    );
    if (!step?.ok) break;
    moved += 1;
    endIndex = index;
  }
  if (!moved) return null;

  memory.trail = trail.slice(0, endIndex + 1);
  const end = memory.trail[endIndex] || cur;
  const baseDirection = memory.lastDirIndex != null ? memory.lastDirIndex : memory.dirIndex;
  const perpendicular = [(baseDirection + 1) % IRON_TUNNEL_DIRECTIONS.length, (baseDirection + 3) % IRON_TUNNEL_DIRECTIONS.length];
  let chosen = perpendicular[0];
  for (const dirIndex of perpendicular) {
    const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
    if (tunnelCellCheck(bot, { x: end.x + dir.dx, y: end.y, z: end.z + dir.dz }).safe) {
      chosen = dirIndex;
      break;
    }
  }
  memory.dirIndex = chosen;
  clearIronTunnelVisitedNear(memory, end, 4);
  const dir = IRON_TUNNEL_DIRECTIONS[chosen];
  return acted(`relocated iron band back ${moved}m to ${end.x},${end.y},${end.z}; turned ${dir.name}`, {
    phase: "nether_prep",
    reason: "relocate-iron-band",
  });
}

async function withoutPathWater(bot, run) {
  const movements = bot?.pathfinder?.movements;
  const hadLiquidCost = !!movements && Object.prototype.hasOwnProperty.call(movements, "liquidCost");
  const previous = movements?.liquidCost;
  if (movements) movements.liquidCost = IRON_SURFACE_LIQUID_COST;
  try {
    return await withoutPathDigging(bot, run);
  } finally {
    if (movements) {
      if (hadLiquidCost) movements.liquidCost = previous;
      else delete movements.liquidCost;
    }
  }
}

function ironSurfaceStand(bot, x, z, top, bottom) {
  for (let y = top; y >= bottom; y -= 1) {
    const foot = blockAt(bot, x, y, z);
    const head = blockAt(bot, x, y + 1, z);
    const floor = blockAt(bot, x, y - 1, z);
    if (!foot || !head || !floor) return null;
    const footName = normalizeName(foot.name);
    const headName = normalizeName(head.name);
    const floorName = normalizeName(floor.name);
    if (isAirBlock(floor)) continue;
    if (PROBE_UNSAFE_RE.test(floorName) || FALLING_BLOCK_RE.test(floorName)) continue;
    const passable = (block, name) => isAirBlock(block) || /^(short_grass|tall_grass|fern|large_fern|dead_bush|vine)$/.test(name);
    if (!passable(foot, footName) || !passable(head, headName)) continue;
    return { x, y, z };
  }
  return null;
}

function ironSurfaceDescentSafe(bot, stand) {
  for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
    const foot = { x: stand.x + dx, y: stand.y - 1, z: stand.z + dz };
    if (!tunnelCellCheck(bot, foot).safe) continue;
    if (descentColumnHazard(bot, foot)) continue;
    return true;
  }
  return false;
}

function scanIronSurfaceStands(bot, cur) {
  const top = Math.floor(Number(cur.y)) + IRON_SURFACE_SCAN_UP;
  const bottom = Math.floor(Number(cur.y)) - IRON_SURFACE_SCAN_DOWN;
  const stands = [];
  for (let dx = -IRON_SURFACE_SCAN_MAX_RADIUS; dx <= IRON_SURFACE_SCAN_MAX_RADIUS; dx += 1) {
    for (let dz = -IRON_SURFACE_SCAN_MAX_RADIUS; dz <= IRON_SURFACE_SCAN_MAX_RADIUS; dz += 1) {
      const distance = Math.hypot(dx, dz);
      if (distance < IRON_SURFACE_SCAN_MIN_RADIUS || distance > IRON_SURFACE_SCAN_MAX_RADIUS) continue;
      const stand = ironSurfaceStand(bot, cur.x + dx, cur.z + dz, top, bottom);
      if (!stand) continue;
      if (!ironSurfaceDescentSafe(bot, stand)) continue;
      stands.push({ ...stand, distance });
    }
  }
  stands.sort((a, b) =>
    ((b.y >= IRON_SURFACE_PREFERRED_Y) - (a.y >= IRON_SURFACE_PREFERRED_Y)) || a.distance - b.distance
  );
  return stands;
}

function ironSurfaceTargetBanned(memory, target, now) {
  const key = caveTargetKey(target);
  if (!key) return false;
  memory.surfaceBans = memory.surfaceBans && typeof memory.surfaceBans === "object" && !Array.isArray(memory.surfaceBans) ? memory.surfaceBans : {};
  const at = Number(memory.surfaceBans[key]) || 0;
  if (!at) return false;
  if (now - at < IRON_SURFACE_BAN_TTL_MS) return true;
  delete memory.surfaceBans[key];
  return false;
}

function banIronSurfaceTarget(memory, target, now) {
  const key = caveTargetKey(target);
  if (!key) return;
  memory.surfaceBans = memory.surfaceBans && typeof memory.surfaceBans === "object" && !Array.isArray(memory.surfaceBans) ? memory.surfaceBans : {};
  memory.surfaceBans[key] = now;
  const entries = Object.entries(memory.surfaceBans);
  if (entries.length > IRON_SURFACE_BAN_MAX) {
    entries.sort((a, b) => (Number(a[1]) || 0) - (Number(b[1]) || 0));
    entries.slice(0, entries.length - IRON_SURFACE_BAN_MAX).forEach(([oldKey]) => delete memory.surfaceBans[oldKey]);
  }
}

async function relocateIronSurfaceDryLand(bot, ctx, cur, memory) {
  if (Math.floor(Number(cur?.y)) < IRON_SURFACE_RELOCATE_MIN_Y) return null;
  const now = equipmentNow(ctx);
  if (now < (Number(memory.surfaceRelocateCooldownUntil) || 0)) return null;
  const stands = scanIronSurfaceStands(bot, cur).filter((stand) => !ironSurfaceTargetBanned(memory, stand, now));
  let attempts = 0;
  for (const stand of stands) {
    if (attempts >= IRON_SURFACE_GOTO_ATTEMPTS || gotoBudgetLeft(ctx) <= 0) break;
    attempts += 1;
    const moved = await withoutPathWater(bot, () =>
      runEquipmentAction(bot, ctx, {
        type: "goto", x: stand.x, y: stand.y, z: stand.z,
        range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_SURFACE_GOTO_TIMEOUT_MS,
      })
    );
    if (!moved?.ok) {
      banIronSurfaceTarget(memory, stand, now);
      continue;
    }
    memory.surfaceRelocations = (Number(memory.surfaceRelocations) || 0) + 1;
    memory.lastSurfaceRelocation = { from: { x: cur.x, y: cur.y, z: cur.z }, to: { x: stand.x, y: stand.y, z: stand.z }, at: now };
    memory.surfaceRelocateCooldownUntil = 0;
    memory.moveFailures = {};
    clearIronTunnelVisitedNear(memory, stand, 4);
    noteIronTunnelTrail(memory, stand);
    return acted(`relocated iron band to dry surface ${stand.x},${stand.y},${stand.z} d=${stand.distance.toFixed(1)}`, {
      phase: "nether_prep",
      reason: "relocate-iron-band",
    });
  }

  // A roofed shoreline pocket (run #10 @133,62,103) has no canDig=false route to
  // open ground. Climb out along a dry stair with the stone pick instead.
  const escaped = await ascendIronBandStep(bot, ctx, cur, memory, {
    targetY: cur.y + IRON_SURFACE_ESCAPE_CELLS,
    reason: "relocate-iron-band",
    label: "carved dry surface escape",
  });
  if (escaped?.status === "acted") {
    memory.surfaceRelocations = (Number(memory.surfaceRelocations) || 0) + 1;
    memory.surfaceRelocateCooldownUntil = 0;
    return escaped;
  }
  memory.surfaceRelocateCooldownUntil = now + IRON_SURFACE_RELOCATE_COOLDOWN_MS;
  return null;
}

function ironDescentLadderLength(bot, ctx, cell, dir, memory, now) {
  if (!(Number(cell?.y) > IRON_TUNNEL_DESCENT_DONE_Y)) return 0;
  let from = { x: cell.x, y: cell.y, z: cell.z }, length = 0; const maxSteps = Math.min(26, Math.floor(Number(cell.y)) - IRON_TUNNEL_DESCENT_DONE_Y);
  const wet = (x, y, z) => wetBlock(blockAt(bot, x, y, z));
  for (let step = 0; step < maxSteps; step += 1) {
    const foot = ironTunnelFoot(dir, from, -1);
    if (foot.y < IRON_TUNNEL_MIN_Y || aquiferZoneBanned(memory, foot, now, ctx) || suffocationHazardBanned(ctx, foot.x, foot.z, now) || waterHazardColumnBanned(ctx, foot.x, foot.z, now) || ironTunnelCellBanned(memory, foot, now) || !tunnelCellCheck(bot, foot).safe || descentColumnHazard(bot, foot, from) !== null) break;
    let unsafe = false; for (let dy = -1; dy <= 3; dy += 1) unsafe = unsafe || wet(foot.x, foot.y + dy, foot.z);
    for (let dy = 0; dy <= 2 && !unsafe; dy += 1) for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { if (wet(foot.x + ox, foot.y + dy, foot.z + oz)) { unsafe = true; break; } }
    for (let dy = 2; dy >= 0 && !unsafe; dy -= 1) { const block = blockAt(bot, foot.x, foot.y + dy, foot.z); if (!block) { unsafe = true; break; } if (isAirBlock(block)) continue; const name = normalizeName(block.name); unsafe = PROBE_UNSAFE_RE.test(name) || PROBE_NO_DIG_RE.test(name) || isGravityBlock(block) || wetBlock(block) || requiredPickTierForBlock(name) > 1 || (IRON_ORE_RE.test(name) && computeIronAndFuelPlan(bot).ironNeed <= 0); }
    if (unsafe) break;
    length += 1; from = foot;
  }
  return length;
}
function rankIronDescendDirection(bot, ctx, cell, memory, now) {
  return IRON_TUNNEL_DIRECTIONS.map((dir, index) => ({ index, length: ironDescentLadderLength(bot, ctx, cell, dir, memory, now) })).sort((a, b) => b.length - a.length || a.index - b.index)[0].index;
}

async function relocateIronTunnelBypass(bot, ctx, cur, memory) {
  const now = equipmentNow(ctx);
  if (now < (Number(memory.bypassCooldownUntil) || 0)) return null;
  const baseDirection = memory.lastDirIndex != null ? memory.lastDirIndex : memory.dirIndex;
  const startDirection = (baseDirection + 1) % IRON_TUNNEL_DIRECTIONS.length;
  for (const dirIndex of orderedIronDirections(startDirection)) {
    const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
    const cell = { x: cur.x, y: cur.y, z: cur.z };
    let moved = 0;
    let dug = 0;
    const steps = Math.min(IRON_TUNNEL_BYPASS_CELLS, gotoBudgetLeft(ctx));
    for (let step = 0; step < steps; step += 1) {
      if (moved > 0 && !equipBudgetLeft(ctx)) break;
      const trial = await tryIronTunnelCell(bot, ctx, dir, cell, 0, memory, { ignoreVisited: true });
      if (!trial.ok) break;
      cell.x = trial.foot.x;
      cell.y = trial.foot.y;
      cell.z = trial.foot.z;
      moved += 1;
      dug += trial.dug || 0;
      memory.distance = (Number(memory.distance) || 0) + 1;
      markIronTunnelVisited(memory, trial.foot, dir);
      noteIronTunnelTrail(memory, trial.foot);
    }
    if (!moved) continue;
    memory.dirIndex = memory.descending === true && Number(cell.y) > IRON_TUNNEL_DESCENT_DONE_Y ? rankIronDescendDirection(bot, ctx, cell, memory, now) : (dirIndex + 1) % IRON_TUNNEL_DIRECTIONS.length;
    memory.lastDirIndex = dirIndex;
    memory.moveFailures = {};
    clearIronTunnelVisitedNear(memory, cell, 3);
    memory.bypassCooldownUntil = now + IRON_SURFACE_RELOCATE_COOLDOWN_MS;
    return acted(`relocated iron band dry bypass ${dir.name} +${moved}m to ${cell.x},${cell.y},${cell.z} dug=${dug}`, {
      phase: "nether_prep",
      reason: "relocate-iron-band",
    });
  }
  memory.bypassCooldownUntil = now + IRON_SURFACE_RELOCATE_COOLDOWN_MS;
  return null;
}

async function relocateIronTunnelDeadEnd(bot, ctx, cur, memory, options = {}) {
  const height = await relocateIronBandByHeight(bot, ctx, cur, memory);
  if (height) return height;
  const shaft = await relocateIronColumnDown(bot, ctx, cur, memory);
  if (shaft) return shaft;
  const corridor = await relocateIronTunnelCorridor(bot, ctx, cur, memory, options);
  if (corridor) return corridor;
  return await relocateIronTunnelBypass(bot, ctx, cur, memory);
}

const FLOOD_SEAL_FACES = {
  top: { x: 0, y: 1, z: 0 },
  north: { x: 0, y: 0, z: -1 },
  south: { x: 0, y: 0, z: 1 },
  east: { x: 1, y: 0, z: 0 },
  west: { x: -1, y: 0, z: 0 },
};

function floodedAt(bot, pos) {
  if (!pos) return false;
  const wet = (block) => !!block && /^(water|flowing_water)$/.test(normalizeName(block.name));
  return wet(blockAt(bot, pos.x, pos.y, pos.z)) || wet(blockAt(bot, pos.x, pos.y + 1, pos.z));
}

// m2g: once the bot is back on dry ground, plug the water cell it just left.
// The seal is always behind/beside the new cell and never in the bot's own
// feet/head column while it is still swimming.
async function sealFloodedTrailBehind(bot, ctx, from) {
  if (typeof bot?.placeBlock !== "function") return null;
  const target = { x: Math.floor(Number(from?.x)), y: Math.floor(Number(from?.y)) + 1, z: Math.floor(Number(from?.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return null;
  const wet = blockAt(bot, target.x, target.y, target.z);
  if (!wet || !/^(water|flowing_water)$/.test(normalizeName(wet.name))) return null;
  const here = flooredEntityPosition(bot?.entity?.position);
  if (!here || (target.x === here.x && target.z === here.z)) return null;
  const pos = bot.entity.position;
  const reach = Math.hypot(target.x + 0.5 - pos.x, target.y + 0.5 - pos.y, target.z + 0.5 - pos.z);
  if (reach > 4.2) return null;
  const item = inventoryItems(bot).find((it) =>
    /^(cobblestone|cobbled_deepslate|blackstone|dirt|stone)$/.test(normalizeName(it?.name)) && (Number(it?.count) || 0) > 0
  );
  if (!item) return null;
  const placement = ascendSupportPlacement(bot, target, item.name);
  const direction = placement ? FLOOD_SEAL_FACES[placement.face] : null;
  if (!direction) return null;
  const ref = blockAt(bot, target.x - direction.x, target.y - direction.y, target.z - direction.z);
  if (!ref) return null;
  return await controlled(ctx.control, ctx.token, async () => {
    try {
      await bot.equip?.(item, "hand");
      await bot.lookAt?.(new Vec3(target.x + 0.5, target.y + 0.5, target.z + 0.5), true).catch(() => {});
      await boundedCraftPromise(
        bot.placeBlock(ref, new Vec3(direction.x, direction.y, direction.z)),
        2600,
        "flood trail seal timeout"
      );
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err?.message || String(err) };
    }
  });
}

// m2k9: a dry 1x2 stand behind the wet front. The trail the bot already dug is
// preferred (0 penalty), then the bearing opposite the last tunnel heading.
function findWaterRetreatStand(bot, ctx, cur, memory, now = equipmentNow(ctx), minM = WATER_RETREAT_MIN_M) {
  const trail = Array.isArray(memory?.trail) ? memory.trail : [];
  const trailKeys = new Set(trail.map((point) => caveTargetKey(point)).filter(Boolean));
  const forward = memory?.lastDirIndex != null
    ? IRON_TUNNEL_DIRECTIONS[memory.lastDirIndex]
    : IRON_TUNNEL_DIRECTIONS[memory?.dirIndex || 0];
  const candidates = [];
  const limit = WATER_RETREAT_MAX_M;
  for (let dx = -limit; dx <= limit; dx += 1) {
    for (let dz = -limit; dz <= limit; dz += 1) {
      const horizontal = Math.hypot(dx, dz);
      if (horizontal < minM || horizontal > WATER_RETREAT_MAX_M) continue;
      for (const dy of [0, 1, -1, 2]) {
        const cell = { x: cur.x + dx, y: cur.y + dy, z: cur.z + dz };
        if (waterHazardColumnBanned(ctx, cell.x, cell.z, now)) continue;
        if (floodedAt(bot, cell)) continue;
        if (!retreatCellSafe(bot, cell)) continue;
        const key = caveTargetKey(cell);
        const onTrail = key && trailKeys.has(key);
        const behind = forward ? -(dx * forward.dx + dz * forward.dz) : 0;
        candidates.push({ ...cell, score: horizontal + Math.abs(dy) * 0.6 + (onTrail ? 0 : 2.5) + (behind > 0 ? 0 : 1.5) });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || null;
}

// Direct bounded steering (<= 4.2s) for the 1..8m dry retreat. When the
// pathfinder refuses a liquidCost=1000 start, this still moves the body; every
// control and the pathfinder goal are cleared in the finally block.
async function directWaterRetreatWalk(bot, ctx, target, ms = WATER_RETREAT_STEP_MS) {
  if (!target || typeof bot?.setControlState !== "function" || typeof bot?.look !== "function") return { ok: false, moved: 0 };
  return await controlled(ctx.control, ctx.token, async () => {
    const pos = bot?.entity?.position;
    if (!pos) return { ok: false, moved: 0 };
    const start = { x: pos.x, y: pos.y, z: pos.z };
    const center = { x: Number(target.x) + 0.5, y: Number(target.y), z: Number(target.z) + 0.5 };
    const closeEnough = () => {
      const now = bot?.entity?.position;
      return !!now && Math.hypot(now.x - center.x, now.z - center.z) <= 0.35 && Math.abs(now.y - center.y) <= 1.2;
    };
    const budget = Math.max(300, Math.min(Number(ms) || WATER_RETREAT_STEP_MS, WATER_RETREAT_STEP_MS));
    try {
      bot.pathfinder?.setGoal?.(null);
    } catch {
      /* pathfinder may not be ready */
    }
    try {
      const dx = center.x - pos.x;
      const dz = center.z - pos.z;
      await bot.look(Math.atan2(-dx, -dz), 0, false);
      bot.setControlState("jump", true);
      bot.setControlState("forward", true);
      const end = Date.now() + budget;
      while (!closeEnough() && Date.now() < end) await sleep(50);
    } catch {
      return { ok: false, moved: 0 };
    } finally {
      try {
        bot.setControlState("forward", false);
        bot.setControlState("sprint", false);
        bot.setControlState("jump", false);
      } catch {
        /* controls may be absent in a mock */
      }
      try {
        bot.pathfinder?.setGoal?.(null);
      } catch {
        /* pathfinder may not be ready */
      }
    }
    const endPos = bot?.entity?.position;
    const moved = endPos ? Math.hypot(endPos.x - start.x, endPos.y - start.y, endPos.z - start.z) : 0;
    return { ok: closeEnough() || moved >= 2, moved };
  });
}

// m2k9: the wet alternative to the gravel escape. It works even when the start
// cell itself is wet and the recorded trail is stale: ban the flooded column,
// walk 4..8m back to a dry stand (direct steering first), plug behind and turn
// into a fresh bearing instead of yielding no-safe-iron-tunnel.
async function retreatFromWaterStep(bot, ctx, cur, memory) {
  if (!cur || !memory) return null;
  if (!floodedAt(bot, cur)) return null;
  const now = equipmentNow(ctx);
  banWaterHazardColumn(ctx, cur.x, cur.z, { memory, y: cur.y, now });
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const side = { x: cur.x + dx, y: cur.y, z: cur.z + dz };
    if (!floodedAt(bot, side)) continue;
    banWaterHazardColumn(ctx, side.x, side.z, { memory, y: side.y, now });
  }
  memory.moveFailures = {};
  // A water retreat is a clean course change: drop every local escape cooldown
  // so the next beat can probe the newly chosen dry bearing immediately.
  memory.surfaceRelocateCooldownUntil = 0;
  memory.bypassCooldownUntil = 0;
  memory.floodEscapeCooldownUntil = 0;
  memory.ascentEscapeUntil = 0;
  if (ctx.state?.memory && typeof ctx.state.memory === "object") delete ctx.state.memory.routeStrategyHint;

  const target = findWaterRetreatStand(bot, ctx, cur, memory, now);
  let moved = target ? await directWaterRetreatWalk(bot, ctx, target, WATER_RETREAT_STEP_MS) : null;
  if (!moved?.ok && target && gotoBudgetLeft(ctx) > 0) {
    const goto = await withoutPathWater(bot, () =>
      runEquipmentAction(bot, ctx, {
        type: "goto", x: target.x, y: target.y, z: target.z,
        range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS,
      })
    );
    if (goto?.ok) moved = { ok: true, moved: 0 };
  }
  if (!moved?.ok) {
    // No reachable dry stand: still abandon the flooded face and turn. Returning
    // an acted retreat prevents the 34x no-safe-iron-tunnel loop of #18M.
    rotateIronTunnel(memory);
    clearIronTunnelVisitedNear(memory, cur, 4);
    return acted(`retreating from flooded tunnel cell ${cur.x},${cur.y},${cur.z}; no dry stand within ${WATER_RETREAT_MAX_M}m`, {
      phase: "nether_prep",
      reason: "water-retreat",
    });
  }
  await sealFloodedTrailBehind(bot, ctx, cur).catch(() => null);
  const at = flooredEntityPosition(bot?.entity?.position) || target || cur;
  const distance = Math.hypot(at.x - cur.x, at.z - cur.z);
  rotateIronTunnel(memory);
  clearIronTunnelVisitedNear(memory, at, 4);
  noteIronTunnelTrail(memory, at);
  const base = memory.lastDirIndex != null ? memory.lastDirIndex : memory.dirIndex;
  memory.dirIndex = (base + 1) % IRON_TUNNEL_DIRECTIONS.length;
  memory.waterRetreats = (Number(memory.waterRetreats) || 0) + 1;
  memory.lastWaterRetreat = { x: at.x, y: at.y, z: at.z, at: now };
  return acted(`retreated from water to ${at.x},${at.y},${at.z} (${distance.toFixed(1)}m); banned flooded direction; turned ${IRON_TUNNEL_DIRECTIONS[memory.dirIndex].name}`, {
    phase: "nether_prep",
    reason: "water-retreat",
  });
}

// m2g: run #13 @142,55,100 stood in a waterfall at y=55. All four tunnel
// bearings were water/hazard-banned, surface relocation starts at y=56, and
// the corridor retreat was capped at the Y=14..32 band, so every escape
// returned null and the planner looped `no-safe-iron-tunnel` until stall.
// A wet descent may now walk its own dry trail above the band, seal the cell
// it left and resume from that dry step.
async function escapeFloodedTrail(bot, ctx, cur, memory) {
  if (!floodedAt(bot, cur)) return null;
  const now = equipmentNow(ctx);
  if (now < (Number(memory.floodEscapeCooldownUntil) || 0)) return null;
  memory.floodEscapeCooldownUntil = now + IRON_SURFACE_RELOCATE_COOLDOWN_MS;
  const maxY = Math.floor(Number(cur.y)) + IRON_SURFACE_ESCAPE_CELLS;
  const retreat = await relocateIronTunnelCorridor(bot, ctx, cur, memory, { minY: Math.floor(Number(cur.y)), maxY });
  if (retreat) {
    await sealFloodedTrailBehind(bot, ctx, cur).catch(() => null);
    return retreat;
  }
  // Above the surface-relocation floor the existing m2d dry-stand/stair escape
  // is the better route (runs #10/#12 shoreline pockets); only a descent below
  // it needs the local upward carve here.
  if (Math.floor(Number(cur.y)) >= IRON_SURFACE_RELOCATE_MIN_Y) return null;
  const climbed = await ascendIronBandStep(bot, ctx, cur, memory, {
    targetY: maxY,
    reason: "relocate-iron-band",
    label: "escaped flooded descent",
  });
  if (climbed) {
    const at = flooredEntityPosition(bot?.entity?.position);
    if (at && !floodedAt(bot, at)) await sealFloodedTrailBehind(bot, ctx, cur).catch(() => null);
  }
  return climbed;
}

// m2k7: #18H never turned toward the veins it had already loaded; it drove the
// default north bearing and the distance counter did the rest. The initial
// heading is now scored by the dry loaded ore in the four orthogonal sectors.
function ironHeadingSectorDry(bot, me, dir) {
  for (let step = 1; step <= 3; step += 1) {
    for (const dy of [0, 1]) {
      const block = blockAt(bot, me.x + dir.dx * step, me.y + dy, me.z + dir.dz * step);
      if (!block) return false;
      if (PROBE_UNSAFE_RE.test(normalizeName(block.name))) return false;
    }
  }
  return true;
}

function chooseLoadedOreHeading(bot, ctx, me, plan) {
  if (typeof bot?.findBlocks !== "function") return null;
  const my = Number(me?.y);
  if (!Number.isFinite(my) || my < IRON_TUNNEL_MIN_Y || my > IRON_TUNNEL_MAX_Y) return null;
  const re = plan.ironNeed > 0 ? IRON_ORE_RE : plan.coalNeed > 0 ? COAL_ORE_RE : null;
  if (!re) return null;
  const memory = ctx?.state ? pruneUnreachableIronOres(unreachableIronOreMemory(ctx.state)) : null;
  const failBan = ctx?.state && typeof ctx.state === "object" ? ctx.state._oreFailBan || null : bot?._oreFailBan || null;
  const routeBan = ctx?.state && typeof ctx.state === "object" ? oreRouteBan(ctx.state) : null;
  let hits = [];
  try {
    hits = bot.findBlocks({
      matching: (block) => re.test(normalizeName(block?.name)),
      maxDistance: IRON_HEADING_SCAN_RADIUS,
      count: 96,
      ...(memory || failBan || routeBan
        ? { useExtraInfo: (hit) => !!hit?.position && !(memory && ironOreBlacklisted(memory, hit.position)) && !oreFailBanned(bot, ctx?.state, hit.position) && !oreRouteBanned(ctx?.state, hit.position) }
        : {}),
    }) || [];
  } catch {
    return null;
  }
  const scores = IRON_TUNNEL_DIRECTIONS.map(() => 0);
  for (const hit of hits) {
    const p = hit?.position || hit;
    if (!p) continue;
    const block = blockAt(bot, p.x, p.y, p.z);
    if (!block || !re.test(normalizeName(block.name))) continue;
    const y = Math.floor(Number(p.y));
    if (y < IRON_HEADING_MIN_Y || y > IRON_HEADING_MAX_Y) continue;
    if (!safeOreCell(bot, block)) continue;
    if (memory && ironOreBlacklisted(memory, p)) continue;
    if (oreRouteBanned(ctx?.state, p)) continue;
    if (oreFailBanned(bot, ctx?.state, p)) continue;
    const dx = Math.floor(Number(p.x)) - me.x;
    const dz = Math.floor(Number(p.z)) - me.z;
    const horizontal = Math.hypot(dx, dz);
    if (horizontal < IRON_HEADING_MIN_DISTANCE || horizontal > IRON_HEADING_SCAN_RADIUS) continue;
    const dirIndex = Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 1 : 3) : (dz > 0 ? 2 : 0);
    if (!ironHeadingSectorDry(bot, me, IRON_TUNNEL_DIRECTIONS[dirIndex])) continue;
    const vertical = Math.abs(y - me.y);
    scores[dirIndex] += 1 / Math.max(1, Math.hypot(horizontal, vertical));
  }
  let best = -1;
  for (let i = 0; i < scores.length; i += 1) {
    if (best < 0 || scores[i] > scores[best] + 1e-9) best = i;
  }
  if (best < 0 || scores[best] <= 0) return null;
  return { dirIndex: best, score: scores[best] };
}

function biasIronTunnelHeading(bot, ctx, me, memory, plan) {
  if (memory.headingBiased === true) return;
  const heading = chooseLoadedOreHeading(bot, ctx, me, plan);
  if (heading) {
    memory.dirIndex = heading.dirIndex;
    memory.lastDirIndex = null;
    memory.headingSource = "loaded-veins";
    // Only a real vein bias may open a fresh bearing; the default keeps the
    // already-proved dry corridor/visited set untouched.
    clearIronTunnelVisitedNear(memory, me, 2);
    ctx.log?.(`[tunnel] heading biased ${IRON_TUNNEL_DIRECTIONS[heading.dirIndex].name} score=${heading.score.toFixed(3)}`);
  } else {
    memory.headingSource = "dry-default";
  }
  memory.headingBiased = true;
}

// m2k7: after a capped leg, cut 4-5 dry cells sideways and turn 180 degrees so
// the next leg is a fresh parallel corridor. A blocked side picks the other
// perpendicular or the opposite unexplored quadrant instead of continuing the
// dead-straight 150+ block line.
function ironBranchLaneClear(bot, memory, cur, dir) {
  let cell = { x: cur.x, y: cur.y, z: cur.z };
  for (let step = 0; step < IRON_BRANCH_SHIFT_CELLS; step += 1) {
    const foot = { x: cell.x + dir.dx, y: cell.y, z: cell.z + dir.dz };
    if (ironTunnelCellVisited(memory, foot)) return false;
    if (!tunnelCellCheck(bot, foot).safe) return false;
    cell = foot;
  }
  return true;
}

async function driveIronTunnelBranch(bot, ctx, cur, memory, baseDirIndex) {
  const base = Number.isFinite(baseDirIndex) ? baseDirIndex : memory.dirIndex;
  const perpendicular = [(base + 1) % IRON_TUNNEL_DIRECTIONS.length, (base + 3) % IRON_TUNNEL_DIRECTIONS.length];
  const ordered = perpendicular.slice().sort(
    (a, b) => Number(ironBranchLaneClear(bot, memory, cur, IRON_TUNNEL_DIRECTIONS[b])) -
      Number(ironBranchLaneClear(bot, memory, cur, IRON_TUNNEL_DIRECTIONS[a]))
  );
  for (const sideIndex of ordered) {
    const dir = IRON_TUNNEL_DIRECTIONS[sideIndex];
    let cell = { x: cur.x, y: cur.y, z: cur.z };
    let moved = 0;
    let dug = 0;
    for (let step = 0; step < IRON_BRANCH_SHIFT_CELLS; step += 1) {
      if (gotoBudgetLeft(ctx) <= 0 || (moved > 0 && !equipBudgetLeft(ctx))) break;
      const trial = await tryIronTunnelCell(bot, ctx, dir, cell, 0, memory);
      if (!trial.ok) break;
      cell = { x: trial.foot.x, y: trial.foot.y, z: trial.foot.z };
      moved += 1;
      dug += trial.dug || 0;
      memory.distance = (Number(memory.distance) || 0) + 1;
      markIronTunnelVisited(memory, trial.foot, dir);
      noteIronTunnelTrail(memory, trial.foot);
    }
    if (!moved) continue;
    const reverseIndex = (base + 2) % IRON_TUNNEL_DIRECTIONS.length;
    let turnIndex = reverseIndex;
    // When the leg was inbound, 180 degrees points away from the anchor; the
    // outward fallback then turns back toward it along the fresh parallel lane.
    const anchor = memory.anchor;
    if (anchor) {
      const reverse = IRON_TUNNEL_DIRECTIONS[reverseIndex];
      const before = Math.hypot(cell.x - anchor.x, cell.z - anchor.z);
      const after = Math.hypot(cell.x + reverse.dx - anchor.x, cell.z + reverse.dz - anchor.z);
      if (after > before + 0.25 && ironBranchLaneClear(bot, memory, cell, IRON_TUNNEL_DIRECTIONS[base])) {
        turnIndex = base;
      }
    }
    memory.dirIndex = turnIndex;
    memory.lastDirIndex = sideIndex;
    memory.legDirIndex = null;
    memory.legCells = 0;
    memory.legStart = null;
    memory.branchGrace = IRON_BRANCH_GRACE_CELLS;
    memory.branches = (Number(memory.branches) || 0) + 1;
    memory.moveFailures = {};
    return acted(
      `branch-mining: leg ${IRON_TUNNEL_DIRECTIONS[base].name} capped at ${IRON_TUNNEL_LEG_MAX_CELLS}, shift ${dir.name} +${moved}m to ${cell.x},${cell.y},${cell.z}, turn ${IRON_TUNNEL_DIRECTIONS[turnIndex].name} dug=${dug}`,
      { phase: "nether_prep", reason: "branch-iron-band" }
    );
  }
  return null;
}

async function driveIronTunnel(bot, ctx, me, descending, options = {}) {
  const memory = ironTunnelMemory(ctx.state || {});
  const vertical = Number.isFinite(Number(options.vertical)) ? Math.sign(Number(options.vertical)) : descending ? -1 : 0;
  const maxCells = Math.max(1, Number(options.maxCells) || (descending ? IRON_DESCEND_CELLS_PER_STEP : IRON_TUNNEL_CELLS_PER_STEP));
  const reason = options.reason || (descending ? "descend-iron-band" : "tunnel-iron-band");
  const cur = { x: me.x, y: me.y, z: me.z };
  markIronTunnelVisited(memory, cur);
  noteIronTunnelTrail(memory, cur);
  // m2k4: never start a tunnel beat while the bot itself stands in a banned
  // column or under a gravity ceiling/falling block. The escape is the first
  // action of the beat; no dig is attempted on the spot.
  const startNow = equipmentNow(ctx);
  if (suffocationHazardBanned(ctx, cur.x, cur.z, startNow) || hasGravityOverhead(bot, cur.x, cur.y, cur.z, 3)) {
    const escaped = await evacuateGravityColumn(bot, ctx, cur, memory);
    if (escaped) return escaped;
    return waiting(`gravity column overhead at ${cur.x},${cur.y},${cur.z}; no safe evacuation cell yet`, {
      phase: "nether_prep",
      reason: "gravity-collapse",
    });
  }
  let advanced = 0;
  let dug = 0;
  let rotations = 0;
  let lastFailure = null;
  let lastToolResult = null;
  let deadEndFailures = null;
  let interruptedOre = null;
  let interruptedCoal = null;
  let gravityHazardDetected = false;

  // m2c: a due drop is handled once here, inside the bit, instead of breaking
  // the tunnel for a separate planner beat (run #9: 16 drop-junk bits, four
  // descend bits fragmented to 1.1s). The cooldown still prevents a second
  // shower after the same toss.
  if (junkDropDue(bot, ctx)) await dropJunkInline(bot, ctx);

  while (advanced < maxCells) {
    if (gotoBudgetLeft(ctx) <= 0) break;
    if (advanced > 0 && !equipBudgetLeft(ctx)) break;
    if (descending && vertical < 0 && cur.y <= IRON_TUNNEL_DESCENT_DONE_Y) break;
    let cellAdvanced = false;
    const failures = [];
    for (let attempt = 0; attempt < IRON_TUNNEL_DIRECTIONS.length; attempt += 1) {
      if (gotoBudgetLeft(ctx) <= 0) break;
      const dirIndex = memory.dirIndex % IRON_TUNNEL_DIRECTIONS.length;
      const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
      const trial = await tryIronTunnelCell(bot, ctx, dir, cur, vertical, memory, {
        ignoreVisited: options.ignoreVisited === true,
        minY: options.minY,
        maxY: options.maxY,
      });
      if (trial.ok) {
        cur.x = trial.foot.x;
        cur.y = trial.foot.y;
        cur.z = trial.foot.z;
        advanced += 1;
        dug += trial.dug || 0;
        memory.distance = (memory.distance || 0) + 1;
        memory.lastDirIndex = dirIndex;
        noteIronTunnelLegStep(memory, dirIndex, trial.foot);
        markIronTunnelVisited(memory, trial.foot, dir);
        noteIronTunnelTrail(memory, trial.foot);
        if (!floodedAt(bot, trial.foot)) aquiferNote(ctx, memory, "progress", trial.foot, equipmentNow(ctx));
        cellAdvanced = true;
        break;
      }
      dug += trial.dug || 0;
      lastFailure = trial;
      if (trial.result) lastToolResult = trial.result;
      failures.push({ ...trial, dirIndex, dir });
      // A banned/wet gravity column still retreats; dry columns were cleared above.
      const retreatGravity =
        trial.reason === "collapse" ||
        trial.gravityKind === "overhead" ||
        (trial.gravityKind === "self" && vertical === 0);
      if (retreatGravity) {
        gravityHazardDetected = true;
        break;
      }
      if (trial.result || !trial.rotate) break;
      rotateIronTunnel(memory);
      rotations += 1;
    }
    if (!cellAdvanced) {
      deadEndFailures = failures;
      break;
    }
    if (gravityHazardDetected) break;
    // m2k7: flat iron-band legs are bounded. The branch shifts sideways and
    // turns before the next cell, so the run never becomes a 577-block line.
    if (vertical === 0 && advanced > 0) {
      const branchReason = ironTunnelBranchReason(memory, cur);
      if (branchReason) {
        ctx.log?.(`[tunnel] branch due (${branchReason}) leg=${memory.legCells} anchor=${memory.anchor ? `${memory.anchor.x},${memory.anchor.z}` : "none"}`);
        const branched = await driveIronTunnelBranch(bot, ctx, cur, memory, memory.lastDirIndex);
        if (branched) return branched;
      }
    }
    if (advanced % IRON_ORE_SCAN_CELLS === 0) {
      // m2k #1: the 4m scan reads the shared arithmetic first. With no iron
      // deficit left it never selects iron_ore; if fuel is still owed, the
      // same cadence becomes a pure coal_ore scan.
      const plan = computeIronAndFuelPlan(bot);
      if (plan.ironNeed > 0) {
        interruptedOre = findSafeIronOre(bot, 32, ctx.state);
        if (interruptedOre?.position) break;
      } else if (plan.coalNeed > 0) {
        interruptedCoal = findSafeCoalOre(bot, 32, ctx.state);
        if (interruptedCoal?.position) break;
      }
    }
  }

  if (gravityHazardDetected) {
    const now = equipmentNow(ctx);
    if (Array.isArray(deadEndFailures) && deadEndFailures.length) {
      noteIronTunnelHazardFailures(memory, deadEndFailures, now);
    }
    const escaped = await evacuateGravityColumn(bot, ctx, cur, memory);
    if (escaped) return escaped;
    return waiting(`gravity collapse ahead of ${cur.x},${cur.y},${cur.z}; no dry retreat yet`, {
      phase: "nether_prep",
      reason: "gravity-collapse",
    });
  }

  if (advanced > 0 && !equipBudgetLeft(ctx)) return acted(`iron band tunnel paused at ${cur.x},${cur.y},${cur.z} (time budget) dug=${dug}`, { phase: "nether_prep", reason });
  if (lastToolResult) return lastToolResult;
  if (interruptedOre?.position) return await mineOreStep(bot, ctx, interruptedOre, "iron-ore");
  if (interruptedCoal?.position) return await mineOreStep(bot, ctx, interruptedCoal, "coal-ore");

  if (Array.isArray(deadEndFailures) && deadEndFailures.length) {
    noteIronTunnelHazardFailures(memory, deadEndFailures, equipmentNow(ctx));
  }
  const wet = floodedAt(bot, me);
  if (advanced === 0 && wet) {
    // m2g: never answer a submerged dead-end with no-safe-iron-tunnel. The dry
    // trail above this pocket is the immediate exit (run #13 @142,55,100).
    const flooded = await escapeFloodedTrail(bot, ctx, { x: me.x, y: me.y, z: me.z }, memory);
    if (flooded) return flooded;
  }

  // m2k2 #2: run #18A @153,16,78 probed E/S water, N a safe-looking stone whose
  // move failed, and stopped as "partially opened" without ever trying the dry
  // corridor behind it. A beat with zero advancement plus any water/hazard
  // failure is a wet dead-end: walk the already-carved dry trail back and turn
  // into fresh stone instead of yielding no-safe-iron-tunnel.
  const hazardDeadEnd =
    advanced === 0 &&
    Array.isArray(deadEndFailures) &&
    deadEndFailures.some((failure) =>
      ["water", "lava", "fire", "falling-block", "gravity-banned", "hazard-banned", "water-banned", "no-dig", "collapse", "no-visible-face"].includes(failure?.reason)
    );
  if (hazardDeadEnd && !options.corridorRetreatDone) {
    const corridor = await relocateIronTunnelCorridor(bot, ctx, { x: me.x, y: me.y, z: me.z }, memory);
    if (corridor) return corridor;
    if (!options.relocationAttempted && !deadEndFailures.some((failure) => failure?.reason === "water-banned")) {
      const relocated = await relocateIronTunnelDeadEnd(bot, ctx, { x: me.x, y: me.y, z: me.z }, memory, {
        maxY: wet ? Math.floor(me.y) + IRON_SURFACE_ESCAPE_CELLS : undefined,
      });
      if (relocated) return relocated;
    }
  }

  const rotationDeadEnd =
    advanced === 0 &&
    dug === 0 &&
    Array.isArray(deadEndFailures) &&
    deadEndFailures.length === IRON_TUNNEL_DIRECTIONS.length &&
    deadEndFailures.every((failure) => failure.rotate);
  if (rotationDeadEnd) {
    const physicalDeadEnd = deadEndFailures.some((failure) =>
      ["water", "lava", "fire", "falling-block", "no-dig", "collapse", "hazard-banned", "water-banned"].includes(failure?.reason)
    );
    if (physicalDeadEnd && !options.surfaceRelocateDone) {
      const surface = await relocateIronSurfaceDryLand(bot, ctx, { x: me.x, y: me.y, z: me.z }, memory);
      if (surface) return surface;
    }
    if (!options.visitedResetDone) {
      const resetDirIndex = chooseVisitedResetCandidate(bot, { x: me.x, y: me.y, z: me.z }, vertical, memory, deadEndFailures, options);
      if (resetDirIndex != null) {
        const cleared = clearIronTunnelVisitedNear(memory, { x: me.x, y: me.y, z: me.z }, 10);
        memory.dirIndex = resetDirIndex;
        memory.visitedResets = (memory.visitedResets || 0) + 1;
        memory.lastVisitedReset = { x: me.x, y: me.y, z: me.z, cleared };
        return await driveIronTunnel(bot, ctx, me, descending, { ...options, visitedResetDone: true, surfaceRelocateDone: true });
      }
    }
    if (!options.relocationAttempted) {
      const relocated = await relocateIronTunnelDeadEnd(bot, ctx, { x: me.x, y: me.y, z: me.z }, memory, {
        maxY: wet ? Math.floor(me.y) + IRON_SURFACE_ESCAPE_CELLS : undefined,
      });
      if (relocated) return relocated;
    }
  }

  const dir = IRON_TUNNEL_DIRECTIONS[memory.dirIndex % IRON_TUNNEL_DIRECTIONS.length];
  if (advanced > 0) {
    const mode = options.mode || (descending ? "descending" : "tunneling");
    return acted(`${mode} iron band ${dir.name} +${advanced}m y=${cur.y} dug=${dug} distance=${memory.distance}${rotations ? ` rotations=${rotations}` : ""}`, {
      phase: "nether_prep",
      reason,
    });
  }
  if (dug > 0) {
    return acted(`iron band tunnel partially opened y=${cur.y} dug=${dug}`, { phase: "nether_prep", reason });
  }
  if (lastFailure && !lastFailure.rotate) {
    return waiting(`iron tunnel ${descending ? "descent" : "advance"} failed: ${lastFailure.message || lastFailure.reason}`, {
      phase: "nether_prep",
      reason,
    });
  }
  return blocked(`iron tunnel unavailable: ${lastFailure?.message || lastFailure?.reason || "no safe direction"}`, { reason: "no-safe-iron-tunnel" });
}

function ascendSupportItem(bot) {
  for (const name of COBBLE_INPUTS) {
    const carried = inventoryItems(bot).find((item) => normalizeName(item?.name) === name && (Number(item?.count) || 0) > 0);
    if (carried) return name;
  }
  return null;
}

function ascendReferenceSolid(block) {
  return !!block && !isAirBlock(block) && !PROBE_UNSAFE_RE.test(normalizeName(block.name));
}

function ascendSupportPlacement(bot, pos, item) {
  const faces = [
    { face: "top", dx: 0, dy: 1, dz: 0 },
    { face: "north", dx: 0, dy: 0, dz: -1 },
    { face: "south", dx: 0, dy: 0, dz: 1 },
    { face: "east", dx: 1, dy: 0, dz: 0 },
    { face: "west", dx: -1, dy: 0, dz: 0 },
  ];
  for (const direction of faces) {
    const reference = blockAt(bot, pos.x - direction.dx, pos.y - direction.dy, pos.z - direction.dz);
    if (!ascendReferenceSolid(reference)) continue;
    return { type: "place", item, x: pos.x, y: pos.y, z: pos.z, face: direction.face, timeoutMs: 8000 };
  }
  return null;
}

// m1y: run 20261212_081042 froze at 191,13,104 with a stone roof at
// (191,15,104). ascendCellPlan/openAscendCell only carved the destination
// foot/head, but a +1 jump lifts the current head through curY+2 first, so
// pathfinder answered "no path" for every otherwise-open bearing. The cell at
// curY+2 (and the ceiling above it) is now part of the ascent contract.
function ascendHeadroomPlan(bot, cur) {
  const overhead = { x: cur.x, y: cur.y + 2, z: cur.z };
  const ceiling = { x: cur.x, y: cur.y + 3, z: cur.z };
  const overBlock = blockAt(bot, overhead.x, overhead.y, overhead.z);
  if (!overBlock) return { ok: false, reason: "unloaded", message: `unloaded ascent headroom ${overhead.x},${overhead.y},${overhead.z}` };
  const overName = normalizeName(overBlock.name);
  if (PROBE_UNSAFE_RE.test(overName)) {
    const reason = tunnelHazardReason(overName);
    return { ok: false, reason, message: `${reason} in ascent headroom ${overhead.x},${overhead.y},${overhead.z}` };
  }
  if (FALLING_BLOCK_RE.test(overName)) {
    return { ok: false, reason: "falling-block", message: `${overName} in ascent headroom ${overhead.x},${overhead.y},${overhead.z}` };
  }
  const ceilBlock = blockAt(bot, ceiling.x, ceiling.y, ceiling.z);
  if (!ceilBlock) return { ok: false, reason: "unloaded", message: `unloaded ascent ceiling ${ceiling.x},${ceiling.y},${ceiling.z}` };
  const ceilName = normalizeName(ceilBlock.name);
  if (PROBE_UNSAFE_RE.test(ceilName)) {
    const reason = tunnelHazardReason(ceilName);
    return { ok: false, reason, message: `${reason} above ascent headroom ${ceiling.x},${ceiling.y},${ceiling.z}` };
  }
  if (FALLING_BLOCK_RE.test(ceilName)) {
    return { ok: false, reason: "falling-block", message: `${ceilName} would collapse into the ascent headroom ${ceiling.x},${ceiling.y},${ceiling.z}` };
  }
  if (isAirBlock(overBlock)) return { ok: true, dig: 0, cell: null };
  if (PROBE_NO_DIG_RE.test(overName)) return { ok: false, reason: "no-dig", message: `impassable ${overName} at ${overhead.x},${overhead.y},${overhead.z}` };
  return { ok: true, dig: 1, cell: overhead };
}

// m2k3: an opened head cell under full sky light is the surface — stop the
// batch there instead of carving an unnecessary extra stair.
function ascentSurfaceReached(bot, cur) {
  const head = blockAt(bot, cur.x, cur.y + 1, cur.z);
  if (!head || !isAirBlock(head)) return false;
  const light = Number(head.skyLight);
  return Number.isFinite(light) && light >= 15;
}

async function clearAscendHeadroom(bot, ctx, cur) {
  const plan = ascendHeadroomPlan(bot, cur);
  if (!plan.ok) return plan;
  if (!plan.dig) return { ok: true, dug: 0 };
  const mined = await guardedDig(bot, ctx, plan.cell, { timeoutMs: 12000 });
  if (mined.result) return { ok: false, reason: activatedReason(mined.reason), message: mined.message, result: mined.result };
  if (!mined.ok) return { ok: false, reason: "dig-failed", message: mined?.message || "ascent headroom dig failed" };
  return { ok: true, dug: mined.dug || 0 };
}

function ascentMoveFailures(memory) {
  if (!memory.ascentMoveFailures || typeof memory.ascentMoveFailures !== "object" || Array.isArray(memory.ascentMoveFailures)) {
    memory.ascentMoveFailures = {};
  }
  return memory.ascentMoveFailures;
}

function ascentCellQuarantined(memory, foot, now) {
  const key = caveTargetKey(foot);
  if (!key) return false;
  const table = ascentMoveFailures(memory);
  const entry = table[key];
  if (!entry) return false;
  const until = Number(entry.until) || 0;
  if (until > now) return true;
  // until === 0 is the first failure: keep it so a second one can quarantine.
  if (until > 0) delete table[key];
  return false;
}

function noteAscentMoveFailure(memory, foot, now) {
  const key = caveTargetKey(foot);
  if (!key) return;
  const table = ascentMoveFailures(memory);
  const entry = table[key] && typeof table[key] === "object" ? table[key] : { count: 0, until: 0 };
  entry.count = (Number(entry.count) || 0) + 1;
  entry.until = entry.count >= ASCENT_MOVE_FAIL_LIMIT ? now + ASCENT_MOVE_FAIL_COOLDOWN_MS : 0;
  table[key] = entry;
}

function clearAscentMoveFailure(memory, foot) {
  const key = caveTargetKey(foot);
  if (key) delete ascentMoveFailures(memory)[key];
}

function ascendCellPlan(bot, foot, supportItem) {
  const head = { x: foot.x, y: foot.y + 1, z: foot.z };
  const floor = { x: foot.x, y: foot.y - 1, z: foot.z };
  let dig = 0;
  for (const [key, cell] of [["foot", foot], ["head", head]]) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { ok: false, reason: "unloaded", message: `unloaded ascent cell ${cell.x},${cell.y},${cell.z}` };
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name)) {
      const reason = tunnelHazardReason(name);
      return { ok: false, reason, message: `${reason} in ascent cell ${cell.x},${cell.y},${cell.z}` };
    }
    if (isGravityBlock(block)) {
      return { ok: false, reason: "falling-block", message: `${name} would collapse in ascent cell ${cell.x},${cell.y},${cell.z}` };
    }
    if (!isAirBlock(block)) {
      if (PROBE_NO_DIG_RE.test(name)) return { ok: false, reason: "no-dig", message: `impassable ${name} at ${cell.x},${cell.y},${cell.z}` };
      dig += 1;
    }
  }
  const floorBlock = blockAt(bot, floor.x, floor.y, floor.z);
  if (!floorBlock) return { ok: false, reason: "unloaded", message: `unloaded ascent floor ${floor.x},${floor.y},${floor.z}` };
  const floorName = normalizeName(floorBlock.name);
  if (PROBE_UNSAFE_RE.test(floorName)) {
    const reason = tunnelHazardReason(floorName);
    return { ok: false, reason, message: `${reason} under ascent cell ${floor.x},${floor.y},${floor.z}` };
  }
  let place = null;
  if (isAirBlock(floorBlock)) {
    if (!supportItem) return { ok: false, reason: "no-support", message: "no cobble support for ascent void" };
    place = ascendSupportPlacement(bot, floor, supportItem);
    if (!place) return { ok: false, reason: "no-support-reference", message: `no solid face for ascent support ${floor.x},${floor.y},${floor.z}` };
  }
  const ceiling = blockAt(bot, foot.x, foot.y + 2, foot.z);
  if (!ceiling) return { ok: false, reason: "unloaded", message: `unloaded ascent ceiling ${foot.x},${foot.y + 2},${foot.z}` };
  const ceilingName = normalizeName(ceiling.name);
  if (PROBE_UNSAFE_RE.test(ceilingName)) {
    const reason = tunnelHazardReason(ceilingName);
    return { ok: false, reason, message: `${reason} above ascent cell ${foot.x},${foot.y + 2},${foot.z}` };
  }
  if (isGravityBlock(ceiling) || hasGravityOverhead(bot, foot.x, foot.y, foot.z, 3)) {
    return { ok: false, reason: "falling-block", message: `gravity column above ascent cell ${foot.x},${foot.y + 2},${foot.z}` };
  }
  for (const base of [foot, head]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = base.x + dx;
      const z = base.z + dz;
      const side = blockAt(bot, x, base.y, z);
      if (!side) return { ok: false, reason: "unloaded", message: `unloaded ascent side ${x},${base.y},${z}` };
      const name = normalizeName(side.name);
      if (PROBE_UNSAFE_RE.test(name)) {
        const reason = tunnelHazardReason(name);
        return { ok: false, reason, message: `${reason} beside ascent cell ${x},${base.y},${z}` };
      }
    }
  }
  return { ok: true, dig, place };
}

async function openAscendCell(bot, ctx, foot) {
  const head = { x: foot.x, y: foot.y + 1, z: foot.z };
  let dug = 0;
  for (const cell of [head, foot]) {
    const block = blockAt(bot, cell.x, cell.y, cell.z);
    if (!block) return { ok: false, reason: "unloaded", message: `unloaded ascent block ${cell.x},${cell.y},${cell.z}`, dug };
    if (isAirBlock(block)) continue;
    const name = normalizeName(block.name);
    if (PROBE_UNSAFE_RE.test(name) || PROBE_NO_DIG_RE.test(name)) {
      return { ok: false, reason: "no-dig", message: `cannot dig ${name} at ${cell.x},${cell.y},${cell.z}`, dug };
    }
    const mined = await guardedDig(bot, ctx, cell, { timeoutMs: 12000 });
    if (mined.result) return { ok: false, reason: activatedReason(mined.reason), message: mined.message, result: mined.result, dug };
    if (!mined.ok) return { ok: false, reason: "dig-failed", message: mined?.message || "ascent dig failed", dug };
    dug += mined.dug || 0;
  }
  return { ok: true, dug };
}

export async function ascendIronBandStep(bot, ctx, me, memory, options = {}) {
  const firstOre = !options.skipOre && computeIronAndFuelPlan(bot).ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
  if (firstOre?.position) return await mineOreStep(bot, ctx, firstOre, "iron-ore");
  const targetY = Number.isFinite(Number(options.targetY)) ? Number(options.targetY) : IRON_ASCEND_TARGET_Y;
  const shift = Math.min(IRON_ASCEND_CELLS_PER_STEP, Math.max(0, targetY - me.y));
  if (shift < 1) return null;
  // m2k3: the climb reserve is settled before the first stair, never in the
  // middle of it (run #18B paid the craft detour at y=53). Two whole stone
  // picks are enough; only a real shortfall crafts the missing count.
  if (Number(me.y) <= ASCENT_PICK_PRESTART_MAX_Y) {
    const reserve = await ensureAscentStonePickReserve(bot, ctx);
    if (reserve) return reserve;
  }
  const cur = { x: me.x, y: me.y, z: me.z };
  markIronTunnelVisited(memory, cur);
  noteIronTunnelTrail(memory, cur);
  // m2k9: a wet ascent start retreats to a dry stand before probing stairs.
  // escapeFloodedTrail passes an explicit reason to keep its upward carve.
  if (!options.reason) {
    const wetRetreat = await retreatFromWaterStep(bot, ctx, cur, memory);
    if (wetRetreat) return wetRetreat;
  }
  let advanced = 0;
  let dug = 0;
  let placed = 0;
  let lastFailure = null;
  let interruptedOre = null;
  let surfaced = false;
  const failures = [];

  while (advanced < shift) {
    if (advanced > 0 && !equipBudgetLeft(ctx)) break;
    const headroom = await clearAscendHeadroom(bot, ctx, cur);
    if (!headroom.ok) {
      if (headroom.result) return headroom.result;
      lastFailure = headroom;
      failures.push({ reason: headroom.reason, message: headroom.message, rotate: true });
      break;
    }
    dug += headroom.dug || 0;
    const now = equipmentNow(ctx);
    let movedStep = false;
    let quarantined = 0;
    const candidates = [];
    for (const dirIndex of orderedIronDirections(memory.dirIndex)) {
      const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
      const foot = ironTunnelFoot(dir, cur, 1);
      if (ascentCellQuarantined(memory, foot, now)) {
        quarantined += 1;
        continue;
      }
      if (waterHazardColumnBanned(ctx, foot.x, foot.z, now)) {
        lastFailure = { reason: "water-banned", message: `water-banned ascent column ${foot.x},${foot.z}` };
        failures.push({ reason: "water-banned", message: lastFailure.message, rotate: true });
        continue;
      }
      if (aquiferZoneBanned(memory, foot, now, ctx)) {
        lastFailure = { reason: "aquifer-banned", message: `aquifer-banned ascent cell ${foot.x},${foot.y},${foot.z}` };
        failures.push({ reason: "aquifer-banned", message: lastFailure.message, rotate: true });
        continue;
      }
      const plan = ascendCellPlan(bot, foot, ascendSupportItem(bot));
      if (!plan.ok) {
        lastFailure = plan;
        failures.push({ reason: plan.reason, message: plan.message, rotate: true });
        continue;
      }
      candidates.push({ dirIndex, dir, foot, plan, cost: (plan.dig || 0) + (plan.place ? 1 : 0) });
    }
    candidates.sort((a, b) => a.cost - b.cost);
    if (!candidates.length && quarantined > 0) {
      failures.push({ reason: "move-failed", message: "every ascent stair is quarantined after failed moves", rotate: true });
    }
    for (const { dirIndex, dir, foot, plan } of candidates) {
      const opened = await openAscendCell(bot, ctx, foot);
      dug += opened.dug || 0;
      if (!opened.ok) {
        if (opened.result) return opened.result;
        lastFailure = opened;
        failures.push({ reason: opened.reason, message: opened.message, rotate: true });
        continue;
      }
      if (plan.place) {
        const support = await runEquipmentAction(bot, ctx, plan.place);
        if (!support?.ok) {
          lastFailure = { reason: "place-failed", message: support?.message || "ascent support placement failed" };
          failures.push({ reason: "place-failed", message: lastFailure.message, rotate: false });
          continue;
        }
        placed += 1;
      }
      if (gotoBudgetLeft(ctx) <= 0) break;
      const moved = await withoutPathDigging(bot, () =>
        runEquipmentAction(bot, ctx, { type: "goto", x: foot.x, y: foot.y, z: foot.z, range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS })
      );
      if (!moved?.ok) {
        lastFailure = { reason: "move-failed", message: moved?.message || "ascent move failed" };
        failures.push({ reason: "move-failed", message: lastFailure.message, rotate: true });
        noteAscentMoveFailure(memory, foot, now);
        continue;
      }
      clearAscentMoveFailure(memory, foot);
      cur.x = foot.x;
      cur.y = foot.y;
      cur.z = foot.z;
      advanced += 1;
      memory.distance = (memory.distance || 0) + 1;
      memory.dirIndex = dirIndex;
      memory.lastDirIndex = dirIndex;
      markIronTunnelVisited(memory, foot, dir);
      noteIronTunnelTrail(memory, foot);
      movedStep = true;
      if (ascentSurfaceReached(bot, cur)) surfaced = true;
      break;
    }
    if (!movedStep) break;
    if (surfaced) break;
    interruptedOre = !options.skipOre && computeIronAndFuelPlan(bot).ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
    if (interruptedOre?.position) break;
    if (junkDropDue(bot, ctx)) break;
  }

  if (interruptedOre?.position) return await mineOreStep(bot, ctx, interruptedOre, "iron-ore");
  if (advanced > 0) {
      if (cur.y >= IRON_TUNNEL_DESCENT_DONE_Y) memory.descending = false;
    const dir = IRON_TUNNEL_DIRECTIONS[memory.dirIndex % IRON_TUNNEL_DIRECTIONS.length];
    const label = options.label || "ascending iron band";
    return acted(`${label} ${dir.name} +${advanced}m y=${cur.y} dug=${dug}${placed ? ` supports=${placed}` : ""}`, {
      phase: "nether_prep",
      reason: options.reason || "ascend-iron-band",
    });
  }
  rotateIronTunnel(memory);
  // m1y: four hazard/blocked bearings must not become one point of
  // ascend→route-cooldown repetition: back out of the dead end first, then let
  // the next beat look for a dry stair from the retreat cell.
  const now = equipmentNow(ctx);
  const escapeReason = failures.some((failure) =>
    ["water", "lava", "fire", "falling-block", "no-dig", "move-failed", "water-banned"].includes(failure?.reason)
  );
  if (gotoBudgetLeft(ctx) <= 0) {
    return waiting(`iron band ascent goto budget spent at ${cur.x},${cur.y},${cur.z}`, { phase: "nether_prep", reason: options.reason || "ascend-iron-band" });
  }
  if (escapeReason && !options.noRelocate && now >= (Number(memory.ascentEscapeUntil) || 0)) {
    memory.ascentEscapeUntil = now + ASCENT_ESCAPE_COOLDOWN_MS;
    // m2k2 #2: when all four stairs at this cell are water (run #18A repeated
    // `water in ascent cell 154,16,78` for 265s), the dry trail back is the
    // first escape to try — not a vertical relocation that re-probes the same
    // flooded column.
    const corridor = await relocateIronTunnelCorridor(bot, ctx, cur, memory);
    if (corridor) return corridor;
    const relocated = await relocateIronTunnelDeadEnd(bot, ctx, cur, memory);
    if (relocated) return relocated;
  }
  return waiting(`iron band ascent unavailable: ${lastFailure?.message || lastFailure?.reason || "no safe upward direction"}`, {
    phase: "nether_prep",
    reason: options.reason || "ascend-iron-band",
  });
}

async function seekOpenCaveStep(bot, ctx, memory) {
  const now = equipmentNow(ctx);
  if (now < memory.caveCooldownUntil) return null;
  const cavity = findOpenCaveCavity(bot, 16, memory.caveBlocked, memory);
  if (!cavity?.position) return null;
  const pos = cavity.position;
  const key = caveTargetKey(pos);
  const moved = await withoutPathDigging(bot, () =>
    runEquipmentAction(bot, ctx, {
      type: "goto",
      x: pos.x,
      y: pos.y,
      z: pos.z,
      range: 2,
      timeoutMs: 15000,
    })
  );
  const finishedAt = Math.max(equipmentNow(ctx), Date.now());
  if (!moved?.ok) {
    if (key) memory.caveBlocked[key] = 1;
    memory.lastCaveSeek = { x: pos.x, y: pos.y, z: pos.z, at: finishedAt, unreachable: true, empty: false };
    return null;
  }
  noteVisitedCave(memory, pos, finishedAt);
  const at = flooredEntityPosition(bot?.entity?.position);
  if (at) noteIronTunnelTrail(memory, at);
  const ore = computeIronAndFuelPlan(bot).ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
  const empty = !ore?.position;
  memory.lastCaveSeek = { x: pos.x, y: pos.y, z: pos.z, at: finishedAt, unreachable: false, empty };
  if (empty) memory.caveCooldownUntil = Math.max(memory.caveCooldownUntil || 0, finishedAt + IRON_CAVE_COOLDOWN_MS);
  return acted(`moving to open cave cavity ${pos.x},${pos.y},${pos.z}${empty ? "; empty, tunneling next" : ""}`, {
    phase: "nether_prep",
    reason: "seek-cave-iron",
  });
}

function forcedTunnelRelocateRequested(ctx) {
  const state = ctx?.state;
  if (!state || typeof state !== "object") return false;
  return state._forceTunnelRelocate === true || state.memory?._forceTunnelRelocate === true;
}

function clearForcedTunnelRelocate(ctx) {
  const state = ctx?.state;
  if (!state || typeof state !== "object") return;
  delete state._forceTunnelRelocate;
  if (state.memory && typeof state.memory === "object") delete state.memory._forceTunnelRelocate;
}

// m2k6: the planner raises this after three stationary portal-supply waits.
// The supply beat consumes it once: drop junk / a sub-15-use pick, make one
// clean craft attempt, then climb if the craft is still impossible.
function forcedSupplyResolveRequested(ctx) {
  const state = ctx?.state;
  if (!state || typeof state !== "object") return false;
  return state._forceSupplyResolve === true || state.memory?._forceSupplyResolve != null;
}

function clearForcedSupplyResolve(ctx) {
  const state = ctx?.state;
  if (!state || typeof state !== "object") return;
  delete state._forceSupplyResolve;
  if (state.memory && typeof state.memory === "object") delete state.memory._forceSupplyResolve;
}

function gotoBudgetLeft(ctx) { const g = ctx?.gotoBudget; const cap = Number(g?.max); const max = Number.isFinite(cap) && cap >= 0 ? Math.floor(cap) : 2; return Math.max(0, max - (Number(g?.count) || 0)); }
function aquiferRead(memory) { const e = memory && memory._aquiferEscalate; return e && typeof e === "object" ? e : null; }
function aquiferState(memory) { let e = aquiferRead(memory); if (!e) e = memory._aquiferEscalate = { center: null, radius: AQUIFER_ZONE_RADIUS, until: 0, lowAir: 0, banned: 0, relocations: 0, escalatedAt: 0 };
e.radius = Math.max(AQUIFER_ZONE_RADIUS, Number(e.radius) || AQUIFER_ZONE_RADIUS); return e; } function aquiferDist(a, b) { if (!a || !b) return 0; const ax = Number(a.x), az = Number(a.z), bx = Number(b.x), bz = Number(b.z);
return [ax, az, bx, bz].every(Number.isFinite) ? Math.hypot(ax - bx, az - bz) : 0; } function aquiferEscalateNow(ctx, memory, e, now) {
if (!e || !e.center || e.escalatedAt) return e; e.escalatedAt = now; e.until = now + AQUIFER_ZONE_TTL_MS;
e.radius = Math.max(AQUIFER_ZONE_RADIUS, Number(e.radius) || AQUIFER_ZONE_RADIUS); e.x = Math.floor(Number(e.center.x));
e.y = Math.floor(Number(e.center.y)) || 0; e.z = Math.floor(Number(e.center.z));
e.escapeY = Math.min(48, Math.max(24, (Number.isFinite(Number(e.center.y)) ? Math.floor(Number(e.center.y)) : 15) + 10));
const old = (e.oldCells = e.oldCells && typeof e.oldCells === "object" ? e.oldCells : {});
const inZone = (x, z) => Math.hypot(Number(x) - e.x, Number(z) - e.z) <= e.radius; for (const key of Object.keys(memory.visited || {})) {
const p = tunnelCellKeyParts(key); if (p && p.x != null && p.z != null && p.y != null && inZone(p.x, p.z)) old[`${p.x},${p.y},${p.z}`] = 1;
} for (const p of memory.trail || []) if (inZone(p.x, p.z)) old[`${p.x},${p.y},${p.z}`] = 1;
for (const key of Object.keys(memory.hazardCells || {})) { const p = String(key).split(",").map(Number);
if (p.length === 3 && inZone(p[0], p[2])) old[key] = 1; }
Object.assign(memory, { moveFailures: {}, ascentMoveFailures: {}, surfaceRelocateCooldownUntil: 0, bypassCooldownUntil: 0, floodEscapeCooldownUntil: 0, ascentEscapeUntil: 0, branchGrace: 0 });
if (ctx && ctx.state && ctx.state.memory && typeof ctx.state.memory === "object") { delete ctx.state.memory.routeStrategyHint;
delete ctx.state.memory._forceTunnelRelocate; ctx.state.memory.aquiferEscalations = (Number(ctx.state.memory.aquiferEscalations) || 0) + 1;
} clearForcedTunnelRelocate(ctx);
if (typeof ctx?.log === "function") ctx.log(`[aquifer] escalated at ${e.x},${e.y},${e.z} r=${e.radius} until=${e.until}`); return e; }
function aquiferNote(ctx, memory, kind, cell, now) { const hit = aquiferRead(memory); if (kind === "progress") {
if (hit) hit.relocations = 0; return hit; } if (!cell) return hit; const e = aquiferState(memory);
if (!e.center) e.center = { x: Math.floor(Number(cell.x)), y: Math.floor(Number(cell.y)), z: Math.floor(Number(cell.z)), at: now };
else if (aquiferDist(e.center, cell) > e.radius) return e; if (kind === "banned") { const seen = (e.bannedSeen = e.bannedSeen && typeof e.bannedSeen === "object" ? e.bannedSeen : {}); const key = `${Math.floor(Number(cell.x))},${Math.floor(Number(cell.y))},${Math.floor(Number(cell.z))}`; if (!seen[key]) { seen[key] = 1; e.banned = (Number(e.banned) || 0) + 1; } }
else if (kind === "relocation") e.relocations = (Number(e.relocations) || 0) + 1;
if (!e.escalatedAt && ((Number(e.lowAir) || 0) >= AQUIFER_LOWAIR_LIMIT || (Number(e.banned) || 0) >= AQUIFER_BANNED_LIMIT || (Number(e.relocations) || 0) >= AQUIFER_RELOCATE_LIMIT)) aquiferEscalateNow(ctx, memory, e, now);
return e; } function aquiferSync(bot, ctx, memory, me, now) { let e = aquiferRead(memory);
if (e && ((e.escalatedAt && now >= (Number(e.until) || 0)) || (e.center && me && !floodedAt(bot, me) && aquiferDist(e.center, me) >= AQUIFER_RESITE_DISTANCE))) {
delete memory._aquiferEscalate; e = null; } const wh = ctx?.state?.memory?.waterHazardAt; const at = Number(wh?.at);
const fresh = !!wh && Number.isFinite(at) && at > (Number(e?.lastHazardAt) || 0); const submerged = !!me && floodedAt(bot, me);
if (!fresh && !submerged && !e) return null; e = aquiferState(memory); if (fresh) { e.lastHazardAt = at;
if (!e.center) e.center = { x: Math.floor(Number(wh.x)), y: Math.floor(Number(wh.y)), z: Math.floor(Number(wh.z)), at }; }
if (submerged && !e.center) e.center = { x: Math.floor(Number(me.x)), y: Math.floor(Number(me.y)), z: Math.floor(Number(me.z)), at: now };
if ((fresh || submerged) && e.center && aquiferDist(e.center, submerged ? me : wh) <= e.radius) { e.lowAir = (Number(e.lowAir) || 0) + 1;
if (!e.escalatedAt && e.lowAir >= AQUIFER_LOWAIR_LIMIT) aquiferEscalateNow(ctx, memory, e, now); } return e; }
function aquiferZoneBanned(memory, cell, now, ctx) { const zones = [aquiferRead(memory), ctx?.state?.memory?._aquiferEscalate];
const key = `${Math.floor(Number(cell.x))},${Math.floor(Number(cell.y))},${Math.floor(Number(cell.z))}`;
return zones.some((e) => {
if (!e || !e.escalatedAt || now >= (Number(e.until) || 0) || !e.center) return false;
return aquiferDist(e.center, cell) <= (Number(e.radius) || 0) && !!(e.oldCells && e.oldCells[key]); }); }
async function aquiferEscapeStep(bot, ctx, cur, memory, e) { const now = equipmentNow(ctx); const flooded = floodedAt(bot, cur); if (flooded) {
const pocket = findWaterRetreatStand(bot, ctx, cur, memory, now, 1); if (pocket) {
const moved = await directWaterRetreatWalk(bot, ctx, pocket, WATER_RETREAT_STEP_MS);
if (moved?.ok) return acted(`aquifer dry air ${pocket.x},${pocket.y},${pocket.z}`, { phase: "nether_prep", reason: "aquifer-escape" }); }
const niche = waterNichePlan(bot, cur); if (niche) { const carved = await carveDryNiche(bot, ctx, niche); if (carved.ok) {
const moved = await directWaterRetreatWalk(bot, ctx, niche.foot, Math.min(3600, WATER_RETREAT_STEP_MS));
if (!moved?.ok && gotoBudgetLeft(ctx) > 0) await withoutPathWater(bot, () => runEquipmentAction(bot, ctx, { type: "goto", x: niche.foot.x, y: niche.foot.y, z: niche.foot.z, range: IRON_TUNNEL_STEP_RANGE, timeoutMs: IRON_TUNNEL_STEP_TIMEOUT_MS }));
return acted(`aquifer dry niche ${niche.foot.x},${niche.foot.y},${niche.foot.z} dug=${carved.carved}`, { phase: "nether_prep", reason: "aquifer-escape" });
} } const stand = findWaterRetreatStand(bot, ctx, cur, memory, now); if (stand) {
const moved = await directWaterRetreatWalk(bot, ctx, stand, WATER_RETREAT_STEP_MS);
if (moved?.ok) return acted(`aquifer retreat to ${stand.x},${stand.y},${stand.z}`, { phase: "nether_prep", reason: "aquifer-escape" }); }
} const aim = Number(e.escapeY) || 24; let climbFail = null; if (cur.y < aim) {
const climbed = await ascendIronBandStep(bot, ctx, cur, memory, { targetY: aim, reason: "aquifer-escape", label: "escaped flooded aquifer", skipOre: true, noRelocate: true });
if (climbed?.status === "acted") return climbed; climbFail = climbed || null; if (climbFail && /aquifer-banned/i.test(String(climbFail.message || ""))) return climbFail; }
let best = Number.isInteger(memory.dirIndex) ? memory.dirIndex : 0; let bestScore = -Infinity;
for (let i = 0; i < IRON_TUNNEL_DIRECTIONS.length; i += 1) { const d = IRON_TUNNEL_DIRECTIONS[i];
const score = (cur.x - e.x) * d.dx + (cur.z - e.z) * d.dz; if (score > bestScore) { bestScore = score; best = i; } } memory.dirIndex = best;
memory.lastDirIndex = null; memory.moveFailures = {}; memory.branchGrace = IRON_BRANCH_GRACE_CELLS;
if (e.center && aquiferDist(e.center, cur) < AQUIFER_RESITE_DISTANCE) {
if (cur.y < aim && !climbFail) return waiting(`aquifer exit below safe horizon y=${cur.y}`,{ phase: "nether_prep", reason: "aquifer-escape" });
memory.trail = (Array.isArray(memory.trail) ? memory.trail : []).filter((p) => aquiferDist(e.center, p) > e.radius || Number(p.y) >= aim);
for (let offset = 0; offset < IRON_TUNNEL_DIRECTIONS.length && gotoBudgetLeft(ctx) > 0; offset += 1) {
const dirIndex = (best + offset) % IRON_TUNNEL_DIRECTIONS.length; const dir = IRON_TUNNEL_DIRECTIONS[dirIndex];
const trial = await tryIronTunnelCell(bot, ctx, dir, cur, 0, memory);
if (!trial.ok) continue;
const cell = trial.foot; memory.distance = (Number(memory.distance) || 0) + 1; memory.dirIndex = dirIndex; memory.lastDirIndex = dirIndex;
markIronTunnelVisited(memory, cell, dir); noteIronTunnelTrail(memory, cell);
return acted(`aquifer dry outward ${dir.name} to ${cell.x},${cell.y},${cell.z}`, { phase: "nether_prep", reason: "aquifer-escape" });
}
if (gotoBudgetLeft(ctx) <= 0) return waiting(`aquifer outward at ${cur.x},${cur.y},${cur.z}; goto budget spent`, { phase: "nether_prep", reason: "aquifer-escape" });
}
if (climbFail) return climbFail;
return flooded ? waiting(`aquifer flooded at ${cur.x},${cur.y},${cur.z}; dry niche unavailable`, { phase: "nether_prep", reason: "aquifer-escape" }) : waiting(`aquifer exit pending at ${cur.x},${cur.y},${cur.z}`, { phase: "nether_prep", reason: "aquifer-escape" }); }
async function consumeForcedTunnelRelocate(bot, ctx, cur, memory) { if (!forcedTunnelRelocateRequested(ctx)) return null;
const now = equipmentNow(ctx); const aquiferNow = aquiferSync(bot, ctx, memory, cur, now); clearForcedTunnelRelocate(ctx);
const state = ctx?.state; if (state?.memory && typeof state.memory === "object") { delete state.memory.routeStrategyHint;
state.memory.forcedTunnelRelocations = (Number(state.memory.forcedTunnelRelocations) || 0) + 1;
state.memory.lastForcedTunnelRelocate = { x: cur.x, y: cur.y, z: cur.z, at: now }; }
if (aquiferNow?.center && aquiferDist(aquiferNow.center, cur) <= aquiferNow.radius) aquiferNote(ctx, memory, "relocation", cur, now);
const escalated = aquiferRead(memory); if (escalated?.escalatedAt && now < Number(escalated.until || 0)) {
const escaped = await aquiferEscapeStep(bot, ctx, cur, memory, escalated); if (escaped) return escaped; }
const routeBan = oreRouteBan(ctx?.state);
if (routeBan && !(escalated?.escalatedAt && now < Number(escalated.until || 0))) {
let best = Number.isInteger(memory.dirIndex) ? memory.dirIndex : 0, bestScore = -Infinity;
for (let i = 0; i < IRON_TUNNEL_DIRECTIONS.length; i += 1) { const d = IRON_TUNNEL_DIRECTIONS[i]; const score = (cur.x - routeBan.x) * d.dx + (cur.z - routeBan.z) * d.dz; if (score > bestScore) { bestScore = score; best = i; } }
memory.dirIndex = best; memory.lastDirIndex = null; memory.moveFailures = {}; clearIronTunnelVisitedNear(memory, cur, 8); return null;
}
rotateIronTunnel(memory);
memory.moveFailures = {}; clearIronTunnelVisitedNear(memory, cur, 10);
const corridor = await relocateIronTunnelCorridor(bot, ctx, cur, memory); if (corridor) return corridor;
return await relocateIronTunnelDeadEnd(bot, ctx, cur, memory, { maxY: Math.floor(Number(cur.y)) + IRON_SURFACE_ESCAPE_CELLS }); }
export async function ironTunnelBandStep(bot, ctx) {
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!me) return blocked("iron tunnel unavailable: no position", { reason: "no-position" });
  // m2k #1: the band exists only to close an iron or fuel deficit. With both
  // at zero there is no legal target here at all.
  const plan = computeIronAndFuelPlan(bot);
  if (plan.ironNeed <= 0 && plan.coalNeed <= 0) return null;
  const memory = ironTunnelMemory(ctx.state || {});
  const now = equipmentNow(ctx);
  const aquifer = aquiferSync(bot, ctx, memory, me, now);
  if (aquifer?.escalatedAt && now < Number(aquifer.until || 0)) {
    const escaped = await aquiferEscapeStep(bot, ctx, me, memory, aquifer);
    if (escaped) return escaped;
  }
  const forced = await consumeForcedTunnelRelocate(bot, ctx, me, memory);
  if (forced) return forced;
  if (me.y < IRON_TUNNEL_MIN_Y) {
    return await ascendIronBandStep(bot, ctx, me, memory);
  }
  const routeHint = ctx.state?.memory?.routeStrategyHint;
  if (routeHint?.action === "change-strategy-or-level") {
    const baseDirection = memory.lastDirIndex != null ? memory.lastDirIndex : memory.dirIndex;
    memory.dirIndex = (baseDirection + 1) % IRON_TUNNEL_DIRECTIONS.length;
    memory.routeHintAppliedAt = routeHint.at || Date.now();
    clearIronTunnelVisitedNear(memory, me, 10);
    delete ctx.state.memory.routeStrategyHint;
  }
  if (me.y > IRON_TUNNEL_MAX_Y) memory.descending = true;
  if (me.y <= IRON_TUNNEL_DESCENT_DONE_Y) memory.descending = false;
  if (memory.descending !== true) {
    // m2k7: the iron-layer entry is the branch-mining anchor and the one place
    // the initial bearing is chosen from the dry loaded veins, not blind N.
    if (!memory.anchor) memory.anchor = { x: me.x, y: me.y, z: me.z };
    biasIronTunnelHeading(bot, ctx, me, memory, plan);
    const cave = await seekOpenCaveStep(bot, ctx, memory);
    if (cave) return cave;
  }
  if (memory.descending === true && plan.ironNeed > 0 && me.y > IRON_TUNNEL_MAX_Y) {
    const openIron = findOpenSurfaceIron(bot, ctx);
    const pos = openIron?.position || openIron;
    const oreMemory = pruneUnreachableIronOres(unreachableIronOreMemory(ctx.state));
    if (pos && !ironOreBlacklisted(oreMemory, pos) && !oreFailBanned(bot, ctx.state, pos) && !oreRouteBanned(ctx.state, pos) && oreAccessible(bot, openIron, dryReachCells(bot))) {
      return await mineOreStep(bot, ctx, openIron, "iron-ore");
    }
  }
  return await driveIronTunnel(bot, ctx, me, memory.descending === true);
}

function inventoryFreeSlots(bot) {
  const slots = bot?.inventory?.slots || [];
  let free = 0;
  for (let slot = 9; slot < 45; slot += 1) if (!slots[slot]) free += 1;
  return free;
}

const PICK_MAX_USES = { wooden_pickaxe: 59, golden_pickaxe: 32, stone_pickaxe: 131, iron_pickaxe: 250, diamond_pickaxe: 1561, netherite_pickaxe: 2031 };
const EQUIP_PICK_ANY_RE = /^(wooden|golden|stone|iron|diamond|netherite)_pickaxe$/;
const ORDINARY_DIG_RE = /^(stone|deepslate|cobblestone|cobbled_deepslate|granite|andesite|diorite|tuff|netherrack|coal_ore|deepslate_coal_ore|iron_ore|deepslate_iron_ore|nether_gold_ore)$/;
const ORE_VEIN_NAME_RE = /^(?:(?:deepslate_)?(?:coal|iron|copper|gold|redstone|lapis|diamond|emerald)_ore|nether_gold_ore|nether_quartz_ore|ancient_debris)$/;
const EQUIP_PICK_TIER = { wooden: 0, golden: 0, stone: 1, iron: 2, diamond: 3, netherite: 4 };
const EQUIP_PICK_COST_RANK = { stone_pickaxe: 0, wooden_pickaxe: 1, golden_pickaxe: 2, iron_pickaxe: 3, diamond_pickaxe: 4, netherite_pickaxe: 5 };
const PORTAL_PICK_MIN_USES = 96;

// m2k #4: minecraft-data 1.21.1 files iron_ore under
// `incorrect_for_wooden_tool`, a material table whose only multipliers belong
// to WOODEN tools. A stone pick (correct harvest tier) therefore fell back to
// speed 1 and paid 4550ms per ore instead of 1150ms. Copy the vanilla pickaxe
// multipliers into the incorrect_for_* tables for exactly the tools that can
// harvest the block — stone/iron/diamond/netherite, never wooden or golden.
// Runtime-only and idempotent: node_modules stays untouched, and the flag
// lives on the shared registry so the whole bot sees one patched table.
export function ensurePickaxeMaterialSpeeds(bot) {
  const registry = bot?.registry;
  if (!registry?.materials) return false;
  if (registry._m2kPickaxeMaterialSpeeds === true) return false;
  const base = registry.materials["mineable/pickaxe"];
  const tools = ["stone_pickaxe", "iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"];
  const materialNames = ["incorrect_for_wooden_tool", "incorrect_for_stone_tool", "incorrect_for_iron_tool"];
  if (base) {
    for (const materialName of materialNames) {
      const table = registry.materials[materialName];
      if (!table || typeof table !== "object") continue;
      for (const block of Object.values(registry.blocks || {})) {
        if (block?.material !== materialName || !block?.harvestTools) continue;
        for (const toolName of tools) {
          const toolId = registry.itemsByName?.[toolName]?.id;
          if (toolId == null || block.harvestTools[toolId] !== true) continue;
          const speed = Number(base[toolId]) || 0;
          if (speed > 0) table[toolId] = speed;
        }
      }
    }
  }
  registry._m2kPickaxeMaterialSpeeds = true;
  return true;
}

function pickRemainingUses(item) {
  const name = normalizeName(item?.name);
  const max = Number(item?.maxDurability) || PICK_MAX_USES[name] || 131;
  if (item?.durabilityUsed != null) return Math.max(0, max - Number(item.durabilityUsed));
  if (item?.durability != null) return Number(item.durability);
  return max;
}

function carriedTunnelPicks(bot) {
  return inventoryItems(bot).filter((item) => /^(stone|iron|diamond|netherite)_pickaxe$/.test(normalizeName(item?.name)));
}

export function carriedPickaxes(bot) {
  return inventoryItems(bot).filter((item) => EQUIP_PICK_ANY_RE.test(normalizeName(item?.name)));
}

function bestTunnelPickUses(bot) {
  return carriedTunnelPicks(bot).reduce((best, item) => Math.max(best, pickRemainingUses(item)), 0);
}

function hasIronTunnelPick(bot) {
  return carriedTunnelPicks(bot).length > 0;
}

function requiredPickTierForBlock(blockOrName) {
  const name = String(typeof blockOrName === "string" ? blockOrName : blockOrName?.name || "").replace(/^minecraft:/, "");
  if (/^(obsidian|crying_obsidian|ancient_debris|respawn_anchor)$/.test(name)) return 3;
  if (/^(?:deepslate_)?(?:diamond|emerald|gold|redstone)_ore$/.test(name)) return 2;
  if (/^(?:deepslate_)?(?:coal|iron|copper|lapis)_ore$/.test(name)) return 1;
  return 0;
}

// Ordinary rock must never spend the iron pick: the stone pick keeps the
// nether kit alive for obsidian/nether_gold_ore, while gold/redstone/diamond
// ore still escalates to iron. Pure helper so the policy is testable.
export function pickaxeForBlock(items, blockOrName) {
  const need = requiredPickTierForBlock(blockOrName);
  const picks = [];
  for (const item of Array.isArray(items) ? items : []) {
    const name = normalizeName(item?.name);
    if (!EQUIP_PICK_ANY_RE.test(name)) continue;
    if (pickRemainingUses(item) <= 0) continue;
    const tier = EQUIP_PICK_TIER[name.split("_")[0]] ?? -1;
    if (tier < need) continue;
    if (need <= 1 && tier >= 2) continue;
    picks.push(item);
  }
  picks.sort((a, b) =>
    (EQUIP_PICK_COST_RANK[normalizeName(a.name)] ?? 90) - (EQUIP_PICK_COST_RANK[normalizeName(b.name)] ?? 90) ||
    (Number(b.durabilityUsed) || 0) - (Number(a.durabilityUsed) || 0)
  );
  return picks[0] || null;
}

export async function equipCheapestPickForBlock(bot, ctx, blockOrName) {
  const pick = pickaxeForBlock(inventoryItems(bot), blockOrName);
  if (!pick) return null;
  if (normalizeName(bot?.heldItem?.name) === normalizeName(pick.name)) return pick;
  await runEquipmentAction(bot, ctx, { type: "equip", item: pick.name, destination: "hand" });
  return pick;
}

export async function equipCheapestPickaxe(bot, ctx) {
  return await equipCheapestPickForBlock(bot, ctx, "stone");
}

function bestStonePick(bot) {
  const picks = inventoryItems(bot).filter((item) => normalizeName(item?.name) === "stone_pickaxe" && pickRemainingUses(item) > 0);
  picks.sort((a, b) => pickRemainingUses(b) - pickRemainingUses(a));
  return picks[0] || null;
}

export function mostWornStonePick(bot) {
  const picks = inventoryItems(bot).filter((item) => normalizeName(item?.name) === "stone_pickaxe" && pickRemainingUses(item) > 0);
  picks.sort((a, b) => pickRemainingUses(a) - pickRemainingUses(b) || (a?.slot ?? 0) - (b?.slot ?? 0));
  return picks[0] || null;
}

function samePickItem(held, pick) {
  if (!held || !pick || normalizeName(held.name) !== normalizeName(pick.name) || pickRemainingUses(held) !== pickRemainingUses(pick)) return false;
  return pick.slot == null || held.slot == null || held.slot === pick.slot;
}

function stonePickTotalUses(bot) {
  return inventoryItems(bot).reduce(
    (sum, item) => sum + (normalizeName(item?.name) === "stone_pickaxe" ? pickRemainingUses(item) : 0),
    0
  );
}

function stonePickCount(bot) {
  return inventoryItems(bot).filter(
    (item) => normalizeName(item?.name) === "stone_pickaxe" && pickRemainingUses(item) > 0
  ).length;
}

// m2k3: settle the ascent reserve before the first stair — two whole stone
// picks are enough (>= 180 uses), and a shortfall crafts only the missing
// picks, never a fresh pair on top of a working one (run #18B carried six).
async function ensureAscentStonePickReserve(bot, ctx) {
  const uses = stonePickTotalUses(bot);
  if (uses >= ASCENT_PICK_RESERVE_MIN_USES) return null;
  if (!stonePickCraftPossible(bot)) return null;
  const held = Math.min(STONE_PICK_CRAFT_BATCH, stonePickCount(bot));
  const exactCount = Math.max(1, STONE_PICK_CRAFT_BATCH - held);
  const targetUses = Math.max(ASCENT_PICK_RESERVE_TARGET_USES, uses + exactCount * ASCENT_PICK_WHOLE_USES);
  return await ensureStonePickaxeStep(bot, ctx, targetUses, { stoneOnly: true, exactCount });
}

const MINE_REACH = 4.2;

// m2k2: mineflayer's `digFace === "raycast"` only probes the centre of the
// axis-selected faces. In a 1x2 tunnel the bot is centred on the ore's side
// (|delta| === 0.5 means that side is not even considered) and a stone corner
// over the face centre makes the whole cut answer `Block not in view` even
// though a corner of the face is open. The helpers below test every open face
// with the real prismarine-world raycast, including points offset from the
// face centre, and return a real hit on the target block.
const EYE_DIG_RANGE = 4.5;
const DIG_FACE_VECTORS = [
  new Vec3(0, -1, 0),
  new Vec3(0, 1, 0),
  new Vec3(0, 0, -1),
  new Vec3(0, 0, 1),
  new Vec3(-1, 0, 0),
  new Vec3(1, 0, 0),
];
const DIG_FACE_ENUM_VECTORS = new Map([
  [0, new Vec3(0, -1, 0)],
  [1, new Vec3(0, 1, 0)],
  [2, new Vec3(0, 0, -1)],
  [3, new Vec3(0, 0, 1)],
  [4, new Vec3(-1, 0, 0)],
  [5, new Vec3(1, 0, 0)],
]);
// m2k4: gravel/sand are never safe blockers; digging one, or the stone under
// one, drops the column on the bot (#18C at 90,15,166).
const SAFE_DIG_BLOCKER_RE = /^(stone|granite|diorite|andesite|deepslate|tuff|calcite|netherrack|basalt|smooth_basalt|blackstone|cobblestone|cobbled_deepslate|dirt)$/;

function digEyeVector(bot) {
  const eye = eyePosition(bot);
  if (!eye || ![eye.x, eye.y, eye.z].every(Number.isFinite)) return null;
  return new Vec3(eye.x, eye.y, eye.z);
}

function digFaceSampleOffsets() {
  return [0, 0.33, -0.33];
}

// Returns { hitPos, faceVec } for the first real ray hit on `block`, or null
// when the world cannot raycast (legacy doubles keep the old direct dig).
export function findVisibleDigFace(bot, block) {
  const p = block?.position;
  const world = bot?.world;
  if (!p || typeof world?.raycast !== "function") return null;
  const eye = digEyeVector(bot);
  if (!eye) return null;
  const target = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return null;
  const center = new Vec3(target.x + 0.5, target.y + 0.5, target.z + 0.5);
  for (const faceVec of DIG_FACE_VECTORS) {
    // A face is only open when its neighbour is loaded and not a fluid; an
    // unloaded neighbour is never assumed open.
    const neighbour = blockAt(bot, target.x + faceVec.x, target.y + faceVec.y, target.z + faceVec.z);
    if (!neighbour) continue;
    const neighbourName = normalizeName(neighbour.name);
    if (PROBE_UNSAFE_RE.test(neighbourName)) continue;
    if (!isAirBlock(neighbour) && neighbour.boundingBox === "block") continue;
    const faceCenter = center.clone().add(faceVec.clone().scale(0.5));
    const u = faceVec.x ? new Vec3(0, 1, 0) : new Vec3(1, 0, 0);
    const v = faceVec.x ? new Vec3(0, 0, 1) : faceVec.y ? new Vec3(0, 0, 1) : new Vec3(0, 1, 0);
    for (const su of digFaceSampleOffsets()) {
      for (const sv of digFaceSampleOffsets()) {
        const sample = faceCenter.clone().add(u.clone().scale(su)).add(v.clone().scale(sv));
        const dir = sample.clone().subtract(eye);
        const length = dir.norm();
        if (!(length > 0) || length > EYE_DIG_RANGE) continue;
        dir.normalize();
        let hit = null;
        try {
          hit = world.raycast(eye, dir, Math.min(EYE_DIG_RANGE, length + 0.05));
        } catch {
          hit = null;
        }
        if (!hit?.position) continue;
        if (Math.floor(hit.position.x) !== target.x || Math.floor(hit.position.y) !== target.y || Math.floor(hit.position.z) !== target.z) continue;
        const hitPos = hit.intersect
          ? new Vec3(Number(hit.intersect.x), Number(hit.intersect.y), Number(hit.intersect.z))
          : sample;
        const reach = eye.distanceTo(hitPos);
        if (!Number.isFinite(reach) || reach > EYE_DIG_RANGE) continue;
        const faceFromHit = DIG_FACE_ENUM_VECTORS.get(hit.face) || faceVec;
        return { hitPos, faceVec: faceFromHit, face: hit.face, reach };
      }
    }
  }
  return null;
}

function blockerNeighbourHazard(bot, block) {
  const p = block?.position;
  if (!p) return true;
  for (const [dx, dy, dz] of SIX_NEIGHBOR_DIRS) {
    const neighbour = blockAt(bot, p.x + dx, p.y + dy, p.z + dz);
    if (!neighbour) return true;
    if (PROBE_UNSAFE_RE.test(normalizeName(neighbour.name))) return true;
  }
  return false;
}

// m2k3: the blocking cells between the eye and a nearby ore. Sight-line cells
// come first (they are the actual obstruction), then the ore's own face
// neighbours; every candidate is a loaded ordinary stone/dirt block, all six
// of its neighbours are loaded and lava/water-free, and only an in-reach cell
// qualifies. At most three of these are cut before the vein is refused.
function nearbyOreBlockers(bot, oreBlock) {
  const p = oreBlock?.position;
  const eye = digEyeVector(bot);
  if (!p || !eye) return [];
  const target = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return [];
  const end = new Vec3(target.x + 0.5, target.y + 0.5, target.z + 0.5);
  const seen = new Set();
  const candidates = [];
  const consider = (x, y, z, line) => {
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (x === target.x && y === target.y && z === target.z) return;
    const block = blockAt(bot, x, y, z);
    if (!block || isAirBlock(block)) return;
    if (!SAFE_DIG_BLOCKER_RE.test(normalizeName(block.name))) return;
    if (isGravityBlock(block)) return;
    // The blocker itself must not be the support under a gravel/sand column.
    if (hasGravityOverhead(bot, x, y, z, 1)) return;
    if (blockerNeighbourHazard(bot, block)) return;
    const cell = { x, y, z };
    const reach = cellCenterDistance(bot, cell);
    if (!(reach <= MINE_REACH)) return;
    candidates.push({ block, cell, line, reach });
  };
  const steps = Math.max(1, Math.ceil(eye.distanceTo(end) / 0.2));
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    consider(
      Math.floor(eye.x + (end.x - eye.x) * t),
      Math.floor(eye.y + (end.y - eye.y) * t),
      Math.floor(eye.z + (end.z - eye.z) * t),
      true
    );
  }
  for (const [dx, dy, dz] of SIX_NEIGHBOR_DIRS) consider(target.x + dx, target.y + dy, target.z + dz, false);
  candidates.sort((a, b) => Number(b.line) - Number(a.line) || a.reach - b.reach);
  return candidates;
}

// The one solid block whose removal opens the first real sight line to the
// ore. Only a loaded, ordinary stone-like neighbour of the target is eligible;
// anything else is left to the caller, which refuses the cut instead of
// blind-digging into a corner (m2k2 #1).
function findDigBlocker(bot, block) {
  const p = block?.position;
  const world = bot?.world;
  if (!p || typeof world?.raycast !== "function") return null;
  const eye = digEyeVector(bot);
  if (!eye) return null;
  const target = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  const center = new Vec3(target.x + 0.5, target.y + 0.5, target.z + 0.5);
  const dir = center.clone().subtract(eye);
  const length = dir.norm();
  if (!(length > 0) || length > EYE_DIG_RANGE) return null;
  dir.normalize();
  let hit = null;
  try {
    hit = world.raycast(eye, dir, EYE_DIG_RANGE);
  } catch {
    return null;
  }
  if (!hit?.position) return null;
  const cell = { x: Math.floor(hit.position.x), y: Math.floor(hit.position.y), z: Math.floor(hit.position.z) };
  if (cell.x === target.x && cell.y === target.y && cell.z === target.z) return null;
  const adjacent = Math.abs(cell.x - target.x) + Math.abs(cell.y - target.y) + Math.abs(cell.z - target.z) === 1;
  if (!adjacent) return null;
  if (!SAFE_DIG_BLOCKER_RE.test(normalizeName(hit.name))) return null;
  const blocker = blockAt(bot, cell.x, cell.y, cell.z);
  if (!blocker) return null;
  if (isGravityBlock(blocker)) return null;
  if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, 1)) return null;
  if (blockerNeighbourHazard(bot, blocker)) return null;
  return blocker;
}

// m2k11: the bounded 3D-raycast corner-peel. The first real hit along the eye
// ray is by definition an occluder the player can see; it is only cut when all
// six neighbours are loaded and water/lava-free, its column carries no gravity
// block, and the cell is inside the 4.2m dig reach. Strictly stone-pick work.
function orePeelBlockerSafe(bot, block) {
  const p = block?.position;
  if (!p) return false;
  const name = normalizeName(block.name);
  if (!SAFE_DIG_BLOCKER_RE.test(name)) return false;
  if (isGravityBlock(block)) return false;
  const cell = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  if (![cell.x, cell.y, cell.z].every(Number.isFinite)) return false;
  if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, 3)) return false;
  if (blockerNeighbourHazard(bot, block)) return false;
  if (cellCenterDistance(bot, cell) > MINE_REACH) return false;
  return true;
}

function oreRaycastHit(bot, targetPoint) {
  const world = bot?.world;
  if (!world || typeof world.raycast !== "function") return null;
  const eye = digEyeVector(bot);
  if (!eye) return null;
  const dir = targetPoint.clone().subtract(eye);
  const length = dir.norm();
  if (!(length > 0.01)) return null;
  dir.normalize();
  let hit = null;
  try {
    hit = world.raycast(eye, dir, Math.min(EYE_DIG_RANGE, length + 0.05));
  } catch {
    hit = null;
  }
  if (!hit?.position) return null;
  const cell = {
    x: Math.floor(Number(hit.position.x)),
    y: Math.floor(Number(hit.position.y)),
    z: Math.floor(Number(hit.position.z)),
  };
  if (![cell.x, cell.y, cell.z].every(Number.isFinite)) return null;
  return { hit, cell, dir };
}

function oreFaceVecFromHit(hit, dir) {
  if (hit && DIG_FACE_ENUM_VECTORS.has(hit.face)) return DIG_FACE_ENUM_VECTORS.get(hit.face);
  if (!dir) return null;
  const ax = Math.abs(dir.x);
  const ay = Math.abs(dir.y);
  const az = Math.abs(dir.z);
  if (ax >= ay && ax >= az) return new Vec3(dir.x > 0 ? -1 : 1, 0, 0);
  if (ay >= ax && ay >= az) return new Vec3(0, dir.y > 0 ? -1 : 1, 0);
  return new Vec3(0, 0, dir.z > 0 ? -1 : 1);
}

function findOreCornerBlocker(bot, block) {
  const p = block?.position;
  const world = bot?.world;
  if (!p || typeof world?.raycast !== "function") return null;
  const eye = digEyeVector(bot);
  if (!eye) return null;
  const target = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return null;
  const cx = target.x + 0.5;
  const cy = target.y + 0.5;
  const cz = target.z + 0.5;
  const points = [new Vec3(cx, cy, cz)];
  const o = 0.42;
  for (const dx of [-o, 0, o]) {
    for (const dy of [-o, 0, o]) {
      for (const dz of [-o, 0, o]) {
        if (!dx && !dy && !dz) continue;
        points.push(new Vec3(cx + dx, cy + dy, cz + dz));
      }
    }
  }
  const found = [];
  const seen = new Set();
  for (const point of points) {
    const info = oreRaycastHit(bot, point);
    if (!info) continue;
    const { hit, cell, dir } = info;
    if (cell.x === target.x && cell.y === target.y && cell.z === target.z) continue;
    const key = `${cell.x},${cell.y},${cell.z}`;
    if (seen.has(key)) continue;
    const blocker = blockAt(bot, cell.x, cell.y, cell.z);
    if (!blocker) continue;
    if (!orePeelBlockerSafe(bot, blocker)) continue;
    seen.add(key);
    const hitPos = hit.intersect
      ? new Vec3(Number(hit.intersect.x), Number(hit.intersect.y), Number(hit.intersect.z))
      : point;
    const faceVec = oreFaceVecFromHit(hit, dir);
    const toOre = Math.hypot(cell.x - target.x, cell.y - target.y, cell.z - target.z);
    found.push({ blocker, cell, hitPos, faceVec, toOre, reach: cellCenterDistance(bot, cell) });
  }
  if (!found.length) return null;
  found.sort((a, b) => a.toOre - b.toOre || a.reach - b.reach);
  return found[0];
}

// m2k11: after the aperture opens into a 2-high niche, a 1-2 block safe step
// inside brings the deeper vein cells inside the 4.2m reach and out of the
// acute corner angle. Only already-open dry 2-high stands are entered.
async function stepIntoOreNiche(bot, ctx, target) {
  const beforeCell = { x: Math.floor(Number(target?.x)), y: Math.floor(Number(target?.y)), z: Math.floor(Number(target?.z)) };
  if (![beforeCell.x, beforeCell.y, beforeCell.z].every(Number.isFinite)) return { ok: false };
  const before = cellCenterDistance(bot, beforeCell);
  if (!(before > ORE_STEP_IN_MIN_DISTANCE)) return { ok: false, moved: 0 };
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!me) return { ok: false, moved: 0 };
  const stands = digStandCandidates(bot, beforeCell)
    .filter((stand) => {
      const step = Math.hypot(stand.x - me.x, stand.z - me.z);
      if (step > ORE_NICHE_STEP_MAX_M || step < 0.5) return false;
      if (hasGravityOverhead(bot, stand.x, stand.y + 1, stand.z, 2)) return false;
      return cellCenterDistance(bot, stand) < before - 0.25;
    });
  if (!stands.length) return { ok: false, moved: 0 };
  for (const stand of stands.slice(0, 2)) {
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, {
        type: "goto",
        x: stand.x + 0.5,
        y: stand.y,
        z: stand.z + 0.5,
        range: 0.7,
        timeoutMs: 3200,
      })
    );
    if (moved?.ok === false) continue;
    const after = cellCenterDistance(bot, beforeCell);
    if (after < before - 0.25) return { ok: true, stand, moved: stand.distanceTo(me), before, after };
  }
  return { ok: false, moved: 0 };
}

// m1t M1: actions.js starts its own goto(canDig=true) for any target farther
// than 4.2m, and that pathfinder leg lets mineflayer-pathfinder equip the
// reserved iron pick. A direct bot.dig with the already-seated stone pick
// never enters that prologue, so the pickaxe lock really holds.
async function digBlockDirect(bot, ctx, cell, block, options = {}) {
  const initialBlock = blockAt(bot, cell.x, cell.y, cell.z) || block;
  const initialName = normalizeName(initialBlock?.name);
  const requestedBudget = Math.max(500, Number(options.timeoutMs) || 12000);
  const budget = ORE_DIG_TARGET_RE.test(initialName)
    ? Math.min(requestedBudget, ORE_DIG_TIMEOUT_MS)
    : requestedBudget;
  let timedOut = false;
  let timer = null;
  const run = controlled(ctx.control, ctx.token, async () => {
    let live = blockAt(bot, cell.x, cell.y, cell.z) || block;
    if (isAirBlock(live)) return { ok: false, message: "block gone" };
    // m2k #4: patch the 1.21.1 pickaxe material table before mineflayer reads
    // digTime, so the stone pick really cuts iron_ore at the vanilla speed.
    ensurePickaxeMaterialSpeeds(bot);
    // m2k #2: a goal_reached can land mid-fall. Wait for a stable onGround and
    // dry eyes; on failure make exactly one bounded alignment step and retry.
    let ready = await waitForGroundedDigReady(bot, live);
    if (!ready.ready) {
      const at = flooredEntityPosition(bot?.entity?.position);
      if (at) {
        await withoutPathDigging(bot, () =>
          runEquipmentAction(bot, ctx, {
            type: "goto",
            x: at.x + 0.5,
            y: at.y,
            z: at.z + 0.5,
            range: 0.25,
            timeoutMs: DIG_ALIGN_TIMEOUT_MS,
          })
        ).catch(() => null);
      }
      ready = await waitForGroundedDigReady(bot, live);
    }
    if (!ready.ready) {
      return {
        ok: false,
        reason: "not-grounded",
        message: `dig ${normalizeName(live.name)} deferred: stance not stable (onGround=${ready.grounded === true}, wetEye=${ready.wetEye === true})`,
      };
    }
    live = blockAt(bot, cell.x, cell.y, cell.z) || live;
    if (isAirBlock(live)) return { ok: false, message: "block gone" };
    // m2k audit #2 #8: re-read all six orthogonal faces immediately before the
    // strike. A chunk that loaded during the approach can reveal lava (cancel)
    // or still be null (never dig into an unknown face).
    const neighborHazard = sixNeighborDigHazard(bot, live);
    if (neighborHazard) return { ok: false, reason: neighborHazard.reason, message: neighborHazard.message };
    // m2b71: a late water face or a gravity column above is unsafe too.
    if (blockerNeighbourHazard(bot, live)) return { ok: false, reason: "neighbor-hazard", message: `unsafe liquid neighbour at ${cell.x},${cell.y},${cell.z}` };
    if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, 1)) return { ok: false, reason: "falling-block", message: `gravity column above dig cell ${cell.x},${cell.y},${cell.z}` };
    // m2k2 #1: one strike helper shared by the target and its single safe
    // blocker. A real face vector is the third dig argument (forceLook stays
    // true); `forceLook === "ignore"` would silently reset the face to TOP.
    const strike = async (targetBlock, faceVec = null) => {
      const handName = normalizeName(bot?.heldItem?.name);
      const forbidIron = options.stoneOnly === true || requiredPickTierForBlock(targetBlock?.name || live?.name || initialName) <= 1;
      if (handName === "iron_pickaxe" && forbidIron) return { ok: false, reason: "no-dig", message: "iron_pickaxe is forbidden for this cut" };
      const dig = Promise.resolve()
        .then(() => (faceVec ? bot.dig(targetBlock, true, faceVec) : bot.dig(targetBlock, true)))
        .then(() => "done")
        .catch((err) => ({ error: err?.message || String(err) }));
      const guard = new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve("timeout");
        }, budget);
      });
      let outcome;
      try {
        outcome = await Promise.race([dig, guard]);
      } finally {
        clearTimeout(timer);
      }
      if (outcome === "done") return { ok: true, message: `dug ${normalizeName(targetBlock.name)}` };
      if (outcome === "timeout") {
        try {
          bot.stopDigging?.();
        } catch {
          /* the watchdog already ended the dig */
        }
        try {
          bot.clearControlStates?.();
        } catch {
          /* controls may be absent in a mock */
        }
        return { ok: false, message: `dig ${normalizeName(targetBlock.name)} timed out after ${budget}ms` };
      }
      return { ok: false, message: outcome?.error || "dig failed" };
    };
    // m2k11: a clean raycast + reach + grounded stance + confirmed stone pick
    // in hand are re-checked immediately before the ore strike. Any one miss
    // refuses the packet instead of hanging Paper for the whole timeout.
    const strikeOreChecked = async (targetBlock, visible) => {
      const tname = normalizeName(targetBlock?.name);
      if (ORE_DIG_TARGET_RE.test(tname)) {
        if (cellCenterDistance(bot, cell) > MINE_REACH) {
          return { ok: false, reason: "out-of-reach", message: `${tname} out of reach at ${cell.x},${cell.y},${cell.z}` };
        }
        if (botGroundKnown(bot) && bot.entity.onGround !== true) {
          const grounded = await waitForGroundedDigReady(bot, targetBlock, 450);
          if (!grounded.ready) {
            return { ok: false, reason: "not-grounded", message: `${tname} dig deferred: stance not stable` };
          }
        }
        const stone = bestStonePick(bot);
        if (stone && pickRemainingUses(stone) > 0 && normalizeName(bot?.heldItem?.name) !== "stone_pickaxe") {
          return {
            ok: false,
            reason: "pick-not-in-hand",
            message: `${tname} needs the stone_pickaxe in hand (held ${normalizeName(bot?.heldItem?.name) || "empty"})`,
          };
        }
      }
      await bot.lookAt?.(visible.hitPos, true).catch(() => {});
      return await strike(targetBlock, visible.faceVec);
    };
    const forced = options.forcedFace && options.forcedFace.faceVec
      ? { hitPos: options.forcedFace.hitPos || digEyeVector(bot), faceVec: options.forcedFace.faceVec, reach: cellCenterDistance(bot, cell) }
      : null;
    const visible = findVisibleDigFace(bot, live) || forced;
    if (visible) return await strikeOreChecked(live, visible);
    if (typeof bot?.world?.raycast === "function") {
      const liveName = normalizeName(live.name);
      const isOre = NEARBY_ORE_RE.test(liveName);
      // Non-ore blocks keep the previous single-blocker behaviour.
      if (!isOre && options.clearBlocker !== false) {
        const blocker = findDigBlocker(bot, live);
        if (blocker?.position) {
          const blockerCell = {
            x: Math.floor(Number(blocker.position.x)),
            y: Math.floor(Number(blocker.position.y)),
            z: Math.floor(Number(blocker.position.z)),
          };
          if (requiredPickTierForBlock(blocker.name) > 1) {
            return { ok: false, reason: "no-dig", message: `${normalizeName(blocker.name)} needs an iron-tier pick; the tunnel turns away to keep the iron_pickaxe pristine` };
          }
          const blockerPick = await equipCheapestPickForBlock(bot, ctx, blocker.name);
          if (blockerPick) {
            const cleared = await digBlockDirect(bot, ctx, blockerCell, blocker, {
              ...options,
              clearBlocker: false,
              timeoutMs: Math.min(budget, ORE_DIG_TIMEOUT_MS),
            });
            if (cleared.ok) {
              const refreshed = blockAt(bot, cell.x, cell.y, cell.z) || live;
              if (isAirBlock(refreshed)) return { ok: false, message: "block gone" };
              if (options.stoneOnly === true && requiredPickTierForBlock(refreshed.name) > 1) return { ok: false, reason: "no-dig", message: `${normalizeName(refreshed.name)} needs an iron-tier pick; stoneOnly refuses the iron_pickaxe` };
              const orePick = await equipCheapestPickForBlock(bot, ctx, refreshed.name);
              if (!orePick) return { ok: false, reason: "pick-missing", message: `no pickaxe for ${normalizeName(refreshed.name)}` };
              const reopened = findVisibleDigFace(bot, refreshed);
              if (reopened) return await strikeOreChecked(refreshed, reopened);
            }
          }
        }
      }
      // m2k11: bounded 3D-raycast corner-peel for each ore block of the vein.
      // At most 3 expose rocks per ore cell and 6 per vein, strictly stone pick.
      if (isOre && options.clearBlocker !== false && options.noCornerPeel !== true) {
        const shared = options.orePeelBudget && typeof options.orePeelBudget === "object" ? options.orePeelBudget : null;
        const budgetRef = shared || { remaining: ORE_CORNER_PEEL_PER_VEIN_MAX, byCell: {} };
        if (!budgetRef.byCell || typeof budgetRef.byCell !== "object") budgetRef.byCell = {};
        const oreKey = caveTargetKey(cell);
        const attempted = new Set();
        for (let cut = 0; cut < ORE_CORNER_PEEL_PER_ORE_MAX; cut += 1) {
          const used = Number(budgetRef.byCell[oreKey]) || 0;
          if (used >= ORE_CORNER_PEEL_PER_ORE_MAX) break;
          if ((Number(budgetRef.remaining) || 0) <= 0) break;
          const stone = bestStonePick(bot);
          if (!stone || pickRemainingUses(stone) <= 0) break;
          const found = findOreCornerBlocker(bot, live);
          if (!found?.blocker?.position) break;
          const bkey = `${found.cell.x},${found.cell.y},${found.cell.z}`;
          if (attempted.has(bkey)) break;
          attempted.add(bkey);
          const blockerPick = await equipCheapestPickForBlock(bot, ctx, found.blocker.name);
          if (!blockerPick) break;
          if (normalizeName(bot?.heldItem?.name) !== "stone_pickaxe") {
            try {
              await controlled(ctx.control, ctx.token, async () => {
                await bot.equip(stone, "hand");
              });
            } catch {
              /* the equip attempt itself is the confirmation below */
            }
          }
          if (normalizeName(bot?.heldItem?.name) !== "stone_pickaxe") break;
          const cleared = await digBlockDirect(bot, ctx, found.cell, found.blocker, {
            ...options,
            clearBlocker: false,
            noCornerPeel: true,
            timeoutMs: ORE_DIG_TIMEOUT_MS,
            forcedFace: found.faceVec ? { hitPos: found.hitPos, faceVec: found.faceVec } : null,
          });
          const blockerCellNow = blockAt(bot, found.cell.x, found.cell.y, found.cell.z);
          if (!cleared.ok && blockerCellNow && !isAirBlock(blockerCellNow)) break;
          budgetRef.byCell[oreKey] = used + 1;
          budgetRef.remaining = Math.max(0, (Number(budgetRef.remaining) || 0) - 1);
          const refreshed = blockAt(bot, cell.x, cell.y, cell.z) || live;
          if (isAirBlock(refreshed)) return { ok: false, message: "block gone" };
          if (options.stoneOnly === true && requiredPickTierForBlock(refreshed.name) > 1) return { ok: false, reason: "no-dig", message: `${normalizeName(refreshed.name)} needs an iron-tier pick; stoneOnly refuses the iron_pickaxe` };
          const reopened = findVisibleDigFace(bot, refreshed);
          if (reopened) {
            const orePick = await equipCheapestPickForBlock(bot, ctx, refreshed.name);
            if (!orePick) return { ok: false, reason: "pick-missing", message: `no pickaxe for ${normalizeName(refreshed.name)}` };
            return await strikeOreChecked(refreshed, reopened);
          }
        }
      }
      return {
        ok: false,
        reason: "no-visible-face",
        message: `no visible face for ${normalizeName(live.name)} at ${cell.x},${cell.y},${cell.z}`,
      };
    }
    // Test doubles without a world raycast cannot answer the visibility
    // question; keep the pre-m2k2 direct dig rather than inventing a face.
    return await strike(live, null);
  });
  let result;
  try {
    result = await run.catch((err) => ({ ok: false, message: err?.message || String(err) }));
  } finally {
    if (timedOut) {
      try {
        bot.stopDigging?.();
      } catch {
        /* the watchdog already ended the dig */
      }
      try {
        bot.clearControlStates?.();
      } catch {
        /* controls may be absent in a mock */
      }
    }
  }
  return result;
}

function digStandCellOpen(bot, cell) {
  const foot = blockAt(bot, cell.x, cell.y, cell.z);
  const head = blockAt(bot, cell.x, cell.y + 1, cell.z);
  const floor = blockAt(bot, cell.x, cell.y - 1, cell.z);
  if (!foot || !head || !floor) return false;
  if (foot.boundingBox === "block" || head.boundingBox === "block") return false;
  if (PROBE_UNSAFE_RE.test(normalizeName(foot.name)) || PROBE_UNSAFE_RE.test(normalizeName(head.name))) return false;
  if (floor.boundingBox !== "block" || PROBE_UNSAFE_RE.test(normalizeName(floor.name))) return false;
  return true;
}

function digStandDistance(target, stand) {
  return Math.hypot(target.x + 0.5 - (stand.x + 0.5), target.y + 0.5 - stand.y, target.z + 0.5 - (stand.z + 0.5));
}

function digStandCandidates(bot, target) {
  const out = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (const dy of [1, 0, -1, 2]) {
      const cell = { x: target.x + dx, y: target.y + dy, z: target.z + dz };
      if (!digStandCellOpen(bot, cell)) continue;
      const d = digStandDistance(target, cell);
      if (d > MINE_REACH - 0.25) continue;
      out.push({ ...cell, d });
    }
  }
  return out.sort((a, b) => a.d - b.d);
}

// m1u: run 20261212_041234 died on "cannot reach the dig target with
// canDig=false" at @104,32,74 with the coal seam two stone blocks away. The old
// carve loop could only cut cells that were already inside reach and first
// asked pathfinder to walk into the solid cell, so a vein past 4.2m never
// opened. The step tunnel cuts the blocking 1x2 (plus the third cell on an
// upward step) with the stone pick and then makes exactly one canDig=false step
// onto the freed cell.
// m1w: run 20261212_060921 refused six veins on Y=15..16 because the step was
// always flat: the targeted ore sat +3/+4 above or -5 below the tunnel, so the
// horizontal walk could never bring it inside 4.2m. Stair one block per step
// toward the target (max 3 cuts) so vertical/diagonal veins close both gaps.
function approachStepCell(bot, target) {
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!me) return null;
  const dx = target.x - me.x;
  const dz = target.z - me.z;
  const dy = target.y - me.y;
  if (!dx && !dz) return dy ? { x: me.x, y: me.y + Math.sign(dy), z: me.z, vertical: Math.sign(dy) } : null;
  const vertical = dy >= 1 ? 1 : dy <= -1 ? -1 : 0;
  if (Math.abs(dx) >= Math.abs(dz)) {
    return { x: me.x + Math.sign(dx), y: me.y + vertical, z: me.z, vertical };
  }
  return { x: me.x, y: me.y + vertical, z: me.z + Math.sign(dz), vertical };
}

// A step cut beside/under an aquifer floods the approach exactly like the
// tunnel breach that fed the death @158,14,87. Check the cell and its open
// faces (including the ceiling we are about to open) before the stone pick
// touches them.
function approachCellHazard(bot, cell) {
  const own = blockAtPosition(bot, cell);
  if (!own) return "unloaded approach cell";
  if (PROBE_UNSAFE_RE.test(normalizeName(own.name))) {
    return `${normalizeName(own.name)} in approach cell ${cell.x},${cell.y},${cell.z}`;
  }
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
    const side = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz);
    if (!side) return "unloaded approach side";
    const name = normalizeName(side.name);
    if (PROBE_UNSAFE_RE.test(name)) return `${name} beside approach cell ${cell.x},${cell.y},${cell.z}`;
    if (dy > 0 && FALLING_BLOCK_RE.test(name)) return `${name} above approach cell ${cell.x},${cell.y},${cell.z}`;
  }
  return null;
}

async function carveApproachStep(bot, ctx, target) {
  const step = approachStepCell(bot, target);
  if (!step) return { ok: false, message: "no step toward the dig target" };
  const me = flooredEntityPosition(bot?.entity?.position);
  const cells = [step, { x: step.x, y: step.y + 1, z: step.z }];
  if (step.vertical > 0) {
    // A jump onto the new stair needs the ceiling above the CURRENT head
    // opened too (2-high corridors cannot step up) plus 3-cell clearance at
    // the destination.
    if (me) cells.push({ x: me.x, y: me.y + 2, z: me.z });
    cells.push({ x: step.x, y: step.y + 2, z: step.z });
  } else if (step.vertical < 0) {
    // The pathfinder drop move checks the whole destination column
    // (curY+1, curY, curY-1); open its top or the canDig=false step fails.
    cells.push({ x: step.x, y: step.y + 2, z: step.z });
  }
  for (const c of cells) {
    if (isAirBlock(blockAtPosition(bot, c))) continue;
    // The cut itself must stay inside reach; an out-of-reach cell would drag
    // actions.js into its own goto(canDig=true) and the reserved iron pick.
    if (cellCenterDistance(bot, c) > MINE_REACH) return { ok: false, message: "step cell out of reach" };
    const hazard = approachCellHazard(bot, c);
    if (hazard) return { ok: false, message: hazard };
    const dug = await guardedDig(bot, ctx, c, { timeoutMs: 8000, skipApproach: true, noApproach: true, action: "dig" });
    if (dug.result) return { ok: false, result: dug.result, message: dug.message };
    if (!dug.ok && !isAirBlock(blockAtPosition(bot, c))) return { ok: false, message: dug.message || "step carve failed" };
  }
  const moved = await withoutPathDigging(bot, () =>
    runEquipmentAction(bot, ctx, { type: "goto", x: step.x + 0.5, y: step.y, z: step.z + 0.5, range: 0.9, timeoutMs: 4000 })
  );
  return { ok: moved?.ok !== false, message: moved?.message || `stepped to ${step.x},${step.y},${step.z}` };
}

// actions.js silently starts its own goto with pathfinder canDig=true when the
// target is farther than 4.2m — that pathfinder leg equips the reserved iron
// pick. Reach the target first with canDig=false, carving the 1x2 stand cell
// with guardedDig (stone pick) only when there is no open stance nearby.
async function approachDigTarget(bot, ctx, cell) {
  const target = {
    x: Math.floor(Number(cell.x)),
    y: Math.floor(Number(cell.y)),
    z: Math.floor(Number(cell.z)),
  };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return { ok: false, message: "invalid dig target" };
  const distance = () => blockCenterDistance(bot, { position: target });
  if (distance() <= MINE_REACH) return { ok: true, already: true };
  for (const stand of digStandCandidates(bot, target).slice(0, 2)) {
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, { type: "goto", x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5, range: 1.2, timeoutMs: 6000 })
    );
    if (moved?.ok !== false && distance() <= MINE_REACH) return { ok: true, goto: true };
  }
  // Bounded step tunnel: only a target that two cuts can bring inside reach
  // gets a passage. Farther ore is the iron-band tunnel's job, so this never
  // turns into a walk-and-fail loop.
  if (distance() <= MINE_REACH + APPROACH_TUNNEL_REACH_SLACK) {
    for (let i = 0; i < APPROACH_TUNNEL_MAX_STEPS; i += 1) {
      const before = distance();
      const step = await carveApproachStep(bot, ctx, target);
      if (step.result) return { ok: false, result: step.result, message: step.message };
      if (!step.ok) break;
      if (distance() <= MINE_REACH) return { ok: true, carved: true };
      // Two cuts that do not shorten the line are a wall, not a passage.
      if (distance() > before - 0.5) break;
    }
  }
  const diggable = (b) =>
    !!b && !isAirBlock(b) && !PROBE_UNSAFE_RE.test(normalizeName(b.name)) && !PROBE_NO_DIG_RE.test(normalizeName(b.name));
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const foot = { x: target.x + dx, y: target.y, z: target.z + dz };
    const head = { x: foot.x, y: foot.y + 1, z: foot.z };
    const floor = blockAt(bot, foot.x, foot.y - 1, foot.z);
    const footBlock = blockAtPosition(bot, foot);
    const headBlock = blockAtPosition(bot, head);
    if (!footBlock || !headBlock || !floor) continue;
    if (floor.boundingBox !== "block" || PROBE_UNSAFE_RE.test(normalizeName(floor.name))) continue;
    if (!diggable(footBlock) || !diggable(headBlock)) continue;
    // m1u: the carve cells are cut only when they are already inside reach.
    // Walking pathfinder (canDig=false) into the solid cell was a guaranteed
    // `no path` per direction; the step tunnel above owns a distant approach.
    if (blockCenterDistance(bot, { position: foot }) > MINE_REACH - 0.2) continue;
    let cleared = true;
    for (const c of [head, foot]) {
      if (isAirBlock(blockAtPosition(bot, c))) continue;
      // Action "dig" here: the approach cut is not the ore "mine" beat and
      // must not be mistaken for it by metrics/tests. noApproach keeps this
      // cut from recursing into another approach step.
      const dug = await guardedDig(bot, ctx, c, { timeoutMs: 8000, skipApproach: true, noApproach: true, action: "dig" });
      if (dug.result) return { ok: false, result: dug.result, message: dug.message };
      if (!dug.ok && !isAirBlock(blockAtPosition(bot, c))) {
        cleared = false;
        break;
      }
    }
    if (!cleared) continue;
    if (distance() <= MINE_REACH) return { ok: true, carved: true };
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, { type: "goto", x: foot.x + 0.5, y: foot.y, z: foot.z + 0.5, range: 1, timeoutMs: 6000 })
    );
    if (moved?.ok !== false && distance() <= MINE_REACH) return { ok: true, carved: true };
  }
  return { ok: false, message: "cannot reach the dig target with canDig=false" };
}

// m2f: a dry stand is the difference between a 0.77s ore cut and a 4.55s one
// (run #12: all 80 iron_ore cuts carried the x5 in-water penalty). The stand
// candidates already refuse water foot/head cells, so this only walks to one.
async function stepToDryDigStand(bot, ctx, cell) {
  const target = { x: Math.floor(Number(cell.x)), y: Math.floor(Number(cell.y)), z: Math.floor(Number(cell.z)) };
  if (![target.x, target.y, target.z].every(Number.isFinite)) return { ok: false, message: "invalid dry-stand target" };
  if (blockCenterDistance(bot, { position: target }) > MINE_REACH) {
    return { ok: false, message: "wet stand and the ore is out of reach" };
  }
  for (const stand of digStandCandidates(bot, target).slice(0, 2)) {
    const moved = await withoutPathDigging(bot, () =>
      runEquipmentAction(bot, ctx, { type: "goto", x: stand.x + 0.5, y: stand.y, z: stand.z + 0.5, range: 0.9, timeoutMs: 4000 })
    );
    if (moved?.ok === false) continue;
    if (!botWet(bot) && blockCenterDistance(bot, { position: target }) <= MINE_REACH) return { ok: true, stand };
  }
  return { ok: false, message: "no dry stand inside reach of the ore" };
}

/**
 * Single wrapped block-dig executor. Ordinary rock never spends the reserved
 * iron pick while a stone pick is usable or craftable; a worn stone pick stops
 * the cut and crafts a replacement first. Every dig holds bot._toolLock so the
 * combat reflex cannot swap the pick for a sword mid-block.
 */
export async function guardedDig(bot, ctx, cell, options = {}) {
  let block = blockAt(bot, cell.x, cell.y, cell.z);
  if (!block) return { ok: false, reason: "unloaded", dug: 0, message: "unloaded dig cell" };
  const name = normalizeName(block.name);
  // m2k4: the one gate every dig passes through. A gravity block, the support
  // under one, or any cell in a collapsed column is never cut — emergency
  // body digs use bot.dig directly, so a trapped bot can still free its head.
  const hazardNow = equipmentNow(ctx);
  if (suffocationHazardBanned(ctx, cell.x, cell.z, hazardNow)) {
    return { ok: false, reason: "gravity-banned", dug: 0, message: `suffocation-banned column ${cell.x},${cell.z} is never re-entered` };
  }
  if (isGravityBlock(block)) {
    return { ok: false, reason: "falling-block", dug: 0, message: `refusing to dig gravity block ${name} at ${cell.x},${cell.y},${cell.z}` };
  }
  if (hasGravityOverhead(bot, cell.x, cell.y, cell.z, 1)) {
    return { ok: false, reason: "falling-block", dug: 0, message: `gravity column above dig cell ${cell.x},${cell.y},${cell.z}` };
  }
  // m1t M1: never hand actions.js a target that would trigger its internal
  // goto(canDig=true) (that leg equips the reserved iron pick). The reach is
  // measured against the block centre here, even under skipApproach, and the
  // approach below always runs with pathfinder canDig=false.
  if (cellCenterDistance(bot, cell) > MINE_REACH) {
    if (options.noApproach === true) {
      return {
        ok: false,
        reason: "approach-failed",
        dug: 0,
        message: `${name || "block"} out of reach and no stepwise approach is allowed here`,
      };
    }
    const approach = await approachDigTarget(bot, ctx, cell);
    if (approach.result) return { ok: false, reason: activatedReason(approach.result.reason), result: approach.result, dug: 0, message: approach.message };
    if (!approach.ok) {
      if (options.skipApproach === true && ORE_VEIN_NAME_RE.test(name)) {
        blacklistOreVein(bot, ctx?.state, { position: block.position }, new RegExp(`^${name}$`));
      }
      return { ok: false, reason: "approach-failed", dug: 0, message: approach.message || "dig target out of reach" };
    }
    block = blockAt(bot, cell.x, cell.y, cell.z) || block;
  }
  // m2f: an ore cut started from water pays the 5x digTime tax and its drop
  // drifts with the current. Walk to a dry stand first; refuse the cut when
  // there is none instead of burning 4.5s and the drop on it.
  if (options.requireDryStand === true && botWet(bot)) {
    const dry = await stepToDryDigStand(bot, ctx, cell);
    if (!dry.ok) {
      return { ok: false, reason: "wet-stand", wet: true, dug: 0, message: dry.message };
    }
  }
  const needTier = requiredPickTierForBlock(name);
  const stoneOnly = options.stoneOnly === true;
  if (stoneOnly && needTier > 1) {
    return { ok: false, reason: "no-dig", result: blocked(`${name} needs an iron-tier pick; stoneOnly refuses the iron_pickaxe`, { reason: "no-dig" }), dug: 0, message: `${name} needs an iron-tier pick; the tunnel turns away to keep the iron_pickaxe pristine` };
  }
  const ordinary = ORDINARY_DIG_RE.test(name) || (stoneOnly && needTier <= 1);
  const skipRecraft = options.skipPickaxeRecraft === true;
  let pick = null;
  if (ordinary) {
    const bestStone = bestStonePick(bot);
    const stone = mostWornStonePick(bot) || bestStone;
    if (skipRecraft) {
      // The craft-niche dig uses whatever stone pick is still aboard (the
      // 1..12-use remainder covers the 2 niche cells) and never falls back to
      // the reserved iron pick for ordinary rock.
      pick = stone && pickRemainingUses(stone) > 0 ? stone : null;
      if (!pick) {
        return {
          ok: false,
          reason: "stone-pick-missing",
          result: blocked("no usable pickaxe even for the crafting-table niche", { reason: "stone-pick-missing" }),
          dug: 0,
          message: "no pickaxe for the crafting-table niche",
        };
      }
    } else if (!bestStone || pickRemainingUses(bestStone) <= 12) {
      const depth = Math.max(0, Number(options.depth) || 0);
      const crafted = await ensureStonePickaxeStep(bot, ctx, IRON_PICK_RESERVE_USES, { stoneOnly: true, depth });
      if (crafted) {
        return { ok: false, reason: "pick-recraft", result: crafted, dug: 0, message: crafted.message || "stone pick recrafted" };
      }
      if (!bestStone) {
        // No stone and no materials is the only case where the iron pick may
        // touch ordinary rock; with materials present the craft above owns it.
        pick = stonePickCraftPossible(bot) || (options.stoneOnly === true && typeof bot?.dig === "function") ? null : pickaxeForBlock(inventoryItems(bot), name);
        if (!pick) {
          return {
            ok: false,
            reason: "stone-pick-missing",
            result: blocked("no stone pickaxe and no wood/cobble to craft one", { reason: "stone-pick-missing" }),
            dug: 0,
            message: "no stone pickaxe for ordinary rock",
          };
        }
      } else {
        pick = stone;
      }
    } else {
      pick = stone;
    }
  } else {
    pick = pickaxeForBlock(inventoryItems(bot), name);
  }
  if (!pick) {
    return {
      ok: false,
      reason: "pick-missing",
      result: blocked(`no pickaxe can harvest ${name || "this block"}`, { reason: "pick-missing" }),
      dug: 0,
      message: `no pickaxe for ${name || "block"}`,
    };
  }
  const held = bot?.heldItem || null;
  if (!samePickItem(held, pick)) {
    const equipped = await runEquipmentAction(bot, ctx, { type: "equip", item: pick.name, destination: "hand" });
    // actions.js equips the first stack matching the name, which can be the
    // worn pick when two stone picks are carried. Verify the exact item and
    // equip the chosen slot directly if the name lookup picked the wrong one.
    const now = bot?.heldItem || null;
    const exact = samePickItem(now, pick);
    if (!exact && typeof bot?.equip === "function" && equipped?.ok !== false) {
      try {
        await controlled(ctx.control, ctx.token, async () => {
          await bot.equip(pick, "hand");
        });
      } catch {
        /* the name-based equip already ran */
      }
    }
  }
  const seatedNow = bot?.heldItem || null;
  const seatedName = normalizeName(seatedNow?.name);
  if (!samePickItem(seatedNow, pick) || (seatedName === "iron_pickaxe" && (options.stoneOnly === true || requiredPickTierForBlock(name) <= 1))) {
    return { ok: false, reason: "equip-failed", result: blocked(`equip failed: ${pick.name} is not in hand`, { reason: "equip-failed" }), dug: 0, message: `equip failed: ${pick.name} is not in hand` };
  }
  if (typeof bot?.canHarvest === "function" && name) {
    try {
      if (!bot.canHarvest(block)) {
        return {
          ok: false,
          reason: "cannot-harvest",
          result: blocked(`${pick.name} cannot harvest ${name}`, { reason: "cannot-harvest" }),
          dug: 0,
          message: `${pick.name} cannot harvest ${name}`,
        };
      }
    } catch {
      /* canHarvest is an optional mineflayer helper */
    }
  }
  ctx.log?.(`[tool] dig=${name} pick=${pick.name} uses=${pickRemainingUses(pick)} slot=${pick.slot ?? "?"}`);
  const metrics = ctx?.state && typeof ctx.state === "object"
    ? (ctx.state.plannerMetrics = ctx.state.plannerMetrics || {})
    : null;
  const digTimeout = ORE_DIG_TARGET_RE.test(name)
    ? Math.min(Number(options.timeoutMs) || ORE_DIG_TIMEOUT_MS, ORE_DIG_TIMEOUT_MS)
    : Number(options.timeoutMs) || 12000;
  const hadLock = !!bot._toolLock;
  bot._toolLock = true;
  try {
    let result;
    if (typeof bot?.dig === "function") {
      // The chosen pick must really be in hand before a direct dig: a failed
      // equip that left the reserved iron pick seated would be the same leak.
      const seated = bot?.heldItem || null;
      if (!samePickItem(seated, pick)) {
        result = { ok: false, message: `equip failed: ${pick.name} is not in hand` };
      } else {
        result = await digBlockDirect(bot, ctx, cell, block, { ...options, timeoutMs: digTimeout });
      }
    } else {
      // Test doubles without a bot.dig fall back to the action executor; the
      // distance gate above already proved actions.js needs no internal goto.
      // m2k audit #2 #8: the same six-face re-read applies to this strike.
      const guardBlock = blockAt(bot, cell.x, cell.y, cell.z) || block;
      const neighborHazard = sixNeighborDigHazard(bot, guardBlock);
      if (neighborHazard) {
        result = { ok: false, reason: neighborHazard.reason, message: neighborHazard.message };
      } else {
        result = await runEquipmentAction(bot, ctx, {
          type: options.action || "mine",
          x: cell.x,
          y: cell.y,
          z: cell.z,
          timeoutMs: digTimeout,
          noVacuum: options.noVacuum !== false,
        });
      }
    }
    const confirmed = result?.ok === true ? 1 : 0;
    if (metrics) metrics.confirmedDigs = (Number(metrics.confirmedDigs) || 0) + confirmed;
    ctx.log?.(`[dig] ${name} ok=${confirmed === 1} total=${metrics?.confirmedDigs ?? 0}`);
    return { ...result, ok: confirmed === 1, dug: confirmed };
  } finally {
    bot._toolLock = hadLock;
  }
}

function stonePickCraftPossible(bot) {
  const cobble = countAny(null, bot, COBBLE_INPUTS);
  const wood = countInventoryRegex(bot, /_planks$/) >= 2 || !!plankCraftFromLog(bot) || countExact(bot, "stick") >= 2;
  return cobble >= 3 && wood;
}

// A missing pick underground must not try to punch stone with a fist: the 4s
// ascent budget expires every time. On the surface with a stone_axe, two or
// three logs are the raw material for a fresh pick.
async function gatherSurfaceLogs(bot, ctx, count = 3) {
  if (typeof bot?.findBlocks !== "function") return null;
  const me = bot?.entity?.position;
  let hits = [];
  try {
    hits = bot.findBlocks({
      matching: (block) => /(?:_log|_wood)$/.test(normalizeName(block?.name)),
      maxDistance: 24,
      count: 12,
    }) || [];
  } catch {
    return null;
  }
  const positions = hits
    .map((hit) => hit?.position || hit)
    .filter((p) => p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))))
    .sort((a, b) => {
      const da = me ? Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) : 0;
      const db = me ? Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z) : 0;
      return da - db;
    });
  for (const p of positions) {
    const block = blockAt(bot, p.x, p.y, p.z);
    const logName = normalizeName(block?.name);
    if (!/(?:_log|_wood)$/.test(logName)) continue;
    const gathered = await runEquipmentAction(bot, ctx, {
      type: "collect",
      block: logName,
      count,
      maxDistance: 24,
      timeoutMs: 24000,
    });
    if (gathered?.ok) {
      return acted(`chopped ${logName} for a stone pick`, { phase: "nether_prep", reason: "gather-pick-wood" });
    }
  }
  return null;
}

// Portal/ascent gate: leave with a working pick, or craft one from carried
// cobble+wood before the climb. `require` is set right before a nether entry;
// underground without materials it returns null so the ascent can still use
// open caves/soft blocks instead of failing outright.
export async function ensurePortalPickaxe(bot, ctx, { onSurface = false, require = false, minUses = PORTAL_PICK_MIN_USES } = {}) {
  const y = Number(bot?.entity?.position?.y);
  const depth = Number.isFinite(y) ? Math.max(0, 64 - y) : 0;
  const need = Math.max(minUses, Math.min(120, depth * 2 + 8));
  const picks = carriedPickaxes(bot);
  const working = picks.filter((item) => pickRemainingUses(item) > 0);
  const stoneSum = working.reduce((sum, item) => sum + (normalizeName(item?.name) === "stone_pickaxe" ? pickRemainingUses(item) : 0), 0);
  const otherBest = working.reduce((best, item) => normalizeName(item?.name) === "stone_pickaxe" ? best : Math.max(best, pickRemainingUses(item)), 0);
  const uses = Math.max(stoneSum, otherBest);
  const shieldUp = bot?._combatReflex?._blocking === true || (bot?.usingHeldItem === true && normalizeName(bot?.inventory?.slots?.[45]?.name || "") === "shield");
  if (working.length && uses >= need) {
    if (!shieldUp) await equipCheapestPickForBlock(bot, ctx, "stone");
    return null;
  }
  if (stonePickCraftPossible(bot)) {
    const crafted = await ensureStonePickaxeStep(bot, ctx, need);
    if (crafted && crafted.status !== "blocked") {
      const shieldNow = bot?._combatReflex?._blocking === true || (bot?.usingHeldItem === true && normalizeName(bot?.inventory?.slots?.[45]?.name || "") === "shield");
      if (!shieldNow) await equipCheapestPickaxe(bot, ctx);
      return crafted;
    }
    if (crafted?.status === "blocked" && !working.length && require) return crafted;
  }
  if (!working.length && onSurface) {
    const gathered = await gatherSurfaceLogs(bot, ctx, 3);
    if (gathered) return gathered;
  }
  if (require && !working.length) {
    return blocked("no pickaxe for the nether and no wood to craft one", { reason: "pick-missing" });
  }
  if (working.length && !shieldUp) await equipCheapestPickaxe(bot, ctx);
  return null;
}

// m2k6: a bag full of non-junk still has one honest sacrifice. A stone pick
// below 15 uses is worth less than the fresh 131-use pick the craft adds, and
// dropping it frees the slot that refused the craft in #18E-style bags.
async function dropWornStonePicks(bot, ctx, limit = 1) {
  const worn = inventoryItems(bot)
    .filter((entry) => normalizeName(entry?.name) === "stone_pickaxe" && pickRemainingUses(entry) < 15)
    .sort((a, b) => pickRemainingUses(a) - pickRemainingUses(b));
  let dropped = 0;
  for (const pick of worn.slice(0, Math.max(0, Number(limit) || 0))) {
    const result = await tossJunkEntry(bot, ctx, {
      type: "drop",
      item: "stone_pickaxe",
      count: 1,
      itemType: pick.type,
      stacks: [pick],
      excessOnly: false,
    });
    if (result?.ok) dropped += 1;
  }
  return dropped > 0;
}

async function ensureFreeCraftSlot(bot, ctx) {
  if (inventoryFreeSlots(bot) >= 1) return true;
  await dropJunkInline(bot, ctx);
  if (inventoryFreeSlots(bot) >= 1) return true;
  await dropWornStonePicks(bot, ctx);
  if (inventoryFreeSlots(bot) >= 1) return true;
  const healthyPicks = inventoryItems(bot)
    .filter((entry) => normalizeName(entry?.name) === "stone_pickaxe" && pickRemainingUses(entry) >= 15)
    .sort((a, b) => pickRemainingUses(a) - pickRemainingUses(b));
  for (const pick of healthyPicks.slice(0, Math.max(0, healthyPicks.length - STONE_PICK_CRAFT_BATCH))) {
    if (inventoryFreeSlots(bot) >= 1) break;
    await tossJunkEntry(bot, ctx, { type: "drop", item: "stone_pickaxe", count: 1, itemType: pick.type, stacks: [pick], excessOnly: false });
  }
  return inventoryFreeSlots(bot) >= 1;
}

async function ensureStonePickaxeStep(bot, ctx, minUses = IRON_TUNNEL_PICK_MIN_USES, { stoneOnly = false, depth = 0, exactCount = null, batch = null } = {}) {
  if (stoneOnly) {
    if (hasSufficientStonePickaxes(bot, { targetUses: minUses })) return null;
  } else if (hasIronTunnelPick(bot) && bestTunnelPickUses(bot) >= minUses) {
    return null;
  }
  // m2k5: the reserve is a floor, never a recipe. Two whole stone picks
  // (>= 180 uses) already carry the climb, so the shortage can no longer eat
  // the last log: #18D crafted twelve picks on five separate beats.
  // m2k6: the old `length >= 3` count cap is gone. Three or four nearly broken
  // picks summed 45 uses in #18E, while the portal demanded 160 and this step
  // refused on the bare count — an unsatisfiable pair. The only stop that
  // remains is the use-based one below, and 160 < 180 guarantees it can never
  // contradict a real portal stone_pickaxe deficit.
  const stonePicks = inventoryItems(bot).filter(
    (entry) => normalizeName(entry?.name) === "stone_pickaxe" && pickRemainingUses(entry) > 0
  );
  const stoneUses = stonePicks.reduce((sum, entry) => sum + pickRemainingUses(entry), 0);
  const healthyCount = stonePicks.filter((entry) => pickRemainingUses(entry) >= 15).length;
  const bestStoneUses = stonePicks.reduce((best, entry) => Math.max(best, pickRemainingUses(entry)), 0);
  if (healthyCount >= STONE_PICK_CRAFT_BATCH && (bestStoneUses >= minUses || stoneUses >= minUses)) return null;
  if (stonePicks.length >= 2 && stoneUses >= STONE_PICK_HARD_CAP_USES) return null;
  if (!stonePickCraftPossible(bot)) return null;
  const craftOptions = { depth: Math.max(0, Number(depth) || 0) + 1 };
  // m2k6: the portal ladder requests exactly one pick per beat (batch: 1).
  // The iron-tunnel callers keep their m2c auto batch of two when the bench
  // can pay for it; the ascent reserve keeps its explicit exactCount.
  const fixedBatch = exactCount != null
    ? Math.max(1, Math.min(STONE_PICK_CRAFT_BATCH, Math.floor(Number(exactCount)) || 1))
    : batch != null
      ? Math.max(1, Math.min(STONE_PICK_CRAFT_BATCH, Math.floor(Number(batch)) || 1))
      : null;
  const sticksNeeded = fixedBatch != null ? Math.max(2, fixedBatch * 2) : 2;
  // m2k #7: the whole chain is walked in one beat — planks -> sticks -> table
  // (when the world has none) -> pickaxe — with a junk toss whenever the bag
  // has no free slot. Run #17 @21:38:51 held four logs, zero planks and zero
  // sticks yet reported "craft-pickaxe-failed: missing ingredient": the old
  // chain made four planks, spent two on sticks, then asked for a four-plank
  // table. The table wood is now planned before the first cut.
  const worldTable = findWorldCraftingTable(bot, 16);
  const needsTable = !worldTable?.position && countExact(bot, "crafting_table") < 1;
  let planks = countInventoryRegex(bot, /_planks$/);
  if (countExact(bot, "stick") < sticksNeeded) {
    const missingPlanks = Math.max(0, 2 - planks) + (needsTable ? 4 : 0);
    if (missingPlanks > 0) {
      const plankName = plankCraftFromLog(bot);
      // No log left means no fresh wood work is possible here; the caller may
      // still use a worn-but-working pick instead of hard-blocking the tunnel.
      if (!plankName) return null;
      await ensureFreeCraftSlot(bot, ctx);
      const reps = Math.max(1, Math.ceil(missingPlanks / 4));
      const planksCrafted = await craftEquipmentItem(bot, ctx, plankName, reps, craftOptions);
      if (!planksCrafted?.ok) {
        return relocateCraftStage(planksCrafted) || blocked(`stone pick plank craft failed: ${planksCrafted?.message || "no result"}`, { reason: "craft-pickaxe-failed" });
      }
      planks = countInventoryRegex(bot, /_planks$/);
      if (planks < 2) {
        return blocked("stone pick plank craft produced no planks in the bag", { reason: "craft-pickaxe-failed" });
      }
    }
    if (countInventoryRegex(bot, /_planks$/) >= 2) {
      await ensureFreeCraftSlot(bot, ctx);
      const sticks = await craftEquipmentItem(bot, ctx, "stick", 2, craftOptions);
      if (!sticks?.ok) {
        return relocateCraftStage(sticks) || blocked(`stone pick stick craft failed: ${sticks?.message || "no result"}`, { reason: "craft-pickaxe-failed" });
      }
    }
  }
  if (countExact(bot, "stick") < sticksNeeded) return null;
  // The table step itself stays inside craftEquipmentItem: it first tries an
  // already-reachable bench, then ensureCraftingTable crafts/places/reclaims
  // one. What m2k fixes is the wood arithmetic before that call — the table's
  // four planks are reserved above, so the served recipe can never come up
  // short after the sticks were cut.
  // m2c: a 0..12-use remainder already forced this visit, so the generic
  // tunnel callers spend the same bench trip on two picks when the bench can
  // pay for them. m2k6 pins the portal ladder to one via fixedBatch.
  const cobble = countAny(null, bot, COBBLE_INPUTS);
  const wantedBatch = fixedBatch != null
    ? fixedBatch
    : cobble >= 6 && countExact(bot, "stick") >= 4
      ? STONE_PICK_CRAFT_BATCH
      : 1;
  const batchCount = Math.max(1, Math.min(wantedBatch, Math.max(1, Math.floor(cobble / 3))));
  if (!(await ensureFreeCraftSlot(bot, ctx))) {
    return blocked("no free inventory slot for the stone pickaxe", { reason: "craft-pickaxe-failed" });
  }
  const countStonePicks = () =>
    inventoryItems(bot).reduce(
      (sum, item) => sum + (normalizeName(item?.name) === "stone_pickaxe" ? Number(item.count) || 0 : 0),
      0
    );
  const beforePicks = countStonePicks();
  const crafted = await craftEquipmentItem(bot, ctx, "stone_pickaxe", batchCount, craftOptions);
  let afterPicks = countStonePicks();
  if (!crafted?.ok && afterPicks <= beforePicks && equipBudgetLeft(ctx) && stonePickCraftPossible(bot)) {
    const retry = await craftEquipmentItem(bot, ctx, "stone_pickaxe", batchCount, { ...craftOptions, depth: (Number(craftOptions.depth) || 0) + 1 });
    const retryAfter = countStonePicks();
    if (retry?.ok && retryAfter > afterPicks) return acted(`crafted stone_pickaxe${batchCount > 1 ? ` x${batchCount}` : ""} for iron tunneling`, { phase: "nether_prep", reason: "craft-pickaxe" });
    return relocateCraftStage(retry) || blocked(`stone_pickaxe craft failed: ${retry?.message || crafted?.message || "no result"}`, { reason: "craft-pickaxe-failed" });
  }
  if (crafted?.ok && afterPicks > beforePicks) {
    return acted(`crafted stone_pickaxe${batchCount > 1 ? ` x${batchCount}` : ""} for iron tunneling`, { phase: "nether_prep", reason: "craft-pickaxe" });
  }
  if (crafted?.ok) {
    return blocked("stone_pickaxe craft reported success but no pick entered the bag", { reason: "craft-pickaxe-failed" });
  }
  return relocateCraftStage(crafted) || blocked(`stone_pickaxe craft failed: ${crafted?.message || "no result"}`, { reason: "craft-pickaxe-failed" });
}

/** Craft only stone picks up to a reserve. Used by the shared supply contract
 * before any ascent; an iron pick alone never satisfies the stone reserve. */
export async function ensureStonePickaxeSupply(bot, ctx, minUses = STONE_PICK_ASCENT_USES) {
  return await ensureStonePickaxeStep(bot, ctx, minUses, { stoneOnly: true, batch: 1 });
}

export function stonePickCraftMaterials(bot) {
  return stonePickCraftPossible(bot);
}

async function equipCraftedArmorPiece(bot, ctx, itemName) {
  const kind = normalizeName(itemName).split("_")[1];
  const dest = ARMOR_SLOT[kind];
  if (!dest) return false;
  const carried = inventoryItems(bot).find((item) => normalizeName(item?.name) === normalizeName(itemName));
  if (!carried) return false;
  try {
    await controlled(ctx.control, ctx.token, async () => {
      await bot.equip(carried, dest);
    });
    return true;
  } catch {
    return false;
  }
}

async function craftShieldOrReport(bot, ctx) {
  const crafted = await craftEquipmentItem(bot, ctx, "shield", 1);
  if (crafted?.ok) return acted("crafted shield", { phase: "nether_prep", reason: "craft-shield", milestone: "EXPEDITION_SHIELD" });
  return relocateCraftStage(crafted) || blocked(`shield craft failed: ${crafted?.message || "no result"}`, { reason: "shield-craft-failed" });
}

async function overworldIronArmorStep(bot, ctx) {
  if (armorSoftBypassActive(bot, ctx.snapshot, ctx.state)) return null;
  const snapshot = ctx.snapshot;
  if (strongArmorPiecesWorn(snapshot) >= 1 && count(snapshot, bot, "bucket") < PORTAL_SUPPLY_MIN.buckets && count(snapshot, bot, "iron_ingot") >= 3 && ctx.mcData?.itemsByName?.bucket) {
    const crafted = await craftEquipmentItem(bot, ctx, "bucket", 1);
    if (crafted?.ok) return acted("crafted a bucket for the portal supply before secondary armor", { phase: "nether_prep", reason: "supply-bucket" });
    const relocated = relocateCraftStage(crafted);
    if (relocated) return relocated;
  }
  const plan = computeIronAndFuelPlan(bot);
  if (!plan.missingPieces.length && plan.shieldNeed === 0) return null;
  const deficit = plan.ingotsNeeded;
  const ingots = plan.ingotsInBag;

  // m2k #1: a ready craft outranks every supply hunt. Run #17 @24:02 held 8
  // ingots and walked to coal instead of making the chestplate; the craft and
  // the equip now happen before coal, iron or a smelt is even considered.
  let piece = craftableArmorPiece(bot, snapshot);
  const chestItem = ctx.mcData?.itemsByName?.iron_chestplate, recipes = ctx.mcData?.recipes;
  const chestRecipe = !recipes || (Array.isArray(recipes[chestItem?.id]) && recipes[chestItem.id].length > 0);
  if (!isNetherDimension(snapshot?.dimension) && (Number(snapshot?.armor?.points) || 0) === 0 && plan.missingPieces.length === 2 && plan.shieldNeed === 0 && chestItem && chestRecipe) {
    const gap = ARMOR_COST.chestplate - ingots;
    if (gap > 0) { piece = null; plan.minStart = Math.min(plan.minStart, gap); }
  }
  if (piece && ctx.mcData?.itemsByName?.[piece.name]) {
    const crafted = await craftEquipmentItem(bot, ctx, piece.name, 1);
    if (crafted?.ok) {
      const equipped = await equipCraftedArmorPiece(bot, ctx, piece.name);
      return acted(`crafted ${piece.name}${equipped ? "; equipped" : ""}`, { phase: "nether_prep", reason: "craft-armor", milestone: "EXPEDITION_ARMOR" });
    }
    return relocateCraftStage(crafted) || blocked(`${piece.name} craft failed: ${crafted?.message || "no result"}`, { reason: "armor-craft-failed" });
  }

  if (plan.shieldNeed > 0 && ingots >= 1) {
    const planks = countInventoryRegex(bot, /_planks$/);
    if (planks >= 6) return await craftShieldOrReport(bot, ctx);
    const plankName = plankCraftFromLog(bot);
    if (plankName && ctx.mcData?.itemsByName?.[plankName]) {
      const crafted = await craftEquipmentItem(bot, ctx, plankName, Math.max(1, 6 - planks));
      if (crafted?.ok) return acted(`crafted ${plankName} for shield`, { phase: "nether_prep", reason: "craft-shield-planks" });
      return relocateCraftStage(crafted) || blocked(`shield plank craft failed: ${crafted?.message || "no result"}`, { reason: "shield-plank-craft-failed" });
    }
  }

  // m2k #1: fuel is the number of batches the remaining deficit still needs
  // (8 ore per coal, furnace torn down between batches, so leftover heat is
  // gone): rawNeeded 14/15 needs two coal, exactly, and 0 rawNeeded needs zero.
  const coalNeed = plan.coalNeed;
  if (coalNeed > 0) {
    // m1u: one banked coal already carries a full batch. Reachable iron goes
    // first; otherwise this is a strict coal beat with no iron interruption.
    const ironFirst =
      plan.ironNeed > 0 &&
      plan.coalsInBag >= COAL_IRON_PREFERENCE_MIN &&
      !!findSafeIronOre(bot, 32, ctx.state)?.position;
    // m2k8: a ready planks batch outranks a coal hunt when the bag has no coal
    // at all but does have the raw iron and the protected wood reserve.
    if (!ironFirst && !woodFuelFallback(bot, ctx, plan)) {
      const coalOre = findSafeCoalOre(bot, 32, ctx.state);
      if (coalOre?.position) return await mineOreStep(bot, ctx, coalOre, "coal-ore");
    }
  }

  // m2b7: the whole kit gap (armor + shield, <= 16 raw) is one gathering pass
  // when the stone pick in hand can cut it; only a missing vein starts a partial batch.
  if (ctx.state && countExact(bot, "raw_iron") < 1) delete ctx.state._ironBankWait;
  const fullTripGather = plan.ironNeed > 0 && plan.rawNeeded <= IRON_FULL_TRIP_MAX_RAW && !!bestStonePick(bot);
  let ore = fullTripGather ? findSafeIronOre(bot, 32, ctx.state) : null;
  if (!ore?.position) {
    const smelt = await smeltIronIfPossible(bot, ctx, deficit, plan.nextPieceCost || 1, plan);
    if (smelt && !smelt.unmet) return smelt;
    if (smelt?.unmet === "fuel" && coalNeed > 0) {
      const coal = findSafeCoalOre(bot, 32, ctx.state);
      if (coal?.position) return await mineOreStep(bot, ctx, coal, "coal-ore");
    }
  }

  const pickaxe = await ensureStonePickaxeStep(bot, ctx);
  if (pickaxe) return pickaxe;

  // m2k #1/#5: the only iron that may be mined is the arithmetic gap. When
  // ironNeed is 0 this branch cannot even select a vein, and the 4m tunnel
  // scan below runs in pure coal mode instead.
  if (!ore) ore = plan.ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
  if (ore?.position) {
    const junkDrop = await dropJunkIfNeeded(bot, ctx);
    if (junkDrop) return junkDrop;
    let lastMine = null;
    for (let attempt = 0; ore?.position && attempt < IRON_ORE_MAX_ATTEMPTS_PER_STEP; attempt += 1) {
      lastMine = await mineOreStep(bot, ctx, ore, "iron-ore");
      // The failed vein is blacklisted in mineIronOreVeinStep. Retry a fresh
      // reachable vein in this same step; only cool down when none remains.
      if (lastMine.status !== "blocked") return lastMine;
      ore = computeIronAndFuelPlan(bot).ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
    }
    if (!hasIronTunnelPick(bot) && lastMine) return lastMine;
  }

  if (!hasIronTunnelPick(bot)) {
    return blocked("iron armor short and no stone-or-better pickaxe", { reason: "iron-pick-missing" });
  }
  const junkDrop = await dropJunkIfNeeded(bot, ctx);
  if (junkDrop) return junkDrop;
  return await ironTunnelBandStep(bot, ctx);
}

function findGravelForSupply(bot, maxDistance = 24) {
  try {
    const hit = bot?.findBlock?.({ matching: (block) => normalizeName(block?.name) === "gravel", maxDistance });
    const raw = hit?.position || hit;
    if (raw && [raw.x, raw.y, raw.z].every((v) => Number.isFinite(Number(v)))) {
      return { x: Math.floor(Number(raw.x)), y: Math.floor(Number(raw.y)), z: Math.floor(Number(raw.z)) };
    }
  } catch {
    /* gravel scan is best-effort */
  }
  return null;
}

const SUPPLY_CLIMB_LIFTS = 8;
const SUPPLY_CLIMB_BUDGET_MS = 14000;
const SUPPLY_CLIMB_MOVE_MS = 4500;
const SUPPLY_CLIMB_BLOCKED_MS = 10 * 60 * 1000;
const SUPPLY_CLIMB_FACES = ["east", "south", "west", "north"];

function supplyClimbRead(bot) {
  return (x, y, z) => {
    const block = blockAt(bot, x, y, z);
    const name = normalizeName(block?.name);
    const solid = !!block && !/^(air|cave_air|void_air)$/.test(name) && block.boundingBox !== "empty";
    return { name, block, solid };
  };
}

function supplyClimbKey(pos) {
  return pos ? `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}` : null;
}

function supplyClimbBlockedCells(state) {
  const holder = state && typeof state === "object" ? state : {};
  const all = holder._supplyAscentBlocked && typeof holder._supplyAscentBlocked === "object" ? holder._supplyAscentBlocked : {};
  holder._supplyAscentBlocked = all;
  const now = Date.now();
  for (const key of Object.keys(all)) if (!(Number(all[key]) > now)) delete all[key];
  return all;
}

/**
 * m2a: a bounded 3-cell-clearance staircase for the pocket the portal ascent
 * cannot solve. Run #7 sat at @40,48,114 for 35 supply beats: the 1x1 shaft has
 * three air cells but no floor beside it, so the stair could not step, the
 * escape could not walk, and pillarUp only ever placed into the bot's own feet
 * cell after landing ("Server refused ... (40,48,114): the block is still
 * air"). Here every lift bridges the missing floor, places the step on top and
 * walks up with canDig=false. Only stone picks cut the three clearance cells;
 * the reserved iron pickaxe never touches this rock.
 */
export async function supplyStairClimb(bot, ctx, maxLifts = SUPPLY_CLIMB_LIFTS) {
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : {};
  const read = supplyClimbRead(bot);
  const cobble = COBBLE_INPUTS.find((name) => countExact(bot, name) > 0);
  if (!cobble || countAny(null, bot, COBBLE_INPUTS) < 4) {
    return { rise: 0, cleared: 0, message: "supply stair needs cobble" };
  }
  const stone = bestStonePick(bot);
  if (!stone || pickRemainingUses(stone) < 1) {
    return { rise: 0, cleared: 0, message: "supply stair needs a stone pick (iron pick reserved)" };
  }
  const t0 = Date.now();
  let dirIndex = Math.max(0, Number(state._supplyClimbDir) || 0) % ASCENT_DIRS.length;
  let rise = 0;
  let cleared = 0;
  let attempts = 0;
  for (let lift = 0; lift < maxLifts && Date.now() - t0 <= SUPPLY_CLIMB_BUDGET_MS; lift += 1) {
    const pickNow = bestStonePick(bot);
    if (!pickNow || pickRemainingUses(pickNow) < 1) break;
    const at = flooredEntityPosition(bot?.entity?.position);
    if (!at) break;
    const sky = read(at.x, at.y + 1, at.z);
    if (!sky.solid && Number(sky.block?.skyLight) >= 15) {
      return { rise, cleared, attempts, surface: true, message: `surface y=${at.y}` };
    }
    let moved = false;
    for (let turn = 0; turn < 4 && !moved; turn += 1) {
      const dir = (dirIndex + turn) % ASCENT_DIRS.length;
      const [dx, dz] = ASCENT_DIRS[dir];
      const nx = at.x + dx;
      const nz = at.z + dz;
      attempts += 1;
      const step = read(nx, at.y, nz);
      const under = read(nx, at.y - 1, nz);
      const body = read(nx, at.y + 1, nz);
      const head = read(nx, at.y + 2, nz);
      const aboveHead = read(nx, at.y + 3, nz);
      if (!body.name || !head.name || !aboveHead.name || !under.name) continue;
      if (ascentClass(step.name) === "hard" || ascentClass(step.name) === "falling" || isAscentFluid(step.name)) continue;
      if (isAscentFluid(under.name) || ascentClass(under.name) === "falling" || ascentClass(under.name) === "hard") continue;
      if ([body, head, aboveHead].some((cell) => ascentClass(cell.name) === "hard" || ascentClass(cell.name) === "falling" || isAscentFluid(cell.name))) continue;
      if (ascentLateralFluid(read, nx, at.y + 1, nz, at)) continue;
      // 3-cell clearance (curY, curY+1, curY+2 over the new feet). A lid above
      // any cut cell must be dry plain rock: water/gravel above is an aquifer
      // or a collapse, never a stair.
      const digs = [];
      let digSafe = true;
      for (const cy of [at.y + 1, at.y + 2, at.y + 3]) {
        const cell = read(nx, cy, nz);
        if (!cell.solid) continue;
        const lid = read(nx, cy + 1, nz);
        if (isAscentFluid(lid.name) || ascentClass(lid.name) === "falling" || ascentClass(lid.name) === "hard") {
          digSafe = false;
          break;
        }
        if (ascentLateralFluid(read, nx, cy, nz, at)) {
          digSafe = false;
          break;
        }
        digs.push({ x: nx, y: cy, z: nz });
      }
      if (!digSafe) continue;
      let dugAll = true;
      for (const cell of digs) {
        const dug = await guardedDig(bot, ctx, cell, { timeoutMs: 9000, skipPickaxeRecraft: true });
        cleared += dug.dug || 0;
        if (!dug.ok && read(cell.x, cell.y, cell.z).solid) {
          dugAll = false;
          break;
        }
      }
      if (!dugAll) continue;
      if (!read(nx, at.y - 1, nz).solid) {
        const floorHere = read(at.x, at.y - 1, at.z);
        if (!floorHere.solid) continue;
        const bridged = await runEquipmentAction(bot, ctx, {
          type: "place",
          item: cobble,
          x: nx,
          y: at.y - 1,
          z: nz,
          face: SUPPLY_CLIMB_FACES[dir],
        });
        if (!bridged?.ok && !read(nx, at.y - 1, nz).solid) continue;
        await sleep(120);
      }
      if (!read(nx, at.y, nz).solid) {
        const stepped = await runEquipmentAction(bot, ctx, { type: "place", item: cobble, x: nx, y: at.y, z: nz, face: "top" });
        if (!stepped?.ok && !read(nx, at.y, nz).solid) continue;
      }
      const walked = await withoutPathDigging(bot, () =>
        runEquipmentAction(bot, ctx, {
          type: "goto",
          x: nx + 0.5,
          y: at.y + 1,
          z: nz + 0.5,
          range: 0.75,
          timeoutMs: SUPPLY_CLIMB_MOVE_MS,
        })
      );
      const after = flooredEntityPosition(bot?.entity?.position);
      const reached = !!after && after.y >= at.y + 0.8 && Math.hypot(after.x - nx, after.z - nz) <= 1.35;
      if (walked?.ok === false || !reached) continue;
      rise += 1;
      moved = true;
      dirIndex = dir;
      state._supplyClimbDir = dir;
    }
    if (!moved) break;
  }
  if (rise === 0) {
    const key = supplyClimbKey(flooredEntityPosition(bot?.entity?.position));
    if (key) supplyClimbBlockedCells(state)[key] = Date.now() + SUPPLY_CLIMB_BLOCKED_MS;
  }
  return {
    rise,
    cleared,
    attempts,
    message: rise > 0 ? `supply stair climbed ${rise}m to y=${Math.floor(Number(bot?.entity?.position?.y) || 0)}` : "supply stair blocked",
  };
}

// The wood reserve is a surface contract. Underground the recovery must climb
// out, never sit on supply-wood. The portal ascent owns the ordinary tunnel;
// when it makes no progress at a cell (the Run #7 pocket), the local stair
// owns the next beat and the cell is remembered so the same dead end is not
// asked again and again.
let portalAscentApi = null;
async function portalAscentModule() {
  if (portalAscentApi) return portalAscentApi;
  try {
    portalAscentApi = await import("../overworld/portal.js");
  } catch {
    portalAscentApi = {};
  }
  return portalAscentApi;
}

// m2k5: `y >= 55` is not the surface. Run #18D stood in a water pocket at
// 127,58,153 under a stone lid, counted itself "on the surface", scouted wood it
// could never reach and never climbed the last five blocks. Only the portal
// stage's dry open-sky read may answer this question.
export async function supplySkyOpen(bot) {
  const feet = bot?.entity?.position;
  if (!feet) return false;
  const api = await portalAscentModule();
  if (typeof api.skyExit !== "function") return false;
  try {
    return api.skyExit(bot, feet) === true;
  } catch {
    return false;
  }
}

// m2k5: a stationary supply oscillation is the same deadlock as a stationary
// tunnel. Turning the stair, dropping the 10-minute cell bans and rebuilding
// the portal ascent plan is what lets the beat try a different heading instead
// of repeating the refused column forever.
export function rotateSupplyClimb(state, bot) {
  if (!state || typeof state !== "object") return;
  state._supplyClimbDir = ((Number(state._supplyClimbDir) || 0) + 1) % ASCENT_DIRS.length;
  const blocked = supplyClimbBlockedCells(state);
  for (const key of Object.keys(blocked)) delete blocked[key];
  // Plan 0 is "trail": the dry corridor is right after an aquifer retreat and
  // wrong for a stuck ascent, so the rotation starts the column/stair plans.
  const mem = state._portalAscentMemory;
  if (mem && typeof mem === "object") {
    mem.planIndex = 1; mem.plan = "column";
    mem.visitedEdges = {}; mem.lastEdge = null;
    Object.assign(mem, { noProgress: 0, exhausted: false, trailAbandoned: false, trailRollbacks: 0, trailLastIndex: null, trailSeen: [], trailAnchorY: flooredEntityPosition(bot?.entity?.position)?.y ?? null, stuckDigY: null, stuckDigCount: 0, blockedStreak: 0 });
  }
  delete state._portalAscentColumn;
  delete state._portalAscentVisited;
  state._supplyAscentStall = 0;
}

function noteSupplyAscentStall(state, result) {
  if (!state || typeof state !== "object") return 0;
  const rose = Number(result?.rise) || 0;
  state._supplyAscentStall = rose > 0 ? 0 : Math.max(0, Number(state._supplyAscentStall) || 0) + 1;
  return state._supplyAscentStall;
}

async function ascendForSupply(bot, ctx) {
  const api = await portalAscentModule();
  if (typeof api.ascendToSurface !== "function") return null;
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : {};
  // The planner forces a relocation for any stationary module, not only the
  // iron tunnel; a supply beat consumes it by choosing a new way up.
  if (forcedTunnelRelocateRequested(ctx)) {
    clearForcedTunnelRelocate(ctx);
    rotateSupplyClimb(state, bot);
  }
  const blocked = supplyClimbBlockedCells(state);
  const key = supplyClimbKey(flooredEntityPosition(bot?.entity?.position));

  // A blocked cell skips the portal ascent's 20s column/stair/pillar cycle:
  // that cycle is exactly the 35-repeat loop, and the stair below already
  // proved the heading cannot bridge out.
  const up = key && blocked[key] ? null : await api.ascendToSurface(bot, ctx, 8);
  if (up?.recovery) return up.recovery;
  if (/^surface/.test(String(up?.message || ""))) {
    return acted(`surfaced for the portal supply: ${up.message}`, { phase: "nether_prep", reason: "supply-surface-ascent" });
  }
  if (up?.ok) {
    noteSupplyAscentStall(state, up);
    return acted(`surfacing for the portal supply: ${up.message}`, { phase: "nether_prep", reason: "supply-surface-ascent" });
  }

  const climb = await supplyStairClimb(bot, ctx, SUPPLY_CLIMB_LIFTS);
  if (climb.surface) {
    return acted(`surfaced for the portal supply: ${climb.message}`, { phase: "nether_prep", reason: "supply-surface-ascent" });
  }
  if (climb.rise > 0) {
    noteSupplyAscentStall(state, climb);
    return acted(`surfacing for the portal supply: ${climb.message}`, { phase: "nether_prep", reason: "supply-surface-ascent" });
  }
  if (key) blocked[key] = Date.now() + SUPPLY_CLIMB_BLOCKED_MS;
  // Two empty ascents mean the heading is wrong, not that the wood will
  // appear: turn the stair and forget the poisoned plan before the next beat.
  if (noteSupplyAscentStall(state, climb) >= 2) rotateSupplyClimb(state, bot);
  return waiting(`surface ascent for the portal supply blocked: ${climb.message}${up?.message ? `; ${up.message}` : ""}`, {
    phase: "nether_prep",
    reason: "supply-ascent-blocked",
  });
}

async function shiftForSupplyScout(bot, ctx, label, target = null, allowWet = false) {
  const me = flooredEntityPosition(bot?.entity?.position);
  if (!me) return null;
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : (ctx.state = {}); const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  let u, v;
  if (target) { u = target.x - me.x; v = target.z - me.z; }
  else {
    const leg = Math.max(0, Number(state._supplySpiralLeg) || 0), step = Math.max(0, Number(state._supplySpiralStep) || 0);
    const clear = (d) => { const x = Math.floor(me.x + d[0] * 12), z = Math.floor(me.z + d[1] * 12), open = (y) => { const b = blockAt(bot, x, y, z); return !!b && b.boundingBox === "empty" && !PROBE_UNSAFE_RE.test(normalizeName(b.name)) && !b.getProperties?.().waterlogged; }, floor = blockAt(bot, x, me.y - 1, z); return open(me.y) && open(me.y + 1) && floor?.boundingBox === "block" && !PROBE_UNSAFE_RE.test(normalizeName(floor.name)); };
    const pick = clear(dirs[leg % dirs.length]) ? dirs[leg % dirs.length] : dirs.find(clear);
    if (!pick) return null;
    [u, v] = pick;
    if (step + 1 >= Math.floor(leg / 2) + 1) { state._supplySpiralLeg = leg + 1; state._supplySpiralStep = 0; } else state._supplySpiralStep = step + 1;
  }
  const len = Math.hypot(u, v) || 1;
  const moved = await withoutPathDigging(bot, () => runEquipmentAction(bot, ctx, { type: "goto", x: me.x + (u / len) * 12, y: me.y, z: me.z + (v / len) * 12, range: 3, timeoutMs: 9000, allowWet }));
  if (!moved?.ok) return null;
  return acted(`shifted 12m to scout ${label}`, { phase: "nether_prep", reason: `supply-${label}-scout` });
}

/**
 * One bounded beat of overworld portal-supply recovery. It only uses materials
 * already in the world/inventory and reports `waiting` (never a fake done) until
 * the shared contract is satisfied. Every deficit maps to real world work:
 * tunneling/smelting for iron, a surface climb for wood, gravel digging for
 * flint, and independent bucket/table crafts.
 */
async function portalSupplyRecoveryStep(bot, ctx, supply, { hpEatTried = false } = {}) {
  if (!supply || supply.ready) return null;
  const snapshot = ctx.snapshot;
  // m2k5: the surface is a real open-sky column, not a Y threshold. #18D stood
  // five blocks under the lid at y=58, counted itself "on the surface" and
  // scouted wood it could never reach while the exit stayed shut.
  const onSurface = await supplySkyOpen(bot);
  const forcedResolve = forcedSupplyResolveRequested(ctx);
  if (forcedResolve) clearForcedSupplyResolve(ctx);

  const ctxState = ctx.state && typeof ctx.state === "object" ? ctx.state : (ctx.state = {});
  const memory = ctxState.memory && typeof ctxState.memory === "object" ? ctxState.memory : (ctxState.memory = {});
  const supplyLog = ctx.log || (() => {});
  const forcedBypass = ctxState._forceSupplyBypass === true || memory._forceSupplyBypass != null;
  if (forcedBypass) {
    delete ctxState._forceSupplyBypass;
    if (memory._forceSupplyBypass != null) delete memory._forceSupplyBypass;
    ctxState.supplyHpForceBypassConsumed = (Number(ctxState.supplyHpForceBypassConsumed) || 0) + 1;
  }

  const hpPlan = portalHpRegenPlan(bot, snapshot, supply);
  const hpGateActive = hpPlan.hpDeficit && supply?.hpBypassed !== true;
  if (!hpGateActive) {
    if (!hpPlan.hpDeficit) {
      if (ctxState._portalHpBypassUntil) ctxState._portalHpBypassUntil = 0;
      if (bot?._portalHpBypassUntil) bot._portalHpBypassUntil = 0;
      if (memory.portalHpBypass) memory.portalHpBypass = null;
    }
    if (memory.supplyHpHold) memory.supplyHpHold = null;
  } else {
    if (hpPlan.shouldEat && !hpEatTried) {
      if (!bot._eating) {
        bot._eatBusyUntil = 0;
        bot._eatingUntil = 0;
      }
      const ate = await consumePortalRation(bot, ctx, hpPlan.foodName);
      if (ate.ok) {
        memory.supplyHpHold = {
          x: Number(bot?.entity?.position?.x) || 0,
          y: Number(bot?.entity?.position?.y) || 0,
          z: Number(bot?.entity?.position?.z) || 0,
          hp: hpPlan.hp,
          cycles: 1,
          firstAt: Date.now(),
          lastAt: Date.now(),
        };
        supplyLog(
          `[supply-hp] hp=${hpPlan.hp.toFixed(1)} food=${ate.foodBefore}->${ate.foodAfter} ate=${hpPlan.foodName}`
        );
        return acted(`ate ${hpPlan.foodName} for hp regen (hp=${hpPlan.hp.toFixed(1)} food=${ate.foodAfter})`, {
          phase: "nether_prep",
          reason: "supply-hp-eat",
        });
      }
      supplyLog(
        `[supply-hp] hp=${hpPlan.hp.toFixed(1)} food=${hpPlan.food} eat-failed ${ate.result?.message || "food-did-not-rise"}`
      );
    }
    const nowMs = Date.now();
    const tracked = trackSupplyHpHold(memory, bot, hpPlan.hp, nowMs);
    supplyLog(
      `[supply-hp] hp=${hpPlan.hp.toFixed(1)}/${hpPlan.hpTarget} food=${hpPlan.food} cycles=${tracked.hold.cycles}` +
        `${hpPlan.foodName ? ` ration=${hpPlan.foodName}` : ""}`
    );
    const unrecoverable = !hpPlan.foodName || hpPlan.food < HP_REGEN_FOOD_MIN;
    const safeToBypass =
      hpPlan.hp >= PORTAL_HP_BYPASS_MIN && !nearbyHostileThreat(bot);
    if (unrecoverable && safeToBypass && (tracked.stalled || forcedBypass)) {
      const until = nowMs + PORTAL_HP_BYPASS_TTL_MS;
      bot._portalHpBypassUntil = until;
      ctxState._portalHpBypassUntil = until;
      memory.portalHpBypass = { until, hp: hpPlan.hp, food: hpPlan.food, at: nowMs };
      memory.supplyHpHold = null;
      supplyLog(
        `[supply-hp] hp=${hpPlan.hp.toFixed(1)} food=${hpPlan.food} bypass=${Math.round(PORTAL_HP_BYPASS_TTL_MS / 1000)}s unrecoverable(food<${HP_REGEN_FOOD_MIN})`
      );
      return acted(
        `bypassed hp supply gate at hp=${hpPlan.hp.toFixed(1)} food=${hpPlan.food} (no ration reaches food>=${HP_REGEN_FOOD_MIN})`,
        { phase: "nether_prep", reason: "supply-hp-bypass" }
      );
    }
    return waiting(`portal supply hp recovery hp=${hpPlan.hp.toFixed(1)}/${hpPlan.hpTarget} food=${hpPlan.food}`, {
      phase: "nether_prep",
      reason: "portal-supply",
    });
  }

  if (junkDropDue(bot, ctx)) {
    const dropped = await dropJunkIfNeeded(bot, ctx).catch(() => null);
    if (dropped?.status === STAGE_STATUS.ACTED) return dropped;
  }

  if (supply.ironPickUses < IRON_PICK_RESERVE_USES) {
    const ingots = count(snapshot, bot, "iron_ingot");
    if (ingots >= 3 && ctx.mcData?.itemsByName?.iron_pickaxe) {
      const crafted = await craftEquipmentItem(bot, ctx, "iron_pickaxe", 1);
      if (crafted?.ok) return acted("crafted replacement iron_pickaxe for the nether reserve", { phase: "nether_prep", reason: "craft-iron-pickaxe" });
      const relocated = relocateCraftStage(crafted);
      if (relocated) return relocated;
    }
    const raw = rawIronInput(snapshot, bot);
    if (raw.total > 0) {
      const smelt = await smeltIronIfPossible(bot, ctx, 3, 3);
      if (smelt && !smelt.unmet) return smelt;
      if (smelt?.unmet === "fuel") {
        const coal = findSafeCoalOre(bot, 32, ctx.state);
        if (coal?.position) return await mineOreStep(bot, ctx, coal, "coal-ore");
      }
    }
    const ore = computeIronAndFuelPlan(bot).ironNeed > 0 ? findSafeIronOre(bot, 32, ctx.state) : null;
    if (ore?.position) return await mineOreStep(bot, ctx, ore, "iron-ore");
    // No visible vein is not a dead end: the iron band tunnel digs toward one,
    // smelts and recrafts the reserve instead of waiting supply-iron-pickaxe.
    if (hasIronTunnelPick(bot) || stonePickCraftPossible(bot)) {
      const tunnel = await ironTunnelBandStep(bot, ctx);
      if (tunnel) return tunnel;
    }
    return waiting(`iron pick reserve ${supply.ironPickUses}/${IRON_PICK_RESERVE_USES} — no pick to tunnel for iron yet`, {
      phase: "nether_prep",
      reason: "supply-iron-pickaxe",
    });
  }

  const stoneRequirement = getStonePickaxeRequirement(bot, { onSurface });

  if (!hasSufficientStonePickaxes(bot, { targetUses: stoneRequirement.targetUses })) {
    if (forcedResolve) {
      // #18E: the bag was not refusing for lack of room, but the capped craft
      // never ran. One clean resolution pass: toss junk, sacrifice a sub-15-use
      // pick, then retry the craft exactly once.
      await dropJunkInline(bot, ctx).catch(() => false);
      await dropWornStonePicks(bot, ctx, 1).catch(() => false);
    }
    const crafted = await ensureStonePickaxeSupply(bot, ctx, stoneRequirement.targetUses);
    const craftBlocked =
      crafted?.status === STAGE_STATUS.BLOCKED && /^craft-pickaxe/.test(String(crafted?.reason || ""));
    if (crafted && !craftBlocked) {
      if (forcedResolve) clearForcedTunnelRelocate(ctx);
      return crafted;
    }
    // m2k6: if the pick cannot be produced here, underground is the wrong
    // place to keep asking. Climb for wood/cobble instead of emitting the same
    // `portal supply incomplete: stone_pickaxe` until TIMEBOX.
    if (!onSurface) {
      const up = await ascendForSupply(bot, ctx);
      if (up) return up;
    }
    if (!stonePickCraftPossible(bot)) {
      if (crafted) return crafted;
      return waiting(`stone pick supply ${stonePickTotalUses(bot)}/${stoneRequirement.targetUses} — no wood/cobble`, {
        phase: "nether_prep",
        reason: "supply-stone-pickaxe",
      });
    }
    if (crafted) return crafted;
  }

  const woodEquiv = Number.isFinite(Number(supply.woodEquiv)) ? Number(supply.woodEquiv) : supply.woodUnits;
  const woodFloor = Number.isFinite(Number(supply.woodFloor)) ? Number(supply.woodFloor) : PORTAL_SUPPLY_MIN.woodUnits;
  if (woodEquiv < woodFloor) {
    if (onSurface) {
      const junkDrop = memory.ironTunnel && typeof memory.ironTunnel === "object" ? memory.ironTunnel.junkDrop : null;
      const junkDropAt = junkDrop && typeof junkDrop === "object" ? junkDrop.at : undefined;
      if (inventoryFreeSlots(bot) <= 2 && junkDrop) junkDrop.at = 0;
      if (inventoryFreeSlots(bot) <= 2) await dropJunkInline(bot, ctx).catch(() => false);
      if (junkDrop && junkDrop.at === 0) junkDrop.at = junkDropAt;
      const forcedRelocate = forcedResolve || forcedTunnelRelocateRequested(ctx);
      if (forcedRelocate) {
        ctxState._forceTunnelRelocate = false; ctxState._forceSupplyResolve = false;
        if (ctxState.memory && typeof ctxState.memory === "object") { delete ctxState.memory._forceTunnelRelocate; delete ctxState.memory._forceSupplyResolve; }
        if (inventoryFreeSlots(bot) <= 4) await dropJunkInline(bot, ctx).catch(() => false);
        ctxState._supplySpiralLeg = Math.max(0, Number(ctxState._supplySpiralLeg) || 0) + 1; ctxState._supplySpiralStep = 0;
        if (gotoBudgetLeft(ctx) > 0) { const relocated = await shiftForSupplyScout(bot, ctx, "wood"); if (relocated) return relocated; }
      }
      const gathered = await gatherSurfaceLogs(bot, ctx, 3);
      if (gathered) return gathered;
      if (!forcedRelocate) {
        const shifted = await shiftForSupplyScout(bot, ctx, "wood");
        if (shifted) return shifted;
      }
      if (supply.craftingTables >= PORTAL_SUPPLY_MIN.craftingTables || countInventoryRegex(bot, /_planks$/) < 4) {
        return waiting(`wood reserve ${woodEquiv}/${woodFloor} planks-equivalent`, {
          phase: "nether_prep",
          reason: "supply-wood",
        });
      }
    } else {
      // Underground there is no tree to fetch: every beat must add height or at
      // least leave the cell the ascent refuses. Reporting `waiting` here is the
      // #18D paralysis that armed the same route cooldown 27 times.
      const up = await ascendForSupply(bot, ctx);
      if (up && up.status !== STAGE_STATUS.WAITING) return up;
      const shifted = await shiftForSupplyScout(bot, ctx, "wood");
      if (shifted) return shifted;
      if (up) return up;
      return blocked("underground wood reserve and the ascent out is blocked", {
        phase: "nether_prep",
        reason: "supply-ascent-blocked",
      });
    }
  }

  if (supply.sticks < PORTAL_SUPPLY_MIN.sticks) {
    const planks = countInventoryRegex(bot, /_planks$/);
    if (planks >= 2) {
      const crafted = await craftEquipmentItem(bot, ctx, "stick", 4);
      if (crafted?.ok) return acted("crafted sticks for the portal supply", { phase: "nether_prep", reason: "craft-supply-sticks" });
      const relocated = relocateCraftStage(crafted);
      if (relocated) return relocated;
    } else {
      const plankName = plankCraftFromLog(bot);
      if (plankName) {
        const crafted = await craftEquipmentItem(bot, ctx, plankName, 4);
        if (crafted?.ok) return acted(`crafted ${plankName} for the portal supply`, { phase: "nether_prep", reason: "craft-supply-planks" });
      }
    }
  }

  // A missing bench is craftable from logs even when the stick count is already
  // satisfied: planks first, then the 3x3 crafting_table.
  if (supply.craftingTables < PORTAL_SUPPLY_MIN.craftingTables) {
    // m2k6: the bench that the armor craft placed is usually still beside the
    // bot. Dig it back up before paying four planks for a duplicate.
    const nearbyTable = findWorldCraftingTable(bot, 6);
    if (nearbyTable?.position && (await reclaimCraftingTable(bot, ctx, nearbyTable).catch(() => false))) {
      return acted("reclaimed the nearby crafting_table for the nether", { phase: "nether_prep", reason: "supply-table-reclaim" });
    }
    let planks = countInventoryRegex(bot, /_planks$/);
    if (planks < 4) {
      const plankName = plankCraftFromLog(bot);
      if (plankName) {
        const crafted = await craftEquipmentItem(bot, ctx, plankName, Math.max(1, 4 - planks));
        if (crafted?.ok) return acted(`crafted ${plankName} for the missing crafting_table`, { phase: "nether_prep", reason: "craft-supply-planks" });
        const relocated = relocateCraftStage(crafted);
        if (relocated) return relocated;
      }
      planks = countInventoryRegex(bot, /_planks$/);
    }
    if (planks >= 4) {
      const crafted = await craftEquipmentItem(bot, ctx, "crafting_table", 1);
      if (crafted?.ok) return acted("crafted a spare crafting_table for the nether", { phase: "nether_prep", reason: "craft-supply-table" });
      const relocated = relocateCraftStage(crafted);
      if (relocated) return relocated;
    }
  }

  if (supply.cobble < PORTAL_SUPPLY_MIN.cobblestone) {
    const need = PORTAL_SUPPLY_MIN.cobblestone - supply.cobble + 8;
    const collected = await runEquipmentAction(bot, ctx, {
      type: "collect",
      block: "stone",
      count: Math.min(64, need),
      maxDistance: 24,
      timeoutMs: 26000,
    });
    if (collected?.ok) return acted(`gathering cobblestone for the portal reserve ${supply.cobble}/${PORTAL_SUPPLY_MIN.cobblestone}`, { phase: "nether_prep", reason: "supply-cobblestone" });
  }

  if (supply.buckets < PORTAL_SUPPLY_MIN.buckets && count(snapshot, bot, "iron_ingot") >= 3 && ctx.mcData?.itemsByName?.bucket) {
    const crafted = await craftEquipmentItem(bot, ctx, "bucket", 1);
    if (crafted?.ok) return acted("crafted a bucket for the portal supply", { phase: "nether_prep", reason: "supply-bucket" });
    const relocated = relocateCraftStage(crafted);
    if (relocated) return relocated;
  }

  const bucketIngots = count(snapshot, bot, "iron_ingot");
  const needIron = (supply.buckets < PORTAL_SUPPLY_MIN.buckets && bucketIngots < 3) || (!supply.lighter && count(snapshot, bot, "flint") >= 1 && bucketIngots < 1);
  if (needIron) {
    const ironGoal = supply.buckets < PORTAL_SUPPLY_MIN.buckets ? 3 : 1;
    const raw = rawIronInput(snapshot, bot);
    if (raw.total > 0) {
      const smelt = await smeltIronIfPossible(bot, ctx, ironGoal, ironGoal);
      if (smelt && !smelt.unmet) return smelt;
      if (smelt?.unmet === "fuel") { const coal = findSafeCoalOre(bot, 32, ctx.state); if (coal?.position) return await mineOreStep(bot, ctx, coal, "coal-ore"); }
    }
    const ore = findSafeIronOre(bot, 32, ctx.state);
    if (ore?.position) return await mineOreStep(bot, ctx, ore, "iron-ore");
    if (hasIronTunnelPick(bot) || stonePickCraftPossible(bot)) { const tunnel = await ironTunnelBandStep(bot, ctx); if (tunnel) return tunnel; }
  }

  if (supply.waterBuckets < PORTAL_SUPPLY_MIN.waterBuckets && countExact(bot, "bucket") >= 1) {
    const filled = await dryScoopWaterForSupply(bot, ctx, ctx.state);
    if (filled) return filled;
  }

  if (!supply.lighter) {
    if (count(snapshot, bot, "flint") >= 1 && count(snapshot, bot, "iron_ingot") >= 1 && ctx.mcData?.itemsByName?.flint_and_steel) {
      const crafted = await craftEquipmentItem(bot, ctx, "flint_and_steel", 1);
      if (crafted?.ok) return acted("crafted flint_and_steel for the portal supply", { phase: "nether_prep", reason: "supply-lighter" });
      const relocated = relocateCraftStage(crafted);
      if (relocated) return relocated;
    } else if (count(snapshot, bot, "flint") < 1) {
      // Flint comes from gravel. Dig up to three nearby gravel cubes; when the
      // scan is empty, shift the scout and let the next beat rescan.
      let dug = 0;
      for (let i = 0; i < 3; i += 1) {
        const gravel = findGravelForSupply(bot, 24);
        if (!gravel) break;
        const result = await withoutPathDigging(bot, () =>
          runEquipmentAction(bot, ctx, { type: "dig", x: gravel.x, y: gravel.y, z: gravel.z, timeoutMs: 8000 })
        );
        if (!result?.ok) break;
        dug += 1;
      }
      if (dug > 0) {
        return acted(`dug ${dug} gravel for flint (flint=${count(snapshot, bot, "flint")})`, { phase: "nether_prep", reason: "supply-flint" });
      }
      const shifted = await shiftForSupplyScout(bot, ctx, "gravel");
      if (shifted) return shifted;
    }
  }

  return waiting(`portal supply incomplete: ${supply.missing.join("+") || "none"}`, {
    phase: "nether_prep",
    reason: "portal-supply",
  });
}

function supplyGotoBudget(ctx) {
  const budget = ctx?.gotoBudget;
  if (!budget) return true;
  const used = Number(budget.count ?? budget.used ?? 0);
  if (!(used < Number(budget.max ?? 2))) return false;
  budget.count = budget.used = used + 1;
  return true;
}

function waterSupplyCandidates(bot, maxDistance, bans, state = null) {
  const now = Date.now(), seen = new Set(), out = [], protectedWater = speedrunPhaseWaterKeys(state);
  let hits = [];
  try { hits = bot?.findBlocks?.({ matching: (block) => isWaterSource(block), maxDistance, count: 16 }) || []; } catch { hits = []; }
  if (!hits.length) { try { const one = bot?.findBlock?.({ matching: (block) => isWaterSource(block), maxDistance }); if (one) hits = [one]; } catch {} }
  for (const hit of hits) {
    const raw = hit?.position || hit;
    if (!raw || ![raw.x, raw.y, raw.z].every((value) => Number.isFinite(Number(value)))) continue;
    const p = { x: Math.floor(Number(raw.x)), y: Math.floor(Number(raw.y)), z: Math.floor(Number(raw.z)) };
    const key = `${p.x},${p.y},${p.z}`;
    if (seen.has(key) || (bans && Number(bans[key]) > now) || protectedWater.has(key)) continue;
    seen.add(key); out.push(p);
  }
  const me = bot?.entity?.position;
  if (me) out.sort((a, b) => Math.hypot(a.x + 0.5 - me.x, a.y + 0.5 - me.y, a.z + 0.5 - me.z) - Math.hypot(b.x + 0.5 - me.x, b.y + 0.5 - me.y, b.z + 0.5 - me.z));
  return out;
}

function waterScoopStand(bot, source) {
  const me = bot?.entity?.position?.floored?.(); let best = null, bestScore = Infinity;
  for (let dx = -3; dx <= 3; dx += 1) for (let dz = -3; dz <= 3; dz += 1) for (let dy = -1; dy <= 1; dy += 1) {
    if (Math.hypot(dx, dy, dz) > 2.5) continue; const p = { x: source.x + dx, y: source.y + dy, z: source.z + dz };
    const body = blockAt(bot, p.x, p.y, p.z), head = blockAt(bot, p.x, p.y + 1, p.z), floor = blockAt(bot, p.x, p.y - 1, p.z);
    const bad = (b) => !b || b.boundingBox !== "empty" || /water|lava|fire|bubble/.test(normalizeName(b.name)) || b.getProperties?.().waterlogged === true;
    if (!floor || floor.boundingBox !== "block" || /^(magma_block|lava|water|fire|soul_fire)$/.test(normalizeName(floor.name)) || bad(body) || bad(head)) continue;
    const score = me ? Math.hypot(p.x - me.x, p.z - me.z) + Math.abs(p.y - me.y) * 2 : Math.hypot(dx, dy, dz); if (score < bestScore) { bestScore = score; best = p; }
  }
  return best;
}
function waterScoopReach(bot, source) {
  const pos = bot?.entity?.position;
  if (!pos) return false;
  const cx = source.x + 0.5, cy = source.y + 0.5, cz = source.z + 0.5, eye = { x: pos.x, y: pos.y + 1.62, z: pos.z };
  const len = Math.hypot(cx - eye.x, cy - eye.y, cz - eye.z); if (Math.hypot(cx - pos.x, cy - pos.y, cz - pos.z) > 4.1 || len > 4.2) return false;
  for (let i = 1, steps = Math.ceil(len * 2); i < steps; i += 1) {
    const b = blockAt(bot, eye.x + ((cx - eye.x) * i) / steps, eye.y + ((cy - eye.y) * i) / steps, eye.z + ((cz - eye.z) * i) / steps);
    if (b && b.boundingBox === "block") return false;
  }
  return true;
}
async function scoopWaterAt(bot, ctx, source) {
  const hadLock = !!bot._toolLock;
  bot._toolLock = true;
  try {
    return await withoutPathDigging(bot, () => runEquipmentAction(bot, ctx, { type: "use_block", block: "water", item: "bucket", x: source.x, y: source.y, z: source.z, maxDistance: 24 }));
  } finally { bot._toolLock = hadLock; }
}
export async function dryScoopWaterForSupply(bot, ctx, state = null) {
  if (countExact(bot, "water_bucket") > 0 || countExact(bot, "bucket") < 1) return null;
  const st = state && typeof state === "object" ? state : ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  const bans = st ? (st._portalWaterBans && typeof st._portalWaterBans === "object" ? st._portalWaterBans : (st._portalWaterBans = {})) : {};
  const now = Date.now();
  for (const [key, until] of Object.entries(bans)) if (!(Number(until) > now)) delete bans[key];
  const me = bot?.entity?.position;
  let attempted = 0;
  for (const source of waterSupplyCandidates(bot, 64, bans, st)) {
    const key = `${source.x},${source.y},${source.z}`;
    const distance = me ? Math.hypot(source.x + 0.5 - me.x, source.y + 0.5 - me.y, source.z + 0.5 - me.z) : Infinity;
    if (distance > 24) {
      if (!supplyGotoBudget(ctx)) return null;
      const shifted = await shiftForSupplyScout(bot, ctx, "water", source, false);
      if (shifted) return shifted;
      bans[key] = Date.now() + 60000;
      return acted(`water source at ${key} unreachable — banned 60s, trying the next dry source`, { phase: "nether_prep", reason: "supply-water-scout" });
    }
    const stand = waterScoopStand(bot, source);
    if (!stand) { bans[key] = Date.now() + 60000; attempted += 1; continue; }
    if (!waterScoopReach(bot, source)) {
      if (!supplyGotoBudget(ctx)) return null;
      const moved = await withoutPathDigging(bot, () => runEquipmentAction(bot, ctx, { type: "goto", x: stand.x, y: stand.y, z: stand.z, range: 1, timeoutMs: 9000, allowWet: false }));
      if (!moved?.ok || !waterScoopReach(bot, source)) {
        bans[key] = Date.now() + 60000;
        return acted(`water source at ${key} unreachable — banned 60s, trying the next dry source`, { phase: "nether_prep", reason: "supply-water-scout" });
      }
    }
    if (attempted >= 2) break;
    attempted += 1;
    const filled = await scoopWaterAt(bot, ctx, source);
    if (filled?.ok || countExact(bot, "water_bucket") > 0) return acted("filled water_bucket for the portal supply", { phase: "nether_prep", reason: "supply-water-bucket" });
    bans[key] = Date.now() + 60000;
  }
  if (attempted > 0) return acted("water sources for the portal bucket were unreachable — banned 60s, trying the next dry source", { phase: "nether_prep", reason: "supply-water-scout" });
  return supplyGotoBudget(ctx) ? await shiftForSupplyScout(bot, ctx, "water", null, false) : null;
}

export async function equipmentStep(bot, ctx) {
  const snapshot = ctx.snapshot;
  const control = ctx.control;
  const token = ctx.token;
  const state = ctx.state || {};
  const mcData = ctx.mcData;
  const log = ctx.log;
  // m2k #4: the 1.21.1 data bug is repaired once per registry, before any
  // smelt/armor/tunnel arithmetic reads a dig time.
  ensurePickaxeMaterialSpeeds(bot);
  const inNetherDim = isNetherDimension(snapshot?.dimension);
  equipStepReset(ctx);
  const before = equipmentDeficits(snapshot, { bot, state });
  if (!inNetherDim && !(before.armor >= EXPEDITION_MIN_ARMOR_POINTS && before.strongPieces >= 2) && !armorSoftBypassActive(bot, snapshot, state) && armorSoftCoreReady(bot, snapshot)) {
    const now = equipmentNow(ctx), prev = state._armorBailoutTiming && typeof state._armorBailoutTiming === "object" ? state._armorBailoutTiming : null;
    const beats = (Number(prev?.beats) || 0) + 1, since = Number.isFinite(Number(prev?.since)) ? Number(prev.since) : now; state._armorBailoutTiming = { beats, since };
    if (beats >= ARMOR_SOFT_BAILOUT_BEATS || now - since >= ARMOR_SOFT_BAILOUT_MS) {
      const until = Date.now() + ARMOR_SOFT_BYPASS_TTL_MS; state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
      state.memory.armorSoftBypass = { until, at: Date.now(), beats, armor: before.armor }; state._armorSoftBypassUntil = until; bot._armorSoftBypassUntil = until;
      if (snapshot && typeof snapshot === "object") snapshot._armorSoftBypassUntil = until;
      ctx.log?.(`[supply-armor] soft-bailout after ${beats} beats/${Math.max(0, Math.round((now - since) / 1000))}s: core armor=${before.armor} shield+iron_pickaxe+bucket+food ready; deferring secondary iron_leggings to the portal pipeline`);
      return acted(`soft-bailed armor_shield_food: core armor=${before.armor} with shield/iron_pickaxe/bucket/food; secondary iron_leggings deferred`, { phase: "nether_prep", reason: "armor-soft-bailout" });
    }
  }
  const supply = inNetherDim ? null : portalSupplyDeficits(bot, snapshot, { state });
  const foodBypass = !inNetherDim && portalFoodSoftBypass(bot, snapshot, state);
  const missing = before.missing.filter((m) => !(foodBypass && m === "food"));
  const coreMissing = before.coreMissing.filter((m) => !(foodBypass && m === "food"));
  if (foodBypass && state && !state._portalFoodSoftBypassLogged) {
    state._portalFoodSoftBypassLogged = true;
    ctx.log?.(`[supply-food] supply food soft-bypass hp=${Number(snapshot?.hp ?? bot?.health ?? 0)} food=${botFoodLevel(bot, snapshot)} bank=${Number(snapshot?.inventory?.foodPoints) || 0}`);
  }
  if (missing.length === 0 && (!supply || supply.ready)) {
    if (supply?.ready && supply.waterBuckets >= 1 && supply.buckets === 1 && count(snapshot, bot, "iron_ingot") >= 3 && ctx.mcData?.itemsByName?.bucket) {
      const crafted = await craftEquipmentItem(bot, ctx, "bucket", 1);
      if (crafted?.ok) return acted("crafted a second bucket for the double lava scoop", { phase: "nether_prep", reason: "supply-bucket" });
    }
    state.plannerMetrics = state.plannerMetrics || {};
    if (!state.plannerMetrics.preparationDoneAt) state.plannerMetrics.preparationDoneAt = Date.now();
    return done(`equipment ready armor=${before.armor} food=${before.foodPoints}`, { reason: "equipment-ready" });
  }

  const armorEquip = await equipArmorPreservingGold(bot, control, token).catch(() => []);
  if (armorEquip.length) {
    return acted(`equipped armor ${armorEquip.map((x) => x.item.name).join("+")}`, { phase: "nether_prep", reason: "equip-armor" });
  }
  if (await equipShieldIfCarried(bot, snapshot, control, token).catch(() => false)) {
    return acted("equipped shield", { phase: "nether_prep", reason: "equip-shield" });
  }

  const missingGold = snapshot?.armor?.hasGoldHelmet !== true && !hasCarried(bot, "golden_helmet");
  if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
    const nuggetCraft = await craftGoldIngotFromNuggets(bot, ctx);
    if (nuggetCraft?.ok) return acted("crafted gold_ingot from 9 nuggets", { phase: "nether_prep", reason: "craft-gold-ingot", milestone: "GOLD_NUGGET_SMELT" });
  }
  if (missingGold && count(snapshot, bot, "gold_ingot") >= GOLD_HELMET_INGOT_COST && mcData?.itemsByName?.golden_helmet) {
    const crafted = await craftEquipmentItem(bot, ctx, "golden_helmet", 1);
    if (crafted?.ok) {
      const equipped = await equipCraftedArmorPiece(bot, ctx, "golden_helmet");
      return acted(`crafted golden_helmet${equipped ? "; equipped" : ""}`, { phase: "nether_prep", reason: "craft-gold-helmet", milestone: "GOLD_HELMET" });
    }
    const relocated = relocateCraftStage(crafted);
    if (relocated) return relocated;
  }

  const foodMissing = before.foodPoints < EXPEDITION_MIN_FOOD_POINTS && !foodBypass;
  const hpPlan = portalHpRegenPlan(bot, snapshot, supply);
  const hpGateActive = hpPlan.hpDeficit && supply?.hpBypassed !== true;
  let hpEatTried = false;
  const rationNeeded =
    ((hpGateActive && hpPlan.shouldEat) || (foodMissing && hpPlan.food < HP_REGEN_FOOD_MIN && !!hpPlan.foodName)) &&
    hpPlan.food < HP_REGEN_FOOD_FULL;
  if (rationNeeded) {
    if (!bot._eating) {
      bot._eatBusyUntil = 0;
      bot._eatingUntil = 0;
    }
    if (hpGateActive) hpEatTried = true;
    const ate = await consumePortalRation(bot, ctx, hpPlan.foodName);
    if (ate.ok) {
      ctx.log?.(`[supply-hp] hp=${hpPlan.hp.toFixed(1)} food=${ate.foodBefore}->${ate.foodAfter} ate=${hpPlan.foodName}`);
      const hpTag = hpGateActive ? "supply-hp-eat" : "eat-ration";
      const message = hpGateActive
        ? `ate ${hpPlan.foodName} for hp regen (hp=${hpPlan.hp.toFixed(1)} food=${ate.foodAfter})`
        : "ate expedition ration";
      return acted(message, { phase: "nether_prep", reason: hpTag });
    }
    if (hpGateActive) {
      ctx.log?.(`[supply-hp] hp=${hpPlan.hp.toFixed(1)} food=${hpPlan.food} eat-failed ${ate.result?.message || "food-did-not-rise"}`);
    }
  }

  const inNether = isNetherDimension(snapshot?.dimension);
  if (inNether) {
    const piece = craftableArmorPiece(bot, snapshot);
    if (piece && mcData?.itemsByName?.[piece.name]) {
      const crafted = await craftEquipmentItem(bot, ctx, piece.name, 1);
      if (crafted?.ok) {
        const equipped = await equipCraftedArmorPiece(bot, ctx, piece.name);
        return acted(`crafted ${piece.name}${equipped ? "; equipped" : ""}`, { phase: "nether_prep", reason: "craft-armor", milestone: "EXPEDITION_ARMOR" });
      }
      return relocateCraftStage(crafted) || blocked(`${piece.name} craft failed: ${crafted?.message || "no result"}`, { reason: "armor-craft-failed" });
    }
    if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
      const ore = findSafeGoldOre(bot, 32, ctx.state);
      if (ore?.position) {
        const approach = await approachExposedGoldOre(bot, ctx, ore);
        if (approach) return approach;
        return await mineOreStep(bot, ctx, ore, "nether_gold_ore");
      }
      return blocked("gold helmet missing and no safe gold ore", { reason: "gold-shortage" });
    }
    return blocked(`expedition kit incomplete: ${before.missing.join("+")}`, { reason: "kit-shortage" });
  }

  const ironSupply = await overworldIronArmorStep(bot, ctx);
  if (ironSupply) return ironSupply;

  const supplyRecovery = await portalSupplyRecoveryStep(bot, ctx, supply, { hpEatTried });
  if (supplyRecovery) return supplyRecovery;

  if (coreMissing.length > 0) {
    return waiting(`holding overworld armor preparation armor=${before.armor} missing=${coreMissing.join("+") || "none"}`, {
      phase: "nether_prep",
      reason: "armor-prep-hold",
    });
  }

  // Once the core overworld kit is complete there is no remaining legacy
  // supply work here: overworld.portal owns entry, and missing gold is a
  // Nether-side equipment goal. In particular this path must never reopen
  // phaseDiamond merely because golden_helmet is absent.
  return waiting(`core kit ready; enter_nether before remaining gold work (${before.missing.join("+") || "none"})`, {
    phase: "portal",
    reason: "enter-nether-next",
  });
}

export function needsOverworldResupply(snapshot) {
  const d = equipmentDeficits(snapshot);
  return isNetherDimension(snapshot?.dimension) && d.coreMissing.length > 0;
}
