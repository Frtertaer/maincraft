import { detectNetherBiome, isNonPiglinBiome, isPiglinBiome } from "./biome-exit.js";
const FAR_PIGLIN_TTL_MS = 120_000, FAR_PIGLIN_MAX_H = 48, FAR_PIGLIN_MAX_DY = 28, FAR_PIGLIN_MIN_Y = 34;
const FAR_PIGLIN_BAN_ATTEMPTS = 3, PIGLIN_DEPTH_PER_HIT = 60, ENTRY_BACK_PENALTY = -350, ENTRY_FORWARD_BONUS = 80;
const RAY_STEPS = [[6, -600], [12, -400], [20, -250]];
function entityKey(entity) {
  if (entity?.id != null) return `id:${entity.id}`;
  const p = entity?.position;
  return p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))) ? `pos:${Math.round(Number(p.x))},${Math.round(Number(p.y))},${Math.round(Number(p.z))}` : null;
}
function failMap(course) {
  if (!course || typeof course !== "object") return null;
  return course._farPiglinFails && typeof course._farPiglinFails === "object" ? course._farPiglinFails : (course._farPiglinFails = {});
}
function banMap(course) {
  if (!course || typeof course !== "object") return null;
  return course._farPiglinBans && typeof course._farPiglinBans === "object" ? course._farPiglinBans : (course._farPiglinBans = {});
}
function pruneFails(map, now) {
  for (const k of Object.keys(map)) { const at = Number(map[k]?.at ?? 0); if (now - at > FAR_PIGLIN_TTL_MS) delete map[k]; }
}
export function findFarCalmPiglin(bot, state, now = Date.now(), opts = {}) {
  const me = bot?.entity?.position;
  if (!me || !bot || typeof bot !== "object") return null;
  const isCalm = opts?.isCalm, isBanned = opts?.isBanned, isSpooked = opts?.isSpooked;
  let best = null, bestScore = Infinity;
  for (const entity of Object.values(bot?.entities || {})) {
    if (!entity?.position || entity === bot.entity || entity.isValid === false || entity.dead === true) continue;
    const hp = Number(entity.health ?? entity.hp);
    if (Number.isFinite(hp) && hp <= 0) continue;
    if (typeof isCalm !== "function" || !isCalm(entity, bot)) continue;
    const ey = Number(entity.position.y);
    if (!Number.isFinite(ey) || ey < FAR_PIGLIN_MIN_Y) continue;
    const dx = Number(entity.position.x) - Number(me.x), dz = Number(entity.position.z) - Number(me.z);
    const dH = Math.hypot(dx, dz), dy = Math.abs(ey - Number(me.y));
    if (!Number.isFinite(dH) || dH > FAR_PIGLIN_MAX_H) continue;
    if (!Number.isFinite(dy) || dy > FAR_PIGLIN_MAX_DY || Math.hypot(dx, dy, dz) < 0.01) continue;
    if (typeof isBanned === "function" && isBanned(state, entity, now)) continue;
    if (typeof isSpooked === "function" && isSpooked(bot, entity)) continue;
    const score = dH + dy * 1.8 + (ey < 36 ? 40 : ey < 42 ? 10 : 0);
    if (score < bestScore) { bestScore = score; best = entity; }
  }
  return best;
}
export function farPiglinFailCount(course, entity, now = Date.now()) {
  const map = failMap(course), key = entityKey(entity);
  if (!map || !key) return 0;
  pruneFails(map, now);
  return Math.max(0, Number(map[key]?.fails || 0));
}
export function recordFarPiglinFail(course, entity, now = Date.now()) {
  const key = entityKey(entity), map = failMap(course), bans = banMap(course);
  if (!key || !map || !bans) return 0;
  pruneFails(map, now);
  const rec = map[key] && typeof map[key] === "object" ? map[key] : (map[key] = { fails: 0, at: now });
  rec.fails = Math.max(0, Number(rec.fails || 0)) + 1;
  rec.at = now;
  if (rec.fails >= FAR_PIGLIN_BAN_ATTEMPTS) { bans[key] = now + FAR_PIGLIN_TTL_MS; delete map[key]; return rec.fails; }
  return rec.fails;
}
export function clearFarPiglinFail(course, entity) {
  const key = entityKey(entity), map = failMap(course);
  if (key && map) delete map[key];
}
export function farPiglinBlocked(course, entity, now = Date.now()) {
  const key = entityKey(entity), bans = banMap(course);
  if (!key || !bans) return false;
  for (const k of Object.keys(bans)) if (!(Number(bans[k]) > now)) delete bans[k];
  return Number(bans[key]) > now;
}
export function piglinBiomeRayPenalty(bot, me, dx, dz) {
  const result = { penalty: 0, hitsNonPiglin: false, piglinHits: 0 };
  if (!bot || !me) return result;
  const vx = Number(dx) || 0, vz = Number(dz) || 0, len = Math.hypot(vx, vz);
  if (!(len > 1e-6)) return result;
  const ux = vx / len, uz = vz / len;
  for (const [r, nonPenalty] of RAY_STEPS) {
    const biome = detectNetherBiome(bot, { x: Number(me.x) + ux * r, y: Number(me.y), z: Number(me.z) + uz * r });
    if (isNonPiglinBiome(biome)) { result.penalty += nonPenalty; result.hitsNonPiglin = true; }
    else if (isPiglinBiome(biome)) { result.penalty += PIGLIN_DEPTH_PER_HIT; result.piglinHits += 1; }
  }
  return result;
}
export function piglinDepthBearingScore(bot, course, me, dx, dz) {
  const ray = piglinBiomeRayPenalty(bot, me, dx, dz);
  let score = ray.penalty;
  const entry = course?._piglinEntryDir;
  if (!entry) return score;
  const ex = Number(entry.dx) || 0, ez = Number(entry.dz) || 0, en = Math.hypot(ex, ez);
  const vx = Number(dx) || 0, vz = Number(dz) || 0, vn = Math.hypot(vx, vz);
  if (!(en > 1e-6) || !(vn > 1e-6)) return score;
  const dot = (ex * vx + ez * vz) / (en * vn);
  if (dot < -0.5) score += ENTRY_BACK_PENALTY;
  else if (dot >= 0) score += ENTRY_FORWARD_BONUS * dot;
  return score;
} export function findFarStepTarget(bot, me, targetPos, opts = {}) { const atFn = typeof opts?.at === "function" ? opts.at : null; if (!atFn || !me || !targetPos) return null; const memo = new Map(), at = (x, y, z) => { const k = `${x},${y},${z}`; if (!memo.has(k)) memo.set(k, atFn(x, y, z)); return memo.get(k); }; const mx = Math.floor(Number(me.x)), my = Math.floor(Number(me.y)), mz = Math.floor(Number(me.z)), tx0 = Number(targetPos.x), ty0 = Number(targetPos.y), tz0 = Number(targetPos.z); if (![mx, my, mz, tx0, ty0, tz0].every(Number.isFinite)) return null; const visited = opts?.visited, now = opts?.now ?? Date.now(), nmOf = (b) => String(b?.name ?? "").replace(/^minecraft:/, "").toLowerCase(), dryRe = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|gravel|sand)$/, hotRe = /^(lava|flowing_lava|fire|soul_fire|magma_block|nether_portal)$/; const n6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]], card = [[1, 0], [-1, 0], [0, 1], [0, -1]], drySolid = (b) => !!b && b.boundingBox === "block" && !dryRe.test(nmOf(b)), openSafe = (b) => !!b && b.boundingBox !== "block" && !dryRe.test(nmOf(b)), nbrOk = (x, y, z) => n6.every(([ax, ay, az]) => { const nb = at(x + ax, y + ay, z + az); return !!nb && !hotRe.test(nmOf(nb)); }), hotCol = (x, y, z) => { for (let k = 1; k <= 6; k++) { const b = at(x, y - k, z); if (!b || hotRe.test(nmOf(b))) return false; } return true; }; const curDist = Math.hypot(Number(me.x) - tx0, Number(me.y) - ty0, Number(me.z) - tz0), seen = new Set([`${mx},${my},${mz}`]), queue = [{ x: mx, y: my, z: mz }], deadline = Date.now() + 12; let qi = 0, nodes = 0, best = null, bestScore = Infinity; while (qi < queue.length && nodes < 80 && Date.now() <= deadline) { const cur = queue[qi++]; nodes += 1; for (const [ox, oz] of card) for (const sdy of [0, 1, -1]) { const nx = cur.x + ox, ny = cur.y + sdy, nz = cur.z + oz, cx = nx + 0.5, cz = nz + 0.5, dH = Math.hypot(cx - Number(me.x), cz - Number(me.z)); if (dH > 8 || ny < 36 || Math.abs(ny - my) > 3) continue; if (sdy === 1 && !openSafe(at(cur.x, cur.y + 2, cur.z))) continue; if (sdy === -1 && !openSafe(at(nx, ny + 2, nz))) continue; const key = `${nx},${ny},${nz}`; if (seen.has(key)) continue; const feet = at(nx, ny, nz), head = at(nx, ny + 1, nz); if (!openSafe(feet) || !openSafe(head)) continue; seen.add(key); const floor = at(nx, ny - 1, nz), keyVisited = !!visited && Number(visited[key]) > now; let safe = drySolid(floor) && nbrOk(nx, ny - 1, nz) && nbrOk(nx, ny, nz) && nbrOk(nx, ny + 1, nz); if (safe && !drySolid(at(nx, ny - 2, nz))) { let sides = 0; for (const [ax, az] of card) if (drySolid(at(nx + ax, ny - 1, nz + az))) sides += 1; if (sides < 2) safe = false; } if (safe && !keyVisited && dH >= 1.5) { const candDist = Math.hypot(cx - tx0, ny - ty0, cz - tz0); if (candDist <= curDist - 1.0) { const score = candDist + Math.abs(ny - ty0) * 0.5; if (score < bestScore) { bestScore = score; best = { x: cx, y: ny, z: cz, key }; } } } if (safe || hotCol(nx, ny, nz)) queue.push({ x: nx, y: ny, z: nz }); } } return best; }
