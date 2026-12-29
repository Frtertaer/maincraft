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
export function blockAt(bot, x, y, z) {
  try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))); } catch { return null; }
}

// Check the take-off cell as well as the destination, including after the roof opens.
export function safeHeadroom(bot, { anchor, dy }, cleared = false) {
  if (dy !== 1) return true;
  const { x, y, z } = anchor;
  const roof = blockAt(bot, x, y + 2, z), above = blockAt(bot, x, y + 3, z);
  if (!AIR.test(name(roof)) && (cleared || !dry(roof) || !SCOUT_CARVE_RE.test(name(roof)))) return false;
  if (!above || SIDE.test(name(above)) || FALLING.test(name(above))) return false;
  return CARDS.every(([dx, dz]) => {
    const side = blockAt(bot, x + dx, y + 2, z + dz);
    return side && !SIDE.test(name(side));
  });
}

function probeColumn(bot, x, y, z) {
  let gap = 0;
  for (let depth = 1; depth <= 12; depth++) {
    const b = blockAt(bot, x, y - depth, z);
    if (!b) break;
    if (/^(lava|flowing_lava)$/.test(name(b))) return -1;
    if (b.boundingBox === "block") {
      if (!dry(b)) return 0;
      const feet = blockAt(bot, x, y, z);
      return depth === 1 && (AIR.test(name(feet)) || SCOUT_CARVE_RE.test(name(feet))) ? 1 : 0;
    }
    gap = AIR.test(name(b)) ? gap + 1 : 0;
    if (gap >= 4) return -1;
  }
  return 0;
}

// Overlapping rays share probes only for this frontier snapshot.
export function abyssExposure(bot, { nx, ny, nz, dx, dz }, cache = new Map()) {
  let abyssExposure = 0, solidMass = 0;
  for (let k = 1; k <= 3; k++) for (let side = -1; side <= 1; side++) {
    const x = nx + dx * k - dz * side, z = nz + dz * k + dx * side;
    const key = `${x},${ny},${z}`;
    if (!cache.has(key)) cache.set(key, probeColumn(bot, x, ny, z));
    const probe = cache.get(key);
    if (probe < 0) abyssExposure++;
    if (probe > 0) solidMass++;
  }
  return { abyssExposure, solidMass };
}

export function recoveryScore(cand, me, nearAbyss, reorient) {
  const { anchor, dy, ny, abyssExposure, solidMass, bfsDist } = cand;
  const dist = Math.hypot(anchor.x + 0.5 - me.x, anchor.y - me.y, anchor.z + 0.5 - me.z);
  let score = dist <= 3.5 ? 3 : dist > 7 ? -6 : 0;
  if (bfsDist != null) score -= Math.min(6, bfsDist * 0.35);
  if (abyssExposure > 0) { score -= (ny <= 46 ? 24 : 12) + (dy <= 0 && ny < 56 ? 6 : 0); return score - 12 - abyssExposure * 14; }
  if (solidMass > 0) score += 6 + solidMass * (reorient ? 2 : 0.7);
  if (dy === 1 && ny < 56 && (me.y <= 48 || nearAbyss || reorient)) score += reorient ? 18 : 10;
  return score;
}

export function gotoBudgetLeft(ctx) {
  const gb = ctx?.gotoBudget;
  return !gb || Number(gb.count ?? gb.used ?? 0) < Math.min(2, Number(gb.max ?? 2));
}

export const anchorKey = c => `${c.x},${c.y},${c.z}|*`;
export function recoverApproach(course, anchor, frontier, before, after, result) {
  const message = `${result?.message || ""} ${result?.reason || ""}`;
  if (!/pathfinder[ _-]*timeout|no[ _-]*path/i.test(message) || /goal superseded/i.test(message)) return [];
  const now = Date.now(), bans = course.tunnelBans ||= {};
  for (const key of Object.keys(bans)) if (bans[key] <= now) delete bans[key];
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 1; dy++) {
    const key = anchorKey({ x: anchor.x + dx, y: anchor.y + dy, z: anchor.z + dz });
    bans[key] = now + 105_000;
  }
  course.approachTimeouts = (Number(course.approachTimeouts) || 0) + 1;
  const local = frontier.filter(({ anchor: a }) => !(bans[anchorKey(a)] > now) &&
    Math.abs(a.y - after.y) <= 1 && Math.hypot(a.x + 0.5 - after.x, a.z + 0.5 - after.z) <= 4);
  if (course.approachTimeouts >= 2 || !local.length) {
    course.tunnelDir = null;
    course.reorientUntil = now + 30_000;
  }
  const distance = Math.hypot(anchor.x + 0.5 - before.x, anchor.y - before.y, anchor.z + 0.5 - before.z);
  return distance > 3.5 ? local : [];
}

export function tableDrop(bot, placed) {
  const center = { x: placed.x + 0.5, y: placed.y, z: placed.z + 0.5 };
  let best = center, nearest = 4.5;
  for (const entity of Object.values(bot.entities || {})) {
    const p = entity?.position;
    if (!p || entity.isValid === false) continue;
    let item;
    try { item = entity.getDroppedItem?.() || entity.item; } catch { continue; }
    if (item ? name(item) !== "crafting_table" : !/^(item|crafting_table)$/i.test(entity.name || entity.objectType)) continue;
    const d = Math.hypot(p.x - placed.x, p.y - placed.y, p.z - placed.z);
    if (d <= nearest) {
      best = { x: p.x, y: p.y, z: p.z };
      nearest = d;
    }
  }
  return best;
}

export async function tableStep(bot, ctx, target, pickup, run) {
  const { x, y, z } = target;
  const feet = blockAt(bot, x, y, z);
  if (!gotoBudgetLeft(ctx) || !dry(blockAt(bot, x, y - 1, z))) return false;
  if (!AIR.test(name(blockAt(bot, x, y + 1, z)))) return false;
  if (pickup ? !AIR.test(name(feet)) : name(feet) !== "crafting_table") return false;
  const mv = bot.pathfinder?.movements, canDig = mv?.canDig, gb = ctx.gotoBudget;
  if (gb) gb.count = Number(gb.count ?? gb.used ?? 0) + 1;
  try {
    if (mv) mv.canDig = false;
    const result = await run({ type: "goto", target, x, y, z, canDig: false, allowWet: false,
      range: pickup ? 0.6 : 1.5, timeoutMs: pickup ? 1800 : 2500 });
    return result?.ok === true;
  } catch (err) {
    ctx.log?.(`[nether] crafting_table goto failed: ${err.message}`);
    return false;
  } finally {
    if (mv) mv.canDig = canDig;
  }
}
