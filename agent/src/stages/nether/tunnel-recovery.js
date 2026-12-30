import { Vec3 } from "vec3"; import { normalizeName } from "../../planner/snapshot.js";
export const SCOUT_CARVE_RE = /^(netherrack|basalt|smooth_basalt|blackstone|polished_blackstone|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/;
export const CARDS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SIDE = /^(lava|flowing_lava|fire|soul_fire|nether_portal)$/, FALLING = /^(gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/, AIR = /^(air|cave_air|void_air)$/, WET = /^(water|flowing_water|bubble_column|magma_block)$/;
const name = b => normalizeName(b?.name), dry = b => b?.boundingBox === "block" && !b.waterlogged && !b.isWaterlogged && !SIDE.test(name(b)) && !WET.test(name(b));
export function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))); } catch { return null; } }
const CLUSTER_WINDOW_MS = 120_000, CLUSTER_RADIUS = 6, CLUSTER_LIMIT = 3, CLUSTER_MACRO_MS = 135_000, CLUSTER_DIR_MS = 120_000, DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]], MACRO_RADIUS = 16, MACRO_WINDOW_MS = 240_000, ESCAPE_TTL_MS = 180_000;
export function safeHeadroom(bot, { anchor, dy }, cleared = false) {
  if (dy !== 1) return true; const { x, y, z } = anchor, roof = blockAt(bot, x, y + 2, z), above = blockAt(bot, x, y + 3, z);
  if ((!AIR.test(name(roof)) && (cleared || !dry(roof) || !SCOUT_CARVE_RE.test(name(roof)))) || !above || SIDE.test(name(above)) || FALLING.test(name(above))) return false;
  return CARDS.every(([dx, dz]) => { const side = blockAt(bot, x + dx, y + 2, z + dz); return side && !SIDE.test(name(side)); }); }
function probeColumn(bot, x, y, z) { let gap = 0;
  for (let depth = 1; depth <= 12; depth++) {
    const b = blockAt(bot, x, y - depth, z); if (!b) break; if (/^(lava|flowing_lava)$/.test(name(b))) return -1;
    if (b.boundingBox === "block") { if (!dry(b)) return 0; const feet = blockAt(bot, x, y, z); return depth === 1 && (AIR.test(name(feet)) || SCOUT_CARVE_RE.test(name(feet))) ? 1 : 0; }
    gap = AIR.test(name(b)) ? gap + 1 : 0; if (gap >= 4) return -1;
  } return 0; }
export function abyssExposure(bot, { nx, ny, nz, dx, dz }, cache = new Map()) { let abyssExposure = 0, solidMass = 0;
  for (let k = 1; k <= 3; k++) for (let side = -1; side <= 1; side++) {
    const x = nx + dx * k - dz * side, z = nz + dz * k + dx * side, key = `${x},${ny},${z}`; if (!cache.has(key)) cache.set(key, probeColumn(bot, x, ny, z));
    const probe = cache.get(key); if (probe < 0) abyssExposure++; if (probe > 0) solidMass++;
  } return { abyssExposure, solidMass }; }
export function recoveryScore(cand, me, nearAbyss, reorient, gold = null, course = null, now = Date.now()) { const { anchor, dy, ny, abyssExposure, solidMass, bfsDist, nx, nz, dx, dz } = cand, dist = Math.hypot(anchor.x + 0.5 - me.x, anchor.y - me.y, anchor.z + 0.5 - me.z);
  let score = dist <= 3.5 ? 3 : dist > 7 ? -6 : 0; if (bfsDist != null) score -= Math.min(6, bfsDist * 0.35);
  if (abyssExposure > 0) { score -= (ny <= 46 ? 24 : 12) + (dy <= 0 && ny < 56 ? 6 : 0); return score - 12 - abyssExposure * 14; }
  if (solidMass > 0) score += 6 + solidMass * (reorient ? 2 : 0.7);
  if (dy === 1 && ny < 56 && (me.y <= 48 || nearAbyss || reorient)) score += reorient ? 18 : 10;
  const goldAbove = within => !!gold && Number(gold.y) > me.y && Math.hypot(gold.x - me.x, gold.y - me.y, gold.z - me.z) <= within;
  if (dy === 1 && ny >= 68 && !goldAbove(12)) score -= 70;
  if (dy === 1 && ny >= 74 && !goldAbove(10)) score -= 250;
  if (dy === 0 && ny >= 62 && solidMass > 0) score += 6;
  if (dy === -1 && ny >= 54 && (me.y >= 72 || (gold && gold.y >= 44 && gold.y < me.y - 1))) score += 10;
  if (course?.bannedTunnelDirs && Number(course.bannedTunnelDirs[`${dx},${dz}`]) > now) score -= 120; { const cs = course?.carvedSectors?.[`${Math.floor(nx / 8)}_${Math.floor(nz / 8)}`], cg = course?.committedGoldTarget; if (cs && Number(cs.count) >= 4 && now - Number(cs.at || 0) <= 300_000 && !(cg && Math.hypot(Number(cg.x) - me.x, Number(cg.y) - me.y, Number(cg.z) - me.z) <= 8)) score -= 32; }
  if (gold) {
    const gx = gold.x - me.x, gy = gold.y - me.y, gz = gold.z - me.z, d0 = Math.hypot(gx, gy, gz), d1 = Math.hypot(gold.x - (nx + 0.5), gold.y - ny, gold.z - (nz + 0.5));
    if (d0 <= 14 && Math.abs(gy) <= 6) { const dir = course?.tunnelDir, step = d0 - d1; if (dir && Number(dir.dx) === dx && Number(dir.dz) === dz && step < 0.05) score -= 8; if (step > 0.02) score += 6 + 24 * Math.min(2, step / 1.5); }
  } return score; }
