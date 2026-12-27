import { Vec3 } from "vec3";
import { inventoryItems } from "../../../progression.js";
import { normalizeName } from "../../../planner/snapshot.js";
import { ASCENT_DIRS, ascentClass, ascentDigNeedsPick, isAscentFluid, waterRouteAbove } from "../ascent.js";
import { surfaceStandable } from "../lava-mold.js";
import { AIR_RE, COBBLE_RE, ASCENT_STEPBACK_MIN, ASCENT_STEPBACK_MAX, ASCENT_TUNNEL_MIN, ASCENT_TUNNEL_MAX, ASCENT_TUNNEL_RADIUS, ASCENT_TUNNEL_BAN_MS, WATER_CEILING_BAND, ASCENT_TRAJECTORY_DISTANCES, ASCENT_TRAJECTORY_MIN_Y, ASCENT_TRAJECTORY_MAX_Y, ASCENT_SIX_DIRS, sleep, posOf, dist, blockAt, runAction, inventoryPickUses, withoutPathDigging, ascentWaterlogged, spendGotoBudget } from "./common.js";
export const ASCENT_PLAN_ORDER = ["trail", "column", "stair", "escape"];
export function ascentMemory(state) {
  if (!state || typeof state !== "object") {
    return { maxY: null, noProgress: 0, plan: "trail", planIndex: 0, exhausted: false, visitedEdges: {}, lastEdge: null, targetColumn: null, returnPathIndex: null };
  }
  const raw = state._portalAscentMemory;
  const mem = raw && typeof raw === "object" ? raw : (state._portalAscentMemory = {});
  mem.maxY = Number.isFinite(Number(mem.maxY)) ? Number(mem.maxY) : null;
  mem.noProgress = Math.max(0, Number(mem.noProgress) || 0);
  mem.planIndex = Number.isInteger(mem.planIndex) ? mem.planIndex : 0;
  mem.plan = ASCENT_PLAN_ORDER[mem.planIndex] || "trail";
  mem.exhausted = mem.exhausted === true;
  mem.visitedEdges = mem.visitedEdges && typeof mem.visitedEdges === "object" ? mem.visitedEdges : {};
  mem.lastEdge = mem.lastEdge && typeof mem.lastEdge === "object" ? mem.lastEdge : null;
  mem.targetColumn = mem.targetColumn || null;
  mem.returnPathIndex = Number.isInteger(mem.returnPathIndex) ? mem.returnPathIndex : null;
  mem.trailAbandoned = mem.trailAbandoned === true;
  mem.trailRollbacks = Math.max(0, Number(mem.trailRollbacks) || 0);
  mem.trailLastIndex = Number.isInteger(mem.trailLastIndex) ? mem.trailLastIndex : null;
  mem.trailAnchorY = Number.isFinite(Number(mem.trailAnchorY)) ? Number(mem.trailAnchorY) : null;
  mem.trailSeen = Array.isArray(mem.trailSeen) ? mem.trailSeen.filter((n) => Number.isInteger(n)).slice(-12) : [];
  mem.stuckDigY = Number.isFinite(Number(mem.stuckDigY)) ? Number(mem.stuckDigY) : null;
  mem.stuckDigCount = Math.max(0, Number(mem.stuckDigCount) || 0);
  mem.blockedStreak = Math.max(0, Number(mem.blockedStreak) || 0);
  mem.blockedAt = mem.blockedAt && typeof mem.blockedAt === "object" ? mem.blockedAt : null;
  mem.tunnelBans = Array.isArray(mem.tunnelBans) ? mem.tunnelBans : [];
  mem.ladderDir = Number.isInteger(mem.ladderDir) ? mem.ladderDir : null;
  mem.ladderTop = mem.ladderTop && [mem.ladderTop.x, mem.ladderTop.y, mem.ladderTop.z].every((v) => Number.isFinite(Number(v)))
    ? { x: Math.floor(Number(mem.ladderTop.x)), y: Math.floor(Number(mem.ladderTop.y)), z: Math.floor(Number(mem.ladderTop.z)) }
    : null;
  mem.ladderCells = Array.isArray(mem.ladderCells)
    ? mem.ladderCells.filter((p) => p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))))
    : [];
  return mem;
}
export function resetAscentGuard(mem, y, plan = false) {
  if (!mem || typeof mem !== "object") return;
  Object.assign(mem, { trailAbandoned: false, trailRollbacks: 0, trailLastIndex: null, trailSeen: [], stuckDigY: null, stuckDigCount: 0, exhausted: false, noProgress: 0, blockedStreak: 0 });
  if (plan) { mem.planIndex = 0; mem.plan = "trail"; }
  if (Number.isFinite(Number(y))) mem.trailAnchorY = Number(y);
}
// m2j11: a dry staircase interruption must not restart the climb from the
// bottom in a new direction. Keep the achieved top, the heading and the dry
// cells that were already walked so the next beat resumes from that ladder.
export function noteAscentLadder(state, feet, dir = null) {
  if (!state || typeof state !== "object" || !feet) return;
  const mem = ascentMemory(state);
  const cell = { x: Math.floor(Number(feet.x)), y: Math.floor(Number(feet.y)), z: Math.floor(Number(feet.z)) };
  if (![cell.x, cell.y, cell.z].every(Number.isFinite)) return;
  if (Number.isInteger(dir)) mem.ladderDir = ((dir % 4) + 4) % 4;
  if (!mem.ladderTop || cell.y >= Number(mem.ladderTop.y)) mem.ladderTop = { ...cell, at: Date.now() };
  if (!mem.ladderCells.some((p) => Math.floor(p.x) === cell.x && Math.floor(p.y) === cell.y && Math.floor(p.z) === cell.z)) {
    mem.ladderCells.push(cell);
    if (mem.ladderCells.length > 256) mem.ladderCells.splice(0, mem.ladderCells.length - 256);
  }
}
export function travelKey(pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
}
export function ascentInventorySignature(bot) {
  try {
    const items = inventoryItems(bot)
      .map((it) => `${normalizeName(it?.name)}:${Number(it?.count) || 0}`)
      .sort();
    const held = bot?.heldItem ? normalizeName(bot.heldItem.name) : "none";
    return `${held}|${items.join("|")}`;
  } catch {
    return "unknown";
  }
}
export function reverseEdgeBlocked(state, from, to, signature) {
  const last = ascentMemory(state).lastEdge;
  if (!last) return false;
  return (
    last.from === travelKey(to) &&
    last.to === travelKey(from) &&
    Math.floor(Number(last.y)) === Math.floor(Number(from.y)) &&
    last.sig === signature
  );
}
export function noteAscentEdge(state, from, to, signature) {
  const mem = ascentMemory(state);
  const edgeKey = `${travelKey(from)}>${travelKey(to)}`;
  mem.visitedEdges[edgeKey] = Date.now();
  const keys = Object.keys(mem.visitedEdges);
  if (keys.length > 256) {
    keys.sort((a, b) => (mem.visitedEdges[a] || 0) - (mem.visitedEdges[b] || 0));
    for (const key of keys.slice(0, 128)) delete mem.visitedEdges[key];
  }
  mem.lastEdge = { from: travelKey(from), to: travelKey(to), y: from.y, sig: signature };
}
export function noteConfirmedY(state, feet) {
  if (!feet) return;
  const mem = ascentMemory(state);
  if (mem.maxY == null || feet.y > mem.maxY) mem.maxY = feet.y;
}
export function ascendProgressed(result) {
  return !!result && (result.rise > 0 || result.escaped > 0 || result.trailProgress > 0 || result.columnProgress > 0 || result.cleared > 0 || !!result.recovery || !!result.maneuver);
}
export function advanceAscentPlan(state) {
  const mem = ascentMemory(state);
  mem.planIndex += 1;
  if (mem.planIndex >= ASCENT_PLAN_ORDER.length) {
    mem.planIndex = ASCENT_PLAN_ORDER.length - 1;
    mem.exhausted = true;
  }
  mem.plan = ASCENT_PLAN_ORDER[mem.planIndex];
  mem.noProgress = 0;
  return mem;
}
export function trailPoints(state) {
  const trail = state?.memory?.ironTunnel?.trail;
  return Array.isArray(trail)
    ? trail.filter((p) => p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))))
    : [];
}
export function nearestTrailIndex(points, feet, maxDistance = 2.5) {
  let best = -1;
  let bestD = Infinity;
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const d = Math.hypot(points[i].x - feet.x, (points[i].y - feet.y) * 0.75, points[i].z - feet.z);
    if (d <= maxDistance && d < bestD) {
      best = i;
      bestD = d;
    }
  }
  return best;
}
export function trailCellWalkable(read, point) {
  const foot = read(point.x, point.y, point.z);
  const head = read(point.x, point.y + 1, point.z);
  const floor = read(point.x, point.y - 1, point.z);
  if (!foot.name || !head.name || !floor.name) return false;
  if (isAscentFluid(foot.name) || isAscentFluid(head.name)) return false;
  if (ascentClass(foot.name) === "hard" || ascentClass(head.name) === "hard") return false;
  return floor.solid;
}
// The descent trail is already driven and safe. Walking it backwards is the
// first ascent choice; a short Y dip is allowed while the trail index strictly
// decreases toward the recorded surface entry.
// Lava-cast surfacing used to call the 35s stairwayUp once per planner beat and
// gain 2-4 blocks: five beats burned 200s and the night still caught the bot
// underground. This is a bounded 1x2 staircase instead: one batch of ASCENT_BATCH
// steps, a hard ASCENT_BUDGET_MS wall, a short pathfinder budget per step, 90deg
// turns on fluid/gravel/blocked faces and cobble supports over voids.
//
// A staircase can dead-end for good: at @138,27,91 an aquifer sat at y=30 while
// every 1x2 step exposed that cell directly above its head, so all four turns
// were refused and the same tile repeated forever. The recovery ladder keeps those safety
// checks but adds a way out: dig falling blocks with a collapse pause, tunnel
// 6-10m horizontally under the fluid pocket, then pillar straight up when the
// column above the head is dry.
export function ascentRead(bot) {
  return (x, y, z) => {
    const b = blockAt(bot, x, y, z);
    return { name: normalizeName(b?.name), solid: b?.boundingBox === "block", block: b };
  };
}
export function ascentVisitedKey(x, y, z) {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}
export function noteAscentVisited(state, x, y, z) {
  if (!state || typeof state !== "object") return;
  const visited = state._portalAscentVisited && typeof state._portalAscentVisited === "object"
    ? state._portalAscentVisited
    : (state._portalAscentVisited = Object.create(null));
  visited[ascentVisitedKey(x, y, z)] = Date.now();
  const keys = Object.keys(visited);
  if (keys.length > 512) {
    keys.sort((a, b) => visited[a] - visited[b]);
    for (const key of keys.slice(0, 256)) delete visited[key];
  }
}
export function clearAscentVisitedNear(state, x, y, z, radius = 3) {
  const visited = state?._portalAscentVisited;
  if (!visited || typeof visited !== "object") return 0;
  let cleared = 0;
  for (const key of Object.keys(visited)) {
    const [kx, ky, kz] = key.split(",").map(Number);
    if (![kx, ky, kz].every(Number.isFinite)) continue;
    if (Math.abs(kx - Math.floor(x)) > radius || Math.abs(ky - Math.floor(y)) > radius || Math.abs(kz - Math.floor(z)) > radius) continue;
    delete visited[key];
    cleared += 1;
  }
  return cleared;
}
export function ascentOwnsWorkingPick(state, bot) {
  if (inventoryPickUses(bot) <= 0) return false;
  const mem = state?._portalAscentMemory;
  return !!(state?._portalAscentColumn || mem?.ladderTop);
}
// mineflayer-pathfinder canDig tunnelled through the y=50 rock while the bot
// was only scouting for lava and silently spent both picks. Scout/ascent gotos
// are pre-dug, so the pathfinder never needs to break another block.
// m2i: a failed top-up craft is not a route closure when a working pick can
// still finish the climb. Run #15 blocked enter_nether at y=60 with 59 uses
// left because the 160-use reserve tried a 3x3 craft without a table.
export function absorbCraftPickaxeFailure(result, bot) {
  if (result?.status !== "blocked" || result?.reason !== "craft-pickaxe-failed") return result;
  return inventoryPickUses(bot) > 0 ? null : result;
}
export function noteFloodedFace(state, x, y, z, dir) {
  if (!state || typeof state !== "object") return;
  const map = state._portalAscentFlooded && typeof state._portalAscentFlooded === "object"
    ? state._portalAscentFlooded
    : (state._portalAscentFlooded = Object.create(null));
  const key = ascentVisitedKey(x, y, z);
  map[key] = { dir: ((dir % 4) + 4) % 4, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > 256) {
    keys.sort((a, b) => map[a].at - map[b].at);
    for (const key2 of keys.slice(0, 128)) delete map[key2];
  }
}
export function floodedFaceAt(state, x, y, z, dir) {
  const hit = state?._portalAscentFlooded?.[ascentVisitedKey(x, y, z)];
  return !!hit && Number(hit.dir) === (((dir % 4) + 4) % 4);
}
export async function sealAscentBreachNear(bot, ctx, feet, guard, within) {
  const read = ascentRead(bot);
  const fx = Math.floor(feet.x);
  const fy = Math.floor(feet.y);
  const fz = Math.floor(feet.z);
  if (!isAscentFluid(read(fx, fy, fz).name) && !isAscentFluid(read(fx, fy + 1, fz).name) && !isAscentFluid(read(fx, fy + 2, fz).name)) return 0;
  let sealed = 0;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1]]) {
    if (sealed >= 2) break;
    const x = fx + dx;
    const y = fy + dy;
    const z = fz + dz;
    if (x === fx && z === fz) continue;
    if (!isAscentFluid(read(x, y, z).name)) continue;
    if (await sealBreachCell(bot, ctx, { x, y, z }, guard, within)) sealed += 1;
  }
  return sealed;
}
export async function sealBreachCell(bot, ctx, cell, guard, within) {
  if (typeof bot?.placeBlock !== "function") return false;
  const item = inventoryItems(bot).find((it) => {
    const name = normalizeName(it?.name);
    return COBBLE_RE.test(name) || /^(andesite|diorite|granite|stone|dirt)$/.test(name);
  });
  if (!item) return false;
  const read = ascentRead(bot);
  for (const [fx, fy, fz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
    if (!within()) return false;
    const ref = read(cell.x + fx, cell.y + fy, cell.z + fz);
    if (!ref.solid || isAscentFluid(ref.name)) continue;
    guard();
    try {
      await bot.equip?.(item, "hand");
      await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
      await bot.placeBlock(ref.block, new Vec3(-fx, -fy, -fz));
      if (!isAscentFluid(read(cell.x, cell.y, cell.z).name)) return true;
    } catch {
      /* try the next solid face */
    }
  }
  return false;
}
export function ascentToolLeft(it) { const max = Number(it?.maxDurability) || 131; return it?.durabilityUsed != null ? max - Number(it.durabilityUsed) : Number(it?.durability ?? max); }
export function ascentHasStonePick(bot) { return inventoryItems(bot).some((it) => normalizeName(it?.name) === "stone_pickaxe" && ascentToolLeft(it) > 0); }
export function ascentAquiferBlocked(state, x, y, z, now = Date.now()) { const es = [state?.memory?.ironTunnel?._aquiferEscalate, state?.memory?._aquiferEscalate]; return es.some((e) => { if (!e || !e.center || !(Number(e.until) > now)) return false; const r = Number(e.radius) || 0; const limit = Number.isFinite(Number(e.escapeY)) ? Number(e.escapeY) : Number(e.center.y) + 10; return r > 0 && Math.hypot(x - Number(e.center.x), z - Number(e.center.z)) <= r && y < limit; }); }
export function ascentDryColumn(read, x, y, z) { for (let dy = 2; dy <= 12; dy += 1) { const c = read(x, y + dy, z); if (!c.name || isAscentFluid(c.name) || ascentWaterlogged(c.block) || ascentClass(c.name) === "falling") return false; } return true; }
export function ascentDryDownHazard(read, x, y, z) {
  const cells = [read(x, y, z), read(x, y + 1, z), read(x, y - 1, z), read(x, y + 2, z), read(x + 1, y, z), read(x - 1, y, z), read(x, y, z + 1), read(x, y, z - 1)];
  if (!cells.every((c) => c.name)) return "void";
  if (cells.some((c) => isAscentFluid(c.name) || ascentWaterlogged(c.block))) return "water";
  if (cells.some((c) => ascentClass(c.name) === "hard" || ascentClass(c.name) === "falling")) return "banned";
  return cells[2].solid ? null : "void";
}
export function ascentDryStandCell(bot, read, x, y, z) { const foot = read(x, y, z), head = read(x, y + 1, z), floor = read(x, y - 1, z); if (!foot.name || !head.name || !floor.name) return false; if (isAscentFluid(foot.name) || isAscentFluid(head.name) || isAscentFluid(floor.name)) return false; if (ascentWaterlogged(foot.block) || ascentWaterlogged(head.block) || ascentWaterlogged(floor.block)) return false; if (foot.solid || head.solid || !floor.solid) return false; return surfaceStandable(bot, x, y, z); }
export function ascentBotInWater(bot, read, feet) { if (!feet) return true; if (bot?.entity?.isInWater === true || Number(bot?.entity?.waterDepth) > 0) return true; const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z); const foot = read(fx, fy, fz), head = read(fx, fy + 1, fz); if (!foot.name || !head.name) return false; return isAscentFluid(foot.name) || isAscentFluid(head.name) || ascentWaterlogged(foot.block) || ascentWaterlogged(head.block); }
export function ascentWaterRoofAhead(read, fx, fy, fz) { const wet = (x, y, z) => { const c = read(x, y, z); return !!c.name && (isAscentFluid(c.name) || ascentWaterlogged(c.block)); }; const cols = [[fx, fz], ...ASCENT_DIRS.map(([dx, dz]) => [fx + dx, fz + dz])]; const top = Math.max(WATER_CEILING_BAND[1], fy + 4); for (const [x, z] of cols) { for (let y = fy + 1; y <= top; y += 1) if (wet(x, y, z)) return true; for (let y = fy + 2; y <= fy + 4; y += 1) for (const [dx, dy, dz] of ASCENT_SIX_DIRS) if (wet(x + dx, y + dy, z + dz)) return true; } return false; }
export async function swimUpOpenWater(bot, ctx, feet, guard, within) {
  const read = ascentRead(bot);
  const head = read(feet.x, feet.y + 1, feet.z);
  if (!isAscentFluid(head.name)) return { rise: 0, message: "head is not in water" };
  const route = waterRouteAbove(read, feet, 16, 14);
  if (!route || route.water < 1) return { rise: 0, message: "no sky-open water column" };
  if (Number(bot?.oxygenLevel ?? 20) <= 4) return { rise: 0, message: "not enough air for the water column" };
  guard();
  try {
    bot.setControlState?.("jump", true);
    await sleep(1800);
  } finally {
    try { bot.setControlState?.("jump", false); } catch { /* controls may be absent in a mock */ }
  }
  const after = posOf(bot?.entity?.position);
  const rise = after ? Math.max(0, Math.floor(after.y) - Math.floor(feet.y)) : 0;
  return { rise, message: rise > 0 ? `swam ${rise}m up the open water column` : "swim-up refused" };
}
export async function hopSideways(bot, ctx, feet, guard, within, dir, budget = null) {
  const read = ascentRead(bot);
  for (let turn = 0; turn < 8; turn += 1) {
    const d = (dir + turn) % 4;
    const [dx, dz] = ASCENT_DIRS[d];
    for (const distance of [8, 12]) {
      if (!within()) return { moved: 0, message: "hop budget spent" };
      const cx = Math.floor(feet.x) + dx * distance;
      const cz = Math.floor(feet.z) + dz * distance;
      const foot = read(cx, feet.y, cz);
      const head = read(cx, feet.y + 1, cz);
      const floor = read(cx, feet.y - 1, cz);
      if (ascentClass(foot.name) === "hard" || ascentClass(head.name) === "hard") continue;
      if (isAscentFluid(foot.name) || isAscentFluid(head.name)) continue;
      if (foot.solid || head.solid) continue;
      if (!floor.solid || ascentClass(floor.name) === "hard") continue;
      if (ascentAquiferBlocked(ctx.state, cx, feet.y, cz) || ascentAquiferBlocked(ctx.state, cx, feet.y + 1, cz)) continue;
      if (!spendGotoBudget(budget)) return { moved: 0, message: "hop goto budget spent" };
      guard();
      await withoutPathDigging(bot, () => runAction(bot, ctx, {
        type: "goto", x: cx + 0.5, y: feet.y, z: cz + 0.5, range: 2, timeoutMs: 6000,
      }));
      const after = posOf(bot?.entity?.position);
      const moved = after ? Math.hypot(after.x - feet.x, after.z - feet.z) : 0;
      if (moved >= 2) {
        noteAscentVisited(ctx.state, after.x, after.y, after.z);
        return { moved, message: `repositioned ${Math.round(moved)}m off the ascent dead-end` };
      }
    }
  }
  return { moved: 0, message: "no lateral retreat" };
}
// m2j9: classify a cell for the ascent escape. Water/lava/gravity/void/banned
// are the five reasons the old ladder collapsed into "no lateral retreat".
export function ascentHazardClass(name) {
  const n = String(name || "").replace(/^minecraft:/, "");
  if (!n) return "void";
  if (isAscentFluid(n)) return /lava/.test(n) ? "lava" : "water";
  if (ascentClass(n) === "falling") return "gravity";
  if (ascentClass(n) === "hard") return "banned";
  return null;
}
// A 1x2 body is tunnelable only while every one of the six neighbours of both
// cells is loaded and dry, the floor is solid and the cell above the head is
// neither fluid nor a gravity block. This is the guard the bare canDig=false
// hop never had: it is what keeps the new shaft from breaking into the aquifer
// that capped the old one.
export function ascentBodyHazard(read, x, y, z, hasPick = true, opts = {}) {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  const foot = read(bx, by, bz);
  const head = read(bx, by + 1, bz);
  const floor = read(bx, by - 1, bz);
  const lid = read(bx, by + 2, bz);
  if (!foot.name || !head.name || !floor.name || !lid.name) return "void";
  if ([foot, head, lid, floor].some((cell) => ascentWaterlogged(cell.block))) return "water";
  const body = ascentHazardClass(foot.name) || ascentHazardClass(head.name);
  if (body) return body;
  const ceiling = ascentHazardClass(lid.name);
  if (ceiling) return ceiling;
  // A tunnel body stands on the cell below it; a step-back down an already-dug
  // 1x2 shaft may have an open cell below (the stair itself). Only the tunnel
  // caller requires the solid floor.
  if (!opts.allowAirFloor && !floor.solid) return "void";
  if (ascentClass(floor.name) === "hard") return "banned";
  if (!hasPick && (ascentDigNeedsPick(foot.name) || ascentDigNeedsPick(head.name))) return "pick";
  for (const [cx, cy, cz] of [[bx, by, bz], [bx, by + 1, bz]]) {
    for (const [dx, dy, dz] of ASCENT_SIX_DIRS) {
      const neighbor = read(cx + dx, cy + dy, cz + dz);
      if (!neighbor.name) return "void"; if (ascentWaterlogged(neighbor.block)) return "water";
      const hazard = ascentHazardClass(neighbor.name);
      if (hazard === "water" || hazard === "lava" || hazard === "banned") return hazard;
      if (dy !== -1 && hazard === "gravity") return hazard;
    }
  }
  return null;
}
export function planAscentTunnel(read, start, dir, opts = {}) {
  const hasPick = opts.hasPick !== false;
  const minLen = Number.isFinite(Number(opts.minLen)) ? Number(opts.minLen) : ASCENT_TUNNEL_MIN;
  const maxLen = Number.isFinite(Number(opts.maxLen)) ? Number(opts.maxLen) : ASCENT_TUNNEL_MAX;
  const [dx, dz] = ASCENT_DIRS[((dir % 4) + 4) % 4];
  const x0 = Math.floor(start.x);
  const y = Math.floor(start.y);
  const z0 = Math.floor(start.z);
  const cells = [];
  for (let i = 1; i <= maxLen; i += 1) {
    const x = x0 + dx * i;
    const z = z0 + dz * i;
    if (ascentBodyHazard(read, x, y, z, hasPick)) break;
    cells.push({ x, y, z });
  }
  return cells.length >= minLen ? cells : null;
}
// Read one loaded surface sample inside the y=58..85 band: a sky-light exit
// whose top block is dry solid ground is a good landing; a water top is a
// bay/lake sample that must be penalised. Unloaded columns return null.
export function ascentTrajectorySample(read, x, z) {
  let last = null;
  for (let y = ASCENT_TRAJECTORY_MIN_Y; y <= ASCENT_TRAJECTORY_MAX_Y + 1; y += 1) {
    const cell = read(x, y, z);
    if (!cell.name) return null;
    if (!AIR_RE.test(cell.name)) {
      last = { y, name: cell.name };
      continue;
    }
    const light = Number(cell.block?.skyLight);
    if (!Number.isFinite(light) || light < 15) continue;
    if (!last || last.y < ASCENT_TRAJECTORY_MIN_Y - 1 || last.y > ASCENT_TRAJECTORY_MAX_Y) return null;
    const wet = isAscentFluid(last.name) || ascentClass(last.name) === "hard";
    const falling = ascentClass(last.name) === "falling";
    return { x, z, surfaceY: last.y, top: last.y + 1, wet: wet || falling };
  }
  return null;
}

