import { Vec3 } from "vec3";
import { normalizeName } from "../../planner/snapshot.js";

export const GOLD_AGGRO_RE = /^(nether_gold_ore|gilded_blackstone|gold_block|raw_gold_block|gold_ore|deepslate_gold_ore)$/;
export const RETREAT_VISIT_TTL_MS = 45_000;
export const APPROACH_FAIL_TTL_MS = 60_000;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal)$/; const LAVA_FIRE_RE = /^(lava|flowing_lava|fire|soul_fire)$/;
const DRY_BAD_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|water|flowing_water|nether_portal|gravel|sand|red_sand|suspicious_gravel|suspicious_sand)$/;
const SOFT_RE = /^(netherrack|basalt|smooth_basalt|polished_basalt|blackstone|polished_blackstone|nether_quartz_ore)$/;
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
    if (GOLD_AGGRO_RE.test(nameOf(b0)) || GOLD_AGGRO_RE.test(nameOf(b1))) continue;
    if (!drySolid(bf)) continue;
    if (!softBlock(b0) && !(safeAir(b0) || softBlock(b0))) continue;
    if (!softBlock(b1) && !(safeAir(b1) || softBlock(b1))) continue;
    if (!softBlock(b0) && !softBlock(b1)) continue;
    return { dx: d.dx, dz: d.dz };
  }
  return null;
}

export function noteBarterCarve(ctx, dc) {
  if (!dc || !dc.acted || !(Number(dc.dug) > 0)) return;
  const pl = ctx?.planner;
  if (pl && typeof pl === "object") {
    if ("_migratedHolds" in pl) pl._migratedHolds = 0;
    if ("_migratedHoldAnchor" in pl) pl._migratedHoldAnchor = null;
  }
}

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
