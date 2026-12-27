import { Vec3 } from "vec3";
import { blocked } from "../../../planner/stage.js";
import { normalizeName } from "../../../planner/snapshot.js";
import { hasLosTo } from "../../../insurance.js";
import { isHostileMobName } from "../../../world.js";
import { projectSurfaceStand, safeSurfaceScoutCell, scoutSectorKey, surfaceStandable } from "../lava-mold.js";
import { dryLowlandAllowed, sectorWaterCovered, SHORELINE_SECTOR_FAIL_LIMIT, SHORELINE_WATER_TTL_MS, terrainScore } from "../shoreline.js";
import { AIR_RE, FLUID_RE, HOT_RE, SCOUT_RING_RADII, SCOUT_FAIL_TTL_MS, SCOUT_EMPTY_HISTORY_LIMIT, SCOUT_EMPTY_MERGE_DIST, SCOUT_OSC_WINDOW, SCOUT_OSC_NET, SCOUT_OSC_BAN_MS, SCOUT_MEMORY_LIMIT, SCOUT_ANCHOR_DRIFT, SCOUT_HEADING_HOLD, SCOUT_THREAT_RADIUS, SCOUT_THREAT_ZONE_RADIUS, SCOUT_THREAT_ZONE_MS, SCOUT_THREAT_BEARING_LIMIT, SCOUT_RETREAT_MIN, SCOUT_RETREAT_MAX, SCOUT_RETREAT_KEEP_DIST, SCOUT_RANGED_THREATS, SCOUT_UNREACHABLE_MELEE, BEACON_HOP_BAN_RADIUS, BEACON_RAY_BAN_DEG, BEACON_RAY_BAN_RANGE, BEACON_RAY_TTL_MS, BOOMERANG_SECTOR_LIMIT, COVER_CELL, COVER_RING_RADII, COVER_ARRIVE, SWEEP_DEFER_MS, posOf, dist, blockAt, shoreUnderSky, skyExit, isBlockWaterlogged, noteFrontierChunk, SCOUT_TERRAIN_TTL_MS, SCOUT_TERRAIN_FAIL_LIMIT, SCOUT_RECENT_TIMEOUT_MS, pitCell } from "./common.js";
export function portalCourse(state, me) {
  state._portalLavaCourse = state._portalLavaCourse && typeof state._portalLavaCourse === "object"
    ? state._portalLavaCourse
    : { anchor: null, ring: 0, slot: 0, heading: 0, stretch: 0, visited: Object.create(null), failed: Object.create(null), sectors: Object.create(null) };
  const course = state._portalLavaCourse;
  course.chunks = course.chunks && typeof course.chunks === "object" ? course.chunks : Object.create(null);
  course.visited = course.visited && typeof course.visited === "object" ? course.visited : Object.create(null);
  course.failed = course.failed && typeof course.failed === "object" ? course.failed : Object.create(null);
  course.sectors = course.sectors && typeof course.sectors === "object" ? course.sectors : Object.create(null);
  course.hops = course.hops && typeof course.hops === "object" ? course.hops : Object.create(null);
  course.cover = course.cover && typeof course.cover === "object" ? course.cover : Object.create(null);
  course.sweep = course.sweep && typeof course.sweep === "object" ? course.sweep : Object.create(null);
  course.sweepFailed = course.sweepFailed && typeof course.sweepFailed === "object" ? course.sweepFailed : Object.create(null);
  course.sweepDeferred = course.sweepDeferred && typeof course.sweepDeferred === "object" ? course.sweepDeferred : Object.create(null);
  course.sweepWater = course.sweepWater && typeof course.sweepWater === "object" ? course.sweepWater : Object.create(null);
  course.sweepWaterFails = course.sweepWaterFails && typeof course.sweepWaterFails === "object" ? course.sweepWaterFails : Object.create(null);
  course.boomerangs = course.boomerangs && typeof course.boomerangs === "object" ? course.boomerangs : Object.create(null);
  course.flankTries = course.flankTries && typeof course.flankTries === "object" ? course.flankTries : Object.create(null);
  course.terrainBlocked = course.terrainBlocked && typeof course.terrainBlocked === "object" ? course.terrainBlocked : Object.create(null);
  course.terrainFails = course.terrainFails && typeof course.terrainFails === "object" ? course.terrainFails : Object.create(null);
  course.scoutDone = course.scoutDone && typeof course.scoutDone === "object" ? course.scoutDone : Object.create(null);
  course.beaconWater = course.beaconWater && typeof course.beaconWater === "object" ? course.beaconWater : null;
  course.beaconEmpty = course.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty : Object.create(null);
  course.hopAreas = Array.isArray(course.hopAreas) ? course.hopAreas : [];
  course.sweepTarget = course.sweepTarget && typeof course.sweepTarget === "object" ? course.sweepTarget : null;
  course.sweepLock = course.sweepLock === true;
  course.scoutNoPath = Number(course.scoutNoPath) || 0;
  course.hopTimeoutStreak = Number(course.hopTimeoutStreak) || 0;
  course.hopCleanStreak = Number(course.hopCleanStreak) || 0;
  course.scanEmptyHistory = Array.isArray(course.scanEmptyHistory) ? course.scanEmptyHistory : [];
  noteScanEmpty(course, state?._portalLavaScanEmpty && typeof state._portalLavaScanEmpty === "object" ? state._portalLavaScanEmpty : null);
  // m2j: the surface exit is the survey origin for the sector sweep. An
  // unvisited base azimuth is preferred whenever the ring ladder would stall
  // or re-walk an already covered 24m cell.
  if (!course.origin || typeof course.origin !== "object" || dist(course.origin, me) > COVER_RING_RADII[COVER_RING_RADII.length - 1] * 3) {
    course.origin = { x: Math.round(Number(me.x)), y: Math.round(Number(me.y)), z: Math.round(Number(me.z)) };
    course.sweep = Object.create(null);
    course.sweepFailed = Object.create(null);
    course.sweepDeferred = Object.create(null);
    course.sweepWater = Object.create(null);
    course.sweepWaterFails = Object.create(null);
    course.boomerangs = Object.create(null);
    course.flankTries = Object.create(null);
    course.terrainBlocked = Object.create(null);
    course.terrainFails = Object.create(null);
    course.scoutDone = Object.create(null);
    course.beaconWater = null;
    course.beaconEmpty = Object.create(null);
    course.sweepTarget = null;
    course.sweepLock = false;
    course.scoutNoPath = 0; course.shoreHandoff = null; course.hopTimeoutStreak = 0; course.hopCleanStreak = 0; course.scoutWindow = null; course.scoutPockets = [];
  }
  course.heading = ((Number(course.heading) || 0) % 8 + 8) % 8;
  course.stretch = Number(course.stretch) || 0;
  if (!course.anchor || dist(course.anchor, me) > 180) course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
  // m2e: shift the course with the bot instead of pulling every fresh ring
  // back to the already-searched centre (run #11 circled rings 0-2 for 11
  // minutes around a fixed 124,131 anchor).
  else if (Math.hypot(Number(me.x) - Number(course.anchor.x), Number(me.z) - Number(course.anchor.z)) > SCOUT_ANCHOR_DRIFT) {
    course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
  }
  return course;
}
export function scoutTargetKey(target) {
  return `${target.x},${target.y},${target.z}`;
}
export function pruneScoutFailures(course, now) {
  for (const key of Object.keys(course.failed)) {
    if (!(Number(course.failed[key]) > now)) delete course.failed[key];
  }
  pruneScoutThreats(course, now);
}
export function scoutBanned(course, target, now) {
  const exact = Number(course.failed[`t:${scoutTargetKey(target)}`]) || 0;
  const bearing = Number(course.failed[`b:${target.bearing}`]) || 0;
  const sector = Number(course.failed[`s:${scoutSectorKey(target)}`]) || 0;
  return exact > now || bearing > now || sector > now || scoutThreatBanned(course, target, now);
}
export function trimScoutMemory(course) {
  for (const book of [course.visited, course.failed, course.sectors, course.hops]) {
    if (!book || typeof book !== "object") continue;
    const keys = Object.keys(book);
    if (keys.length <= SCOUT_MEMORY_LIMIT) continue;
    keys.sort((a, b) => (Number(book[a]) || 0) - (Number(book[b]) || 0));
    for (const key of keys.slice(0, keys.length - SCOUT_MEMORY_LIMIT)) delete book[key];
  }
}
export function scoutEmptyClearance(course, center, now = Date.now()) {
  let clear = Infinity;
  const probe = (e, ttl) => { if (e && Number(e.radius) > 0 && (!ttl || (now - Number(e.at || 0) >= 0 && now - Number(e.at || 0) <= ttl))) clear = Math.min(clear, Math.hypot(Number(center?.x) - Number(e.x), Number(center?.z) - Number(e.z)) - Number(e.radius)); };
  probe(course?.scanEmpty, 60000);
  for (const entry of Array.isArray(course?.scanEmptyHistory) ? course.scanEmptyHistory : []) probe(entry, 0);
  return Number.isFinite(clear) ? clear : 0;
}
export function scoutEmptyRadius(course, center, now = Date.now()) { const clear = scoutEmptyClearance(course, center, now); return clear < 0 ? -clear : 0; }
export function noteScanEmpty(course, empty) {
  if (!course) return;
  const next = empty && typeof empty === "object" && Number(empty.radius) > 0 ? empty : null;
  course.scanEmpty = next;
  if (!next) return;
  const x = Math.round(Number(next.x)), z = Math.round(Number(next.z));
  if (!Number.isFinite(x) || !Number.isFinite(z)) return;
  const history = (course.scanEmptyHistory = Array.isArray(course.scanEmptyHistory) ? course.scanEmptyHistory : []);
  if (history.some((e) => Math.hypot(Number(e.x) - x, Number(e.z) - z) < SCOUT_EMPTY_MERGE_DIST)) return;
  history.push({ x, z, radius: Number(next.radius), at: Number(next.at) || Date.now() });
  if (history.length > SCOUT_EMPTY_HISTORY_LIMIT) history.splice(0, history.length - SCOUT_EMPTY_HISTORY_LIMIT);
}
export function pocketBanned(course, point, now = Date.now(), staleBefore = 0) {
  return (Array.isArray(course?.scoutPockets) ? course.scoutPockets : []).some((p) => Number(p?.until) > now && !(staleBefore && (!Number.isFinite(staleBefore) || (Number.isFinite(Number(p?.at)) ? Number(p.at) : Number(p?.until) - SCOUT_OSC_BAN_MS) < staleBefore)) && Math.hypot(Number(point?.x) - Number(p.x), Number(point?.z) - Number(p.z)) <= Number(p.radius));
}
export function noteScoutProgress(course, me, now = Date.now()) {
  if (!course || !me) return false;
  const w = course.scoutWindow && typeof course.scoutWindow === "object" ? course.scoutWindow : null;
  if (!w || !Number.isFinite(Number(w.x)) || !Number.isFinite(Number(w.z))) { course.scoutWindow = { x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), n: 0 }; return false; }
  w.n = (Number(w.n) || 0) + 1;
  if (Math.hypot(Number(me.x) - Number(w.x), Number(me.z) - Number(w.z)) >= SCOUT_OSC_NET) { course.scoutWindow = { x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), n: 0 }; return false; }
  if (w.n < SCOUT_OSC_WINDOW) return false;
  const bearing = course.lastScoutBearing != null && course.lastScoutBearing !== "" && Number.isFinite(Number(course.lastScoutBearing)) ? ((Number(course.lastScoutBearing) % 8) + 8) % 8 : null;
  if (bearing != null) course.failed[`b:${bearing}`] = now + SCOUT_OSC_BAN_MS;
  course.scoutPockets = (Array.isArray(course.scoutPockets) ? course.scoutPockets : []).filter((p) => Number(p?.until) > now);
  course.scoutPockets.push({ x: Math.round(Number(w.x)), z: Math.round(Number(w.z)), radius: SCOUT_OSC_NET, until: now + SCOUT_OSC_BAN_MS });
  course.scoutPockets = course.scoutPockets.slice(-16);
  if (course.sweepTarget) { course.sweepFailed[sweepKey(course.sweepTarget.ring, course.sweepTarget.bearing)] = now + SCOUT_OSC_BAN_MS; course.sweepTarget = null; }
  delete course.lastScoutBearing;
  course.scoutWindow = { x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), n: 0 };
  return true;
}
// m2e: hold one compass heading for a few hops so the 14-18m steps walk
// outward instead of closing a rosette around the start; a failed or hot
// bearing turns to the nearest neighbouring azimuth.
export function turnScoutHeading(course, { failed = false } = {}) {
  if (!course) return;
  const heading = ((Number(course.heading) || 0) % 8 + 8) % 8;
  if (failed) {
    course.heading = (heading + 1) % 8;
    course.stretch = 0;
    return;
  }
  const stretch = (Number(course.stretch) || 0) + 1;
  if (stretch >= SCOUT_HEADING_HOLD) {
    course.heading = (heading + 1) % 8;
    course.stretch = 0;
  } else {
    course.stretch = stretch;
  }
}
export function noteScoutFailure(course, target, now = Date.now()) {
  if (!course || !target) return;
  course.failed[`t:${scoutTargetKey(target)}`] = now + SCOUT_FAIL_TTL_MS;
  // A timed-out bearing is a bad azimuth, not a bad sector: ban only that one
  // ray for a while so the eight walk attempts do not repeat, while the other
  // seven bearings (and every larger ring) stay explorable.
  course.failed[`b:${target.bearing}`] = now + Math.min(45000, SCOUT_FAIL_TTL_MS);
  trimScoutMemory(course);
}
export const terrainBlocked = (course, sweep, ring, bearing, now = Date.now()) =>
  Number(course?.terrainBlocked?.[`${sweep ? "w" : "s"}:${ring}:${bearing}`]) > now;