export function gotoBudgetLeft(ctx) { const gb = ctx?.gotoBudget; return !gb || Number(gb.count ?? gb.used ?? 0) < Math.min(2, Number(gb.max ?? 2)); }
export const anchorKey = c => `${c.x},${c.y},${c.z}|*`;
export function recordMacroStall(course, pos, kind, now = Date.now()) {
  if (!course || typeof course !== "object" || !pos || !Number.isFinite(Number(pos.x))) return false;
  const x = Number(pos.x), y = Number(pos.y ?? 0), z = Number(pos.z); let m = course.macroStall && typeof course.macroStall === "object" ? course.macroStall : null;
  if (m && (now - Number(m.at || 0) > MACRO_WINDOW_MS || (Math.hypot(x - m.ax, y - m.ay, z - m.az) >= 18 && !(course.visitedSectors && typeof course.visitedSectors === "object" && Number(course.visitedSectors[`${Math.floor(x / 8)}_${Math.floor(z / 8)}`]) > 0)))) m = null;
  if (!m) m = course.macroStall = { ax: x, ay: y, az: z, fails: 0, at: now, lastProgressAt: now, carves: 0, kind: "" };
  if (Math.hypot(x - m.ax, y - m.ay, z - m.az) <= MACRO_RADIUS) m.fails = Number(m.fails || 0) + 1; m.lastFailAt = now; m.kind = String(kind || ""); return m.fails; }
export function macroStallFails(course, now = Date.now()) { const m = course?.macroStall; return !m || typeof m !== "object" || now - Number(m.at || 0) > MACRO_WINDOW_MS ? 0 : Number(m.fails || 0); }
export function clearMacroStall(course) { if (course && typeof course === "object") course.macroStall = null; }
export function noteMacroCarve(course, pos, carved, now = Date.now()) { const ok = course && typeof course === "object" && pos && Number(carved) >= 1; if (ok) { const k = `${Math.floor(Number(pos.x) / 8)}_${Math.floor(Number(pos.z) / 8)}`, map = course.carvedSectors ||= {}, cs = map[k]; if (!cs || now - Number(cs.at || 0) > 300_000) map[k] = { count: Number(carved), at: now }; else { cs.count = Number(cs.count || 0) + Number(carved); cs.at = now; } }
  const m = course?.macroStall; if (!m || typeof m !== "object" || !ok) return false; m.carves = Number(m.carves || 0) + Number(carved); const sk = `${Math.floor(Number(pos.x) / 8)}_${Math.floor(Number(pos.z) / 8)}`, vs = course.visitedSectors, fresh = !(vs && typeof vs === "object" && Number(vs[sk]) > 0);
  if (m.carves >= 4 && Math.hypot(Number(pos.x) - m.ax, Number(pos.y ?? m.ay) - m.ay, Number(pos.z) - m.az) >= 6 && fresh) { (course.visitedSectors ||= {})[sk] = now; course.macroStall = null; return true; } return false; }
