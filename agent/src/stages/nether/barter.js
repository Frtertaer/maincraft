import { executeAction } from "../../actions.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, done, waiting, yielded } from "../../planner/stage.js";
import {
  countExact,
  fireResistancePotions,
  isFireResistancePotion,
  isNetherDimension,
  normalizeName,
} from "../../planner/snapshot.js";
import { findSafeGoldOre, GOLD_HELMET_INGOT_COST } from "./equipment.js";

export const BARTER_TIMEOUT_MS = 7000;
export const BARTER_RECONNECT_HOLD_MS = 1200;
export const BARTER_LOOT = new Set(["ender_pearl", "obsidian", "crying_obsidian", "fire_charge", "iron_nugget", "potion", "splash_potion", "lingering_potion"]);

function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") {
    try {
      return a.distanceTo(b);
    } catch {
      /* fall through */
    }
  }
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

function itemEntityName(entity) {
  try {
    const dropped = entity?.getDroppedItem?.();
    if (dropped?.name) return normalizeName(dropped.name);
  } catch {
    /* dropped-item metadata can be absent in mocks */
  }
  return normalizeName(entity?.item?.name ?? entity?.name ?? entity?.displayName);
}

export function fireResistanceSecured(snapshot) {
  const fr = snapshot?.fireResistance;
  return !!(fr && ((Number(fr.bottles) || 0) > 0 || (Number(fr.effectTicks) || 0) > 0));
}

/** Pearls alone do not finish barter: the Fire Resistance potion is part of the goal. */
export function barterComplete(snapshot) {
  const pearls = Number(snapshot?.inventory?.exact?.ender_pearl) || 0;
  return pearls >= 12 && fireResistanceSecured(snapshot);
}

export function goldHelmetObtained(bot, snapshot = null) {
  if (snapshot?.armor?.hasGoldHelmet) return true;
  if (bot?.inventory?.slots?.[5]?.name === "golden_helmet") return true;
  const counts = snapshot?.inventory?.exact;
  if (counts) return (Number(counts.golden_helmet) || 0) > 0;
  return countExact(bot, "golden_helmet") > 0;
}

/** Until the helmet exists, five ingots are untouchable crafting reserve. */
export function barterGoldAvailable(bot, snapshot = null) {
  const total = snapshot?.inventory?.exact ? Number(snapshot.inventory.exact.gold_ingot) || 0 : countExact(bot, "gold_ingot");
  const reserve = goldHelmetObtained(bot, snapshot) ? 0 : GOLD_HELMET_INGOT_COST;
  return Math.max(0, total - reserve);
}

function metaFlag(entity, fragments) {
  const wanted = Array.isArray(fragments) ? fragments : [fragments];
  const object = entity?.metadata;
  if (!object) return false;
  if (!Array.isArray(object) && typeof object === "object") {
    for (const key of Object.keys(object)) {
      const low = normalizeName(key);
      if (!wanted.some((f) => low.includes(f))) continue;
      const value = typeof object[key] === "object" && object[key] && "value" in object[key] ? object[key].value : object[key];
      if (value === true || value === 1 || value === "true") return true;
    }
  }
  if (Array.isArray(object)) {
    for (const entry of object) {
      const key = normalizeName(entry?.key ?? entry?.name ?? "");
      if (!wanted.some((f) => key.includes(f))) continue;
      const value = typeof entry === "object" && entry && "value" in entry ? entry.value : entry;
      if (value === true || value === 1 || value === "true") return true;
    }
  }
  return false;
}

export function isAdultPiglin(entity) {
  if (normalizeName(entity?.name ?? entity?.displayName) !== "piglin") return false;
  if (entity.isBaby === true || entity.baby === true || entity.child === true) return false;
  if (metaFlag(entity, ["baby", "child"])) return false;
  return true;
}

