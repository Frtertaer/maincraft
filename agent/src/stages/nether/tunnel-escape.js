import {
  CARDS, abyssExposure, anchorKey, blockAt, clearClusterFails, gotoBudgetLeft, recoverApproach, recoveryScore, safeHeadroom,
} from "./tunnel-recovery.js";
import { acted, blocked } from "../../planner/stage.js";
import { isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { mostWornStonePickaxe, toolRemainingUses } from "../../core/equip.js";
import { macroEscapeAdjust, suppressGoldBonus, updateMacroOrigin } from "./nether-survival.js";

const CARVE_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|gilded_blackstone|nether_quartz_ore|nether_gold_ore|nether_bricks|chiseled_nether_bricks|cracked_nether_bricks)$/;
const FLOOR_HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|nether_portal)$/;
const SIDE_HAZARD_RE = /^(lava|flowing_lava|fire|soul_fire|nether_portal)$/;
const ABOVE_HAZARD_RE = /^(lava|flowing_lava|fire|soul_fire|gravel|sand|red_sand|nether_portal)$/;
const GOLD_NAME = "nether_gold_ore";
const DYS = [0, 1, -1];
const ESCAPE_DIST = 22, ANCHOR_BAN_MS = 45000, EDGE_BAN_MS = 60000, STEP_RANGE = 0.8;
const PERSIST_BONUS = 8, GOLD_BONUS = 5, DIR_WEIGHT = 0.6, RADIAL_WEIGHT = 0.8, ANCHOR_DIST_WEIGHT = 1.0, FWD_WEIGHT = 1.4, LOCAL_BONUS = 4, LOCAL_RADIUS = 4, PROGRESS_WEIGHT = 1.6, BACKTRACK_PENALTY = 10;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function finiteNum(value, fallback) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x), y = Number(raw.y), z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
const nameOf = (b) => normalizeName(b?.name);
const isSolid = (b) => !!b && b.boundingBox === "block";
const isFloorHot = (b) => FLOOR_HOT_RE.test(nameOf(b));
const isSideHazard = (b) => SIDE_HAZARD_RE.test(nameOf(b));
const isAboveHazard = (b) => ABOVE_HAZARD_RE.test(nameOf(b));
const isCarveable = (b) => isSolid(b) && CARVE_RE.test(nameOf(b));
const edgeKey = (cand) => `${cand.anchor.x},${cand.anchor.y},${cand.anchor.z}|${cand.dx},${cand.dz}|${cand.dy}`;

function banned(map, key, now) {
  if (!map || typeof map !== "object") return false;
  const expiry = Number(map[key]);
  return Number.isFinite(expiry) && expiry > now;
}
function ensureBanMap(course, key) {
  if (!course) return {};
  if (!course[key] || typeof course[key] !== "object") course[key] = {};
  return course[key];
}
function banAnchor(course, anchor, now) { ensureBanMap(course, "tunnelBans")[anchorKey(anchor)] = now + ANCHOR_BAN_MS; }
function banEdge(course, cand, now) { ensureBanMap(course, "tunnelBans")[edgeKey(cand)] = now + EDGE_BAN_MS; }
function wallHasCarve(bot, nx, ny, nz) {
  return isCarveable(blockAt(bot, nx, ny, nz)) || isCarveable(blockAt(bot, nx, ny + 1, nz));
}

function validateTunnelColumn(bot, cand, opts = {}) {
  const { nx, ny, nz, dx, dz } = cand;
  if (!safeHeadroom(bot, cand, opts.cleared)) return { ok: false, reason: "headroom" };
  const floor = blockAt(bot, nx, ny - 1, nz);
  if (!isSolid(floor) || isFloorHot(floor)) return { ok: false, reason: "floor" };
  const above = blockAt(bot, nx, ny + 2, nz);
  if (!above || isAboveHazard(above)) return { ok: false, reason: "above" };
  for (const [ax, az] of CARDS) for (const ay of [0, 1]) {
    if (isSideHazard(blockAt(bot, nx + ax, ny + ay, nz + az))) return { ok: false, reason: "side" };
  }
  for (const ay of [0, 1]) {
    if (isSideHazard(blockAt(bot, nx + dx, ny + ay, nz + dz))) return { ok: false, reason: "ahead" };
  }
  let carveCount = 0;
  for (const ay of [0, 1]) {
    const b = blockAt(bot, nx, ny + ay, nz);
    if (!b) return { ok: false, reason: "unloaded" };
    if (isSideHazard(b)) return { ok: false, reason: "wall-hazard" };
    if (isSolid(b)) {
      if (!CARVE_RE.test(nameOf(b))) return { ok: false, reason: "wall-hard" };
      carveCount += 1;
    }
  }
  if (opts.needCarve !== false && carveCount < 1) return { ok: false, reason: "no-carve" };
  return { ok: true, carveCount };
}

