import { Vec3 } from "vec3";
import { controlled } from "../../planner/control.js";

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const WATER_RE = /^(water|flowing_water|bubble_column)$/;
const AIR_RE = /^(air|cave_air|void_air)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const LEAF_RE = /^.*_leaves$/;
const BRIDGE_ORDER = ["cobblestone", "cobbled_deepslate", "blackstone", "granite", "diorite", "andesite", "stone", "dirt"];
const COBBLE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;

// m2j8: the far beacon is confirmed but the ±25° direct ray is real water. The
// scout locks one bank (Bug2) and walks the shoreline in 10-18m dry hops; only
// a flank that stalls for 48m hands the crossing to the dry causeway. The hop
// ceiling stays 18m because the frozen scout contract caps every dry leg.
export const SHORELINE_FLANK_DEG = [30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120];
const SHORELINE_DESCENT_DEG = [0, 20, -20, 40, -40, 60, -60, 90, -90, 120, -120];
const SHORELINE_DESCENT_STEPS = [2, 4, 6, 8, 10, 12];

function descentStand(bot, x, z, hint) {
  const top = Math.min(92, Math.max(66, hint + 2)), bottom = Math.max(40, hint - 16);
  for (let y = top; y >= bottom; y -= 1) {
    const block = blockAt(bot, x, y, z);
    if (!block) return null;
    const name = normalizeName(block.name);
    if (AIR_RE.test(name) || LEAF_RE.test(name)) continue;
    if (FLUID_RE.test(name) || HOT_RE.test(name)) return null;
    if (block.boundingBox !== "block") continue;
    const feet = blockAt(bot, x, y + 1, z), head = blockAt(bot, x, y + 2, z);
    if (!feet || !head) return null;
    const fn = normalizeName(feet.name), hn = normalizeName(head.name);
    if (FLUID_RE.test(fn) || HOT_RE.test(fn) || FLUID_RE.test(hn) || HOT_RE.test(hn)) return null;
    if (feet.boundingBox === "block" || head.boundingBox === "block") continue;
    const standY = y + 1;
    if (standY < 62 || standY > 63) continue;
    return { x: Math.floor(x), y: standY, z: Math.floor(z) };
  }
  return null;
}

// m2b1-fix: probe the real dry floor under the current track level instead of
// the blind top-of-column surface. A stone/grass overhang above the brow no
// longer masks the shelf below, while any water/lava in the window refuses.
function dryStepStand(bot, x, z, curY) {
  for (let yf = curY + 1; yf >= curY - 3; yf -= 1) {
    const floor = blockAt(bot, x, yf, z);
    if (!floor) return null;
    const fname = normalizeName(floor.name);
    if (fluidName(fname) || HOT_RE.test(fname)) return null;
    if (floor.boundingBox !== "block") continue;
    const feet = blockAt(bot, x, yf + 1, z), head = blockAt(bot, x, yf + 2, z);
    if (!feet || !head) return null;
    const fn = normalizeName(feet.name), hn = normalizeName(head.name);
    if (fluidName(fn) || fluidName(hn) || HOT_RE.test(fn) || HOT_RE.test(hn)) return null;
    if (feet.boundingBox === "block" || head.boundingBox === "block") continue;
    const standY = yf + 1;
    if (standY > curY + 1 || standY < curY - 2) continue;
    return standY;
  }
  return null;
}

function dryDescentLine(bot, from, cell) {
  const sx = Math.floor(from.x), sz = Math.floor(from.z), gx = cell.x, gz = cell.z;
  const horiz = Math.hypot(gx - sx, gz - sz);
  if (!(horiz > 0)) return false;
  const steps = Math.max(1, Math.ceil(horiz));
  let prevY = Math.floor(from.y);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const x = Math.round(sx + (gx - sx) * t), z = Math.round(sz + (gz - sz) * t);
    const standY = dryStepStand(bot, x, z, prevY);
    if (standY == null) return false;
    prevY = standY;
  }
  return Math.abs(prevY - cell.y) <= 2;
}

/**
 * m2b1: dry descent/bypass from a coastal brow (feet y 63..72) to the shore
 * band (y 62..63). Every sampled column is dry; water/lava cells are refused.
 */
