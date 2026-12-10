import { executeAction } from "../../actions.js";
import { armorPoints } from "../../insurance.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, done, waiting } from "../../planner/stage.js";
import { countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";

export const EXPEDITION_MIN_ARMOR_POINTS = 14;
export const EXPEDITION_MIN_FOOD_POINTS = 16;
export const GOLD_HELMET_INGOT_COST = 5;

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
export function equipmentDeficits(snapshot) {
  const missing = [];
  const armor = Number(snapshot?.armor?.points) || 0;
  const foodPoints = Number(snapshot?.inventory?.foodPoints) || 0;
  if (armor < EXPEDITION_MIN_ARMOR_POINTS) missing.push("armor");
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
    foodPoints,
  };
}

export function equipmentAdmission(snapshot) {
  const deficits = equipmentDeficits(snapshot);
  return { ok: deficits.ready, reasons: deficits.missing, deficits };
}

/**
 * equipAllArmor's tier ordering is correct in the overworld but disastrous in
 * the Nether: an iron helmet in the bag replaces the one golden piece that
 * keeps piglins calm. This variant keeps a worn golden helmet pinned and
 * deliberately prefers the golden helmet over an equal-points iron helmet.
 */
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
    if (dest === "head" && current && normalizeName(current.name) !== "golden_helmet" && itemPoints(current) > itemPoints(chosen)) continue;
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

function craftableArmorPiece(bot, snapshot) {
  const slots = bot?.inventory?.slots || [];
  const pieces = [
    ["iron_chestplate", slots[6]],
    ["iron_leggings", slots[7]],
    ["iron_boots", slots[8]],
  ];
  const ingots = count(snapshot, bot, "iron_ingot");
  for (const [name, worn] of pieces) {
    const kind = name.split("_")[1];
    const carriedBetter = inventoryItems(bot).some((item) => normalizeName(item.name) === name);
    if (carriedBetter) continue; // equip pass owns this piece
    const wornPoints = itemPoints(worn);
    const targetPoints = itemPoints({ name });
    if (wornPoints >= targetPoints) continue;
    if (ingots >= ARMOR_COST[kind] + 3) return { name, cost: ARMOR_COST[kind] };
  }
  return null;
}

function blockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
  } catch {
    return null;
  }
}

function safeOreCell(bot, block) {
  const p = block?.position;
  if (!p) return false;
  const hazard = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(normalizeName(b?.name));
  if (hazard(blockAt(bot, p.x, p.y, p.z))) return false;
  if (hazard(blockAt(bot, p.x, p.y - 1, p.z))) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (hazard(blockAt(bot, p.x + dx, p.y, p.z + dz))) return false;
  }
  return true;
}

export function findSafeGoldOre(bot, maxDistance = 32) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    return bot.findBlock({
      matching: (block) => /^(nether_gold_ore|gold_ore|deepslate_gold_ore)$/.test(normalizeName(block?.name)) && safeOreCell(bot, block),
      maxDistance,
    });
  } catch {
    return null;
  }
}

function legacyStageResult(result) {
  return result?.ok
    ? acted(result.message || "legacy supply step", { milestone: result.milestone, telemetry: result.telemetry })
    : blocked(result?.message || "legacy supply step failed");
}

/**
 * One equipment/supply beat. It first uses what is already carried, then
 * crafts the cheapest missing prepared-kit piece, and only then delegates the
 * unmigrated overworld gathering/smelting problem to the legacy adapter.
 * Inside the Nether it never opens the old blaze farm path: a hard lack of
 * kit is reported as blocked so the expedition can retreat/resupply instead.
 */