export function noteTerrainFailure(course, sector, { timeout = false, sweep = false } = {}, log = null, now = Date.now()) {
  if (!course || !sector) return { fails: 0, blocked: false };
  const ring = Math.max(0, Number(sector.ring) || 0), bearing = ((Number(sector.bearing) || 0) % 8 + 8) % 8;
  const key = `${sweep ? "w" : "s"}:${ring}:${bearing}`;
  if (timeout) course.terrainTimeoutAt = now;
  course.terrainBlocked ||= Object.create(null); course.terrainFails ||= Object.create(null);
  const fails = (Number(course.terrainFails[key]) || 0) + 1;
  course.terrainFails[key] = fails;
  if (fails < SCOUT_TERRAIN_FAIL_LIMIT) return { fails, blocked: false };
  course.terrainBlocked[key] = now + SCOUT_TERRAIN_TTL_MS; course.terrainFails[key] = 0;
  if (Number.isFinite(Number(sector.cx)) && Number.isFinite(Number(sector.cz))) noteFrontierChunk(course, sector.cx, sector.cz, "terrain_blocked");
  else if (Number.isFinite(Number(sector.x)) && Number.isFinite(Number(sector.z))) noteFrontierChunk(course, sector.x, sector.z, "terrain_blocked");
  try { log?.(`[scout] sector bearing=${bearing} ring=${ring} terrain_blocked (${fails} ${timeout ? "timeouts" : "no-progress"}) — excluded`); } catch { /* ignore */ }
  return { fails, blocked: true };
}
export function resetTerrainFailure(course, sector, sweep = false) {
  if (!course || !sector) return;
  const bearing = ((Number(sector.bearing) || 0) % 8 + 8) % 8;
  course.terrainFails ||= Object.create(null);
  course.terrainFails[`${sweep ? "w" : "s"}:${Math.max(0, Number(sector.ring) || 0)}:${bearing}`] = 0;
}
export function scoutHillMode(course, me, target, now = Date.now()) {
  const my = Number(me?.y) || 64, ty = Number.isFinite(Number(target?.y)) ? Number(target.y) : my;
  return Math.abs(ty - my) >= 4 || ty >= 82 || Number(course?.terrainTimeoutAt || 0) > now - SCOUT_RECENT_TIMEOUT_MS;
}
export const hillJumpBad = (me, cell, hill, use) =>
  (hill || Math.abs(Number(cell.y) - Number(me.y)) >= 4 || Number(cell.y) >= 82)
  && (use > 12 || Math.hypot(Number(cell.x) - Number(me.x), Number(cell.z) - Number(me.z)) > 12);
