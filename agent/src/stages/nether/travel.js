import { Vec3 } from "vec3";
import { executeAction } from "../../actions.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, waiting, yielded } from "../../planner/stage.js";
import { dimensionName, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { EXPEDITION_MIN_ARMOR_POINTS, needsOverworldResupply } from "./equipment.js";

const FORTRESS_BLOCK_RE = /^nether_brick/;
const EXPLORER_RING = [56, 72, 88, 112];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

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

function recordStructure(state, type, pos, dimension) {
  if (!state || !pos) return null;
  state.knownStructures = state.knownStructures && typeof state.knownStructures === "object" ? state.knownStructures : {};
  const key = `${type}:${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
  const rec = { type, x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), dim: dimensionName(dimension), at: Date.now() };
  state.knownStructures[key] = rec;
  return rec;
}

export function knownPortalTarget(bot, state, snapshot = null) {
  for (const cand of [
    state?.netherPortalPos,
    state?._netherPortalPos,
    state?.portalPos,
    state?._portalPos,
  ]) {
    const pos = posOf(cand);
    if (pos) return pos;
  }
  const structural = (snapshot?.knownStructures || []).find((s) => s.type === "portal" || s.type === "nether_portal");
  if (structural) return posOf(structural);
  try {
    const block = bot?.findBlock?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance: 72 });
    const pos = posOf(block);
    if (pos) return pos;
  } catch {
    /* portal scan is best-effort */
  }
  return null;
}

export function knownFortressTarget(bot, state, snapshot = null) {
  for (const cand of [
    state?.fortressContact,
    state?._split5Spawner,
    state?._scSpawner,
    state?._blazeSpawnerApproach,
    state?._fortressSite,
  ]) {
    const pos = posOf(cand);
    if (pos) return pos;
  }
  const structural = (snapshot?.knownStructures || []).find((s) => /fortress|spawner/.test(String(s.type || "")));
  if (structural) return posOf(structural);
  return null;
}

export function scanFortressNearby(bot, maxDistance = 96) {
  if (typeof bot?.findBlock !== "function") return null;
  try {
    const block = bot.findBlock({
      matching: (b) => FORTRESS_BLOCK_RE.test(normalizeName(b?.name)),
      maxDistance,
    });
    return posOf(block);
  } catch {
    return null;
  }
}

function blockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  } catch {
    return null;
  }
}

function standableAt(bot, pos) {
  if (!pos || typeof bot?.blockAt !== "function") return true;
  const feet = blockAt(bot, pos.x, pos.y, pos.z);
  const head = blockAt(bot, pos.x, pos.y + 1, pos.z);
  const below = blockAt(bot, pos.x, pos.y - 1, pos.z);
  const open = (b) => !b || b.boundingBox !== "block" || /^(air|cave_air|void_air|nether_portal)$/.test(normalizeName(b.name));
  const bad = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/.test(normalizeName(b?.name));
  return open(feet) && open(head) && below && below.boundingBox === "block" && !bad(below) && !bad(feet) && !bad(head);
}

function explorationTarget(bot, state, snapshot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const course = state._plannerTravelCourse && typeof state._plannerTravelCourse === "object" ? state._plannerTravelCourse : (state._plannerTravelCourse = { slot: 0, ring: 0 });
  const anchor = knownPortalTarget(bot, state, snapshot) || me;
  const radius = EXPLORER_RING[course.ring % EXPLORER_RING.length];
  const angle = (course.slot % 8) * (Math.PI / 4) + (course.ring % 2) * (Math.PI / 8);
  return {
    x: Math.round(anchor.x + Math.cos(angle) * radius),
    y: Math.round(me.y),
    z: Math.round(anchor.z + Math.sin(angle) * radius),
    slot: course.slot,
  };
}

function advanceCourse(course) {
  course.slot = (course.slot || 0) + 1;
  if (course.slot % 8 === 0) course.ring = (course.ring || 0) + 1;
}

function noteExplorationResult(state, target, ok) {
  const course = state._plannerTravelCourse && typeof state._plannerTravelCourse === "object" ? state._plannerTravelCourse : (state._plannerTravelCourse = { slot: 0, ring: 0 });
  // Success advances too: once a ring point has been reached, repeating that
  // same point proves nothing and can pin the search in a one-block dead end.
  advanceCourse(course);
  const rec = { x: target?.x, y: target?.y, z: target?.z, at: Date.now(), ok: ok === true };
  if (ok) state._plannerTravelLastReach = rec;
  else state._plannerTravelLastFail = rec;
}

export function nearestSafePassableCell(bot, pos, radius = 3) {
  const center = posOf(pos);
  if (!center || typeof bot?.blockAt !== "function") return null;
  const out = [];
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (!dx && !dy && !dz) continue;
        const cand = { x: Math.floor(center.x) + dx + 0.5, y: Math.floor(center.y) + dy, z: Math.floor(center.z) + dz + 0.5 };
        if (!standableAt(bot, cand)) continue;
        out.push({ ...cand, d: Math.hypot(dx, dy, dz) });
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out[0] || null;
}

/** Bounded deterministic scout move used when a piglin/blaze scan is empty. */
export async function scoutStep(bot, ctx, { key = "_plannerScoutCourse", label = "target", radius = 18, timeoutMs = 7000 } = {}) {
  const state = ctx.state || {};
  const me = posOf(bot?.entity?.position);
  if (!me) return blocked(`no position for ${label} scouting`, { reason: "no-position" });
  const course = state[key] && typeof state[key] === "object" ? state[key] : (state[key] = { slot: 0, ring: 0 });
  const angle = (course.slot % 8) * (Math.PI / 4) + (course.ring % 2) * (Math.PI / 8);
  const r = radius + (course.ring % 3) * 8;
  const target = {
    x: Math.round(me.x + Math.cos(angle) * r),
    y: Math.round(me.y),
    z: Math.round(me.z + Math.sin(angle) * r),
  };
  const result = await controlled(ctx.control, ctx.token, async () =>
    executeAction(bot, { type: "goto", x: target.x, y: target.y, z: target.z, range: 3, timeoutMs }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))
  );
  advanceCourse(course);
  if (!result?.ok) return blocked(`${label} scout route failed: ${result?.message || "no route"}`, { reason: `${label}-scout` });
  return acted(`scouting for ${label} bearing ${course.slot}`, { phase: label });
}

function insidePortalColumn(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  for (const dy of [0, 1, -1]) {
    if (normalizeName(blockAt(bot, me.x, me.y + dy, me.z)?.name) === "nether_portal") return true;
  }
  return false;
}

async function waitForDimensionFlip(bot, fromDimension, timeoutMs = 7000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (dimensionName(bot) !== dimensionName(fromDimension)) return true;
    await sleep(100);
  }
  return dimensionName(bot) !== dimensionName(fromDimension);
}

export function ensureShelterPoint(bot, state) {
  if (!state._plannerShelter) {
    const me = posOf(bot?.entity?.position);
    const portal = knownPortalTarget(bot, state, null);
    state._plannerShelter = portal || me;
  }
  return posOf(state._plannerShelter);
}

/** Stop the approach and move to the prepared shelter/portal anchor. */
export async function retreatToShelter(bot, ctx, reason = "retreat") {
  const state = ctx.state || {};
  try {
    bot.pathfinder?.setGoal?.(null);
  } catch {
    /* no pathfinder */
  }
  try {
    bot.clearControlStates?.();
  } catch {
    /* controls best-effort */
  }
  const target = ensureShelterPoint(bot, state) || knownPortalTarget(bot, state, ctx.snapshot);
  const me = posOf(bot?.entity?.position);
  if (target && me && dist(me, target) > 2.2) {
    await controlled(ctx.control, ctx.token, async () =>
      executeAction(bot, { type: "goto", x: target.x, y: target.y, z: target.z, range: 1.5, timeoutMs: 15000 }, ctx.mcData).catch(() => ({ ok: false }))
    );
  }
  return yielded(`blaze admission lost — retreat ${reason}`, { phase: "blaze", reason: "admission-lost" });
}

async function resupplyThroughPortal(bot, ctx, portal, missingText) {
  const fromDimension = dimensionName(bot);
  // A portal block is a column, not an adjacent waypoint: range>=1 beside it
  // does not transfer. Aim at its centre and verify occupancy before waiting
  // for the dimension packet.
  const centre = { x: Math.floor(portal.x) + 0.5, y: Math.floor(portal.y), z: Math.floor(portal.z) + 0.5 };
  const result = await controlled(ctx.control, ctx.token, async () =>
    executeAction(bot, { type: "goto", x: centre.x, y: centre.y, z: centre.z, range: 0.4, timeoutMs: 30000 }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))
  );
  if (!result?.ok) return blocked(`resupply portal route failed: ${result?.message || "no route"}`, { reason: "portal-route" });
  if (!insidePortalColumn(bot)) {
    const second = await controlled(ctx.control, ctx.token, async () =>
      executeAction(bot, { type: "goto", x: centre.x, y: centre.y, z: centre.z, range: 0, timeoutMs: 8000 }, ctx.mcData).catch(() => ({ ok: false }))
    );
    if (!second?.ok || !insidePortalColumn(bot)) return waiting("return portal reached but portal column not occupied yet", { phase: "nether_resupply" });
  }
  const flipped = await waitForDimensionFlip(bot, fromDimension, Number(ctx.portalFlipTimeoutMs) || 7000);
  if (!flipped) return waiting("inside return portal — waiting for dimension flip", { phase: "nether_resupply" });
  return acted(`returned to overworld for ${missingText}`, { phase: "nether_resupply", milestone: "EXPEDITION_RESUPPLY" });
}

/**
 * Expedition movement. Besides fortress travel it owns a supply decision the
 * old returnToOverworld helper could not express: spawning into the Nether
 * without iron armor/food/shield is already a reason to go home, independent
 * of the 7-rod + 12-pearl completion condition.
 */
export async function travelStep(bot, ctx, mode = "auto") {
  const state = ctx.state || {};
  const snapshot = ctx.snapshot;
  const inNether = isNetherDimension(snapshot?.dimension);
  if (!inNether) return waiting("travel waits for nether entry", { phase: "travel" });

  const resupply = mode === "resupply" || (mode === "auto" && needsOverworldResupply(snapshot));
  if (resupply) {
    const portal = knownPortalTarget(bot, state, snapshot);
    if (!portal) return blocked("missing expedition supplies and no known return portal", { reason: "portal-missing" });
    const missing = [];
    if ((snapshot?.armor?.points || 0) < EXPEDITION_MIN_ARMOR_POINTS) missing.push("iron");
    if ((snapshot?.inventory?.foodPoints || 0) < 16) missing.push("food");
    if (!snapshot?.armor?.shieldOffhand) missing.push("shield");
    return await resupplyThroughPortal(bot, ctx, portal, missing.join("+") || "supplies");
  }

  ensureShelterPoint(bot, state);
  const structuralScan = scanFortressNearby(bot, 96);
  if (structuralScan) {
    recordStructure(state, "fortress", structuralScan, snapshot.dimension);
    state.plannerMetrics = state.plannerMetrics || {};
    if (!state.plannerMetrics.fortressFoundAt) state.plannerMetrics.fortressFoundAt = Date.now();
  }
  const target = knownFortressTarget(bot, state, snapshot) || structuralScan;
  if (target) {
    const me = posOf(bot?.entity?.position);
    const d = dist(me, target);
    if (d > 7) {
      let approach = target;
      if (!standableAt(bot, target)) {
        approach = nearestSafePassableCell(bot, target, 4);
        if (!approach) return blocked("confirmed fortress target is solid nether_bricks with no safe adjacent cell", { reason: "fortress-target-unsafe" });
      }
      const result = await controlled(ctx.control, ctx.token, async () =>
        executeAction(bot, { type: "goto", x: approach.x, y: approach.y, z: approach.z, range: 5, timeoutMs: 36000 }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))
      );
      if (!result?.ok) return blocked(`fortress route failed: ${result?.message || "no route"}`, { reason: "fortress-route" });
      return acted(`travelling to fortress ${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`, { phase: "travel" });
    }
    return waiting("at confirmed fortress", { phase: "travel" });
  }

  const targetExplore = explorationTarget(bot, state, snapshot);
  if (!targetExplore) return blocked("no position for fortress exploration", { reason: "no-position" });
  const result = await controlled(ctx.control, ctx.token, async () =>
    executeAction(
      bot,
      { type: "goto", x: targetExplore.x, y: targetExplore.y, z: targetExplore.z, range: 5, timeoutMs: 32000 },
      ctx.mcData
    ).catch((err) => ({ ok: false, message: err?.message || err }))
  );
  noteExplorationResult(state, targetExplore, result?.ok === true);
  if (!result?.ok) return blocked(`fortress exploration route failed: ${result?.message || "no route"}`, { reason: "fortress-route" });
  return acted(`searching fortress bearing ${targetExplore.slot}`, { phase: "travel" });
}
