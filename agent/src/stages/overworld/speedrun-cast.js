import { Vec3 } from "vec3";
export const SPEEDRUN_REACH = 4.0;
const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AIR_RE = /^(air|cave_air|void_air)$/, SOFT_RE = /^(short_grass|tall_grass|fern|large_fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen)$/, PASSABLE_RE = /^(air|cave_air|void_air|short_grass|tall_grass|fern|large_fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, LAVA_RE = /^(lava|flowing_lava)$/, WATER_RE = /^(water|flowing_water|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const UNBREAKABLE_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest)$/;
const DIRT_RE = /^(dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mycelium|gravel|sand|red_sand|clay)$/, SCAFFOLD_RE = /^(cobblestone|cobbled_deepslate|blackstone|stone|dirt|andesite|diorite|granite|tuff|gravel|sand)$|_planks$/;
const SCAFFOLD_ORDER = ["cobblestone", "cobbled_deepslate", "blackstone", "stone", "dirt", "andesite", "diorite", "granite", "tuff", "gravel", "sand"], STONE_TOOLS = new Set(["stone_pickaxe", "stone_shovel"]);
const P = {
  frame: [[1, 0, 0], [2, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [3, 1, 0], [3, 2, 0], [3, 3, 0], [1, 4, 0], [2, 4, 0]],
  interior: [[1, 1, 0], [1, 2, 0], [1, 3, 0], [2, 1, 0], [2, 2, 0], [2, 3, 0]],
  mold: [[0, 0, 0], [3, 0, 0], [0, 0, -1], [0, 1, -1], [0, 2, -1], [0, 3, -1], [0, 4, -1], [1, 3, -1], [2, 3, -1], [0, 4, -2], [1, 4, -2], [2, 4, -2], [0, 4, 0], [1, 1, -1], [2, 1, -1], [1, 1, 1], [2, 1, 1]],
  lip: [[1, 1, 1], [2, 1, 1]],
  phases: [{ water: [1, 4, -1], cells: [[1, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [1, 4, 0]] }, { water: [2, 4, -1], cells: [[2, 0, 0], [3, 1, 0], [3, 2, 0], [3, 3, 0], [2, 4, 0]] }],
  pourRef: { "1,0,0": [[0, 0, 0], [1, 0, 0]], "2,0,0": [[3, 0, 0], [-1, 0, 0]], "1,4,0": [[0, 4, 0], [1, 0, 0]], "2,4,0": [[1, 4, 0], [1, 0, 0]], "0,1,0": [[0, 0, 0], [0, 1, 0]], "0,2,0": [[0, 1, 0], [0, 1, 0]], "0,3,0": [[0, 2, 0], [0, 1, 0]], "3,1,0": [[3, 0, 0], [0, 1, 0]], "3,2,0": [[3, 1, 0], [0, 1, 0]], "3,3,0": [[3, 2, 0], [0, 1, 0]] },
};
const freezeDeep = (v) => (Array.isArray(v) ? Object.freeze(v.map(freezeDeep)) : v && typeof v === "object" ? Object.freeze(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, freezeDeep(x)]))) : v);
export const SPEEDRUN_MOLD_PLAN = freezeDeep(P);
const ORIENTS = [{ ux: 1, uz: 0, wx: 0, wz: 1 }, { ux: 0, uz: 1, wx: -1, wz: 0 }, { ux: -1, uz: 0, wx: 0, wz: -1 }, { ux: 0, uz: -1, wx: 1, wz: 0 }];
const norm = (v) => String(v || "").toLowerCase().replace(/^minecraft:/, "").replaceAll(" ", "_"), keyOf = (x, y, z) => `${x},${y},${z}`;
function blockAt(bot, x, y, z) { try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null; } catch { return null; } }
const bname = (b) => norm(b?.name), fluidLevel = (b) => Number(b?.getProperties?.()?.level ?? b?.stateProperties?.level ?? b?._properties?.level ?? (typeof b?.metadata === "number" ? b.metadata : 0)) || 0;
export const isWaterSource = (b) => Boolean(b && bname(b) === "water" && fluidLevel(b) === 0);
const isLavaSource = (b) => LAVA_RE.test(bname(b)) && fluidLevel(b) === 0, isWaterLike = (b) => !!b && !b.waterlogged && WATER_RE.test(bname(b));
const isSolid = (b) => !!b && b.boundingBox === "block" && bname(b) !== "nether_portal", isSolidSafe = (b) => isSolid(b) && !b.waterlogged && !FLUID_RE.test(bname(b)) && !HOT_RE.test(bname(b));
const dryPassable = (b) => !!b && !b.waterlogged && !FLUID_RE.test(bname(b)) && !HOT_RE.test(bname(b)) && (PASSABLE_RE.test(bname(b)) || b.boundingBox === "empty" || b.boundingBox === "undefined");
const siteCell = (s, [u, v, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + v, z: s.oz + u * s.uz + w * s.wz });
const worldDir = (s, [du, dv, dw]) => new Vec3(du * s.ux + dw * s.wx, dv, du * s.uz + dw * s.wz);
const cellVec = (p) => new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5);
export const EYE_STAND = 1.62, EYE_SNEAK = 1.27;
export const effectiveEyeHeight = (bot, sneaking) => (typeof sneaking === "boolean" ? sneaking : Boolean(bot?.getControlState?.("sneak"))) ? EYE_SNEAK : Number(bot?.entity?.eyeHeight) || EYE_STAND;
const eyeVec = (p, bot, sneaking) => new Vec3(p.x, p.y + effectiveEyeHeight(bot, sneaking), p.z);
export async function lookAim(bot, pt, sneaking) {
  const eye = eyeVec(bot.entity.position, bot, sneaking), dx = pt.x - eye.x, dy = pt.y - eye.y, dz = pt.z - eye.z;
  return typeof bot.look === "function" ? bot.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)), true) : bot.lookAt?.(pt, true);
}

