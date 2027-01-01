import { Vec3 } from "vec3";
import { executeAction } from "../../actions.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, waiting, yielded } from "../../planner/stage.js";
import { dimensionName, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { EXPEDITION_MIN_ARMOR_POINTS, mostWornStonePick, needsOverworldResupply } from "./equipment.js";
import { abyssExposure, banOpenCavernEscalation, blockAt, isOpenCavernExposed, isRockWallCell, macroStallFails, nearestRockWallCell, noteMacroCarve, recordClusterFail, recordMacroStall, SCOUT_CARVE_RE } from "./tunnel-recovery.js"; import { isSpireCell, lowDescentForbidden, noteSafeTrail, noteVisitedSector, routeLog, runRockWallFallback, trackCommittedProgress } from "./cavern-escape.js";
import { banBiomeExitDir, detectNetherBiome, dirSafe, ensureBiomeExitCourse, isChunkLoadedAt, isNonPiglinBiome, isPiglinBiome, logBiomeExit, refreshBiomeExitHints } from "./biome-exit.js";
import { tunnelEscapeStep } from "./tunnel-escape.js";
import * as goldRoute from "./gold-route.js"; import { directCarveBore, directCarveCliffed, directCarveHeld, directCarveKey, directCarveReady, directCarveStep, noteGoldCommit, combatYieldState } from "./direct-carve.js"; import { noteNetherPerf } from "./gold-scan.js";
const FORTRESS_BLOCK_RE = /^nether_brick/;
const EXPLORER_RING = [56, 72, 88, 112];
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function perfCall(course, log, name, fn) { const t0 = Date.now(); const out = await fn(); noteNetherPerf(course, log, name, Date.now() - t0, Date.now()); return out; }
function posOf(value) { if (!value) return null; const raw = value.position || value.pos || value; const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z); return [x, y, z].every(Number.isFinite) ? { x, y, z } : null; }
function dist(a, b) { if (!a || !b) return Infinity; if (typeof a.distanceTo === "function") { try { return a.distanceTo(b); } catch { /* fall through */ } } return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z)); }
function recordStructure(state, type, pos, dimension) { if (!state || !pos) return null; state.knownStructures = state.knownStructures && typeof state.knownStructures === "object" ? state.knownStructures : {}; const rec = { type, x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), dim: dimensionName(dimension), at: Date.now() }; state.knownStructures[`${type}:${rec.x},${rec.y},${rec.z}`] = rec; return rec; }
export function knownPortalTarget(bot, state, snapshot = null) {
  for (const cand of [state?.netherPortalPos, state?._netherPortalPos, state?.portalPos, state?._portalPos]) { const pos = posOf(cand); if (pos) return pos; } const structural = (snapshot?.knownStructures || []).find((s) => s.type === "portal" || s.type === "nether_portal"); if (structural) return posOf(structural);
  try { const pos = posOf(bot?.findBlock?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance: 72 })); if (pos) return pos; } catch { /* portal scan is best-effort */ } return null;
}
export function knownFortressTarget(bot, state, snapshot = null) {
  for (const cand of [state?.fortressContact, state?._split5Spawner, state?._scSpawner, state?._blazeSpawnerApproach, state?._fortressSite]) { const pos = posOf(cand); if (pos) return pos; }
  const structural = (snapshot?.knownStructures || []).find((s) => /fortress|spawner/.test(String(s.type || ""))); return structural ? posOf(structural) : null;
}
export function scanFortressNearby(bot, maxDistance = 96) {
  if (typeof bot?.findBlock !== "function") return null; try { const block = bot.findBlock({ matching: (b) => FORTRESS_BLOCK_RE.test(normalizeName(b?.name)), maxDistance }); return posOf(block); } catch { return null; }
}
function standableAt(bot, pos) {
  if (!pos || typeof bot?.blockAt !== "function") return true;
  const feet = blockAt(bot, pos.x, pos.y, pos.z), head = blockAt(bot, pos.x, pos.y + 1, pos.z), below = blockAt(bot, pos.x, pos.y - 1, pos.z), open = (b) => !b || b.boundingBox !== "block" || /^(air|cave_air|void_air|nether_portal)$/.test(normalizeName(b.name)), bad = (b) => /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water)$/.test(normalizeName(b?.name));
  return open(feet) && open(head) && below && below.boundingBox === "block" && !bad(below) && !bad(feet) && !bad(head);
}
function explorationTarget(bot, state, snapshot) {
  const me = posOf(bot?.entity?.position); if (!me) return null;
  const course = state._plannerTravelCourse && typeof state._plannerTravelCourse === "object" ? state._plannerTravelCourse : (state._plannerTravelCourse = { slot: 0, ring: 0 }), anchor = knownPortalTarget(bot, state, snapshot) || me, radius = EXPLORER_RING[course.ring % EXPLORER_RING.length], angle = (course.slot % 8) * (Math.PI / 4) + (course.ring % 2) * (Math.PI / 8);
  return { x: Math.round(anchor.x + Math.cos(angle) * radius), y: Math.round(me.y), z: Math.round(anchor.z + Math.sin(angle) * radius), slot: course.slot };
}
function advanceCourse(course) { course.slot = (course.slot || 0) + 1; if (course.slot % 8 === 0) course.ring = (course.ring || 0) + 1; }
function noteExplorationResult(state, target, ok) {
  const course = state._plannerTravelCourse && typeof state._plannerTravelCourse === "object" ? state._plannerTravelCourse : (state._plannerTravelCourse = { slot: 0, ring: 0 }); advanceCourse(course);
  const rec = { x: target?.x, y: target?.y, z: target?.z, at: Date.now(), ok: ok === true }; if (ok) state._plannerTravelLastReach = rec; else state._plannerTravelLastFail = rec;
}
export function nearestSafePassableCell(bot, pos, radius = 3) {
  const center = posOf(pos); if (!center || typeof bot?.blockAt !== "function") return null;
  const out = []; for (let dy = -2; dy <= 2; dy++) for (let dx = -radius; dx <= radius; dx++) for (let dz = -radius; dz <= radius; dz++) { if (!dx && !dy && !dz) continue; const cand = { x: Math.floor(center.x) + dx + 0.5, y: Math.floor(center.y) + dy, z: Math.floor(center.z) + dz + 0.5 }; if (standableAt(bot, cand)) out.push({ ...cand, d: Math.hypot(dx, dy, dz) }); }
  out.sort((a, b) => a.d - b.d); return out[0] || null;
}
const SCOUT_HAZARD_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|gravel|sand|red_sand|suspicious_gravel|suspicious_sand|nether_portal|bedrock|barrier)$/;
function scoutAbyss(bot, base, dx, dz) {
  return abyssExposure(bot, { nx: base.x, ny: base.y, nz: base.z, dx, dz }).abyssExposure > 0;
}
async function carveScoutWall(bot, me, target) {
  const pick = mostWornStonePick(bot), dx = Math.sign(Number(target.x) - me.x), dz = Math.sign(Number(target.z) - me.z), base = { x: Math.floor(me.x) + dx, y: Math.floor(me.y), z: Math.floor(me.z) + dz }, unsafe = (b) => !b || SCOUT_HAZARD_RE.test(normalizeName(b.name));
  if (!pick || (!dx && !dz) || typeof bot?.dig !== "function") return 0;
  if (scoutAbyss(bot, base, dx, dz)) return 0;
  const foot = base, head = { x: base.x, y: base.y + 1, z: base.z }, carve = [];
  for (const c of [foot, head]) {
    const b = blockAt(bot, c.x, c.y, c.z), name = normalizeName(b?.name), reachable = Math.hypot(c.x + 0.5 - me.x, c.y + 0.5 - (me.y + 1.62), c.z + 0.5 - me.z) <= 4.2;
    if (!b || !reachable || (!SCOUT_CARVE_RE.test(name) && (b.boundingBox === "block" || unsafe(b)))) return 0;
    if (SCOUT_CARVE_RE.test(name)) carve.push({ c, b });
    if (![[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].every(([ax, ay, az]) => !unsafe(blockAt(bot, c.x + ax, c.y + ay, c.z + az)))) return 0;
  }
  if (!carve.length) return 0;
  const floorFoot = blockAt(bot, foot.x, foot.y - 1, foot.z), beyondFloor = blockAt(bot, base.x + dx, foot.y - 1, base.z + dz);
  const beyondFoot = blockAt(bot, base.x + dx, foot.y, base.z + dz), beyondHead = blockAt(bot, base.x + dx, head.y, base.z + dz);
  if (unsafe(floorFoot) || floorFoot.boundingBox !== "block" || unsafe(beyondFloor) || beyondFloor.boundingBox !== "block" || unsafe(beyondFoot) || unsafe(beyondHead) || unsafe(blockAt(bot, head.x, head.y + 1, head.z))) return 0;
  const had = !!bot._toolLock, heldOk = () => { const h = bot.heldItem; return !!h && normalizeName(h.name) === "stone_pickaxe" && Number(h.maxDurability || 0) - Number(h.durabilityUsed || 0) > 0; };
  bot._toolLock = true; let carved = 0;
  try {
    try { await bot.equip?.(pick, "hand"); } catch { return 0; }
    if (!heldOk()) return 0;
    for (const { c, b } of carve) { if (!heldOk()) return 0; try { await bot.dig(b, true); carved += 1; } catch { /* dig failed */ } }
    return carved;
  } finally { bot._toolLock = had; }
}
const SCOUT_CLIFF_HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
function scoutCliffColumn(bot, x, y, z) {
  const at = (xx, yy, zz) => blockAt(bot, xx, yy, zz), solid = (b) => b && b.boundingBox === "block", hot = (b) => SCOUT_CLIFF_HOT_RE.test(normalizeName(b?.name)), floor = at(x, y - 1, z), feet = at(x, y, z), head = at(x, y + 1, z), up2 = at(x, y + 2, z);
  if (!floor || hot(floor) || !feet || hot(feet) || !head || hot(head) || !up2 || hot(up2)) return true; if (solid(feet) && solid(head)) return true; if (solid(feet) && !solid(head) && !solid(up2)) return false; for (const oy of [1, 2]) { const b = at(x, y - oy, z); if (hot(b)) return true; if (solid(b)) return false; }
  let open = 0; for (let yy = y - 1; yy >= y - 7; yy--) { const b = at(x, yy, z); if (hot(b)) return true; if (solid(b)) return open >= 3; open++; } return open >= 3; }
function scoutRayUnsafe(bot, ux, uz, p = posOf(bot?.entity?.position)) { if (!p) return false; const y = Math.floor(p.y), atLead = (lead) => scoutCliffColumn(bot, Math.floor(p.x + ux * lead), y, Math.floor(p.z + uz * lead)); return atLead(2.0) || atLead(0.8) || atLead(1.2); }
export { scoutBfsReachable as scoutDryBfs };
function scoutBfsReachable(bot, me, target, maxNodes = 256, ledgeLock = false, bfsDeadline = null) {
  const t0 = Date.now(), deadline = bfsDeadline != null && Number.isFinite(Number(bfsDeadline)) ? Number(bfsDeadline) : Infinity, cache = new Map();
  const at = (x, y, z) => { if (expired || Date.now() - t0 >= 40 || Date.now() >= deadline) { expired = true; return null; } const key = `${x},${y},${z}`; if (!cache.has(key)) cache.set(key, blockAt(bot, x, y, z)); return cache.get(key); };
  const sx = Math.floor(me.x), sy = Math.floor(me.y), sz = Math.floor(me.z), gx = Math.floor(target?.x), gy = Math.floor(target?.y), gz = Math.floor(target?.z);
  const solidSafe = (b) => !!b && b.boundingBox === "block" && !SCOUT_HAZARD_RE.test(normalizeName(b.name));
  const openSafe = (b) => !(b && b.boundingBox === "block") && !(b && SCOUT_HAZARD_RE.test(normalizeName(b.name)));
  const stand = (x, y, z) => !!at(x, y, z) && solidSafe(at(x, y - 1, z)) && openSafe(at(x, y, z)) && openSafe(at(x, y + 1, z)) && colLoaded(bot, x, y, z);
  const seen = new Set([`${sx},${sy},${sz}`]), queue = [{ x: sx, y: sy, z: sz, bfsDist: 0 }], cells = [];
  let qi = 0, reached = false, expired = false;
  while (qi < queue.length && cells.length < maxNodes) {
    if (Date.now() - t0 >= 40 || Date.now() >= deadline) { expired = true; break; }
    const c = queue[qi++]; cells.push(c);
    if (c.x === gx && c.y === gy && c.z === gz) { reached = true; break; }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of (ledgeLock ? [0, -1] : [0, -1, 1])) {
      if (Date.now() - t0 >= 40 || Date.now() >= deadline) { expired = true; break; }
      const nx = c.x + dx, ny = c.y + dy, nz = c.z + dz, key = `${nx},${ny},${nz}`;
      if (seen.has(key) || !stand(nx, ny, nz)) continue;
      if (dy === 1 && !openSafe(at(c.x, c.y + 2, c.z))) continue;
      seen.add(key); queue.push({ x: nx, y: ny, z: nz, bfsDist: c.bfsDist + 1 });
    }
    if (expired) break;
  }
  return { reached, exhausted: !reached && !expired && qi >= queue.length, cells };
}
function cellLoaded(bot, p) { return !!p && isChunkLoadedAt(bot, p.x, p.y, p.z) && isChunkLoadedAt(bot, p.x, p.y - 1, p.z); } function colLoaded(bot, x, y, z) { const fx = Math.floor(Number(x)), fy = Math.floor(Number(y)), fz = Math.floor(Number(z)); if (![fx, fy, fz].every(Number.isFinite)) return false; if (typeof bot?.world?.getColumnAt !== "function") return true; try { return !!bot.world.getColumnAt(new Vec3(fx, fy, fz)) && !!bot.world.getColumnAt(new Vec3(fx, fy - 1, fz)); } catch { return false; } }
function trimLoadedTarget(bot, me, p) { if (cellLoaded(bot, p)) return p; const dx = Number(p.x) - me.x, dz = Number(p.z) - me.z, d = Math.hypot(dx, dz); if (!(d >= 2)) return null; for (let r = Math.ceil(d) - 1; r >= 2; r--) { const q = { x: Math.round(me.x + dx / d * r), y: Math.round(p.y), z: Math.round(me.z + dz / d * r) }; if (Math.hypot(q.x - me.x, q.z - me.z) >= 2 && cellLoaded(bot, q) && standableAt(bot, q)) return q; } return null; }
function cellTimeoutBanned(course, p, now) { if (!p) return false; const m = course?.timeoutCellBans; return !!m && Number(m[`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`]) > now; } const SECTOR_TTL_MS = 600_000; function sectorVisitedFresh(course, x, z, now) { const v = course?.visitedSectors?.[`${Math.floor(Number(x) / 8)}_${Math.floor(Number(z) / 8)}`]; return typeof v === "number" && v > 0 && Number(now) - v <= SECTOR_TTL_MS; }
function banTimeoutCell(course, p, now) { if (!p) return; const m = course.timeoutCellBans && typeof course.timeoutCellBans === "object" ? course.timeoutCellBans : (course.timeoutCellBans = {}); const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) m[`${x + ox},${y + oy},${z + oz}`] = now + 120_000; }
function scoutBfsAlt(cells, bot, me, slot, ledgeLock, zeroBans = null, cavernAware = false, timeoutBans = null, deadline = Date.now() + 38, inPiglin = false, course = null) { let best = null, bestD = -Infinity, openBest = null, openD = -Infinity, borderBest = null, borderD = -Infinity; let visitedBest = null, visitedD = -Infinity; const now = Date.now();
  for (const c of cells) { if (Date.now() >= deadline) break; const cx = c.x + 0.5, cz = c.z + 0.5, dx = cx - me.x, dz = cz - me.z, d = Math.hypot(dx, dz); if (d < 2.5 || (ledgeLock && d > 5)) continue; if (((Math.round(Math.atan2(dz, dx) * 4 / Math.PI) + 8) % 8) !== slot) continue; const score = d + (inPiglin && me.y < 64 && c.y > me.y && c.y <= 78 ? Math.min(4, c.y - me.y) * 4 : 0);
    if ((zeroBans && Number(zeroBans[`${c.x},${c.y},${c.z}`]) > Date.now()) || (timeoutBans && Number(timeoutBans[`${c.x},${c.y},${c.z}`]) > Date.now())) continue; if (lowDescentForbidden(bot, me, c)) continue;
    if (!cellLoaded(bot, c) || scoutRayUnsafe(bot, dx / d, dz / d, me) || !standableAt(bot, { x: cx, y: c.y, z: cz })) continue; if (inPiglin) { const _bk = biomeKindCell(bot, c.x, c.y, c.z); if (_bk === -1) { if (score > borderD) { borderD = score; borderBest = { x: cx, y: c.y, z: cz }; } continue; } if (sectorVisitedFresh(course, c.x, c.z, now)) { if (score > visitedD) { visitedD = score; visitedBest = { x: cx, y: c.y, z: cz }; } continue; } } if (cavernAware && isOpenCavernExposed(bot, { x: cx, y: c.y, z: cz })) { const _hallAt = (hx, hy, hz) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, az]) => standableAt(bot, { x: hx + ax, y: hy, z: hz + az })), _hall = _hallAt(cx, c.y, cz), _prevHall = !!openBest && _hallAt(openBest.x, openBest.y, openBest.z); if (!openBest || (_hall && !_prevHall) || (_hall === _prevHall && score > openD)) { openD = score; openBest = { x: cx, y: c.y, z: cz }; } continue; } if (lowDescentForbidden(bot, me, c) || isSpireCell(bot, { x: cx, y: c.y, z: cz }, cavernAware)) continue; if (score > bestD) { bestD = score; best = { x: cx, y: c.y, z: cz }; } }
  return (inPiglin && me.y < 64 && cavernAware && openBest && (!best || (openBest.y > best.y && openD > bestD))) ? openBest : (best || (cavernAware ? openBest : null) || (inPiglin ? (visitedBest || borderBest) : null)); }
