import { Vec3 } from "vec3";
import { normalizeName } from "../../planner/snapshot.js";
export const SCOUT_CARVE_RE = /^(netherrack|basalt|smooth_basalt|blackstone|polished_blackstone|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/;
export const CARDS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SIDE = /^(lava|flowing_lava|fire|soul_fire|nether_portal)$/;
const FALLING = /^(gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/;
const AIR = /^(air|cave_air|void_air)$/;
const WET = /^(water|flowing_water|bubble_column|magma_block)$/;
const name = b => normalizeName(b?.name);
const dry = b => b?.boundingBox === "block" && !b.waterlogged && !b.isWaterlogged && !SIDE.test(name(b)) && !WET.test(name(b));
export function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))); } catch { return null; } }
const CLUSTER_WINDOW_MS = 120_000, CLUSTER_RADIUS = 6, CLUSTER_LIMIT = 3, CLUSTER_MACRO_MS = 135_000, CLUSTER_DIR_MS = 120_000;
export function safeHeadroom(bot, { anchor, dy }, cleared = false) {
  if (dy !== 1) return true;
  const { x, y, z } = anchor, roof = blockAt(bot, x, y + 2, z), above = blockAt(bot, x, y + 3, z);
  if ((!AIR.test(name(roof)) && (cleared || !dry(roof) || !SCOUT_CARVE_RE.test(name(roof)))) || !above || SIDE.test(name(above)) || FALLING.test(name(above))) return false;
  return CARDS.every(([dx, dz]) => { const side = blockAt(bot, x + dx, y + 2, z + dz); return side && !SIDE.test(name(side)); });
}
function probeColumn(bot, x, y, z) {
  let gap = 0;
  for (let depth = 1; depth <= 12; depth++) {
    const b = blockAt(bot, x, y - depth, z);
    if (!b) break;
    if (/^(lava|flowing_lava)$/.test(name(b))) return -1;
    if (b.boundingBox === "block") { if (!dry(b)) return 0; const feet = blockAt(bot, x, y, z); return depth === 1 && (AIR.test(name(feet)) || SCOUT_CARVE_RE.test(name(feet))) ? 1 : 0; }
    gap = AIR.test(name(b)) ? gap + 1 : 0;
    if (gap >= 4) return -1;
  }
  return 0;
}

export function abyssExposure(bot, { nx, ny, nz, dx, dz }, cache = new Map()) {
  let abyssExposure = 0, solidMass = 0;
  for (let k = 1; k <= 3; k++) for (let side = -1; side <= 1; side++) {
    const x = nx + dx * k - dz * side, z = nz + dz * k + dx * side, key = `${x},${ny},${z}`;
    if (!cache.has(key)) cache.set(key, probeColumn(bot, x, ny, z));
    const probe = cache.get(key);
    if (probe < 0) abyssExposure++; if (probe > 0) solidMass++;
  }
  return { abyssExposure, solidMass };
}

export function recoveryScore(cand, me, nearAbyss, reorient, gold = null, course = null, now = Date.now()) {
  const { anchor, dy, ny, abyssExposure, solidMass, bfsDist, nx, nz, dx, dz } = cand;
  const dist = Math.hypot(anchor.x + 0.5 - me.x, anchor.y - me.y, anchor.z + 0.5 - me.z);
  let score = dist <= 3.5 ? 3 : dist > 7 ? -6 : 0;
  if (bfsDist != null) score -= Math.min(6, bfsDist * 0.35);
  if (abyssExposure > 0) { score -= (ny <= 46 ? 24 : 12) + (dy <= 0 && ny < 56 ? 6 : 0); return score - 12 - abyssExposure * 14; }
  if (solidMass > 0) score += 6 + solidMass * (reorient ? 2 : 0.7);
  if (dy === 1 && ny < 56 && (me.y <= 48 || nearAbyss || reorient)) score += reorient ? 18 : 10;
  const goldAbove = within => !!gold && Number(gold.y) > me.y && Math.hypot(gold.x - me.x, gold.y - me.y, gold.z - me.z) <= within;
  if (dy === 1 && ny >= 68 && !goldAbove(12)) score -= 70;
  if (dy === 1 && ny >= 74 && !goldAbove(10)) score -= 250;
  if (dy === 0 && ny >= 62 && solidMass > 0) score += 6;
  if (dy === -1 && ny >= 54 && (me.y >= 72 || (gold && gold.y >= 44 && gold.y < me.y - 1))) score += 10;
  if (course?.bannedTunnelDirs && Number(course.bannedTunnelDirs[`${dx},${dz}`]) > now) score -= 120;
  if (gold) {
    const gx = gold.x - me.x, gy = gold.y - me.y, gz = gold.z - me.z, d0 = Math.hypot(gx, gy, gz), d1 = Math.hypot(gold.x - (nx + 0.5), gold.y - ny, gold.z - (nz + 0.5));
    if (d0 <= 14 && Math.abs(gy) <= 6) { const dir = course?.tunnelDir, step = d0 - d1; if (dir && Number(dir.dx) === dx && Number(dir.dz) === dz && step < 0.05) score -= 8; if (step > 0.02) score += 6 + 24 * Math.min(2, step / 1.5); }
  }
  return score;
}
export function gotoBudgetLeft(ctx) { const gb = ctx?.gotoBudget; return !gb || Number(gb.count ?? gb.used ?? 0) < Math.min(2, Number(gb.max ?? 2)); }
export const anchorKey = c => `${c.x},${c.y},${c.z}|*`;

