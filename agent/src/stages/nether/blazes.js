import { Vec3 } from "vec3";
import { executeAction } from "../../actions.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, done, waiting, yielded } from "../../planner/stage.js";
import { countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { EXPEDITION_MIN_ARMOR_POINTS, strongArmorPiecesWorn } from "./equipment.js";
import { ensureShelterPoint, retreatToShelter, scoutStep } from "./travel.js";

export const MIN_BLAZE_FIRE_RESISTANCE_TICKS = 2400; // two minutes: fight window plus the walk back to cover
export const MIN_BLAZE_HP = 14;
export const BLAZE_ENGAGE_RANGE = 6.2;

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

function posOf(pos) {
  if (!pos) return null;
  const x = Number(pos.x);
  const y = Number(pos.y);
  const z = Number(pos.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function countRods(botOrSnapshot) {
  return countExact(botOrSnapshot, "blaze_rod");
}

function blazeName(entity) {
  return normalizeName(entity?.name ?? entity?.displayName);
}

function blockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

function hazardName(name) {
  return /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/.test(normalizeName(name));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A flying blaze still needs a real floor in its column that the bot can use.
 * Any lava/fire in the column poisons the floor below it — a solid block under
 * lava is not support, it is a lava rim with extra steps. */
export function blazeOverAccessibleFloor(bot, blaze) {
  const p = posOf(blaze?.position);
  if (!p) return false;
  if (typeof bot?.blockAt !== "function") return true;
  for (let dy = 1; dy <= 5; dy++) {
    const block = blockAt(bot, p.x, p.y - dy, p.z);
    if (!block) continue;
    if (hazardName(block.name)) return false;
    if (block.boundingBox === "block") return true;
  }
  return false;
}

export function safeFloorUnder(bot, pos, maxDrop = 5) {
  const p = posOf(pos);
  if (!p) return false;
  if (typeof bot?.blockAt !== "function") return true;
  for (let dy = 1; dy <= maxDrop; dy++) {
    const block = blockAt(bot, p.x, p.y - dy, p.z);
    if (!block) continue;
    if (hazardName(block.name)) return false;
    if (block.boundingBox === "block") return true;
  }
  return false;
}

/** Per-tick admission + immediate environment guard used by approach/fight. */
export function blazeApproachSafety(bot, snapshot, opts = {}) {
  const admission = blazeAdmission(snapshot, opts);
  if (!admission.ok) return { ok: false, kind: "admission", admission };
  if (snapshot?.lava?.feet || snapshot?.lava?.head || snapshot?.lava?.below) return { ok: false, kind: "lava", admission };
  if (!safeFloorUnder(bot, bot?.entity?.position)) return { ok: false, kind: "floor", admission };
  return { ok: true, admission };
}

export function blazeTargets(bot, maxDistance = 28) {
  const me = bot?.entity?.position;
  if (!me) return [];
  const out = [];
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity?.position || entity === bot.entity || entity.isValid === false) continue;
    if (blazeName(entity) !== "blaze") continue;
    const d = dist(me, entity.position);
    if (!Number.isFinite(d) || d > maxDistance) continue;
    if (!blazeOverAccessibleFloor(bot, entity)) continue;
    out.push({ entity, d });
  }
  out.sort((a, b) => a.d - b.d);
  return out.map((x) => x.entity);
}

/** Hard prepared-fight admission. A bottle in the bag is intentionally absent from this gate. */
export function blazeAdmission(snapshot, { minFireResistanceTicks = MIN_BLAZE_FIRE_RESISTANCE_TICKS } = {}) {
  const reasons = [];
  if ((Number(snapshot?.armor?.points) || 0) < EXPEDITION_MIN_ARMOR_POINTS || strongArmorPiecesWorn(snapshot) < 3) reasons.push("armor");
  if (snapshot?.armor?.hasGoldHelmet !== true) reasons.push("gold-helmet");
  if (snapshot?.armor?.shieldOffhand !== true) reasons.push("shield");
  const ticks = Number(snapshot?.fireResistance?.effectTicks) || 0;
  if (!(snapshot?.fireResistance?.active === true) || ticks < minFireResistanceTicks) reasons.push("fire-resistance");
  if ((Number(snapshot?.hp) || 0) < MIN_BLAZE_HP) reasons.push("hp");
  if ((Number(snapshot?.inventory?.foodPoints) || 0) < 8) reasons.push("food");
  return {
    ok: reasons.length === 0,
    reasons,
    fireResistanceTicks: ticks,
    armorPoints: Number(snapshot?.armor?.points) || 0,
  };
}

function admissionExceptFire(snapshot, opts) {
  const admission = blazeAdmission(snapshot, opts);
  return !admission.reasons.some((r) => r !== "fire-resistance");
}

function formatSlots(snapshot) {
  const slots = snapshot?.armor?.slots || {};
  const name = (item) => normalizeName(item?.name) || "-";
  return `head=${name(slots.head)} torso=${name(slots.torso)} legs=${name(slots.legs)} feet=${name(slots.feet)} offhand=${name(snapshot?.armor?.offhand)}`;
}

function logAdmissionOnce(bot, ctx, admission, retreat) {
  const state = ctx.state || {};
  const key = `${ctx.control?.generation ?? 0}:${Math.floor(retreat?.x ?? 0)},${Math.floor(retreat?.y ?? 0)},${Math.floor(retreat?.z ?? 0)}`;
  if (state._plannerBlazeAdmissionLogKey === key) return;
  state._plannerBlazeAdmissionLogKey = key;
  const pos = posOf(bot?.entity?.position);
  ctx.log?.(
    `[planner-blaze] admission ${formatSlots(ctx.snapshot)} armor=${admission.armorPoints} hp=${Math.round((ctx.snapshot?.hp || 0) * 10) / 10} food=${ctx.snapshot?.food ?? "?"} fireTicks=${admission.fireResistanceTicks} retreat=${retreat ? `${Math.floor(retreat.x)},${Math.floor(retreat.y)},${Math.floor(retreat.z)}` : "?"} pos=${pos ? `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}` : "?"}`
  );
}

function droppedItem(entity) {
  try {
    const dropped = entity?.getDroppedItem?.();
    if (dropped) return dropped;
  } catch {
    /* metadata not present */
  }
  return entity?.item || null;
}

function rodDropEntities(bot, radius = 12) {
  const me = bot?.entity?.position;
  if (!me) return [];
  return Object.values(bot?.entities || {}).filter((entity) => {
    if (!entity?.position || entity === bot.entity || entity.isValid === false) return false;
    if (dist(me, entity.position) > radius) return false;
    return normalizeName(droppedItem(entity)?.name ?? entity?.name) === "blaze_rod";
  });
}

/** Pickup is confirmed only by actual inventory growth; a vanished blaze is never scored as a rod. */
export async function confirmBlazeRodPickup(bot, ctx, rodsBefore = countRods(bot), radius = 12) {
  const before = Number(rodsBefore) || 0;
  let attempts = 0;
  for (const drop of rodDropEntities(bot, radius).slice(0, 3)) {
    attempts += 1;
    const p = drop.position;
    await controlled(ctx.control, ctx.token, async () =>
      executeAction(bot, { type: "goto", x: p.x, y: p.y, z: p.z, range: 1, timeoutMs: 3500 }, ctx.mcData).catch(() => ({ ok: false }))
    );
  }
  const after = countRods(bot);
  return { confirmed: after > before, delta: Math.max(0, after - before), attempts, before, after };
}

function clearFightState(state) {
  state._plannerBlazeFight = null;
}

export function releasePreparedFight(ctx) {
  const combat = ctx.combat || ctx.state?.combat;
  try {
    combat?.releaseFight?.(ctx.token);
  } catch {
    /* release is best-effort */
  }
  try {
    ctx.bot?.pathfinder?.setGoal?.(null);
  } catch {
    /* no pathfinder */
  }
  clearFightState(ctx.state || {});
}

function fightTarget(bot, fight) {
  if (!fight) return null;
  if (fight.targetId != null) {
    const byId = bot?.entities?.[fight.targetId];
    if (byId?.position && byId.isValid !== false) return byId;
  }
  const key = fight.targetKey;
  if (!key) return null;
  let best = null;
  let bestD = Infinity;
  for (const entity of Object.values(bot?.entities || {})) {
    if (blazeName(entity) !== "blaze" || !entity?.position || entity.isValid === false) continue;
    const d = Math.hypot(entity.position.x - key.x, entity.position.y - key.y, entity.position.z - key.z);
    if (d < 2.5 && d < bestD) {
      best = entity;
      bestD = d;
    }
  }
  return best;
}

async function drinkFireResistance(bot, ctx) {
  const potions = ctx.snapshot?.fireResistance?.potionItems;
  const drinkable = potions?.drinkable?.[0] || null;
  const splash = potions?.splash?.[0] || null;
  if (!drinkable && !splash) return null;
  if (drinkable) {
    await controlled(ctx.control, ctx.token, async () => {
      await bot.equip(drinkable, "hand");
    });
    ctx.control?.assertOwner?.(ctx.token);
    await controlled(ctx.control, ctx.token, async () => {
      ctx.control?.assertOwner?.(ctx.token);
      await bot.consume();
    });
    return waiting("drinking fire resistance — waiting for effect confirmation", { phase: "blaze" });
  }
  await controlled(ctx.control, ctx.token, async () => {
    await bot.equip(splash, "hand");
  });
  ctx.control?.assertOwner?.(ctx.token);
  await controlled(ctx.control, ctx.token, async () => {
    const p = bot.entity?.position;
    ctx.control?.assertOwner?.(ctx.token);
    if (p && typeof bot.lookAt === "function") await bot.lookAt(new Vec3(p.x, p.y, p.z), true);
    ctx.control?.assertOwner?.(ctx.token);
    await bot.activateItem();
  });
  return waiting("splash fire resistance thrown — waiting for effect confirmation", { phase: "blaze" });
}

async function admissionFailure(bot, ctx, admission, reason = "admission") {
  releasePreparedFight(ctx);
  const drinkable = (ctx.snapshot?.fireResistance?.bottles || 0) > 0 && admissionExceptFire(ctx.snapshot, { minFireResistanceTicks: ctx.minFireResistanceTicks });
  const shelter = ensureShelterPoint(bot, ctx.state || {});
  const atShelter = !!(shelter && bot?.entity?.position && dist(bot.entity.position, shelter) <= 2.2);
  // Mid-approach/mid-fight potion drinking in place is precisely the unsafe
  // behaviour this stage exists to remove. First cancel and regain verified
  // shelter; the next precheck may drink there.
  if (drinkable && atShelter && reason === "precheck") {
    const drinking = await drinkFireResistance(bot, ctx).catch(() => null);
    if (drinking) return drinking;
  }
  return await retreatToShelter(bot, ctx, `${reason}:${admission.reasons.join("+") || "unknown"}`);
}

async function guardedGoto(bot, ctx, target, opts) {
  let violation = null;
  const check = () => {
    if (violation) return true;
    try {
      ctx.control?.assertOwner?.(ctx.token);
    } catch (err) {
      violation = { ok: false, kind: "ownership", admission: { ok: false, reasons: ["ownership"] }, error: err, snapshot: ctx.snapshot };
    }
    const fresh = ctx.refreshSnapshot ? ctx.refreshSnapshot() : ctx.snapshot;
    if (!violation) {
      const safety = blazeApproachSafety(bot, fresh, opts);
      if (safety.ok) return false;
      violation = { ...safety, snapshot: fresh };
    }
    try {
      bot.pathfinder?.setGoal?.(null);
    } catch {
      /* cancellation best-effort */
    }
    try {
      bot.clearControlStates?.();
    } catch {
      /* cancellation best-effort */
    }
    return true;
  };
  if (check()) return { ok: false, violation };
  const onTick = () => check();
  const interval = setInterval(() => check(), 50);
  interval.unref?.();
  bot?.on?.("physicsTick", onTick);
  try {
    const result = await controlled(ctx.control, ctx.token, async () =>
      executeAction(
        bot,
        { type: "goto", x: target.position.x, y: target.position.y, z: target.position.z, range: 5, timeoutMs: 10000 },
        ctx.mcData
      ).catch((err) => ({ ok: false, message: err?.message || err }))
    );
    if (violation) return { ok: false, violation };
    if (check()) return { ok: false, violation };
    return result || { ok: false };
  } finally {
    clearInterval(interval);
    bot?.off?.("physicsTick", onTick);
  }
}

async function monitorPreparedFight(bot, ctx, fight, targetEntity, opts, holdMs) {
  const deadline = Date.now() + holdMs;
  while (Date.now() < deadline) {
    ctx.control?.assertOwner?.(ctx.token);
    const fresh = ctx.refreshSnapshot ? ctx.refreshSnapshot() : ctx.snapshot;
    const safety = blazeApproachSafety(bot, fresh, opts);
    if (!safety.ok) return { type: "admission", safety, snapshot: fresh };
    const rodsNow = countRods(bot);
    if (rodsNow > fight.rodsBefore) return { type: "rod", rodsNow };
    const target = fightTarget(bot, fight);
    if (!target || target.isValid === false || !target.position) {
      const pickup = await confirmBlazeRodPickup(bot, ctx, fight.rodsBefore, 12);
      return { type: pickup.confirmed ? "rod" : "gone", pickup, rodsNow: pickup.after };
    }
    await sleep(40);
  }
  return { type: "timeout" };
}

/**
 * Simplified prepared blaze fight. Movement/approach belongs to this stage;
 * the melee swing, shield timing and aim belong to CombatReflex through an
 * explicit ownership-checked engage(). The stage re-checks admission after
 * every await, so Fire Resistance expiry mid-approach can never turn into a
 * naked assault.
 */
export async function blazeStep(bot, ctx) {
  const snapshot = ctx.snapshot;
  const state = ctx.state || {};
  if (!isNetherDimension(snapshot?.dimension)) return waiting("blaze fight waits for the nether", { phase: "blaze" });
  const rods = countRods(snapshot);
  if (rods >= 7) return done(`7 blaze rods secured`, { phase: "blaze", milestone: "BLAZE_RODS_7" });

  const opts = { minFireResistanceTicks: Number(ctx.minFireResistanceTicks) || MIN_BLAZE_FIRE_RESISTANCE_TICKS };
  const admission = blazeAdmission(snapshot, opts);
  if (!admission.ok) return await admissionFailure(bot, ctx, admission, "precheck");

  const retreat = ensureShelterPoint(bot, state);
  logAdmissionOnce(bot, ctx, admission, retreat);

  const fight = state._plannerBlazeFight && typeof state._plannerBlazeFight === "object" ? state._plannerBlazeFight : null;
  if (fight) {
    if (fight.generation !== ctx.control?.generation) {
      releasePreparedFight(ctx);
      return yielded("blaze fight invalidated by reconnect", { phase: "blaze", reason: "reconnect" });
    }
    const rodsNow = countRods(bot);
    if (rodsNow > fight.rodsBefore) {
      clearFightState(state);
      return acted(`blaze rod confirmed rods=${rodsNow}`, { phase: "blaze", milestone: "BLAZE_ROD", telemetry: `rods=${rodsNow}` });
    }
    const target = fightTarget(bot, fight);
    if (!target) {
      const pickup = await confirmBlazeRodPickup(bot, ctx, fight.rodsBefore, 12);
      clearFightState(state);
      if (pickup.confirmed) {
        return acted(`blaze rod confirmed rods=${pickup.after}`, { phase: "blaze", milestone: "BLAZE_ROD", telemetry: `rods=${pickup.after}` });
      }
      return waiting("blaze gone — no rod drop confirmed", { phase: "blaze", telemetry: `rods=${countRods(bot)}` });
    }
    const fresh = ctx.refreshSnapshot ? ctx.refreshSnapshot() : snapshot;
    const freshAdmission = blazeAdmission(fresh, opts);
    if (!freshAdmission.ok) return await admissionFailure(bot, { ...ctx, snapshot: fresh }, freshAdmission, "midfight");
    return waiting("prepared blaze fight in progress", { phase: "blaze", telemetry: `rods=${rodsNow}` });
  }

  const target = blazeTargets(bot, 28)[0] || null;
  if (!target?.position) return scoutStep(bot, ctx, { key: "_plannerBlazeScout", label: "blaze", radius: 16, timeoutMs: 7000 });
  const me = bot.entity?.position;
  const distance = dist(me, target.position);
  if (distance > BLAZE_ENGAGE_RANGE) {
    const approached = await guardedGoto(bot, ctx, target, opts);
    if (approached?.violation) {
      if (approached.violation.kind === "ownership") return yielded("blaze approach cancelled — ownership invalidated", { phase: "blaze", reason: "ownership" });
      return await admissionFailure(bot, { ...ctx, snapshot: approached.violation.snapshot || ctx.snapshot }, approached.violation.admission, `approach-${approached.violation.kind || "guard"}`);
    }
    if (!approached?.ok) return blocked(`blaze approach failed: ${approached?.message || "no route"}`, { reason: "blaze-route" });
  }

  const afterMove = ctx.refreshSnapshot ? ctx.refreshSnapshot() : snapshot;
  const reAdmission = blazeAdmission(afterMove, opts);
  if (!reAdmission.ok) return await admissionFailure(bot, { ...ctx, snapshot: afterMove }, reAdmission, "mid-approach");

  const combat = ctx.combat || state.combat;
  if (!combat || typeof combat.engage !== "function") return blocked("CombatReflex unavailable for prepared blaze fight", { reason: "combat-missing" });
  const rodsBefore = countRods(bot);
  const engaged = combat.engage({
    entity: target,
    holdMs: 5000,
    ownerToken: ctx.token,
    control: ctx.control,
    prepared: true,
  });
  if (!engaged) return blocked("CombatReflex refused prepared fight ownership", { reason: "combat-owner" });
  const p = posOf(target.position);
  state._plannerBlazeFight = {
    targetId: target.id ?? null,
    targetKey: p,
    rodsBefore,
    generation: ctx.control?.generation ?? 0,
    startedAt: Date.now(),
    ownerId: ctx.token?.id ?? null,
  };
  state.plannerMetrics = state.plannerMetrics || {};
  if (!state.plannerMetrics.firstPreparedFightAt) state.plannerMetrics.firstPreparedFightAt = Date.now();
  const holdMs = Number(ctx.preparedFightHoldMs) || 5000;
  let outcome = null;
  try {
    outcome = await monitorPreparedFight(bot, ctx, state._plannerBlazeFight, target, opts, holdMs);
  } catch (err) {
    releasePreparedFight(ctx);
    return yielded(`prepared fight interrupted: ${err?.message || err}`, { phase: "blaze", reason: "fight-interrupted" });
  } finally {
    try {
      combat.releaseFight?.(ctx.token);
    } catch {
      /* release is idempotent/best-effort */
    }
  }
  if (outcome?.type === "admission") {
    return await admissionFailure(bot, { ...ctx, snapshot: outcome.snapshot || ctx.snapshot }, outcome.safety.admission, `fight-${outcome.safety.kind || "guard"}`);
  }
  clearFightState(state);
  if (outcome?.type === "rod") {
    const after = Number(outcome.rodsNow ?? outcome.pickup?.after ?? countRods(bot));
    return acted(`blaze rod confirmed rods=${after}`, { phase: "blaze", milestone: "BLAZE_ROD", telemetry: `rods=${after}` });
  }
  if (outcome?.type === "gone") return waiting("blaze gone — no rod drop confirmed", { phase: "blaze", telemetry: `rods=${countRods(bot)}` });
  return yielded("time-bounded prepared fight released for reassessment", { phase: "blaze", reason: "fight-timeout", telemetry: `rods=${countRods(bot)}` });
}