export function shoreDescentHop(bot, me, beacon, opts = {}) {
  const from = posOf(me), goal = posOf(beacon);
  if (!from || !goal) return null;
  const fy = Math.floor(from.y);
  if (fy < 63 || fy > 72) return null;
  const dx = goal.x - from.x, dz = goal.z - from.z, span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 1) return null;
  const base = Math.atan2(dz, dx);
  const banned = typeof opts.banned === "function" ? opts.banned : () => false;
  // m2b12: a refused descent hop must ban its absolute beam, not just the cell.
  // The caller shares one TTL registry, so no fallback branch may re-pick it.
  const rayBanned = typeof opts.rayBanned === "function" ? opts.rayBanned : null;
  const hint = Math.max(fy, 64);
  const bearing = (angle) => Math.round(((angle * 180) / Math.PI % 360 + 360) % 360);
  let best = null;
  const probe = (deg, angle, step) => {
    if (step > span + 4) return;
    if (rayBanned && rayBanned(bearing(angle))) return;
    const x = Math.round(Number(from.x) + Math.cos(angle) * step);
    const z = Math.round(Number(from.z) + Math.sin(angle) * step);
    if (banned(x, z)) return;
    const cell = descentStand(bot, x, z, hint);
    if (!cell) return;
    const score = dist(cell, goal) + (deg === 0 ? 0 : 1.5) + Math.abs(step - 8) * 0.05;
    if (best && score >= best.score) return;
    if (!dryDescentLine(bot, from, cell)) return;
    best = { x: cell.x, y: cell.y, z: cell.z, step, deg, bearing: bearing(angle), score, descent: true, hill: true };
  };
  for (const deg of SHORELINE_DESCENT_DEG) {
    const angle = base + (deg * Math.PI) / 180;
    for (const step of SHORELINE_DESCENT_STEPS) probe(deg, angle, step);
  }
  if (!best) {
    // m2b1-fix: a roofed brow can hide its real dry shelf off the beacon cone.
    // Sweep the full circle (short steps included) before refusing.
    for (let k = 0; k < 16; k += 1) {
      const angle = (k * 22.5 * Math.PI) / 180;
      for (const step of SHORELINE_DESCENT_STEPS) probe(k * 22.5, angle, step);
    }
  }
  if (!best) return null;
  return { ...best, side: best.deg >= 0 ? 1 : -1 };
}
export function waterlineExitHop(bot, me, opts = {}) {
  const from = posOf(me);
  if (!from) return null;
  const fy = Math.floor(Number(from.y));
  if (!Number.isFinite(fy) || fy < 60 || fy > 64) return null;
  const banned = typeof opts.banned === "function" ? opts.banned : () => false;
  const radius = Math.max(1, Math.min(16, Number(opts.radius) || 16));
  const anchor = Math.max(62, Math.min(fy, 64));
  const ys = [anchor, anchor + 1, anchor - 1, anchor + 2, anchor - 2];
  for (let r = 1; r <= radius; r += 1) {
    for (let dx = -r; dx <= r; dx += 1) for (let dz = -r; dz <= r; dz += 1) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const x = Math.floor(from.x) + dx, z = Math.floor(from.z) + dz;
      if (banned(x, z)) continue;
      for (const y of ys) {
        if (!dryStandAt(bot, x, y, z) || fluidName(blockAt(bot, x, y + 2, z)?.name)) continue;
        return { x, y, z, dist: Math.hypot(dx, dz) };
      }
    }
  }
  return null;
}
export const SHORELINE_FLANK_STEPS = [18, 16, 14, 12, 10];
// m2j10: on a clean, level, dry ray the dry scout takes one confident 20-26m
// leg instead of a chain of 7-14m micro-steps. The full leg is still verified
// column by column (dry + level) before it is taken, so this raises the pace
// without ever stepping into water.
export const SHORELINE_PACE_STEPS = [24, 22, 20];
export const SHORELINE_HILL_STEPS = [12, 10, 8];
export function terrainScore(y, slope = 0) {
  const yy = Number(y);
  if (!Number.isFinite(yy)) return 0;
  let score = yy > 82 ? (yy - 82) * 3 : yy >= 63 && yy <= 78 ? -3 : 0;
  if (Number(slope) > 3) score += (Number(slope) - 3) * 4;
  return score;
}
export function adaptiveHopSteps(from, target, opts = {}) {
  const fy = Number(from?.y);
  const ty = Number.isFinite(Number(target?.y)) ? Number(target.y) : fy;
  const steep = Number.isFinite(fy) && Number.isFinite(ty) && (Math.abs(ty - fy) >= 4 || ty >= 82);
  return steep || opts.recentTimeout === true ? SHORELINE_HILL_STEPS : SHORELINE_PACE_STEPS;
}
export const SHORELINE_FLANK_BUDGET_M = 48;
export const SHORELINE_WATER_TTL_MS = 5 * 60 * 1000;
export const SHORELINE_SECTOR_FAIL_LIMIT = 2;
export const SHORELINE_BRIDGE_MIN_COBBLE = 32;
export const SHORELINE_BRIDGE_MAX_WIDTH = 28;
export const SHORELINE_SECTOR_OFFSETS = [
  [0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [4, 0], [-4, 0], [0, 4], [0, -4],
];
const BUCKET_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function normalizeName(name) {
  return String(name || "").replace(/^minecraft:/, "");
}
function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
function blockAt(bot, x, y, z) {
  try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null; } catch { return null; }
}
function dist(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.z) - Number(b.z));
}
function inventoryItems(bot) {
  try { return bot?.inventory?.items?.() || []; } catch { return []; }
}
function countOf(bot, re) {
  return inventoryItems(bot).reduce((sum, it) => sum + (re.test(normalizeName(it?.name)) ? Number(it.count) || 0 : 0), 0);
}
function waterName(name) {
  return WATER_RE.test(normalizeName(name));
}
function fluidName(name) {
  return FLUID_RE.test(normalizeName(name));
}

