import { inventoryCounts, normalizeName } from "../../planner/snapshot.js"; import { scanGoldCached, goldCombatActive, noteNetherPerf } from "./gold-scan.js";
import { blockAt, noteMacroCarve, recordMacroStall } from "./tunnel-recovery.js"; import { committedPick, noteVisitedSector, trackCommittedProgress } from "./cavern-escape.js";

const cellKey = p => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); const oreDistance = (ore, me) => Math.hypot(Number(ore.x) + 0.5 - Number(me.x), Number(ore.y) - Number(me.y), Number(ore.z) + 0.5 - Number(me.z));
const bearing = (dx, dz) => (Math.round(Math.atan2(dz, dx) * 4 / Math.PI) + 8) % 8; const guardPig = n => { const x = normalizeName(n); return x === "piglin" || x === "piglin_brute"; }; const aliveMob = e => !!e && e.isValid !== false && e.dead !== true && !(Number.isFinite(Number(e.health ?? e.hp)) && Number(e.health ?? e.hp) <= 0); const nearPiglin = (bot, ore, r = 17) => { const pos = ore?.position || ore; if (!bot?.entities || !pos) return false; for (const e of Object.values(bot.entities)) { if (!e?.position || e === bot.entity || !aliveMob(e) || !guardPig(e?.name ?? e?.displayName)) continue; if (Math.hypot(Number(e.position.x) - Number(pos.x), Number(e.position.y) - Number(pos.y), Number(e.position.z) - Number(pos.z)) <= r) return true; } return false; }; const restocking = (ctx, course) => ctx?.state?._plannerPiglinScout?._barterGoldRestock?.active === true || ctx?.state?._barterGoldRestock?.active === true || course?._barterGoldRestock?.active === true; export const guardPiglinNear = (bot, p, r = 32) => nearPiglin(bot, p, r); export const goldBubbleBlocked = (bot, me, p) => !!p && nearPiglin(bot, me, 32) && nearPiglin(bot, p, 16); export function clearCompromisedGoldTarget(bot, course) { if (!course || typeof course !== "object") return null; const rec = course.committedGoldTarget; if (rec && nearPiglin(bot, rec, 17)) course.committedGoldTarget = null; return course.committedGoldTarget; }

function scanGold(bot, me, owner, now = Date.now()) {
  if (!me) return [];
  const fallback = () => { if (typeof bot?.findBlocks !== "function") return []; try { const hits = bot.findBlocks({ matching: b => normalizeName(b?.name) === "nether_gold_ore", maxDistance: 40, count: 128 }); return (hits || []).map(hit => hit?.position || hit).filter(p => p && distance(p, me) <= 40); } catch { return []; } };
  return scanGoldCached(bot, me, owner, now, fallback, 40, 128);
}

function hasBfsCellNear(bfs, ore, reach, height) {
  return bfs.cells.some(cell => Math.abs(cell.y - ore.y) <= height && distance(cell, ore) <= reach);
}

/** Rebuild the temporary overlay on the two equipment blacklists each tick. */
export function syncGoldReachabilityBans(bot, ctx, bfsFn) {
  const state = ctx?.state, me = bot?.entity?.position;
  if (!state || !me) return;
  if (goldCombatActive(bot)) return;
  const t0 = Date.now();
  const ores = scanGold(bot, me, state, t0);
  const masked = state._goldRouteMaskedKeys ||= {};
  const previous = state._goldRouteMaskUntil;
  // A dig failure can replace either expiry between ticks. Only undo our own writes.
  for (const key of Object.keys(masked)) {
    if (previous && state._oreFailBan?.[key] === previous) delete state._oreFailBan[key];
    if (previous && state.memory?.unreachableIronOres?.[key] === previous) delete state.memory.unreachableIronOres[key];
    delete masked[key];
  }
  if (!ores.length) { noteNetherPerf(state, ctx?.log, "syncGoldReachabilityBans", Date.now() - t0, t0); return; }
  const bfs = bfsFn(bot, me, null, 256);
  const now = Date.now(), until = state._goldRouteMaskUntil = now + 300_000;
  const fail = state._oreFailBan ||= {};
  const memory = (state.memory ||= {}).unreachableIronOres ||= {};
  for (const ore of ores) {
    const key = cellKey(ore);
    if (fail[key] > now || memory[key] > now) continue;
    if (normalizeName(blockAt(bot, ore.x, ore.y, ore.z)?.name) !== "nether_gold_ore") { fail[key] = memory[key] = until; masked[key] = true; continue; }
    if (Math.abs(ore.y - me.y) <= 4 && hasBfsCellNear(bfs, ore, 4.2, 3)) continue;
    fail[key] = memory[key] = until;
    masked[key] = true;
  }
  noteNetherPerf(state, ctx?.log, "syncGoldReachabilityBans", Date.now() - t0, t0);
}