export function isCalmAdultPiglin(entity) {
  if (!isAdultPiglin(entity)) return false;
  if (entity.isValid === false || entity.angry === true || entity.isAngry === true || entity.hostile === true) return false;
  if (entity.target || entity.attackTarget || entity.targetEntity) return false;
  if (metaFlag(entity, ["angry", "aggro", "hostile"])) return false;
  return true;
}

export function nearestCalmPiglin(bot, maxDistance = 18) {
  const me = bot?.entity?.position;
  if (!me) return null;
  let best = null;
  let bestD = Infinity;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity?.position || entity === bot.entity || !isCalmAdultPiglin(entity)) continue;
    const d = dist(me, entity.position);
    if (d <= maxDistance && d < bestD) {
      best = entity;
      bestD = d;
    }
  }
  return best;
}

function findGoldIngot(bot) {
  try {
    return bot?.inventory?.items?.().find((item) => normalizeName(item.name) === "gold_ingot" && (item.count || 0) > 0) || null;
  } catch {
    return null;
  }
}

function barterState(state) {
  state._plannerBarter = state._plannerBarter && typeof state._plannerBarter === "object" ? state._plannerBarter : null;
  return state._plannerBarter;
}

function clearBarterState(state) {
  state._plannerBarter = null;
}

function liveBarterProgress(bot, tx) {
  const pearls = countExact(bot, "ender_pearl") - (tx?.pearlsBefore || 0);
  const fireBottles = fireResistancePotions(bot).all.reduce((n, item) => n + (item.count || 0), 0) - (tx?.fireBefore || 0);
  return { pearls, fireBottles, any: pearls > 0 || fireBottles > 0 };
}

function goldIngotDropEntities(bot, radius = 9) {
  const me = bot?.entity?.position;
  if (!me) return [];
  return Object.values(bot?.entities || {}).filter((entity) => {
    if (!entity?.position || entity === bot.entity || entity.isValid === false) return false;
    if (dist(me, entity.position) > radius) return false;
    return itemEntityName(entity) === "gold_ingot";
  });
}

function barterLootEntities(bot, radius = 9) {
  const me = bot?.entity?.position;
  if (!me) return [];
  return Object.values(bot?.entities || {}).filter((entity) => {
    if (!entity?.position || entity === bot.entity || entity.isValid === false) return false;
    if (dist(me, entity.position) > radius) return false;
    const name = itemEntityName(entity);
    if (!BARTER_LOOT.has(name)) return false;
    if (/^(potion|splash_potion|lingering_potion)$/.test(name)) {
      const dropped = entity?.getDroppedItem?.() || entity?.item;
      return isFireResistancePotion(dropped);
    }
    return true;
  });
}

export async function pickupBarterLoot(bot, ctx, radius = 9) {
  const drops = barterLootEntities(bot, radius);
  let visited = 0;
  for (const drop of drops.slice(0, 3)) {
    const p = drop.position;
    const result = await controlled(ctx.control, ctx.token, async () =>
      executeAction(bot, { type: "goto", x: p.x, y: p.y, z: p.z, range: 1, timeoutMs: 3500 }, ctx.mcData).catch(() => ({ ok: false }))
    );
    if (result?.ok) visited += 1;
  }
  return visited;
}

async function digVisibleGold(bot, ctx) {
  const ore = findSafeGoldOre(bot, 32);
  if (!ore?.position) return null;
  const p = ore.position;
  const dug = await controlled(ctx.control, ctx.token, async () =>
    executeAction(bot, { type: "dig", x: p.x, y: p.y, z: p.z, timeoutMs: 12000 }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))
  );
  return dug?.ok ? acted("mining safe gold ore for barter", { phase: "barter" }) : blocked(`gold ore dig failed: ${dug?.message || "no route"}`, { reason: "gold-route" });
}

/**
 * One conservative piglin transaction. The state machine is intentionally
 * narrow: at most one ingot is in flight, a repeated step only waits/picks up,
 * and a generation mismatch (reconnect) invalidates the transaction without
 * throwing a second blind ingot.
 */