export function countBridgeMaterial(bot) {
  return countOf(bot, COBBLE_RE);
}
export function feetInWater(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  return waterName(blockAt(bot, me.x, me.y, me.z)?.name);
}

/**
 * The topmost solid/fluid block of a column. Leaves are canopy, not ground.
 * Returns null for an unloaded column (a missing chunk is never water).
 */
export function surfaceColumn(bot, x, z, hintY) {
  const hint = Number.isFinite(Number(hintY)) ? Math.floor(Number(hintY)) : 64;
  const top = Math.min(200, Math.max(96, hint + 48));
  const bottom = Math.max(-32, hint - 32);
  for (let y = top; y >= bottom; y -= 1) {
    const block = blockAt(bot, x, y, z);
    if (!block) return null;
    const name = normalizeName(block.name);
    if (AIR_RE.test(name) || LEAF_RE.test(name)) continue;
    return { x: Math.floor(x), y, z: Math.floor(z), name, water: WATER_RE.test(name), fluid: FLUID_RE.test(name), block };
  }
  return null;
}

/**
 * The direct beacon ray (±25° is the caller's fan) hits real water. Sampling
 * every two metres keeps the per-beat cost at ~30 column reads on an 60m lake.
 */
export function directRayBlocked(bot, from, to, opts = {}) {
  const a = posOf(from);
  const b = posOf(to);
  if (!a || !b) return { blocked: false, samples: 0 };
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 2) return { blocked: false, samples: 0 };
  const step = Math.max(1, Number(opts.sampleStep) || 2);
  const hint = Math.max(Number(a.y) || 64, Number(b.y) || 64);
  let samples = 0;
  for (let d = step; d <= span - 1; d += step) {
    const t = d / span;
    const x = Math.round(a.x + dx * t);
    const z = Math.round(a.z + dz * t);
    const column = surfaceColumn(bot, x, z, hint);
    samples += 1;
    if (column?.water) return { blocked: true, at: { x: column.x, y: column.y, z: column.z }, samples };
  }
  return { blocked: false, samples };
}

/**
 * A whole ring sector is water: the control point itself is water and at least
 * 7 of the 9 stand probes are water too. One wet dip or an unloaded edge is not
 * enough — those keep the existing 60s defer.
 */
export function sectorWaterCovered(bot, x, z, hintY, opts = {}) {
  const offsets = Array.isArray(opts.offsets) ? opts.offsets : SHORELINE_SECTOR_OFFSETS;
  let wet = 0;
  let dry = 0;
  let unknown = 0;
  for (const [ox, oz] of offsets) {
    const column = surfaceColumn(bot, x + ox, z + oz, hintY);
    if (!column) { unknown += 1; continue; }
    if (column.water) wet += 1;
    else dry += 1;
  }
  const center = surfaceColumn(bot, x, z, hintY);
  const centerWater = !!center?.water;
  return {
    covered: centerWater && wet >= Math.max(1, offsets.length - 2),
    wet,
    dry,
    unknown,
    centerWater,
  };
}

export function waterState(course, key) {
  if (!course) return { key, side: 0, locked: false, flankMeters: 0, bestDist: null, steps: 0, bridge: null, stuck: 0 };
  const prev = course.beaconWater && typeof course.beaconWater === "object" ? course.beaconWater : null;
  if (prev && String(prev.key) === String(key)) {
    prev.side = Number(prev.side) || 0;
    prev.flankMeters = Number(prev.flankMeters) || 0;
    prev.steps = Number(prev.steps) || 0;
    prev.stuck = Number(prev.stuck) || 0;
    return prev;
  }
  const fresh = { key, side: 0, locked: false, flankMeters: 0, bestDist: null, steps: 0, bridge: null, stuck: 0 };
  course.beaconWater = fresh;
  return fresh;
}

/**
 * The direct line is dry again: the shore detour/bridge memory is dropped so
 * the next hop goes straight at the lake.
 */
export function clearWaterRoute(course, key = null) {
  const prev = course?.beaconWater;
  if (!prev || typeof prev !== "object") return false;
  if (key != null && String(prev.key) !== String(key)) return false;
  course.beaconWater = null;
  return true;
}