export function cellTerrainScore(bot, cell, me = null) {
  const y = Number(cell?.y);
  if (!Number.isFinite(y)) return 0;
  const bx = Math.floor(Number(cell.x)), by = y - 1, bz = Math.floor(Number(cell.z));
  let slope = 0;
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
    for (let dy = 3; dy >= -3; dy -= 1) {
      if (blockAt(bot, bx + dx, by + dy, bz + dz)?.boundingBox === "block") { slope = Math.max(slope, Math.abs(dy)); break; }
    }
  }
  return terrainScore(y, slope) + (me ? Math.abs(y - (Number(me.y) || y)) * 0.1 : 0);
}
export const scoutPathCellBad = (bot, x, y, z, floor = false) => {
  const b = blockAt(bot, x, y, z); if (!b || isBlockWaterlogged(b) || FLUID_RE.test(normalizeName(b.name))) return true;
  const name = normalizeName(b.name), hazard = HOT_RE.test(name) || /^(cactus|sweet_berry_bush|campfire|soul_campfire|wither_rose)$/.test(name);
  if (floor && hazard) return true;
  if (floor && b.boundingBox !== "block") {
    const below = blockAt(bot, x, y - 1, z), belowName = below ? normalizeName(below.name) : "";
    if (AIR_RE.test(name)) return true;
    return !below || below.boundingBox !== "block" || isBlockWaterlogged(below) || FLUID_RE.test(belowName) || HOT_RE.test(belowName) || /^(cactus|sweet_berry_bush|campfire|soul_campfire|wither_rose)$/.test(belowName);
  }
  return floor ? b.boundingBox !== "block" : b.boundingBox === "block";
};
// m2b36: a 1x1 open-sky well/shaft with 3+ walls and no dry |ΔY|<=1 skyExit step out.
export function pitTrapped(bot, feet) {
  if (!feet) return false; const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z), dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (!skyExit(bot, feet) || !surfaceStandable(bot, fx, fy, fz) || !pitCell(bot, fx, fy - 1, fz, "floor") || !pitCell(bot, fx, fy, fz, "free") || !pitCell(bot, fx, fy + 1, fz, "free")) return false;
  for (let dy = -1; dy <= 3; dy += 1) if (!pitCell(bot, fx, fy + dy, fz)) return false; for (const [dx, dz] of dirs) for (let dy = 0; dy <= 2; dy += 1) if (!pitCell(bot, fx + dx, fy + dy, fz + dz)) return false;
  const exit = (dx, dz, dy) => { const nx = fx + dx, nz = fz + dz, ny = fy + dy; if (!pitCell(bot, nx, ny - 1, nz, "floor") || !pitCell(bot, nx, ny, nz, "free") || !pitCell(bot, nx, ny + 1, nz, "free") || !pitCell(bot, nx, ny + 2, nz, "free")) return false; if (dx !== 0 && dz !== 0) for (const [sx, sz] of [[nx, fz], [fx, nz]]) { const lo = Math.min(fy, ny), hi = Math.max(fy, ny); if (!pitCell(bot, sx, lo - 1, sz, "floor") || !pitCell(bot, sx, lo, sz, "free") || !pitCell(bot, sx, lo + 1, sz, "free") || !pitCell(bot, sx, hi + 2, sz, "free")) return false; } return skyExit(bot, { x: nx, y: ny, z: nz }); };
  for (const [dx, dz] of [...dirs, [1, 1], [1, -1], [-1, 1], [-1, -1]]) for (let dy = -1; dy <= 1; dy += 1) if (exit(dx, dz, dy)) return false; return dirs.filter(([dx, dz]) => !pitCell(bot, fx + dx, fy, fz + dz, "free") || !pitCell(bot, fx + dx, fy + 1, fz + dz, "free")).length >= 3; }