/** Pure frontier scan over the known pocket cells. Returns valid out-edges. */
export function findTunnelFrontier(bot, me, bfsCells, opts = {}) {
  const cells = Array.isArray(bfsCells) ? bfsCells : [];
  const course = opts.course || {};
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const cellSet = new Set(cells.map((c) => `${c.x},${c.y},${c.z}`));
  const zeroBans = course.zeroMoveBans, tunnelBans = course.tunnelBans;
  const out = [], probes = new Map();
  for (const c of cells) {
    if (banned(zeroBans, `${c.x},${c.y},${c.z}`, now)) continue;
    for (const [dx, dz] of CARDS) {
      for (const dy of DYS) {
        const nx = c.x + dx, ny = c.y + dy, nz = c.z + dz;
        if (cellSet.has(`${nx},${ny},${nz}`) || cellSet.has(`${nx},${ny + 1},${nz}`)) continue;
        if (cellSet.has(`${nx + dx},${ny},${nz + dz}`) || cellSet.has(`${nx + dx},${ny + 1},${nz + dz}`)) continue;
        if (dy < 0 && (ny <= 46 || (opts.local && !wallHasCarve(bot, nx, c.y, nz)))) continue;
        const cand = { anchor: { x: c.x, y: c.y, z: c.z }, dx, dz, dy, nx, ny, nz, bfsDist: c.bfsDist };
        if (banned(tunnelBans, edgeKey(cand), now) || banned(tunnelBans, anchorKey(c), now)) continue;
        if (!wallHasCarve(bot, nx, ny, nz)) continue;
        if (!validateTunnelColumn(bot, cand, { needCarve: true }).ok) continue;
        Object.assign(cand, abyssExposure(bot, cand, probes));
        if (dy < 0 && cand.abyssExposure) continue;
        out.push(cand);
      }
    }
  }
  return out;
}