export async function equipmentStep(bot, ctx) {
  const snapshot = ctx.snapshot;
  const control = ctx.control;
  const token = ctx.token;
  const state = ctx.state || {};
  const mcData = ctx.mcData;
  const log = ctx.log;
  const before = equipmentDeficits(snapshot);
  if (before.ready) {
    state.plannerMetrics = state.plannerMetrics || {};
    if (!state.plannerMetrics.preparationDoneAt) state.plannerMetrics.preparationDoneAt = Date.now();
    return done(`equipment ready armor=${before.armor} food=${before.foodPoints}`);
  }

  const armorEquip = await equipArmorPreservingGold(bot, control, token).catch(() => []);
  if (armorEquip.length) {
    return acted(`equipped armor ${armorEquip.map((x) => x.item.name).join("+")}`, { phase: "nether_prep" });
  }
  if (await equipShieldIfCarried(bot, snapshot, control, token).catch(() => false)) {
    return acted("equipped shield", { phase: "nether_prep" });
  }

  const missingGold = snapshot?.armor?.hasGoldHelmet !== true && !hasCarried(bot, "golden_helmet");
  if (missingGold && count(snapshot, bot, "gold_ingot") >= GOLD_HELMET_INGOT_COST && mcData?.itemsByName?.golden_helmet) {
    const crafted = await controlled(control, token, async () =>
      executeAction(bot, { type: "craft", item: "golden_helmet", count: 1 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
    );
    if (crafted?.ok) return acted("crafted golden_helmet", { phase: "nether_prep", milestone: "GOLD_HELMET" });
  }

  const piece = before.armor < EXPEDITION_MIN_ARMOR_POINTS ? craftableArmorPiece(bot, snapshot) : null;
  if (piece && mcData?.itemsByName?.[piece.name]) {
    const crafted = await controlled(control, token, async () =>
      executeAction(bot, { type: "craft", item: piece.name, count: 1 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
    );
    if (crafted?.ok) return acted(`crafted ${piece.name}`, { phase: "nether_prep", milestone: "EXPEDITION_ARMOR" });
  }

  const foodMissing = before.foodPoints < EXPEDITION_MIN_FOOD_POINTS;
  if (foodMissing && (bot.food ?? 20) < 18 && count(snapshot, bot, "cooked_beef") + count(snapshot, bot, "cooked_porkchop") + count(snapshot, bot, "bread") > 0) {
    const ate = await controlled(control, token, async () =>
      executeAction(bot, { type: "eat", timeoutMs: 8000 }, mcData).catch(() => ({ ok: false }))
    );
    if (ate?.ok) return acted("ate expedition ration", { phase: "nether_prep" });
  }

  const inNether = isNetherDimension(snapshot?.dimension);
  if (inNether) {
    if (missingGold && count(snapshot, bot, "gold_ingot") < GOLD_HELMET_INGOT_COST) {
      const ore = findSafeGoldOre(bot, 32);
      if (ore?.position) {
        const dug = await controlled(control, token, async () =>
          executeAction(bot, { type: "dig", x: ore.position.x, y: ore.position.y, z: ore.position.z, timeoutMs: 12000 }, mcData).catch((err) => ({ ok: false, message: err?.message || err }))
        );
        return dug?.ok ? acted("mining safe gold ore", { phase: "nether_prep" }) : blocked(`gold ore dig failed: ${dug?.message || "no route"}`);
      }
      return blocked("gold helmet missing and no safe gold ore", { reason: "gold-shortage" });
    }
    return blocked(`expedition kit incomplete: ${before.missing.join("+")}`, { reason: "kit-shortage" });
  }

  if (ctx.legacyAdapter) {
    const legacy = await ctx.legacyAdapter.step(bot, mcData, state, log);
    return legacyStageResult(legacy);
  }
  return waiting(`waiting for expedition kit ${before.missing.join("+")}`, { phase: "nether_prep" });
}

export function needsOverworldResupply(snapshot) {
  const d = equipmentDeficits(snapshot);
  return isNetherDimension(snapshot?.dimension) && (d.armor < EXPEDITION_MIN_ARMOR_POINTS || d.foodPoints < EXPEDITION_MIN_FOOD_POINTS || snapshot?.armor?.shieldOffhand !== true);
}