export function isOpenCavernExposed(bot, me) {
  if (!bot?.blockAt || !me) return false;
  const x = Math.floor(me.x), y = Math.floor(me.y), z = Math.floor(me.z), at = (dx, dy, dz) => blockAt(bot, x + dx, y + dy, z + dz), hot = b => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(name(b));
  let open = 0, total = 0, walls = 0; for (const [ux, uz] of DIR8) for (let s = 2; s <= 5; s++) {
    total++; let gap = 0, drop = false;
    for (let d = 1; d <= 6; d++) { const b = at(ux * s, -d, uz * s); if (!b) { gap = 4; break; } if (/^(lava|flowing_lava)$/.test(name(b))) { drop = true; break; } if (b.boundingBox === "block") break; gap++; }
    if (drop || gap >= 4) open++; }
  for (const [dx, dz] of CARDS) for (const dy of [0, 1]) { const b = at(dx, dy, dz); if (b && b.boundingBox === "block" && !hot(b)) walls++; }
  return total > 0 && open / total >= 0.6 && walls <= 1; }
function sectorAbyss(bot, x, y, z, dx, dz) {
  for (let s = 1; s <= 6; s++) { const px = x + dx * s, pz = z + dz * s, floor = blockAt(bot, px, y - 1, pz), feet = blockAt(bot, px, y, pz);
    if (/^(lava|flowing_lava)$/.test(name(floor)) || /^(lava|flowing_lava)$/.test(name(feet))) return true;
    if (floor && dry(floor) && AIR.test(name(feet))) return false; if (feet && feet.boundingBox === "block") return false;
  } return true; }
export function openCavernSectors(bot, me) {
  if (!bot?.blockAt || !me) return []; const x = Math.floor(me.x), y = Math.floor(me.y), z = Math.floor(me.z), out = [];
  for (let slot = 0; slot < 8; slot++) { const [dx, dz] = DIR8[slot]; if (sectorAbyss(bot, x, y, z, dx, dz)) out.push(slot); } return out; }
export function banOpenCavernEscalation(bot, me, course, now = Date.now(), ttlMs = ESCAPE_TTL_MS) {
  if (!course || typeof course !== "object" || !me) return [];
  const slots = openCavernSectors(bot, me), bearings = course.scoutBearingBans ||= {}, dirs = course.bannedTunnelDirs ||= {}, x = Math.floor(me.x), y = Math.floor(me.y), z = Math.floor(me.z);
  for (const slot of slots) bearings[slot] = now + ttlMs;
  for (const [dx, dz] of CARDS) if (sectorAbyss(bot, x, y, z, dx, dz)) dirs[`${dx},${dz}`] = now + ttlMs; return slots; }
function rockWallDir(bot, c) {
  for (const [dx, dz] of CARDS) {
    const f = blockAt(bot, c.x + dx, c.y, c.z + dz), h = blockAt(bot, c.x + dx, c.y + 1, c.z + dz);
    if ((SCOUT_CARVE_RE.test(name(f)) || SCOUT_CARVE_RE.test(name(h))) && abyssExposure(bot, { nx: c.x, ny: c.y, nz: c.z, dx, dz }).abyssExposure === 0) return [dx, dz];
  } return null; }
export function isRockWallCell(bot, me) { return !!(bot?.blockAt && me && rockWallDir(bot, { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) })); }
export function nearestRockWallCell(bot, cells, me) {
  let best = null, bestD = Infinity;
  for (const c of cells || []) { if (!rockWallDir(bot, c)) continue; const d = Math.hypot(c.x + 0.5 - me.x, c.y - me.y, c.z + 0.5 - me.z);
    if (d < bestD) { bestD = d; best = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }; } }
  return best; }
export function clearClusterFails(course, me) {
  const list = course?.clusterFails; if (!Array.isArray(list) || !list.length) return;
  const p = me || {}, n = list.length, avg = f => list.reduce((s, e) => s + e[f], 0) / n;
  if (!Number.isFinite(p.x) || Math.hypot(p.x - avg("x"), (p.y ?? 0) - avg("y"), p.z - avg("z")) >= 4) course.clusterFails = []; }
function escalateCluster(course, me, now) {
  const list = course.clusterFails || [], near = list.filter(e => Math.hypot(e.x - me.x, e.y - me.y, e.z - me.z) <= CLUSTER_RADIUS);
  if (near.length < CLUSTER_LIMIT) return false;
  const bans = course.tunnelBans ||= {}, dirs = course.bannedTunnelDirs ||= {};
  for (const e of near) {
    for (const base of [{ x: e.ax, y: e.ay, z: e.az }, { x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) }]) {
      for (let ox = -4; ox <= 4; ox++) for (let oz = -4; oz <= 4; oz++) for (let oy = -2; oy <= 2; oy++) bans[anchorKey({ x: base.x + ox, y: base.y + oy, z: base.z + oz })] = now + CLUSTER_MACRO_MS; }
    if (e.dirKey) dirs[e.dirKey] = now + CLUSTER_DIR_MS; }
  course.tunnelDir = null; course.tunnelActive = false; course.reorientUntil = now + 30_000; course.clusterFails = []; return true; }