function nearestGold(bot, me) {
  if (typeof bot?.findBlocks !== "function") return null;
  let hits = [];
  try { hits = bot.findBlocks({ matching: (b) => nameOf(b) === GOLD_NAME, maxDistance: 32, count: 4 }) || []; } catch { return null; }
  let best = null, bestD = Infinity;
  for (const hit of Array.isArray(hits) ? hits : []) {
    const p = posOf(hit); if (!p) continue;
    const d = Math.hypot(p.x - me.x, p.z - me.z);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
}

function proximityPenalty(bot, cand) {
  let penalty = 0;
  const { nx, ny, nz, dx, dz } = cand;
  const aheadFloor = blockAt(bot, nx + dx, ny - 1, nz + dz);
  if (!isSolid(aheadFloor) || isFloorHot(aheadFloor)) penalty += 2.5;
  for (const ay of [0, 1]) if (isSideHazard(blockAt(bot, nx + 2 * dx, ny + ay, nz + 2 * dz))) penalty += 3;
  if (isSideHazard(blockAt(bot, nx + dx, ny + 2, nz + dz))) penalty += 2;
  return penalty;
}

function scoreCandidate(bot, me, cand, course, origin, originD, gold, directed) {
  const dir = course?.tunnelDir;
  let score = dir && cand.dy === 0 && Number(dir.dy) === 0 ? 1 : 0;
  if (dir && Number(dir.dx) === cand.dx && Number(dir.dz) === cand.dz) score += PERSIST_BONUS;
  score += macroEscapeAdjust(cand, { me, course, origin });
  const ax = cand.anchor.x + 0.5, az = cand.anchor.z + 0.5, tx = cand.nx + 0.5, tz = cand.nz + 0.5;
  const localDist = Math.hypot(ax - me.x, az - me.z), anchorDist = Math.hypot(ax - origin.x, az - origin.z), nextDist = Math.hypot(tx - origin.x, tz - origin.z);
  score += FWD_WEIGHT * clamp((ax - me.x) * cand.dx + (az - me.z) * cand.dz, -4, 2);
  score += DIR_WEIGHT * clamp((ax - origin.x) * cand.dx + (az - origin.z) * cand.dz, -6, 6);
  score += DIR_WEIGHT * clamp((tx - origin.x) * cand.dx + (tz - origin.z) * cand.dz, -6, 6);
  score += RADIAL_WEIGHT * clamp(nextDist - originD, -2, 2) + PROGRESS_WEIGHT * clamp(nextDist - originD, -3, 3);
  if (localDist <= LOCAL_RADIUS) score += LOCAL_BONUS; if (anchorDist < originD - 1.5) score -= BACKTRACK_PENALTY;
  if (gold && !cand.abyssExposure) {
    const gx = gold.x - me.x, gz = gold.z - me.z, gn = Math.hypot(gx, gz);
    if (gn > 1e-6) score += GOLD_BONUS * (1 + (cand.dx * gx + cand.dz * gz) / gn);
    if (directed) score += clamp(Math.hypot(gn, gold.y - me.y) - Math.hypot(gold.x - tx, gold.y - cand.ny, gold.z - tz), 0, GOLD_BONUS);
    if (gold.y > me.y + 1 && cand.dy === 1) score += GOLD_BONUS;
  }
  score -= ANCHOR_DIST_WEIGHT * localDist + proximityPenalty(bot, cand);
  if (cand.dy !== 0) score -= 0.1;
  return score;
}

/** Choose the best frontier vector, holding course.tunnelDir when possible. */
export function chooseTunnelVector(bot, me, bfsCells, course, now = Date.now(), bannedGoldKeys = null, frontier = null, goldTarget = undefined) {
  const origin = posOf(course?.tunnelOrigin) || me;
  const cands = frontier || findTunnelFrontier(bot, me, bfsCells, { course, now });
  if (!cands.length) return null;
  const originD = Math.hypot(me.x - origin.x, me.z - origin.z);
  const rawGold = goldTarget === undefined ? nearestGold(bot, me) : goldTarget;
  const gold = rawGold && !suppressGoldBonus(rawGold, me, course, bannedGoldKeys) ? rawGold : null;
  let best = null, bestScore = -Infinity, bestTie = Infinity;
  const nearAbyss = cands.some(c => c.abyssExposure > 0), reorient = course?.reorientUntil > now;
  for (const cand of cands) {
    const score = scoreCandidate(bot, me, cand, course, origin, originD, gold, goldTarget != null)
      + recoveryScore(cand, me, nearAbyss, reorient, gold, course, now);
    const tie = Math.hypot(cand.anchor.x + 0.5 - me.x, cand.anchor.z + 0.5 - me.z) + cand.dy * 0.01;
    if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) <= 1e-9 && tie < bestTie - 1e-9)) {
      best = cand; bestScore = score; bestTie = tie;
    }
  }
  return best;
}

function hasUnbannedAltTarget(bfsCells, me, course, now) {
  const zeroBans = course?.zeroMoveBans;
  for (const c of bfsCells) {
    if (Math.hypot(c.x + 0.5 - me.x, c.z + 0.5 - me.z) < 2.5) continue;
    if (banned(zeroBans, `${c.x},${c.y},${c.z}`, now)) continue;
    return true;
  }
  return false;
}

