import { Vec3 } from "vec3"; import { noteNetherPerf } from "./gold-scan.js";
import { normalizeName } from "../../planner/snapshot.js";

const CARDS = [[1, 0], [-1, 0], [0, 1], [0, -1]], DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const CARVE_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/;
const HAZARD_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|gravel|sand|red_sand|suspicious_gravel|suspicious_sand|nether_portal|bedrock|barrier)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/, AIR_RE = /^(air|cave_air|void_air)$/;
const LOG_MS = 10_000, COMMIT_TTL_MS = 120_000, COMMIT_STALL_LIMIT = 4, COMMIT_PROGRESS = 2.0, TRAIL_LIMIT = 12, TRAIL_SPACING = 3;
const nameOf = b => normalizeName(b?.name);
export function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))); } catch { return null; } }
function posOf(value) { const raw = value && (value.position || value.pos || value); if (!raw) return null; const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z); return [x, y, z].every(Number.isFinite) ? { x, y, z } : null; }
const dry = b => !!b && b.boundingBox === "block" && !HAZARD_RE.test(nameOf(b)), openSafe = b => !!b && b.boundingBox !== "block" && !HAZARD_RE.test(nameOf(b));
export const sectorKeyOf = p => `${Math.floor(Number(p.x) / 8)}_${Math.floor(Number(p.z) / 8)}`;
export const bearingSlot = (dx, dz) => (Math.round(Math.atan2(dz, dx) * 4 / Math.PI) + 8) % 8;
export function dryStandable(bot, x, y, z) { return dry(blockAt(bot, x, y - 1, z)) && openSafe(blockAt(bot, x, y, z)) && openSafe(blockAt(bot, x, y + 1, z)); }
export function dryNeighborCount(bot, x, y, z, deadline = Infinity) {
  let n = 0;
  for (const [dx, dz] of CARDS) { if (deadline !== Infinity && Date.now() >= deadline) break; let ok = false; for (const dy of [-1, 0, 1]) if (!ok && dryStandable(bot, x + dx, y + dy, z + dz)) ok = true; if (ok) n++; }
  return n;
}
function probeDown(bot, x, y, z, deadline = Infinity) {
  let gap = 0;
  for (let d = 1; d <= 12; d++) { if (deadline !== Infinity && Date.now() >= deadline) return 0;
    const b = blockAt(bot, x, y - d, z);
    if (!b) break;
    if (/^(lava|flowing_lava)$/.test(nameOf(b))) return -1;
    if (b.boundingBox === "block") return dry(b) ? 1 : 0;
    gap = AIR_RE.test(nameOf(b)) ? gap + 1 : 0;
    if (gap >= 4) return -1;
  }
  return 0;
}
function exposureLocal(bot, nx, ny, nz, dx, dz, cache = new Map(), deadline = Infinity) {
  let abyss = 0;
  for (let k = 1; k <= 3; k++) for (let side = -1; side <= 1; side++) { if (deadline !== Infinity && Date.now() >= deadline) return abyss;
    const x = nx + dx * k - dz * side, z = nz + dz * k + dx * side, key = `${x},${ny},${z}`;
    if (!cache.has(key)) cache.set(key, probeDown(bot, x, ny, z, deadline));
    if (cache.get(key) < 0) abyss++;
  }
  return abyss;
}
function openExposedLocal(bot, me, deadline = Infinity) {
  if (!bot?.blockAt || !me) return false;
  const x = Math.floor(me.x), y = Math.floor(me.y), z = Math.floor(me.z), at = (dx, dy, dz) => blockAt(bot, x + dx, y + dy, z + dz);
  let open = 0, total = 0, walls = 0;
  for (const [ux, uz] of DIR8) for (let s = 2; s <= 5; s++) { if (deadline !== Infinity && Date.now() >= deadline) return false;
    total++; let gap = 0, drop = false;
    for (let d = 1; d <= 6; d++) { if (deadline !== Infinity && Date.now() >= deadline) break; const b = at(ux * s, -d, uz * s); if (!b) { gap = 4; break; } if (/^(lava|flowing_lava)$/.test(nameOf(b))) { drop = true; break; } if (b.boundingBox === "block") break; gap++; }
    if (drop || gap >= 4) open++;
  }
  for (const [dx, dz] of CARDS) for (const dy of [0, 1]) { if (deadline !== Infinity && Date.now() >= deadline) return false; const b = at(dx, dy, dz); if (b && b.boundingBox === "block" && !HOT_RE.test(nameOf(b))) walls++; }
  return total > 0 && open / total >= 0.6 && walls <= 1;
}
export function noteVisitedSector(course, pos, now = Date.now()) {
  if (!course || typeof course !== "object" || !pos || !Number.isFinite(Number(pos.x)) || !Number.isFinite(Number(pos.z))) return;
  const map = course.visitedSectors ||= {}, key = sectorKeyOf(pos);
  map[key] = now;
  for (const k of Object.keys(map)) if (now - Number(map[k] || 0) > 600_000) delete map[k];
}
function rockWallAdjacent(bot, c, deadline = Infinity) {
  for (const [dx, dz] of CARDS) { if (deadline !== Infinity && Date.now() >= deadline) return false; const f = blockAt(bot, c.x + dx, c.y, c.z + dz), h = blockAt(bot, c.x + dx, c.y + 1, c.z + dz); if (CARVE_RE.test(nameOf(f)) || CARVE_RE.test(nameOf(h))) return true; }
  return false;
}
export function noteSafeTrail(bot, course, pos, now = Date.now(), deadline = Date.now() + 38) {
  if (!bot?.blockAt || !course || typeof course !== "object" || !pos || !Number.isFinite(Number(pos.x))) return;
  const cell = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) };
  if (Date.now() >= deadline || !dry(blockAt(bot, cell.x, cell.y - 1, cell.z)) || openExposedLocal(bot, cell, deadline) || !rockWallAdjacent(bot, cell, deadline)) return;
  const trail = Array.isArray(course.safeSolidTrail) ? course.safeSolidTrail : (course.safeSolidTrail = []), last = trail[trail.length - 1];
  if (last && Math.hypot(Number(last.x) - Number(pos.x), Number(last.z) - Number(pos.z)) < TRAIL_SPACING) return;
  trail.push({ x: Number(pos.x), y: Number(pos.y), z: Number(pos.z), at: now });
  if (trail.length > TRAIL_LIMIT) trail.splice(0, trail.length - TRAIL_LIMIT);
}
export function liveGoldNear(bot, cell, radius = 4.2, deadline = Date.now() + 38) {
  if (typeof bot?.findBlocks === "function") {
    let hits = [];
    try { hits = bot.findBlocks({ matching: b => nameOf(b) === "nether_gold_ore", maxDistance: 24, count: 64 }) || []; } catch { hits = []; }
    for (const hit of Array.isArray(hits) ? hits : []) {
      if (Date.now() >= deadline) return false; const p = hit?.position || hit;
      if (!p || Math.abs(Number(p.x) - cell.x) > radius || Math.abs(Number(p.y) - cell.y) > radius || Math.abs(Number(p.z) - cell.z) > radius) continue;
      if (Math.hypot(Number(p.x) - cell.x, Number(p.y) - cell.y, Number(p.z) - cell.z) <= radius && nameOf(blockAt(bot, p.x, p.y, p.z)) === "nether_gold_ore") return true;
    }
    return false;
  }
  const r = Math.ceil(radius), bx = Math.floor(cell.x), by = Math.floor(cell.y), bz = Math.floor(cell.z);
  for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) for (let dz = -r; dz <= r; dz++) { if (Date.now() >= deadline) return false;
    if (Math.hypot(dx, dy, dz) > radius) continue;
    if (nameOf(blockAt(bot, bx + dx, by + dy, bz + dz)) === "nether_gold_ore") return true;
  }
  return false;
}
export function lowDescentForbidden(bot, me, cell, deadline = Date.now() + 38) { return Number(me?.y) >= 46 && Number(cell?.y) <= 44 && !liveGoldNear(bot, cell, 4.2, deadline); }
export function isSpireCell(bot, cell, cavernAware = false, deadline = Date.now() + 38) {
  if (!bot?.blockAt || !cell) return false;
  if (openExposedLocal(bot, cell, deadline)) return true;
  const x = Math.floor(cell.x), y = Math.floor(cell.y), z = Math.floor(cell.z);
  if (dryNeighborCount(bot, x, y, z, deadline) > 2) return false;
  if (cavernAware) return true;
  for (const [dx, dz] of CARDS) { if (Date.now() >= deadline) return false; if (exposureLocal(bot, x, y, z, dx, dz, new Map(), deadline) > 0) return true; }
  return false;
}
export function selectExpandedFallback(bot, me, cells, course, now = Date.now(), deadline = Date.now() + 38) {
  const mx = Number(me.x), my = Number(me.y), mz = Number(me.z), list = Array.isArray(cells) ? cells : [];
  const valid = list.filter(c => Date.now() < deadline && c && Math.hypot(c.x + 0.5 - mx, c.y - my, c.z + 0.5 - mz) >= 1.5 && !lowDescentForbidden(bot, me, c, deadline) && dryStandable(bot, c.x, c.y, c.z));
  if (!valid.length) return null;
  const wall = [];
  for (const c of valid) { if (Date.now() >= deadline) break;
    if (!rockWallAdjacent(bot, c, deadline)) continue;
    let exp = 0;
    for (const [dx, dz] of CARDS) { if (Date.now() >= deadline) break;
      const f = blockAt(bot, c.x + dx, c.y, c.z + dz), h = blockAt(bot, c.x + dx, c.y + 1, c.z + dz);
      if (CARVE_RE.test(nameOf(f)) || CARVE_RE.test(nameOf(h))) { exp = exposureLocal(bot, c.x, c.y, c.z, dx, dz, new Map(), deadline); if (exp === 0) break; }
    }
    if (exp === 0 && !openExposedLocal(bot, c, deadline)) wall.push(c);
  }
  if (wall.length) { wall.sort((a, b) => Math.hypot(a.x + 0.5 - mx, a.z + 0.5 - mz) - Math.hypot(b.x + 0.5 - mx, b.z + 0.5 - mz)); return { x: wall[0].x + 0.5, y: wall[0].y, z: wall[0].z + 0.5 }; }
  const trail = Array.isArray(course?.safeSolidTrail) ? course.safeSolidTrail.filter(t => Number.isFinite(Number(t.x))) : [];
  if (trail.length) {
    let best = null, bestD = Infinity;
    for (const c of valid) { if (Date.now() >= deadline) break; for (const t of trail) { if (Date.now() >= deadline) break;
      const d = Math.hypot(c.x + 0.5 - Number(t.x), c.z + 0.5 - Number(t.z)), dm = Math.hypot(mx - Number(t.x), mz - Number(t.z));
      if (d < dm - 0.5 && d < bestD) { bestD = d; best = c; }
    } }
    if (best) return { x: best.x + 0.5, y: best.y, z: best.z + 0.5 };
  }
  let best = null, bestScore = -Infinity;
  for (const c of valid) { if (Date.now() >= deadline) break;
    const neighbors = dryNeighborCount(bot, c.x, c.y, c.z, deadline);
    if (neighbors < 3) continue;
    let exp = 0;
    for (const [dx, dz] of CARDS) { if (Date.now() >= deadline) break; exp = Math.max(exp, exposureLocal(bot, c.x, c.y, c.z, dx, dz, new Map(), deadline)); }
    const score = Math.hypot(c.x + 0.5 - mx, c.z + 0.5 - mz) * 0.6 + neighbors * 4 - exp * 30 - (openExposedLocal(bot, c, deadline) ? 20 : 0);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best ? { x: best.x + 0.5, y: best.y, z: best.z + 0.5 } : null;
}
export function banSlot(course, slot, now, ttlMs = 90_000) { if (!course || typeof course !== "object" || !Number.isFinite(Number(slot))) return; (course.scoutBearingBans ||= {})[((Number(slot) % 8) + 8) % 8] = now + ttlMs; }
export function nextFreeSlot(course, start, now) {
  for (let i = 0; i < 8; i++) { const slot = ((Number(start) + i) % 8 + 8) % 8; if (!(Number(course?.scoutBearingBans?.[slot]) > now)) return slot; }
  return null;
}
export async function runRockWallFallback(bot, ctx, course, me, cells, opts = {}) {
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now(), deadline = Number.isFinite(Number(opts.deadline)) ? Number(opts.deadline) : Date.now() + 38, target = selectExpandedFallback(bot, me, cells, course, now, deadline);
  const t0 = Date.now();
  let moved = null, end = null;
  if (target && opts.budgetOk !== false && typeof opts.scoutGoto === "function") {
    moved = await opts.scoutGoto(bot, ctx, target, Math.min(3000, Number(opts.timeoutMs) || 4000), !!opts.ledgeLock);
    end = posOf(bot?.entity?.position) || target;
    if (moved?.ok) { noteSafeTrail(bot, course, end, now, deadline); noteVisitedSector(course, end, now); }
  }
  const failSlot = Number.isInteger(opts.failSlot) ? opts.failSlot : Math.floor(Number(course?.bearing ?? course?.slot ?? 0)) % 8;
  banSlot(course, failSlot, now, 90_000);
  course.bearing = nextFreeSlot(course, (failSlot + 1) % 8, now);
  routeLog(ctx, course, opts.macroFails, opts.exposed, target ? "rock-wall-fallback" : (Number(opts.macroFails) >= 4 ? "macroStall" : "cavernEscape"), now);
  noteNetherPerf(course, ctx?.log, "cavern-escape", Date.now() - t0, now);
  return { target, moved, ok: moved?.ok === true };
}
export function routeLog(ctx, course, fails, exposed, action, now = Date.now()) {
  if (!course || typeof course !== "object") return false;
  if (Number(course._lastMacroLogAt) && now - Number(course._lastMacroLogAt) < LOG_MS) return false;
  course._lastMacroLogAt = now;
  const msg = `[nether-route] macroStall fails=${Number(fails) || 0} exposed=${exposed ? 1 : 0} action=${action}`;
  if (typeof ctx?.log === "function") ctx.log(msg); else if (typeof console?.log === "function") console.log(msg);
  return true;
}
export function committedPick(bot, me, course, now, picked, scores, keyOf) {
  if (!course || typeof course !== "object") return picked;
  const rec = course.committedGoldTarget;
  if (rec && typeof rec === "object") {
    const rk = keyOf(rec), live = now - Number(rec.at || 0) <= COMMIT_TTL_MS && Number(rec.stalls || 0) < 4 && !(Number(course.goldTunnelBans?.[rk]) > now) &&
      nameOf(blockAt(bot, rec.x, rec.y, rec.z)) === "nether_gold_ore";
    if (!live) course.committedGoldTarget = null;
    else {
      const rs = scores.get(rk), ps = picked ? scores.get(keyOf(picked)) : undefined,
        rdist = Math.hypot(Number(rec.x) - me.x, Number(rec.y) - me.y, Number(rec.z) - me.z), pdist = picked ? Math.hypot(Number(picked.x) - me.x, Number(picked.y) - me.y, Number(picked.z) - me.z) : Infinity;
      if (rs == null) { if (rdist <= 36) return rec.ore || { x: rec.x, y: rec.y, z: rec.z }; }
      else if (ps == null || rs >= ps - 2.5 || pdist + 3 >= rdist) return rec.ore || { x: rec.x, y: rec.y, z: rec.z };
    }
  }
  if (!picked) return picked;
  const next = { x: Number(picked.x), y: Number(picked.y), z: Number(picked.z), at: now,
    bestDist: Math.hypot(Number(picked.x) - me.x, Number(picked.y) - me.y, Number(picked.z) - me.z), stalls: 0 };
  try { Object.defineProperty(next, "ore", { value: picked, enumerable: false, configurable: true, writable: true }); } catch { next.ore = picked; }
  course.committedGoldTarget = next;
  return picked;
}
export function trackCommittedProgress(course, key, dist, now) {
  const rec = course?.committedGoldTarget;
  if (!rec || typeof rec !== "object" || key == null) return false;
  const rk = `${Math.floor(Number(rec.x))},${Math.floor(Number(rec.y))},${Math.floor(Number(rec.z))}`;
  if (rk !== key) return false;
  if (now - Number(rec.at || 0) > COMMIT_TTL_MS) { course.committedGoldTarget = null; return false; }
  if (Number(dist) <= Number(rec.bestDist ?? Infinity) - COMMIT_PROGRESS) { rec.bestDist = Number(dist); rec.stalls = 0; }
  else rec.stalls = Number(rec.stalls || 0) + 1;
  if (Number(rec.stalls) >= COMMIT_STALL_LIMIT) { (course.goldTunnelBans ||= {})[rk] = now + 180_000; course.committedGoldTarget = null; return true; }
  return false;
}