function scoutLedgeTrapped(bot, me) {
  const x = Math.floor(me.x), y = Math.floor(me.y), z = Math.floor(me.z); let footing = false;
  for (let dx = -1; dx <= 1 && !footing; dx++) for (let dz = -1; dz <= 1 && !footing; dz++) { const b = blockAt(bot, x + dx, y - 1, z + dz); footing = !!(b && b.boundingBox === "block" && !SCOUT_CLIFF_HOT_RE.test(normalizeName(b.name))); }
  if (!footing) return false; for (let k = 0; k < 8; k++) { const th = k * Math.PI / 4, ux = Math.cos(th), uz = Math.sin(th); if (!scoutCliffColumn(bot, Math.floor(me.x + ux * 2.0), y, Math.floor(me.z + uz * 2.0))) return false; } return true; }
const BIOME_SLOT8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
function biomeDProj(x, z, me, dir) { const dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0), n = Math.hypot(dx, dz); return !me || !n ? 0 : ((Number(x) - Number(me.x)) * dx + (Number(z) - Number(me.z)) * dz) / n; }
function biomeSlotForward(slot, dir) { const s = BIOME_SLOT8[((slot % 8) + 8) % 8] || [0, 0], dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0); return s[0] * dx + s[1] * dz > 0; } function dirAligned(step, pref) { if (!step || !pref) return false; const sx = Math.sign(Number(step.dx) || 0), sz = Math.sign(Number(step.dz) || 0), px = Math.sign(Number(pref.dx) || 0), pz = Math.sign(Number(pref.dz) || 0); return px && pz ? sx * px + sz * pz > 0 : sx === px && sz === pz; } function biomeDot(a, b) { const ax = Math.sign(Number(a?.dx) || 0), az = Math.sign(Number(a?.dz) || 0), bx = Math.sign(Number(b?.dx) || 0), bz = Math.sign(Number(b?.dz) || 0), n = Math.hypot(ax, az) * Math.hypot(bx, bz); return n ? (ax * bx + az * bz) / n : 0; } function biomeMacroProj(course, x, z, me) { const md = course?.biomeExitMacroHeading; if (!md || !Number.isFinite(course?.biomeExitMaxMacroProj)) return null; const o = course.biomeExitMacroOrigin || me; return o ? biomeDProj(x, z, o, md) : null; } function biomeTargetOk(course, x, z, me) { const p = biomeMacroProj(course, x, z, me); return p == null || p >= course.biomeExitMaxMacroProj - 12; } function biomeLateralOk(course, slot, prefDir) { const md = course?.biomeExitMacroHeading, sd = BIOME_SLOT8[((slot % 8) + 8) % 8] || [0, 0]; return !!md && Number.isFinite(course?.biomeExitMaxMacroProj) && biomeDot(prefDir, md) < -0.01 && sd[0] * Math.sign(Number(md.dx) || 0) + sd[1] * Math.sign(Number(md.dz) || 0) >= 0; } function biomeRearLockClear(course, me, dir) { if (!me || !dir || !course?.biomeExitMacroHeading || !Number.isFinite(course.biomeExitMaxMacroProj)) return; const p = biomeMacroProj(course, me.x, me.z, me); if (p != null && p <= course.biomeExitMaxMacroProj - 12 && biomeDot(dir, course.biomeExitMacroHeading) < -0.01) { course.biomeExitDirLockedUntil = 0; course.biomeExitDirUntil = 0; } }
function dotCube(dir, cube, me) { return !!dir && !!cube && Number(dir.dx) * (Number(cube.position.x) - me.x) + Number(dir.dz) * (Number(cube.position.z) - me.z) > 0; }
function marchScore(me, dx, dz, course, prev, cube, bot, piglinDeep, now) { let s = 0; if (cube && dotCube({ dx, dz }, cube, me)) s -= 1000; for (const key of ["portalPos", "macroEscapeOrigin", "biomeExitMacroOrigin", "biomeExitOrigin"]) { const o = course?.[key]; if (!o || !Number.isFinite(Number(o.x)) || !Number.isFinite(Number(o.z))) continue; const d0 = Math.hypot(me.x - o.x, me.z - o.z); if (d0 < 12) continue; const d1 = Math.hypot(me.x + dx * 4 - o.x, me.z + dz * 4 - o.z); s += d1 > d0 + 0.5 ? 14 : d1 < d0 - 0.5 ? -14 : 0; } if (prev) { const a = BIOME_SLOT8.findIndex(([x, z]) => x === prev.dx && z === prev.dz), b = BIOME_SLOT8.findIndex(([x, z]) => x === dx && z === dz); if (a >= 0 && b >= 0) { if (dx * prev.dx + dz * prev.dz < -0.5) s -= 60; s -= Math.min(Math.abs(a - b), 8 - Math.abs(a - b)) * 2; } } if (bot && piglinDeep === true) { const ahead = piglinAheadKind(bot, me, dx, dz); if (ahead < 0) s -= 400; else if (ahead > 0) s += 8; if (sectorVisitedFresh(course, Number(me.x) + dx * 8, Number(me.z) + dz * 8, now)) s -= 12; } return s; } function blockBiomeTag(bot, x, y, z) { let b = null; try { b = blockAt(bot, Math.floor(Number(x)), Math.floor(Number(y)), Math.floor(Number(z))); } catch { b = null; } const raw = b?.biome; if (raw == null) return ""; if (typeof raw === "string") return normalizeName(raw); if (typeof raw === "number") return normalizeName(bot?.registry?.biomes?.[raw]?.name ?? bot?.registry?.biomes?.[String(raw)]?.name); if (typeof raw === "object") { if (raw.name) return normalizeName(raw.name); const id = raw.id ?? raw.type; if (Number.isFinite(Number(id))) return normalizeName(bot?.registry?.biomes?.[id]?.name ?? bot?.registry?.biomes?.[String(id)]?.name); } return ""; } function biomeKindCell(bot, x, y, z) { const nm = blockBiomeTag(bot, x, y, z); return isPiglinBiome(nm) ? 1 : isNonPiglinBiome(nm) ? -1 : 0; } function piglinAheadKind(bot, me, dx, dz) { let seen = 0; for (let k = 1; k <= 8; k++) { const x = Math.floor(Number(me.x) + dx * k), y = Math.floor(Number(me.y)), z = Math.floor(Number(me.z) + dz * k); const kind = biomeKindCell(bot, x, y, z) || biomeKindCell(bot, x, y + 1, z) || biomeKindCell(bot, x, y - 1, z); if (kind === -1) return -1; if (kind === 1) seen = 1; } return seen ? 1 : 0; } function adjCarveable(bot, me) { const x0 = Math.floor(Number(me.x)), y0 = Math.floor(Number(me.y)), z0 = Math.floor(Number(me.z)); return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => [0, 1].some((oy) => { const b = blockAt(bot, x0 + dx, y0 + oy, z0 + dz); return !!(b && b.boundingBox === "block" && FRONT_CARVE_RE.test(normalizeName(b.name))); })); } function openSafeDir(bot, me, dir) { const dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0); if ((!dx && !dz) || !dirSafe(bot, me, { dx, dz })) return false; const x0 = Math.floor(Number(me.x)), y0 = Math.floor(Number(me.y)), z0 = Math.floor(Number(me.z)); for (let k = 1; k <= 3; k++) for (const oy of [0, 1]) { const b = blockAt(bot, x0 + dx * k, y0 + oy, z0 + dz * k), nm = normalizeName(b?.name); if (nm && SCOUT_HAZARD_RE.test(nm)) return false; if (b && b.boundingBox === "block" && HARD_BLOCK_RE.test(nm)) return false; } return true; } function inheritPiglinEntryDir(bot, me, course, now) { const bans = course?.piglinMarchBans || {}; for (const d of [dirOf(course?._biomeExitLastDir), dirOf(course?.biomeExitMacroHeading), dirOf(course?.biomeExitDir)]) { if (!d || dirBanned(bans, `${d.dx},${d.dz}`, now) || !dirSafe(bot, me, d)) continue; if (piglinAheadKind(bot, me, d.dx, d.dz) < 0) continue; return { dx: d.dx, dz: d.dz }; } return null; }
function dirBanned(bans, k, now) { return bans instanceof Map ? Number(bans.get(k)) > now : Number(bans?.[k]) > now; }
const dirOf = (d) => d && (Math.sign(Number(d.dx) || 0) || Math.sign(Number(d.dz) || 0)) ? { dx: Math.sign(Number(d.dx) || 0), dz: Math.sign(Number(d.dz) || 0) } : null;
const HARD_BLOCK_RE = /^(bedrock|barrier|obsidian|crying_obsidian|ancient_debris|respawn_anchor|spawner|nether_brick|nether_bricks|cracked_nether_bricks|chiseled_nether_bricks|gilded_blackstone|iron_bars|chain)$/; const FRONT_CARVE_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|nether_quartz_ore|nether_gold_ore)$/;
function frontHardBlock(bot, me, dir) { const dx = Math.sign(Number(dir?.dx) || 0), dz = Math.sign(Number(dir?.dz) || 0); if (!dx && !dz) return false; const x = Math.floor(me.x) + dx, y = Math.floor(me.y), z = Math.floor(me.z) + dz; return [0, 1].some((oy) => { const b = blockAt(bot, x, y + oy, z); return !!(b && b.boundingBox === "block" && HARD_BLOCK_RE.test(normalizeName(b.name))); }); } function frontCarveable(bot, me, dir) { const fx = Math.sign(Number(dir?.dx) || 0), fz = Math.sign(Number(dir?.dz) || 0); if (!fx && !fz) return false; const x = Math.floor(me.x) + fx, y = Math.floor(me.y), z = Math.floor(me.z) + fz, hit = (b) => !!b && b.boundingBox === "block" && FRONT_CARVE_RE.test(normalizeName(b.name)); return hit(blockAt(bot, x, y, z)) || hit(blockAt(bot, x, y + 1, z)); } function bumpCarve(course, dc) { if (!course || typeof course !== "object" || (dc !== undefined && !(Number(dc?.dug) > 0))) return; const n = Number(course._directCarveStreak || 0); course._directCarveStreak = n + 1 >= 12 ? 0 : n + 1; if (dc && dc.acted && Number(dc.dug) > 0) delete course._noSafeCell; } function noSafeBump(bot, me, course, now) { if (!course || typeof course !== "object" || !me) return 0; const x = Math.floor(Number(me.x)), y = Math.floor(Number(me.y)), z = Math.floor(Number(me.z)); let rec = course._noSafeCell; if (!rec || !Number.isFinite(Number(rec.x)) || Math.abs(Number(rec.x) - x) > 1 || Math.abs(Number(rec.y) - y) > 1 || Math.abs(Number(rec.z) - z) > 1 || now - Number(rec.at || 0) > 30_000) rec = course._noSafeCell = { x, y, z, count: 0, at: now }; rec.count = Number(rec.count || 0) + 1; rec.x = x; rec.y = y; rec.z = z; rec.at = now; return rec.count; } function noCarveKey(me) { return `${Math.floor(Number(me.x))},${Math.floor(Number(me.y))},${Math.floor(Number(me.z))}`; } function noCarveBanned(course, me, now) { const m = course?._noCarveCells; if (!m || typeof m !== "object" || !me) return false; for (const k of Object.keys(m)) if (!(Number(m[k]) > now)) delete m[k]; return Number(m[noCarveKey(me)]) > now; } function banNoCarveCell(course, me, now) { if (!course || typeof course !== "object" || !me) return; const m = course._noCarveCells && typeof course._noCarveCells === "object" ? course._noCarveCells : (course._noCarveCells = {}); for (const k of Object.keys(m)) if (!(Number(m[k]) > now)) delete m[k]; const x = Math.floor(Number(me.x)), y = Math.floor(Number(me.y)), z = Math.floor(Number(me.z)); for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) m[`${x + ox},${y + oy},${z + oz}`] = now + 45_000; } function noteVerifiedCarve(ctx, dc) { if (!dc || !dc.acted || !(Number(dc.dug) > 0)) return; const pl = ctx?.planner; if (pl && typeof pl === "object") { if ("_migratedHolds" in pl) pl._migratedHolds = 0; if ("_migratedHoldAnchor" in pl) pl._migratedHoldAnchor = null; } } function breachDir(bot, me, course, label, prefDir, escNow, rearBounded, rearDrop) { const nonPiglin = label === "biome-exit" || !isPiglinBiome(detectNetherBiome(bot, me)), hintList = [dirOf(course?.biomeExitNearHint), dirOf(course?._farBiomeHint), dirOf(course?.biomeExitDir), dirOf(prefDir), label === "piglin" ? dirOf(course?.piglinMarchDir) : null].filter(Boolean), banned = (d) => (nonPiglin && biomeDirBanned(course, d, escNow)) || (label === "piglin" && Number(course?.piglinMarchBans?.[`${d.dx},${d.dz}`]) > escNow) || (rearBounded && rearDrop && biomeDot(d, course.biomeExitMacroHeading) < -0.01), hint = hintList.find((d) => !banned(d)) || null, ordered = [...hintList.filter((d) => !banned(d)), ...BIOME_SLOT8.map(([dx, dz]) => ({ dx, dz }))].filter((d) => !banned(d) && (!hint || biomeDot(d, hint) >= 0)), seen = new Set(); for (const d of ordered) { const dx = Math.sign(Number(d.dx) || 0), dz = Math.sign(Number(d.dz) || 0), k = `${dx},${dz}`; if ((!dx && !dz) || seen.has(k)) continue; seen.add(k); if (frontCarveable(bot, me, { dx, dz })) return { dx, dz }; } return null; }
function pickSafeMarchDir(bot, me, course, now, prev, cube, bans, piglinDeep) { const cubes = Array.isArray(cube) ? cube : cube ? [cube] : []; let best = null, bestScore = -Infinity; for (const [dx, dz] of BIOME_SLOT8) { if (dirBanned(bans, `${dx},${dz}`, now) || !dirSafe(bot, me, { dx, dz })) continue; if (cubes.some((c) => dotCube({ dx, dz }, c, me))) continue; const s = marchScore(me, dx, dz, course, prev, null, bot, piglinDeep === true, now); if (s > bestScore) { bestScore = s; best = { dx, dz }; } } return best; }
function piglinMarchDir(bot, me, course, now, inPiglin) { const bans = course.piglinMarchBans && typeof course.piglinMarchBans === "object" ? course.piglinMarchBans : (course.piglinMarchBans = {}); let cur = course.piglinMarchDir; if (cur && (dirBanned(bans, `${cur.dx},${cur.dz}`, now) || (inPiglin === true && piglinAheadKind(bot, me, cur.dx, cur.dz) < 0))) cur = course.piglinMarchDir = null; if (!cur) { if (inPiglin === true) cur = inheritPiglinEntryDir(bot, me, course, now); if (!cur) cur = pickSafeMarchDir(bot, me, course, now, course._piglinMarchPrevDir || null, null, bans, inPiglin === true); if (cur) course.piglinMarchDir = { dx: cur.dx, dz: cur.dz }; } return cur; }
function banPiglinMarchDir(course, dir, now) { if (!course || typeof course !== "object" || !dir) return; const bans = course.piglinMarchBans && typeof course.piglinMarchBans === "object" ? course.piglinMarchBans : (course.piglinMarchBans = {}); const dx = Math.sign(Number(dir.dx) || 0), dz = Math.sign(Number(dir.dz) || 0); bans[`${dx},${dz}`] = now + 180_000; course._piglinMarchPrevDir = { dx, dz }; course.piglinMarchDir = null; course.piglinMarchFails = 0; }
function yieldBreak(course, bot, ys) { const hp = Number.isFinite(Number(bot?.health)) ? Number(bot.health) : 20; if (!ys.active) { course.combatYieldStreak = 0; course._lastYieldHp = hp; return false; } const prev = typeof course._lastYieldHp === "number" && Number.isFinite(course._lastYieldHp) ? course._lastYieldHp : hp; if (ys.blocking || ys.visibleCombat || ys.combat) { course.combatYieldStreak = 0; course._lastYieldHp = hp; return false; } if (hp < prev) { course.combatYieldStreak = 0; course._lastYieldHp = hp; return false; } const streak = Number(course.combatYieldStreak || 0) + 1; course.combatYieldStreak = streak; course._lastYieldHp = hp; return streak >= 2 && !ys.visibleCombat && ys.deadzone; }
function biomeRecentHit(course, me, now) { const list = (Array.isArray(course.biomeMarchRecentCells) ? course.biomeMarchRecentCells : []).filter((e) => e && now - Number(e.at || 0) <= 90_000); course.biomeMarchRecentCells = list; const k = `${Math.floor(me.x / 2)},${Math.floor(me.z / 2)}`, prev = list[list.length - 1]; return { list, k, oscillating: !!prev && prev.k !== k && list.some((e) => e.k === k) && course._biomeMarchLastOk === true }; }
function biomeMarchTick(course, me, dir, now) {
  if (!course || !me || !dir) return { oscillating: false }; const dx = Math.sign(Number(dir.dx) || 0), dz = Math.sign(Number(dir.dz) || 0); if (!dx && !dz) return { oscillating: false };
  const origin = course.biomeExitOrigin && Number.isFinite(Number(course.biomeExitOrigin.x)) ? course.biomeExitOrigin : (course.biomeExitOrigin = { x: me.x, y: me.y, z: me.z }), originKey = `${origin.x},${origin.z}`; if (course.biomeMarchOriginKey !== undefined && course.biomeMarchOriginKey !== originKey) Object.assign(course, { biomeMarchBestProj: null, biomeMarchNoProgressTicks: 0, biomeMarchCarveStalls: 0, biomeMarchStuckAtProgress: 0, biomeMarchRecentCells: [], _biomeMarchAt: 0, _biomeMarchLastOk: undefined }); course.biomeMarchOriginKey = originKey; const proj = ((me.x - Number(origin.x)) * dx + (me.z - Number(origin.z)) * dz) / Math.hypot(dx, dz), stale = Number(course._biomeMarchAt || 0) > 0 && now - Number(course._biomeMarchAt) > 90_000, best = course.biomeMarchBestProj;
  if (stale || best == null) { course.biomeMarchBestProj = proj; course.biomeMarchNoProgressTicks = 0; course.biomeMarchCarveStalls = 0; course.biomeMarchStuckAtProgress = Number(course.stuck || 0); course.biomeMarchRecentCells = []; }
  else if (proj >= Number(best) + 1.5) { course.biomeMarchBestProj = proj; course.biomeMarchNoProgressTicks = 0; course.biomeMarchCarveStalls = 0; course.biomeMarchStuckAtProgress = Number(course.stuck || 0); if (!course.biomeExitMacroHeading || biomeDot(course.biomeExitDir || dir, course.biomeExitMacroHeading) >= -0.01) course.biomeExitDirLockedUntil = Math.max(Number(course.biomeExitDirLockedUntil || 0), now + 90_000); }
  else course.biomeMarchNoProgressTicks = Number(course.biomeMarchNoProgressTicks || 0) + 1;
  course._biomeMarchAt = now; const rec = biomeRecentHit(course, me, now); rec.list.push({ k: rec.k, at: now }); course.biomeMarchRecentCells = rec.list.slice(-8);
  return { proj, oscillating: rec.oscillating };
}
function biomeBfsAlt(cells, bot, me, slot, prefDir, course, now, bfsDeadline = Number(now) + 40, scanDeadline = Date.now() + 38) {
  let best = null, bestProj = -Infinity, bestD = -Infinity; const dx = Math.sign(Number(prefDir?.dx) || 0), dz = Math.sign(Number(prefDir?.dz) || 0), selfK = `${Math.floor(me.x / 2)},${Math.floor(me.z / 2)}`, recent = new Set((Array.isArray(course?.biomeMarchRecentCells) ? course.biomeMarchRecentCells : []).filter((e) => e && now - Number(e.at || 0) <= 90_000).map((e) => e.k).filter((k) => k !== selfK));
  for (const c of cells || []) { if (Date.now() >= bfsDeadline || Date.now() >= scanDeadline) break; const cx = c.x + 0.5, cz = c.z + 0.5, ddx = cx - me.x, ddz = cz - me.z, d = Math.hypot(ddx, ddz), dProj = biomeDProj(cx, cz, me, prefDir);
    if (d < 2.5 || ((Math.round(Math.atan2(ddz, ddx) * 4 / Math.PI) + 8) % 8) !== slot || dProj < 1.5 || !biomeTargetOk(course, cx, cz, me)) continue;
    if (recent.has(`${Math.floor(c.x / 2)},${Math.floor(c.z / 2)}`)) continue;
    if (Number(course?.zeroMoveBans?.[`${c.x},${c.y},${c.z}`]) > now || Number(course?.timeoutCellBans?.[`${c.x},${c.y},${c.z}`]) > now) continue;
    if (!cellLoaded(bot, c) || lowDescentForbidden(bot, me, c) || isSpireCell(bot, { x: cx, y: c.y, z: cz }, false) || !standableAt(bot, { x: cx, y: c.y, z: cz })) continue;
    if (scoutCliffColumn(bot, c.x, c.y, c.z) || abyssExposure(bot, { nx: c.x, ny: c.y, nz: c.z, dx, dz }).abyssExposure > 1) continue;
    if (!best || dProj > bestProj || (dProj === bestProj && d > bestD)) { bestProj = dProj; bestD = d; best = { x: cx, y: c.y, z: cz }; } }
  return best;
}
async function scoutGoto(bot, ctx, target, timeoutMs, locked = false, opts = {}) {
  const options = locked && typeof locked === "object" ? locked : (opts && typeof opts === "object" ? opts : {}); const lock = locked === true || options.locked === true;
  const gb = ctx?.gotoBudget, spent = Number(gb?.count ?? gb?.used ?? 0), limit = gb ? Math.min(2, Number(gb?.max ?? 2)) : 2;
  if (gb && spent >= limit) return { ok: false, message: "goto budget spent" };
  if (!isChunkLoadedAt(bot, target.x, target.y, target.z) || !isChunkLoadedAt(bot, target.x, target.y - 1, target.z)) return { ok: false, message: "unloaded target" };
  const mv = bot?.pathfinder?.movements, prevCanDig = mv?.canDig, prevLock = bot._cliffSneakLock;
  if (gb) gb.count = spent + 1;
  if (lock) bot._cliffSneakLock = true; if (mv) mv.canDig = false;
  const me = posOf(bot?.entity?.position);
  const d3 = me ? Math.hypot(Number(target.x) - me.x, Number(target.y) - me.y, Number(target.z) - me.z) : Infinity;
  const askRange = Number(options?.range);
  const range = Number.isFinite(askRange) ? askRange : d3 < 3.5 ? Math.min(1.2, Math.max(0.8, d3 - 1.5)) : 3;
  try { return await controlled(ctx.control, ctx.token, () => executeAction(bot, { type: "goto", x: target.x, y: target.y, z: target.z, range, timeoutMs, allowWet: false }, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || err }))); } finally {
    if (mv && prevCanDig !== undefined) mv.canDig = prevCanDig;
    if (lock) { bot._cliffSneakLock = prevLock; if (prevLock !== true) bot.setControlState?.("sneak", false); }
  }
}
function safeDryCell(bot, c, deadline = Infinity) {
  const cx = c.x + 0.5, cz = c.z + 0.5, p = { x: cx, y: c.y, z: cz }; if (Date.now() >= deadline) return false;
  if (Date.now() >= deadline || !cellLoaded(bot, c) || !standableAt(bot, p) || lowDescentForbidden(bot, p, c) || isSpireCell(bot, p, false) || scoutCliffColumn(bot, c.x, c.y, c.z)) return false;
  for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { if (Date.now() >= deadline) return false; for (const oy of [0, 1]) {
    if (Date.now() >= deadline) return false; const b = blockAt(bot, c.x + ax, c.y + oy, c.z + az);
    if (b && SCOUT_HAZARD_RE.test(normalizeName(b.name))) return false;
  } }
  return true; }