function openGoldInBfs(bot, bfsCells) {
  for (const c of bfsCells) {
    for (const [dx, dy, dz] of [[0, -1, 0], [0, 0, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
      if (nameOf(blockAt(bot, c.x + dx, c.y + dy, c.z + dz)) === GOLD_NAME) return true;
    }
  }
  return false;
}

function escapedPocket(bot, me, bfs, origin) {
  if (!bfs || bfs.exhausted !== true) return true;
  if (origin && Number.isFinite(Number(origin.x)) && Number.isFinite(Number(origin.z))) {
    if (Math.hypot(me.x - Number(origin.x), me.z - Number(origin.z)) >= ESCAPE_DIST) return true;
  }
  return openGoldInBfs(bot, Array.isArray(bfs.cells) ? bfs.cells : []);
}

function heldStonePickaxe(held, pick) {
  if (!held || !pick) return false;
  if (nameOf(held) !== "stone_pickaxe" || nameOf(pick) !== "stone_pickaxe") return false;
  if (held !== pick && held.slot != null && pick.slot != null && held.slot !== pick.slot) return false;
  return toolRemainingUses(held) > 0;
}

function columnPassable(bot, cand) {
  const post = validateTunnelColumn(bot, cand, { needCarve: false, cleared: true });
  return post.ok && post.carveCount === 0;
}

async function digTunnelColumn(bot, cand, pick) {
  const hadLock = Object.prototype.hasOwnProperty.call(bot, "_toolLock"), prevLock = bot._toolLock;
  bot._toolLock = true;
  let carved = 0;
  try {
    try { await bot.equip?.(pick, "hand"); } catch { return 0; }
    if (!heldStonePickaxe(bot.heldItem, pick)) return 0;
    const { anchor, nx, ny, nz } = cand;
    const blocks = [[nx, ny, nz], [nx, ny + 1, nz]];
    if (cand.dy === 1) blocks.unshift([anchor.x, anchor.y + 2, anchor.z]);
    for (const [x, y, z] of blocks) {
      if (!validateTunnelColumn(bot, cand, { needCarve: false }).ok) break;
      if ((x !== anchor.x || z !== anchor.z) && !safeHeadroom(bot, cand, true)) break;
      const b = blockAt(bot, x, y, z);
      if (!b) break;
      if (!isSolid(b)) continue;
      if (!CARVE_RE.test(nameOf(b)) || typeof bot.dig !== "function") break;
      if (!heldStonePickaxe(bot.heldItem, pick)) break;
      try { await bot.dig(b, true); carved += 1; } catch { break; }
    }
    return carved;
  } finally {
    if (hadLock || prevLock !== undefined) bot._toolLock = prevLock;
    else delete bot._toolLock;
  }
}

/** One tunnel tick. An explicit null goldTarget disables the nearest-ore fallback. */
export async function tunnelEscapeStep(bot, ctx, env = {}) {
  const course = env.course && typeof env.course === "object" ? env.course : null;
  if (!course) return null;
  let me = posOf(env.me) || posOf(bot?.entity?.position);
  const bfs = env.bfs;
  if (!me || !bfs || !Array.isArray(bfs.cells)) return null;
  const now = Date.now();
  const wasActive = course.tunnelActive === true, reset = () => { if (course.tunnelActive === true) { course.tunnelActive = false; course.tunnelOrigin = null; course.tunnelDir = null; } return null; };
  if (!isNetherDimension(bot) || bfs.exhausted !== true) { if (bfs.exhausted !== true && (course.everTunneled === true || course.macroEscapeOrigin)) { course.macroEscapeOrigin = null; course.everTunneled = false; } return reset(); }
  if (wasActive) {
    if (escapedPocket(bot, me, bfs, course.tunnelOrigin)) return reset();
  } else {
    const stuck = Number(course.stuck) || 0;
    const active = env.forcedRelocate === true || stuck >= 2 || !hasUnbannedAltTarget(bfs.cells, me, course, now);
    if (!active) return null;
  }
  const frontier = findTunnelFrontier(bot, me, bfs.cells, { course, now, local: bfs.local });
  const choose = candidates => chooseTunnelVector(bot, me, bfs.cells, course, Date.now(), env.bannedGoldKeys, candidates, env.goldTarget);
  let chosen = choose(frontier);
  if (!chosen) return reset();
  if (!wasActive) course.tunnelOrigin = { x: me.x, y: me.y, z: me.z }; updateMacroOrigin(course, course.tunnelOrigin || me);
  course.tunnelActive = true;
  const timeoutMs = finiteNum(env.timeoutMs, 7000);
  // The travel adapter charges each goto. Cover callers without a shared budget
  // or with an unmetered adapter, including locked retries and the final step.
  if (!ctx?.gotoBudget) ctx = { ...ctx, gotoBudget: { count: 0, max: 2 } };
  const scoutGoto = env.scoutGoto, budget = ctx.gotoBudget;
  if (typeof scoutGoto === "function") env = { ...env, async scoutGoto(...args) {
    const spent = Number(budget.count ?? budget.used ?? 0);
    const result = await scoutGoto(...args);
    if (Number(budget.count ?? budget.used ?? 0) === spent) budget.count = spent + 1;
    return result;
  } };
  const approachFailed = message => blocked(`tunnel escape anchor approach failed: ${message}`, {
    phase: "tunnel-escape", reason: "tunnel-approach", acted: false,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    course.tunnelDir = { dx: chosen.dx, dz: chosen.dz, dy: chosen.dy };
    const anchorPos = { x: chosen.anchor.x + 0.5, y: chosen.anchor.y, z: chosen.anchor.z + 0.5 };
    const near = p => Math.hypot(anchorPos.x - p.x, anchorPos.z - p.z) <= 1.35 && Math.abs(p.y - anchorPos.y) <= 0.8;
    if (near(posOf(bot?.entity?.position) || me)) break;
    if (typeof env.scoutGoto !== "function" || !gotoBudgetLeft(ctx)) return approachFailed("goto unavailable");
    const before = posOf(bot?.entity?.position) || me;
    let approach = await env.scoutGoto(bot, ctx, anchorPos, Math.min(timeoutMs, 4500), { range: 1 });
    if (!approach?.ok && /goal superseded/i.test(String(approach?.message || approach?.reason || "")) && gotoBudgetLeft(ctx)) approach = await env.scoutGoto(bot, ctx, anchorPos, Math.min(timeoutMs, 3000), true, { range: 1 });
    const after = posOf(bot?.entity?.position) || before;
    if (approach?.ok && near(after)) break;
    banAnchor(course, chosen.anchor, now);
    const local = recoverApproach(course, chosen.anchor, frontier, before, after, approach);
    if (attempt || !local.length || !gotoBudgetLeft(ctx)) return approachFailed(approach?.message || "no move");
    me = after;
    chosen = choose(local);
  }
  const pick = mostWornStonePickaxe(bot);
  if (!pick) return blocked("tunnel escape refused: no working stone pickaxe", { phase: "tunnel-escape", reason: "tunnel-no-pick", acted: false });
  const pre = validateTunnelColumn(bot, chosen, { needCarve: false });
  if (!pre.ok) {
    banEdge(course, chosen, now);
    return blocked(`tunnel escape unsafe face: ${pre.reason}`, { phase: "tunnel-escape", reason: "tunnel-unsafe", acted: false });
  }
  const carved = await digTunnelColumn(bot, chosen, pick);
  if (carved < 1) {
    banEdge(course, chosen, now);
    return blocked("tunnel escape: no block carved", { phase: "tunnel-escape", reason: "tunnel-dig", acted: false });
  }
  course.approachTimeouts = 0; course.goldScoutTimeouts = 0;
  if (course.shelfProgress) course.shelfProgress.steps = 0;
  let stepped = false;
  if (columnPassable(bot, chosen) && typeof env.scoutGoto === "function" && gotoBudgetLeft(ctx)) {
    const dest = { x: chosen.nx + 0.5, y: chosen.ny, z: chosen.nz + 0.5 };
    const step = await env.scoutGoto(bot, ctx, dest, Math.min(timeoutMs, 2500), { range: STEP_RANGE });
    stepped = step?.ok === true; clearClusterFails(course, posOf(bot?.entity?.position) || me);
  }
  return acted(`tunnel escape carved ${carved} block(s) toward ${chosen.dx},${chosen.dz} @${chosen.nx},${chosen.ny},${chosen.nz}`, {
    phase: "tunnel-escape",
    reason: "tunnel-escape",
    carved,
    stepped,
  });
}