export function speedrunFootSafe(bot, x, y, z) {
  x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
  if (!isSolidSafe(blockAt(bot, x, y - 1, z))) return false;
  const feet = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z);
  if (!feet || !head || !dryPassable(feet) || !dryPassable(head)) return false;
  for (const [dx, dz] of DIRS4) for (const yy of [y, y + 1]) { const n = blockAt(bot, x + dx, yy, z + dz); if (!n || n.waterlogged || FLUID_RE.test(bname(n)) || HOT_RE.test(bname(n))) return false; }
  return true;
}
export function speedrunBfsReachable(bot, from, maxNodes = 420) {
  const out = new Map(), p = from || bot?.entity?.position; out.truncated = false; if (!p) return out;
  const sx = Math.floor(Number(p.x)), sz = Math.floor(Number(p.z)); let sy = Math.floor(Number(p.y));
  if (!speedrunFootSafe(bot, sx, sy, sz)) { let ok = false; for (const dy of [-1, 1]) if (speedrunFootSafe(bot, sx, sy + dy, sz)) { sy += dy; ok = true; break; } if (!ok) return out; }
  const limit = Math.max(1, Number(maxNodes) || 420), queue = [[sx, sy, sz]]; let head = 0; out.set(keyOf(sx, sy, sz), { x: sx, y: sy, z: sz, hops: 0, parent: null });
  outer: for (; head < queue.length; head += 1) {
    const [x, y, z, h0] = queue[head], d = (Number(h0) || 0) + 1;
    for (const [dx, dz] of DIRS4) for (const ny of [y, y - 1, y + 1]) {
      const nx = x + dx, nz = z + dz, k = keyOf(nx, ny, nz); if (out.has(k) || !speedrunFootSafe(bot, nx, ny, nz)) continue;
      if (ny !== y) { const h = blockAt(bot, nx, Math.max(y, ny) + 1, nz); if (!h || !dryPassable(h)) continue; }
      if (out.size >= limit) break outer;
      out.set(k, { x: nx, y: ny, z: nz, hops: d, parent: keyOf(x, y, z) }); queue.push([nx, ny, nz, d]);
    }
  }
  out.truncated = head < queue.length;
  return out;
}
function bfsPath(bfs, targetKey) {
  if (!bfs || !bfs.has(targetKey)) return null; const out = [], seen = new Set(); let k = targetKey;
  while (k !== null && k !== undefined) { if (seen.has(k) || !bfs.has(k)) return null; seen.add(k); const n = bfs.get(k); out.push({ x: n.x, y: n.y, z: n.z, key: k, hops: n.hops }); if (n.hops === 0) return out.reverse(); k = n.parent; }
  return null;
}
function isTimeoutReason(r) { return /timeout|timed out/i.test(`${r?.reason || ""} ${r?.message || ""}`); }
function botCellKey(bot) { const p = bot?.entity?.position; return p ? keyOf(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) : null; }
function predictedWaterKeys(bot, site, ph) {
  const keys = new Set(), wc = siteCell(site, ph.water), maxDrop = Math.max(2, ph.water[1] + 2);
  const waterOpen = (b) => Boolean(b) && (dryPassable(b) || WATER_RE.test(bname(b)));
  const addDrop = (x, y0, z) => { for (let y = y0, n = 0; y >= site.oy + 1 && n < maxDrop && waterOpen(blockAt(bot, x, y, z)); y -= 1, n += 1) keys.add(keyOf(x, y, z)); };
  keys.add(keyOf(wc.x, wc.y, wc.z));
  for (let v = 1; v <= ph.water[1]; v += 1) { const c = siteCell(site, [ph.water[0], v, 0]); keys.add(keyOf(c.x, c.y, c.z)); }
  for (const [dx, dz] of DIRS4) { const nx = wc.x + dx, nz = wc.z + dz; if (wc.y >= site.oy + 1 && waterOpen(blockAt(bot, nx, wc.y, nz))) { keys.add(keyOf(nx, wc.y, nz)); addDrop(nx, wc.y - 1, nz); } }
  addDrop(wc.x, wc.y - 1, wc.z);
  return keys;
}
function standSafeAfterWater(stand, waterKeys) { const c = stand?.cell || stand, x = Math.floor(c.x), y = Math.floor(c.y), z = Math.floor(c.z); if (waterKeys.has(keyOf(x, y, z)) || waterKeys.has(keyOf(x, y + 1, z))) return false; for (const [dx, dz] of DIRS4) for (const yy of [y - 1, y, y + 1]) if (waterKeys.has(keyOf(x + dx, yy, z + dz))) return false; return true; }
function rayClear(bot, eye, point, ignoreKey = null, opts = {}) {
  const dx = point.x - eye.x, dy = point.y - eye.y, dz = point.z - eye.z, len = Math.hypot(dx, dy, dz); if (!(len > 1e-6)) return true;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z);
  const tx = Math.floor(point.x), ty = Math.floor(point.y), tz = Math.floor(point.z), sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
  const dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
  let mx = sx ? (Math.floor(eye.x) + (sx > 0 ? 1 : 0) - eye.x) / dx : Infinity, my = sy ? (Math.floor(eye.y) + (sy > 0 ? 1 : 0) - eye.y) / dy : Infinity, mz = sz ? (Math.floor(eye.z) + (sz > 0 ? 1 : 0) - eye.z) / dz : Infinity;
  for (let guard = 0; guard < 64; guard += 1) {
    if (x === tx && y === ty && z === tz) return true;
    const t = Math.min(mx, my, mz); if (t > 1) return true;
    if (mx === t) { x += sx; mx += dtx; } else if (my === t) { y += sy; my += dty; } else { z += sz; mz += dtz; }
    if (keyOf(x, y, z) === ignoreKey) continue;
    const b = blockAt(bot, x, y, z); if (!b) continue;
    if (isSolid(b)) return false;
    if (opts.noSource && (isLavaSource(b) || isWaterSource(b))) return false; if (opts.stopFluid && (b.waterlogged || FLUID_RE.test(bname(b)) || HOT_RE.test(bname(b)))) return false;
  }
  return true;
}
function rayFirstHit(bot, eye, pt) {
  const dx = pt.x - eye.x, dy = pt.y - eye.y, dz = pt.z - eye.z, len = Math.hypot(dx, dy, dz); if (!(len > 1e-6)) return null;
  const ux = dx / len, uy = dy / len, uz = dz / len, sx = Math.sign(ux), sy = Math.sign(uy), sz = Math.sign(uz), dtx = sx ? Math.abs(1 / ux) : Infinity, dty = sy ? Math.abs(1 / uy) : Infinity, dtz = sz ? Math.abs(1 / uz) : Infinity;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), mx = sx ? (x + (sx > 0 ? 1 : 0) - eye.x) / ux : Infinity, my = sy ? (y + (sy > 0 ? 1 : 0) - eye.y) / uy : Infinity, mz = sz ? (z + (sz > 0 ? 1 : 0) - eye.z) / uz : Infinity;
  for (let g = 0; g < 64; g += 1) {
    const t = Math.min(mx, my, mz); if (t > SPEEDRUN_REACH + 1e-9) return null;
    if (mx === t) { x += sx; mx += dtx; } else if (my === t) { y += sy; my += dty; } else { z += sz; mz += dtz; }
    const b = blockAt(bot, x, y, z), n = bname(b), k = keyOf(x, y, z); if (!b || AIR_RE.test(n)) continue;
    if (isSolid(b) || ((WATER_RE.test(n) || LAVA_RE.test(n)) && !b.waterlogged && fluidLevel(b) === 0)) return { x, y, z, key: k, b };
  }
  return null;
}
export function rayHitsTopFace(bot, eye, border, facePt) {
  if (!bot?.blockAt || !eye || !border || !facePt) return false;
  const bx = Math.floor(border.x), by = Math.floor(border.y), bz = Math.floor(border.z), ty = by + 1, dx = facePt.x - eye.x, dy = facePt.y - eye.y, dz = facePt.z - eye.z, len = Math.hypot(dx, dy, dz);
  if (!(len > 1e-6) || eye.y <= ty + 1e-9 || eye.distanceTo(facePt) > SPEEDRUN_REACH + 1e-9) return false;
  const ux = dx / len, uy = dy / len, uz = dz / len, sx = Math.sign(ux), sy = Math.sign(uy), sz = Math.sign(uz), dtx = sx ? Math.abs(1 / ux) : Infinity, dty = sy ? Math.abs(1 / uy) : Infinity, dtz = sz ? Math.abs(1 / uz) : Infinity; if (!(uy < -1e-9)) return false;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), mx = sx ? (x + (sx > 0 ? 1 : 0) - eye.x) / ux : Infinity, my = sy ? (y + (sy > 0 ? 1 : 0) - eye.y) / uy : Infinity, mz = sz ? (z + (sz > 0 ? 1 : 0) - eye.z) / uz : Infinity;
  for (let g = 0; g < 64; g += 1) {
    const t = Math.min(mx, my, mz); if (t > SPEEDRUN_REACH + 0.5 + 1e-9) return false; let ax = 0;
    if (mx === t) { x += sx; mx += dtx; } else if (my === t) { y += sy; my += dty; ax = 1; } else { z += sz; mz += dtz; ax = 2; }
    const b = blockAt(bot, x, y, z); if (!b || !isSolid(b) || AIR_RE.test(bname(b))) continue;
    if (x !== bx || y !== by || z !== bz || ax !== 1 || sy !== -1) return false;
    const ex = eye.x + ux * t, ey = eye.y + uy * t, ez = eye.z + uz * t, pl = keyOf(x, y + 1, z); return Math.abs(ey - ty) <= 1e-6 && pl === keyOf(bx, ty, bz) && ex >= bx + 0.15 - 1e-9 && ex <= bx + 0.85 + 1e-9 && ez >= bz + 0.15 - 1e-9 && ez <= bz + 0.85 + 1e-9;
  }
  return false;
}
const lavaAbort = () => ({ ok: true, acted: false, fallback: false, nostall: true, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" });
const isBudgetReason = (r) => Boolean(r?.budget || r?.reason === "goto-budget" || r?.reason === "no-goto" || r?.reason === "speedrun-budget");
const budgetStop = (r) => ({ ok: true, acted: false, done: false, fallback: false, nostall: true, reason: "speedrun-budget", message: r?.message || "speedrun goto budget spent" });
function isLavaHazardNow(bot) { const e = bot?.entity, p = e?.position; if (e?.isInLava === true || bot?._lavaRescueActive === true) return true; if (!p) return false; const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), below = blockAt(bot, x, y - 1, z); return LAVA_RE.test(bname(blockAt(bot, x, y, z))) || LAVA_RE.test(bname(blockAt(bot, x, y + 1, z))) || (LAVA_RE.test(bname(below)) && !isSolidSafe(below)); }
function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {
  if (!bot?.blockAt || !eye || !ref || !aimPt) return false; const rx = Math.floor(ref.x), ry = Math.floor(ref.y), rz = Math.floor(ref.z), dx = aimPt.x - eye.x, dy = aimPt.y - eye.y, dz = aimPt.z - eye.z, len = Math.hypot(dx, dy, dz); if (!(len > 1e-6) || len > maxDist + 1e-9) return false;
  const ux = dx / len, uy = dy / len, uz = dz / len, sx = Math.sign(ux), sy = Math.sign(uy), sz = Math.sign(uz), dtx = sx ? Math.abs(1 / ux) : Infinity, dty = sy ? Math.abs(1 / uy) : Infinity, dtz = sz ? Math.abs(1 / uz) : Infinity; let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), mx = sx ? (x + (sx > 0 ? 1 : 0) - eye.x) / ux : Infinity, my = sy ? (y + (sy > 0 ? 1 : 0) - eye.y) / uy : Infinity, mz = sz ? (z + (sz > 0 ? 1 : 0) - eye.z) / uz : Infinity;
  for (let g = 0; g < 64; g += 1) {
    const t = Math.min(mx, my, mz); if (t > len + 0.08 + 1e-9) return false; let nx = 0, ny = 0, nz = 0; if (mx === t) { x += sx; mx += dtx; nx = -sx; } else if (my === t) { y += sy; my += dty; ny = -sy; } else { z += sz; mz += dtz; nz = -sz; }
    const b = blockAt(bot, x, y, z), n = bname(b); if (!b || AIR_RE.test(n) || PASSABLE_RE.test(n) || FLUID_RE.test(n) || b.waterlogged || HOT_RE.test(n) || b.boundingBox !== "block") continue;
    if (x !== rx || y !== ry || z !== rz) { if (y < minY) continue; return false; }
    if (target && (rx + nx !== Math.floor(target.x) || ry + ny !== Math.floor(target.y) || rz + nz !== Math.floor(target.z))) return false; return true;
  } return false;
}
function hasRayMargin(bot, stand, ref, target, aimPt) {
  if (!ref || !target || !aimPt) return true; const c = stand?.cell || stand, cx = c.x + 0.5, cy = c.y + EYE_STAND, cz = c.z + 0.5, r = 0.28, offs = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [r, -r], [-r, r], [-r, -r]];
  for (const [ox, oz] of offs) if (!rayHitsRefFace(bot, new Vec3(cx + ox, cy, cz + oz), ref, target, aimPt, SPEEDRUN_REACH + (ox || oz ? 0.3 : 0), ox || oz ? c.y : -Infinity)) return false; return true;
}
function visibleWaterAims(bot, eye, target) {
  if (!bot?.blockAt || !eye || !target) return [];
  const tx = Math.floor(target.x), ty = Math.floor(target.y), tz = Math.floor(target.z), key = keyOf(tx, ty, tz), cx = tx + 0.5, cz = tz + 0.5, sx = eye.x < cx ? -1 : 1, sz = eye.z < cz ? -1 : 1, tb = blockAt(bot, tx, ty, tz), wet = isWaterSource(tb), ox = sx > 0 ? 0.80 : 0.20, oz = sz > 0 ? 0.80 : 0.20;
  const pts = [[cx, ty + 0.5, cz], [cx, ty + 0.25, cz], [cx, ty + 0.72, cz], [cx + sx * 0.30, ty + 0.35, cz], [cx, ty + 0.35, cz + sz * 0.30], [tx + ox, ty + 0.25, tz + oz], [cx + sx * 0.42, ty + 0.16, cz + sz * 0.42], [cx, ty + 0.15, cz], [cx + sx * 0.42, ty + 0.35, cz], [cx, ty + 0.35, cz + sz * 0.42], [cx + sx * 0.42, ty + 0.35, cz + sz * 0.42]], out = [];
  for (const [x, y, z] of pts) { const pt = new Vec3(x, y, z); if (eye.distanceTo(pt) <= SPEEDRUN_REACH + 1e-9 && (wet ? rayFirstHit(bot, eye, pt)?.key === key : rayClear(bot, eye, pt, key, { stopFluid: true }))) out.push(pt); }
  const low = (p) => (Math.min(p.x - tx, tx + 1 - p.x, p.y - ty, ty + 1 - p.y, p.z - tz, tz + 1 - p.z) < 0.15 - 1e-9 ? 1 : 0); out.sort((a, b) => low(a) - low(b));
  return out;
}
let _lastAims = null;
export function pickVisibleWaterAim(bot, eye, target) { _lastAims = visibleWaterAims(bot, eye, target); return _lastAims[0] || null; }
export function pickVisibleWaterAims(bot, eye, target) { const first = pickVisibleWaterAim(bot, eye, target), aims = _lastAims; _lastAims = null; return Array.isArray(aims) ? aims : first ? [first] : []; }
function scoopRayHit(bot, eye, aim, target) {
  if (!bot?.blockAt || !eye || !aim || !target) return false; const dx = aim.x - eye.x, dy = aim.y - eye.y, dz = aim.z - eye.z, len = Math.hypot(dx, dy, dz); if (!(len > 1e-6)) return false;
  const tx = Math.floor(target.x), ty = Math.floor(target.y), tz = Math.floor(target.z), ux = dx / len, uy = dy / len, uz = dz / len, sx = Math.sign(ux), sy = Math.sign(uy), sz = Math.sign(uz), dtx = sx ? Math.abs(1 / ux) : Infinity, dty = sy ? Math.abs(1 / uy) : Infinity, dtz = sz ? Math.abs(1 / uz) : Infinity;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), mx = sx ? (x + (sx > 0 ? 1 : 0) - eye.x) / ux : Infinity, my = sy ? (y + (sy > 0 ? 1 : 0) - eye.y) / uy : Infinity, mz = sz ? (z + (sz > 0 ? 1 : 0) - eye.z) / uz : Infinity;
  const hit = (cx, cy, cz) => { if (cx === tx && cy === ty && cz === tz) return 1; const b = blockAt(bot, cx, cy, cz), n = bname(b); if (!b || AIR_RE.test(n) || PASSABLE_RE.test(n)) return 0; if (FLUID_RE.test(n)) return fluidLevel(b) === 0 ? -1 : 0; return isSolid(b) || (b.boundingBox !== "empty" && b.boundingBox !== "undefined") ? -1 : 0; };
  for (let g = 0; g < 64; g += 1) {
    const t = Math.min(mx, my, mz); if (t > SPEEDRUN_REACH + 1e-9) return false; const ax = mx === t, ay = my === t, az = mz === t, ox = x, oy = y, oz = z; if (ax) { x += sx; mx += dtx; } if (ay) { y += sy; my += dty; } if (az) { z += sz; mz += dtz; }
    if ((ax ? 1 : 0) + (ay ? 1 : 0) + (az ? 1 : 0) > 1) { let res = 0; for (let m = 1; m < 8; m += 1) { if ((!ax && (m & 1)) || (!ay && (m & 2)) || (!az && (m & 4))) continue; const h = hit(ox + (m & 1 ? sx : 0), oy + (m & 2 ? sy : 0), oz + (m & 4 ? sz : 0)); if (h < 0) return false; if (h === 1) res = 1; } if (res === 1) return true; continue; }
    const h = hit(x, y, z); if (h === 1) return true; if (h < 0) return false;
  }
  return false;
}
function scoopAimPoints(bot, source) {
  const x = Math.floor(source.x), y = Math.floor(source.y), z = Math.floor(source.z), cx = x + 0.5, cz = z + 0.5, open = Boolean(dryPassable(blockAt(bot, x, y + 1, z))), out = [];
  if (open) { out.push(new Vec3(cx, y + 0.888, cz), new Vec3(cx + 0.25, y + 0.888, cz), new Vec3(cx - 0.25, y + 0.888, cz), new Vec3(cx, y + 0.888, cz + 0.25), new Vec3(cx, y + 0.888, cz - 0.25)); }
  out.push(new Vec3(cx, y + 0.5, cz), new Vec3(cx, y + 0.72, cz));
  for (const [ox, oz] of [[0.3, 0], [-0.3, 0], [0, 0.3], [0, -0.3]]) out.push(new Vec3(cx + ox, y + 0.5, cz + oz));
  return out;
}
function scoopAimVisible(bot, eye, source) {
  if (!bot?.blockAt || !eye || !source) return null; const r = 0.28, offs = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [r, -r], [-r, r], [-r, -r]], x = Math.floor(source.x), y = Math.floor(source.y), z = Math.floor(source.z), seen = (aim) => offs.every(([ox, oz]) => scoopRayHit(bot, new Vec3(eye.x + ox, eye.y, eye.z + oz), aim, source)), center = new Vec3(x + 0.5, y + 0.5, z + 0.5);
  if (seen(center)) return center;
  for (const aim of scoopAimPoints(bot, source)) if (seen(aim)) return aim; return null;
}
const SR_PATCH = new WeakMap(), SR_GUARDS = new WeakMap(), EMPTY_SCAFFOLD = Object.freeze([]);
export async function withSafeSpeedrunMovements(bot, run) {
  const pf = bot?.pathfinder; if (!pf) return await run();
  const restores = [], seen = new Set();
  const patchProp = (obj, key, value) => {
    let map = SR_PATCH.get(obj); if (!map) { map = new Map(); SR_PATCH.set(obj, map); }
    if (map.has(key)) map.get(key).count += 1; else { const desc = Object.getOwnPropertyDescriptor(obj, key); try { Object.defineProperty(obj, key, { get: () => value, set() {}, configurable: true, enumerable: desc ? desc.enumerable : true }); } catch { if (!map.size) SR_PATCH.delete(obj); return false; } map.set(key, { count: 1, desc }); }
    restores.push(() => { const e = map.get(key); if (!e) return; e.count -= 1; if (e.count > 0) return; try { if (e.desc) Object.defineProperty(obj, key, e.desc); else delete obj[key]; } catch { /* best effort */ } map.delete(key); if (!map.size) SR_PATCH.delete(obj); }); return true;
  };
  const guard = (m) => {
    if (!m || typeof m !== "object" || seen.has(m)) return true; seen.add(m);
    if (typeof m.getMoveDiagonal === "function") patchProp(m, "getMoveDiagonal", () => undefined);
    if ("canDig" in m && !patchProp(m, "canDig", false) && m.canDig !== false) return false;
    for (const key of ["allow1by1towers", "allowParkour", "allowSprinting"]) if (key in m) patchProp(m, key, false);
    if ("scafoldingBlocks" in m) patchProp(m, "scafoldingBlocks", EMPTY_SCAFFOLD); if (typeof m.maxDropDown === "number") patchProp(m, "maxDropDown", Math.min(m.maxDropDown, 2)); return true;
  };
  let guards = SR_GUARDS.get(pf); if (!guards) SR_GUARDS.set(pf, guards = new Set()); guards.add(guard);
  const reject = () => { const err = new Error("unsafe-route: canDig=true movements"); err.reason = "unsafe-route"; return err; };
  try {
    if (!guard(pf.movements)) return { ok: false, reason: "unsafe-route", message: "frozen movements canDig=true" };
    if (typeof pf.setMovements === "function") { const origSet = pf.setMovements; patchProp(pf, "setMovements", function (m, ...rest) { const active = [...(SR_GUARDS.get(this) || guards)]; if (active.some((g) => !g(m))) throw reject(); const prev = this?.movements, out = origSet.apply(this, [m, ...rest]); if (active.some((g) => !g(this?.movements))) { try { if (this) this.movements = prev; } catch { /* frozen */ } throw reject(); } return out; }); }
    return await run(); } finally { for (let i = restores.length - 1; i >= 0; i -= 1) restores[i](); guards.delete(guard); if (!guards.size) SR_GUARDS.delete(pf); }
}
function pathCellBad(bot, x, y, z, start = false) {
  const floor = blockAt(bot, x, y - 1, z), feet = blockAt(bot, x, y, z), head = blockAt(bot, x, y + 1, z); if (!floor || !feet || !head) return "unknown";
  const wet = (b) => !b || b.waterlogged || FLUID_RE.test(bname(b)) || HOT_RE.test(bname(b));
  if (wet(feet) || wet(head)) return "wet"; if (isSolid(feet) || isSolid(head)) return "body"; if (isSolidSafe(floor)) return null;
  if (start && !bot?.entity?.onGround && dryPassable(floor)) { const below2 = blockAt(bot, x, y - 2, z); if (below2 && isSolidSafe(below2)) return null; }
  return "floor";
}
function speedrunPathUnsafe(bot, path) {
  const p = bot?.entity?.position; if (!p || !Array.isArray(path)) return null;
  let px = Math.floor(Number(p.x)), py = Math.floor(Number(p.y)), pz = Math.floor(Number(p.z)), startBad = pathCellBad(bot, px, py, pz, true); if (startBad) return `${px},${py},${pz} start ${startBad}`;
  const sKey = keyOf(px, py, pz);
  for (const node of path) {
    if ((Array.isArray(node?.toBreak) && node.toBreak.length) || (Array.isArray(node?.toPlace) && node.toPlace.length)) return `${px},${py},${pz}->toBreak/toPlace`;
    const x = Math.floor(Number(node?.x)), y = Math.floor(Number(node?.y)), z = Math.floor(Number(node?.z)); if (![x, y, z].every(Number.isFinite)) return "invalid node";
    const dx = x - px, dy = y - py, dz = z - pz; if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || Math.abs(dz) > 1) return `${px},${py},${pz}->${x},${y},${z} leap`; if (dx !== 0 && dz !== 0) return `${px},${py},${pz}->${x},${y},${z} diagonal`;
    const why = pathCellBad(bot, x, y, z, keyOf(x, y, z) === sKey); if (why) return `${px},${py},${pz}->${x},${y},${z} ${why}`; px = x; py = y; pz = z;
  }
  return null;
}
async function speedrunGoto(bot, target, runAction, ctx, opts = {}) {
  if (!bot?.entity?.position || !target) return { ok: false, message: "no goto target" };
  const budget = ctx?.gotoBudget; if (budget && typeof budget === "object") { const used = Number(budget.count ?? budget.used ?? 0), max = Math.min(2, Number(budget.max ?? 2)); if (used >= max) return { ok: false, reason: "goto-budget", message: "speedrun goto budget spent" }; budget.count = used + 1; budget.used = used + 1; }
  const exec = typeof runAction === "function" ? (b, a, c) => runAction(b, c, a) : typeof ctx?.executeAction === "function" ? (b, a, c) => ctx.executeAction(b, a, c?.mcData) : null; if (!exec) return { ok: false, reason: "no-goto", message: "no goto action" };
  const action = { type: "goto", x: Number(target.x), y: Number(target.y), z: Number(target.z), range: opts.range ?? 0.6, timeoutMs: opts.timeoutMs ?? 4500 };
  return await withSafeSpeedrunMovements(bot, async () => {
    let unsafeEdge = null, cancel = null; const stopped = new Promise((resolve) => { cancel = resolve; });
    const onPath = (r) => { if (!r || !Array.isArray(r.path) || r.path.length === 0) return; const bad = speedrunPathUnsafe(bot, r.path); if (!bad) return; r.path.length = 0; try { bot.pathfinder?.setGoal?.(null); } catch { /* no pathfinder */ } try { bot.setControlState?.("forward", false); bot.setControlState?.("jump", false); } catch { /* no controls */ } unsafeEdge = bad; cancel?.({ ok: false, reason: "unsafe-route", message: `unsafe speedrun path ${bad}`, unsafeEdge: bad }); };
    if (typeof bot.on === "function") bot.on("path_update", onPath);
    try { const actionP = Promise.resolve().then(() => exec(bot, action, ctx)).catch((err) => ({ ok: false, message: err?.message || String(err) })); actionP.catch(() => {}); const result = await Promise.race([actionP, stopped]); if (result?.unsafeEdge) return result; if (unsafeEdge) return { ok: false, reason: "unsafe-route", message: `unsafe speedrun path ${unsafeEdge}`, unsafeEdge }; return result && typeof result === "object" ? result : { ok: true }; }
    finally { if (typeof bot.removeListener === "function") bot.removeListener("path_update", onPath); }
  });
}
function inventoryItems(bot) { try { const items = bot?.inventory?.items?.(); return Array.isArray(items) ? items : []; } catch { return []; } }
function itemCount(bot, name) { const w = norm(name); return inventoryItems(bot).reduce((s, it) => s + (norm(it?.name) === w ? Math.max(0, Number(it.count) || 0) : 0), 0); }
function findItem(bot, name) { const w = norm(name); return inventoryItems(bot).find((it) => norm(it?.name) === w && (Number(it.count) || 0) > 0) || null; }
const heldName = (bot) => norm(bot?.heldItem?.name);
async function equipItem(bot, name) {
  const w = norm(name); if (heldName(bot) === w) return true;
  const item = findItem(bot, w); if (!item) return false;
  try { await bot.equip(item, "hand"); } catch { try { await bot.equip(item); } catch { return false; } }
  return heldName(bot) === w;
}
function clearMoveControls(bot) {
  for (const c of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) { try { bot?.setControlState?.(c, false); } catch { /* no controls */ } }
}
async function clickUseItem(bot, pt, ctx) {
  if (isLavaHazardNow(bot)) return lavaAbort(); let lookErr = null; const lk = bot?.look, la = bot?.lookAt, wrap = (fn) => async (...a) => { try { const r = await fn.apply(bot, a); if (r === false || r?.ok === false) lookErr = r || "refused"; return r; } catch (e) { lookErr = e; throw e; } };
  if (typeof lk === "function") bot.look = wrap(lk); if (typeof la === "function") bot.lookAt = wrap(la);
  clearMoveControls(bot);
  try { await lookAim(bot, pt, false); } catch { /* aim attempted */ }
  if (typeof lk === "function") bot.look = lk; if (typeof la === "function") bot.lookAt = la;
  if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };
  const ref = pt?.rayRef, target = pt?.rayTarget, held = norm(pt?.rayItem || heldName(bot));
  if ((held === "flint_and_steel" || held === "fire_charge") && ref && target && pt) {
    const rp = bot.entity.position, realEye = new Vec3(rp.x, rp.y + EYE_STAND, rp.z);
    if (!(rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH))) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };
    if (typeof bot._client?.write === "function" || typeof bot.activateBlock === "function") {
      const dx = target.x - ref.x, dy = target.y - ref.y, dz = target.z - ref.z, direction = dy < 0 ? 0 : dy > 0 ? 1 : dz < 0 ? 2 : dz > 0 ? 3 : dx < 0 ? 4 : 5, cl = (v) => Math.max(0, Math.min(1, v)), cursor = new Vec3(cl(pt.x - ref.x), cl(pt.y - ref.y), cl(pt.z - ref.z));
      try {
        if (typeof bot._client?.write === "function") { bot._client.write("block_place", { location: new Vec3(ref.x, ref.y, ref.z), direction, hand: 0, cursorX: cursor.x, cursorY: cursor.y, cursorZ: cursor.z, insideBlock: false, sequence: 0, worldBorderHit: false }); bot.swingArm?.("right"); }
        else await bot.activateBlock(blockAt(bot, ref.x, ref.y, ref.z) || { position: new Vec3(ref.x, ref.y, ref.z) }, new Vec3(dx, dy, dz), cursor);
        if (isLavaHazardNow(bot)) return lavaAbort(); await pause(ctx, 120); if (isLavaHazardNow(bot)) return lavaAbort(); return { ok: true };
      } catch (err) { return { ok: false, message: err?.message || "activate failed" }; }
    }
  }
  if ((held === "lava_bucket" || held === "water_bucket") && ref && target && pt) {
    if (isLavaHazardNow(bot)) return lavaAbort(); const rp = bot.entity.position, realEye = new Vec3(rp.x, rp.y + EYE_STAND, rp.z);
    if (!rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH)) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };
    if (held === "lava_bucket") { const tb = blockAt(bot, target.x, target.y, target.z), tn = bname(tb), tl = fluidLevel(tb); if (!tb || (tb.boundingBox === "block" && !PASSABLE_RE.test(tn) && !FLUID_RE.test(tn) && !HOT_RE.test(tn)) || ((LAVA_RE.test(tn) || WATER_RE.test(tn)) && tl === 0)) return { ok: false, reason: "target-blocked", message: "speedrun-cast: lava target blocked" }; }
  }
  try { await bot.activateItem(); if (isLavaHazardNow(bot)) return lavaAbort(); await pause(ctx, 120); if (isLavaHazardNow(bot)) return lavaAbort(); return { ok: true }; }
  catch (err) { return { ok: false, message: err?.message || "activate failed" }; }
  finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }
}
async function pause(ctx, ms) {
  if (!(ms > 0)) return;
  const fn = typeof ctx?.sleep === "function" ? ctx.sleep : typeof ctx?.speedrunSleep === "function" ? ctx.speedrunSleep : null;
  if (fn) { try { await fn(ms); return; } catch { /* fall through */ } }
  await new Promise((resolve) => setTimeout(resolve, ms));
}
function scaffoldItem(bot) {
  const items = inventoryItems(bot), has = (n) => items.some((it) => norm(it?.name) === n && (Number(it.count) || 0) > 0);
  for (const n of SCAFFOLD_ORDER) if (has(n)) return n;
  for (const it of items) { const n = norm(it?.name); if ((Number(it.count) || 0) > 0 && SCAFFOLD_RE.test(n)) return n; }
  return null;
}
function lavaSourcesOf(bot, pool) {
  const out = [], seen = new Set();
  for (const s of Array.isArray(pool?.sources) ? pool.sources : []) {
    const x = Math.floor(Number(s?.x)), y = Math.floor(Number(s?.y)), z = Math.floor(Number(s?.z)); if (![x, y, z].every(Number.isFinite)) continue;
    const k = keyOf(x, y, z); if (seen.has(k)) continue; seen.add(k);
    if (isLavaSource(blockAt(bot, x, y, z))) out.push({ x, y, z, key: k });
  }
  return out;
}
function lakeYOf(sources) {
  const counts = new Map(); for (const s of sources) counts.set(s.y, (counts.get(s.y) || 0) + 1);
  let best = -1, by = -Infinity; for (const [y, c] of counts) if (c > best || (c === best && y > by)) { best = c; by = y; }
  return by;
}
export function planSpeedrunSite(bot, state, pool, opts = {}) {
  const sources = lavaSourcesOf(bot, pool), me = bot?.entity?.position; if (sources.length < 14 || !me) return null;
  const diag = opts?.diag && typeof opts.diag === "object" ? opts.diag : null, bump = (k) => { if (diag) diag[k] = (Number(diag[k]) || 0) + 1; };
  const lakeY = lakeYOf(sources), banned = state?._speedrunBannedSites && typeof state._speedrunBannedSites === "object" ? state._speedrunBannedSites : {}, now = Date.now();
  const run = (bfsMap) => {
    if (!bfsMap || bfsMap.size === 0) return null;
    const cells = [...bfsMap.keys()].map((k) => k.split(",").map(Number)), origins = new Map();
    for (const [px, py, pz] of cells) for (const o of ORIENTS) for (let u0 = 0; u0 < 4; u0 += 1) for (const wOff of [1, 2]) {
      const oy = py - 1; if (oy !== lakeY && oy !== lakeY + 1) continue; const r0x = px - u0 * o.ux - wOff * o.wx, r0z = pz - u0 * o.uz - wOff * o.wz; let strip = true;
      for (let u = 0; u < 4; u += 1) if (!bfsMap.has(keyOf(r0x + u * o.ux + wOff * o.wx, py, r0z + u * o.uz + wOff * o.wz))) { strip = false; break; }
      if (!strip) continue; const ox = r0x, oz = r0z, key = `${ox},${oy},${oz},${o.ux},${o.uz},${wOff}`; if (!origins.has(key)) origins.set(key, { ox, oy, oz, ...o, wOff });
    }
    if (!origins.size) return null; const sites = [];
    for (const cand of origins.values()) {
      const site = { ...cand, lakeY, axis: cand.ux !== 0 ? "x" : "z" }; site.key = `${site.ox},${site.oy},${site.oz},${site.axis}`; if (Number(banned[site.key]) > now) continue; bump("origins");
      const frames = P.frame.map((c) => siteCell(site, c)), interior = P.interior.map((c) => siteCell(site, c)), moldCells = P.mold.map((c) => siteCell(site, c)); let reject = false, needed = 0;
      let lakeTouch = false; for (let u = 0; u < 4; u += 1) for (const w of [0, -1]) { const c = siteCell(site, [u, lakeY - site.oy, w]); if (isLavaSource(blockAt(bot, c.x, c.y, c.z))) lakeTouch = true; } if (!lakeTouch) { bump("lakeTouch"); continue; }
      for (const p of frames) { const b = blockAt(bot, p.x, p.y, p.z), n = bname(b); if (!b || b.waterlogged || WATER_RE.test(n) || UNBREAKABLE_RE.test(n)) { reject = true; bump("frame"); break; } if (n !== "obsidian") needed += 1; }
      if (!reject) for (const p of interior) { const b = blockAt(bot, p.x, p.y, p.z), n = bname(b); if (!b || b.waterlogged || WATER_RE.test(n) || LAVA_RE.test(n) || HOT_RE.test(n) || UNBREAKABLE_RE.test(n)) { reject = true; bump("interior"); break; } }
      if (!reject) for (const p of moldCells) { const b = blockAt(bot, p.x, p.y, p.z), n = bname(b); if (!b || b.waterlogged || WATER_RE.test(n) || LAVA_RE.test(n) || HOT_RE.test(n) || UNBREAKABLE_RE.test(n)) { reject = true; bump("mold"); break; } }
      if (reject) continue; const blockedKeys = new Set([...frames, ...interior, ...moldCells].map((p) => keyOf(p.x, p.y, p.z))), freeSources = sources.filter((s) => !blockedKeys.has(s.key)); if (freeSources.length < needed) { bump("free"); continue; }
      const scoops = [];
      for (const [x, y, z] of cells) { const eye = eyeVec({ x: x + 0.5, y, z: z + 0.5 }, bot, false), vis = []; for (const s of freeSources) { const c = { x: s.x + 0.5, y: s.y + 0.5, z: s.z + 0.5 }; if (eye.distanceTo(c) <= SPEEDRUN_REACH + 1e-9 && rayClear(bot, eye, c, s.key, { stopFluid: true })) vis.push(s); } if (vis.length > 0) scoops.push({ x, y, z, key: keyOf(x, y, z), eye, visCount: vis.length, visible: vis }); }
      if (!scoops.some((s) => s.visCount >= needed)) { bump("stands"); continue; } scoops.sort((a, b) => (b.visCount - a.visCount) || a.key.localeCompare(b.key)); sites.push({ ...site, frames, interior, mold: moldCells, needed, blockedKeys, scoopStands: scoops, freeSources });
    }
    if (!sites.length) return null; sites.sort((a, b) => (b.scoopStands[0].visCount - a.scoopStands[0].visCount) || (a.oy - b.oy) || (Math.hypot(a.ox - Number(me.x), a.oz - Number(me.z)) - Math.hypot(b.ox - Number(me.x), b.oz - Number(me.z))) || a.key.localeCompare(b.key));
    return sites[0];
  };
  let map = opts.bfsMap || speedrunBfsReachable(bot, me, 420), best = run(map);
  if (!opts.bfsMap) for (const cap of [900, 1800]) { if (!map?.truncated || (best && best.scoopStands.length >= 4)) break; map = speedrunBfsReachable(bot, me, cap); best = run(map) || best; }
  return best || null;
}
function ensureCastState(state, poolKey, bot) {
  let sc = state && typeof state === "object" ? state._speedrunCast : null;
  if (sc && typeof sc === "object" && sc.poolKey !== poolKey) {
    if (sc.site) { const a = String(sc.poolKey || "").split(",").map(Number), b = String(poolKey || "").split(",").map(Number), ia = a.length >= 3 ? [a[0], a[2]] : a, ib = b.length >= 3 ? [b[0], b[2]] : b, parsed = ia.length === 2 && ib.length === 2 && [...ia, ...ib].every(Number.isFinite), near = parsed && Math.abs(ib[0] - ia[0]) <= 2 && Math.abs(ib[1] - ia[1]) <= 2, p = bot?.entity?.position, siteNear = !parsed && !!(p && Math.hypot(sc.site.ox - Math.floor(p.x), sc.site.oz - Math.floor(p.z)) <= 20 && liveLavaAroundSite(bot, sc.site).length > 0);
      if (near || siteNear) sc.poolKey = poolKey; else sc = null; } else sc = null;
  }
  if (!sc || typeof sc !== "object" || sc.poolKey !== poolKey) { sc = { poolKey, site: null, siteKey: null, stage: "site", padCooled: false, padAttempts: 0, stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, lightTries: 0 }; if (state && typeof state === "object") state._speedrunCast = sc; }
  if (!sc.standBans || typeof sc.standBans !== "object") sc.standBans = {}; return sc;
}
async function pollBlockName(bot, cell, ctx, names, timeoutMs) {
  const tries = Math.max(1, Math.ceil(timeoutMs / 50));
  for (let i = 0; i < tries; i += 1) { const b = blockAt(bot, cell.x, cell.y, cell.z), n = bname(b); if (names.includes(n)) return { b, name: n }; await pause(ctx, 50); }
  const b = blockAt(bot, cell.x, cell.y, cell.z); return { b, name: bname(b) };
}
function obsidianKeysAt(bot, cx, y, cz, rad = 6) { const out = new Set(); for (let dx = -rad; dx <= rad; dx += 1) for (let dz = -rad; dz <= rad; dz += 1) { const b = blockAt(bot, cx + dx, y, cz + dz); if (b && bname(b) === "obsidian") out.add(keyOf(cx + dx, y, cz + dz)); } return out; }
function countFlowWater(bot, cx, y, cz, rad = 6) { let n = 0; for (let dx = -rad; dx <= rad; dx += 1) for (let dz = -rad; dz <= rad; dz += 1) { const b = blockAt(bot, cx + dx, y, cz + dz); if (b && bname(b) === "water" && fluidLevel(b) > 0) n += 1; } return n; }
function countResidualFlow(bot, target, rad = 6) { const tx = Math.floor(target.x), ty = Math.floor(target.y), tz = Math.floor(target.z); let n = 0; for (let dx = -rad; dx <= rad; dx += 1) for (let dz = -rad; dz <= rad; dz += 1) { const b = blockAt(bot, tx + dx, ty, tz + dz); if (b && bname(b) === "water" && (fluidLevel(b) > 0 || (dx === 0 && dz === 0))) n += 1; } return n; }
export async function waitCoolSpread(bot, target, beforeObs, ctx, maxMs = 1350, stepMs = 150) {
  const tx = Math.floor(target.x), ty = Math.floor(target.y), tz = Math.floor(target.z), before = beforeObs instanceof Set ? beforeObs : new Set(beforeObs || []); let newObs = 0, maxFlowDist = 0, spent = 0;
  for (let elapsed = 0; elapsed < maxMs; elapsed += stepMs) {
    await pause(ctx, stepMs); spent = Math.min(elapsed + stepMs, maxMs); newObs = 0; maxFlowDist = 0;
    for (let dx = -6; dx <= 6; dx += 1) for (let dz = -6; dz <= 6; dz += 1) {
      const ob = blockAt(bot, tx + dx, ty - 1, tz + dz), w = blockAt(bot, tx + dx, ty, tz + dz);
      if (ob && bname(ob) === "obsidian" && !before.has(keyOf(tx + dx, ty - 1, tz + dz))) newObs += 1;
      if (w && bname(w) === "water") maxFlowDist = Math.max(maxFlowDist, Math.abs(dx) + Math.abs(dz));
    }
    if (newObs >= 8 || (newObs >= 6 && maxFlowDist >= 3 && elapsed + stepMs >= 900)) return { newObs, maxFlowDist, elapsed: spent };
  }
  return { newObs, maxFlowDist, elapsed: spent };
}
export async function waitWaterDrain(bot, target, ctx, maxMs = 1800, stepMs = 100) {
  let residualFlow = countResidualFlow(bot, target); if (residualFlow === 0) return { drained: true, residualFlow: 0, elapsed: 0 };
  for (let elapsed = 0; elapsed < maxMs; elapsed += stepMs) { await pause(ctx, stepMs); residualFlow = countResidualFlow(bot, target); if (residualFlow === 0) return { drained: true, residualFlow: 0, elapsed: elapsed + stepMs }; }
  return { drained: false, residualFlow, elapsed: maxMs };
}
async function waitWaterSource(bot, pos, ctx, maxMs = 1200, stepMs = 120) {
  const px = Math.floor(Number(pos?.x)), py = Math.floor(Number(pos?.y)), pz = Math.floor(Number(pos?.z)), at = () => { try { return bot?.blockAt?.(new Vec3(px, py, pz)) || null; } catch { return null; } };
  if (isWaterSource(at())) return true;
  const timers = new Set(), setTimer = (fn, ms) => { const t = setTimeout(fn, ms); if (t && typeof t.unref === "function") t.unref(); timers.add(t); return t; }, offName = typeof bot?.off === "function" ? "off" : typeof bot?.removeListener === "function" ? "removeListener" : null;
  let onUpd = null, resolveChange = null, timedOut = false;
  try {
    const changed = new Promise((r) => { resolveChange = r; });
    if (typeof bot?.on === "function" && offName) { onUpd = (oldB, newB) => { const p = newB?.position || oldB?.position; if (p && Math.floor(p.x) === px && Math.floor(p.y) === py && Math.floor(p.z) === pz && isWaterSource(newB)) resolveChange?.(true); }; bot.on("blockUpdate", onUpd); }
    setTimer(() => { timedOut = true; resolveChange?.(false); }, maxMs);
    const step = async () => { if (typeof ctx?.sleep === "function") { try { await ctx.sleep(stepMs); return; } catch { /* fall */ } } if (typeof bot?.waitForTicks === "function") { try { await bot.waitForTicks(Math.max(1, Math.round(stepMs / 50))); return; } catch { /* fall */ } } await new Promise((r) => setTimer(r, stepMs)); };
    for (let i = 0, steps = Math.max(1, Math.ceil(maxMs / stepMs)); i < steps && !timedOut && !isWaterSource(at()); i += 1) if ((await Promise.race([step().then(() => "tick"), changed])) === true || isWaterSource(at())) return true;
    return isWaterSource(at());
  } finally {
    if (onUpd && offName) { try { bot[offName]("blockUpdate", onUpd); } catch { /* no off */ } }
    for (const t of timers) clearTimeout(t); timers.clear();
  }
}
function standCells(bot, bfs, sc, blockedTargets, facePoint, opts = {}) {
  const out = [], me = bot?.entity?.position, now = Date.now(), bans = sc?.standBans && typeof sc.standBans === "object" ? sc.standBans : {}, curx = me ? Math.floor(me.x) : 0, cury = me ? Math.floor(me.y) : 0, curz = me ? Math.floor(me.z) : 0, curKey = me ? keyOf(curx, cury, curz) : null, rRef = opts.rayRef || facePoint?.rayRef, rTgt = opts.rayTarget || facePoint?.rayTarget, rItem = opts.rayItem || facePoint?.rayItem;
  for (const key of bfs.keys()) {
    if (Number(bans[key]) > now) continue;
    const [x, y, z] = key.split(",").map(Number); let overlaps = false; for (const t of blockedTargets) if (x === t.x && z === t.z && (y === t.y || y + 1 === t.y)) { overlaps = true; break; }
    if (overlaps) continue;
    const eye = eyeVec({ x: x + 0.5, y, z: z + 0.5 }, bot, false); if (opts.maxTo && eye.distanceTo(opts.maxTo) > SPEEDRUN_REACH + 1e-9) continue;
    const d = eye.distanceTo(facePoint); if (!(d <= SPEEDRUN_REACH + 1e-9) || (!opts.noRay && !rayClear(bot, eye, facePoint, opts.rayIgnore || null, { stopFluid: !!opts.stopFluid, noSource: !!opts.noSource }))) continue;
    if (opts.faceNormal && (eye.x - facePoint.x) * opts.faceNormal.x + (eye.y - facePoint.y) * opts.faceNormal.y + (eye.z - facePoint.z) * opts.faceNormal.z <= 1e-6) continue;
    const hops = bfs.get(key)?.hops ?? 0; out.push({ cell: { x, y, z, key }, eye, d, current: x === curx && y === cury && z === curz, hops, y, margin: rRef && rTgt ? (hasRayMargin(bot, { x, y, z }, rRef, rTgt, facePoint) ? 1 : 0) : 1 });
  }
  const list = rRef && rTgt && rItem === "lava_bucket" ? out.filter((s) => s.margin === 1) : out;
  list.sort((a, b) => (Number(b.margin ?? 1) - Number(a.margin ?? 1)) || (Number(b.current) - Number(a.current)) || (a.hops - b.hops) || (Math.abs(a.y - cury) - Math.abs(b.y - cury)) || (a.d - b.d) || a.cell.key.localeCompare(b.cell.key)); return list;
}
async function reachStand(bot, sc, cell, runAction, ctx, bfs) {
  if (isLavaHazardNow(bot)) return lavaAbort(); const me = bot?.entity?.position; if (!me) return { ok: false, message: "no position" };
  const key = keyOf(cell.x, cell.y, cell.z); if (Math.floor(me.x) === cell.x && Math.floor(me.y) === cell.y && Math.floor(me.z) === cell.z) return { ok: true };
  const now = Date.now(); if (Number(sc?.standBans?.[key]) > now) return { ok: false, banned: true, message: "stand banned" };
  const path = bfs && typeof bfs.get === "function" ? bfsPath(bfs, key) : null, hops = path ? path.length - 1 : 0, wpActive = !!(sc && Number(sc.waypointModeUntil) > now), wpHop = Number(sc?.waypointHopCap) || 3, wpSteps = Number(sc?.waypointSteps) || 0;
  const cx = Math.floor(me.x), cy = Math.floor(me.y), cz = Math.floor(me.z);
  let rimWater = false; if (path && hops > 1) for (let dx = -1; dx <= 1 && !rimWater; dx += 1) for (let dz = -1; dz <= 1 && !rimWater; dz += 1) { if (!dx && !dz) continue; const b = blockAt(bot, cx + dx, cy - 1, cz + dz); if (b && (b.waterlogged || WATER_RE.test(bname(b)))) rimWater = true; }
  if (path && hops > 1 && rimWater) { let moved = false; const r = await speedrunGoto(bot, new Vec3(path[1].x + 0.5, path[1].y, path[1].z + 0.5), runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (sc) { sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = 1; } if (r?.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort(); if (isBudgetReason(r)) return { ok: false, budget: true, moved: Boolean(moved), reason: r.reason || "speedrun-budget", message: r.message || "speedrun goto budget spent" }; return { ok: false, budget: true, moved: Boolean(r?.ok || moved), reason: "speedrun-waypoint", message: "speedrun-cast: rim step in progress" }; }
  const wpReady = !!(wpActive && path && wpSteps < 24 && hops > 1 && (hops > 3 || wpHop === 1));
  if (!wpReady) {
    const beforeDist = Math.hypot(me.x - cell.x - 0.5, me.y - cell.y, me.z - cell.z - 0.5), res = await speedrunGoto(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (res?.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort();
    if (res?.ok !== false) { if (sc) { sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; } return { ok: true }; }
    if (res.reason === "goto-budget" || res.reason === "no-goto") return { ok: false, budget: res.reason === "goto-budget", message: res.message || "goto unavailable" };
    if (!(isTimeoutReason(res) && path && hops > 3 && (sc?.waypointSteps || 0) < 24)) {
      if (sc && wpActive && isTimeoutReason(res) && hops > 1 && hops <= 3 && wpHop > 1 && wpSteps < 24) { sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = 1; } else {
        if (isTimeoutReason(res) && hops <= 3) { if (botCellKey(bot) === key && !isLavaHazardNow(bot)) { if (sc) { sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; } return { ok: true }; } const bp = bot.entity.position, afterDist = bp ? Math.hypot(bp.x - cell.x - 0.5, bp.y - cell.y, bp.z - cell.z - 0.5) : Infinity; if (wpSteps < 24 && beforeDist - afterDist >= 0.25 && !isLavaHazardNow(bot)) { if (sc) { sc.waypointSteps = wpSteps + 1; sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = 1; } return { ok: false, budget: true, moved: true, reason: "speedrun-waypoint", message: "speedrun-cast: waypoint step in progress" }; } }
        if (sc) { sc.standBans = sc.standBans || {}; sc.standBans[key] = Date.now() + 90000; sc.waypointModeUntil = 0; sc.waypointHopCap = 3; } return { ok: false, message: res.message || "goto refused", reason: res.reason };
      }
    }
    if (sc) { sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = sc.waypointHopCap || 3; }
  }
  const ban = (reason, message) => { if (sc) { sc.standBans = sc.standBans || {}; sc.standBans[key] = Date.now() + 90000; sc.waypointModeUntil = 0; sc.waypointHopCap = 3; } return { ok: false, reason, message }; };
  if ((sc?.waypointSteps || 0) >= 24) return ban("speedrun-waypoint", "speedrun-cast: waypoint cap reached");
  let moved = false;
  while (sc && sc.waypointModeUntil > Date.now() && (sc.waypointSteps || 0) < 24) {
    const gb = ctx?.gotoBudget; if (gb && typeof gb === "object" && Number(gb.count ?? gb.used ?? 0) >= Math.min(2, Number(gb.max ?? 2))) break;
    const beforeKey = botCellKey(bot); if (beforeKey === key) { sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; return { ok: true }; }
    const idx = path.findIndex((n) => n.key === beforeKey); if (idx < 0) break;
    const hopCap = sc.waypointHopCap || 3, wp = path[Math.min(idx + hopCap, path.length - 1)];
    const wr = await speedrunGoto(bot, { x: wp.x + 0.5, y: wp.y, z: wp.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 });
    if (wr?.reason === "goto-budget" || wr?.reason === "no-goto") break;
    const afterKey = botCellKey(bot), afterIdx = path.findIndex((n) => n.key === afterKey), advanced = afterIdx > idx || (wr?.ok !== false && afterKey !== beforeKey);
    if (advanced) {
      moved = true; sc.waypointSteps = (sc.waypointSteps || 0) + 1; sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = 3;
      if (afterKey === key) { sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; return { ok: true }; }
      continue;
    }
    if (hopCap > 1) { sc.waypointHopCap = 1; continue; }
    return ban(wr?.reason || "speedrun-waypoint", wr?.message || "speedrun-cast: waypoint refused");
  }
  if (moved || (sc && sc.waypointHopCap === 1)) return { ok: false, budget: true, moved, reason: "speedrun-waypoint", message: "speedrun-cast: waypoint step in progress" };
  return { ok: false, budget: true, message: "speedrun-cast: waypoint budget spent", reason: "speedrun-budget" };
}
async function useAt(bot, sc, stands, item, aim, ctx, runAction, bfs, opts = {}) {
  if (isLavaHazardNow(bot)) return lavaAbort(); if (item && itemCount(bot, item) < 1) return { ok: false, message: `missing ${item}` };
  const rRef = opts.ref || aim?.rayRef, rTgt = opts.target || aim?.rayTarget; let list = stands;
  if (rRef && rTgt && (item === "lava_bucket" || item === "water_bucket")) { const scored = stands.map((s) => ({ s, m: hasRayMargin(bot, s?.cell || s, rRef, rTgt, aim) ? 1 : 0 })), picked = item === "lava_bucket" ? scored.filter((x) => x.m === 1) : scored.slice().sort((a, b) => b.m - a.m); list = picked.map((x) => x.s); if (!list.length) return { ok: false, message: "speedrun-cast: no safe pour stand", reason: "ray-blocked" }; }
  if (aim && rRef && rTgt) { aim.rayRef = rRef; aim.rayTarget = rTgt; aim.rayItem = item; }
  let reachReason = null; for (const s of list.slice(0, 3)) {
    const reach = await reachStand(bot, sc, s.cell, runAction, ctx, bfs); if (reach.reason === "speedrun-lava") return reach;
    if (reach.budget) return { ok: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message }; if (!reach.ok) { reachReason = reach.reason || reach.message; continue; }
    if (item && (!(await equipItem(bot, item)) || heldName(bot) !== item)) return { ok: false, message: `cannot equip ${item}` };
    const act = await clickUseItem(bot, aim, ctx); if (act.reason === "speedrun-lava") return act; if (act.reason === "ray-blocked") continue;
    if (!act.ok) return { ok: false, message: act.message }; return { ok: true, stand: s.cell };
  }
  return { ok: false, message: "stand unreachable", reachReason };
} const _useAt = useAt;
async function digSolidSafe(bot, cell) {
  const b = blockAt(bot, cell.x, cell.y, cell.z); if (!b || AIR_RE.test(bname(b)) || !isSolid(b)) return { ok: true, already: true };
  const name = bname(b);
  if (UNBREAKABLE_RE.test(name)) return { ok: false, message: `unbreakable ${name}` };
  if (FLUID_RE.test(name) || b.waterlogged || HOT_RE.test(name)) return { ok: false, message: `cannot dig fluid ${name}` };
  let tool = DIRT_RE.test(name) || SOFT_RE.test(name) ? (itemCount(bot, "stone_shovel") > 0 ? "stone_shovel" : "stone_pickaxe") : "stone_pickaxe";
  if (itemCount(bot, tool) <= 0) { const alt = tool === "stone_pickaxe" ? "stone_shovel" : "stone_pickaxe"; if (itemCount(bot, alt) > 0 && (alt === "stone_pickaxe" || DIRT_RE.test(name) || SOFT_RE.test(name))) tool = alt; else return { ok: false, message: `stone tool missing for ${name}` }; }
  const hadLock = !!bot._toolLock;
  try {
    bot._toolLock = true;
    if (!(await equipItem(bot, tool))) return { ok: false, message: `cannot equip ${tool}` };
    if (!STONE_TOOLS.has(heldName(bot))) return { ok: false, message: `refused non-stone tool ${heldName(bot) || "none"}` };
    try { await bot.lookAt?.(cellVec(cell), true); } catch { /* dig still attempted */ }
    if (typeof bot.dig !== "function") return { ok: false, message: "no dig" }; await bot.dig(b, true);
    const after = blockAt(bot, cell.x, cell.y, cell.z); return after && isSolid(after) ? { ok: false, message: `dig did not clear ${name}` } : { ok: true, tool };
  } catch (err) { return { ok: false, message: err?.message || "dig failed" }; } finally { bot._toolLock = hadLock; }
}
async function digAtCell(bot, sc, cell, ctx, runAction, bfs, preferY = null) {
  if (isLavaHazardNow(bot)) return lavaAbort(); const b = blockAt(bot, cell.x, cell.y, cell.z); if (!b || AIR_RE.test(bname(b)) || !isSolid(b)) return { ok: true, acted: false, already: true };
  let stands = standCells(bot, bfs, sc, [cell], cellVec(cell), { rayIgnore: keyOf(cell.x, cell.y, cell.z) }); if (!stands.length) return { acted: false, message: `speedrun-cast: no dry stand to dig ${cell.x},${cell.y},${cell.z}` };
  if (preferY !== null && preferY !== undefined) stands = stands.slice().sort((a, b2) => (Number(b2.current) - Number(a.current)) || (Math.abs(a.cell.y - preferY) - Math.abs(b2.cell.y - preferY)) || (a.hops - b2.hops) || (a.d - b2.d) || a.cell.key.localeCompare(b2.cell.key));
  for (const s of stands.slice(0, 3)) {
    const reach = await reachStand(bot, sc, s.cell, runAction, ctx, bfs);
    if (reach.reason === "speedrun-lava") return reach; if (reach.budget) return { acted: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message };
    if (!reach.ok) continue;
    if (isLavaHazardNow(bot)) return lavaAbort(); const dig = await digSolidSafe(bot, cell);
    return dig.ok ? { ok: true, acted: true, message: `speedrun-cast: cleared ${bname(b)} at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-dig" } : { acted: false, message: `speedrun-cast: ${dig.message}` };
  }
  return { acted: false, message: `speedrun-cast: dig stand unreachable for ${cell.x},${cell.y},${cell.z}` };
}
async function placeScaffold(bot, cell, ref, dir, face) {
  const target = blockAt(bot, cell.x, cell.y, cell.z); if (target && isSolidSafe(target)) return { ok: true, already: true };
  if (target && (target.waterlogged || FLUID_RE.test(bname(target)) || HOT_RE.test(bname(target)))) return { ok: false, message: "target is fluid" };
  const item = scaffoldItem(bot); if (!item) return { ok: false, message: "no scaffold block" }; if (!(await equipItem(bot, item)) || heldName(bot) !== item) return { ok: false, message: `cannot equip ${item}` };
  let refObj = ref.block; if (!refObj?.position) refObj = Object.assign(Object.create(refObj || {}), { position: new Vec3(ref.x, ref.y, ref.z) });
  clearMoveControls(bot);
  try { await lookAim(bot, face, false); } catch { /* aim attempted */ }
  try { await bot.placeBlock(refObj, new Vec3(dir[0], dir[1], dir[2])); } catch (err) { return { ok: false, message: err?.message || "placeBlock threw" }; }
  const after = blockAt(bot, cell.x, cell.y, cell.z); return after && isSolidSafe(after) ? { ok: true } : { ok: false, message: "placement not verified" };
}
function liveLavaAroundSite(bot, site) {
  const out = [], seen = new Set(), us = P.frame.concat(P.mold, P.lip); let u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity;
  for (const [u, , w] of us) { if (u < u0) u0 = u; if (u > u1) u1 = u; if (w < w0) w0 = w; if (w > w1) w1 = w; }
  for (let u = u0 - 8; u <= u1 + 8; u += 1) for (let w = w0 - 8; w <= w1 + 8; w += 1) for (const v of [-1, 0]) { const c = siteCell(site, [u, v, w]), b = blockAt(bot, c.x, c.y, c.z), k = keyOf(c.x, c.y, c.z); if (isLavaSource(b) && !seen.has(k)) { seen.add(k); out.push({ x: c.x, y: c.y, z: c.z, key: k }); } }
  return out;
}
function lavaReachableFrom(bot, sc, sources, bfs) {
  const now = Date.now(), pos = bot?.entity?.position, curKey = pos ? keyOf(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)) : null; for (const key of bfs.keys()) { if (Number(sc?.standBans?.[key]) > now) continue; const [x, y, z] = key.split(",").map(Number), eye = eyeVec({ x: x + 0.5, y, z: z + 0.5 }, bot, false); for (const s of sources) { const c = cellVec(s); if (eye.distanceTo(c) <= SPEEDRUN_REACH + 1e-9 && rayClear(bot, eye, c, s.key, { noSource: true })) return true; } } return false;
}
function nearestSafeStepOff(bot, banned, liveLava) {
  const me = bot?.entity?.position; if (!me) return null; const bx = Math.floor(me.x), by = Math.floor(me.y), bz = Math.floor(me.z), now = Date.now(), bans = banned && typeof banned === "object" ? banned : {}, lava = Array.isArray(liveLava) && liveLava.length > 0 ? liveLava : null, cands = [];
  for (let dx = -2; dx <= 2; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -2; dz <= 2; dz += 1) { const x = bx + dx, y = by + dy, z = bz + dz, k = keyOf(x, y, z); if ((!dx && !dy && !dz) || Number(bans[k]) > now || !speedrunFootSafe(bot, x, y, z)) continue;
    const reachesLava = lava ? lavaReachableFrom(bot, { standBans: bans }, lava, speedrunBfsReachable(bot, { x, y, z }, 420)) : false; cands.push({ x, y, z, key: k, dy, dist: Math.hypot(dx, dy, dz), reachesLava }); }
  cands.sort((a, b) => (Number(b.reachesLava) - Number(a.reachesLava)) || (Math.abs(a.dy) - Math.abs(b.dy)) || (a.dist - b.dist) || a.key.localeCompare(b.key)); return cands[0] || null;
}
async function buildStageStep(bot, sc, site, ctx, runAction, bfs, say) {
  const pending = [];
  for (const uv of P.mold) {
    const cell = siteCell(site, uv), b = blockAt(bot, cell.x, cell.y, cell.z); if (b && isSolidSafe(b)) continue;
    if (b && (b.waterlogged || FLUID_RE.test(bname(b)) || HOT_RE.test(bname(b)))) return { acted: false, message: `speedrun-cast: mold cell ${cell.x},${cell.y},${cell.z} holds ${bname(b)}` };
    const options = [];
    for (const [dx, dy, dz] of [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
      const rx = cell.x + dx, ry = cell.y + dy, rz = cell.z + dz, refB = blockAt(bot, rx, ry, rz); if (!isSolidSafe(refB)) continue;
      const face = new Vec3(rx + 0.5 - dx * 0.5, ry + 0.5 - dy * 0.5, rz + 0.5 - dz * 0.5), stands = standCells(bot, bfs, sc, [cell], face, { rayIgnore: keyOf(rx, ry, rz), noRay: true });
      if (stands.length) options.push({ uv, cell, stand: stands[0], ref: { x: rx, y: ry, z: rz, block: refB }, dir: [-dx, -dy, -dz], face });
    }
    if (!options.length) { if (!pending.length) return { acted: false, message: `speedrun-cast: no reachable face for mold block at ${cell.x},${cell.y},${cell.z}` }; continue; }
    options.sort((a, b2) => (Number(b2.stand.current) - Number(a.stand.current)) || (a.stand.d - b2.stand.d));
    pending.push(options);
  }
  if (!pending.length) { sc.stage = "prep"; return { ok: true, acted: true, message: "speedrun-cast: 17-block L-mold built", reason: "speedrun-build" }; }
  const options = pending.find((opts) => opts.some((o) => o.stand.current)) || pending[0], uv = options[0].uv, { cell } = options[0];
  for (const opt of options.slice(0, 3)) {
    const reach = await reachStand(bot, sc, opt.stand.cell, runAction, ctx, bfs);
    if (reach.reason === "speedrun-lava") return reach; if (reach.budget) return { acted: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message };
    if (!reach.ok) continue;
    if (isLavaHazardNow(bot)) return lavaAbort(); const placed = await placeScaffold(bot, cell, opt.ref, opt.dir, opt.face);
    if (placed.ok) { say?.(`built mold ${uv.join(",")} at ${cell.x},${cell.y},${cell.z}`); return { ok: true, acted: true, message: `speedrun-cast: built mold block at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-build" }; }
    return { acted: false, message: `speedrun-cast: ${placed.message}` };
  }
  return { acted: false, message: `speedrun-cast: build stand unreachable at ${cell.x},${cell.y},${cell.z}` };
}
async function prepStageStep(bot, sc, site, ctx, runAction, bfs) {
  const cells = [...P.frame.map((uv) => siteCell(site, uv)), ...P.interior.map((uv) => siteCell(site, uv))], pending = [];
  for (const cell of cells) { const b = blockAt(bot, cell.x, cell.y, cell.z); if (!b) return { acted: false, message: `speedrun-cast: unknown block at ${cell.x},${cell.y},${cell.z}` };
    const n = bname(b); if (AIR_RE.test(n) || n === "obsidian" || n === "nether_portal" || FLUID_RE.test(n) || b.waterlogged || HOT_RE.test(n) || (!isSolid(b) && !SOFT_RE.test(n))) continue;
    if (UNBREAKABLE_RE.test(n)) return { acted: false, message: `speedrun-cast: unbreakable ${n} at ${cell.x},${cell.y},${cell.z}` }; pending.push(cell); }
  const curKey = keyOf(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y), Math.floor(bot.entity.position.z));
  const pick = pending.find((cell) => standCells(bot, bfs, sc, [cell], cellVec(cell), { rayIgnore: keyOf(cell.x, cell.y, cell.z) }).some((s) => s.cell.key === curKey)) || pending[0];
  if (pick) return await digAtCell(bot, sc, pick, ctx, runAction, bfs);
  sc.stage = "cast"; return { ok: true, acted: true, message: "speedrun-cast: frame/interior prepped", reason: "speedrun-prep" };
}
async function placePhaseWater(bot, sc, site, phase, ctx, runAction, bfs, say) {
  if (isLavaHazardNow(bot)) return lavaAbort(); const useAt = (b, s, st, it, aim, c, ra) => _useAt(b, s, st, it, aim, c, ra, bfs), wc = siteCell(site, phase.water); if (isWaterLike(blockAt(bot, wc.x, wc.y, wc.z))) { sc.phaseWater = true; return { ok: true, acted: false, already: true }; }
  if (itemCount(bot, "water_bucket") < 1) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); return rec.acted ? rec : { acted: false, nostall: !!rec.nostall, message: rec.message || "speedrun-cast: water_bucket missing", reason: "speedrun-water" }; }
  const refs = [[phase.water[0], phase.water[1], phase.water[2] - 1], [phase.water[0] - 1, phase.water[1], phase.water[2]], [phase.water[0], phase.water[1] - 1, phase.water[2]]], dirs = [[0, 0, 1], [1, 0, 0], [0, 1, 0]], pKeys = predictedWaterKeys(bot, site, phase);
  for (let i = 0; i < refs.length; i += 1) { const refCell = siteCell(site, refs[i]), refB = blockAt(bot, refCell.x, refCell.y, refCell.z); if (!isSolidSafe(refB)) continue;
    const d = worldDir(site, dirs[i]), face = new Vec3(refCell.x + 0.5 + d.x * 0.5, refCell.y + 0.5 + d.y * 0.5, refCell.z + 0.5 + d.z * 0.5); face.rayRef = refCell; face.rayTarget = wc; face.rayItem = "water_bucket";
    let stands = standCells(bot, bfs, sc, [wc], face, { rayIgnore: keyOf(refCell.x, refCell.y, refCell.z), faceNormal: d }); if (!stands.length) continue;
    { const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)); const shore = safe.filter((s) => s.y <= wc.y); const list = shore.length ? shore : (safe.length ? safe : stands); if (shore.length && shore.length < safe.length) stands = list; }
    const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);
    if (used.nostall) return { acted: false, nostall: true, reason: used.reason, message: used.message }; if (!used.ok) return { acted: false, message: `speedrun-cast: ${used.message}` };
    if (WATER_RE.test((await pollBlockName(bot, wc, ctx, ["water", "flowing_water"], 300)).name)) { sc.phaseWater = true; say?.(`water placed at ${wc.x},${wc.y},${wc.z}`); return { ok: true, acted: true, message: `speedrun-cast: water placed at ${wc.x},${wc.y},${wc.z}`, reason: "speedrun-water" }; }
    return { acted: false, message: `speedrun-cast: water did not land at ${wc.x},${wc.y},${wc.z}` };
  }
  return { acted: false, message: `speedrun-cast: no reference face to place water at ${wc.x},${wc.y},${wc.z}` };
}
async function scoopTry(bot, target, ctx, fallbackAim = null) {
  const aims = pickVisibleWaterAims(bot, eyeVec(bot.entity.position, bot, false), target).slice(0, 3); if (!aims.length && fallbackAim) aims.push(fallbackAim); let idx = 0;
  for (const aim of aims) { const act = await clickUseItem(bot, aim, ctx); if (act.nostall) return act.reason === "speedrun-lava" ? lavaAbort() : act; if (isLavaHazardNow(bot)) return lavaAbort();
    if (act.ok) { if (itemCount(bot, "water_bucket") > 0) return { ok: true, acted: true }; for (let p = 0; p < (idx === 0 ? 8 : 4); p += 1) { await pause(ctx, idx === 0 ? 120 : 100); if (isLavaHazardNow(bot)) return lavaAbort(); if (itemCount(bot, "water_bucket") > 0) return { ok: true, acted: true }; } } idx += 1; }
  return { ok: true, acted: false };
}
async function scoopWaterAt(bot, sc, cell, aim, ctx, runAction, bfs) {
  if (isLavaHazardNow(bot)) return lavaAbort(); if (!isWaterLike(blockAt(bot, cell.x, cell.y, cell.z))) return { ok: true, acted: false, already: true };
  if (itemCount(bot, "bucket") < 1) return { acted: false, message: "speedrun-cast: no empty bucket for water scoop" };
  let stands = standCells(bot, bfs, sc, [], aim, { rayIgnore: keyOf(cell.x, cell.y, cell.z), noRay: true }); if (!stands.length) return { acted: false, message: `speedrun-cast: no dry stance to scoop water at ${cell.x},${cell.y},${cell.z}` };
  const vis = stands.map((s) => ({ s, a: pickVisibleWaterAims(bot, s.eye, cell) })).filter((v) => v.a.length); if (vis.length) { const vk = new Set(vis.map((v) => v.s.cell.key)); stands = [...vis.map((v) => v.s), ...stands.filter((s) => !vk.has(s.cell.key))]; }
  for (const s of stands.slice(0, 3)) {
    const reach = await reachStand(bot, sc, s.cell, runAction, ctx, bfs); if (reach.reason === "speedrun-lava") return reach; if (reach.budget) return { acted: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message }; if (!reach.ok) continue;
    if (!(await equipItem(bot, "bucket")) || heldName(bot) !== "bucket") return { acted: false, message: "speedrun-cast: cannot equip bucket" };
    const scooped = await scoopTry(bot, cell, ctx, aim); if (scooped.nostall) return scooped.reason === "speedrun-lava" || isLavaHazardNow(bot) ? lavaAbort() : { ok: true, acted: false, fallback: false, nostall: true, reason: scooped.reason, message: scooped.message }; if (scooped.acted) return { ok: true, acted: true, message: `speedrun-cast: scooped water at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-water" }; if (isLavaHazardNow(bot)) return lavaAbort();
  }
  return { acted: false, message: "speedrun-cast: water_bucket not confirmed after scoop" };
}
async function scoopPhaseWater(bot, sc, site, phase, ctx, runAction, bfs, say) {
  const wc = siteCell(site, phase.water); if (!isWaterLike(blockAt(bot, wc.x, wc.y, wc.z))) return { ok: true, acted: false, already: true };
  const res = await scoopWaterAt(bot, sc, wc, cellVec(wc).add(worldDir(site, [0.35, 0, 0])), ctx, runAction, bfs); if (res.acted) say?.(`recovered phase water at ${wc.x},${wc.y},${wc.z}`); return res;
}
async function recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say) {
  if (itemCount(bot, "water_bucket") > 0) return { ok: true, acted: false, already: true };
  if (itemCount(bot, "bucket") < 1) return { acted: false, message: "speedrun-cast: no empty bucket to recover water" };
  const candidates = [], seen = new Set(), add = (x, y, z) => { const k = keyOf(x, y, z); if (seen.has(k)) return; seen.add(k); if (isWaterSource(blockAt(bot, x, y, z))) candidates.push({ x, y, z, key: k }); };
  const me = bot.entity.position, cx = Math.floor(me.x), cy = Math.floor(me.y), cz = Math.floor(me.z);
  for (let dx = -8; dx <= 8; dx += 1) for (let dz = -8; dz <= 8; dz += 1) for (let dy = -4; dy <= 4; dy += 1) add(cx + dx, cy + dy, cz + dz);
  if (site) for (const ph of P.phases) { const wc = siteCell(site, ph.water); for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) for (let dy = -2; dy <= 2; dy += 1) add(wc.x + dx, wc.y + dy, wc.z + dz); }
  const safeRoot = !bfs || bfs.size === 0 ? nearestSafeStepOff(bot, sc?.banned || sc?.standBans, null) : null, workBfs = safeRoot ? speedrunBfsReachable(bot, safeRoot, 420) : bfs;
  for (const src of candidates) { const res = await scoopWaterAt(bot, sc, src, cellVec(src), ctx, runAction, workBfs); if (res.acted) { say?.(`recovered water_bucket from ${src.x},${src.y},${src.z}`); return res; } if (res?.nostall || isBudgetReason(res)) return res.reason === "speedrun-lava" ? lavaAbort() : budgetStop(res); }
  return { acted: false, message: "speedrun-cast: water_bucket missing and no water source in reach" };
}
async function scoopLavaStep(bot, sc, site, pool, ctx, runAction, bfs, say) {
  if (isLavaHazardNow(bot)) return lavaAbort(); const sources = lavaSourcesOf(bot, pool).filter((s) => !site.blockedKeys.has(s.key)); if (!sources.length) return { escalate: true, message: "speedrun-cast: no free lava source" };
  const now = Date.now(), me = bot.entity.position, curx = Math.floor(me.x), cury = Math.floor(me.y), curz = Math.floor(me.z), triedStands = new Set(), triedPairs = new Set();
  const pairKeyOf = (c) => `${c.stand.key}|${c.source.key}`, pairBanned = (c) => triedPairs.has(pairKeyOf(c)) || (Number(sc.scoopBans?.[pairKeyOf(c)]) || 0) > Date.now(), banPair = (c) => { const pk = pairKeyOf(c); triedPairs.add(pk); (sc.scoopBans = sc.scoopBans && typeof sc.scoopBans === "object" ? sc.scoopBans : {})[pk] = Date.now() + 45000; };
  const collect = (map) => { const out = []; for (const key of map.keys()) { if (Number(sc.standBans?.[key]) > now) continue; const [x, y, z] = key.split(",").map(Number), eye = eyeVec({ x: x + 0.5, y, z: z + 0.5 }, bot, false), hops = map.get(key)?.hops ?? 0;
    for (const s of sources) { const c = cellVec(s), d = eye.distanceTo(c); if (d > SPEEDRUN_REACH + 1e-9 || !rayClear(bot, eye, c, s.key, { noSource: true })) continue; const combo = { stand: { x, y, z, key }, source: s, d, cur: x === curx && y === cury && z === curz, hops }; if (!pairBanned(combo)) out.push(combo); } }
    return out.sort((a, b) => (Number(b.cur) - Number(a.cur)) || (a.hops - b.hops) || (Math.abs(a.stand.y - cury) - Math.abs(b.stand.y - cury)) || (a.d - b.d) || a.stand.key.localeCompare(b.stand.key)); };
  let combos = collect(bfs), wideBfs = bfs, chosen = null, notConfirmed = false, attempts = 0, sweepCap = 6, sweepMap = bfs, wideDone = false;
  const sweep = async (list, map, cap) => { for (const combo of list) { if (cap && triedStands.size >= cap) break; if (triedStands.has(combo.stand.key) || Number(sc.standBans?.[combo.stand.key]) > Date.now()) continue; if (pairBanned(combo)) continue; triedStands.add(combo.stand.key); const reach = await reachStand(bot, sc, combo.stand, runAction, ctx, map); if (reach.reason === "speedrun-lava") return { stop: reach }; if (reach.budget) return { stop: { acted: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message } }; if (reach.ok) { chosen = combo; return { stop: null }; } } return { stop: null }; };
  for (;;) {
    chosen = null; const sw = await sweep(combos, sweepMap, sweepCap); if (sw.stop) return sw.stop;
    if (!chosen) { if (!wideDone && bfs?.truncated) { wideDone = true; wideBfs = speedrunBfsReachable(bot, bot.entity.position, 1800); combos = combos.concat(collect(wideBfs)); sweepMap = wideBfs; sweepCap = 0; continue; } break; }
    if (itemCount(bot, "bucket") < 1) return { acted: false, message: "speedrun-cast: no bucket for lava scoop" };
    if (!(await equipItem(bot, "bucket")) || heldName(bot) !== "bucket") return { acted: false, message: "speedrun-cast: cannot equip bucket for lava" };
    const ep = bot?.entity?.position, realEye = ep ? new Vec3(ep.x, ep.y + EYE_STAND, ep.z) : new Vec3(chosen.stand.x + 0.5, chosen.stand.y + EYE_STAND, chosen.stand.z + 0.5);
    for (const combo of combos) {
      if (attempts >= 4) break; if (combo.stand.key !== chosen.stand.key || pairBanned(combo)) continue; attempts += 1;
      const aim = scoopAimVisible(bot, realEye, combo.source); if (!aim) { banPair(combo); continue; }
      const act = await clickUseItem(bot, aim, ctx); if (act.reason === "speedrun-lava") return act; if (!act.ok) return { acted: false, message: `speedrun-cast: ${act.message}` };
      let confirmed = false; for (let i = 0; i < 16; i += 1) { if (itemCount(bot, "lava_bucket") > 0) { confirmed = true; break; } await pause(ctx, 50); }
      if (confirmed) { say?.(`scooped lava at ${combo.source.x},${combo.source.y},${combo.source.z}`); return { ok: true, acted: true, message: `speedrun-cast: scooped lava at ${combo.source.x},${combo.source.y},${combo.source.z}`, reason: "speedrun-scoop" }; }
      banPair(combo); notConfirmed = true;
    }
    if (attempts >= 4) break;
  }
  if (notConfirmed) return { acted: false, message: "speedrun-cast: lava_bucket not confirmed after scoop" };
  const defer = (Number(sc.stalls) || 0) < 3 && (bfs?.truncated || wideBfs?.truncated || lavaReachableFrom(bot, sc, sources, wideBfs));
  if (defer) return { acted: false, reason: "speedrun-cast: all scoop stands refused", message: "speedrun-cast: all scoop stands refused" };
  return { escalate: true, message: combos.length ? "speedrun-cast: all scoop stands refused" : "speedrun-cast: no reachable scoop stand" };
}
function phase0SealCell(bot, site, phase) {
  const wc = siteCell(site, phase.water); if (!isWaterLike(blockAt(bot, wc.x, wc.y, wc.z))) return null;
  for (const uv of [[0, 1, 0], [3, 1, 0]]) { const c = siteCell(site, uv), b = blockAt(bot, c.x, c.y, c.z); if (bname(b) === "obsidian") continue; if (WATER_RE.test(bname(b)) || b?.waterlogged) return uv; for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const nx = c.x + dx, ny = c.y + dy, nz = c.z + dz, nb = blockAt(bot, nx, ny, nz); if (nb && (WATER_RE.test(bname(nb)) || nb.waterlogged) && ((site.blockedKeys && site.blockedKeys.has(keyOf(nx, ny, nz))) || fluidLevel(nb) > 0)) return uv; } }
  return null;
}
async function castStageStep(bot, sc, site, pool, ctx, runAction, bfs, say) {
  if (sc.phaseIdx >= P.phases.length) { sc.stage = "clean"; return { ok: true, acted: true, message: "speedrun-cast: both casting phases complete", reason: "speedrun-cast" }; }
  const phase = P.phases[sc.phaseIdx]; while (sc.cellIdx < phase.cells.length) { const c = siteCell(site, phase.cells[sc.cellIdx]); if (bname(blockAt(bot, c.x, c.y, c.z)) === "obsidian") { sc.cellIdx += 1; continue; } break; }
  const curLocal = sc.cellIdx < phase.cells.length ? phase.cells[sc.cellIdx] : null, local = (sc.phaseIdx === 0 ? phase0SealCell(bot, site, phase) : null) || curLocal;
  if (!local) { const res = await scoopPhaseWater(bot, sc, site, phase, ctx, runAction, bfs, say); if (res.acted || res.nostall) return res;
    if (!res.already && itemCount(bot, "water_bucket") < 1) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); if (rec.acted || rec.nostall) return rec; return { acted: false, message: rec.message || "speedrun-cast: water lost", reason: "speedrun-water" }; }
    sc.phaseIdx += 1; sc.cellIdx = 0; sc.phaseWater = false; return { ok: true, acted: true, message: sc.phaseIdx >= P.phases.length ? "speedrun-cast: phase 2 done, water recovered" : "speedrun-cast: phase 1 done, water recovered", reason: "speedrun-cast" }; }
  const cell = siteCell(site, local), b = blockAt(bot, cell.x, cell.y, cell.z), n = bname(b), wc = siteCell(site, phase.water);
  const waterDry = !isWaterLike(blockAt(bot, wc.x, wc.y, wc.z)), deferredWater = sc.phaseIdx > 0 && waterDry && itemCount(bot, "water_bucket") >= 1 && itemCount(bot, "bucket") >= 1 && itemCount(bot, "lava_bucket") < 1 && AIR_RE.test(n);
  if (waterDry && !deferredWater) { const placed = await placePhaseWater(bot, sc, site, phase, ctx, runAction, bfs, say); if (placed.acted || placed.nostall) return placed; if (placed.message) return { acted: false, message: placed.message, reason: placed.reason || "speedrun-water" }; }
  if (n === "cobblestone") { const dig = await digAtCell(bot, sc, cell, ctx, runAction, bfs); return dig.acted || dig.nostall ? { ...dig, message: `speedrun-cast: cleared cobblestone at ${cell.x},${cell.y},${cell.z}` } : dig; }
  if (LAVA_RE.test(n)) { const cooled = await pollBlockName(bot, cell, ctx, ["obsidian"], 500); if (cooled.name === "obsidian") { if (local === curLocal) sc.cellIdx += 1; return { ok: true, acted: true, message: `speedrun-cast: cooled lava at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-cast" }; } return { acted: false, message: cooled.name === "cobblestone" ? `speedrun-cast: cobblestone at ${cell.x},${cell.y},${cell.z}` : `speedrun-cast: waiting for water to cool ${cell.x},${cell.y},${cell.z}`, reason: cooled.name === "cobblestone" ? "speedrun-cast" : "speedrun-wait" }; }
  if (b && isSolid(b) && n !== "obsidian") return await digAtCell(bot, sc, cell, ctx, runAction, bfs);
  if (itemCount(bot, "lava_bucket") < 1) { const scoop = await scoopLavaStep(bot, sc, site, pool, ctx, runAction, bfs, say); if (scoop.acted || scoop.nostall) return scoop; return scoop.escalate ? { acted: false, escalate: true, message: scoop.message, reason: "speedrun-scoop" } : scoop; }
  const refSpec = P.pourRef[`${local[0]},${local[1]},${local[2]}`]; if (!refSpec) return { acted: false, message: `speedrun-cast: no pour reference for ${local.join(",")}` };
  const refCell = siteCell(site, refSpec[0]), refB = blockAt(bot, refCell.x, refCell.y, refCell.z); if (!isSolidSafe(refB)) return { acted: false, message: `speedrun-cast: pour reference missing at ${refCell.x},${refCell.y},${refCell.z}` };
  const dir = worldDir(site, refSpec[1]), face = new Vec3(refCell.x + 0.5 + dir.x * 0.5, refCell.y + 0.5 + dir.y * 0.5, refCell.z + 0.5 + dir.z * 0.5); face.rayRef = refCell; face.rayTarget = cell; face.rayItem = "lava_bucket";
  const guardCells = [cell, ...P.interior.map((uv) => siteCell(site, uv))], stands = standCells(bot, bfs, sc, guardCells, face, { rayIgnore: keyOf(refCell.x, refCell.y, refCell.z), maxTo: cellVec(cell), faceNormal: dir });
  if (!stands.length) return { acted: false, message: `speedrun-cast: no dry pour stance for ${cell.x},${cell.y},${cell.z}` }; const used = await useAt(bot, sc, stands, "lava_bucket", face, ctx, runAction, bfs);
  if (used.nostall) return { acted: false, nostall: true, reason: used.reason, message: used.message }; if (!used.ok) return { acted: false, message: `speedrun-cast: ${used.message}` };
  const waited = await pollBlockName(bot, cell, ctx, ["obsidian", "cobblestone"], 500); if (waited.name === "obsidian") { if (local === curLocal) sc.cellIdx += 1; say?.(`poured obsidian at ${cell.x},${cell.y},${cell.z}`); return { ok: true, acted: true, message: `speedrun-cast: poured obsidian at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-cast" }; }
  if (waited.name === "cobblestone") { const dig = await digAtCell(bot, sc, cell, ctx, runAction, bfs); return dig.acted || dig.nostall ? { ...dig, message: `speedrun-cast: cleared cobblestone at ${cell.x},${cell.y},${cell.z}` } : dig; }
  return { acted: false, message: `speedrun-cast: lava pour at ${cell.x},${cell.y},${cell.z} did not cool (${waited.name || "empty"})`, reason: "speedrun-wait" };
}
async function cleanStageStep(bot, sc, site, ctx, runAction, bfs, say) {
  if (itemCount(bot, "water_bucket") < 1) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); if (rec.acted || rec.nostall) return rec; return { acted: false, message: rec.message || "speedrun-cast: water_bucket missing at clean", reason: "speedrun-water" }; }
  for (const uv of P.interior) {
    const cell = siteCell(site, uv), b = blockAt(bot, cell.x, cell.y, cell.z), n = bname(b); if (n === "nether_portal") continue;
    if (LAVA_RE.test(n) || HOT_RE.test(n)) return { acted: false, message: `speedrun-cast: interior hot at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-clean" };
    if (WATER_RE.test(n) || (b && b.waterlogged)) { if (isWaterSource(b)) { const scoop = await scoopWaterAt(bot, sc, cell, cellVec(cell), ctx, runAction, bfs); if (scoop.acted || scoop.nostall) return scoop; } await pause(ctx, 250); const after = blockAt(bot, cell.x, cell.y, cell.z); if (after && (WATER_RE.test(bname(after)) || after.waterlogged)) return { acted: false, message: `speedrun-cast: waiting for interior water to drain at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-drain" }; continue; }
    if (isSolid(b)) return await digAtCell(bot, sc, cell, ctx, runAction, bfs);
  }
  for (const uv of P.lip) { const cell = siteCell(site, uv), b = blockAt(bot, cell.x, cell.y, cell.z); if (!b || !isSolid(b)) continue; const dig = await digAtCell(bot, sc, cell, ctx, runAction, bfs, cell.y); return dig.acted || dig.nostall ? { ...dig, message: `speedrun-cast: removed front lip at ${cell.x},${cell.y},${cell.z}` } : dig; }
  for (const uv of P.frame) { const cell = siteCell(site, uv); if (bname(blockAt(bot, cell.x, cell.y, cell.z)) !== "obsidian") return { acted: false, message: `speedrun-cast: frame incomplete at ${cell.x},${cell.y},${cell.z}`, reason: "speedrun-clean" }; }
  sc.stage = "light"; return { ok: true, acted: true, message: "speedrun-cast: frame complete, interior dry, front lip removed", reason: "speedrun-clean" };
}
async function lightStageStep(bot, sc, site, ctx, runAction, bfs, say) {
  const interior = P.interior.map((uv) => siteCell(site, uv)), litAt = () => { for (const p of interior) if (bname(blockAt(bot, p.x, p.y, p.z)) === "nether_portal") return p; return null; };
  const done = (p) => { say?.("PORTAL_LIT via speedrun-cast"); return { ok: true, acted: true, done: true, lit: true, fallback: false, portal: { x: p.x, y: p.y, z: p.z }, message: "PORTAL_LIT via speedrun-cast", reason: "speedrun-light" }; };
  const pre = litAt(); if (pre) return done(pre);
  for (const uv of P.frame) { const c = siteCell(site, uv); if (bname(blockAt(bot, c.x, c.y, c.z)) !== "obsidian") return { acted: false, message: `speedrun-cast: frame incomplete before ignite at ${c.x},${c.y},${c.z}`, reason: "speedrun-light" }; }
  for (const p of interior) { const b = blockAt(bot, p.x, p.y, p.z); if (!b || !dryPassable(b)) return { acted: false, message: `speedrun-cast: interior not air at ${p.x},${p.y},${p.z}`, reason: "speedrun-light" }; }
  let lighter = itemCount(bot, "flint_and_steel") > 0 ? "flint_and_steel" : itemCount(bot, "fire_charge") > 0 ? "fire_charge" : null;
  if (!lighter) { if (itemCount(bot, "flint") > 0 && itemCount(bot, "iron_ingot") > 0 && typeof runAction === "function") { try { await runAction(bot, ctx, { type: "craft", item: "flint_and_steel", count: 1 }); } catch { /* craft best-effort */ } if (itemCount(bot, "flint_and_steel") > 0) lighter = "flint_and_steel"; } if (!lighter) return { ok: false, acted: false, needFlintAndSteel: true, message: "speedrun-cast: flint_and_steel needed", reason: "speedrun-kit" }; }
  const cands = P.frame.filter(([u, v, w]) => v === 0 && w === 0).map(([u, , w]) => { const base = siteCell(site, [u, 0, w]), target = siteCell(site, [u, 1, w]), face = new Vec3(base.x + 0.5, base.y + 1, base.z + 0.5); face.rayRef = base; face.rayTarget = target; face.rayItem = lighter; return { base, face }; });
  const start = (Number(sc.lightTries) || 0) % cands.length; let hadStands = false;
  for (let i = 0; i < cands.length; i += 1) {
    const { base, face } = cands[(start + i) % cands.length], stands = standCells(bot, bfs, sc, interior, face, { rayIgnore: keyOf(base.x, base.y, base.z), faceNormal: new Vec3(0, 1, 0) }); if (!stands.length) continue;
    hadStands = true;
    const used = await useAt(bot, sc, stands, lighter, face, ctx, runAction, bfs);
    if (used.nostall) return used.reason === "speedrun-lava" ? lavaAbort() : budgetStop(used);
    if (!used.ok) continue;
    for (let t = 0; t < 16; t += 1) { const p = litAt(); if (p) return done(p); await pause(ctx, 50); }
    const p = litAt(); if (p) return done(p);
    sc.lightTries = (Number(sc.lightTries) || 0) + 1; return { ok: true, acted: false, done: false, fallback: false, reason: "speedrun-light", message: "speedrun-cast: ignition did not verify yet" };
  }
  sc.lightTries = (Number(sc.lightTries) || 0) + 1; return hadStands ? { ok: true, acted: false, done: false, fallback: false, reason: "speedrun-light", message: "speedrun-cast: ignition did not verify yet" } : { acted: false, message: "speedrun-cast: no dry lighting stance", reason: "speedrun-light" };
}
async function escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, last) {
  if (sc && site) {
    try { for (const ph of P.phases) { const wc = siteCell(site, ph.water); if (isWaterLike(blockAt(bot, wc.x, wc.y, wc.z)) && itemCount(bot, "bucket") > 0 && itemCount(bot, "water_bucket") < 1) { const bfsNow = speedrunBfsReachable(bot, bot.entity.position, 420); const scooped = await scoopWaterAt(bot, sc, wc, cellVec(wc).add(worldDir(site, [0.35, 0, 0])), ctx, runAction, bfsNow); if (scooped.acted) break; } } } catch { /* best-effort cleanup */ }
    st._speedrunBannedSites = st._speedrunBannedSites && typeof st._speedrunBannedSites === "object" ? st._speedrunBannedSites : {}; st._speedrunBannedSites[sc.siteKey || site.key] = Date.now() + 90000;
    say?.(`banned site ${sc.siteKey || site.key} after ${sc.stalls} stalls`);
  }
  st._speedrunCast = null;
  const next = planSpeedrunSite(bot, st, pool);
  if (next) { const nsc = ensureCastState(st, sc?.poolKey || (pool?.key || "lake")); nsc.site = next; nsc.siteKey = next.key; nsc.stage = "build"; nsc.stalls = 0; nsc.phaseIdx = 0; nsc.cellIdx = 0; nsc.phaseWater = false; return { ok: true, acted: true, done: false, fallback: false, message: `speedrun-cast: site banned — switching to ${next.key}`, reason: "speedrun-resite" }; }
  say?.(`[speedrun] fallback reason=speedrun-escalate ${last?.message || "stalled"}`); return { ok: false, acted: false, done: false, fallback: true, message: `speedrun-cast: escalating to fallback (${last?.message || "stalled"})`, reason: "speedrun-escalate" };
}
export async function coolStarterPadStep(bot, state, pool, ctx = {}, runAction = null, log = null) {
  const say = (m) => { try { const f = typeof log === "function" ? log : ctx?.log; f?.(m); } catch { /* diagnostics only */ } };
  if (isLavaHazardNow(bot)) return lavaAbort(); const st = state && typeof state === "object" ? state : null, sources = lavaSourcesOf(bot, pool);
  if (!st || !bot?.entity?.position || sources.length < 14) return { ok: false, acted: false, unavailable: true, message: "speedrun-cast: lake too small to cool" }; if (typeof bot.activateItem !== "function" || typeof bot.equip !== "function" || (typeof bot.lookAt !== "function" && typeof bot.look !== "function")) return { ok: false, acted: false, unavailable: true, message: "speedrun-cast: missing bot primitives" };
  if (itemCount(bot, "water_bucket") < 1) return { ok: false, acted: false, unavailable: true, message: "speedrun-cast: no water_bucket for pad cooling" };
  const lakeY = lakeYOf(sources), lavaAtLake = sources.filter((s) => s.y === lakeY); let bfsCap = 420, bfs = speedrunBfsReachable(bot, bot.entity.position, 420); if (!bfs.size) return { ok: false, acted: false, unavailable: true, message: "speedrun-cast: no reachable rim" };
  const cellsOf = (m) => [...m.keys()].map((k) => k.split(",").map(Number)), rimOf = (cs) => cs.filter(([x, y, z]) => { const eye = eyeVec({ x: x + 0.5, y, z: z + 0.5 }, bot, false); return lavaAtLake.some((s) => { const c = cellVec(s); return eye.distanceTo(c) <= SPEEDRUN_REACH + 1e-9 && rayClear(bot, eye, c, s.key, { stopFluid: true }); }); }); let cells = cellsOf(bfs), rimCells = rimOf(cells);
  if (!rimCells.length && bfs.truncated) for (const cap of [900, 1800]) { bfsCap = cap; bfs = speedrunBfsReachable(bot, bot.entity.position, cap); cells = cellsOf(bfs); rimCells = rimOf(cells); if (rimCells.length || !bfs.truncated) break; }
  if (!rimCells.length) return { ok: false, acted: false, unavailable: true, message: "speedrun-cast: no dry rim in lava reach" };
  const borders = new Map();
  for (const s of lavaAtLake) for (const [dx, dz] of DIRS4) for (const by of [lakeY, lakeY + 1]) {
    const bx = s.x + dx, bz = s.z + dz, key = keyOf(bx, by, bz); if (borders.has(key) || !isSolidSafe(blockAt(bot, bx, by, bz))) continue;
    const tb = blockAt(bot, bx, by + 1, bz); if (!tb || !dryPassable(tb)) continue;
    let edge = 0; for (const l of lavaAtLake) if (Math.abs(l.x - bx) <= 2 && Math.abs(l.z - bz) <= 2) edge += 1;
    borders.set(key, { x: bx, y: by, z: bz, key, face: new Vec3(bx + 0.5, by + 1, bz + 0.5), edge });
  }
  if (!borders.size) return { ok: false, acted: false, unavailable: true, message: "speedrun-cast: no solid lake border to cool" };
  const list = [...borders.values()].sort((a, b) => (b.edge - a.edge) || (a.y - b.y) || a.key.localeCompare(b.key)), poolKey = pool?.key || `${Math.round(pool?.pos?.x ?? 0)},${Math.round(pool?.pos?.y ?? 0)},${Math.round(pool?.pos?.z ?? 0)}`, sc = ensureCastState(st, poolKey, bot);
  let pick = null, target = null, spread = null, beforeObs = new Set();
  const collectPicks = () => { const out = []; for (const border of list) {
    const options = [], tgt = { x: border.x, y: border.y + 1, z: border.z }; for (const [x, y, z] of rimCells) { if ((x === border.x && y === border.y + 1 && z === border.z) || Number(sc.standBans?.[keyOf(x, y, z)]) > Date.now()) continue; const eye = eyeVec({ x: x + 0.5, y, z: z + 0.5 }, bot, false), d = eye.distanceTo(border.face); if (eye.y <= border.face.y || d > SPEEDRUN_REACH + 1e-9 || !rayClear(bot, eye, border.face, border.key) || !rayHitsTopFace(bot, eye, border, border.face) || !pickVisibleWaterAim(bot, eye, tgt)) continue; options.push({ cell: { x, y, z, key: keyOf(x, y, z) }, d }); }
    if (options.length) { options.sort((a, b) => (a.d - b.d) || a.cell.key.localeCompare(b.cell.key)); out.push({ border, stand: options[0].cell }); if (out.length >= 2) break; }
  } return out; };
  let picks = collectPicks();
  for (const cap of picks.length || !bfs.truncated ? [] : [900, 1800]) {
    if (cap <= bfsCap) continue; bfsCap = cap; bfs = speedrunBfsReachable(bot, bot.entity.position, cap); cells = cellsOf(bfs); rimCells = rimOf(cells); picks = collectPicks();
    if (picks.length || !bfs.truncated) break;
  }
  const fail = (message) => { if (!sc.site) st._speedrunCast = null; return { ok: false, acted: false, unavailable: true, message }; };
  if (!rimCells.length) return fail("speedrun-cast: no dry rim in lava reach");
  if (!picks.length) return fail("speedrun-cast: no reachable border face to cool");
  const standBanned = (p) => Number(sc.standBans?.[p?.stand?.key || keyOf(p?.stand?.x, p?.stand?.y, p?.stand?.z)]) > Date.now();
  for (let i = 0; i < 2 && !pick; i += 1) { const cand = picks[Math.min(i, picks.length - 1)], tgt = { x: cand.border.x, y: cand.border.y + 1, z: cand.border.z }, tKey = `${tgt.x},${tgt.y},${tgt.z}`; beforeObs = obsidianKeysAt(bot, tgt.x, tgt.y - 1, tgt.z, 6);
    if (standBanned(cand)) continue;
    const candKey = cand.stand?.key || keyOf(cand.stand.x, cand.stand.y, cand.stand.z), gbPre = ctx?.gotoBudget, gbPreSpent = gbPre && typeof gbPre === "object" && Number(gbPre.count ?? gbPre.used ?? 0) >= Math.min(2, Number(gbPre.max ?? 2)), altUnbanned = () => picks.some((p) => p !== cand && !standBanned(p));
    if (gbPreSpent && botCellKey(bot) !== candKey && altUnbanned()) return { ok: true, acted: false, cooled: false, nostall: true, reason: "speedrun-waypoint", message: "speedrun-cast: waypoint step in progress" };
    const preWater = itemCount(bot, "water_bucket"), used = await useAt(bot, sc, [{ cell: cand.stand }], "water_bucket", cand.border.face, ctx, runAction, bfs, { ref: cand.border, target: tgt }); if (used.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort(); if (used.nostall) return { ok: true, acted: true, cooled: false, nostall: true, reason: used.reason, message: used.message };
    if (!used.ok) {
      const bannedNow = standBanned(cand), liveAlt = bannedNow && altUnbanned();
      if (liveAlt) { const gbNow = ctx?.gotoBudget, spent = gbNow && typeof gbNow === "object" && Number(gbNow.count ?? gbNow.used ?? 0) >= Math.min(2, Number(gbNow.max ?? 2)); if (!spent) continue; return { ok: true, acted: false, cooled: false, nostall: true, reason: "speedrun-waypoint", message: "speedrun-cast: waypoint step in progress" }; }
      return fail(`speedrun-cast: ${used.message}`);
    }
    if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { spread = await waitCoolSpread(bot, tgt, beforeObs, ctx); pick = cand; target = tgt; break; }
    let invWater = itemCount(bot, "water_bucket"), pending = false;
    if (invWater >= preWater && invWater >= 1) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { pick = cand; target = tgt; break; } invWater = itemCount(bot, "water_bucket"); pending = invWater < preWater; }
    if (!pending && invWater < preWater && invWater >= 1) pending = true;
    if (pending) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { pick = cand; target = tgt; break; } invWater = itemCount(bot, "water_bucket"); }
    if (!pick) { const act = blockAt(bot, tgt.x, tgt.y, tgt.z), actDesc = act ? `${bname(act)}[${fluidLevel(act)}]` : "null"; say?.(`[speedrun] cool miss border=${cand.border.key} target=${tKey} actual=${actDesc} invWater=${invWater} stand=${cand.stand.key}`);
      const consumedPending = invWater < preWater && invWater === 0 && !pending && !WATER_RE.test(bname(act));
      if (consumedPending) {
        if (await waitWaterSource(bot, tgt, ctx, 2400, 120)) { spread = await waitCoolSpread(bot, tgt, beforeObs, ctx); pick = cand; target = tgt; break; }
        let nb = null; for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]) { const c = { x: tgt.x + dx, y: tgt.y, z: tgt.z + dz }; if (isWaterSource(blockAt(bot, c.x, c.y, c.z))) { nb = c; break; } }
        if (nb) {
          const spilled = await waitCoolSpread(bot, nb, beforeObs, ctx);
          if (spilled.newObs > 0) { spread = spilled; pick = cand; target = nb; break; }
          let refilled = false;
          if (itemCount(bot, "bucket") > 0 && (await equipItem(bot, "bucket")) && heldName(bot) === "bucket") { const sc2 = await scoopTry(bot, nb, ctx); if (sc2?.nostall) return sc2; if (isLavaHazardNow(bot)) return lavaAbort(); refilled = itemCount(bot, "water_bucket") >= 1; if (!refilled && isWaterSource(blockAt(bot, nb.x, nb.y, nb.z))) { const sc3 = await scoopTry(bot, nb, ctx); if (sc3?.nostall) return sc3; if (isLavaHazardNow(bot)) return lavaAbort(); refilled = itemCount(bot, "water_bucket") >= 1; } }
          if (refilled && i + 1 < 2) continue;
          if (refilled) break;
          spread = spilled; pick = cand; target = nb; break;
        }
      }
      if (invWater < preWater && invWater >= 1) break;
      if (invWater >= preWater && invWater >= 1) { await pause(ctx, 240); if (isWaterSource(blockAt(bot, tgt.x, tgt.y, tgt.z))) { pick = cand; target = tgt; break; } invWater = itemCount(bot, "water_bucket"); if (invWater < preWater) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { pick = cand; target = tgt; break; } return fail("speedrun-cast: cool water did not land"); } }
      if (invWater >= 1 && i + 1 < picks.length) continue;
      if (picks.length === 1 && invWater >= 1 && i + 1 < 2) continue;
      if (!isWaterSource(blockAt(bot, tgt.x, tgt.y, tgt.z))) return fail("speedrun-cast: cool water did not land"); pick = cand; target = tgt; break; }
  }
  if (!pick) return fail(picks.every(standBanned) ? "speedrun-cast: stand unreachable" : "speedrun-cast: cool water did not land");
  if (!spread) spread = await waitCoolSpread(bot, target, beforeObs, ctx);
  const stop = (r) => r?.nostall ? (r.reason === "speedrun-lava" || isLavaHazardNow(bot) ? lavaAbort() : { ok: true, acted: false, fallback: false, nostall: true, reason: r.reason, message: r.message }) : null;
  let recovered = false; const tryScoop = async () => { if (!(itemCount(bot, "bucket") > 0) || !(await equipItem(bot, "bucket")) || heldName(bot) !== "bucket") return { acted: false }; return scoopTry(bot, target, ctx); };
  recovered = await tryScoop(); if (recovered?.nostall) return stop(recovered);
  if (isLavaHazardNow(bot)) return lavaAbort(); recovered = Boolean(recovered?.acted);
  if (!recovered) { const alt = [...bfs.keys()].map((k) => { const [x, y, z] = k.split(",").map(Number); return { x, y, z }; }).find((c) => !(c.x === pick.stand.x && c.y === pick.stand.y && c.z === pick.stand.z) && speedrunFootSafe(bot, c.x, c.y, c.z) && !(Number(sc.standBans?.[keyOf(c.x, c.y, c.z)]) > Date.now()) && pickVisibleWaterAims(bot, eyeVec({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 }, bot, false), target).length > 0); if (alt) { const reach = await reachStand(bot, sc, alt, runAction, ctx, bfs); if (reach.reason === "speedrun-lava") return reach; if (isLavaHazardNow(bot)) return lavaAbort(); if (reach.budget) return { ok: true, acted: false, fallback: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message }; if (reach.ok) { recovered = await tryScoop(); if (recovered?.nostall) return stop(recovered); if (isLavaHazardNow(bot)) return lavaAbort(); recovered = Boolean(recovered?.acted); } } }
  if (!recovered) { sc.padAttempts = (Number(sc.padAttempts) || 0) + 1; say?.(`[speedrun] cool border=${pick.border.key} target=${target.x},${target.y},${target.z} recovered=false`); return fail("speedrun-cast: water_bucket not recovered after cooling"); }
  const dr = await waitWaterDrain(bot, target, ctx); sc.padAttempts = (Number(sc.padAttempts) || 0) + 1; if (sc.padAttempts >= 2) sc.padCooled = true; sc.stalls = 0; say?.(`[speedrun] cool border=${pick.border.key} target=${target.x},${target.y},${target.z} recovered=true newObs=${spread.newObs} flowDist=${spread.maxFlowDist} drained=${dr.drained} stand=${pick.stand.key}`);
  return { ok: true, acted: true, cooled: true, padCooled: true, message: `speedrun-cast: starter pad cooled from ${pick.stand.x},${pick.stand.y},${pick.stand.z}`, reason: "speedrun-cool" };
}
export async function executeSpeedrunCastStep(bot, state, pool, ctx = {}, runAction = null, log = null) {
  const say = (m) => { try { const f = typeof log === "function" ? log : ctx?.log; f?.(m); } catch { /* diagnostics only */ } };
  const st = state && typeof state === "object" ? state : null; if (!st || !bot?.entity?.position) return { ok: false, fallback: true, message: "speedrun-cast: no state or position" };
  if (isLavaHazardNow(bot)) return lavaAbort();
  if (typeof bot.placeBlock !== "function" || typeof bot.activateItem !== "function" || typeof bot.equip !== "function" || (typeof bot.lookAt !== "function" && typeof bot.look !== "function")) return { ok: false, fallback: true, reason: "speedrun-kit", message: "speedrun-cast: missing bot primitives" };
  const resuming = Boolean(st._speedrunCast && st._speedrunCast.site), rawSources = Array.isArray(pool?.sources) ? pool.sources.length : 0, sources = lavaSourcesOf(bot, pool); if (rawSources < 14 || sources.length < 10) { if (!resuming) { say?.(`[speedrun] fallback reason=speedrun-lake rawSources=${rawSources} sources=${sources.length}`); return { ok: false, fallback: true, reason: "speedrun-lake", message: "speedrun-cast: lake too small" }; } }
  if (itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site)) { say?.(`[speedrun] fallback reason=speedrun-kit missing=water_bucket`); return { ok: false, fallback: true, reason: "speedrun-kit", message: "speedrun-cast: no water_bucket" }; }
  const poolKey = pool?.key || `${Math.round(pool?.pos?.x ?? 0)},${Math.round(pool?.pos?.y ?? 0)},${Math.round(pool?.pos?.z ?? 0)}`, sc = ensureCastState(st, poolKey, bot);
  let site = sc.site; if (!site) {
    const diag = { origins: 0, lakeTouch: 0, frame: 0, interior: 0, mold: 0, free: 0, stands: 0 };
    site = planSpeedrunSite(bot, st, pool, { diag });
    if (site) { sc.site = site; sc.siteKey = site.key; sc.stage = "build"; sc.stalls = 0; sc.phaseIdx = 0; sc.cellIdx = 0; sc.phaseWater = false; say?.(`[speedrun] site=${site.key} oy=${site.oy} needed=${site.needed} stands=${site.scoopStands?.length || 0}`); }
    else if ((Number(sc.padAttempts) || 0) < 2) { const cool = await coolStarterPadStep(bot, st, pool, ctx, runAction, say); if (cool?.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort(); if (cool?.nostall) return { ok: true, acted: true, done: false, fallback: false, nostall: true, reason: cool.reason || "speedrun-waypoint", message: cool.message || "speedrun goto budget spent" }; if (cool?.acted) return { ok: true, acted: true, done: false, fallback: false, message: cool.message, reason: "speedrun-cool", cooled: !!cool.cooled }; say?.(`[speedrun] fallback reason=speedrun-no-site after=cool ${cool?.message || ""}`); st._speedrunCast = null; return { ok: false, acted: false, done: false, fallback: true, reason: "speedrun-no-site", message: cool?.message || "speedrun-cast: no valid site" }; }
    else { const lakeY = lakeYOf(sources), bfsDiag = speedrunBfsReachable(bot, bot.entity.position, 420), y62Bfs = [...bfsDiag.keys()].filter((k) => Number(k.split(",")[1]) === lakeY + 1).length, flow = countFlowWater(bot, Math.floor(bot.entity.position.x), lakeY + 1, Math.floor(bot.entity.position.z), 6); say?.(`[speedrun] fallback reason=speedrun-no-site padUnavailable y62Bfs=${y62Bfs} flow=${flow} hist=${JSON.stringify(diag)}`); st._speedrunCast = null; return { ok: false, acted: false, done: false, fallback: true, reason: "speedrun-no-site", message: "speedrun-cast: no valid site" }; }
  }
  let bfs = speedrunBfsReachable(bot, bot.entity.position, 420);
  let castPool = pool, res;
  if (resuming && site) {
    const live = liveLavaAroundSite(bot, site), free = live.filter((s) => !(site.blockedKeys && site.blockedKeys.has(s.key)));
    castPool = { key: sc.poolKey || pool?.key || site.key, lakeY: site.oy, sources: live };
    if (Number.isFinite(Number(site.needed))) { const missingFrame = P.frame.filter((uv) => { const c = siteCell(site, uv); return bname(blockAt(bot, c.x, c.y, c.z)) !== "obsidian"; }).length;
      if (missingFrame > 0 && live.length > 0 && !lavaReachableFrom(bot, sc, free, bfs) && bfs.truncated) for (const cap of [900, 1800]) { bfs = speedrunBfsReachable(bot, bot.entity.position, cap); if (lavaReachableFrom(bot, sc, free, bfs) || !bfs.truncated) break; }
      if (missingFrame > 0 && !lavaReachableFrom(bot, sc, free, bfs) && itemCount(bot, "lava_bucket") < 1) {
        if (bfs.size > 0 && live.length > 0 && (sc.drainWaits || 0) > 0 && itemCount(bot, "water_bucket") >= 1) { sc.drainWaits -= 1; await ctx?.sleep?.(400); return { ok: true, acted: false, done: false, fallback: false, nostall: true, reason: "speedrun-wait", message: "speedrun-cast: waiting for recovered phase water to drain" }; }
        if (bfs.size > 0 && live.length > 0 && sc.phaseIdx > 0 && sc.phaseIdx < P.phases.length && itemCount(bot, "water_bucket") < 1 && itemCount(bot, "bucket") >= 2) { const wcP = siteCell(site, P.phases[sc.phaseIdx].water); if (WATER_RE.test(bname(blockAt(bot, wcP.x, wcP.y, wcP.z)))) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); if (rec?.nostall) return rec.reason === "speedrun-lava" ? lavaAbort() : budgetStop(rec); if (rec?.acted || !WATER_RE.test(bname(blockAt(bot, wcP.x, wcP.y, wcP.z)))) { sc.phaseWater = false; sc.stalls = 0; sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; sc.drainWaits = 2; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-water", message: "speedrun-cast: recovered phase water to unblock lava ring" }; } } }
        if (live.length > 0 && bfs.truncated) { const curKey = keyOf(Math.floor(bot.entity.position.x), Math.floor(bot.entity.position.y), Math.floor(bot.entity.position.z)); let desc = null, best = Infinity;
          for (const k of bfs.keys()) { if (k === curKey) continue; const [x, y, z] = k.split(",").map(Number), s = Math.abs(y - (site.oy + 1)) * 4 + Math.hypot(x - site.ox, z - site.oz); if (s < best) { best = s; desc = { x, y, z }; } }
          if (desc && (sc.stalls < 2 || sc.waypointHopCap === 1)) { const moved = await speedrunGoto(bot, { x: desc.x + 0.5, y: desc.y, z: desc.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(moved) || moved?.reason === "speedrun-lava") return moved?.reason === "speedrun-lava" ? lavaAbort() : budgetStop(moved); if (moved?.ok !== false) { sc.stalls = (Number(sc.stalls) || 0) + 1; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-resume-descend", message: `speedrun-cast: descending toward lake stand ${desc.x},${desc.y},${desc.z}` }; }
            const dPath = isTimeoutReason(moved) ? bfsPath(bfs, keyOf(desc.x, desc.y, desc.z)) : null, gb = ctx?.gotoBudget, gbFree = !gb || typeof gb !== "object" || Number(gb.count ?? gb.used ?? 0) < Math.min(2, Number(gb.max ?? 2));
            if (dPath && dPath.length - 1 > 3 && gbFree) { const wpHop = sc.waypointHopCap === 1 ? 1 : Math.min(3, dPath.length - 1), wp = dPath[wpHop], wr = await speedrunGoto(bot, { x: wp.x + 0.5, y: wp.y, z: wp.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(wr) || wr?.reason === "speedrun-lava") return wr?.reason === "speedrun-lava" ? lavaAbort() : budgetStop(wr); if (wr?.ok !== false) { sc.waypointHopCap = sc.waypointHopCap === 1 && sc.waypointModeUntil > Date.now() ? 3 : (sc.waypointHopCap || 3); sc.waypointModeUntil = Date.now() + 15000; sc.waypointSteps = (sc.waypointSteps || 0) + 1; sc.stalls = (Number(sc.stalls) || 0) + 1; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-resume-descend", message: `speedrun-cast: descending toward lake stand ${desc.x},${desc.y},${desc.z}` }; } if (wpHop > 1 && (sc.waypointSteps || 0) < 24) { sc.waypointHopCap = 1; sc.waypointModeUntil = Date.now() + 15000; sc.waypointSteps = (sc.waypointSteps || 0) + 1; sc.stalls = (sc.stalls || 0) + 1; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-resume-descend", message: "speedrun-cast: compressing descend to 1-hop" }; } sc.waypointModeUntil = 0; sc.waypointHopCap = 3; } else if (dPath && dPath.length - 1 > 3 && !gbFree) return budgetStop(null); } }
        if (missingFrame > 0 && live.length > 0 && bfs.size === 0 && (Number(sc.stalls) || 0) < 2) { const step = nearestSafeStepOff(bot, sc.banned || sc.standBans, live);
          if (step) { const moved = await speedrunGoto(bot, { x: step.x + 0.5, y: step.y, z: step.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(moved) || moved?.reason === "speedrun-lava") return moved?.reason === "speedrun-lava" ? lavaAbort() : budgetStop(moved); if (moved?.ok !== false) { sc.stalls = (Number(sc.stalls) || 0) + 1; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-resume-stepoff", message: `speedrun-cast: stepping off to safe stand ${step.x},${step.y},${step.z}` }; } } }
        const wcP = sc.phaseIdx > 0 && sc.phaseIdx < P.phases.length ? siteCell(site, P.phases[sc.phaseIdx].water) : null, hadPhaseWater = Boolean(wcP && bfs.size > 0 && live.length > 0 && WATER_RE.test(bname(blockAt(bot, wcP.x, wcP.y, wcP.z))));
        if (itemCount(bot, "water_bucket") < 1) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); if (rec?.nostall) return rec.reason === "speedrun-lava" ? lavaAbort() : budgetStop(rec); }
        if (hadPhaseWater && wcP && !WATER_RE.test(bname(blockAt(bot, wcP.x, wcP.y, wcP.z))) && live.length > 0 && itemCount(bot, "water_bucket") >= 1) { sc.phaseWater = false; sc.stalls = 0; sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; sc.drainWaits = 2; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-water", message: "speedrun-cast: recovered phase water to retry lava" }; }
        st._speedrunCast = null;
        say?.(`[speedrun] fallback reason=speedrun-resume-no-lava site=${site.key || ""} missing=${missingFrame} liveLava=${live.length} bfsSize=${bfs.size} truncated=${Boolean(bfs.truncated)}`); return { ok: false, acted: false, done: false, fallback: true, reason: "speedrun-resume-no-lava", message: `speedrun-cast: no reachable lava to resume (missing=${missingFrame})` }; } }
  }
  if (sc.stage === "build") res = await buildStageStep(bot, sc, site, ctx, runAction, bfs, say);
  else if (sc.stage === "prep") res = await prepStageStep(bot, sc, site, ctx, runAction, bfs);
  else if (sc.stage === "cast") res = await castStageStep(bot, sc, site, castPool, ctx, runAction, bfs, say);
  else if (sc.stage === "clean") res = await cleanStageStep(bot, sc, site, ctx, runAction, bfs, say); else res = await lightStageStep(bot, sc, site, ctx, runAction, bfs, say);
  if (res?.done) return { ...res, ok: res.ok !== false, acted: true, done: true, fallback: false }; if (res?.escalate) return await escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, res);
  if (res?.acted) { sc.stalls = 0; if (res.reason !== "speedrun-budget" && res.reason !== "speedrun-waypoint") sc.waypointSteps = 0; return { ok: res.ok !== false, done: false, fallback: false, ...res }; } if (res?.nostall) return res.reason === "speedrun-lava" ? lavaAbort() : { ok: true, acted: false, done: false, fallback: false, message: res.message, reason: res.reason || "speedrun-budget" };
  const gbNow = ctx?.gotoBudget, gbSpent = gbNow && typeof gbNow === "object" && Number(gbNow.count ?? gbNow.used ?? 0) >= Math.min(2, Number(gbNow.max ?? 2));
  if (res?.reason === "speedrun-cast: all scoop stands refused" && gbSpent) return budgetStop(null);
  sc.stalls = (Number(sc.stalls) || 0) + 1; if (sc.stalls >= 3) return await escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, res);
  if (res?.reason === "speedrun-cast: all scoop stands refused") { const wide = bfs?.truncated ? speedrunBfsReachable(bot, bot.entity.position, 1800) : bfs, curY = Math.floor(bot.entity.position.y); let desc = null, best = Infinity;
    for (const k of wide.keys()) { if (Number(sc.standBans?.[k]) > Date.now() || k === botCellKey(bot)) continue; const [x, y, z] = k.split(",").map(Number); if (y > curY) continue; const s = Math.abs(y - (site.oy + 1)) * 4 + Math.hypot(x - site.ox, z - site.oz); if (s < best) { best = s; desc = { x, y, z }; } }
    if (desc) { const moved = await speedrunGoto(bot, { x: desc.x + 0.5, y: desc.y, z: desc.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(moved) || moved?.reason === "speedrun-lava") { sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); return moved?.reason === "speedrun-lava" ? lavaAbort() : budgetStop(moved); } if (moved?.ok !== false) return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-resume-descend", message: `speedrun-cast: descending toward lake stand ${desc.x},${desc.y},${desc.z}` };
      const dPath = isTimeoutReason(moved) ? bfsPath(wide, keyOf(desc.x, desc.y, desc.z)) : null, gb = ctx?.gotoBudget, gbFree = !gb || typeof gb !== "object" || Number(gb.count ?? gb.used ?? 0) < Math.min(2, Number(gb.max ?? 2));
      if (dPath && dPath.length - 1 > 3 && gbFree) { const wp = dPath[sc.waypointHopCap === 1 ? 1 : Math.min(3, dPath.length - 1)], wr = await speedrunGoto(bot, { x: wp.x + 0.5, y: wp.y, z: wp.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(wr) || wr?.reason === "speedrun-lava") { sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); return wr?.reason === "speedrun-lava" ? lavaAbort() : budgetStop(wr); } if (wr?.ok !== false) { sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = sc.waypointHopCap || 3; sc.waypointSteps = (sc.waypointSteps || 0) + 1; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-resume-descend", message: `speedrun-cast: descending toward lake stand ${desc.x},${desc.y},${desc.z}` }; } } else if (dPath && dPath.length - 1 > 3 && !gbFree) { sc.stalls = Math.max(0, (sc.stalls || 0) - 1); return budgetStop(null); } } }
  return { ok: true, acted: false, done: false, fallback: false, message: res?.message || "speedrun-cast: waiting", reason: res?.reason || "speedrun-wait" };
}
