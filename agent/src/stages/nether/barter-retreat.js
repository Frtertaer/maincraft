import { Vec3 } from "vec3";
import { normalizeName } from "../../planner/snapshot.js";

export const GOLD_AGGRO_RE = /^(nether_gold_ore|gilded_blackstone|gold_block|raw_gold_block|gold_ore|deepslate_gold_ore)$/;
export const RETREAT_VISIT_TTL_MS = 45_000;
export const APPROACH_FAIL_TTL_MS = 60_000; const RETREAT_GUARD_RADIUS = 16;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal)$/; const LAVA_FIRE_RE = /^(lava|flowing_lava|fire|soul_fire)$/;
const DRY_BAD_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/;
const SOFT_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|nether_quartz_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/;
const nameOf = (b) => normalizeName(b?.name);
const drySolid = (b) => !!b && b.boundingBox === "block" && !DRY_BAD_RE.test(nameOf(b));
const hotBlock = (b) => !b || HOT_RE.test(nameOf(b));
const safeAir = (b) => !!b && b.boundingBox !== "block" && !HOT_RE.test(nameOf(b)) && !GOLD_AGGRO_RE.test(nameOf(b));
const softBlock = (b) => !!b && b.boundingBox === "block" && SOFT_RE.test(nameOf(b));

export function retreatCellKey(x, y, z) {
  return `${Math.floor(Number(x))},${Math.floor(Number(y))},${Math.floor(Number(z))}`;
}

export function retreatVisited(course, now = Date.now()) {
  if (!course || typeof course !== "object") return {};
  const map = course._piglinRetreatVisited && typeof course._piglinRetreatVisited === "object" && !Array.isArray(course._piglinRetreatVisited) ? course._piglinRetreatVisited : (course._piglinRetreatVisited = {});
  for (const key of Object.keys(map)) if (!(Number(map[key]) > now)) delete map[key];
  return map;
}

export function retreatCellBlocked(visited, x, y, z, now = Date.now()) {
  return !!visited && Number(visited[retreatCellKey(x, y, z)] || 0) > now;
}

export function markRetreatVisited(course, pos, now = Date.now()) {
  if (!course || typeof course !== "object" || !pos) return;
  const x = Number(pos.x), y = Number(pos.y), z = Number(pos.z);
  if (![x, y, z].every(Number.isFinite)) return;
  const map = retreatVisited(course, now);
  map[retreatCellKey(x, y, z)] = now + RETREAT_VISIT_TTL_MS;
}

export function retreatCarveDir(bot, me, away) {
  if (typeof bot?.blockAt !== "function" || !me) return null;
  const x0 = Math.floor(Number(me.x)), y0 = Math.floor(Number(me.y)), z0 = Math.floor(Number(me.z));
  if (![x0, y0, z0].every(Number.isFinite)) return null;
  const adx = Number(away?.dx) || 0, adz = Number(away?.dz) || 0;
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    .map(([dx, dz], order) => ({ dx, dz, order, align: dx * adx + dz * adz }))
    .filter((d) => (!adx && !adz) || d.align >= 0)
    .sort((a, b) => b.align - a.align || a.order - b.order);
  const at = (x, y, z) => { try { return bot.blockAt(new Vec3(x, y, z)); } catch { return null; } }; const hasAdjLava = (x, y, z) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([ax, ay, az]) => LAVA_FIRE_RE.test(nameOf(at(x + ax, y + ay, z + az))));
  for (const d of dirs) {
    const b0 = at(x0 + d.dx, y0, z0 + d.dz), b1 = at(x0 + d.dx, y0 + 1, z0 + d.dz), bf = at(x0 + d.dx, y0 - 1, z0 + d.dz); if (hasAdjLava(x0 + d.dx, y0, z0 + d.dz) && hasAdjLava(x0 + d.dx, y0 + 1, z0 + d.dz)) continue;
    if (hotBlock(b0) || hotBlock(b1) || hotBlock(bf)) continue;
    if (GOLD_AGGRO_RE.test(nameOf(b0)) || GOLD_AGGRO_RE.test(nameOf(b1)) || GOLD_AGGRO_RE.test(nameOf(at(x0 + d.dx, y0 + 2, z0 + d.dz)))) continue;
    if (!drySolid(bf)) continue;
    if (!softBlock(b0) && !(safeAir(b0) || softBlock(b0))) continue;
    if (!softBlock(b1) && !(safeAir(b1) || softBlock(b1))) continue;
    if (!softBlock(b0) && !softBlock(b1)) continue;
    return { dx: d.dx, dz: d.dz };
  }
  return null;
}