export function banScoutBearing(course, slot, now, ttlMs = 90_000) {
  const prev = Number(course.bearingFailAt?.[slot]) || 0, ttl = ttlMs === 90_000 && prev && now - prev <= 300_000 ? 180_000 : ttlMs; (course.bearingFailAt ||= {})[slot] = now; (course.scoutBearingBans ||= {})[slot] = now + ttl;
}

export function nextUnbannedBearing(course, startSlot, now) {
  for (let i = 0; i < 8; i++) {
    const slot = (startSlot + i) % 8;
    if (!(course.scoutBearingBans?.[slot] > now)) return slot;
  }
  return null;
}

export function countActiveBearingBans(course, now) {
  return Object.values(course.scoutBearingBans || {}).filter(until => until > now).length;
}

export function scoutGoldTotal(bot) {
  const { exact } = inventoryCounts(bot);
  return (exact.gold_nugget || 0) + 9 * ((exact.gold_ingot || 0) + (exact.raw_gold || 0) +
    (exact.nether_gold_ore || 0) + 9 * (exact.gold_block || 0));
}

export function updateShelfProgress(course, me, goldTotal, now) {
  const anchor = course.shelfProgress;
  if (!anchor || Math.hypot(me.x - anchor.x, me.z - anchor.z) >= 8 || goldTotal > anchor.lastGold) {
    if (anchor && goldTotal > anchor.lastGold) course.goldTunnelProgress = null;
    if (anchor && goldTotal > anchor.lastGold) course.clusterFails = []; if (anchor && goldTotal > anchor.lastGold) course.macroStall = null;
    course.shelfProgress = { x: me.x, y: me.y, z: me.z, at: now, steps: anchor ? 0 : 1, lastGold: goldTotal };
    if (anchor) course.goldScoutTimeouts = 0;
  } else {
    anchor.steps++;
    anchor.lastGold = goldTotal;
  }
}

export function isShelfStalled(course, now) {
  return course.goldScoutTimeouts >= 2 || course.shelfProgress?.steps >= 5 || countActiveBearingBans(course, now) >= 6;
}

export function scoutBearings(bot, course, me, goldScout, now = Date.now()) {
  if (goldScout) updateShelfProgress(course, me, scoutGoldTotal(bot), now);
  const stalled = goldScout && isShelfStalled(course, now);
  const slotOf = p => bearing(p.x - me.x, p.z - me.z);
  const banned = slot => goldScout && course.scoutBearingBans?.[slot] > now;
  const start = goldScout ? nextUnbannedBearing(course, course.bearing ?? course.slot ?? 0, now) : course.slot; if (goldScout && start != null) course.bearing = start;
  // Keep the ray centered in the chosen sector when rotating past a failure.
  const offset = goldScout && countActiveBearingBans(course, now) ? 0 : ((course.ring || 0) % 2) * Math.PI / 8;
  return { stalled, slotOf, banned, angle: (start % 8) * Math.PI / 4 + offset };
}

export function alternateBearings(first, rotate) {
  const slots = Array.from({ length: 8 }, (_, i) => i);
  if (rotate) return slots.map(i => (first + i) % 8);
  return [first, ...slots.filter(i => i !== first)];
}

export function recordScoutMove(bot, course, slot, result, zeroMove, end, now = Date.now()) {
  const anchor = course.shelfProgress || {}, failed = zeroMove || !result?.ok;
  if (failed) {
    banScoutBearing(course, slot, now);
    course.goldScoutTimeouts = (course.goldScoutTimeouts || 0) + 1;
    recordMacroStall(course, end || anchor, "gold-scout", now); }
  course.bearing = nextUnbannedBearing(course, (Number(slot) + 1) % 8, now); if (end) noteVisitedSector(course, end, now);
  if (end && Math.hypot(end.x - anchor.x, end.z - anchor.z) >= 8) updateShelfProgress(course, end, scoutGoldTotal(bot), now);
}

// No wall and no safe long ray. Change the launch point within the dry pocket.
export function shelfStep(course, me, cells, safe, now = Date.now()) {
  const tried = course.shelfSteps ||= {};
  let step = null;
  for (const key of Object.keys(tried)) if (tried[key] <= now) delete tried[key];
  for (const c of cells) {
    if (c.bfsDist > 4) break;
    const key = cellKey(c);
    if (tried[key] > now || course.zeroMoveBans?.[key] > now) continue;
    const p = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 };
    const dx = p.x - me.x, dz = p.z - me.z, d = Math.hypot(dx, dz);
    if (d < 2.5 || d > 3.5 || !safe(p, dx / d, dz / d)) continue;
    if (course.scoutBearingBans?.[bearing(dx, dz)] > now) {
      step ||= p;
      continue;
    }
    step = p;
    break;
  }
  if (step) tried[cellKey(step)] = now + 45_000;
  return step;
}