export function recordClusterFail(course, pos, anchor, dir, now = Date.now()) {
  if (!course || typeof course !== "object") return false;
  recordMacroStall(course, pos || anchor, "cluster", now);
  const p = pos || {}, a = anchor || p, dirKey = dir && Number.isFinite(Number(dir.dx)) ? `${Number(dir.dx)},${Number(dir.dz)}` : null;
  clearClusterFails(course, p); const list = (course.clusterFails ||= []);
  for (let i = list.length - 1; i >= 0; i--) if (now - list[i].at > CLUSTER_WINDOW_MS) list.splice(i, 1);
  list.push({ x: Number(p.x), y: Number(p.y), z: Number(p.z), ax: Number(a.x), ay: Number(a.y), az: Number(a.z), dirKey, at: now });
  return escalateCluster(course, p, now); }
export function recoverApproach(course, anchor, frontier, before, after, result) {
  const message = `${result?.message || ""} ${result?.reason || ""}`;
  if (!/pathfinder[ _-]*timeout|no[ _-]*path/i.test(message) || /goal superseded/i.test(message)) return [];
  const now = Date.now(), bans = course.tunnelBans ||= {};
  for (const key of Object.keys(bans)) if (bans[key] <= now) delete bans[key];
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 1; dy++) bans[anchorKey({ x: anchor.x + dx, y: anchor.y + dy, z: anchor.z + dz })] = now + 105_000;
  course.approachTimeouts = (Number(course.approachTimeouts) || 0) + 1;
  const escalated = recordClusterFail(course, after, anchor, course.tunnelDir, now);
  const local = frontier.filter(({ anchor: a }) => !(bans[anchorKey(a)] > now) && Math.abs(a.y - after.y) <= 1 && Math.hypot(a.x + 0.5 - after.x, a.z + 0.5 - after.z) <= 4);
  if (course.approachTimeouts >= 2 || !local.length) { course.tunnelDir = null; course.reorientUntil = now + 30_000; }
  if (escalated) return [];
  const distance = Math.hypot(anchor.x + 0.5 - before.x, anchor.y - before.y, anchor.z + 0.5 - before.z); return distance > 3.5 ? local : []; }
export function tableDrop(bot, placed) {
  const center = { x: placed.x + 0.5, y: placed.y, z: placed.z + 0.5 }; let best = center, nearest = 4.5;
  for (const entity of Object.values(bot.entities || {})) {
    const p = entity?.position; if (!p || entity.isValid === false) continue;
    let item; try { item = entity.getDroppedItem?.() || entity.item; } catch { continue; }
    if (item ? name(item) !== "crafting_table" : !/^(item|crafting_table)$/i.test(entity.name || entity.objectType)) continue;
    const d = Math.hypot(p.x - placed.x, p.y - placed.y, p.z - placed.z); if (d <= nearest) { best = { x: p.x, y: p.y, z: p.z }; nearest = d; } }
  return best; }
export async function tableStep(bot, ctx, target, pickup, run) {
  const { x, y, z } = target, feet = blockAt(bot, x, y, z);
  if (!gotoBudgetLeft(ctx) || !dry(blockAt(bot, x, y - 1, z))) return false;
  if (!AIR.test(name(blockAt(bot, x, y + 1, z)))) return false;
  if (pickup ? !AIR.test(name(feet)) : name(feet) !== "crafting_table") return false;
  const mv = bot.pathfinder?.movements, canDig = mv?.canDig, gb = ctx.gotoBudget; if (gb) gb.count = Number(gb.count ?? gb.used ?? 0) + 1;
  try { if (mv) mv.canDig = false;
    const result = await run({ type: "goto", target, x, y, z, canDig: false, allowWet: false, range: pickup ? 0.6 : 1.5, timeoutMs: pickup ? 1800 : 2500 });
    return result?.ok === true;
  } catch (err) { ctx.log?.(`[nether] crafting_table goto failed: ${err.message}`); return false; } finally { if (mv) mv.canDig = canDig; } }