function rayBanned(course, me, deg, key, now) {
  const rays = Array.isArray(course?.beaconRays) ? course.beaconRays : [];
  for (const ban of rays) {
    if (!(Number(ban?.until) > now)) continue;
    if (ban?.key != null && String(ban.key) !== String(key ?? "")) continue;
    if (ban?.key == null && key != null) continue;
    if (Math.hypot(Number(me.x) - Number(ban.x), Number(me.z) - Number(ban.z)) > 12) continue;
    if (Math.abs(Number(deg) - Number(ban.deg)) < 20) return true;
  }
  return false;
}

/**
 * Bug2 shoreline flank. One side is locked for the whole water obstacle; the
 * bot only switches when the locked bank has no dry hop at all. A candidate
 * that moves backwards along the beacon line (the eastern return) is refused.
 */
export function flankHop(bot, course, me, beacon, opts = {}) {
  const dryCell = typeof opts.dryCell === "function" ? opts.dryCell : null;
  const from = posOf(me);
  const goal = posOf(beacon);
  if (!dryCell || !from || !goal) return null;
  const dx = goal.x - from.x;
  const dz = goal.z - from.z;
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 1) return null;
  const ux = dx / span;
  const uz = dz / span;
  const hint = Math.max(Number(from.y) || 64, Number(goal.y) || 64);
  const base = Math.atan2(dz, dx);
  const now = Date.now();
  const banned = typeof opts.rayBanned === "function"
    ? opts.rayBanned
    : (deg) => rayBanned(course, from, deg, beacon.key, now);
  const water = waterState(course, beacon.key);
  const collect = (strictSide) => {
    const out = [];
    for (const deg of SHORELINE_FLANK_DEG) {
      const sign = deg > 0 ? 1 : -1;
      if (strictSide && water.side && sign !== water.side) continue;
      if (water.visitedSide === sign) continue;
      if (banned(deg)) continue;
      const angle = base + (deg * Math.PI) / 180;
      for (const step of SHORELINE_FLANK_STEPS) {
        const use = Math.min(step, Math.max(0, span - 1));
        if (use < 6) continue;
        const x = Math.round(from.x + Math.cos(angle) * use);
        const z = Math.round(from.z + Math.sin(angle) * use);
        const cell = dryCell(x, z, hint);
        if (!cell) continue;
        const along = (Number(cell.x) - from.x) * ux + (Number(cell.z) - from.z) * uz;
        if (along < -0.5 && !water.exhausted) continue;
        const d = dist(cell, goal);
        const score = d + (water.side && sign !== water.side ? 6 : 0) + (along <= 0 ? 8 : 0);
        out.push({ ...cell, step: use, deg, sign, d, along, score });
      }
    }
    out.sort((a, b) => a.score - b.score);
    return out[0] || null;
  };
  let best = collect(true);
  if (!best && water.side) {
    // The locked bank is exhausted: only a second empty evaluation opens the
    // other side, so the scout does not dither across the line on one refusal.
    water.stuck = (Number(water.stuck) || 0) + 1;
    if (water.stuck >= 2) {
      best = collect(false);
      if (best) water.locked = false;
    }
  }
  if (!best) return null;
  const previousBest = Number.isFinite(water.bestDist) ? water.bestDist : Infinity;
  if (best.d <= previousBest - 2) {
    water.bestDist = best.d;
    water.flankMeters = 0;
  }
  water.key = beacon.key;
  water.side = best.sign;
  water.locked = true;
  water.flankMeters = (Number(water.flankMeters) || 0) + best.step;
  water.steps = (Number(water.steps) || 0) + 1;
  water.stuck = 0;
  water.last = { x: best.x, y: best.y, z: best.z };
  const stalled = water.flankMeters >= SHORELINE_FLANK_BUDGET_M && span >= best.d - 2;
  water.stalled = stalled;
  return { ...best, side: best.sign, stalled };
}

/**
 * A clear 18-20m straight leg on open dry ground. Only used when the beacon
 * ray is fully dry and level: the target stays >20m away, so two pure hops per
 * beat hold the 2 m/s scout pace instead of a chain of 8-12m micro-steps.
 */