// Score all four ascent vectors over the full 8..40m trajectory instead of a
// single point: a bearing under the bay water is heavily penalised and a dry
// open-sky bank wins. Ties keep the historical east/south/west/north order.
export function chooseAscentTrajectoryDir(read, start, anchor = null) {
  if (!start) return null;
  const sx = Math.floor(Number(start.x));
  const sz = Math.floor(Number(start.z));
  let ax = 0, az = 0, anchorFar = false;
  if (anchor && Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.z))) {
    const ax0 = Number(anchor.x) - sx, az0 = Number(anchor.z) - sz, span = Math.hypot(ax0, az0);
    if (span > 45) { anchorFar = true; ax = ax0 / span; az = az0 / span; }
  }
  let best = null;
  for (let d = 0; d < 4; d += 1) {
    const [dx, dz] = ASCENT_DIRS[d];
    let dry = 0;
    let wet = 0;
    let nearestDry = null;
    for (const distance of ASCENT_TRAJECTORY_DISTANCES) {
      const sample = ascentTrajectorySample(read, sx + dx * distance, sz + dz * distance);
      if (!sample) continue;
      if (sample.wet) {
        wet += 1;
      } else {
        dry += 1;
        if (nearestDry == null) nearestDry = distance;
      }
    }
    if (!dry && !wet) continue;
    // A bearing whose whole loaded trajectory sits under water has no dry
    // landing (-100). Otherwise the nearest dry open-sky surface wins and
    // every water sample on the way is a heavy penalty.
    const score = (nearestDry != null ? -nearestDry : -100) - wet * 8;
    const anchorBonus = anchorFar && dry > 0 && wet === 0 ? Math.max(0, dx * ax + dz * az) * 12 : 0;
    const candidate = { dir: d, score: score + anchorBonus, dry, wet, nearestDry };
    if (!best || candidate.score > best.score) best = candidate;
  }
  return best;
}