export async function barterStep(bot, ctx) {
  const snapshot = ctx.snapshot;
  const state = ctx.state || {};
  if (!isNetherDimension(snapshot?.dimension)) return waiting("barter waits for the nether", { phase: "barter" });
  if (barterComplete(snapshot)) return done("barter complete: pearls and fire resistance secured", { phase: "barter" });
  if (snapshot?.armor?.hasGoldHelmet !== true) return blocked("calm piglin barter requires a worn golden helmet", { reason: "gold-helmet-required" });

  const now = Date.now();
  const timeoutMs = Number(ctx.barterTimeoutMs) || BARTER_TIMEOUT_MS;
  let tx = barterState(state);
  if (tx) {
    if (tx.generation !== ctx.control?.generation) {
      clearBarterState(state);
      state._plannerBarterCooldownUntil = now + BARTER_RECONNECT_HOLD_MS;
      return yielded("barter reconnect — transaction invalidated, no blind ingot", { phase: "barter", reason: "reconnect" });
    }
    const progress = liveBarterProgress(bot, tx);
    await pickupBarterLoot(bot, ctx, 9).catch(() => 0);
    const afterPickup = liveBarterProgress(bot, tx);
    if (progress.any || afterPickup.any) {
      clearBarterState(state);
      return acted("barter payout collected", { phase: "barter", milestone: "BARTER" });
    }
    if (now >= tx.timeoutAt) {
      clearBarterState(state);
      state._plannerBarterCooldownUntil = now + 500;
      return waiting("barter timeout — transaction reset before another ingot", { phase: "barter" });
    }
    return waiting("waiting for piglin barter payout", { phase: "barter" });
  }

  if (now < Number(state._plannerBarterCooldownUntil || 0)) {
    return waiting("barter verification cooldown", { phase: "barter" });
  }

  const availableGold = barterGoldAvailable(bot, snapshot);
  if (availableGold < 1) {
    const mined = await digVisibleGold(bot, ctx);
    if (mined) return mined;
    return blocked("barter gold exhausted (helmet reserve protected)", { reason: "gold-shortage" });
  }

  const piglin = nearestCalmPiglin(bot, 18);
  if (!piglin?.position) return waiting("searching for a calm adult piglin", { phase: "barter" });
  const distance = dist(bot.entity?.position, piglin.position);
  if (distance > 3.2) {
    const approached = await controlled(ctx.control, ctx.token, async () =>
      executeAction(
        bot,
        { type: "goto", x: piglin.position.x, y: piglin.position.y, z: piglin.position.z, range: 3, timeoutMs: 9000 },
        ctx.mcData
      ).catch((err) => ({ ok: false, message: err?.message || err }))
    );
    if (!approached?.ok) return blocked(`piglin approach failed: ${approached?.message || "no route"}`, { reason: "piglin-route" });
    return acted("approached calm adult piglin", { phase: "barter" });
  }

  const ingot = findGoldIngot(bot);
  if (!ingot) return blocked("no spendable gold ingot outside the helmet reserve", { reason: "gold-shortage" });
  if (goldIngotDropEntities(bot, 9).length) {
    return waiting("gold ingot still in the world — verifying piglin pickup before another offer", { phase: "barter" });
  }
  const nextTx = {
    piglinId: piglin.id ?? null,
    generation: ctx.control?.generation ?? 0,
    pearlsBefore: countExact(bot, "ender_pearl"),
    fireBefore: fireResistancePotions(bot).all.reduce((n, item) => n + (item.count || 0), 0),
    goldBefore: countExact(bot, "gold_ingot"),
    startedAt: now,
    timeoutAt: now + timeoutMs,
    phase: "created",
  };
  state._plannerBarter = nextTx;
  await controlled(ctx.control, ctx.token, async () => {
    await bot.toss(ingot.type, null, 1);
  });
  nextTx.phase = "offered";
  nextTx.offeredAt = Date.now();
  return acted("offered one gold ingot to piglin", { phase: "barter", milestone: "BARTER_OFFER" });
}