export function paceHop(bot, course, me, beacon, opts = {}) {
  const dryCell = typeof opts.dryCell === "function" ? opts.dryCell : null;
  const from = posOf(me);
  const goal = posOf(beacon);
  if (!dryCell || !from || !goal) return null;
  const dx = goal.x - from.x;
  const dz = goal.z - from.z;
  const span = Math.hypot(dx, dz);
  const steps = adaptiveHopSteps(from, goal, { recentTimeout: opts.recentTimeout === true });
  const hill = steps === SHORELINE_HILL_STEPS;
  const minSpan = hill ? 6 : 20;
  if (!Number.isFinite(span) || span <= minSpan) return null;
  if (typeof opts.rayBanned === "function" && opts.rayBanned(0)) return null;
  const ux = dx / span;
  const uz = dz / span;
  const hint = Math.max(Number(from.y) || 64, Number(goal.y) || 64);
  const reach = Math.min(hill ? 12 : 24, span - 1);
  for (let d = 1; d <= reach; d += 1) {
    const column = surfaceColumn(bot, Math.round(from.x + ux * d), Math.round(from.z + uz * d), hint);
    if (!column || column.water || column.fluid || HOT_RE.test(column.name)) return null;
    if (Math.abs(Number(column.y) - Number(from.y)) > (hill ? 3 : 1.5)) return null;
  }
  for (const step of steps) {
    const use = Math.min(step, span - 1);
    if (use < (hill ? 6 : 18)) continue;
    const x = Math.round(from.x + ux * use);
    const z = Math.round(from.z + uz * use);
    const cell = dryCell(x, z, hint);
    if (!cell) continue;
    if (hill && Math.hypot(Number(cell.x) - from.x, Number(cell.z) - from.z) > 12) continue;
    return { ...cell, step: use, deg: 0, pace: true, hill };
  }
  return null;
}

function bankStandable(bot, x, z, hint) {
  const column = surfaceColumn(bot, x, z, hint);
  if (!column || column.water || column.fluid) return null;
  const floor = column.block;
  if (floor?.boundingBox !== "block") return null;
  const foot = blockAt(bot, x, column.y + 1, z);
  const head = blockAt(bot, x, column.y + 2, z);
  if (!foot || !head) return null;
  if (fluidName(foot.name) || fluidName(head.name)) return null;
  if (foot.boundingBox === "block" || head.boundingBox === "block") return null;
  if (!dryLowlandAllowed(bot, x, column.y + 1, z)) return null;
  return { x, y: column.y + 1, z };
}

export const LOWLAND_MIN_Y = 63;
function dryStandAt(bot, x, y, z) {
  const foot = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z), floor = blockAt(bot, x, y - 1, z);
  if (!foot || !head || !floor || fluidName(foot.name) || fluidName(head.name)) return false;
  return foot.boundingBox !== "block" && head.boundingBox !== "block" && floor.boundingBox === "block" && !fluidName(floor.name);
}
function waterWithinTwo(bot, x, y, z) {
  for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) for (let dy = -1; dy <= 2; dy += 1) {
    const block = blockAt(bot, x + dx, y + dy, z + dz); if (!block || WATER_RE.test(normalizeName(block.name))) return true;
  }
  return false;
}
function hasDryExit(bot, x, y, z, radius = 2) {
  for (let dx = -radius; dx <= radius; dx += 1) for (let dz = -radius; dz <= radius; dz += 1) {
    if (!dx && !dz) continue;
    for (let dy = -1; dy <= 1; dy += 1) if (dryStandAt(bot, Math.floor(x) + dx, Math.floor(y) + dy, Math.floor(z) + dz)) return true;
  }
  return false;
}
export function dryLowlandAllowed(bot, x, y, z) {
  const yy = Number(y);
  if (!Number.isFinite(yy)) return false;
  if (yy >= LOWLAND_MIN_Y) return true;
  if (waterWithinTwo(bot, Math.floor(x), Math.floor(yy), Math.floor(z))) return false;
  return hasDryExit(bot, x, yy, z);
}

function bridgeItem(bot) {
  const items = inventoryItems(bot);
  for (const name of BRIDGE_ORDER) {
    const stack = items.find((it) => normalizeName(it?.name) === name && (Number(it.count) || 0) > 0);
    if (stack) return stack;
  }
  return null;
}