export function clearClusterFails(course, me) {
  const list = course?.clusterFails; if (!Array.isArray(list) || !list.length) return;
  const p = me || {}, n = list.length, avg = f => list.reduce((s, e) => s + e[f], 0) / n;
  if (!Number.isFinite(p.x) || Math.hypot(p.x - avg("x"), (p.y ?? 0) - avg("y"), p.z - avg("z")) >= 4) course.clusterFails = [];
}

function escalateCluster(course, me, now) {
  const list = course.clusterFails || [], near = list.filter(e => Math.hypot(e.x - me.x, e.y - me.y, e.z - me.z) <= CLUSTER_RADIUS);
  if (near.length < CLUSTER_LIMIT) return false;
  const bans = course.tunnelBans ||= {}, dirs = course.bannedTunnelDirs ||= {};
  for (const e of near) {
    for (const base of [{ x: e.ax, y: e.ay, z: e.az }, { x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) }]) {
      for (let ox = -4; ox <= 4; ox++) for (let oz = -4; oz <= 4; oz++) for (let oy = -2; oy <= 2; oy++) bans[anchorKey({ x: base.x + ox, y: base.y + oy, z: base.z + oz })] = now + CLUSTER_MACRO_MS;
    }
    if (e.dirKey) dirs[e.dirKey] = now + CLUSTER_DIR_MS;
  }
  course.tunnelDir = null; course.tunnelActive = false; course.reorientUntil = now + 30_000; course.clusterFails = [];
  return true;
}

export function recordClusterFail(course, pos, anchor, dir, now = Date.now()) {
  if (!course || typeof course !== "object") return false;
  const p = pos || {}, a = anchor || p, dirKey = dir && Number.isFinite(Number(dir.dx)) ? `${Number(dir.dx)},${Number(dir.dz)}` : null;
  clearClusterFails(course, p); const list = (course.clusterFails ||= []);
  for (let i = list.length - 1; i >= 0; i--) if (now - list[i].at > CLUSTER_WINDOW_MS) list.splice(i, 1);
  list.push({ x: Number(p.x), y: Number(p.y), z: Number(p.z), ax: Number(a.x), ay: Number(a.y), az: Number(a.z), dirKey, at: now });
  return escalateCluster(course, p, now);
}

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
  const distance = Math.hypot(anchor.x + 0.5 - before.x, anchor.y - before.y, anchor.z + 0.5 - before.z);
  return distance > 3.5 ? local : [];
}

export function tableDrop(bot, placed) {
  const center = { x: placed.x + 0.5, y: placed.y, z: placed.z + 0.5 };
  let best = center, nearest = 4.5;
  for (const entity of Object.values(bot.entities || {})) {
    const p = entity?.position; if (!p || entity.isValid === false) continue;
    let item; try { item = entity.getDroppedItem?.() || entity.item; } catch { continue; }
    if (item ? name(item) !== "crafting_table" : !/^(item|crafting_table)$/i.test(entity.name || entity.objectType)) continue;
    const d = Math.hypot(p.x - placed.x, p.y - placed.y, p.z - placed.z);
    if (d <= nearest) { best = { x: p.x, y: p.y, z: p.z }; nearest = d; }
  }
  return best;
}

export async function tableStep(bot, ctx, target, pickup, run) {
  const { x, y, z } = target, feet = blockAt(bot, x, y, z);
  if (!gotoBudgetLeft(ctx) || !dry(blockAt(bot, x, y - 1, z))) return false;
  if (!AIR.test(name(blockAt(bot, x, y + 1, z)))) return false;
  if (pickup ? !AIR.test(name(feet)) : name(feet) !== "crafting_table") return false;
  const mv = bot.pathfinder?.movements, canDig = mv?.canDig, gb = ctx.gotoBudget; if (gb) gb.count = Number(gb.count ?? gb.used ?? 0) + 1;
  try {
    if (mv) mv.canDig = false;
    const result = await run({ type: "goto", target, x, y, z, canDig: false, allowWet: false, range: pickup ? 0.6 : 1.5, timeoutMs: pickup ? 1800 : 2500 });
    return result?.ok === true;
  } catch (err) { ctx.log?.(`[nether] crafting_table goto failed: ${err.message}`); return false; } finally { if (mv) mv.canDig = canDig; }
}