async function biomeDryEscape(bot, ctx, course, me, now, label = "biome-exit") {
  const deadline = Date.now() + 40, gb0 = ctx?.gotoBudget, gb = gb0 || { count: 0, max: 2 }, spent = Number(gb.count ?? gb.used ?? 0), cap = Math.min(2, Number(gb.max ?? 2)); if (spent >= cap) return blocked(`${label} dry escape budget spent`, { phase: label, reason: "biome-exit-dry-escape" });
  const curMe = posOf(bot?.entity?.position) || me, bfs = scoutBfsReachable(bot, curMe, null, 256, false, deadline);
  const cands = (bfs.cells || []).map((c) => ({ c, d: Math.hypot(c.x + 0.5 - curMe.x, c.z + 0.5 - curMe.z) })).filter((e) => e.d >= 3).sort((a, b) => a.d - b.d);
  for (const e of cands) { if (Date.now() >= deadline) break; if (Number(gb.count ?? gb.used ?? 0) >= cap) break; if (!safeDryCell(bot, e.c, deadline)) continue;
    const target = { x: e.c.x + 0.5, y: e.c.y, z: e.c.z + 0.5 }, res = await scoutGoto(bot, gb0 ? ctx : { ...ctx, gotoBudget: gb }, target, 2500, false);
    if (res?.ok) { const tp = posOf(bot?.entity?.position) || target; course._bridgeCluster = null; noteVisitedSector(course, tp, Date.now()); noteSafeTrail(bot, course, tp, Date.now(), Date.now() + 38); return acted(`${label} dry escape ${Math.round(e.d)}m`, { phase: label, reason: "biome-exit-dry-escape" }); }
  }
  return blocked(`${label} dry escape unavailable`, { phase: label, reason: "biome-exit-dry-escape" });
}
function biomeActiveBans(course, now) { const bans = course?.biomeExitBannedDirs; if (!(bans instanceof Map)) return 0; let n = 0; for (const u of bans.values()) if (Number(u) > now) n += 1; return n; }
function biomeDirBanned(course, d, now) { if (!d) return false; const bans = course?.biomeExitBannedDirs; if (!(bans instanceof Map)) return false; return Number(bans.get(`${Math.sign(Number(d.dx) || 0)},${Math.sign(Number(d.dz) || 0)}`)) > now; }
async function noBiomeDirStep(bot, ctx, course, me, now, label) { if (biomeActiveBans(course, now) >= 8) return blocked(`${label} biome-exit-all-banned`, { phase: label, reason: "biome-exit-all-banned" }); return await biomeDryEscape(bot, ctx, course, me, now, label); } async function biomeSpireEscape(bot, ctx, course, me, now, label) { const cause = course?._biomeExitBanCause; if (cause !== "bridge" && cause !== "hazard") return null; const curMe = posOf(bot?.entity?.position) || me, old = course._bridgeCluster, keep = !!old && Math.hypot(curMe.x - Number(old.x), curMe.z - Number(old.z)) <= 6 && now - Number(old.at || 0) <= 60_000, cl = keep ? old : (course._bridgeCluster = { x: curMe.x, z: curMe.z, count: 0, at: now }); cl.count = Number(cl.count || 0) + 1; cl.at = now; if (cl.count < 2 || biomeActiveBans(course, now) >= 8) return null; const res = await biomeDryEscape(bot, ctx, course, curMe, now, label); if (res?.status === "acted") { course._bridgeCluster = null; course.pfTimeoutStreak = []; return acted(`${label} spire escape`, { phase: label, reason: "biome-exit-spire-escape", acted: true }); } return null; }
function noteBiomeDetour(course, now, dx, dz) { const meta = course?.biomeExitBanMeta, md = course?.biomeExitMacroHeading, bans = course?.biomeExitBannedDirs; if (!meta || typeof meta.get !== "function" || !md || !(bans instanceof Map)) return; const key = `${Math.sign(Number(md.dx) || 0)},${Math.sign(Number(md.dz) || 0)}`, m = meta.get(key); if (!m || (m.cause !== "hazard" && m.cause !== "bridge") || !(Number(bans.get(key)) > now)) return; if (dx == null || dz == null) return; const ml = Math.hypot(Number(md.dx), Number(md.dz)) || 1, dl = Math.hypot(Number(dx), Number(dz)); if (!(dl > 0.25) || (Number(dx) * Number(md.dx) + Number(dz) * Number(md.dz)) / (dl * ml) < -0.01) return; course.biomeExitDetourActiveUntil = now + 20_000; }
/** Bounded deterministic scout move used when a piglin/blaze scan is empty. */
export async function scoutStep(bot, ctx, { key = "_plannerScoutCourse", label = "target", radius = 18, timeoutMs = 7000, forcedRelocate = false, snapshot = null, preferredDir = null } = {}) {
  const state = ctx.state || {}, me = posOf(bot?.entity?.position), inNether = isNetherDimension(bot), goldScout = inNether && label === "gold";
  if (!me) return blocked(`no position for ${label} scouting`, { reason: "no-position" });
  const forced = forcedRelocate === true || (label === "gold" && (state._forceTunnelRelocate === true || state.memory?._forceTunnelRelocate === true));
  const clearForce = () => { if (forced || state._forceTunnelRelocate === true) { state._forceTunnelRelocate = false; if (state.memory && typeof state.memory === "object") state.memory._forceTunnelRelocate = false; } };
  const course = state[key] && typeof state[key] === "object" ? state[key] : (state[key] = { slot: 0, ring: 0 }); if (!course.portalPos && state?.portalPos) course.portalPos = state.portalPos;
  if (goldScout && !ctx.gotoBudget) ctx = { ...ctx, gotoBudget: { count: 0, max: 2 } };
  const { stalled, slotOf, banned, angle: heading } = goldRoute.scoutBearings(bot, course, me, goldScout);
  let angle = heading; const escNow = Date.now(); if (forced) recordMacroStall(course, me, "forced", escNow); noteSafeTrail(bot, course, me, escNow, Date.now() + 38); const macroFails = macroStallFails(course, escNow), exposedNow = isOpenCavernExposed(bot, me); if (course && typeof course === "object") course._biomeExitMe = me;
  const raceLabel = label === "biome-exit" || label === "piglin"; let prefDir = preferredDir || (label === "biome-exit" ? course.biomeExitDir : null), rotateTriggered = false; const yState = raceLabel || goldScout ? combatYieldState(bot) : null, yBreak = yState ? yieldBreak(course, bot, yState) : false; let openAirWalk = false, inPiglinBiome = false; const _scoutBiomeTag = raceLabel && inNether ? (blockBiomeTag(bot, Math.floor(me.x), Math.floor(me.y), Math.floor(me.z)) || detectNetherBiome(bot, me)) : ""; if (raceLabel && inNether && course && typeof course === "object" && _scoutBiomeTag && (isPiglinBiome(_scoutBiomeTag) || isNonPiglinBiome(_scoutBiomeTag))) { const _prevScoutBiome = course._lastScoutBiome; if (isPiglinBiome(_scoutBiomeTag) && _prevScoutBiome && isNonPiglinBiome(_prevScoutBiome)) { course._directCarveStreak = 0; course.pfTimeoutStreak = []; course._piglinBiomeEntered = true; course._piglinBiomeEnteredAt = escNow; const _curP = dirOf(course.piglinMarchDir); if (!_curP || dirBanned(course.piglinMarchBans, `${_curP.dx},${_curP.dz}`, escNow) || piglinAheadKind(bot, me, _curP.dx, _curP.dz) < 0) { const _inhDir = inheritPiglinEntryDir(bot, me, course, escNow) || pickSafeMarchDir(bot, me, course, escNow, _curP, null, course.piglinMarchBans || {}, true); if (_inhDir) course.piglinMarchDir = _inhDir; else if (_curP) course.piglinMarchDir = null; } } else if (isNonPiglinBiome(_scoutBiomeTag) && _prevScoutBiome && isPiglinBiome(_prevScoutBiome)) course._piglinBiomeEntered = false; course._lastScoutBiome = _scoutBiomeTag; } if (label === "piglin" && inNether && course && typeof course === "object") inPiglinBiome = isPiglinBiome(_scoutBiomeTag) ? true : isNonPiglinBiome(_scoutBiomeTag) ? false : isPiglinBiome(detectNetherBiome(bot, me)); if (course && typeof course === "object" && ((_scoutBiomeTag && isPiglinBiome(_scoutBiomeTag)) || inPiglinBiome === true)) course._lastPiglinBiomePos = { x: me.x, y: me.y, z: me.z, at: escNow };
  if (label === "biome-exit" && prefDir && biomeDirBanned(course, prefDir, escNow)) { const kept = course.biomeExitDir && !biomeDirBanned(course, course.biomeExitDir, escNow) ? course.biomeExitDir : null; if (!kept) course.biomeExitDir = null; prefDir = kept; } if (label === "biome-exit") course._biomeExitLogFn = ctx.log;
  const deadCubes = yState?.deadzoneCubes?.length ? yState.deadzoneCubes : yState?.cube ? [yState.cube] : [];
  if (raceLabel && yState?.active && !yBreak) { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); }
  if (label === "biome-exit" && course.biomeExitMacroHeading && Number.isFinite(Number(course.biomeExitMaxMacroProj))) { const md0 = course.biomeExitMacroHeading, o0 = course.biomeExitMacroOrigin || me, ml0 = Math.hypot(md0.dx, md0.dz) || 1, cx0 = ((me.x - o0.x) * md0.dx + (me.z - o0.z) * md0.dz) / ml0, rd0 = prefDir || course.biomeExitDir, rl0 = rd0 ? (Math.hypot(rd0.dx, rd0.dz) || 1) : 1; if (rd0 && (rd0.dx * md0.dx + rd0.dz * md0.dz) / (rl0 * ml0) < -0.01 && cx0 <= Number(course.biomeExitMaxMacroProj) - 12) { course.biomeExitDirLockedUntil = 0; course.biomeExitDir = null; prefDir = null; } }
  if (label === "biome-exit" && course.biomeExitDir && Number(course.biomeExitDirLockedUntil || 0) > escNow) { const sw = refreshBiomeExitHints(bot, course, escNow, { ctx, log: ctx.log, now: escNow }); if (sw) prefDir = sw; else if (!course.biomeExitDir) prefDir = null; }
  if (label === "biome-exit" && prefDir) angle = Math.atan2(Number(prefDir.dz), Number(prefDir.dx)); let biomePref = label === "biome-exit" && !!prefDir, march = biomePref ? biomeMarchTick(course, me, prefDir, escNow) : null;
  if (label === "biome-exit" && !prefDir && !course.biomeExitDir) { ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, me), { log: ctx.log, now: escNow }); prefDir = course.biomeExitDir; biomePref = !!prefDir; if (prefDir) { angle = Math.atan2(Number(prefDir.dz), Number(prefDir.dx)); march = biomeMarchTick(course, me, prefDir, escNow); } if (!prefDir) return await noBiomeDirStep(bot, ctx, course, me, escNow, label); }
  if (biomePref && (Number(course.biomeMarchNoProgressTicks || 0) >= 6 || Number(course.biomeMarchCarveStalls || 0) >= 4)) { course._biomeExitBanCause = Number(course.biomeMarchNoProgressTicks || 0) >= 6 ? "noProg" : "carveStalls"; banBiomeExitDir(course, prefDir, escNow);ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, me), { log: ctx.log, now: escNow }); prefDir = course.biomeExitDir; biomePref = !!prefDir; if (prefDir) { angle = Math.atan2(Number(prefDir.dz), Number(prefDir.dx)); rotateTriggered = true; } else if (label === "biome-exit") return await noBiomeDirStep(bot, ctx, course, me, escNow, label); }
  if (label === "biome-exit" && prefDir) course._biomeExitLastDir = { dx: Math.sign(Number(prefDir.dx) || 0), dz: Math.sign(Number(prefDir.dz) || 0) }; const racePf = raceLabel ? (course.pfTimeoutStreak = (Array.isArray(course.pfTimeoutStreak) ? course.pfTimeoutStreak : []).filter((t) => escNow - Number(t) <= 3e4)).length : 0;
  const cavernEscape = macroFails >= 4 || (exposedNow && (goldRoute.isShelfStalled(course, escNow) || macroFails >= 2));
  const biomeEscalate = biomePref && !(racePf >= 2 || macroFails >= 4);
  let escapeActive = cavernEscape || (raceLabel && racePf >= 2 && exposedNow); if (escapeActive) { banOpenCavernEscalation(bot, me, course, escNow); const escSlot = goldRoute.nextUnbannedBearing(course, course.bearing ?? course.slot ?? 0, escNow); if (escSlot != null) angle = (escSlot % 8) * Math.PI / 4; }
  if (goldScout) {
    let held = directCarveHeld(bot, course, escNow); if (held && Number(held.stalls || 0) >= 4) { (course.goldTunnelBans ||= {})[directCarveKey(held)] = escNow + 180_000; course.committedGoldTarget = null; clearForce(); return blocked(`gold target stalled banned`, { phase: label, reason: "gold-stall-ban" }); } if (held && (goldRoute.behindOrigin(held, me, course.macroEscapeOrigin) || goldRoute.behindOrigin(held, me, course.portalPos))) { course.committedGoldTarget = null; held = null; } if (!course.committedGoldTarget) { goldRoute.pickTunnelGoldTarget(bot, ctx, escNow, course); held = directCarveHeld(bot, course, escNow); if (held && !(typeof bot?.setControlState === "function" && directCarveBore(bot, me, state, held, course) && directCarveReady(bot, state, course, held))) { if (directCarveCliffed(bot, me, state, held, course)) { (course.goldTunnelBans ||= {})[directCarveKey(held)] = escNow + 180_000; course.committedGoldTarget = null; clearForce(); return blocked(`gold target over cliff banned`, { phase: label, reason: "gold-cliff" }); } delete course.committedGoldTarget; held = null; } }
    const boreEligible = !!held && typeof bot?.setControlState === "function", bore = boreEligible ? directCarveBore(bot, me, state, held, course) : null; if (held) noteGoldCommit(bot, course, held, bore ? "direct" : stalled || course.tunnelActive === true ? "tunnel" : "scout", { log: ctx.log, now: escNow, me }); if (boreEligible && !bore && directCarveCliffed(bot, me, state, held, course)) { (course.goldTunnelBans ||= {})[directCarveKey(held)] = escNow + 180_000; course.committedGoldTarget = null; clearForce(); return blocked(`gold target over cliff banned`, { phase: label, reason: "gold-cliff" }); }
    if (bore) {
      const dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { target: held, mode: "gold", ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow }));
      if (dc.acted) { const tp = posOf(bot?.entity?.position) || me; noteVisitedSector(course, tp, escNow); noteSafeTrail(bot, course, tp, escNow, Date.now() + 38); trackCommittedProgress(course, directCarveKey(held), dist(tp, held), escNow); noteVerifiedCarve(ctx, dc); course.pfTimeoutStreak = []; if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } clearForce(); return acted(`direct carve gold bore ${dc.dug} block(s) mode=gold`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); }
      if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`gold combat-yield`, { phase: label, reason: "combat-yield" }); } if (dc.reason !== "direct-carve-no-pick" && dc.reason !== "direct-carve-held") { clearForce(); return blocked(`gold direct bore stalled: ${dc.reason}`, { phase: label, reason: "direct-carve", carved: dc.dug }); }
    }
    const pf = Array.isArray(course.pfTimeoutStreak) ? course.pfTimeoutStreak.filter((t) => escNow - Number(t) <= 30_000) : []; course.pfTimeoutStreak = pf;
    if (!exposedNow && pf.length >= 2) { const dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { target: held, mode: "stall", ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow })); if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`gold combat-yield`, { phase: label, reason: "combat-yield" }); } if (dc.acted) { const tp = posOf(bot?.entity?.position) || me; noteVisitedSector(course, tp, escNow); noteSafeTrail(bot, course, tp, escNow, Date.now() + 38); noteVerifiedCarve(ctx, dc); course.pfTimeoutStreak = []; if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } clearForce(); return acted(`direct carve after route timeouts ${dc.dug} block(s)`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); } }
  }
  if (raceLabel && !(yState?.active && !yBreak)) { const nonPiglinG = label === "biome-exit" || isNonPiglinBiome(detectNetherBiome(bot, me)); let gDir = prefDir || (nonPiglinG ? course.biomeExitDir : null); if (nonPiglinG && label !== "biome-exit" && gDir && biomeDirBanned(course, gDir, escNow)) gDir = (ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, me), { log: ctx.log, now: escNow }), course.biomeExitDir && !biomeDirBanned(course, course.biomeExitDir, escNow) ? course.biomeExitDir : null);
    if (!gDir && !nonPiglinG) gDir = piglinMarchDir(bot, me, course, escNow, inPiglinBiome === true); if (label === "piglin" && inPiglinBiome === true && gDir) { const _md = { dx: Math.sign(Number(gDir.dx) || 0), dz: Math.sign(Number(gDir.dz) || 0) }; if (_md.dx || _md.dz) { course.piglinMarchDir = _md; angle = Math.atan2(_md.dz, _md.dx); } }
    if (gDir && frontHardBlock(bot, me, gDir)) { if (nonPiglinG) { course._biomeExitBanCause = "hard-block"; banBiomeExitDir(course, gDir, escNow); ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, me), { log: ctx.log, now: escNow }); } else { banPiglinMarchDir(course, gDir, escNow); const next = pickSafeMarchDir(bot, me, course, escNow, gDir, null, course.piglinMarchBans, inPiglinBiome === true); if (next) course.piglinMarchDir = { ...next }; }
      course.pfTimeoutStreak = []; clearForce(); return blocked(`${label} hard-block`, { phase: label, reason: nonPiglinG ? "biome-exit-dir-ban" : "piglin-carve-fail" }); } }
  const carveStreak = Number(course?._directCarveStreak || 0), carveKeep = carveStreak > 0 && carveStreak < 12, nonPiglinF = label === "biome-exit" || !isPiglinBiome(detectNetherBiome(bot, me)), biomeFront = nonPiglinF ? ([dirOf(prefDir), dirOf(course.biomeExitNearHint), dirOf(course.biomeExitDir)].find((d) => d && !biomeDirBanned(course, d, escNow)) || null) : null, piglinFront = label === "piglin" ? ((course.piglinMarchDir && !dirBanned(course.piglinMarchBans, `${Math.sign(Number(course.piglinMarchDir.dx) || 0)},${Math.sign(Number(course.piglinMarchDir.dz) || 0)}`, escNow) ? course.piglinMarchDir : null) || (carveKeep || state._forceTunnelRelocate === true ? pickSafeMarchDir(bot, me, course, escNow, course._piglinMarchPrevDir || null, null, course.piglinMarchBans || {}, inPiglinBiome === true) : null)) : null, frontDir = nonPiglinF ? (biomeFront || piglinFront) : (prefDir || (label === "biome-exit" ? course.biomeExitDir : piglinFront)), noCarve = noCarveBanned(course, me, escNow), forceCarve = !noCarve && raceLabel && state._forceTunnelRelocate === true && frontCarveable(bot, me, frontDir); if (noCarve) openAirWalk = true; if (raceLabel && (racePf >= 2 || macroFails >= 4 || carveKeep || forceCarve) && !noCarve) {
    if (yState?.active && !yBreak) { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); }
    const normalTrigger = racePf >= 2 || macroFails >= 4, frontOk = !carveKeep || forceCarve || frontCarveable(bot, me, frontDir), carveGo = (normalTrigger && (!exposedNow || forceCarve)) || forceCarve || (carveKeep && frontOk); if (carveKeep && !frontOk && !normalTrigger) course._directCarveStreak = 0; if (carveGo) {
      const nonPiglin = label === "biome-exit" || isNonPiglinBiome(detectNetherBiome(bot, me)), mode = nonPiglin ? "biome" : "piglin";
      let runDir = nonPiglin ? null : prefDir;
      if (nonPiglin) { if (prefDir && biomeDirBanned(course, prefDir, escNow)) prefDir = null; if (prefDir && !course.biomeExitDir) course.biomeExitDir = { ...prefDir }; runDir = prefDir || [dirOf(course.biomeExitNearHint), dirOf(course.biomeExitDir)].find((d) => d && !biomeDirBanned(course, d, escNow)) || null; }
      if (nonPiglin && !runDir) { ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, me), { log: ctx.log, now: escNow }); runDir = course.biomeExitDir && !biomeDirBanned(course, course.biomeExitDir, escNow) ? course.biomeExitDir : null; if (!runDir) return await noBiomeDirStep(bot, ctx, course, me, escNow, label); }
      if (!nonPiglin) { if (prefDir) course.piglinMarchDir = { dx: Math.sign(Number(prefDir.dx) || 0), dz: Math.sign(Number(prefDir.dz) || 0) }; runDir = prefDir ? course.piglinMarchDir : piglinMarchDir(bot, me, course, escNow, inPiglinBiome === true); }
      if (yBreak) { const old = runDir || (nonPiglin ? course.biomeExitDir : course.piglinMarchDir); if (old && deadCubes.some((c) => dotCube(old, c, me))) { if (nonPiglin) course._biomeExitBanCause = "deadzone"; if (nonPiglin) banBiomeExitDir(course, old, escNow); else banPiglinMarchDir(course, old, escNow); } const away = pickSafeMarchDir(bot, me, course, escNow, old || null, deadCubes, nonPiglin ? course.biomeExitBannedDirs : course.piglinMarchBans, nonPiglin ? false : inPiglinBiome === true); if (away) { if (nonPiglin) { course.biomeExitDir = { ...away }; course.biomeExitDirLockedUntil = escNow + 90_000; runDir = course.biomeExitDir; } else { course.piglinMarchDir = { ...away }; course.piglinMarchFails = 0; runDir = course.piglinMarchDir; } } if (!runDir || deadCubes.some((c) => dotCube(runDir, c, me))) { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); } prefDir = runDir; }
      const dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { mode, preferredDir: runDir, ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow, me, climbPiglin: mode === "piglin" && inPiglinBiome === true && Math.floor(Number(me.y)) < 64 && !exposedNow }));
      if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); }
      if (dc.acted) { bumpCarve(course, dc); noteVerifiedCarve(ctx, dc); const curMe = posOf(bot?.entity?.position) || me, tp = curMe; noteBiomeDetour(course, escNow, curMe.x - me.x, curMe.z - me.z); biomeRearLockClear(course, curMe, course.biomeExitDir); course._biomeExitMe = curMe; noteVisitedSector(course, tp, escNow); noteSafeTrail(bot, course, tp, escNow, Date.now() + 38); course.pfTimeoutStreak = []; if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } if (label === "biome-exit") { course._biomeExitMode = "carve"; if (!rotateTriggered) course.biomeMarchCarveStalls = Number(course.biomeMarchCarveStalls || 0) + 1; const bridge = !!runDir && !dirAligned(dc.dir, runDir); if (bridge || course.biomeMarchCarveStalls >= 4 || Number(course.biomeMarchNoProgressTicks || 0) >= 6) { course._biomeExitBanCause = bridge ? "bridge" : course.biomeMarchCarveStalls >= 4 ? "carveStalls" : "noProg"; banBiomeExitDir(course, runDir, escNow); const spire = await biomeSpireEscape(bot, ctx, course, curMe, escNow, label); if (spire) return spire; ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, curMe), { log: ctx.log, now: escNow }); } } if (!nonPiglin) { course.piglinMarchFails = 0; if (runDir) course.piglinMarchDir = { dx: Math.sign(Number(runDir.dx) || 0), dz: Math.sign(Number(runDir.dz) || 0) }; } clearForce(); return acted(`direct carve ${label} ${dc.dug} block(s)`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); }
      if (nonPiglin && runDir) { course._directCarveStreak = 0; const _airFall = dc.reason === "direct-carve-no-safe-dir" && macroFails >= 4 && !exposedNow && !forceCarve && !adjCarveable(bot, me) && openSafeDir(bot, me, runDir); if (_airFall) { openAirWalk = true; clearForce(); } else { const _ns = dc.reason === "direct-carve-no-safe-dir" ? noSafeBump(bot, me, course, escNow) : 0, _rep = _ns >= 2; if (_rep) { banNoCarveCell(course, me, escNow); delete course._noSafeCell; clearForce(); openAirWalk = true; } else { const curMe = posOf(bot?.entity?.position) || me; course._biomeExitMe = curMe; course._biomeExitMode = "carve-fail"; logBiomeExit(ctx, course, detectNetherBiome(bot, curMe), runDir, curMe, escNow, { log: ctx.log, mode: "carve-fail" }); if (!rotateTriggered) course.biomeMarchCarveStalls = Number(course.biomeMarchCarveStalls || 0) + 1; const soft = dc.reason === "direct-carve-dig", hard = !soft || course.biomeMarchCarveStalls >= 4 || Number(course.biomeMarchNoProgressTicks || 0) >= 6; if (hard) { course._biomeExitBanCause = dc.reason === "hard-block" ? "hard-block" : dc.reason === "direct-carve-no-pick" ? "no-pick" : soft ? (course.biomeMarchCarveStalls >= 4 ? "carveStalls" : "noProg") : "hazard"; banBiomeExitDir(course, runDir, escNow); const spire = await biomeSpireEscape(bot, ctx, course, curMe, escNow, label); if (spire) return spire; ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, curMe), { log: ctx.log, now: escNow }); course.pfTimeoutStreak = []; } clearForce(); return blocked(`${label} carve failed: ${dc.reason || "no-safe-dir"}`, { phase: label, reason: hard ? "biome-exit-dir-ban" : "biome-exit-carve-fail" }); } } }
      if (!nonPiglin) { course._directCarveStreak = 0; const _airFall = dc.reason === "direct-carve-no-safe-dir" && macroFails >= 4 && !exposedNow && !forceCarve && !adjCarveable(bot, me) && openSafeDir(bot, me, runDir); if (_airFall) { openAirWalk = true; course.piglinMarchFails = 0; clearForce(); } else { const _ns = dc.reason === "direct-carve-no-safe-dir" ? noSafeBump(bot, me, course, escNow) : 0, _rep = _ns >= 2; if (_rep) { banNoCarveCell(course, me, escNow); delete course._noSafeCell; clearForce(); openAirWalk = true; } else { const hard = dc.reason === "hard-block" || dc.reason === "direct-carve-no-safe-dir" || dc.reason === "direct-carve-held" || (course.piglinMarchFails = Number(course.piglinMarchFails || 0) + 1) >= 4; if (hard && runDir) { banPiglinMarchDir(course, runDir, escNow); const next = pickSafeMarchDir(bot, me, course, escNow, runDir, null, course.piglinMarchBans, inPiglinBiome === true); if (next) course.piglinMarchDir = { ...next }; } clearForce(); return blocked(`${label} carve failed: ${dc.reason || "no-safe-dir"}`, { phase: label, reason: "piglin-carve-fail" }); } } }
    }
  }
  const allBanned = goldRoute.countActiveBearingBans(course, escNow) >= 8, bannedNow = (slot) => goldScout ? banned(slot) : Number(course.scoutBearingBans?.[slot]) > escNow, slotBanned = (slot) => !allBanned && bannedNow(slot);
  const portalKnown = knownPortalTarget(bot, state, snapshot || ctx.snapshot);
  if (portalKnown) course.portalPos = { x: portalKnown.x, y: portalKnown.y, z: portalKnown.z };
  const portal = label === "gold" ? portalKnown : null;
  if (label === "gold" && portal && Math.hypot(me.x - portal.x, me.z - portal.z) < 24 && (forced || Number(course.stuck) >= 1)) angle = Math.atan2(me.z - portal.z, me.x - portal.x) + (((course.slot || 0) % 3) - 1) * (Math.PI / 6); if (goldScout && !exposedNow && !cavernEscape && course.committedGoldTarget) { const cg = course.committedGoldTarget; if (escNow - Number(cg.at || 0) <= 120_000) { const cs = ((Math.round(Math.atan2(Number(cg.z) - me.z, Number(cg.x) - me.x) * 4 / Math.PI) + 8) % 8); if (!(course.scoutBearingBans?.[cs] > escNow)) angle = cs * Math.PI / 4; } }
  let target = null, fallback = null, standableFallback = null, walkOk = false, piglinBorderFallback = null, piglinVisitedFallback = null, piglinChecks = 0;
  const tOrigin = course.tunnelOrigin || (course.everTunneled === true ? (course.macroEscapeOrigin || course.portalPos || null) : null), tDist = tOrigin ? Math.hypot(me.x - tOrigin.x, me.z - tOrigin.z) : 0;
  const backTrack = (p) => tDist >= 22 && !!p && Math.hypot(Number(p.x) - tOrigin.x, Number(p.z) - tOrigin.z) <= tDist;
  for (let spin = 0; spin < 8 && !target; spin += 1) {
    const r = radius + ((course.ring || 0) % 3) * 8, raw = { x: Math.round(me.x + Math.cos(angle) * r), y: Math.round(me.y), z: Math.round(me.z + Math.sin(angle) * r) }, base = cellLoaded(bot, raw) ? raw : trimLoadedTarget(bot, me, raw), near = base ? nearestSafePassableCell(bot, base, 3) : null, cand = near && cellLoaded(bot, near) ? near : base;
    const bslot = slotOf({ x: me.x + Math.cos(angle), z: me.z + Math.sin(angle) }); if (biomePref && !biomeSlotForward(bslot, prefDir) && !biomeLateralOk(course, bslot, prefDir)) { angle += Math.PI / 4; continue; }
    if (biomePref && cand && biomeDProj(cand.x, cand.z, me, prefDir) < -1.0) { angle += Math.PI / 4; continue; }
    if (!cand || !cellLoaded(bot, cand) || cellTimeoutBanned(course, cand, escNow) || cellTimeoutBanned(course, raw, escNow)) { angle += Math.PI / 4; continue; }
    if (slotBanned(slotOf(raw)) || slotBanned(slotOf(cand))) { angle += Math.PI / 4; continue; }
    if ([blockAt(bot, cand.x, cand.y, cand.z), blockAt(bot, cand.x, cand.y + 1, cand.z), blockAt(bot, cand.x, cand.y - 1, cand.z)].some((b) => b && SCOUT_HAZARD_RE.test(normalizeName(b.name)))) { angle += Math.PI / 4; continue; }
    if (inNether && (backTrack(cand) || backTrack(raw))) { angle += Math.PI / 4; continue; } if (!biomeTargetOk(course, cand.x, cand.z, me) || (raw && !biomeTargetOk(course, raw.x, raw.z, me))) { angle += Math.PI / 4; continue; }
    if (!fallback && cellLoaded(bot, raw) && !cellTimeoutBanned(course, raw, escNow) && (!biomePref || biomeDProj(raw.x, raw.z, me, prefDir) >= -1.0)) fallback = raw;
    if (standableAt(bot, cand)) {
      if (!inNether) { target = cand; walkOk = true; break; }
      if (!standableFallback) standableFallback = cand;
      const tx = Math.floor(cand.x) + 0.5, tz = Math.floor(cand.z) + 0.5, dx = tx - me.x, dz = tz - me.z, n = Math.hypot(dx, dz) || 1; if (!scoutRayUnsafe(bot, dx / n, dz / n, me) && (!biomePref || biomeDProj(cand.x, cand.z, me, prefDir) >= 1.5)) { if (label === "piglin" && inPiglinBiome === true && piglinChecks < 16) { piglinChecks += 1; if (biomeKindCell(bot, Math.floor(cand.x), Math.floor(cand.y), Math.floor(cand.z)) === -1) { if (!piglinBorderFallback) piglinBorderFallback = cand; angle += Math.PI / 4; continue; } if (sectorVisitedFresh(course, cand.x, cand.z, escNow)) { if (!piglinVisitedFallback) piglinVisitedFallback = cand; angle += Math.PI / 4; continue; } } target = cand; walkOk = true; break; }
    }
    angle += Math.PI / 4;
  }
  const noSafeRay = !target;
  target = target || piglinVisitedFallback || standableFallback || piglinBorderFallback || (openAirWalk ? null : fallback); if (target && !cellLoaded(bot, target)) target = trimLoadedTarget(bot, me, target);
  const gb = ctx.gotoBudget, spent = Number(gb?.count ?? gb?.used ?? 0), cap = gb ? Math.min(2, Number(gb?.max ?? 2)) : 2, budgetOk = !gb || spent < cap, ledgeLock = inNether && scoutLedgeTrapped(bot, me), stepTimeout = Math.min(timeoutMs, 3000);
  let chosenSlot = target ? slotOf(target) : 0, tunnelBfs = null, attempted = false;
  const chooseGold = () => { if (!goldScout) return undefined; const picked = goldRoute.pickTunnelGoldTarget(bot, ctx, Date.now(), course), rec = picked ? directCarveHeld(bot, course, Date.now()) : null; if (rec) noteGoldCommit(bot, course, rec, directCarveBore(bot, me, state, rec, course) ? "direct" : stalled || course.tunnelActive === true ? "tunnel" : "scout", { log: ctx.log, me }); return picked; };
  const tryTunnel = async (at, bfs, relocate, goldTarget = chooseGold()) => {
    attempted = true;
    if (forced) recordClusterFail(course, at, null, course.tunnelDir);
    if (!bfs.exhausted) bfs = { ...scoutBfsReachable(bot, at, null, 96, ledgeLock), exhausted: true, local: true };
    const result = await tunnelEscapeStep(bot, ctx, { me: at, bfs, course, forcedRelocate: relocate, scoutGoto, timeoutMs,
      bannedGoldKeys: state._netherGoldStall?.bannedKeys, goldTarget });
    if (goldScout) { goldRoute.recordGoldTunnel(course, goldTarget, at, bot, result, Date.now()); const msg = `${result?.message || ""} ${result?.reason || ""}`; if (result?.status === "acted" || Number(result?.carved) >= 1) course.pfTimeoutStreak = []; else if (/pathfinder[ _-]*timeout/i.test(msg) || result?.reason === "tunnel-approach") (course.pfTimeoutStreak ||= []).push(Date.now()); }
    return result;
  };
  if (inNether && (target || stalled || escapeActive || biomeEscalate)) {
    const bfsDeadline = Date.now() + 40, bfs = scoutBfsReachable(bot, me, target, 256, ledgeLock, bfsDeadline), runEscape = escapeActive && !openAirWalk, runBiomeEsc = biomeEscalate && !openAirWalk;
    let alt = null;
    if (biomePref) {
      for (const slot of goldRoute.alternateBearings(chosenSlot, goldScout)) { if (alt || bfs.reached) break; if (!biomeSlotForward(slot, prefDir) || slotBanned(slot)) continue; alt = biomeBfsAlt(bfs.cells, bot, me, slot, prefDir, course, escNow, bfsDeadline, Date.now() + 38); if (backTrack(alt)) alt = null; }
    } else for (const slot of goldRoute.alternateBearings(chosenSlot, goldScout)) {
      if (alt || bfs.reached || Date.now() > bfsDeadline) break;
      if (!slotBanned(slot)) alt = scoutBfsAlt(bfs.cells, bot, me, slot, ledgeLock, course.zeroMoveBans, runEscape, course.timeoutCellBans, bfsDeadline, inPiglinBiome === true && label === "piglin", course);
      if (backTrack(alt)) alt = null;
    }
    const hasAlt = bfs.cells.some((c) => Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z) >= 2.5); if (openAirWalk && !bfs.reached && !alt) target = null;
    tunnelBfs = bfs.reached ? scoutBfsReachable(bot, me, null, 256, ledgeLock) : bfs;
    if (runBiomeEsc) {
      const walkTarget = alt && cellLoaded(bot, alt) ? alt : target, forwardOk = !!walkTarget && (!noSafeRay || bfs.reached || bfs.cells.some((c) => Math.floor(c.x) === Math.floor(walkTarget.x) && Math.floor(c.z) === Math.floor(walkTarget.z) && Math.abs(c.y - Math.floor(walkTarget.y)) <= 1)) && cellLoaded(bot, walkTarget) && standableAt(bot, walkTarget) && (biomeDProj(walkTarget.x, walkTarget.z, me, prefDir) >= 1.5 || biomeTargetOk(course, walkTarget.x, walkTarget.z, me) && biomeMacroProj(course, walkTarget.x, walkTarget.z, me) != null);
      const stuckDelta = Number(course.stuck || 0) - Number(course.biomeMarchStuckAtProgress || 0);
      if (!forwardOk || rotateTriggered || Number(course.biomeMarchNoProgressTicks || 0) >= 2 || stuckDelta >= 2 || !!(march && march.oscillating)) {
        recordMacroStall(course, me, `${label}-carve`, escNow);
        if (yState?.active && !yBreak) { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); }
        if (!exposedNow) {
          if (yBreak) { const old = prefDir || course.biomeExitDir; if (old && deadCubes.some((c) => dotCube(old, c, me))) { course._biomeExitBanCause = "deadzone"; banBiomeExitDir(course, old, escNow); prefDir = null; } const away = pickSafeMarchDir(bot, me, course, escNow, old || null, deadCubes, course.biomeExitBannedDirs); if (away) { course.biomeExitDir = { ...away }; course.biomeExitDirLockedUntil = escNow + 90_000; prefDir = course.biomeExitDir; if (prefDir) angle = Math.atan2(Number(prefDir.dz), Number(prefDir.dx)); } }
          const dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { preferredDir: prefDir, mode: "biome", ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow, me })); const carveOk = !!(dc.acted && (Number(dc.dug) > 0 || dc.stepped)); course._biomeExitMode = carveOk ? "carve" : "carve-fail"; logBiomeExit(ctx, course, detectNetherBiome(bot, me), prefDir, me, escNow, { log: ctx.log, mode: course._biomeExitMode });
          if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); }
          const sameDir = (d) => dirAligned(d, prefDir);
          if (carveOk) { bumpCarve(course, dc); noteVerifiedCarve(ctx, dc); const curMe = posOf(bot?.entity?.position) || me, tp = curMe; noteBiomeDetour(course, escNow, curMe.x - me.x, curMe.z - me.z); biomeRearLockClear(course, curMe, course.biomeExitDir); course._biomeExitMe = curMe; noteVisitedSector(course, tp, escNow); noteSafeTrail(bot, course, tp, escNow, Date.now() + 38); course.pfTimeoutStreak = []; if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } if (!rotateTriggered) course.biomeMarchCarveStalls = Number(course.biomeMarchCarveStalls || 0) + 1;
            const bridge = !sameDir(dc.dir); if (bridge || course.biomeMarchCarveStalls >= 4 || Number(course.biomeMarchNoProgressTicks || 0) >= 6) { course._biomeExitBanCause = bridge ? "bridge" : course.biomeMarchCarveStalls >= 4 ? "carveStalls" : "noProg"; banBiomeExitDir(course, prefDir, escNow); ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, curMe), { log: ctx.log, now: escNow }); const spire = await biomeSpireEscape(bot, ctx, course, curMe, escNow, label); if (spire) return spire; }
            clearForce(); return acted(`direct carve ${label} ${dc.dug} block(s)`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); }
          course._directCarveStreak = 0; if (!rotateTriggered) course.biomeMarchCarveStalls = Number(course.biomeMarchCarveStalls || 0) + 1; const soft = dc.reason === "direct-carve-dig", hard = !soft || course.biomeMarchCarveStalls >= 4 || Number(course.biomeMarchNoProgressTicks || 0) >= 6;
          if (hard) { course._biomeExitBanCause = dc.reason === "hard-block" ? "hard-block" : dc.reason === "direct-carve-no-pick" ? "no-pick" : soft ? (course.biomeMarchCarveStalls >= 4 ? "carveStalls" : "noProg") : "hazard"; const curMe = posOf(bot?.entity?.position) || me; course._biomeExitMe = curMe; banBiomeExitDir(course, prefDir, escNow); const spire = await biomeSpireEscape(bot, ctx, course, curMe, escNow, label); if (spire) return spire; ensureBiomeExitCourse(bot, state, course, detectNetherBiome(bot, curMe), { log: ctx.log, now: escNow }); course.pfTimeoutStreak = []; } clearForce(); return blocked(`biome-exit carve failed: ${dc.reason || "no-safe-dir"}`, { phase: label, reason: hard ? "biome-exit-dir-ban" : "biome-exit-carve-fail" });
        }
        escapeActive = true;
      }
    }
    if (escapeActive && !openAirWalk) { if (label === "biome-exit") course._biomeExitMode = "tunnel";
      if (goldScout && macroFails >= 4 && !exposedNow) { const dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { target: directCarveHeld(bot, course, escNow), mode: "stall", ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow })); if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`gold combat-yield`, { phase: label, reason: "combat-yield" }); } if (dc.acted) { const tp = posOf(bot?.entity?.position) || me; noteVisitedSector(course, tp, escNow); noteSafeTrail(bot, course, tp, escNow, Date.now() + 38); noteVerifiedCarve(ctx, dc); if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } clearForce(); return acted(`macroStall direct carve ${dc.dug} block(s) mode=stall`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); } }
      const hereWall = isRockWallCell(bot, me), wallTarget = hereWall ? null : nearestRockWallCell(bot, tunnelBfs.cells, me); let tunnelAt = hereWall ? me : null;
      if (!hereWall && wallTarget && budgetOk) { const moved = await scoutGoto(bot, ctx, wallTarget, ledgeLock ? stepTimeout : timeoutMs, ledgeLock), movedTo = posOf(bot?.entity?.position); if (moved?.ok && movedTo && isRockWallCell(bot, movedTo)) tunnelAt = movedTo; }
      if (tunnelAt) { const localBfs = { ...scoutBfsReachable(bot, tunnelAt, null, 96, ledgeLock), exhausted: true, local: true }; const tunneled = await tryTunnel(tunnelAt, localBfs, true, chooseGold()); if (tunneled) { const tp = posOf(bot?.entity?.position) || tunnelAt; noteVisitedSector(course, tp, Date.now()); noteSafeTrail(bot, course, tp, Date.now(), Date.now() + 38); routeLog(ctx, course, macroFails, exposedNow, macroFails >= 4 ? "macroStall" : "cavernEscape", escNow); clearForce(); return tunneled; } else routeLog(ctx, course, macroFails, exposedNow, macroFails >= 4 ? "macroStall" : "cavernEscape", escNow); }
      if (!tunnelAt) { const fb = await runRockWallFallback(bot, ctx, course, me, scoutBfsReachable(bot, me, null, 512, ledgeLock).cells, { scoutGoto, budgetOk, timeoutMs: ledgeLock ? stepTimeout : timeoutMs, ledgeLock, now: escNow, deadline: Date.now() + 38, failSlot: chosenSlot, macroFails, exposed: exposedNow }); if (fb?.ok) { if (course.bearing != null) course.slot = course.bearing; recordMacroStall(course, me, "rock-wall-fallback", escNow); clearForce(); return acted(`scouting for ${label}: rock-wall fallback bearing ${course.slot}`, { phase: label }); } const basePos = posOf(bot?.entity?.position) || me; if (raceLabel && !(yState?.active && !yBreak)) { const me = basePos; const rbBounded = label === "biome-exit" && !!course.biomeExitMacroHeading && Number.isFinite(Number(course.biomeExitMaxMacroProj)), rbRear = rbBounded && biomeMacroProj(course, me.x, me.z, me) <= Number(course.biomeExitMaxMacroProj) - 12, bd = breachDir(bot, me, course, label, prefDir, escNow, rbBounded, rbRear); if (bd) { const nonPiglin = label === "biome-exit" || isNonPiglinBiome(detectNetherBiome(bot, me)), bmode = nonPiglin ? "biome" : "piglin", basePiglin = !nonPiglin && isPiglinBiome(detectNetherBiome(bot, me)), baseExposed = isOpenCavernExposed(bot, me), dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { mode: bmode, preferredDir: bd, ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow, me, climbPiglin: bmode === "piglin" && basePiglin && Math.floor(Number(me.y)) < 64 && !baseExposed })); if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); } if (dc.acted && Number(dc.dug) > 0) { const curMe = posOf(bot?.entity?.position) || me; noteBiomeDetour(course, escNow, curMe.x - me.x, curMe.z - me.z); biomeRearLockClear(course, curMe, course.biomeExitDir); course._biomeExitMe = curMe; if (label === "biome-exit") course._biomeExitMode = "carve"; else { course.piglinMarchDir = { dx: bd.dx, dz: bd.dz }; course.piglinMarchFails = 0; } noteVisitedSector(course, curMe, escNow); noteSafeTrail(bot, course, curMe, escNow, Date.now() + 38); course.pfTimeoutStreak = []; bumpCarve(course, dc); noteVerifiedCarve(ctx, dc); if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } clearForce(); return acted(`direct carve ${label} ${dc.dug} block(s)`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); } } } if (wallTarget) { if (goldScout) goldRoute.recordScoutMove(bot, course, chosenSlot, { ok: false, message: "rock wall unreachable" }, false, me, escNow); else recordMacroStall(course, me, `${label}-scout`, escNow); return blocked(`${label} scout rock wall unreachable`, { reason: `${label}-scout` }); } }
    }
    if (!tunnelBfs.exhausted && !stalled) {
      if (course.tunnelActive === true) { course.tunnelActive = false; course.tunnelOrigin = null; course.tunnelDir = null; }
      if (course.macroEscapeOrigin || course.everTunneled) { course.macroEscapeOrigin = null; course.everTunneled = false; }
    }
    let frontCarve = false;
    if (target && !alt && !bfs.reached && bfs.exhausted && !hasAlt) {
      const gdx = Math.sign(Math.floor(target.x) - Math.floor(me.x)), gdz = Math.sign(Math.floor(target.z) - Math.floor(me.z));
      const gfx = Math.floor(me.x) + gdx, gfz = Math.floor(me.z) + gdz;
      frontCarve = !!(gdx || gdz) && [blockAt(bot, gfx, Math.floor(me.y), gfz), blockAt(bot, gfx, Math.floor(me.y) + 1, gfz)].some((b) => SCOUT_CARVE_RE.test(normalizeName(b?.name)));
      // A quick horizontal carve must not bypass a safer uphill or inland exit.
      if (frontCarve && (me.y <= 48 || scoutAbyss(bot, { x: gfx, y: Math.floor(me.y), z: gfz }, gdx, gdz))) frontCarve = false;
    }
    const goldTarget = stalled || tunnelBfs.exhausted ? chooseGold() : null;
    if (stalled || (tunnelBfs.exhausted && (goldTarget || course.tunnelActive === true || (!frontCarve && (forced || course.stuck >= 2 || !alt))))) {
      const tunneled = await tryTunnel(me, tunnelBfs, forced || stalled || !!goldTarget, goldTarget);
      if (tunneled) { const tp = posOf(bot?.entity?.position) || me; noteVisitedSector(course, tp, Date.now()); noteSafeTrail(bot, course, tp, Date.now(), Date.now() + 38); clearForce(); return tunneled; }
    }
    if (stalled && target && noSafeRay && !tunnelBfs.exhausted) {
      target = goldRoute.shelfStep(course, me, tunnelBfs.cells, (p, x, z) => !backTrack(p) && !scoutRayUnsafe(bot, x, z, me));
      if (target) chosenSlot = slotOf(target);
    } else if (alt && cellLoaded(bot, alt)) { target = alt; chosenSlot = slotOf(target); }
    else if (frontCarve) {
      const carved = await carveScoutWall(bot, me, target);
      if (carved > 0) {
        noteMacroCarve(course, posOf(bot?.entity?.position) || me, carved, Date.now()); noteVisitedSector(course, posOf(bot?.entity?.position) || me, Date.now()); course.slot = chosenSlot; advanceCourse(course);
        if (goldScout) course.bearing = goldRoute.nextUnbannedBearing(course, course.slot, Date.now());
        clearForce();
        return acted(`scouting for ${label}: carved ${carved} block(s) bearing ${course.slot}`, { phase: label });
      }
    }
  }
  if (!target) { if (goldScout) goldRoute.recordScoutMove(bot, course, slotOf({ x: me.x + Math.cos(angle), z: me.z + Math.sin(angle) }), { ok: false, message: "no dry sector" }, false, me, Date.now()); else recordMacroStall(course, me, `${label}-scout`, Date.now()); if (label === "piglin" && inPiglinBiome === true && course && typeof course === "object" && course.piglinMarchDir) { const _curD = dirOf(course.piglinMarchDir) || { dx: 0, dz: 0 }; const _rotBans = { ...(course.piglinMarchBans || {}), [`${_curD.dx},${_curD.dz}`]: escNow + 1 }; const _rotD = pickSafeMarchDir(bot, me, course, escNow, _curD, null, _rotBans, true); if (_rotD) { course._piglinMarchPrevDir = _curD; course.piglinMarchDir = { dx: _rotD.dx, dz: _rotD.dz }; } } clearForce(); return blocked(`${label} scout has no dry sector`, { reason: `${label}-scout` }); }
  if (inNether) {
    const p = bot.entity?.position, ly = Number(p?.y ?? me.y) + 1.62, tx = Math.floor(target.x) + 0.5, tz = Math.floor(target.z) + 0.5, dx = tx - Number(p?.x ?? me.x), dz = tz - Number(p?.z ?? me.z);
    if (typeof bot.lookAt === "function") try { await bot.lookAt(new Vec3(tx, ly, tz), true); } catch { /* look best-effort */ }
    if (bot.entity && Math.hypot(dx, dz) > 1e-6) bot.entity.yaw = Math.atan2(-dx, -dz); }
  let result = budgetOk && cellLoaded(bot, target) && biomeTargetOk(course, target.x, target.z, me) ? await scoutGoto(bot, ctx, target, ledgeLock ? stepTimeout : timeoutMs, ledgeLock) : { ok: false, message: target && !cellLoaded(bot, target) ? "unloaded target" : target && !biomeTargetOk(course, target.x, target.z, me) ? "target below macro limit" : "goto budget spent" };
  if (budgetOk && inNether && !ledgeLock && !result?.ok && /goal superseded/i.test(String(result?.message || result?.reason || "")) && spent + 1 < cap) result = await scoutGoto(bot, ctx, target, stepTimeout, true);
  const end = posOf(bot?.entity?.position), failed = !result?.ok, moved = !!end && Math.hypot(end.x - me.x, end.z - me.z) >= 1.5, failMsg = `${result?.message || ""} ${result?.reason || ""}`, pfFail = failed && !/goal superseded/i.test(failMsg) && /pathfinder[ _-]*timeout|no[ _-]*path/i.test(failMsg), pfTimeoutOnly = pfFail && /pathfinder[ _-]*timeout/i.test(failMsg);
  if (pfFail && raceLabel && inNether) { const basePos = end || me, rearCap = label === "biome-exit" && !!course.biomeExitMacroHeading && Number.isFinite(Number(course.biomeExitMaxMacroProj)); if (rearCap) biomeRearLockClear(course, basePos, course.biomeExitDir); const rearDrop = rearCap && biomeMacroProj(course, basePos.x, basePos.z, basePos) <= Number(course.biomeExitMaxMacroProj) - 12; if (rearDrop) { course.biomeExitDirLockedUntil = 0; if (course.biomeExitDir && biomeDot(course.biomeExitDir, course.biomeExitMacroHeading) < -0.01) course.biomeExitDir = null; if (prefDir && biomeDot(prefDir, course.biomeExitMacroHeading) < -0.01) prefDir = null; } const nd = dirOf(course.biomeExitNearHint), fd = dirOf(course._farBiomeHint), cd = dirOf(course.biomeExitDir), pd = dirOf(prefDir), md = label === "piglin" ? dirOf(course.piglinMarchDir) : null, runDir = [nd, fd, cd, pd, md].find((d) => d && !biomeDirBanned(course, d, escNow) && !(rearDrop && biomeDot(d, course.biomeExitMacroHeading) < -0.01));
    if (runDir && !noCarveBanned(course, basePos, escNow) && (course.biomeExitDir || nd || fd || pd || md)) { const nonPiglin = label === "biome-exit" || isNonPiglinBiome(detectNetherBiome(bot, basePos)), mode = nonPiglin ? "biome" : "piglin", basePiglin = !nonPiglin && isPiglinBiome(detectNetherBiome(bot, basePos)), baseExposed = isOpenCavernExposed(bot, basePos), dc = await perfCall(course, ctx.log, "direct-carve", () => directCarveStep(bot, state, course, { mode, preferredDir: runDir, ignoreDeadzoneYield: yBreak, log: ctx.log, now: escNow, me: basePos, climbPiglin: mode === "piglin" && basePiglin && Math.floor(Number(basePos.y)) < 64 && !baseExposed })); if (!dc.acted && dc.reason === "direct-carve-no-safe-dir") { if (noSafeBump(bot, basePos, course, escNow) >= 2) { banNoCarveCell(course, basePos, escNow); delete course._noSafeCell; } }
      if (dc.reason === "combat-yield") { course._directCarveStreak = 0; return blocked(`${label} combat-yield`, { phase: label, reason: "combat-yield" }); }
      if (dc.acted) { bumpCarve(course, dc); noteVerifiedCarve(ctx, dc); const curMe = posOf(bot?.entity?.position) || basePos; noteBiomeDetour(course, escNow, curMe.x - basePos.x, curMe.z - basePos.z); biomeRearLockClear(course, curMe, course.biomeExitDir); course._biomeExitMe = curMe; noteVisitedSector(course, curMe, escNow); noteSafeTrail(bot, course, curMe, escNow, Date.now() + 38); course.pfTimeoutStreak = []; if (mode === "piglin" && runDir) { course.piglinMarchDir = { dx: runDir.dx, dz: runDir.dz }; course.piglinMarchFails = 0; } if (yBreak) { course.combatYieldStreak = 0; course._lastYieldHp = null; } if (label === "biome-exit") course._biomeExitMode = "carve"; clearForce(); return acted(`direct carve ${label} ${dc.dug} block(s)`, { phase: label, reason: "direct-carve", carved: dc.dug, stepped: dc.stepped }); }
    } }
  if (result?.ok) { if (goldScout || raceLabel) course.pfTimeoutStreak = []; if (label === "biome-exit" && moved && end) noteBiomeDetour(course, escNow, end.x - me.x, end.z - me.z); if (label === "biome-exit" && end) biomeRearLockClear(course, end, course.biomeExitDir); }
  else if (pfTimeoutOnly || (pfFail && !goldScout)) (course.pfTimeoutStreak ||= []).push(Date.now());
  if (label === "piglin" && result?.ok && target) { const list = (Array.isArray(course.piglinRecentCells) ? course.piglinRecentCells : []).filter((e) => e && Date.now() - Number(e.at || 0) <= 60_000).slice(-5), k = `${Math.floor(target.x / 2)},${Math.floor(target.z / 2)}`, hits = list.filter((e) => e.k === k).length + 1; list.push({ k, at: Date.now() }); course.piglinRecentCells = list.slice(-6); if (hits >= 2) { banTimeoutCell(course, target, Date.now() + 0); recordMacroStall(course, end || me, `${label}-scout`, Date.now()); } }
  if (pfFail) { banTimeoutCell(course, target, Date.now()); if (!goldScout) { goldRoute.banScoutBearing(course, chosenSlot, Date.now()); recordMacroStall(course, end || me, `${label}-scout`, Date.now()); } }
  const shift = !!end ? Math.hypot(end.x - me.x, end.y - me.y, end.z - me.z) : 0, targetOpen = [0, 1].every((dy) => { const b = blockAt(bot, target.x, target.y + dy, target.z); return !b || (b.boundingBox !== "block" && !SCOUT_HAZARD_RE.test(normalizeName(b.name))); }), zeroMove = !failed && !!end && shift < 0.75 && targetOpen;
  if (zeroMove) { course.zeroMoveBans = course.zeroMoveBans && typeof course.zeroMoveBans === "object" ? course.zeroMoveBans : {}; course.zeroMoveBans[`${Math.floor(target.x)},${Math.floor(target.y)},${Math.floor(target.z)}`] = Date.now() + 45000; }
  course.slot = chosenSlot; advanceCourse(course); if (end) { noteVisitedSector(course, end, Date.now()); noteSafeTrail(bot, course, end, Date.now(), Date.now() + 38); }
  course.stuck = failed || !moved || zeroMove ? (Number(course.stuck) || 0) + 1 : 0; if (failed) course.slot = (Number(course.slot) || 0) + 1; if (label === "biome-exit") course._biomeMarchLastOk = result?.ok === true; if (label === "piglin" && inPiglinBiome === true && (failed || zeroMove) && course.piglinMarchDir) { const _curD = dirOf(course.piglinMarchDir) || { dx: 0, dz: 0 }; const _rotBans = { ...(course.piglinMarchBans || {}), [`${_curD.dx},${_curD.dz}`]: escNow + 1 }; const _nextD = pickSafeMarchDir(bot, me, course, escNow, _curD, null, _rotBans, true); if (_nextD) { course._piglinMarchPrevDir = _curD; course.piglinMarchDir = { dx: _nextD.dx, dz: _nextD.dz }; } } clearForce();
  if (goldScout) goldRoute.recordScoutMove(bot, course, chosenSlot, result, zeroMove, end);
  if (!attempted && end && ((zeroMove && tunnelBfs?.exhausted) || (goldScout && goldRoute.isShelfStalled(course, Date.now())))) {
    const tunneled = await tryTunnel(end, tunnelBfs, true);
    if (tunneled) { const tp = posOf(bot?.entity?.position) || end; noteVisitedSector(course, tp, Date.now()); noteSafeTrail(bot, course, tp, Date.now(), Date.now() + 38); return tunneled; }
  }
  if ((failed || zeroMove) && label === "gold" && inNether) {
    const carved = await carveScoutWall(bot, me, target);
    if (carved > 0) { noteMacroCarve(course, posOf(bot?.entity?.position) || me, carved, Date.now()); noteVisitedSector(course, posOf(bot?.entity?.position) || me, Date.now()); return acted(`scouting for ${label}: carved ${carved} block(s) bearing ${course.slot}`, { phase: label }); }
  }
  if (!result?.ok || zeroMove) return blocked(`${label} scout route failed: ${result?.message || (zeroMove ? "zero move" : "no route")}`, { reason: `${label}-scout` });
  return acted(`scouting for ${label} bearing ${course.slot}`, { phase: label });
}
function insidePortalColumn(bot) { const me = posOf(bot?.entity?.position); if (!me) return false; for (const dy of [0, 1, -1]) if (normalizeName(blockAt(bot, me.x, me.y + dy, me.z)?.name) === "nether_portal") return true; return false; }
async function waitForDimensionFlip(bot, fromDimension, timeoutMs = 7000) { const deadline = Date.now() + timeoutMs; while (Date.now() < deadline) { if (dimensionName(bot) !== dimensionName(fromDimension)) return true; await sleep(100); } return dimensionName(bot) !== dimensionName(fromDimension); }
export function ensureShelterPoint(bot, state) { if (!state._plannerShelter) { const me = posOf(bot?.entity?.position), portal = knownPortalTarget(bot, state, null); state._plannerShelter = portal || me; } return posOf(state._plannerShelter); }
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