function findBridgeLine(bot, me, beacon, opts = {}) {
  const maxWidth = Math.max(1, Math.min(SHORELINE_BRIDGE_MAX_WIDTH, Number(opts.maxWidth) || SHORELINE_BRIDGE_MAX_WIDTH));
  const from = posOf(me);
  const goal = posOf(beacon);
  if (!from || !goal) return null;
  const feet = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  const dx = goal.x - from.x;
  const dz = goal.z - from.z;
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 1) return null;
  const ux = dx / span;
  const uz = dz / span;
  const hint = Math.max(Number(from.y) || 64, Number(goal.y) || 64);
  let best = null;
  const prefer = Array.isArray(opts.preferDir) ? opts.preferDir : null;
  for (const [sx, sz] of BUCKET_DIRS) {
    const align = sx * ux + sz * uz;
    // The causeway must head at the beacon, never across the bay's narrowest
    // perpendicular arm: a 60-degree cone is the widest useful crossing.
    if (align < 0.5) continue;
    const first = surfaceColumn(bot, feet.x + sx, feet.z + sz, hint);
    if (!first?.water) continue;
    const waterY = first.y;
    let width = 0;
    let x = feet.x + sx;
    let z = feet.z + sz;
    let far = null;
    for (let i = 0; i <= maxWidth; i += 1) {
      const column = surfaceColumn(bot, x, z, hint);
      if (!column) { width = -1; break; }
      if (column.water && column.y === waterY) {
        width += 1;
        x += sx;
        z += sz;
        continue;
      }
      if (width > 0) far = { x, z, y: column.y };
      break;
    }
    if (!far || width <= 0 || width > maxWidth) continue;
    const farBank = bankStandable(bot, far.x, far.z, hint);
    if (!farBank) continue;
    const locked = prefer && prefer[0] === sx && prefer[1] === sz;
    const score = (1 - align) * 100 + width + (locked ? -50 : 0);
    if (!best || score < best.score) {
      best = {
        score,
        waterY,
        width,
        dir: [sx, sz],
        bank: { x: feet.x, z: feet.z },
        far: farBank,
      };
    }
  }
  return best;
}
export function findBridgeLaunchPlan(bot, from, target, opts = {}) {
  const start = posOf(from); if (!start) return null;
  const goal = posOf(target), feet = { x: Math.floor(start.x), y: Math.floor(start.y), z: Math.floor(start.z) };
  const direct = findBridgeLine(bot, start, target, opts);
  if (direct) return { launch: feet, plan: direct, dist: 0 };
  if (!goal) return null;
  const radius = Math.max(1, Math.min(18, Math.floor(Number(opts.scanRadius) || 18)));
  const hint = Math.max(Number(start.y) || 64, Number(goal.y) || 64), cols = new Map(), banned = typeof opts.isBanned === "function" ? opts.isBanned : () => false, wetYs = new Set(); if (Number.isFinite(Number(opts.waterY))) wetYs.add(Math.floor(Number(opts.waterY)));
  if (!wetYs.size) { const rx = goal.x - start.x, rz = goal.z - start.z, rs = Math.hypot(rx, rz); if (rs > 1) for (let d = 2; d <= radius && !wetYs.size; d += 2) { const px = Math.round(start.x + (rx / rs) * d), pz = Math.round(start.z + (rz / rs) * d); for (const dy of [0, -1, -2, -3, -4, -5, -6, 1]) { const b = blockAt(bot, px, feet.y + dy, pz); if (b && waterName(b.name)) { wetYs.add(feet.y + dy); break; } if (b && b.boundingBox === "block") break; } } }
  const colAt = (x, z) => { const k = `${x},${z}`; if (!cols.has(k)) cols.set(k, surfaceColumn(bot, x, z, hint)); return cols.get(k); };
  const wetNeighbor = (lx, lz) => { if (wetYs.size) for (const y of wetYs) { const b = blockAt(bot, lx, y, lz); if (b && waterName(b.name)) return false; } const gx = goal.x - lx, gz = goal.z - lz, span = Math.hypot(gx, gz); for (const [ax, az] of BUCKET_DIRS) { if (!(span > 1) || (ax * gx + az * gz) / span < 0.5) continue; if (wetYs.size) { for (const y of wetYs) { const b = blockAt(bot, lx + ax, y, lz + az); if (b && waterName(b.name)) return true; } } else for (const dy of [0, -1, -2, -3, -4, -5, -6, 1]) { const b = blockAt(bot, lx + ax, feet.y + dy, lz + az); if (b && waterName(b.name)) { wetYs.add(feet.y + dy); return true; } if (b && b.boundingBox === "block") break; } } return false; };
  const maxChecks = Math.min(1500, Math.max(64, Number(opts.maxScanChecks) || 1500)), maxPlans = Math.min(48, Math.max(4, Number(opts.maxPlanChecks) || 48)), wanted = Math.max(1, Math.min(SHORELINE_BRIDGE_MAX_WIDTH, Number(opts.maxWidth) || SHORELINE_BRIDGE_MAX_WIDTH));
  const cheapPlan = (lx, lz) => {
    const dx = goal.x - lx, dz = goal.z - lz, span = Math.hypot(dx, dz); if (!(span > 1)) return false;
    for (const [sx, sz] of BUCKET_DIRS) { if ((sx * dx + sz * dz) / span < 0.5) continue;
      let waterY = null; for (const y of wetYs) { const b = blockAt(bot, lx + sx, y, lz + sz); if (b && waterName(b.name)) { waterY = y; break; } }
      if (waterY == null) continue;
      let width = 0; for (let i = 1; i <= wanted + 1; i += 1) { const b = blockAt(bot, lx + sx * i, waterY, lz + sz * i); if (!b || !waterName(b.name)) { if (width > 0 && width <= wanted) return true; break; } width += 1; }
    }
    return false;
  };
  let best = null, checks = 0, plans = 0;
  for (let r = 1; r <= radius; r += 1) {
    if (best && r > best.dist) break;
    const cells = []; for (let dx = -r; dx <= r; dx += 1) for (let dz = -r; dz <= r; dz += 1) if (Math.max(Math.abs(dx), Math.abs(dz)) === r) cells.push([dx, dz]);
    cells.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    for (const [dx, dz] of cells) {
      const d0 = Math.hypot(dx, dz); if (d0 > radius) continue;
      if (checks >= maxChecks || plans >= maxPlans || (best && d0 > best.dist + 1e-9)) break;
      const lx = feet.x + dx, lz = feet.z + dz;
      if (banned(lx, lz)) continue;
      checks += 1;
      if (!wetNeighbor(lx, lz)) continue;
      if (!cheapPlan(lx, lz)) continue;
      const col = colAt(lx, lz);
      if (!col || col.water || col.fluid || col.block?.boundingBox !== "block" || Math.abs(col.y - feet.y) > 6) continue;
      const foot = blockAt(bot, lx, col.y + 1, lz), head = blockAt(bot, lx, col.y + 2, lz);
      if (!foot || !head || fluidName(foot.name) || fluidName(head.name) || foot.boundingBox === "block" || head.boundingBox === "block") continue;
      if (col.y + 1 < LOWLAND_MIN_Y && !dryLowlandAllowed(bot, lx, col.y + 1, lz)) continue;
      const stand = { x: lx, y: col.y + 1, z: lz }, plan = findBridgeLine(bot, stand, target, opts);
      if (!plan) continue;
      plans += 1;
      const farD = Math.hypot(plan.far.x - goal.x, plan.far.z - goal.z);
      if (!best || d0 < best.dist - 1e-9 || (Math.abs(d0 - best.dist) < 1e-9 && (plan.width < best.plan.width || (plan.width === best.plan.width && farD < best.farD)))) best = { launch: stand, plan, dist: d0, farD };
    }
  }
  return best ? { launch: best.launch, plan: best.plan, dist: best.dist } : null;
}