export function noteBarterCarve(ctx, dc) { if (!dc || !dc.acted || !(Number(dc.dug) > 0)) return; resetPlannerHolds(ctx); }
export function resetPlannerHolds(ctx) { const pl = ctx?.planner; if (pl && typeof pl === "object") { if ("_migratedHolds" in pl) pl._migratedHolds = 0; if ("_migratedHoldAnchor" in pl) pl._migratedHoldAnchor = null; } }
export function pruneOldRetreatVisited(course, now = Date.now(), ageMs = 15_000) { const map = course?._piglinRetreatVisited && typeof course._piglinRetreatVisited === "object" && !Array.isArray(course._piglinRetreatVisited) ? course._piglinRetreatVisited : null; if (!map) return 0; let purged = 0; for (const key of Object.keys(map)) { const v = Number(map[key] || 0); if (!(v > now)) { delete map[key]; continue; } if (v - RETREAT_VISIT_TTL_MS <= now - ageMs) { delete map[key]; purged += 1; } } return purged; }
export function findRetreatBfsTarget(bot, me, away, opts = {}) { const now = Number(opts.now ?? Date.now()), visited = opts.visited || null, budgetMs = Number.isFinite(Number(opts.budgetMs)) ? Math.max(1, Number(opts.budgetMs)) : (Number.isFinite(Number(opts.deadline)) && Number.isFinite(Number(opts.now)) ? Math.max(1, Math.min(40, Number(opts.deadline) - Number(opts.now))) : 15), cpuDeadline = Date.now() + budgetMs, sx = Math.floor(Number(me?.x)), sy = Math.floor(Number(me?.y)), sz = Math.floor(Number(me?.z)); if (typeof bot?.blockAt !== "function" || ![sx, sy, sz].every(Number.isFinite)) return null;
  const at = (x, y, z) => { try { return bot.blockAt(new Vec3(x, y, z)); } catch { return null; } }, live = (e) => !!e && e !== bot.entity && e.isValid !== false && e.dead !== true && !(Number.isFinite(Number(e.health ?? e.hp)) && Number(e.health ?? e.hp) <= 0), guard = (e) => { const n = normalizeName(e?.name ?? e?.displayName); return n === "piglin" || n === "piglin_brute"; }, gapAt = (x, y, z) => { let best = Infinity; for (const e of Object.values(bot?.entities || {})) { if (!e?.position || !live(e) || !guard(e)) continue; const d = Math.hypot(Number(e.position.x) - x, Number(e.position.y) - y, Number(e.position.z) - z); if (d <= 40 && d < best) best = d; } return best; }, startGap = gapAt(Number(me.x), Number(me.y), Number(me.z)), hotNear = (x, y, z) => { for (const [ax, ay, az] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const nb = at(x + ax, y + ay, z + az); if (!nb || HOT_RE.test(nameOf(nb))) return true; } return false; }, passable = (b) => !!b && b.boundingBox !== "block" && !HOT_RE.test(nameOf(b)) && !GOLD_AGGRO_RE.test(nameOf(b)), safeCell = (x, y, z) => { if (y < 36 || Math.abs(y - sy) > 2 || Math.hypot(x + 0.5 - Number(me.x), z + 0.5 - Number(me.z)) > 12) return false; if (!drySolid(at(x, y - 1, z)) || !passable(at(x, y, z)) || !passable(at(x, y + 1, z))) return false; if (hotNear(x, y, z) || hotNear(x, y + 1, z) || hotNear(x, y - 1, z)) return false; if (!drySolid(at(x, y - 2, z))) { let sup = 0; for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (drySolid(at(x + ox, y - 1, z + oz))) sup += 1; if (sup < 2) return false; } return true; };
  const card = [[1, 0], [-1, 0], [0, 1], [0, -1]], queue = [{ x: sx, y: sy, z: sz }], seen = new Set([retreatCellKey(sx, sy, sz)]); let bestHigh = null, bestHighD = Infinity, bestAny = null, bestAnyD = Infinity, nodes = 0;
  while (queue.length && nodes < 100 && Date.now() <= cpuDeadline) { const cur = queue.shift(); nodes += 1; for (const [ox, oz] of card) for (const dy of [0, 1, -1]) { if (nodes + queue.length >= 100) break; const nx = cur.x + ox, ny = cur.y + dy, nz = cur.z + oz, key = retreatCellKey(nx, ny, nz); if (seen.has(key)) continue; if (dy === 1 && !passable(at(cur.x, cur.y + 2, cur.z))) continue; if (dy === -1 && !passable(at(nx, ny + 2, nz))) continue; seen.add(key); if (!safeCell(nx, ny, nz)) continue; const px = nx + 0.5, pz = nz + 0.5, d = Math.hypot(px - Number(me.x), ny - Number(me.y), pz - Number(me.z)), g = gapAt(px, ny, pz); if (!retreatCellBlocked(visited, nx, ny, nz, now) && g >= startGap + 1.5) { if (g > RETREAT_GUARD_RADIUS + 0.5) { if (d < bestHighD) { bestHighD = d; bestHigh = { x: px, y: ny, z: pz }; } } else if (d < bestAnyD) { bestAnyD = d; bestAny = { x: px, y: ny, z: pz }; } } queue.push({ x: nx, y: ny, z: nz }); } }
  return bestHigh || bestAny; }

export function piglinApproachKey(piglin) {
  if (piglin?.id != null) return `id:${piglin.id}`;
  const p = piglin?.position;
  if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.z))) return null;
  return `pos:${Math.round(Number(p.x))},${Math.round(Number(p.z))}`;
}

export function pruneApproachFails(course, now = Date.now()) {
  if (!course || typeof course !== "object") return {};
  const map = course._piglinApproachFails && typeof course._piglinApproachFails === "object" && !Array.isArray(course._piglinApproachFails) ? course._piglinApproachFails : (course._piglinApproachFails = {});
  for (const key of Object.keys(map)) {
    const rec = map[key];
    const at = Number(rec && typeof rec === "object" ? rec.at : rec);
    if (!(now - at <= APPROACH_FAIL_TTL_MS)) delete map[key];
  }
  return map;
}

export function recordApproachFail(course, key, now = Date.now()) {
  if (!course || typeof course !== "object" || !key) return 0;
  const map = pruneApproachFails(course, now), prev = map[key];
  const fails = (prev && typeof prev === "object" ? Number(prev.fails) || 0 : 0) + 1;
  map[key] = { fails, at: now };
  return fails;
}

export function clearApproachFail(course, key) {
  if (!course || typeof course !== "object" || !key) return;
  if (course._piglinApproachFails && typeof course._piglinApproachFails === "object") delete course._piglinApproachFails[key];
}