export function behindOrigin(ore, me, origin) {
  if (!origin) return false;
  const dx = me.x - origin.x, dz = me.z - origin.z;
  return Math.hypot(dx, dz) >= 12 && (ore.x - me.x) * dx + (ore.z - me.z) * dz < 0;
}

function openFaces(bot, ore) {
  let open = 0;
  for (const axis of ["x", "y", "z"]) for (const step of [-1, 1]) {
    const p = { ...ore, [axis]: ore[axis] + step };
    if (/^(air|cave_air|void_air)$/.test(normalizeName(blockAt(bot, p.x, p.y, p.z)?.name))) open++;
  }
  return open;
}

/** Walking masks deliberately do not exclude ore on the far side of a wall. */
export function pickTunnelGoldTarget(bot, ctx, now = Date.now(), course = ctx?.state?._plannerGoldScout || ctx?.state?._plannerScoutCourse || {}) {
  const me = bot?.entity?.position, bans = course.goldTunnelBans || {}, t0 = Date.now();
  for (const key of Object.keys(bans)) if (bans[key] <= now) delete bans[key];
  const staleRec = course.committedGoldTarget; if (staleRec && (behindOrigin(staleRec, me, course.macroEscapeOrigin) || behindOrigin(staleRec, me, course.portalPos) || Number(staleRec.stalls || 0) >= 4)) course.committedGoldTarget = null; const restockOn = restocking(ctx, course); if (course.committedGoldTarget && nearPiglin(bot, course.committedGoldTarget, 17)) course.committedGoldTarget = null;
  let best = null, bestScore = -Infinity, belt = null, beltScore = -Infinity; const scores = new Map();
  for (const ore of scanGold(bot, me, ctx?.state || course, now)) {
    const key = cellKey(ore), dy = ore.y - me.y, d = oreDistance(ore, me);
    if (d > 36 || bans[key] > now || ctx?.state?._netherGoldStall?.bannedKeys?.[key] > now || ((restocking(ctx, course) || nearPiglin(bot, me, 32)) && nearPiglin(bot, ore, 17))) continue;
    if ((me.y >= 46 && ore.y < 44) || (me.y <= 52 && dy < -6)) continue;
    if (behindOrigin(ore, me, course.macroEscapeOrigin) || behindOrigin(ore, me, course.portalPos)) continue;
    const level = Math.abs(dy) <= 3, climb = dy > 3 && dy <= 14, faces = openFaces(bot, ore);
    const priority = level ? 60 : climb ? 30 : dy < -3 ? -30 : 0;
    const beltY = ore.y >= 44 && ore.y <= 72, openBonus = beltY ? (faces >= 2 ? 26 : faces >= 1 ? 10 : 0) : 0;
    let score = priority - d * 0.5 - Math.abs(dy) * 0.3 + openBonus + (climb && faces >= 2 ? 8 : 0);
    if (ore.y >= 78) score -= 80;
    if (d <= 14 && ore.y >= 44 && Math.abs(dy) <= 4) score += 80;
    else if (d <= 20 && ore.y >= 44 && Math.abs(dy) <= 4) score += 20;
    else if (d <= 14 && Math.abs(dy) <= 6) score += 12;
    scores.set(key, score);
    if (beltY && score > beltScore) { beltScore = score; belt = ore; }
    if (score > bestScore) { bestScore = score; best = ore; }
  }
  let out = committedPick(bot, me, course, now, belt || best, scores, cellKey); if ((restockOn || nearPiglin(bot, me, 32)) && out && nearPiglin(bot, out, 17)) { if (course.committedGoldTarget && nearPiglin(bot, course.committedGoldTarget, 17)) course.committedGoldTarget = null; out = belt || best || null; }
  noteNetherPerf(ctx?.state || course, ctx?.log, "pickTunnelGoldTarget", Date.now() - t0, now); return out; }

export function recordGoldTunnel(course, target, before, bot, result, now) {
  const after = bot.entity.position;
  if (!target || scoutGoldTotal(bot) > course.shelfProgress.lastGold) {
    course.goldTunnelProgress = null; course.clusterFails = []; course.macroStall = null;
    return;
  }
  const key = cellKey(target), dist = distance(after, target); if (result?.carved >= 1) noteMacroCarve(course, after, result.carved, now); trackCommittedProgress(course, key, dist, now);
  if (course.goldTunnelProgress?.key !== key) {
    course.goldTunnelProgress = { key, best: distance(before, target), stalls: 0 };
  }
  const progress = course.goldTunnelProgress;
  if (dist < progress.best) {
    progress.best = dist;
    progress.stalls = 0;
  } else progress.stalls++;
  if (dist <= 2.5 || progress.stalls >= 3 || (result?.reason === "tunnel-approach" && !course.tunnelDir)) {
    (course.goldTunnelBans ||= {})[key] = now + 180_000;
    course.goldTunnelProgress = null;
    course.tunnelDir = null;
  }
}