/**
 * One causeway block at the water-surface level, placed against the verified
 * horizontal face of the current dry reference block. The caller may only walk
 * after this returns a confirmed solid (boundingBox === "block") under the next
 * cell — never step into the water.
 */
export async function bridgeStep(bot, ctx, course, me, beacon, opts = {}) {
  if (!bot || !course || !beacon) return null;
  const from = posOf(me);
  if (!from) return null;
  const minCobble = Number.isFinite(Number(opts.minCobble)) ? Number(opts.minCobble) : SHORELINE_BRIDGE_MIN_COBBLE;
  const water = waterState(course, beacon.key);
  const started = !!(water.bridge && Number(water.bridge.placed) > 0);
  if (!started && countBridgeMaterial(bot) < minCobble) return { ok: false, reason: "cobble-short", need: minCobble };
  if (started && !bridgeItem(bot)) return { ok: false, reason: "no-bridge-material" };
  const hint = Math.max(Number(from.y) || 64, Number(beacon.y) || 64);
  const feet = { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) };
  const plan = findBridgeLine(bot, from, beacon, {
    ...opts,
    preferDir: water.bridge && Array.isArray(water.bridge.dir) ? water.bridge.dir : null,
  });
  if (!plan) {
    // m2b72: only the far side of the water proves the crossing. The launch
    // bank or a dry neighbour behind it (dot <= 0 or zero placed blocks) is
    // never a far bank.
    const bridge = water.bridge && typeof water.bridge === "object" ? water.bridge : null;
    const bdir = Array.isArray(bridge?.dir) ? bridge.dir : (bridge?.dir ? [bridge.dir.dx, bridge.dir.dz] : null);
    const forward = (bdir
      ? [bdir]
      : BUCKET_DIRS.filter(([sx, sz]) => sx * (Number(beacon.x) - from.x) + sz * (Number(beacon.z) - from.z) > 0))
      .find(([sx, sz]) => {
        const v = surfaceColumn(bot, feet.x + sx, feet.z + sz, hint);
        return !!v && !v.water && !v.fluid;
      });
    const bStart = bridge?.start;
    const sdx = Number(bdir?.[0]) || 0;
    const sdz = Number(bdir?.[1]) || 0;
    const along = bridge && bStart ? (from.x - Number(bStart.x) - 0.5) * sdx + (from.z - Number(bStart.z) - 0.5) * sdz : 0;
    const farDot = bridge?.farBank && bStart
      ? (Number(bridge.farBank.x) - Number(bStart.x)) * sdx + (Number(bridge.farBank.z) - Number(bStart.z)) * sdz
      : Infinity;
    const spanW = Number(bridge?.waterWidth ?? bridge?.span ?? 0);
    const atFar = !!bridge?.farBank && Math.floor(from.x) === Math.floor(Number(bridge.farBank.x)) && Math.floor(from.z) === Math.floor(Number(bridge.farBank.z));
    const crossed = !!bridge && Number(bridge.placedCount ?? bridge.placed ?? 0) > 0 && along > 0
      && (atFar || along >= farDot - 1.01 || (spanW > 0 && along >= spanW - 0.5));
    const floor = blockAt(bot, feet.x, feet.y - 1, feet.z);
    const dryFloor = !!floor && floor.boundingBox === "block" && !fluidName(floor.name) && !WATER_RE.test(normalizeName(floor.name));
    if (crossed && dryFloor && (forward || atFar)) {
      water.bridge = null;
      return { ok: true, done: true, reason: "far-bank" };
    }
    return { ok: false, reason: "no-narrow-strip" };
  }
  const [sx, sz] = plan.dir;
  const target = { x: feet.x + sx, y: plan.waterY, z: feet.z + sz };
  if (Math.hypot(target.x - from.x, target.z - from.z) > 4.2) return { ok: false, reason: "out-of-reach" };
  const ref = blockAt(bot, target.x - sx, plan.waterY, target.z - sz);
  if (!ref || ref.boundingBox !== "block" || fluidName(ref.name) || HOT_RE.test(normalizeName(ref.name))) {
    return { ok: false, reason: "no-reference-face" };
  }
  const column = surfaceColumn(bot, target.x, target.z, hint);
  if (!column?.water || column.y !== plan.waterY) return { ok: false, reason: "target-not-water" };
  const above = blockAt(bot, target.x, plan.waterY + 1, target.z);
  if (!above || (above.boundingBox === "block" && !fluidName(above.name))) return { ok: false, reason: "target-roofed" };
  const item = bridgeItem(bot);
  if (!item) return { ok: false, reason: "no-bridge-material" };
  const face = new Vec3(sx, 0, sz);
  const shielded = () => bot?._combatReflex?._blocking === true || (bot?.usingHeldItem === true && normalizeName(bot?.inventory?.slots?.[45]?.name || "") === "shield");
  const wasShielded = shielded();
  let outcome = null;
  try {
    outcome = await controlled(ctx?.control, ctx?.token, async () => {
      await bot.equip?.(item, "hand");
      await bot.lookAt?.(new Vec3(target.x + 0.5, plan.waterY + 0.5, target.z + 0.5), true).catch(() => {});
      if (!wasShielded && shielded()) return { ok: false, reason: "shield-raised", deferred: true };
      await bot.placeBlock?.(ref, face);
      return null;
    });
  } catch (err) {
    return { ok: false, reason: "place-failed", message: err?.message || String(err) };
  }
  if (outcome?.deferred) return outcome;
  const placed = blockAt(bot, target.x, plan.waterY, target.z);
  if (!placed || placed.boundingBox !== "block" || fluidName(placed.name)) {
    return { ok: false, reason: "place-unconfirmed" };
  }
  water.bridge = water.bridge && typeof water.bridge === "object" ? water.bridge : {
    key: beacon.key,
    start: { x: feet.x, y: feet.y, z: feet.z },
    dir: plan.dir,
    lastConfirmedBlock: { x: feet.x, y: feet.y, z: feet.z },
    farBank: { x: plan.far.x, y: plan.far.y, z: plan.far.z },
    placed: 0,
    placedCount: 0,
    consecutiveFails: 0,
    waterWidth: plan.width,
    waterY: plan.waterY,
  };
  water.bridge.key = beacon.key;
  water.bridge.dir = plan.dir;
  if (!water.bridge.farBank) water.bridge.farBank = { x: plan.far.x, y: plan.far.y, z: plan.far.z };
  if (!(Number(water.bridge.waterWidth) > 0)) water.bridge.waterWidth = plan.width;
  water.bridge.placed = (Number(water.bridge.placed) || 0) + 1;
  water.bridge.placedCount = (Number(water.bridge.placedCount) || 0) + 1;
  water.bridge.lastConfirmedBlock = { x: target.x, y: plan.waterY + 1, z: target.z };
  water.bridge.consecutiveFails = 0;
  water.bridge.waterY = plan.waterY;
  return {
    ok: true,
    placed: true,
    hop: { x: target.x, y: plan.waterY + 1, z: target.z },
    waterY: plan.waterY,
    dir: plan.dir,
    reference: { x: ref.position?.x ?? target.x - sx, y: plan.waterY, z: ref.position?.z ?? target.z - sz },
    face: { x: sx, y: 0, z: sz },
    remaining: Math.max(0, plan.width - 1),
  };
}