// The top of a loaded column is a dry sky exit when the first sky-lit air cell
// has a solid non-fluid top with no falling block. This is a read-only look at
// the already loaded chunks; it never assumes a fixed seed or shore.
export function ascentDrySkyColumn(read, x, z, fromY) {
  let lastSolid = null;
  const top = Math.floor(fromY) + 96;
  for (let y = Math.floor(fromY) + 1; y <= top; y += 1) {
    const cell = read(x, y, z);
    if (!cell.name) return null;
    if (!AIR_RE.test(cell.name)) {
      lastSolid = { y, name: cell.name };
      continue;
    }
    const light = Number(cell.block?.skyLight);
    if (!Number.isFinite(light) || light < 15) continue;
    if (!lastSolid) return null;
    if (isAscentFluid(lastSolid.name) || ascentClass(lastSolid.name) === "falling") return null;
    if (ascentClass(lastSolid.name) === "hard") return null;
    if (lastSolid.y < ASCENT_TRAJECTORY_MIN_Y - 1 || lastSolid.y > ASCENT_TRAJECTORY_MAX_Y) return null;
    return { x, z, y: lastSolid.y + 1, surface: lastSolid.y, surfaceY: lastSolid.y };
  }
  return null;
}
export function scanAscentDryEdge(read, start) {
  const sx = Math.floor(start.x);
  const sz = Math.floor(start.z);
  const sy = Math.floor(start.y);
  // Four cardinal exit points first (the cheap direction test), then the
  // nearest loaded dry edge ring by ring so a diagonal shore still wins.
  for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    for (const distance of [12, 16, 20, 24]) {
      const col = ascentDrySkyColumn(read, sx + dx * distance, sz + dz * distance, sy);
      if (col) return { ...col, dist: distance, dx: dx * distance, dz: dz * distance };
    }
  }
  for (let r = 2; r <= ASCENT_TUNNEL_RADIUS; r += 1) {
    const step = r <= 10 ? 1 : 2;
    for (let dx = -r; dx <= r; dx += step) {
      for (let dz = -r; dz <= r; dz += step) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const col = ascentDrySkyColumn(read, sx + dx, sz + dz, sy);
        if (col) return { ...col, dist: Math.hypot(dx, dz), dx, dz };
      }
    }
  }
  return null;
}
export function nearestAscentDryEdge(read, feet, state) {
  const now = Date.now();
  const fx = Math.floor(feet.x);
  const fz = Math.floor(feet.z);
  const cached = state?._portalAscentDryEdge;
  if (cached && now - Number(cached.at) < 20000 && Math.hypot(Number(cached.x) - fx, Number(cached.z) - fz) <= 8) {
    return cached.target ? { ...cached.target } : null;
  }
  const target = scanAscentDryEdge(read, feet);
  if (state && typeof state === "object") state._portalAscentDryEdge = { at: now, x: fx, z: fz, target: target || null };
  return target;
}
export function ascentDirToward(feet, edge) {
  if (!edge) return null;
  const dx = Number(edge.x) - Math.floor(feet.x);
  const dz = Number(edge.z) - Math.floor(feet.z);
  if (Math.abs(dx) >= Math.abs(dz) && dx !== 0) return dx > 0 ? 0 : 2;
  if (dz !== 0) return dz > 0 ? 1 : 3;
  return null;
}
export function ascentTunnelBanned(state, x, z, dir) {
  const mem = ascentMemory(state);
  const now = Date.now();
  mem.tunnelBans = (mem.tunnelBans || []).filter((ban) => Number(ban?.until) > now);
  return mem.tunnelBans.some((ban) => Number(ban?.dir) === dir && Math.hypot(Number(ban.x) - x, Number(ban.z) - z) <= 6);
}
export function noteAscentTunnelBan(state, x, z, dir) {
  if (!state || typeof state !== "object") return;
  const mem = ascentMemory(state);
  mem.tunnelBans = (mem.tunnelBans || []).filter((ban) => Number(ban?.until) > Date.now()).slice(-31);
  mem.tunnelBans.push({ x: Math.floor(x), z: Math.floor(z), dir: ((Number(dir) % 4) + 4) % 4, until: Date.now() + ASCENT_TUNNEL_BAN_MS });
}
export function chooseAscentTunnel(read, start, state, opts = {}) {
  const hasPick = opts.hasPick !== false;
  const minLen = Number.isFinite(Number(opts.minLen)) ? Math.max(1, Math.floor(Number(opts.minLen))) : ASCENT_TUNNEL_MIN;
  const edge = nearestAscentDryEdge(read, start, state);
  const trajectory = chooseAscentTrajectoryDir(read, start, state?._lastSurfaceAnchor);
  const order = [];
  const primary = ascentDirToward(start, edge);
  if (primary != null) {
    order.push(primary);
    if (trajectory && trajectory.dir !== primary && trajectory.nearestDry != null) order.push(trajectory.dir);
    const [pdx] = ASCENT_DIRS[primary];
    const secondary = pdx !== 0
      ? (Number(edge.z) >= Math.floor(start.z) ? 1 : 3)
      : (Number(edge.x) >= Math.floor(start.x) ? 0 : 2);
    order.push(secondary);
  } else if (trajectory && trajectory.nearestDry != null) {
    order.push(trajectory.dir);
  }
  const dir = Number.isInteger(opts.dir) ? opts.dir : 0;
  for (let turn = 0; turn < 4; turn += 1) order.push((dir + turn) % 4);
  const seen = new Set();
  for (const d of order) {
    if (seen.has(d)) continue;
    seen.add(d);
    if (ascentTunnelBanned(state, Math.floor(start.x), Math.floor(start.z), d)) continue;
    // Stop at the loaded dry edge when it lies on this axis; otherwise the
    // requested minimum cut is enough to clear a cap and lets the stair resume.
    let maxLen = minLen;
    if (edge && d === primary) {
      const delta = d === 0 || d === 2
        ? Number(edge.x) - Math.floor(start.x)
        : Number(edge.z) - Math.floor(start.z);
      maxLen = Math.min(ASCENT_TUNNEL_MAX, Math.max(minLen, Math.ceil(Math.abs(delta))));
    }
    const cells = planAscentTunnel(read, start, d, { hasPick, minLen, maxLen });
    if (cells) return { dir: d, cells, edge };
  }
  return null;
}
export function ascentColumnBackOpen(read, x, y, z, targetY) {
  for (let cy = Math.floor(y) - 1; cy >= targetY; cy -= 1) {
    const foot = read(x, cy, z);
    const head = read(x, cy + 1, z);
    if (!foot.name || !head.name) return false;
    // The step-back walks the cell the bot already stood in: both cells must
    // be open air, not diggable rock. Solid stone below is not a shaft.
    if (!AIR_RE.test(foot.name) || !AIR_RE.test(head.name)) return false;
    if (isAscentFluid(foot.name) || isAscentFluid(head.name)) return false;
    if (ascentClass(foot.name) === "hard" || ascentClass(head.name) === "hard") return false;
  }
  return true;
}
export function ascentBodyOpen(read, x, y, z) {
  const foot = read(x, y, z);
  const head = read(x, y + 1, z);
  return AIR_RE.test(foot.name) && AIR_RE.test(head.name);
}
export function ascentStepBackCandidates(read, feet, state, hasPick) {
  const fx = Math.floor(feet.x);
  const fy = Math.floor(feet.y);
  const fz = Math.floor(feet.z);
  const out = [];
  for (let dy = ASCENT_STEPBACK_MIN; dy <= ASCENT_STEPBACK_MAX; dy += 1) {
    const y = fy - dy;
    if (ascentBodyOpen(read, fx, y, fz) && !ascentBodyHazard(read, fx, y, fz, hasPick, { allowAirFloor: true }) && ascentColumnBackOpen(read, fx, fy, fz, y)) {
      out.push({ x: fx, y, z: fz, dy, dist: 0 });
    }
    const visited = state?._portalAscentVisited;
    if (visited && typeof visited === "object") {
      for (const key of Object.keys(visited)) {
        const [vx, vy, vz] = key.split(",").map(Number);
        if (![vx, vy, vz].every(Number.isFinite) || vy !== y) continue;
        if (vx === fx && vz === fz) continue;
        if (Math.abs(vx - fx) > 6 || Math.abs(vz - fz) > 6) continue;
        if (!ascentBodyOpen(read, vx, y, vz)) continue;
        if (ascentBodyHazard(read, vx, y, vz, hasPick, { allowAirFloor: true })) continue;
        out.push({ x: vx, y, z: vz, dy, dist: Math.hypot(vx - fx, vz - fz) });
      }
    }
    // m2j11: the staircase trail survives clearAscentVisitedNear, so a wet top
    // can always step back onto its own dry ladder 4..8 blocks below the cap.
    const ladder = state?._portalAscentMemory?.ladderCells;
    if (Array.isArray(ladder)) {
      for (const point of ladder) {
        const vx = Math.floor(Number(point?.x));
        const vy = Math.floor(Number(point?.y));
        const vz = Math.floor(Number(point?.z));
        if (![vx, vy, vz].every(Number.isFinite) || vy !== y) continue;
        if (Math.abs(vx - fx) > 8 || Math.abs(vz - fz) > 8) continue;
        if (!ascentBodyOpen(read, vx, y, vz)) continue;
        if (ascentBodyHazard(read, vx, y, vz, hasPick, { allowAirFloor: true })) continue;
        out.push({ x: vx, y, z: vz, dy, dist: Math.hypot(vx - fx, vz - fz) });
      }
    }
  }
  out.sort((a, b) => a.dy - b.dy || a.dist - b.dist);
  return out;
}
export function ascentBlockersText(counts) {
  return Object.entries(counts || {})
    .filter(([, value]) => Number(value) > 0)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
}
// The maneuver ladder the old "no lateral retreat" skipped: pick a dry level
// 2-6 blocks back in the dug shaft (below the cap), cut a guarded 1x2 tunnel
// 8-16 blocks toward the loaded dry edge, and restart the shaft at the new
// column. A tunnel that hits water/gravel bans its direction and the next beat
// takes a different orthogonal course.
// Walk one already-open cell toward the verified exit column. This never digs:
// the column plan owns the vertical cut, the staircase owns new terrain.