export function findDryPitRim(bot, feet) { if (!feet) return null;
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z), cands = [];
  for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) if (dx || dz) cands.push({ dx, dz, d: Math.max(Math.abs(dx), Math.abs(dz)) * 10 + Math.hypot(dx, dz) }); cands.sort((a, b) => a.d - b.d);
  for (const { dx, dz } of cands) for (let y = fy + 1; y <= fy + 5; y += 1) {
    if (!pitCell(bot, fx + dx, y - 1, fz + dz, "floor") || !pitCell(bot, fx + dx, y, fz + dz, "free") || !pitCell(bot, fx + dx, y + 1, fz + dz, "free") || !skyExit(bot, { x: fx + dx, y, z: fz + dz })) continue;
    const sx = Math.sign(dx), sz = Math.sign(dz), mids = Math.max(Math.abs(dx), Math.abs(dz)) === 2 ? (Math.abs(dx) === 2 ? [[sx, 0], sz ? [sx, sz] : null] : [[0, sz], sx ? [sx, sz] : null]) : (dx && dz ? [[sx, 0], [0, sz]] : []); if (mids.some((m) => m && [y - 1, y, y + 1].some((yy) => !pitCell(bot, fx + m[0], yy, fz + m[1])))) continue;
    return { x: fx + dx, y, z: fz + dz };
  } return null; }
export function scoutRingRadius(ring) {
  const index = Math.max(0, Math.min(SCOUT_RING_RADII.length - 1, Math.floor(Number(ring) || 0)));
  return SCOUT_RING_RADII[index];
}
// A dry scout cell within 16m of a drowned is a water ambush: the pod that
// spawned at the shore follows inland (run 20261212: the scout crossed the
// lake at 127,61,153, then drowned chased 20+ blocks up the hill to
// @106,75,149 and killed the bot with thrown tridents).
export const SCOUT_DROWNED_RADIUS = 16;
export function drownedNear(bot, cell, radius = SCOUT_DROWNED_RADIUS) {
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const name = String(e.name || "").replace(/^minecraft:/, "").toLowerCase();
    if (name !== "drowned") continue;
    let d = Infinity;
    try {
      d = e.position.distanceTo(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5));
    } catch {
      continue;
    }
    if (Number.isFinite(d) && d <= radius) return true;
  }
  return false;
}
export function tridentDrownedNear(bot, radius = 14) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const name = String(e.name || "").replace(/^minecraft:/, "").toLowerCase();
    if (name !== "drowned") continue;
    const held = e.heldItem?.name || (Array.isArray(e.equipment) ? e.equipment[0]?.name : "") || "";
    if (!/(^|:)trident$/.test(String(held).toLowerCase())) continue;
    const d = dist(me, e.position);
    if (Number.isFinite(d) && d <= radius) return true;
  }
  return false;
}
export function mobName(entity) {
  return String(entity?.name || "").replace(/^minecraft:/, "").toLowerCase();
}
export function holdsTrident(entity) {
  const held = entity?.heldItem?.name || (Array.isArray(entity?.equipment) ? entity.equipment[0]?.name : "") || "";
  return /(^|:)trident$/.test(String(held).toLowerCase());
}
export function wetFeet(bot, position) {
  const block = blockAt(bot, position?.x, position?.y, position?.z);
  return FLUID_RE.test(normalizeName(block?.name));
}
// m2i: only a real ranged mob (skeleton/pillager/blaze/trident-drowned), an
// unreachable flier (phantom) or a body off the scout's dry level justifies
// leaving the lane. A zombie/spider at melee reach is the reflex's kill.
export function nearestScoutThreat(bot, radius = SCOUT_THREAT_RADIUS) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  let best = null;
  let defense = null;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const name = mobName(e);
    const ranged = SCOUT_RANGED_THREATS.has(name) || (name === "drowned" && holdsTrident(e));
    if (!(ranged || isHostileMobName(name) || e.kind === "Hostile mobs")) continue;
    const d = dist(me, e.position);
    if (!Number.isFinite(d) || d > radius) continue;
    if (name === "phantom" && !(d <= 6.5 && Number(e.position.y) - Number(me.y) <= 4.5)) continue;
    const info = {
      id: e.id,
      name,
      position: { x: Number(e.position.x), y: Number(e.position.y), z: Number(e.position.z) },
      d,
      dy: Number(e.position.y) - Number(me.y),
      ranged,
      inWater: wetFeet(bot, e.position),
      unreachable: SCOUT_UNREACHABLE_MELEE.has(name),
    };
    if (!best || d < best.d) best = info;
    // A closer zombie must not hide a trident thrower 9m out: pick the nearest
    // body that actually justifies a disengage before the plain nearest.
    if (scoutThreatNeedsRetreat(bot, info) && (!defense || d < defense.d)) defense = info;
  }
  return defense || best;
}
export function phantomOnlyThreat(bot, radius = SCOUT_THREAT_RADIUS) {
  const threat = nearestScoutThreat(bot, radius);
  if (threat) return threat.name === "phantom";
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  return Object.values(bot?.entities || {}).some((e) => {
    if (!e?.position || e === bot?.entity || e.isValid === false || mobName(e) !== "phantom") return false;
    const d = dist(me, e.position);
    return Number.isFinite(d) && d <= radius && !(d <= 6.5 && Number(e.position.y) - Number(me.y) <= 4.5);
  });
}
// m3a-aggro: an armed, healthy bot never abandons its scouting sector. With a
// sword and armor in hand a lone zombie/spider/skeleton/phantom is the reflex's
// kill, not a reason to ban the bearing and walk away (#18S banned its own
// sector on three phantom dives and stalled at 0m). The passive dry disengage
// survives only for the true emergency: hp < 8, or six+ hostiles on top of us.
export function scoutArmedForClear(bot) {
  const hp = Number(bot?.health ?? 20);
  if (!(hp >= 8)) return false;
  const items = bot?.inventory?.items?.() || [];
  const weapon = items.some((i) => /_(sword|axe)$/.test(String(i?.name || "")));
  const armorSlots = bot?.inventory?.slots || [];
  const carried = items.concat([5, 6, 7, 8].map((slot) => armorSlots[slot]).filter(Boolean));
  const armor = carried.some((i) =>
    /^(iron|diamond|netherite|golden|chainmail|leather)_(helmet|chestplate|leggings|boots)$/.test(String(i?.name || ""))
  );
  if (!weapon || !armor) return false;
  const me = posOf(bot?.entity?.position);
  const mobs = Object.values(bot?.entities || {}).filter((e) => {
    if (!e?.position || e === bot?.entity || e.isValid === false) return false;
    const name = mobName(e);
    if (!(isHostileMobName(name) || e.kind === "Hostile mobs")) return false;
    const d = dist(me, e.position);
    return Number.isFinite(d) && d <= 12;
  }).length;
  return mobs < 6;
}
export function scoutThreatNeedsRetreat(bot, threat) {
  if (!threat) return false;
  if (scoutArmedForClear(bot)) return false;
  const hp = Number(bot?.health ?? 20);
  const dryLand = !threat.inWater && Math.abs(threat.dy) <= 3
    && surfaceStandable(bot, Math.floor(threat.position.x), Math.floor(threat.position.y), Math.floor(threat.position.z));
  if (threat.ranged) {
    // A lone shooter on reachable dry land at <=8m and hp>=15 is a safe kill;
    // everything else is a dry disengage instead of a standing firefight.
    return !(hp >= 15 && threat.d <= 8 && dryLand);
  }
  if (threat.unreachable) return true;
  return threat.inWater || Math.abs(threat.dy) > 3;
}
export function scoutDistantRangedPassive(bot, threat) {
  if (!threat || threat.ranged !== true || !(Number(threat.d) > 8)) return false;
  if (!/^(skeleton|stray|bogged)$/.test(String(threat.name || ""))) return false;
  if (tridentDrownedNear(bot, 14) || nearestScoutThreat(bot, 8)) return false;
  try {
    return !hasLosTo(bot, new Vec3(Number(threat.position.x), Number(threat.position.y), Number(threat.position.z)));
  } catch {
    return false;
  }
}
export function scoutBearingTowards(from, to) {
  const angle = Math.atan2(Number(to.z) - Number(from.z), Number(to.x) - Number(from.x));
  return ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
}
export function scoutAwayBearing(from, threat) {
  return scoutBearingTowards(threat.position, from);
}
export function scoutThreatZones(course) {
  if (!course) return Object.create(null);
  course.threats = course.threats && typeof course.threats === "object" ? course.threats : Object.create(null);
  return course.threats;
}
export function pruneScoutThreats(course, now) {
  const threats = scoutThreatZones(course);
  for (const key of Object.keys(threats)) {
    if (!(Number(threats[key]?.until) > now)) delete threats[key];
  }
}
export function scoutThreatBanned(course, target, now) {
  for (const zone of Object.values(scoutThreatZones(course))) {
    if (!(Number(zone?.until) > now)) continue;
    if (Math.hypot(Number(target.x) - Number(zone.x), Number(target.z) - Number(zone.z)) <= SCOUT_THREAT_ZONE_RADIUS) return true;
  }
  return false;
}
export function noteScoutThreatZone(course, bot, threat, now = Date.now()) {
  const me = posOf(bot?.entity?.position);
  if (!course || !me || !threat?.position) return null;
  const threats = scoutThreatZones(course);
  const key = `${Math.round(threat.position.x)},${Math.round(threat.position.z)}`;
  const prev = threats[key];
  const banned = Array.isArray(prev?.banned) ? prev.banned.slice() : [];
  const bearing = scoutBearingTowards(me, threat.position);
  // Ban the threat's own sector only: its bearing and at most one adjacent
  // ray. The away vector is >= 90 degrees off and is never blacklisted.
  for (const ray of [bearing, (bearing + 1) % 8, (bearing + 7) % 8]) {
    if (banned.length >= SCOUT_THREAT_BEARING_LIMIT) break;
    if (banned.includes(ray)) continue;
    course.failed[`b:${ray}`] = now + SCOUT_THREAT_ZONE_MS;
    banned.push(ray);
  }
  threats[key] = { x: Math.round(threat.position.x), z: Math.round(threat.position.z), until: now + SCOUT_THREAT_ZONE_MS, banned, at: now };
  trimScoutMemory(course);
  return threats[key];
}
// m3a-aggro: even the emergency disengage may never ban the sector that holds
// the active far lake beacon — that lake is the errand itself.
export function scoutThreatZoneSafeToBan(state, threat) {
  const beacon = state?._portalLavaBeacon;
  if (!beacon || !threat?.position) return true;
  return Math.hypot(
    Number(threat.position.x) - Number(beacon.x),
    Number(threat.position.z) - Number(beacon.z)
  ) > SCOUT_THREAT_ZONE_RADIUS;
}
export function scoutBannedBearingCount(course, now) {
  let banned = 0;
  for (let bearing = 0; bearing < 8; bearing += 1) {
    if (Number(course?.failed?.[`b:${bearing}`]) > now) banned += 1;
  }
  return banned;
}
export function farthestBearingFromThreats(course, bot, now = Date.now()) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const zones = Object.values(scoutThreatZones(course)).filter((zone) => Number(zone?.until) > now);
  if (!zones.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (let bearing = 0; bearing < 8; bearing += 1) {
    const angle = bearing * (Math.PI / 4);
    const x = Number(me.x) + Math.cos(angle);
    const z = Number(me.z) + Math.sin(angle);
    let score = Infinity;
    for (const zone of zones) score = Math.min(score, Math.hypot(x - Number(zone.x), z - Number(zone.z)));
    if (score > bestScore) {
      bestScore = score;
      best = bearing;
    }
  }
  return best;
}
export function dryRetreatLane(bot, me, target) {
  for (const t of [0.5, 0.8]) {
    const x = Math.round(Number(me.x) + (Number(target.x) - Number(me.x)) * t);
    const z = Math.round(Number(me.z) + (Number(target.z) - Number(me.z)) * t);
    const y = projectSurfaceStand(bot, x, z, Math.max(Number(me.y) || 64, Number(target.y) || 64));
    if (y == null || !surfaceStandable(bot, x, y, z)) return false;
  }
  return true;
}
export function scoutRetreatTarget(bot, me, threat) {
  if (!me || !threat?.position) return null;
  const dx = Number(me.x) - Number(threat.position.x);
  const dz = Number(me.z) - Number(threat.position.z);
  const len = Math.hypot(dx, dz) || 1;
  const ux = dx / len;
  const uz = dz / len;
  const hint = Math.max(Number(me.y) || 64, 64);
  for (const run of [SCOUT_RETREAT_MAX, 24, SCOUT_RETREAT_MIN]) {
    for (const [ox, oz] of [[0, 0], [uz * 0.4, -ux * 0.4], [-uz * 0.4, ux * 0.4]]) {
      const x = Math.round(Number(me.x) + ux * run + ox);
      const z = Math.round(Number(me.z) + uz * run + oz);
      const y = projectSurfaceStand(bot, x, z, hint);
      if (y == null) continue;
      if (Math.hypot(x - Number(threat.position.x), z - Number(threat.position.z)) < SCOUT_RETREAT_KEEP_DIST) continue;
      if (!safeSurfaceScoutCell(bot, x, y, z)) continue;
      if (!dryLowlandAllowed(bot, x, y, z)) continue;
      if (!dryRetreatLane(bot, me, { x, y, z })) continue;
      return { x, y, z };
    }
  }
  return null;
}
// A bearing that produced a trident hit is a water ambush: keep it out of the
// rotation for a minute so the eight walk attempts do not retrace it.
export function banScoutBearing(course, target, ms = 60000, now = Date.now()) {
  if (!course || !target) return;
  course.failed[`b:${target.bearing}`] = now + ms;
  course.failed[`s:${scoutSectorKey(target)}`] = now + ms;
  course.failed[`t:${scoutTargetKey(target)}`] = now + ms;
  trimScoutMemory(course);
}
// A fresh hurt with no named attacker still means the scouting lane is hot.
export function scoutRouteHot(bot, sinceMs = 5000) {
  if (tridentDrownedNear(bot, 14)) return true;
  return Date.now() - Number(bot?._lastHurtAt || 0) <= sinceMs;
}
// Expanding rings (18, 36, 54, 72, 96, 120, 144, 160m) around a rolling
// anchor, eight bearings per ring. The Y is projected onto the real surface
// column: the arena cave at y=49 has no sky, and a target stamped at the cave
// level only drills at rock. A sector is not marked visited here; seekLavaStep
// does that only after arrival.
// Last resort before declaring the scout dead: a nearby dry surface cell
// around the bot (outside water/drowned) keeps the beat moving outward.
// m2e: one 35-49m canDig=false walk across hills/forest burned the 11s
// pathfinder timeout on almost every beat (run #11 advanced 7-49m but only
// via timeout). Every beat now walks a single 14-18m dry surface hop along
// the chosen bearing; the next beat continues from the new position.
// A hop that was already attempted (and timed out) is not re-walked while it
// stays in the short memory: the same compass cell after an azimuth wrap is a
// circle, not fresh coverage.
export function noteScoutHop(course, cell, now = Date.now()) {
  if (!course || !cell) return;
  course.hops[scoutTargetKey(cell)] = now + SCOUT_FAIL_TTL_MS;
  trimScoutMemory(course);
}
// m2j3: a refused or firing-swept hop bans a spatial neighbourhood, not one
// exact cell. The audit watched a wall at (0,64,18) become (1,64,18) and
// (-1,64,18) — the same blocked ray, one metre apart. The area ban keeps every
// dry-cell probe off that bubble for the TTL; the exact cell is still written
// into course.hops as the hop memory of record.
export function noteScoutHopArea(course, cell, radius = BEACON_HOP_BAN_RADIUS) {
  if (!course || !cell) return;
  const now = Date.now();
  const x = Math.floor(Number(cell.x));
  const y = Math.floor(Number(cell.y));
  const z = Math.floor(Number(cell.z));
  course.hops[scoutTargetKey({ x, y, z })] = now + SCOUT_FAIL_TTL_MS;
  course.hopAreas = Array.isArray(course.hopAreas) ? course.hopAreas : [];
  course.hopAreas.push({ x, y, z, radius: Math.max(BEACON_HOP_BAN_RADIUS, Number(radius) || 0), until: now + SCOUT_FAIL_TTL_MS });
  course.hopAreas = course.hopAreas.filter((area) => Number(area?.until) > now).slice(-32);
  trimScoutMemory(course);
}
// The approach rays that just refused a hop are banned from the same stance.
// m2j4: bans accumulate instead of overwriting — 0° then -30° must both stay
// banned so the next beat walks +30° instead of retrying 0° under a new angle.
export function pruneBeaconRayBans(course, now = Date.now()) {
  const rays = Array.isArray(course?.beaconRays) ? course.beaconRays : [];
  course.beaconRays = rays.filter((ray) => Number(ray?.until) > now);
  return course.beaconRays;
}
export function noteBeaconRayBan(course, me, deg, beaconKey = null, now = Date.now()) {
  if (!course || !me) return;
  const x = Math.round(Number(me.x));
  const z = Math.round(Number(me.z));
  const d = Number(deg) || 0;
  const rays = pruneBeaconRayBans(course, now);
  const same = rays.find(
    (ray) =>
      Math.abs(Number(ray.deg) - d) < 1 &&
      Math.hypot(Number(ray.x) - x, Number(ray.z) - z) <= 1 &&
      String(ray.key ?? "") === String(beaconKey ?? "")
  );
  if (same) {
    same.x = x;
    same.z = z;
    same.deg = d;
    same.until = now + BEACON_RAY_TTL_MS;
    return;
  }
  rays.push({ x, z, deg: d, key: beaconKey ?? null, until: now + BEACON_RAY_TTL_MS });
  while (rays.length > 16) rays.shift();
}
export function beaconRayBanned(course, me, deg, beaconKey = null, now = Date.now()) {
  const rays = Array.isArray(course?.beaconRays) ? course.beaconRays : [];
  for (const ban of rays) {
    if (!(Number(ban?.until) > now)) continue;
    // m2j5: a ray banned on the northern lake never fences the direct approach
    // to the eastern one. Legacy untagged rays only apply without a beacon.
    if (ban?.key != null && String(ban.key) !== String(beaconKey ?? "")) continue;
    if (ban?.key == null && beaconKey != null) continue;
    if (Math.hypot(Number(me.x) - Number(ban.x), Number(me.z) - Number(ban.z)) > BEACON_RAY_BAN_RANGE) continue;
    if (Math.abs(Number(deg) - Number(ban.deg)) < BEACON_RAY_BAN_DEG) return true;
  }
  return false;
}
// m2b12: descent probes are absolute bearings, so their refusals keep an
// absolute-beam TTL registry; no descent fallback may re-pick a banned beam.
export function descentRayBanned(course, me, deg, key = null, now = Date.now()) {
  const d = ((Number(deg) || 0) % 360 + 360) % 360;
  course.descentRays = (course.descentRays || []).filter((r) => Number(r?.until) > now);
  return course.descentRays.some((r) => (r.key == null || String(r.key) === String(key ?? ""))
    && Math.hypot(me.x - r.x, me.z - r.z) <= BEACON_RAY_BAN_RANGE
    && Math.abs(((d - r.deg) % 360 + 540) % 360 - 180) < BEACON_RAY_BAN_DEG);
}
// m2j: visited-ground memory on a 24m grid. `visited`/`sectors` above key the
// compass slot (step:bearing:ring), so they cannot tell that a fresh-looking
// ring target is the same field the bot already walked. Run #16 looped a
// 25-35m circle around the surface exit and re-crossed its own trail for the
// last six minutes.
export function coverCellKey(x, z) {
  return `${Math.floor(Number(x) / COVER_CELL)},${Math.floor(Number(z) / COVER_CELL)}`;
}
export function noteCover(course, x, z, now = Date.now()) {
  if (!course) return;
  course.cover[coverCellKey(x, z)] = now;
  noteFrontierChunk(course, x, z, "scanned");
  const keys = Object.keys(course.cover);
  if (keys.length > SCOUT_MEMORY_LIMIT) {
    keys.sort((a, b) => (Number(course.cover[a]) || 0) - (Number(course.cover[b]) || 0));
    for (const key of keys.slice(0, keys.length - SCOUT_MEMORY_LIMIT)) delete course.cover[key];
  }
}
export function coveredElsewhere(course, me, cell) {
  if (!course || !cell) return false;
  const key = coverCellKey(cell.x, cell.z);
  return key !== coverCellKey(me.x, me.z) && Number(course.cover[key]) > 0;
}
// A dry standable cell for a short hop. Mirrors shortScoutHop's five-offset
// rounding probe, plus the drowned/threat filters and the hop memory: a cell a
// previous beat already failed must not be re-walked.
// The defense handler needs the live route target, not the old compass ray: a
// hurt on the way to the beacon carries the beacon's bearing and coordinates.
export function beaconRouteTarget(me, beacon) {
  return {
    x: Number(beacon.x),
    y: Number(beacon.y),
    z: Number(beacon.z),
    bearing: scoutBearingTowards(me, beacon),
    beacon: true,
  };
}
// Surface lava is a source whose own column is open: the cell above is sky-lit
// air, or a leaf canopy (m2j3: leaves are not a roof, logs/wood/planks are).
// A cave lake has rock or 0-sky air above its sources and never reaches a
// beacon, so m1z holds before the cluster sample even runs.
export function sweepKey(ring, bearing) {
  return `${ring}:${bearing}`;
}
// m2j3: temporary unavailability is not coverage. An unloaded column, a drowned
// pod inside the stand's bubble and a live threat zone all defer the sector
// with a TTL; only a real dry stand that is walked to may close it.
export function sweepStand(bot, course, x, z, hint) {
  let deferred = false;
  let best = null;
  const now = Date.now();
  for (const [ox, oz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [4, 0], [-4, 0], [0, 4], [0, -4]]) {
    const cx = x + ox;
    const cz = z + oz;
    const y = projectSurfaceStand(bot, cx, cz, hint);
    if (y == null) {
      deferred = true;
      continue;
    }
    if (!surfaceStandable(bot, cx, y, cz)) continue;
    if (!dryLowlandAllowed(bot, cx, y, cz)) continue;
    if (!safeSurfaceScoutCell(bot, cx, y, cz)) continue;
    if (!shoreUnderSky(bot, { x: cx, y, z: cz })) continue;
    if (drownedNear(bot, { x: cx, y, z: cz })) {
      deferred = true;
      continue;
    }
    // A threat zone is temporary: the sector is deferred, never inspected.
    if (scoutThreatBanned(course, { x: cx, z: cz }, now)) {
      deferred = true;
      continue;
    }
    const cell = { x: cx, y, z: cz };
    const score = cellTerrainScore(bot, cell) + Math.hypot(ox, oz) * 0.5;
    if (!best || score < best.score) best = { ...cell, score };
  }
  if (best) {
    const { score, ...cell } = best;
    return cell;
  }
  return deferred ? { deferred: true } : null;
}
// A base azimuth that is not covered yet keeps its sweep priority: heading
// hold and anchor drift must not push the bot 140m one way while a whole
// hemisphere of the 28m ring stays unvisited. The guard sits at the 56m ring
// so normal outward progress is not fenced inside the base ring.
export const SWEEP_BASE_GUARD = COVER_RING_RADII[1];
export function sweepWaterBlocked(course, key, now = Date.now()) {
  return Number(course?.sweepWater?.[key]) > now;
}
export function baseSweepPending(course, now = Date.now()) {
  for (let bearing = 0; bearing < 8; bearing += 1) {
    const key = sweepKey(0, bearing);
    if (Number(course?.sweep?.[key]) > 0) continue;
    if (Number(course?.sweepFailed?.[key]) > now) continue;
    if (Number(course?.sweepDeferred?.[key]) > now) continue;
    // m2j8: a water-covered sector is excluded, not deferred forever: the base
    // ring must be able to finish so the sweeping lock releases.
    if (sweepWaterBlocked(course, key, now)) continue;
    if (terrainBlocked(course, true, 0, bearing, now)) continue;
    return true;
  }
  return false;
}
// Sector sweep around the surface exit: bearing 0..7 at 28m, then 56m, then
// 72m. A bearing the bot already walked is marked without a detour; a water or
// cliff bearing with no dry stand at all is marked as inspected, while an
// unloaded column, a drowned pod or a threat-banned bearing is only deferred so
// it returns to the sweep when the obstruction lapses. A sector is closed by
// noteSweepArrived only after the bot really stood within COVER_ARRIVE metres.
export function sweepTargetFor(bot, course, me, log = null) {
  if (!course?.origin) return null;
  const now = Date.now();
  const pending = course.sweepTarget;
  if (pending) {
    const key = sweepKey(pending.ring, pending.bearing);
    if (Number(course.sweep[key]) > 0) course.sweepTarget = null;
    else if (sweepWaterBlocked(course, key, now)) course.sweepTarget = null;
    else if (terrainBlocked(course, true, pending.ring, pending.bearing, now)) course.sweepTarget = null;
    else if (scoutEmptyRadius(course, { x: pending.cx ?? pending.x, z: pending.cz ?? pending.z }, now) > 0) course.sweepTarget = null;
    else if (pocketBanned(course, { x: pending.cx ?? pending.x, z: pending.cz ?? pending.z }, now)) course.sweepTarget = null;
    else {
      const hint = Math.max(Number(pending.y) || 64, Number(me.y) || 64);
      const y = projectSurfaceStand(bot, pending.x, pending.z, hint);
      // m2j4: the pending sector is re-validated before every step. A chunk
      // that unloaded after selection, a drowned pod or a threat zone that
      // appeared in the meantime defers it for 60s — the bot never walks into
      // it and the sector is never counted as visited.
      // m2j5: a stand farther than the 6m arrival window from the control point
      // cannot close the sector either; the audit's 9.62m/20.11m cases are
      // deferred, never walked as coverage.
      const loaded = y != null;
      const wet = drownedNear(bot, { x: pending.x, y: pending.y ?? hint, z: pending.z });
      const hot = scoutThreatBanned(course, { x: pending.x, z: pending.z }, now);
      const shifted = Math.hypot(
        Number(pending.x) - Number(pending.cx ?? pending.x),
        Number(pending.z) - Number(pending.cz ?? pending.z)
      ) > COVER_ARRIVE;
      const standable = loaded && surfaceStandable(bot, pending.x, y, pending.z) && safeSurfaceScoutCell(bot, pending.x, y, pending.z);
      if (standable && !wet && !hot && !shifted) return pending;
      if (!loaded || wet || hot || shifted) course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
      course.sweepTarget = null;
    }
  }
  const hint = Math.max(Number(course.origin.y) || 64, Number(me.y) || 64);
  const refBearing = scoutBearingTowards(course.origin, me);
  const circ = (a, b) => { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d); };
  let expanded = false;
  for (let ring = 0; ring < COVER_RING_RADII.length; ring += 1) {
    const radius = COVER_RING_RADII[ring];
    const controlOf = (b) => {
      const a = b * (Math.PI / 4);
      return { bx: Math.round(Number(course.origin.x) + Math.cos(a) * radius), bz: Math.round(Number(course.origin.z) + Math.sin(a) * radius) };
    };
    const spatial = (b) => { const p = controlOf(b); return Math.hypot(p.bx - Number(me.x), p.bz - Number(me.z)); };
    const order = [0, 1, 2, 3, 4, 5, 6, 7].filter((b) => {
      const key = sweepKey(ring, b);
      return !(Number(course.sweep[key]) > 0) && !(Number(course.sweepFailed[key]) > now) && !(Number(course.sweepDeferred[key]) > now)
        && !sweepWaterBlocked(course, key, now) && !terrainBlocked(course, true, ring, b, now);
    });
    if (!order.length) { expanded = true; continue; }
    const flat = (b) => { if (!expanded) return 0; const p = controlOf(b); const y = projectSurfaceStand(bot, p.bx, p.bz, hint); return y == null ? Infinity : cellTerrainScore(bot, { x: p.bx, y, z: p.bz }); };
    const emptyClear = (b) => { const p = controlOf(b); return scoutEmptyClearance(course, { x: p.bx, z: p.bz }, now); };
    order.sort((a, b) => (emptyClear(b) - emptyClear(a)) || (circ(a, refBearing) - circ(b, refBearing)) || (spatial(a) - spatial(b)) || (flat(a) - flat(b)));
    for (const bearing of order) {
      const key = sweepKey(ring, bearing);
      // m2j10: a sector that already boomeranged more than once is closed, not
      // re-walked. Run #18P re-selected the same outer-ring bay sectors nine
      // times; the second return is the last legal one.
      const booms = Number(course.boomerangs?.[key]) || 0;
      if (booms > BOOMERANG_SECTOR_LIMIT) {
        course.sweepWater[key] = now + SHORELINE_WATER_TTL_MS;
        noteFrontierChunk(course, controlOf(bearing).bx, controlOf(bearing).bz, "water_blocked");
        try {
          log?.(`[scout] sector bearing=${bearing} ring=${ring} water_blocked (${booms} boomerangs) — excluded from baseSweepPending`);
        } catch { /* logging is best-effort */ }
        continue;
      }
      const { bx, bz } = controlOf(bearing);
      if (scoutEmptyRadius(course, { x: bx, z: bz }, now) > 0) continue;
      if (pocketBanned(course, { x: bx, z: bz }, now)) continue;
      const stand = sweepStand(bot, course, bx, bz, hint);
      // m2j5: a sector with no safe stand is temporary unavailability, never
      // coverage. The old base-ring shortcut marked every such bearing visited
      // for good (a water/cliff bearing was never re-checked).
      if (!stand || stand.deferred) {
        // m2j8: water at the control point is a permanent verdict for this
        // course, not a 60s defer that re-arms the base lock and boomerangs
        // east. A water column also reads as `deferred` because no surface
        // stand projects through the water sheet. Two dry-less evaluations
        // waive a non-water sector too.
        const water = sectorWaterCovered(bot, bx, bz, hint);
        if (water.covered) {
          course.sweepWater[key] = now + SHORELINE_WATER_TTL_MS;
          noteFrontierChunk(course, bx, bz, "water_blocked");
          course.sweepWaterFails[key] = (Number(course.sweepWaterFails[key]) || 0) + 1;
          try {
            log?.(`[scout] sector bearing=${bearing} ring=${ring} water_blocked (control point is water) — excluded from baseSweepPending`);
          } catch { /* logging is best-effort */ }
          continue;
        }
        if (!stand) {
          const fails = (Number(course.sweepWaterFails[key]) || 0) + 1;
          course.sweepWaterFails[key] = fails;
          if (fails >= SHORELINE_SECTOR_FAIL_LIMIT) {
            course.sweepWater[key] = now + SHORELINE_WATER_TTL_MS;
            noteFrontierChunk(course, bx, bz, "water_blocked");
            try {
              log?.(`[scout] sector bearing=${bearing} ring=${ring} water_blocked (${fails} dry-less evaluations) — excluded from baseSweepPending`);
            } catch { /* logging is best-effort */ }
            continue;
          }
        }
        course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
        continue;
      }
      // m2j5: the stand must belong to this sector. A stand shifted farther
      // than the arrival window from the control point cannot close it.
      if (Math.hypot(Number(stand.x) - bx, Number(stand.z) - bz) > COVER_ARRIVE) {
        course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
        continue;
      }
      // m2j4: a 24m cover cell is not a stand. The sector closes only when the
      // bot really stood within COVER_ARRIVE metres of its control point, and
      // only after the control point itself passed the safety checks.
      if (Math.hypot(Number(me.x) - bx, Number(me.z) - bz) <= COVER_ARRIVE) {
        if (sweepControlPointBlocked(bot, course, { x: bx, y: hint, z: bz }, now)) {
          course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
          continue;
        }
        course.sweep[key] = now;
        continue;
      }
      const target = { ...stand, cx: bx, cz: bz, bearing, ring, radius };
      course.sweepTarget = target;
      return target;
    }
    expanded = true;
  }
  return null;
}
// m2j5: loaded chunk + no drowned pod + no live threat zone at the sector's
// control point. Shared by target selection and by the arrival check, which
// must run before noteSweepArrived can count anything.
export function sweepControlPointBlocked(bot, course, point, now = Date.now()) {
  if (!point) return true;
  let y = null;
  try {
    y = projectSurfaceStand(bot, Number(point.x), Number(point.z), Number(point.y));
  } catch {
    y = null;
  }
  if (y == null) return true;
  if (drownedNear(bot, { x: point.x, y, z: point.z })) return true;
  return scoutThreatBanned(course, { x: point.x, z: point.z }, now);
}
export function deferSweepTarget(course, pending, now = Date.now()) {
  if (!course || !pending) return;
  course.sweepDeferred[sweepKey(pending.ring, pending.bearing)] = now + SWEEP_DEFER_MS;
  course.sweepTarget = null;
}
export function noteSweepArrived(course, me, bot = null) {
  const pending = course?.sweepTarget;
  if (!pending || !me) return false;
  const cx = Number(pending.cx ?? pending.x);
  const cz = Number(pending.cz ?? pending.z);
  const near = Math.hypot(Number(me.x) - cx, Number(me.z) - cz) <= COVER_ARRIVE
    && Math.abs(Number(me.y) - Number(pending.y)) <= 2;
  if (!near) return false;
  // m2j6: arrival is a fresh verdict. The shore can change while the bot walks
  // (the audit's (25.5,64,0.5) case), so a 6m distance is not coverage by
  // itself: the control point must still be loaded, dry and threat-free, and
  // sweepStand() must still return a real dry stand right now.
  if (!bot) {
    deferSweepTarget(course, pending);
    return false;
  }
  const hint = Math.max(Number(pending.y) || 64, Number(me.y) || 64);
  if (sweepControlPointBlocked(bot, course, { x: cx, y: pending.y, z: cz })) {
    deferSweepTarget(course, pending);
    return false;
  }
  const stand = sweepStand(bot, course, cx, cz, hint);
  if (!stand || stand.deferred || Math.hypot(Number(stand.x) - cx, Number(stand.z) - cz) > COVER_ARRIVE) {
    deferSweepTarget(course, pending);
    return false;
  }
  course.sweep[sweepKey(pending.ring, pending.bearing)] = Date.now();
  course.sweepTarget = null;
  return true;
}
export function noteSweepFailure(course, sweep) {
  if (!course || !sweep) return;
  course.sweepFailed[sweepKey(sweep.ring, sweep.bearing)] = Date.now() + SCOUT_FAIL_TTL_MS;
  course.sweepTarget = null;
}
