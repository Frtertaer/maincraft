import { Vec3 } from "vec3";
import { executeAction as liveExecuteAction, isLavaSource } from "../../actions.js";

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const STONE_SCAFFOLD_RE = /^(cobblestone|cobbled_deepslate|blackstone|stone|deepslate|andesite|diorite|granite|tuff)$/;
const WOOD_SCAFFOLD_RE = /^(.*_planks|.*_log|.*_wood|.*_stem|.*_hyphae)$/;
export const MOLD_SCAFFOLD_BLOCKS = Object.freeze([
  "cobblestone",
  "cobbled_deepslate",
  "stone",
  "andesite",
  "diorite",
  "granite",
  "dirt",
  "netherrack",
]);
const MOLD_SCAFFOLD_SET = new Set(MOLD_SCAFFOLD_BLOCKS);

export const LAVA_SCOOP_REACH = 5;
export const LAVA_LAKE_MIN_SOURCES = 10;
export const LAVA_CLUSTER_RADIUS = 6;
const SHORE_SEARCH_RADIUS = 4;
const MAX_CLUSTER_PROBES = 10;

function normalizeName(name) {
  return String(name || "").replace(/^minecraft:/, "");
}
function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) } : null;
}
function blockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null;
  } catch {
    return null;
  }
}
function dist(a, b) {
  if (!a || !b) return Infinity;
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}
function cellKey(p) {
  return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}
function hotOrFluid(block) {
  const name = normalizeName(block?.name);
  return FLUID_RE.test(name) || HOT_RE.test(name);
}

export function surfaceStandable(bot, x, y, z) {
  const foot = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  const floor = blockAt(bot, x, y - 1, z);
  if (!foot || !head || !floor) return false;
  if (foot.boundingBox === "block" || FLUID_RE.test(normalizeName(foot.name)) || HOT_RE.test(normalizeName(foot.name))) return false;
  if (head.boundingBox === "block" || FLUID_RE.test(normalizeName(head.name)) || HOT_RE.test(normalizeName(head.name))) return false;
  if (floor.boundingBox !== "block" || FLUID_RE.test(normalizeName(floor.name)) || HOT_RE.test(normalizeName(floor.name))) return false;
  return true;
}

// A scouted surface cell must not sit on a lip: at least two of the four
// neighbouring columns need solid, dry ground within a two-block step down.
export function surfaceCliffFree(bot, x, y, z) {
  let supported = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    let ok = false;
    for (let drop = 1; drop <= 3; drop += 1) {
      const b = blockAt(bot, x + dx, y - drop, z + dz);
      if (!b) return false;
      if (b.boundingBox === "block" && !hotOrFluid(b)) {
        ok = true;
        break;
      }
      if (hotOrFluid(b)) break;
    }
    if (ok) supported += 1;
  }
  return supported >= 2;
}

function liquidAdjacent(bot, x, y, z) {
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dz = -1; dz <= 1; dz += 1) {
      if (!dx && !dz) continue;
      for (const dy of [0, 1]) {
        const b = blockAt(bot, x + dx, y + dy, z + dz);
        if (!b) return true;
        if (hotOrFluid(b)) return true;
      }
    }
  }
  return false;
}

// Project a horizontal scout target onto the real surface column. The arena
// cave at y=49 has no sky and a lake sheet far above it, so a target stamped
// at the cave's y only drills at rock. Scan the loaded column downwards and
// accept the highest dry standable cell.
export function projectSurfaceStand(bot, x, z, hintY) {
  const hint = Number.isFinite(Number(hintY)) ? Math.floor(Number(hintY)) : 64;
  const top = Math.min(180, Math.max(96, hint + 48));
  const bottom = Math.max(-32, hint - 32);
  for (let y = top; y >= bottom; y -= 1) {
    const b = blockAt(bot, x, y, z);
    if (!b) return null;
    if (b.boundingBox !== "block" || hotOrFluid(b)) continue;
    const foot = blockAt(bot, x, y + 1, z);
    const head = blockAt(bot, x, y + 2, z);
    if (!foot || !head) return null;
    if (foot.boundingBox === "block" || head.boundingBox === "block") continue;
    if (hotOrFluid(foot) || hotOrFluid(head)) continue;
    return y + 1;
  }
  return null;
}

export function safeSurfaceScoutCell(bot, x, y, z) {
  return surfaceStandable(bot, x, y, z) && surfaceCliffFree(bot, x, y, z) && !liquidAdjacent(bot, x, y, z);
}

// A bucket click reaches ~4.5m from the eye; the frame may stand one block
// off the lip, so the source count must be measured from the actual dry shore
// stance, not from the lake centre.
function sourceVisibleFromShore(bot, shore, source) {
  const from = { x: shore.x + 0.5, y: shore.y + 1.62, z: shore.z + 0.5 };
  const to = { x: source.x + 0.5, y: source.y + 0.5, z: source.z + 0.5 };
  const roof = blockAt(bot, Math.floor(source.x), Math.floor(source.y) + 1, Math.floor(source.z));
  if (roof && roof.boundingBox === "block") return false;
  const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
  const steps = Math.max(2, Math.ceil(length * 2));
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const y = from.y + (to.y - from.y) * t;
    // The lava body and the ground at its own level never block a top-face
    // bucket click; only rock above the lake does.
    if (y <= source.y + 0.55) continue;
    const b = blockAt(bot, from.x + (to.x - from.x) * t, y, from.z + (to.z - from.z) * t);
    if (!b) return false;
    if (b.boundingBox === "block") return false;
  }
  return true;
}

function shoreCandidatesAround(bot, sources) {
  const seen = new Set();
  const out = [];
  for (const source of sources) {
    for (let dx = -SHORE_SEARCH_RADIUS; dx <= SHORE_SEARCH_RADIUS; dx += 1) {
      for (let dz = -SHORE_SEARCH_RADIUS; dz <= SHORE_SEARCH_RADIUS; dz += 1) {
        if (Math.hypot(dx, dz) > SHORE_SEARCH_RADIUS) continue;
        for (const dy of [1, 0, 2, -1]) {
          const cell = { x: source.x + dx, y: source.y + dy, z: source.z + dz };
          const key = cellKey(cell);
          if (seen.has(key)) continue;
          seen.add(key);
          if (!surfaceStandable(bot, cell.x, cell.y, cell.z)) continue;
          if (!surfaceCliffFree(bot, cell.x, cell.y, cell.z)) continue;
          out.push({ ...cell, d: Math.hypot(dx, dz) + Math.abs(dy) });
        }
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

function shoreSkyOpen(bot, s) { for (let y = s.y + 2; y <= s.y + 50; y += 1) { const b = blockAt(bot, s.x, y, s.z); if (!b) return false; const n = normalizeName(b.name); if (FLUID_RE.test(n)) return false; if (/^(air|cave_air|void_air)$/.test(n)) { if (Number(b.skyLight) >= 15) return true; continue; } if (/_leaves$/.test(n)) continue; return false; } return false; }
function assessShore(bot, sources, me, minSources = 0) {
  const shores = shoreCandidatesAround(bot, sources);
  let best = null, open = null;
  for (const shore of shores.slice(0, 160)) {
    let accessible = 0;
    for (const source of sources) {
      const d = Math.hypot(
        source.x + 0.5 - (shore.x + 0.5),
        source.y + 0.5 - (shore.y + 1.62),
        source.z + 0.5 - (shore.z + 0.5)
      );
      if (d > LAVA_SCOOP_REACH) continue;
      if (!sourceVisibleFromShore(bot, shore, source)) continue;
      accessible += 1;
    }
    const score = accessible * 100 - dist(me, shore);
    if (!best || score > best.score) best = { ...shore, accessible, score };
    const sky = shoreSkyOpen(bot, shore);
    if (sky && accessible >= minSources && (!open || score > open.score)) open = { ...shore, accessible, score };
    if (accessible >= sources.length && (sky || open)) break;
  }
  return open || best;
}

/**
 * Capacity is not availability: a 30-source lake behind rock or without a dry
 * stance cannot be scooped. Return clusters ranked by the number of sources
 * visible from one safe shore, then by capacity, then distance.
 */
export function findAccessibleLavaPools(bot, { maxDistance = 48, minSources = LAVA_LAKE_MIN_SOURCES } = {}) {
  if (typeof bot?.findBlocks !== "function") return [];
  let hits = [];
  try {
    hits = bot.findBlocks({ matching: (b) => b && isLavaSource(b), maxDistance, count: 64 }) || [];
  } catch {
    return [];
  }
  const positions = [];
  const seen = new Set();
  for (const hit of hits) {
    const p = posOf(hit);
    if (!p) continue;
    const key = cellKey(p);
    if (seen.has(key)) continue;
    seen.add(key);
    positions.push(p);
  }
  if (!positions.length) return [];
  const me = posOf(bot?.entity?.position);
  const clusters = [];
  const clusterSeen = new Set();
  for (const p of positions) {
    const key = `${Math.round(p.x / 8)},${Math.round(p.z / 8)}`;
    if (clusterSeen.has(key)) continue;
    clusterSeen.add(key);
    const sources = positions.filter((q) => dist(p, q) <= LAVA_CLUSTER_RADIUS);
    if (sources.length < minSources) continue;
    clusters.push({
      key,
      pos: p,
      count: sources.length,
      sources,
      distance: dist(me, p),
    });
  }
  clusters.sort((a, b) => b.count - a.count || a.distance - b.distance);
  const pools = [];
  for (const cluster of clusters.slice(0, MAX_CLUSTER_PROBES)) {
    const shore = assessShore(bot, cluster.sources, me, minSources);
    if (!shore || shore.accessible < minSources) continue;
    pools.push({
      key: cluster.key,
      pos: cluster.pos,
      count: cluster.count,
      accessible: shore.accessible,
      shore: { x: shore.x, y: shore.y, z: shore.z },
      sources: cluster.sources,
    });
  }
  pools.sort((a, b) => b.accessible - a.accessible || b.count - a.count || dist(me, a.shore) - dist(me, b.shore));
  return pools;
}

export function remainingMoldCasts(mold) {
  if (!mold || !Array.isArray(mold.steps)) return LAVA_LAKE_MIN_SOURCES;
  const start = Math.max(0, Number(mold.i) || 0);
  let remaining = 0;
  for (let i = start; i < mold.steps.length; i += 1) {
    if (mold.steps[i]?.t === "cast") remaining += 1;
  }
  return remaining;
}

export const MOLD_INTERIOR_UV = [
  [1, 1],
  [2, 1],
  [1, 2],
  [2, 2],
  [1, 3],
  [2, 3],
];
export const MOLD_RING_UV = [
  [1, 0],
  [2, 0],
  [0, 1],
  [3, 1],
  [0, 2],
  [3, 2],
  [0, 3],
  [3, 3],
  [1, 4],
  [2, 4],
];
const POUR_SET = new Set(MOLD_RING_UV.map(([u, v]) => `${u},${v}`));
const INTERIOR_SET = new Set(MOLD_INTERIOR_UV.map(([u, v]) => `${u},${v}`));
const WATER_CHANNEL = new Set([...POUR_SET, ...INTERIOR_SET]);
const MOLD_POUR_CLEAR_RE = /^(cobblestone|stone|dirt|andesite|diorite|granite|grass_block)$/;
function moldFrameUV(geom, cell) {
  const dx = Math.floor(cell?.x) - geom?.ox, dy = Math.floor(cell?.y) - geom?.oy, dz = Math.floor(cell?.z) - geom?.oz;
  if (!geom || !cell || ![dx, dy, dz].every(Number.isFinite)) return null;
  return geom.axis === "z" ? { u: dz, v: dy, w: dx * geom.front } : { u: dx, v: dy, w: dz * geom.front };
}
function moldProtectedAuxCell(geom, cell) {
  const uv = moldFrameUV(geom, cell);
  return !!uv && uv.w === 0 && WATER_CHANNEL.has(`${uv.u},${uv.v}`);
}

export function moldGeometry(mold) {
  const ox = Math.floor(Number(mold?.ox));
  const oy = Math.floor(Number(mold?.oy));
  const oz = Math.floor(Number(mold?.oz));
  if (![ox, oy, oz].every(Number.isFinite)) return null;
  return {
    ox,
    oy,
    oz,
    axis: mold?.axis === "z" ? "z" : "x",
    front: Number(mold?.front) === -1 ? -1 : 1,
  };
}

// u runs along the frame width, v is the height above oy, w is the frame normal:
// w=0 is the obsidian plane, w=-1 the poured back wall, w=+1 the empty safety
// corridor and w=+2 the one-block stair that keeps the body off the lava.
export function moldCellAt(geom, u, v, w) {
  if (!geom) return null;
  const uu = Math.floor(Number(u));
  const vv = Math.floor(Number(v));
  const ww = Math.floor(Number(w));
  if (![uu, vv, ww].every(Number.isFinite)) return null;
  if (geom.axis === "z") {
    return { x: geom.ox + geom.front * ww, y: geom.oy + vv, z: geom.oz + uu };
  }
  return { x: geom.ox + uu, y: geom.oy + vv, z: geom.oz + geom.front * ww };
}

// The stair height under column u: 1, 2, 3, 3 for u = 0..3. The eye of a body
// standing on it is always above the block being placed / poured.
export function moldStairHeight(u) {
  return u <= 0 ? 1 : u === 1 ? 2 : 3;
}

// A portal that reports success must exist inside the mold's own 4x5 frame,
// not in some other 24m frame the bot happened to see. All six interior cells
// must be nether_portal blocks with the frame's own axis: a single block or a
// portal turned 90 degrees is a different portal and never verifies.
export function moldPortalInsideFrame(bot, mold) {
  const geom = moldGeometry(mold);
  if (!geom) return false;
  let complete = true;
  for (const [u, v] of MOLD_INTERIOR_UV) {
    const p = moldCellAt(geom, u, v, 0);
    const b = p ? blockAt(bot, p.x, p.y, p.z) : null;
    if (normalizeName(b?.name) !== "nether_portal") {
      complete = false;
      break;
    }
    let props = null;
    try {
      props = typeof b.getProperties === "function" ? b.getProperties() : b.stateProperties || null;
    } catch {
      props = null;
    }
    const axis = props && typeof props === "object" ? props.axis : null;
    if (axis != null && axis !== geom.axis) {
      complete = false;
      break;
    }
  }
  if (complete) return true;
  // A chunk section that has not delivered the block yet is still readable
  // through the palette scan the old verifier used. It is only a fallback for
  // the same six cells, so a single portal block elsewhere cannot pass.
  try {
    const hits = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance: 24, count: 16 }) || [];
    const seen = new Set();
    for (const hit of hits) {
      const p = posOf(hit);
      if (p) seen.add(`${p.x},${p.y},${p.z}`);
    }
    for (const [u, v] of MOLD_INTERIOR_UV) {
      const p = moldCellAt(geom, u, v, 0);
      if (!p) return false;
      let live = blockAt(bot, p.x, p.y, p.z);
      if (!live && seen.has(`${p.x},${p.y},${p.z}`)) {
        live = { name: "nether_portal", stateProperties: { axis: geom.axis } };
      }
      if (normalizeName(live?.name) !== "nether_portal") return false;
      let props = null;
      try {
        props = typeof live.getProperties === "function" ? live.getProperties() : live.stateProperties || null;
      } catch {
        props = null;
      }
      const axis = props && typeof props === "object" ? props.axis : null;
      if (axis != null && axis !== geom.axis) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function scaffoldRank(name) {
  if (STONE_SCAFFOLD_RE.test(name)) return 0;
  if (WOOD_SCAFFOLD_RE.test(name)) return 2;
  return 1;
}

// The mold's scaffold chooser takes the first junk cube in inventory order.
// While stone is aboard, logs/planks must not be spent as frame corners: sort
// the inventory view stone-first for the duration of one cast. The caller owns
// the lifetime so a stage-budget timeout can restore the view immediately even
// while the cast promise is still pending.
export function installMoldScaffoldGuard(bot) {
  const inventory = bot?.inventory;
  const original = inventory?.items;
  if (typeof original !== "function") return { restore() {} };
  const patched = function itemsStoneFirst() {
    const items = original.call(inventory).slice();
    return items.sort((a, b) => scaffoldRank(normalizeName(a?.name)) - scaffoldRank(normalizeName(b?.name)));
  };
  inventory.items = patched;
  return {
    restore() {
      if (inventory.items === patched) inventory.items = original;
    },
  };
}

export async function withMoldScaffoldGuard(bot, run) {
  const guard = installMoldScaffoldGuard(bot);
  try {
    return await run();
  } finally {
    guard.restore();
  }
}

export function scoutSectorKey(target) {
  return `${target?.step ?? 0}:${target?.bearing ?? 0}:${target?.ring ?? 0}`;
}

// The mould's first two steps place the bottom corners with a junk cube, and
// placeBlock needs a solid reference face on one of the six sides. Run #4's
// corner (114,65,180) had air on all six sides with the ground two blocks
// down, so "scaffold 3,0 failed" repeated until the site was abandoned.
const MOLD_PAD_DIRS = [[2, 0], [-2, 1], [0, 2], [0, -2]];
const MOLD_PAD_CORNERS = [0, 3];
const NEIGHBOUR_FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export const MOLD_SITE_BAN_MS = 5 * 60 * 1000;
export const MOLD_SITE_BAN_RADIUS = 2;

function solidDry(block) {
  if (!block) return false;
  const name = normalizeName(block.name);
  if (FLUID_RE.test(name) || HOT_RE.test(name)) return false;
  // A support is a real collision cube, never a plant/snow/rail that merely
  // reports a non-air state. Test the shapes when the block exposes them.
  if (block.boundingBox !== "block") return false;
  if (Array.isArray(block.shapes) && block.shapes.length === 0) return false;
  return true;
}

export function moldCellIsSolid(block) {
  return solidDry(block);
}

function poolSourceKeys(pool) {
  const out = new Set();
  const sources = Array.isArray(pool?.sources) ? pool.sources : [];
  for (const source of sources) {
    const p = posOf(source);
    if (p) out.add(`${p.x},${p.y},${p.z}`);
  }
  return out;
}

function poolSourceAt(pool, x, y, z) {
  const sources = Array.isArray(pool?.sources) ? pool.sources : [];
  for (const source of sources) {
    const p = posOf(source);
    if (p && p.x === Math.floor(x) && p.y === Math.floor(y) && p.z === Math.floor(z)) return true;
  }
  return false;
}

// Lava at the lake's own level is the lake itself, even when the frozen source
// list is stale. It must never receive a scaffold block.
function lakeLavaAt(bot, pool, x, y, z, level) {
  if (poolSourceAt(pool, x, y, z)) return true;
  const b = blockAt(bot, x, y, z);
  if (!b || normalizeName(b.name) !== "lava") return false;
  const lakeLevel = Number.isFinite(Number(level)) ? Math.floor(Number(level)) : y;
  return Math.floor(y) <= lakeLevel;
}

// "solid" (step is already free), "ref" (a cube can be placed against a face;
// a fluid with a face still takes the raw placement the mould falls back to),
// "fluid" (fluid body with no face), "bare" (nothing to lean on), "unknown".
export function moldCellSupport(bot, x, y, z) {
  const b = blockAt(bot, x, y, z);
  if (!b) return "unknown";
  if (solidDry(b)) return "solid";
  for (const [dx, dy, dz] of NEIGHBOUR_FACES) {
    if (solidDry(blockAt(bot, x + dx, y + dy, z + dz))) return "ref";
  }
  return FLUID_RE.test(normalizeName(b.name)) ? "fluid" : "bare";
}

// The four wall planes moldSiteInit probes off the bot's own feet. Accepts a
// bot or a bare position so a candidate stance can be scored before walking.
export function moldPadOrigins(source) {
  const raw = source?.entity?.position || source?.position || source;
  const bx = Math.floor(Number(raw?.x));
  const by = Math.floor(Number(raw?.y));
  const bz = Math.floor(Number(raw?.z));
  if (![bx, by, bz].every(Number.isFinite)) return [];
  return MOLD_PAD_DIRS.map(([dx, dz], k) => ({ ox: bx + dx, oy: by, oz: bz + dz, k }));
}

// What must be added before the first ring cast can start. Only the bottom
// corners are planned: the top corners and the temporary doorway floors lean
// on the ring piece below them by the time their own step runs. The optional
// pool is the selected lake: a fill may never land in one of its source cells
// or in lava at the lake's own level.
export function moldPadPlan(bot, origin, pool = null) {
  const geom = moldGeometry(origin);
  if (!geom) return { ok: false, fills: [], bad: [{ why: "no origin" }] };
  const fills = [];
  const bad = [];
  const lakeLevel = Array.isArray(pool?.sources) && pool.sources.length
    ? Math.min(...pool.sources.map((s) => Math.floor(Number(s?.y))).filter(Number.isFinite))
    : null;
  for (const corner of MOLD_PAD_CORNERS) {
    const cell = moldCellAt(geom, corner, 0, 0);
    const x = cell.x;
    const y = cell.y;
    const z = cell.z;
    if (lakeLavaAt(bot, pool, x, y, z, lakeLevel)) {
      bad.push({ x, y, z, why: "corner is inside the lake source" });
      continue;
    }
    const support = moldCellSupport(bot, x, y, z);
    if (support === "solid" || support === "ref") continue;
    if (support === "unknown") {
      bad.push({ x, y, z, why: "unloaded" });
      continue;
    }
    if (support === "fluid") {
      bad.push({ x, y, z, why: "corner is fluid with no face" });
      continue;
    }
    const below = moldCellSupport(bot, x, y - 1, z);
    if (below === "ref" || below === "solid") {
      if (lakeLavaAt(bot, pool, x, y - 1, z, lakeLevel)) {
        bad.push({ x, y, z, why: "grounding fill would bury a lake source" });
        continue;
      }
      // the frame floor row is the mould's own pour plug, never a ring cell
      fills.push({ x, y: y - 1, z });
      continue;
    }
    bad.push({ x, y, z, why: `no placeable ground below (${below})` });
  }
  return { ok: bad.length === 0, fills, bad, geometry: geom };
}

export function moldSiteKey(mold) {
  const ox = Math.floor(Number(mold?.ox));
  const oy = Math.floor(Number(mold?.oy));
  const oz = Math.floor(Number(mold?.oz));
  return [ox, oy, oz].every(Number.isFinite) ? `${ox},${oy},${oz}` : null;
}

function liveMoldSiteBans(state) {
  const bans = state?._moldSiteBans && typeof state._moldSiteBans === "object" ? state._moldSiteBans : {};
  const now = Date.now();
  const out = [];
  for (const [key, until] of Object.entries(bans)) {
    if (!(Number(until) > now)) {
      delete bans[key];
      continue;
    }
    const [x, y, z] = key.split(",").map(Number);
    if (![x, y, z].every(Number.isFinite)) continue;
    out.push({ x, y, z, key });
  }
  return out;
}

// A plane the mould refused twice is dead for five minutes. The ban covers a
// two-block radius because the next site is re-derived from the feet, and a
// one-block nudge would otherwise re-pick the same broken wall.
export function moldSiteBanned(state, origin) {
  const ox = Number(origin?.ox);
  const oy = Number(origin?.oy);
  const oz = Number(origin?.oz);
  if (![ox, oy, oz].every(Number.isFinite)) return false;
  return liveMoldSiteBans(state).some(
    (site) =>
      Math.abs(site.x - Math.floor(ox)) <= MOLD_SITE_BAN_RADIUS &&
      Math.abs(site.z - Math.floor(oz)) <= MOLD_SITE_BAN_RADIUS &&
      Math.abs(site.y - Math.floor(oy)) <= 1
  );
}

export function banMoldSite(state, origin, ms = MOLD_SITE_BAN_MS) {
  const ox = Math.floor(Number(origin?.ox));
  const oy = Math.floor(Number(origin?.oy));
  const oz = Math.floor(Number(origin?.oz));
  if (![ox, oy, oz].every(Number.isFinite)) return null;
  const key = `${ox},${oy},${oz}`;
  if (state && typeof state === "object") {
    state._moldSiteBans = state._moldSiteBans && typeof state._moldSiteBans === "object" ? state._moldSiteBans : {};
    state._moldSiteBans[key] = Date.now() + Math.max(1000, Number(ms) || MOLD_SITE_BAN_MS);
  }
  return key;
}

// ---------------------------------------------------------------------------
// m2m: own stepwise mold engine. The old progression.js cast is not called
// from portal.js any more. Every pour is proven with a real world.raycast
// against the back wall, every fluid click is a lookAt + activateItem, and the
// state is written after each world/inventory change so a restart resumes.
// ---------------------------------------------------------------------------

const MOLD_AIR_RE = /^(air|cave_air|void_air)$/;
const MOLD_FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const MOLD_HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const MOLD_SOFT_RE = /^(short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|blue_orchid|allium|azure_bluet|red_tulip|orange_tulip|white_tulip|pink_tulip|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|torchflower|snow|snow_layer|.*_leaves|vine|glow_lichen|brown_mushroom|red_mushroom|sugar_cane|wheat|carrots|potatoes|beetroots|seagrass|tall_seagrass|kelp|.*_sapling|sunflower|lilac|rose_bush|peony|sweet_berry_bush|bamboo_sapling|hanging_roots|pink_petals|spore_blossom|bush|firefly_bush)$/;
const MOLD_UNBREAKABLE_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest)$/;
const MOLD_EYE_HEIGHT = 1.62;
const MOLD_FACE_BOTTOM = 0;
const MOLD_FACE_TOP = 1;
const MOLD_FACE_NORTH = 2;
const MOLD_FACE_SOUTH = 3;
const MOLD_FACE_WEST = 4;
const MOLD_FACE_EAST = 5;
export const MOLD_REACH = 4.2;
export const MOLD_SCOOP_REACH = 4.5;
const MOLD_CAST_BLOCKS = 10;
const MOLD_PICK_ORDER = ["stone_pickaxe", "wooden_pickaxe", "golden_pickaxe", "copper_pickaxe", "iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"];
// m2m2: a real shoreline is a slope, not a flat test pad. A chosen plane may be
// graded with a bounded amount of terrain work and may stand on a terrace up to
// six blocks above the lake surface.
export const MOLD_TERRACE_MAX = 6;
export const MOLD_GRADE_MAX_BLOCKS = 32;
export const MOLD_SITE_MAX_DIST = 20;
export const MOLD_NO_SITE_LIMIT = 3;
export const MOLD_POOL_BAN_MS = 5 * 60 * 1000;
// m2m3: three consecutive beats that could not move the body from the same
// spot are a dead approach, not a rest. The site is banned and the next beat
// picks a different pad instead of feeding the planner the same idle route.
export const MOLD_IDLE_ESCALATE = 3;
const MOLD_SHORE_SCOOP_REACH = 4.2;
const MOLD_SCOOP_STAND_REACH = 4.0;
const MOLD_SCOOP_VERIFY_REACH = 4.0;
const MOLD_SCOOP_BAN_MS = 120 * 1000;
const MOLD_PREP_RADIUS = 5;
const MOLD_GRADE_CLEAR_RE = /^(dirt|coarse_dirt|rooted_dirt|podzol|grass_block|stone|cobblestone|granite|diorite|andesite|.*_log|.*_wood|.*_stem|.*_hyphae)$/;
const MOLD_NATURAL_WALL_RE = /^(stone|dirt|grass_block|cobblestone|andesite|diorite|granite)$/;
const MOLD_GRAVITY_RE = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|.*_concrete_powder|anvil|chipped_anvil|damaged_anvil)$/;

function moldAir(block) {
  return !block || MOLD_AIR_RE.test(normalizeName(block.name));
}
function moldSoft(block) {
  return !!block && MOLD_SOFT_RE.test(normalizeName(block.name));
}
function moldFluid(block) {
  return !!block && MOLD_FLUID_RE.test(normalizeName(block.name));
}
function moldHot(block) {
  return !!block && MOLD_HOT_RE.test(normalizeName(block.name));
}
function moldUnbreakable(block) {
  return !!block && MOLD_UNBREAKABLE_RE.test(normalizeName(block.name));
}
function moldItems(bot) {
  try {
    return typeof bot?.inventory?.items === "function" ? bot.inventory.items() || [] : [];
  } catch {
    return [];
  }
}
function moldCount(bot, name) {
  const wanted = normalizeName(name);
  return moldItems(bot).reduce((sum, it) => sum + (normalizeName(it?.name) === wanted ? Number(it.count) || 0 : 0), 0);
}
const MOLD_TOOL_MAX = { wooden_pickaxe: 59, golden_pickaxe: 32, stone_pickaxe: 131, copper_pickaxe: 131, iron_pickaxe: 250, diamond_pickaxe: 1561, netherite_pickaxe: 2031, wooden_shovel: 59, golden_shovel: 32, stone_shovel: 131, copper_shovel: 131, iron_shovel: 250, diamond_shovel: 1561, netherite_shovel: 2031, wooden_axe: 59, golden_axe: 32, stone_axe: 131, copper_axe: 131, iron_axe: 250, diamond_axe: 1561, netherite_axe: 2031 };
function moldToolRemainingUses(item) {
  const name = normalizeName(item?.name);
  const max = Number(item?.maxDurability) > 0 ? Number(item.maxDurability) : MOLD_TOOL_MAX[name];
  if (!(max > 0)) return null;
  return max - (Number(item?.durabilityUsed ?? item?.nbt?.value?.Damage?.value ?? 0) || 0);
}
function moldBestWorkingTool(items) {
  return items
    .filter((it) => (Number(it?.count) || 0) > 0 && moldToolRemainingUses(it) > 0)
    .sort((a, b) => (moldToolRemainingUses(a) - moldToolRemainingUses(b)) || ((Number(a.slot) || 0) - (Number(b.slot) || 0)))[0] || null;
}
function moldFindItem(bot, name) {
  const wanted = normalizeName(name);
  const found = moldItems(bot).filter((it) => normalizeName(it?.name) === wanted && (Number(it.count) || 0) > 0);
  return (found.some((it) => moldToolRemainingUses(it) !== null) ? moldBestWorkingTool(found) : found[0]) || null;
}
function moldHeldName(bot) {
  return normalizeName(bot?.heldItem?.name);
}
function moldEye(bot) {
  const p = bot?.entity?.position;
  if (!p) return null;
  return new Vec3(Number(p.x), Number(p.y) + MOLD_EYE_HEIGHT, Number(p.z));
}
function moldFeet(bot) {
  const p = bot?.entity?.position;
  if (!p) return null;
  return { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)), fx: Number(p.x), fy: Number(p.y), fz: Number(p.z) };
}
function moldCenter(cell) {
  return new Vec3(Number(cell.x) + 0.5, Number(cell.y) + 0.5, Number(cell.z) + 0.5);
}
function moldCellKeyOf(p) {
  return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}
function moldOwnerCell(block) {
  const p = posOf(block);
  return p || null;
}
function moldScaffoldItem(bot) {
  for (const name of MOLD_SCAFFOLD_BLOCKS) {
    if (moldCount(bot, name) > 0) return name;
  }
  return null;
}
function moldScaffoldValid(name) {
  const wanted = normalizeName(name);
  return !!wanted && MOLD_SCAFFOLD_SET.has(wanted);
}
function moldSleep(ctx, options, ms) {
  const fn = options?.sleep || ctx?.moldSleep;
  if (typeof fn === "function") return Promise.resolve(fn(ms));
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function moldClearPlacing(bot, ctx = null) {
  const state = ctx?.state && typeof ctx.state === "object"
    ? ctx.state
    : bot?.state && typeof bot.state === "object" ? bot.state : null;
  if (state) state._moldPlacingUntil = 0;
  try {
    if (bot && typeof bot === "object") bot._moldPlacingUntil = 0;
  } catch {
    /* marker is best-effort */
  }
}
function moldMarkPlacing(bot, ctx = null, ms = 1500) {
  const until = Date.now() + Math.max(100, Number(ms) || 1500);
  const state = ctx?.state && typeof ctx.state === "object"
    ? ctx.state
    : bot?.state && typeof bot.state === "object" ? bot.state : null;
  if (state) state._moldPlacingUntil = until;
  try {
    if (bot && typeof bot === "object") bot._moldPlacingUntil = until;
  } catch {
    /* marker is best-effort */
  }
  return until;
}

// m2m6: every hand-change and placement goes through one confirmed helper. The
// expected item is always a real name, the hotbar slot is selected explicitly,
// and bot.heldItem must confirm the whitelist before anyone may click.
export async function ensureMoldItemEquipped(bot, allowedSet, preferredNames = [], extra = {}) {
  const allowed = allowedSet instanceof Set ? allowedSet : new Set((Array.isArray(allowedSet) ? allowedSet : [allowedSet]).map(normalizeName));
  const prefs = (Array.isArray(preferredNames) ? preferredNames : [preferredNames]).map(normalizeName).filter(Boolean);
  const order = [];
  for (const name of [...prefs, ...allowed]) {
    if (allowed.has(name) && !order.includes(name)) order.push(name);
  }
  const fallbackExpected = order[0] || prefs[0] || "item";
  const ctx = extra.ctx || null;
  const options = extra.options || null;
  const heldAllowed = () => {
    const name = moldHeldName(bot);
    return name && allowed.has(name) ? name : null;
  };
  moldMarkPlacing(bot, ctx, Number(extra.holdMs) || 1500);
  const already = heldAllowed();
  if (already) return { ok: true, item: already, held: already, expected: already };
  let expected = fallbackExpected;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let found = null;
    for (const name of order) {
      const item = moldFindItem(bot, name);
      if (item) {
        found = item;
        expected = name;
        break;
      }
    }
    if (!found) return { ok: false, held: moldHeldName(bot) || "empty", expected };
    const slot = Number(found.slot);
    const inHotbar = Number.isFinite(slot) && slot >= 36 && slot <= 44;
    let requested = false;
    if (inHotbar && typeof bot?.setQuickBarSlot === "function") {
      try {
        bot.setQuickBarSlot(slot - 36);
        requested = true;
      } catch {
        requested = false;
      }
    }
    if (!requested && typeof bot?.equip === "function") {
      try {
        await bot.equip(found, "hand");
        requested = true;
      } catch {
        requested = false;
      }
    }
    let held = heldAllowed();
    for (let poll = 0; !held && poll < 4; poll += 1) {
      await moldSleep(ctx, options, 40);
      held = heldAllowed();
    }
    if (held) return { ok: true, item: held, held, expected: held };
    if (attempt < 2) await moldSleep(ctx, options, 60);
  }
  return { ok: false, held: moldHeldName(bot) || "empty", expected };
}

function moldHitboxOverlapsCell(bot, cell) {
  const p = bot?.entity?.position;
  if (!p) return false;
  const half = Number(bot?.width ?? bot?.entity?.width ?? 0.6) / 2 || 0.3;
  const height = Number(bot?.height ?? bot?.entity?.height ?? 1.8) || 1.8;
  const minX = Number(p.x) - half;
  const maxX = Number(p.x) + half;
  const minY = Number(p.y);
  const maxY = Number(p.y) + height;
  const minZ = Number(p.z) - half;
  const maxZ = Number(p.z) + half;
  const tx = Math.floor(Number(cell.x));
  const ty = Math.floor(Number(cell.y));
  const tz = Math.floor(Number(cell.z));
  return maxX > tx && minX < tx + 1 && maxY > ty && minY < ty + 1 && maxZ > tz && minZ < tz + 1;
}

function moldRetreatPoint(bot, cell) {
  const p = bot?.entity?.position;
  if (!p) return null;
  const px = Number(p.x);
  const py = Number(p.y);
  const pz = Number(p.z);
  const dx = px - (Math.floor(Number(cell.x)) + 0.5);
  const dz = pz - (Math.floor(Number(cell.z)) + 0.5);
  const len = Math.hypot(dx, dz);
  const dirs = [];
  if (len > 0.05) dirs.push([dx / len, dz / len]);
  for (const [ux, uz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) dirs.push([ux, uz]);
  for (const [ux, uz] of dirs) {
    const x = px + ux * 0.9;
    const z = pz + uz * 0.9;
    if (moldHitboxOverlapsCell({ entity: { position: { x, y: py, z }, width: bot?.width, height: bot?.height }, width: bot?.width, height: bot?.height }, cell)) continue;
    const bx = Math.floor(x);
    const by = Math.floor(py);
    const bz = Math.floor(z);
    const floor = blockAt(bot, bx, by - 1, bz);
    const feet = blockAt(bot, bx, by, bz);
    const head = blockAt(bot, bx, by + 1, bz);
    if (!moldCellIsSolid(floor)) continue;
    if (!moldAir(feet) && !moldSoft(feet)) continue;
    if (!moldAir(head) && !moldSoft(head)) continue;
    if (moldFluid(feet) || moldHot(feet) || moldHot(head)) continue;
    return { x, y: py, z };
  }
  return null;
}

async function moldEquip(bot, name, ctx = null, options = null) {
  const wanted = normalizeName(name);
  if (!wanted) return false;
  const result = await ensureMoldItemEquipped(bot, new Set([wanted]), [wanted], { ctx, options });
  return result.ok && result.held === wanted;
}
async function moldEquipCheapPickaxe(bot, ctx = null, options = null) {
  for (const name of MOLD_PICK_ORDER) {
    if (moldCount(bot, name) > 0 && (await moldEquip(bot, name, ctx, options))) return name;
  }
  return null;
}
async function moldWorldRaycast(bot, from, dir, range) {
  if (!(range > 0)) return null;
  try {
    if (typeof bot?.world?.raycast === "function") {
      return await bot.world.raycast(from, dir, range);
    }
  } catch {
    return null;
  }
  return null;
}
function moldFaceNormal(face) {
  switch (face) {
    case MOLD_FACE_BOTTOM:
      return new Vec3(0, -1, 0);
    case MOLD_FACE_TOP:
      return new Vec3(0, 1, 0);
    case MOLD_FACE_NORTH:
      return new Vec3(0, 0, -1);
    case MOLD_FACE_SOUTH:
      return new Vec3(0, 0, 1);
    case MOLD_FACE_WEST:
      return new Vec3(-1, 0, 0);
    case MOLD_FACE_EAST:
      return new Vec3(1, 0, 0);
    default:
      return new Vec3(0, 1, 0);
  }
}
function moldAbsent(bot, cell) {
  const b = blockAt(bot, cell.x, cell.y, cell.z);
  return moldAir(b);
}

// Fluid clicks are the only place where the engine talks to the bucket item
// directly. A full bucket is used on the empty cell in front of the back wall
// (Fluid.NONE); an empty bucket is aimed at the fluid source itself
// (Fluid.SOURCE_ONLY). Both paths are preceded by a real raycast so a click
// never lands on a different block or past the 4.2/4.5m reach.
async function moldAimBackFace(bot, mold, u, v, options = {}) {
  const geom = moldGeometry(mold);
  const info = moldFacePoints(geom, u, v);
  if (!info) return { ok: false, why: "no geometry" };
  const back = blockAt(bot, info.back.x, info.back.y, info.back.z);
  if (!moldCellIsSolid(back)) return { ok: false, why: "back wall missing", cell: info.back };
  const eye = moldEye(bot);
  if (!eye) return { ok: false, why: "no eye" };
  const reach = Number(options.reach) || MOLD_REACH;
  const expected = moldExpectedFace(geom);
  const points = options.point ? [options.point, ...info.points] : info.points;
  let inReach = false;
  for (const point of points) {
    const delta = point.clone().subtract(eye);
    const distance = delta.norm();
    if (!(distance > 0.01) || !(distance <= reach + 0.001)) continue;
    inReach = true;
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / distance), distance + 0.5);
    const hitPos = hit ? moldOwnerCell(hit) : null;
    if (!hitPos || hitPos.x !== info.back.x || hitPos.y !== info.back.y || hitPos.z !== info.back.z) continue;
    if (Number(hit.face) !== expected) continue;
    if (options.aim !== false) { try { await bot.lookAt(point, true); } catch { return { ok: false, why: "lookAt failed", cell: info.back }; } }
    const facePoint = hit.intersect && typeof hit.intersect.distanceTo === "function" ? hit.intersect : point;
    return { ok: true, cell: info.back, distance, hit, facePoint, aimPoint: point };
  }
  return { ok: false, why: inReach ? "ray missed the back wall" : "face out of reach", cell: info.back };
}

function moldWaterLevel(block) {
  if (!block) return null;
  try {
    const props = typeof block.getProperties === "function" ? block.getProperties() : block.stateProperties;
    if (props && props.level != null) return Number(props.level);
  } catch {
    /* fall through to metadata */
  }
  if (block.metadata != null && Number.isFinite(Number(block.metadata))) return Number(block.metadata);
  return 0;
}

function moldWaterSource(block) {
  return normalizeName(block?.name) === "water" && moldWaterLevel(block) === 0;
}

function moldLavaSource(block) {
  if (!block || normalizeName(block.name) !== "lava") return false;
  if (block.metadata != null && Number.isFinite(Number(block.metadata)) && Number(block.metadata) !== 0) return false;
  const props = block.stateProperties || (typeof block.getProperties === "function" ? block.getProperties() : null);
  if (props && props.level != null) return Number(props.level) === 0;
  if (block.metadata != null && Number.isFinite(Number(block.metadata))) return Number(block.metadata) === 0;
  return isLavaSource(block);
}

function moldSourceKind(block) {
  if (!block) return null;
  const name = normalizeName(block.name);
  if (moldLavaSource(block)) return "lava";
  if (name === "water" && moldWaterLevel(block) === 0) return "water";
  return null;
}

function moldLiquidCell(block) {
  const name = normalizeName(block?.name);
  return name === "lava" || name === "water";
}

// A bucket click picks the first fluid source along its ray, not the cell the
// engine happened to aim at. The real lake has adjacent sources, so an
// occlusion check must use the same fluid hit order as the click.
function moldFluidRayReaches(bot, eye, cell, distance, aimY = Number(cell.y) + 0.5) {
  const target = cellKey(cell);
  const steps = Math.max(2, Math.ceil(distance * 8));
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const x = Number(eye.x) + (Number(cell.x) + 0.5 - Number(eye.x)) * t;
    const y = Number(eye.y) + (aimY - Number(eye.y)) * t;
    const z = Number(eye.z) + (Number(cell.z) + 0.5 - Number(eye.z)) * t;
    const px = Math.floor(x);
    const py = Math.floor(y);
    const pz = Math.floor(z);
    if (`${px},${py},${pz}` === target) return true;
    const b = blockAt(bot, px, py, pz);
    if (!b) return false;
    if (moldSourceKind(b) || moldLiquidCell(b)) return false;
  }
  return false;
}

async function moldAimFluidSource(bot, cell, options = {}) {
  const eye = moldEye(bot);
  if (!eye) return { ok: false, why: "no eye" };
  const reach = Number(options.reach) || MOLD_SCOOP_REACH;
  const centerDistance = moldCenter(cell).distanceTo(eye);
  if (!(centerDistance <= reach + 0.001)) return { ok: false, why: `source ${centerDistance.toFixed(2)}m out of reach` };
  let lastWhy = "source ray blocked";
  for (const aimY of [Number(cell.y) + 0.5, Number(cell.y) + 0.9]) {
    const point = new Vec3(Number(cell.x) + 0.5, aimY, Number(cell.z) + 0.5);
    const delta = point.clone().subtract(eye);
    const distance = delta.norm();
    const dir = delta.scale(1 / distance);
    const blockHit = await moldWorldRaycast(bot, eye, dir, Math.max(0.05, distance - 0.05));
    if (blockHit && moldCellIsSolid(blockHit)) continue;
    if (!moldFluidRayReaches(bot, eye, cell, distance, aimY)) {
      lastWhy = "another fluid source blocks the scoop ray";
      continue;
    }
    if (options.aim !== false) {
      try {
        await bot.lookAt(point, true);
      } catch {
        return { ok: false, why: "lookAt failed" };
      }
    }
    return { ok: true, cell, distance, aimY };
  }
  return { ok: false, why: lastWhy };
}

async function moldActivate(bot) {
  if (typeof bot?.activateItem !== "function") return false;
  try {
    await bot.activateItem();
    return true;
  } catch {
    return false;
  }
}

async function moldAwaitItem(bot, name, ctx, options, timeoutMs = 420, stepMs = 50, minCount = 1) {
  const maxPolls = Math.max(1, Math.ceil(timeoutMs / stepMs));
  for (let i = 0; i < maxPolls; i += 1) {
    if (moldCount(bot, name) >= minCount) return true;
    await moldSleep(ctx, options, stepMs);
  }
  return moldCount(bot, name) >= minCount;
}

function moldFindWaterSourceNear(bot, cell, radius = 1) {
  if (!cell) return null;
  const r = Math.max(0, Math.floor(radius));
  let best = null;
  for (let dy = -r; dy <= r; dy += 1) {
    for (let dz = -r; dz <= r; dz += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        const d = Math.hypot(dx, dy, dz);
        if (d > r + 0.01) continue;
        const p = { x: Math.floor(cell.x) + dx, y: Math.floor(cell.y) + dy, z: Math.floor(cell.z) + dz };
        if (!moldWaterSource(blockAt(bot, p.x, p.y, p.z))) continue;
        if (!best || d < best.d) best = { ...p, d };
      }
    }
  }
  return best;
}

async function moldScoopWaterOnce(bot, ctx, options, cell) {
  const equip = await ensureMoldItemEquipped(bot, new Set(["bucket"]), ["bucket"], { ctx, options });
  if (!equip.ok || equip.held !== "bucket") return { ok: false, why: "empty bucket missing for the water scoop" };
  const aim = await moldAimFluidSource(bot, cell, { reach: MOLD_SCOOP_REACH });
  if (!aim.ok) return { ok: false, why: `water scoop aim: ${aim.why}` };
  await moldSleep(ctx, options, 100);
  if (!(await moldActivate(bot))) return { ok: false, why: "water scoop activate failed" };
  const got = await moldAwaitItem(bot, "water_bucket", ctx, options, 420, 50);
  if (!got || moldCount(bot, "water_bucket") <= 0) {
    return { ok: false, noItem: true, why: "water_bucket not confirmed after scoop" };
  }
  return { ok: true };
}

async function moldScoopWaterCell(bot, ctx, options, cell) {
  let lastWhy = "water_bucket not confirmed after scoop";
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (moldCount(bot, "water_bucket") > 0) return { ok: true };
    const target = moldFindWaterSourceNear(bot, cell, 1);
    if (!target) {
      if (moldCount(bot, "water_bucket") > 0) return { ok: true };
      return { ok: false, noSource: true, why: "water source left the cell without water_bucket" };
    }
    const res = await moldScoopWaterOnce(bot, ctx, options, target);
    if (res.ok) return { ok: true, source: target };
    lastWhy = res.why || lastWhy;
  }
  if (moldCount(bot, "water_bucket") > 0) return { ok: true };
  return { ok: false, noItem: true, why: lastWhy };
}

function moldWaterSourceCandidates(bot, maxDistance = 24) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    if (!p) return;
    const x = Math.floor(Number(p.x));
    const y = Math.floor(Number(p.y));
    const z = Math.floor(Number(p.z));
    if (![x, y, z].every(Number.isFinite)) return;
    const key = `${x},${y},${z}`;
    if (seen.has(key)) return;
    if (!moldWaterSource(blockAt(bot, x, y, z))) return;
    seen.add(key);
    out.push({ x, y, z });
  };
  try {
    if (typeof bot?.findBlocks === "function") {
      const hits = bot.findBlocks({
        matching: (b) => moldWaterSource(b),
        maxDistance,
        count: 16,
      }) || [];
      for (const hit of hits) add(posOf(hit));
    }
  } catch {
    /* findBlocks is best-effort */
  }
  const me = moldFeet(bot);
  if (me) {
    const r = 10;
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dz = -r; dz <= r; dz += 1) {
        for (let dy = -4; dy <= 4; dy += 1) {
          add({ x: me.x + dx, y: me.y + dy, z: me.z + dz });
        }
      }
    }
  }
  const eye = moldEye(bot);
  out.sort((a, b) => moldCenter(a).distanceTo(eye) - moldCenter(b).distanceTo(eye));
  return out;
}

function moldRefillStances(bot, source) {
  const out = [];
  const seen = new Set();
  for (let dx = -4; dx <= 4; dx += 1) {
    for (let dz = -4; dz <= 4; dz += 1) {
      for (let dy = -2; dy <= 3; dy += 1) {
        const cell = { x: source.x + dx, y: source.y + dy, z: source.z + dz };
        const key = `${cell.x},${cell.y},${cell.z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!surfaceStandable(bot, cell.x, cell.y, cell.z)) continue;
        out.push({
          x: cell.x + 0.5,
          y: cell.y,
          z: cell.z + 0.5,
          eye: new Vec3(cell.x + 0.5, cell.y + MOLD_EYE_HEIGHT, cell.z + 0.5),
          d: Math.hypot(dx, dz) + Math.abs(dy),
        });
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

// m2m7: a bucket click is only real when the water_bucket item is actually in
// the inventory. Paper may deliver the block update before the window update,
// so poll the inventory and retry the exact lookAt+scoop up to three times.
// When the water is gone but no water_bucket exists (or the click never
// confirmed), refill from the nearest source while keeping the current site,
// axis and already-cast obsidian intact.
async function moldEnsureWaterSupply(bot, ctx, mold, options, move) {
  if (moldCount(bot, "water_bucket") > 0) return { ok: true };
  if (moldCount(bot, "bucket") <= 0) {
    return { ok: false, soft: true, needsWater: true, message: "lava mold: water_bucket refill needed (no empty bucket) — site preserved" };
  }
  const sources = moldWaterSourceCandidates(bot, 24);
  if (!sources.length) {
    return { ok: false, soft: true, needsWater: true, message: "lava mold: water_bucket refill needed (no water source in range) — site preserved" };
  }
  const eye = moldEye(bot);
  const meCell = moldFeet(bot);
  if (meCell && moldLocalDestSafe(bot, { x: meCell.x, y: meCell.y, z: meCell.z })) {
    for (const src of sources) {
      if (moldCount(bot, "water_bucket") > 0) return { ok: true };
      const d = moldCenter(src).distanceTo(eye);
      if (!(d <= MOLD_SCOOP_REACH + 0.001)) continue;
      if (!(await moldRayClearToCell(bot, eye, src))) continue;
      if (!moldFluidRayReaches(bot, eye, src, d)) continue;
      const scooped = await moldScoopWaterCell(bot, ctx, options, src);
      if (scooped.ok) {
        return { ok: true, refilled: true, message: `lava mold: refilled water_bucket from ${src.x},${src.y},${src.z} — continuing the same site` };
      }
    }
  }
  const me = bot?.entity?.position;
  for (const src of sources.slice(0, 12)) {
    const stances = moldRefillStances(bot, src).sort((a, b) => {
      const da = me ? Math.hypot(Number(me.x) - a.x, Number(me.z) - a.z) : 0;
      const db = me ? Math.hypot(Number(me.x) - b.x, Number(me.z) - b.z) : 0;
      return da - db;
    });
    for (const stance of stances.slice(0, 24)) {
      const d = moldCenter(src).distanceTo(stance.eye);
      if (!(d <= MOLD_SCOOP_REACH + 0.001)) continue;
      if (!(await moldRayClearToCell(bot, stance.eye, src))) continue;
      if (!moldFluidRayReaches(bot, stance.eye, src, d)) continue;
      if (moldStanceNear(bot, stance, 0.8)) {
        const scooped = await moldScoopWaterCell(bot, ctx, options, src);
        if (scooped.ok) {
          return { ok: true, refilled: true, message: `lava mold: refilled water_bucket from ${src.x},${src.y},${src.z} — continuing the same site` };
        }
        continue;
      }
      const moved = await moldGoto(bot, ctx, stance, move);
      if (moved.ok) {
        if (moved.moved) {
          return { ok: true, moved: true, deferred: true, message: `lava mold: moved to refill water_bucket from ${src.x},${src.y},${src.z} — site preserved` };
        }
        const scooped = await moldScoopWaterCell(bot, ctx, options, src);
        if (scooped.ok) {
          return { ok: true, refilled: true, message: `lava mold: refilled water_bucket from ${src.x},${src.y},${src.z} — continuing the same site` };
        }
      }
      if (moved.reason === "unsafe-route") return { ok: false, deferred: true, reason: "unsafe-route", why: moved.why, unsafeEdge: moved.unsafeEdge }; if (/water|wet|shallow/i.test(String(moved.why || ""))) continue;
      return { ok: false, soft: true, needsWater: true, message: `lava mold: water refill not confirmed (${moved.why || "no route"}) — site preserved` };
    }
  }
  return { ok: false, soft: true, needsWater: true, message: "lava mold: water_bucket refill needed — site preserved" };
}

const MOLD_PLACE_DIRS = [
  [[0, -1, 0], MOLD_FACE_TOP, new Vec3(0, 1, 0)],
  [[0, 1, 0], MOLD_FACE_BOTTOM, new Vec3(0, -1, 0)],
  [[0, 0, -1], MOLD_FACE_SOUTH, new Vec3(0, 0, 1)],
  [[0, 0, 1], MOLD_FACE_NORTH, new Vec3(0, 0, -1)],
  [[-1, 0, 0], MOLD_FACE_EAST, new Vec3(1, 0, 0)],
  [[1, 0, 0], MOLD_FACE_WEST, new Vec3(-1, 0, 0)],
];

async function moldVisiblePlacementFace(bot, cell, eye) {
  if (!eye) return null;
  for (const [[dx, dy, dz], face, faceVec] of MOLD_PLACE_DIRS) {
    const refPos = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
    const ref = blockAt(bot, refPos.x, refPos.y, refPos.z);
    if (!moldCellIsSolid(ref)) continue;
    const facePoint = new Vec3(refPos.x + 0.5, refPos.y + 0.5, refPos.z + 0.5).add(faceVec.clone().scale(0.5));
    const distance = facePoint.distanceTo(eye);
    if (!(distance <= MOLD_REACH + 0.001)) continue;
    const delta = facePoint.clone().subtract(eye);
    const len = delta.norm();
    if (!(len > 0.01)) continue;
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / len), len + 0.5);
    const hitPos = hit ? moldOwnerCell(hit) : null;
    if (!hitPos || hitPos.x !== refPos.x || hitPos.y !== refPos.y || hitPos.z !== refPos.z) continue;
    if (Number(hit.face) !== face) continue;
    return { refPos, face, faceVec, facePoint, distance };
  }
  return null;
}

// All dry standable cells in front of the frame: the open terrace w=0/+1 and
// the stair/trench side w=+2. The solver never walks behind the mould at w=-2.
function moldWallFrontStances(bot, mold) {
  const geom = moldGeometry(mold);
  if (!geom) return [];
  const out = [];
  const seen = new Set();
  for (let w = 0; w <= 2; w += 1) {
    for (let u = -2; u <= 5; u += 1) {
      for (let feetV = -1; feetV <= 4; feetV += 1) {
        const cell = moldCellAt(geom, u, feetV, w);
        if (!cell) continue;
        const key = `${cell.x},${cell.y},${cell.z}`;
        if (seen.has(key)) continue;
        if (!moldLocalDestSafe(bot, cell)) continue;
        seen.add(key);
        out.push({
          id: `wallfront:${u}:${feetV}:${w}`,
          u,
          feetV,
          w,
          kind: w === 2 ? "wallstair" : w === 1 ? "wallcorridor" : "wallterrace",
          cell,
          x: cell.x + 0.5,
          y: cell.y,
          z: cell.z + 0.5,
          eye: new Vec3(cell.x + 0.5, cell.y + MOLD_EYE_HEIGHT, cell.z + 0.5),
        });
      }
    }
  }
  return out;
}

async function moldFindBuildStance(bot, mold, cell, state = null, excludeProtected = false) {
  const targetCenter = new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5);
  const geom = excludeProtected ? moldGeometry(mold) : null;
  const stances = moldWallFrontStances(bot, mold).sort((a, b) => {
    const da = a.eye.distanceTo(targetCenter) + moldStandNearScore(bot, a);
    const db = b.eye.distanceTo(targetCenter) + moldStandNearScore(bot, b);
    return da - db;
  });
  for (const stance of stances.slice(0, 64)) {
    if (state && moldWorkStandBanned(state, stance)) continue;
    if (geom && moldProtectedAuxCell(geom, { x: Math.floor(Number(stance.x)), y: Math.floor(Number(stance.y)), z: Math.floor(Number(stance.z)) })) continue;
    const face = await moldVisiblePlacementFace(bot, cell, stance.eye);
    if (face) return { stance, face };
  }
  return null;
}

// A cube is placed through the real placeBlock primitive against a verified
// reference face. This keeps the engine free of the action layer's implicit
// goto while the test can still assert the exact face and held item.
async function moldPlaceSolid(bot, cell, item, ctx = null, options = null, move = null) {
  const scaffold = moldScaffoldValid(item) ? normalizeName(item) : moldScaffoldItem(bot);
  if (!scaffold) return { ok: false, why: "no whitelisted scaffold block" };
  const existing = blockAt(bot, cell.x, cell.y, cell.z);
  if (moldCellIsSolid(existing)) return { ok: true, already: true };
  if (existing && !moldAir(existing) && !moldSoft(existing)) {
    return { ok: false, why: `target occupied by ${normalizeName(existing.name)}` };
  }
  if (existing && moldSoft(existing)) {
    const dug = await moldDigSoft(bot, cell);
    if (!dug) return { ok: false, why: "soft target would not clear" };
  }
  if (moldHitboxOverlapsCell(bot, cell)) {
    const retreat = moldRetreatPoint(bot, cell);
    if (!retreat || !ctx || !move) {
      return { ok: false, retry: true, why: `hitbox overlap at ${cell.x},${cell.y},${cell.z}` };
    }
    const moved = await moldGoto(bot, ctx, retreat, move);
    if (!moved.ok || moldHitboxOverlapsCell(bot, cell)) {
      return { ok: false, retry: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: `hitbox overlap at ${cell.x},${cell.y},${cell.z}${moved.why ? ` (${moved.why})` : ""}` };
    }
  }
  const eye = moldEye(bot);
  if (!eye) return { ok: false, why: "no eye" };
  let lastWhy = "no solid reference face";
  for (const [[dx, dy, dz], face, faceVec] of MOLD_PLACE_DIRS) {
    const refPos = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
    const ref = blockAt(bot, refPos.x, refPos.y, refPos.z);
    if (!moldCellIsSolid(ref)) continue;
    const facePoint = new Vec3(refPos.x + 0.5, refPos.y + 0.5, refPos.z + 0.5).add(faceVec.clone().scale(0.5));
    const distance = facePoint.distanceTo(eye);
    if (!(distance <= 4.2 + 0.001)) {
      lastWhy = `ref ${refPos.x},${refPos.y},${refPos.z} at ${distance.toFixed(2)}m out of reach`;
      continue;
    }
    const delta = facePoint.clone().subtract(eye);
    const len = delta.norm();
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / len), len + 0.5);
    const hitPos = hit ? moldOwnerCell(hit) : null;
    if (!hitPos || hitPos.x !== refPos.x || hitPos.y !== refPos.y || hitPos.z !== refPos.z) {
      lastWhy = `ref ${refPos.x},${refPos.y},${refPos.z} ray hit ${hitPos ? `${hitPos.x},${hitPos.y},${hitPos.z}` : "nothing"}`;
      continue;
    }
    if (Number(hit.face) !== face) {
      lastWhy = `ref ${refPos.x},${refPos.y},${refPos.z} hit face ${hit.face}, want ${face}`;
      continue;
    }
    try {
      const equip = await ensureMoldItemEquipped(bot, MOLD_SCAFFOLD_SET, [scaffold], { ctx, options });
      if (!equip.ok) {
        const why = `equip-guard: held=${equip.held} expected=${equip.expected}`;
        try {
          ctx?.log?.(`[mold] ${why}`);
        } catch {
          /* diagnostics only */
        }
        return { ok: false, retry: true, why };
      }
      const heldName = moldHeldName(bot);
      if (!heldName || !MOLD_SCAFFOLD_SET.has(heldName)) {
        const why = `equip-guard: held=${heldName || "empty"} expected=${equip.expected}`;
        try {
          ctx?.log?.(`[mold] ${why}`);
        } catch {
          /* diagnostics only */
        }
        return { ok: false, retry: true, why };
      }
      if (moldHitboxOverlapsCell(bot, cell)) {
        return { ok: false, retry: true, why: `hitbox overlap at ${cell.x},${cell.y},${cell.z}` };
      }
      moldMarkPlacing(bot, ctx);
      const gateHeld = moldHeldName(bot);
      if (!gateHeld || !MOLD_SCAFFOLD_SET.has(gateHeld)) {
        const why = `equip-guard: held=${gateHeld || "empty"} expected=${equip.expected}`;
        try {
          ctx?.log?.(`[mold] ${why}`);
        } catch {
          /* diagnostics only */
        }
        return { ok: false, retry: true, why };
      }
      try {
        await bot.placeBlock(ref, faceVec);
      } catch (err) {
        const heldNow = moldHeldName(bot);
        if (!moldScaffoldValid(heldNow)) {
          // m2b3: a combat hand-swap between the guard and the click wasted a
          // whole beat on the same refusal. Re-equip once and retry the click
          // now, before the site starts accumulating idle strikes.
          const again = await ensureMoldItemEquipped(bot, MOLD_SCAFFOLD_SET, [scaffold], { ctx, options });
          if (again.ok) {
            try {
              await bot.placeBlock(ref, faceVec);
            } catch {
              /* the guarded verdict below still stands */
            }
            if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) return { ok: true };
          }
          const why = `equip-guard: held=${moldHeldName(bot) || "empty"} expected=${equip.expected} (${err?.message || "refused"})`;
          try {
            ctx?.log?.(`[mold] ${why}`);
          } catch {
            /* diagnostics only */
          }
          return { ok: false, retry: true, why };
        }
        return { ok: false, why: err?.message || "placeBlock threw" };
      }
      const after = blockAt(bot, cell.x, cell.y, cell.z);
      return moldCellIsSolid(after) ? { ok: true } : { ok: false, why: "placement did not verify" };
    } finally {
      moldClearPlacing(bot, ctx);
    }
  }
  return {
    ok: false,
    why: `no reachable reference face (${lastWhy}) from ${eye.x.toFixed(1)},${eye.y.toFixed(1)},${eye.z.toFixed(1)}`,
  };
}

function moldSafeDigTool(bot) {
  for (const name of ["stone_pickaxe", "wooden_pickaxe", "golden_pickaxe", "copper_pickaxe", "diamond_pickaxe", "netherite_pickaxe", "stone_shovel", "wooden_shovel", "golden_shovel", "copper_shovel"]) {
    const stack = moldBestWorkingTool(moldItems(bot).filter((it) => normalizeName(it?.name) === name));
    if (stack) return stack;
  }
  return null;
}
async function moldSafeDig(bot, block) {
  const prev = !!bot?._toolLock;
  try {
    bot._toolLock = true;
    const badHeld = () => moldHeldName(bot) === "iron_pickaxe" || (moldToolRemainingUses(bot?.heldItem) ?? 1) <= 0;
    if (badHeld()) { const safe = moldSafeDigTool(bot); if (safe && typeof bot?.equip === "function") { try { await bot.equip(safe); } catch { /* keep hold */ } } }
    if (badHeld()) return { ok: false, why: moldHeldName(bot) === "iron_pickaxe" ? "iron_pickaxe held" : "broken dig tool held" };
    if (typeof bot?.dig !== "function") return { ok: false, why: "bot cannot dig" };
    await bot.dig(block, true);
    return { ok: true };
  } catch (err) {
    return { ok: false, why: err?.message || "dig threw" };
  } finally {
    bot._toolLock = prev;
  }
}

async function moldDigSoft(bot, cell) {
  const b = blockAt(bot, cell.x, cell.y, cell.z);
  if (moldAir(b)) return true;
  if (!moldSoft(b)) return false;
  try {
    await bot.lookAt?.(moldCenter(cell), true);
  } catch {
    /* dig still attempted */
  }
  const dg = await moldSafeDig(bot, b);
  if (!dg.ok) return false;
  return moldAir(blockAt(bot, cell.x, cell.y, cell.z));
}

async function moldDigInterior(bot, cell, ctx = null, options = null) {
  const b = blockAt(bot, cell.x, cell.y, cell.z);
  if (moldAir(b) || normalizeName(b?.name) === "nether_portal") return true;
  if (moldFluid(b) || moldHot(b) || moldUnbreakable(b)) return false;
  if (!(await moldEquipCheapPickaxe(bot, ctx, options))) return false;
  try {
    await bot.lookAt?.(moldCenter(cell), true);
  } catch {
    /* dig still attempted */
  }
  const dg = await moldSafeDig(bot, b);
  if (!dg.ok) return false;
  return moldAir(blockAt(bot, cell.x, cell.y, cell.z));
}

function moldRingObsidianCount(bot, mold) {
  const geom = moldGeometry(mold);
  if (!geom) return 0;
  let n = 0;
  for (const [u, v] of MOLD_RING_UV) {
    const p = moldCellAt(geom, u, v, 0);
    if (p && normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian") n += 1;
  }
  return n;
}

function moldFrameBottom(bot, mold) {
  const geom = moldGeometry(mold);
  if (!geom) return false;
  for (const u of [0, 1, 2, 3]) {
    const p = moldCellAt(geom, u, -1, 0);
    if (!p || !moldCellIsSolid(blockAt(bot, p.x, p.y, p.z))) return false;
  }
  return true;
}

function moldActiveProgress(bot, mold) {
  const geom = moldGeometry(mold); if (!geom) return false;
  if (moldRingObsidianCount(bot, mold) >= 1) return true;
  for (let v = 0; v <= 4; v += 1) for (let u = 0; u <= 3; u += 1) { const c = moldCellAt(geom, u, v, -1); if (!moldCellIsSolid(blockAt(bot, c.x, c.y, c.z))) return false; }
  return true;
}

function moldStanceCandidates(mold, { planned = false, bot = null } = {}) {
  const geom = moldGeometry(mold);
  if (!geom) return [];
  const out = [];
  const add = (u, feetV, w, kind) => {
    const cell = moldCellAt(geom, u, feetV, w);
    const floor = moldCellAt(geom, u, feetV - 1, w);
    const head = moldCellAt(geom, u, feetV + 1, w);
    if (!cell || !floor || !head) return;
    if (!planned && bot) {
      const foot = blockAt(bot, cell.x, cell.y, cell.z);
      const headBlock = blockAt(bot, head.x, head.y, head.z);
      const floorBlock = blockAt(bot, floor.x, floor.y, floor.z);
      if (!moldCellIsSolid(floorBlock)) return;
      if (!moldAir(foot) && !moldSoft(foot)) return;
      if (!moldAir(headBlock) && !moldSoft(headBlock)) return;
      if (moldHot(foot) || moldHot(headBlock) || moldFluid(foot)) return;
    }
    out.push({
      id: `${kind}:${u}`,
      u,
      feetV,
      w,
      kind,
      cell,
      x: cell.x + 0.5,
      y: cell.y,
      z: cell.z + 0.5,
      eye: new Vec3(cell.x + 0.5, cell.y + MOLD_EYE_HEIGHT, cell.z + 0.5),
    });
  };
  for (const u of [0, 1, 2, 3]) add(u, moldStairHeight(u), 2, "stair");
  add(-1, 0, 2, "ground");
  add(4, 0, 2, "ground");
  for (const u of [0, 1, 2, 3]) add(u, 0, 1, "corridor");
  // A shoreline with a soft/blocked corridor still has the frame plane itself
  // as a legal prep/build stance. It is never used for a pour or ignition.
  for (const u of [1, 2]) add(u, 0, 0, "frame");
  return out;
}

function moldStanceU(geom, stance) {
  return geom.axis === "z" ? Math.floor(stance.cell.z) - geom.oz : Math.floor(stance.cell.x) - geom.ox;
}

function moldFacePoint(geom, u, v) {
  const back = moldCellAt(geom, u, v, -1);
  if (!back) return null;
  const normal = geom.axis === "x" ? new Vec3(0, 0, geom.front) : new Vec3(geom.front, 0, 0);
  return {
    back,
    point: new Vec3(back.x + 0.5, back.y + 0.5, back.z + 0.5).add(normal.scale(0.5)),
  };
}
function moldExpectedFace(geom) { return geom.axis === "x" ? (geom.front === 1 ? MOLD_FACE_SOUTH : MOLD_FACE_NORTH) : (geom.front === 1 ? MOLD_FACE_EAST : MOLD_FACE_WEST); }
function moldFacePoints(geom, u, v) {
  const face = moldFacePoint(geom, u, v);
  if (!face) return null;
  const b = face.back;
  const points = [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7]].map(([s, t]) => geom.axis === "x" ? new Vec3(b.x + s, b.y + t, face.point.z) : new Vec3(face.point.x, b.y + t, b.z + s));
  return { ...face, points };
}

function moldStanceFaceReach(bot, mold, stance, u, v, { verify = false } = {}) {
  const geom = moldGeometry(mold);
  const face = moldFacePoint(geom, u, v);
  if (!face) return { ok: false, why: "no face" };
  const stanceU = moldStanceU(geom, stance);
  if (Math.abs(stanceU - (Number(u) + 0.5)) > 2.5) return { ok: false, why: "lateral" };
  const distance = face.point.distanceTo(stance.eye);
  if (!(distance <= MOLD_REACH + 0.001)) return { ok: false, why: "reach", distance };
  if (!verify || !bot) return { ok: true, distance };
  const back = blockAt(bot, face.back.x, face.back.y, face.back.z);
  if (!moldCellIsSolid(back)) return { ok: false, why: "back wall missing" };
  const delta = face.point.clone().subtract(stance.eye);
  const len = delta.norm();
  if (!(len > 0.01)) return { ok: false, why: "zero ray" };
  return { ok: true, distance, delta, len };
}

async function moldVerifyStanceFace(bot, mold, stance, u, v) {
  const geom = moldGeometry(mold);
  const info = moldFacePoints(geom, u, v);
  if (!info) return { ok: false, why: "no face" };
  const back = blockAt(bot, info.back.x, info.back.y, info.back.z);
  if (!moldCellIsSolid(back)) return { ok: false, why: "back wall missing" };
  const expected = moldExpectedFace(geom);
  let inReach = false;
  for (const point of info.points) {
    const delta = point.clone().subtract(stance.eye);
    const len = delta.norm();
    if (!(len > 0.01) || !(len <= MOLD_REACH + 0.001)) continue;
    inReach = true;
    const hit = await moldWorldRaycast(bot, stance.eye, delta.scale(1 / len), len + 0.5);
    const p = hit ? moldOwnerCell(hit) : null;
    if (!p || p.x !== info.back.x || p.y !== info.back.y || p.z !== info.back.z) continue;
    if (Number(hit.face) !== expected) continue;
    return { ok: true, point, distance: len };
  }
  return { ok: false, why: inReach ? "ray miss" : "reach" };
}

function moldLineOfSightClear(bot, from, to, ignoreKeys = new Set()) {
  if (!from || !to) return false;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 0.05)) return true;
  const steps = Math.max(2, Math.ceil(len * 8));
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    if (ignoreKeys.has(key)) continue;
    if (moldCellIsSolid(blockAt(bot, x, y, z))) return false;
  }
  return true;
}

const MOLD_POUR_BAN_MS = 90 * 1000;
function moldPourBanKey(u, v, stance) { return `${u},${v}:${moldStandKey(stance)}`; }
function moldPourBanned(mold, u, v, stance) {
  const bans = mold?.pourBans; if (!bans || typeof bans !== "object") return false;
  const key = moldPourBanKey(u, v, stance); if (!(Number(bans[key]) > Date.now())) { delete bans[key]; return false; }
  return true;
}
function moldBanPour(mold, u, v, stance, ms = MOLD_POUR_BAN_MS) {
  if (!mold || typeof mold !== "object") return;
  if (!mold.pourBans || typeof mold.pourBans !== "object") mold.pourBans = {};
  mold.pourBans[moldPourBanKey(u, v, stance)] = Date.now() + Math.max(1000, Number(ms) || MOLD_POUR_BAN_MS);
}
function moldPickStance(bot, mold, u, v, { planned = false, lineOfSight = false, state = null, pour = false, cool = null } = {}) {
  const geom = moldGeometry(mold);
  const info = moldFacePoints(geom, u, v);
  if (!info) return null;
  const base = moldStanceCandidates(mold, { planned, bot: planned ? null : bot }).filter((s) => s.kind === "stair" || s.kind === "ground");
  const candidates = [...base];
  const seen = new Set(base.map((s) => moldStandKey(s)));
  if (pour && !planned && bot) {
    const ring = moldCellAt(geom, u, v, 0);
    for (let w = 1; w <= 3; w += 1) for (let du = -2; du <= 5; du += 1) for (let fv = -1; fv <= 4; fv += 1) {
      const cell = moldCellAt(geom, du, fv, w); if (!cell) continue;
      const key = `${cell.x},${cell.y},${cell.z}`;
      if (seen.has(key) || moldProtectedAuxCell(geom, cell) || (ring && Math.max(Math.abs(cell.x - ring.x), Math.abs(cell.y - ring.y), Math.abs(cell.z - ring.z)) <= 1) || !moldLocalFootingSafe(bot, cell) || moldLavaEdgeUnsafe(bot, cell.x, cell.y, cell.z) || (state && moldWorkStandBanned(state, { cell }))) continue;
      seen.add(key);
      const kind = w === 2 ? "wallstair" : w === 1 ? "wallcorridor" : "wallterrace";
      candidates.push({ id: `${kind}:${du}:${fv}:${w}`, u: du, feetV: fv, w, kind, cell, x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, eye: new Vec3(cell.x + 0.5, cell.y + MOLD_EYE_HEIGHT, cell.z + 0.5) });
    }
  }
  const coolInfo = cool ? moldFacePoints(geom, cool.u, cool.v) : null;
  let best = null;
  for (const stance of candidates) {
    if (state && moldWorkStandBanned(state, stance)) continue;
    if (pour && moldPourBanned(mold, u, v, stance)) continue;
    if (pour && bot && moldLavaEdgeUnsafe(bot, stance.cell.x, stance.cell.y, stance.cell.z)) continue;
    const stanceU = moldStanceU(geom, stance);
    if (Math.abs(stanceU - (Number(u) + 0.5)) > 2.5) continue;
    const usable = info.points.filter((p) => { const d = p.distanceTo(stance.eye); return d > 0.01 && d <= MOLD_REACH + 0.001; });
    if (!usable.length) continue;
    if (lineOfSight && !planned && bot) {
      const ignore = new Set([`${info.back.x},${info.back.y},${info.back.z}`]);
      if (!usable.some((p) => moldLineOfSightClear(bot, stance.eye, p, ignore))) continue;
    }
    const distance = Math.min(...usable.map((p) => p.distanceTo(stance.eye)));
    let score = distance + (stance.kind === "stair" ? 0 : 0.15);
    if (coolInfo && !planned && bot) {
      const cignore = new Set([`${coolInfo.back.x},${coolInfo.back.y},${coolInfo.back.z}`]);
      if (coolInfo.points.some((p) => p.distanceTo(stance.eye) <= MOLD_REACH + 0.001 && (!lineOfSight || moldLineOfSightClear(bot, stance.eye, p, cignore)))) score -= 0.4;
    }
    if (!best || score < best.score) best = { ...stance, score, distance };
  }
  return best;
}

function moldStanceNear(bot, stance, tol = 0.8) {
  const p = bot?.entity?.position;
  if (!p || !stance) return false;
  const yTol = tol > 0.9 ? 1.0 : 0.7;
  return Math.abs(Number(p.y) - Number(stance.y)) <= yTol && Math.hypot(Number(p.x) - Number(stance.x), Number(p.z) - Number(stance.z)) <= tol;
}
function moldStanceCurrent(bot, stance) {
  return moldStanceNear(bot, stance, Number(stance?.tol) || 0.8);
}

// The face stance can see the pour face yet miss the fluid source centre behind
// the frame lip. Pick a stance whose eye has the same bucket ray the live click
// uses, so a blocked scoop ray repositions instead of burning the beat on an
// aim retry.
async function moldFluidScoopStance(bot, mold, cell) {
  const me = bot?.entity?.position;
  const ordered = moldStanceCandidates(mold, { planned: false, bot })
    .filter((s) => s.kind === "stair" || s.kind === "ground")
    .sort((a, b) => {
      const da = me ? Math.hypot(Number(me.x) - a.x, Number(me.z) - a.z) : 0;
      const db = me ? Math.hypot(Number(me.x) - b.x, Number(me.z) - b.z) : 0;
      return da - db;
    });
  for (const stance of ordered) {
    const distance = moldCenter(cell).distanceTo(stance.eye);
    if (!(distance <= MOLD_SCOOP_REACH + 0.001)) continue;
    if (!moldLocalDestSafe(bot, { x: Math.floor(stance.x), y: Math.floor(stance.y), z: Math.floor(stance.z) })) continue;
    if (moldStanceCurrent(bot, stance)) {
      if ((await moldAimFluidSource(bot, cell, { reach: MOLD_SCOOP_REACH, aim: false })).ok) return stance;
      continue;
    }
    if (!(await moldRayClearToCell(bot, stance.eye, cell))) continue;
    if (!moldFluidRayReaches(bot, stance.eye, cell, distance)) continue;
    return stance;
  }
  return null;
}

function moldSpendGoto(ctx) {
  const budget = ctx?.gotoBudget || null;
  if (!budget) return true;
  const used = Number(budget.count ?? budget.used ?? 0);
  if (!(used < Number(budget.max))) return false;
  budget.count = used + 1;
  budget.used = used + 1;
  return true;
}

function moldScoopBans(state) {
  if (!state || typeof state !== "object") return {};
  if (!state._lavaScoopBan || typeof state._lavaScoopBan !== "object") state._lavaScoopBan = {};
  const bans = state._lavaScoopBan;
  const now = Date.now();
  for (const [key, until] of Object.entries(bans)) {
    if (!(Number(until) > now)) delete bans[key];
  }
  return bans;
}
function moldScoopBanned(state, srcKey, standKey) {
  const bans = moldScoopBans(state);
  const now = Date.now();
  if (srcKey && Number(bans[`src:${srcKey}`]) > now) return true;
  if (standKey && Number(bans[`stand:${standKey}`]) > now) return true;
  return !!(srcKey && standKey && Number(bans[`pair:${srcKey}>${standKey}`]) > now);
}
function moldBanLavaScoop(state, srcKey, standKey, { sourceToo = false, standToo = false, ttl = MOLD_SCOOP_BAN_MS } = {}) {
  const bans = moldScoopBans(state);
  const until = Date.now() + Math.max(1000, Number(ttl) || MOLD_SCOOP_BAN_MS);
  if (srcKey && standKey) bans[`pair:${srcKey}>${standKey}`] = until;
  if (standToo && standKey) bans[`stand:${standKey}`] = until;
  if (sourceToo && srcKey) bans[`src:${srcKey}`] = until;
  return until;
}
function moldNoteScoopFail(mold, key) {
  if (!mold || typeof mold !== "object") return 0;
  if (!mold.scoopFails || typeof mold.scoopFails !== "object") mold.scoopFails = {};
  mold.scoopFails[key] = (Number(mold.scoopFails[key]) || 0) + 1;
  return mold.scoopFails[key];
}

function moldStairEntry(bot, mold, state = null) {
  if (!mold) return null;
  const banned = (s) => !!state && moldWorkStandBanned(state, s);
  if (mold.entry && moldLocalDestSafe(bot, mold.entry) && !banned(mold.entry)) return mold.entry;
  mold.entry = null;
  const stances = moldStanceCandidates(mold, { planned: false, bot }).filter((s) => (s.kind === "ground" || s.kind === "stair") && !banned(s));
  if (!stances.length) return null;
  const pick = stances.find((s) => s.kind === "ground") || stances.find((s) => s.u === 0) || stances[0];
  mold.entry = {
    x: pick.x,
    y: pick.y,
    z: pick.z,
    kind: "entry",
    stairEntry: true,
    range: 1.0,
    tol: 1.0,
  };
  return mold.entry;
}

function moldLocalFootingSafe(bot, stance) {
  const tx = Math.floor(Number(stance?.x));
  const ty = Math.floor(Number(stance?.y));
  const tz = Math.floor(Number(stance?.z));
  if (![tx, ty, tz].every(Number.isFinite)) return false;
  const floor = blockAt(bot, tx, ty - 1, tz);
  const foot = blockAt(bot, tx, ty, tz);
  const head = blockAt(bot, tx, ty + 1, tz);
  if (!moldCellIsSolid(floor)) return false;
  if (moldHot(floor) || moldFluid(floor)) return false;
  if (!moldAir(foot) && !moldSoft(foot)) return false;
  if (!moldAir(head) && !moldSoft(head)) return false;
  if (moldHot(foot) || moldFluid(foot) || moldHot(head) || moldFluid(head)) return false;
  return true;
}
function moldLocalDestSafe(bot, stance) { return moldLocalFootingSafe(bot, stance); }
const MOLD_LAVA_EDGE_RE = /^(lava|flowing_lava)$/; export const MOLD_LAVA_EDGE_BAN_MS = 65 * 1000;
function moldLavaEdgeUnsafe(bot, x, y, z) { const bx = Math.floor(Number(x)), by = Math.floor(Number(y)), bz = Math.floor(Number(z));
  if (![bx, by, bz].every(Number.isFinite)) return true;
  const lavaAt = (dx, dy, dz) => { const b = blockAt(bot, bx + dx, by + dy, bz + dz); return !!b && MOLD_LAVA_EDGE_RE.test(normalizeName(b.name)); };
  for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) {
    if (!dx && !dz) continue;
    if (lavaAt(dx, 0, dz) || lavaAt(dx, 1, dz)) return true;
    let open = 0;
    for (let drop = 0; drop <= 4; drop += 1) { const b = blockAt(bot, bx + dx, by - 1 - drop, bz + dz); if (!b || moldCellIsSolid(b)) break; if (MOLD_LAVA_EDGE_RE.test(normalizeName(b.name))) { if (open > 0) return true; break; } open += 1; }
  }
  return false; }
function moldInLavaContact(bot) { const f = moldFeet(bot); return bot?.entity?.isInLava === true || (!!f && [0, 1, -1].some((dy) => MOLD_LAVA_EDGE_RE.test(normalizeName(blockAt(bot, f.x, f.y + dy, f.z)?.name)))); }
function moldStopLavaGoal(bot) { try { bot?.pathfinder?.setGoal?.(null); } catch { /* no pathfinder */ } try { bot?.setControlState?.("forward", false); bot?.setControlState?.("jump", false); } catch { /* no controls */ } }
function moldBanEdgeStand(state, stance, srcKey = null) { if (!state || !stance) return; if (stance.shoreKey) moldBanLavaScoop(state, srcKey || stance.srcKey || null, stance.shoreKey, { standToo: true, ttl: MOLD_LAVA_EDGE_BAN_MS }); else moldBanWorkStand(state, stance, MOLD_LAVA_EDGE_BAN_MS); }
function moldEvacCellSafe(bot, x, y, z) { return safeSurfaceScoutCell(bot, x, y, z) && !moldLavaEdgeUnsafe(bot, x, y, z); }

function moldBanUnsafeRoute(state, stance, unsafeEdge, log) { if (!state || !stance) return; if (stance.shoreKey) moldBanLavaScoop(state, stance.srcKey || null, stance.shoreKey, { standToo: true, ttl: MOLD_LAVA_EDGE_BAN_MS }); else { moldBanWorkStand(state, stance); moldBanWorkApproach(state, stance); } try { log?.(`[mold] unsafe-route edge=${unsafeEdge || "-"} srcKey=${stance.srcKey || "-"} shoreKey=${stance.shoreKey || "-"}`); } catch { /* diagnostics only */ } }
function moldStepCellBad(block, floor) {
  if (!block || block.waterlogged) return true;
  const name = normalizeName(block.name);
  if (/^(lava|flowing_lava|water|flowing_water|fire|soul_fire|magma_block|campfire|bubble_column)$/.test(name)) return true;
  return floor ? !moldCellIsSolid(block) : moldCellIsSolid(block);
}
function moldPathCellBad(bot, x, y, z) { const f = blockAt(bot, x, y - 1, z), a = blockAt(bot, x, y, z), h = blockAt(bot, x, y + 1, z); return !f || !a || !h ? "unknown" : moldStepCellBad(f, true) ? "floor" : moldStepCellBad(a, false) || moldStepCellBad(h, false) ? "body" : null; }
function moldPathUnsafeEdge(bot, path) { const p = bot?.entity?.position; if (!p || !Array.isArray(path)) return null;
  let px = Math.floor(Number(p.x)), py = Math.floor(Number(p.y)), pz = Math.floor(Number(p.z)); const startWhy = moldPathCellBad(bot, px, py, pz); if (startWhy) return `${px},${py},${pz} start ${startWhy}`;
  for (const node of path) { const tb = Array.isArray(node?.toBreak) ? node.toBreak : [], tp = Array.isArray(node?.toPlace) ? node.toPlace : [];
    const x = Math.floor(Number(node?.x)), y = Math.floor(Number(node?.y)), z = Math.floor(Number(node?.z)), edge = `${px},${py},${pz}->${x},${y},${z}`;
    if (![x, y, z].every(Number.isFinite)) return `${px},${py},${pz}->invalid`; if (tb.length > 0 || tp.length > 0) return `${edge} toBreak/toPlace`;
    const dx = x - px, dy = y - py, dz = z - pz; if (Math.abs(dx) > 1 || Math.abs(dz) > 1 || Math.abs(dy) > 1) return `${edge} parkour/leap`;
    if (dx !== 0 && dz !== 0) for (const [sx, sz] of [[x, pz], [px, z]]) { const why = moldPathCellBad(bot, sx, y, sz) || moldPathCellBad(bot, sx, py, sz); if (why) return `${edge} side ${sx},${sz} ${why}`; }
    const why = moldPathCellBad(bot, x, y, z); if (why) return `${edge} ${why}`; px = x; py = y; pz = z; }
  return null; }
const MOLD_PATCH_REF = new WeakMap(), MOLD_GUARDS = new WeakMap(), EMPTY_SCAFFOLD = Object.freeze([]);
async function withSafeMoldMovements(bot, run) { const pf = bot?.pathfinder;
  if (!pf) return await run();
  const restores = [], seen = new Set();
  const patchProp = (obj, key, value) => { let map = MOLD_PATCH_REF.get(obj); if (!map) { map = new Map(); MOLD_PATCH_REF.set(obj, map); }
    if (map.has(key)) map.get(key).count += 1;
    else { const desc = Object.getOwnPropertyDescriptor(obj, key);
      try { Object.defineProperty(obj, key, { get: () => value, set() {}, configurable: true, enumerable: desc ? desc.enumerable : true }); } catch { if (!map.size) MOLD_PATCH_REF.delete(obj); return false; }
      map.set(key, { count: 1, desc });
    }
    restores.push(() => { const e = map.get(key); if (!e) return; e.count -= 1; if (e.count > 0) return;
      try { if (e.desc) Object.defineProperty(obj, key, e.desc); else delete obj[key]; } catch { /* best effort */ }
      map.delete(key); if (!map.size) MOLD_PATCH_REF.delete(obj);
    });
    return true;
  };
  const guard = (m) => {
    if (!m || typeof m !== "object" || seen.has(m)) return true;
    seen.add(m);
    if (typeof m.getMoveDiagonal === "function") patchProp(m, "getMoveDiagonal", () => undefined);
    if ("canDig" in m) { if (!patchProp(m, "canDig", false) && m.canDig !== false) return false; }
    if ("allow1by1towers" in m) patchProp(m, "allow1by1towers", false);
    if ("allowParkour" in m) patchProp(m, "allowParkour", false);
    if ("scafoldingBlocks" in m) patchProp(m, "scafoldingBlocks", EMPTY_SCAFFOLD);
    if (typeof m.maxDropDown === "number") patchProp(m, "maxDropDown", Math.min(m.maxDropDown, 2));
    return true;
  };
  let guards = MOLD_GUARDS.get(pf); if (!guards) MOLD_GUARDS.set(pf, guards = new Set()); guards.add(guard);
  const reject = () => { const err = new Error("unsafe-route: canDig=true movements"); err.reason = "unsafe-route"; return err; };
  try {
    if (!guard(pf.movements)) return { ok: false, reason: "unsafe-route", message: "frozen movements canDig=true" };
    if (typeof pf.setMovements === "function") { const origSet = pf.setMovements;
      patchProp(pf, "setMovements", function (m, ...rest) { const active = [...(MOLD_GUARDS.get(this) || guards)];
        if (active.some((g) => !g(m))) throw reject();
        const prev = this?.movements, out = origSet.apply(this, [m, ...rest]);
        if (active.some((g) => !g(this?.movements))) { try { if (this) this.movements = prev; } catch { /* frozen */ } throw reject(); }
        return out; });
    }
    return await run();
  } finally {
    for (let i = restores.length - 1; i >= 0; i--) restores[i]();
    guards.delete(guard); if (!guards.size) MOLD_GUARDS.delete(pf);
  }
}
async function moldGuardedGoto(bot, ctx, exec, args) {
  return await withSafeMoldMovements(bot, async () => {
  let unsafeEdge = null, cancel = null;
  const stopped = new Promise((resolve) => { cancel = resolve; }), onPath = (r) => { if (!r || !Array.isArray(r.path) || r.path.length === 0) return;
    const bad = moldPathUnsafeEdge(bot, r.path); if (!bad) return; r.path.length = 0; moldStopLavaGoal(bot); unsafeEdge = bad;
    cancel?.({ ok: false, reason: "unsafe-route", message: `unsafe path ${bad}`, unsafeEdge: bad }); };
  if (typeof bot?.on === "function") bot.on("path_update", onPath);
  try {
    const actionP = Promise.resolve().then(() => exec(bot, args, ctx?.mcData)).catch((err) => ({ ok: false, message: err?.message || String(err) })); actionP.catch(() => {});
    const result = await Promise.race([actionP, stopped]);
    return result?.unsafeEdge ? result : unsafeEdge ? { ok: false, reason: "unsafe-route", message: `unsafe path ${unsafeEdge}`, unsafeEdge } : result;
  } finally { if (typeof bot?.removeListener === "function") bot.removeListener("path_update", onPath); }
  });
}
function moldAheadHazard(bot, includeCurrent = true) { const p = bot?.entity?.position; if (!p) return "no position"; const v = bot?.entity?.velocity || {};
  const selx = Math.floor(Number(p.x)), selz = Math.floor(Number(p.z)), x = Math.floor(Number(p.x) + Number(v.x || 0)), z = Math.floor(Number(p.z) + Number(v.z || 0)), by = Math.floor(Number(p.y));
  if (!includeCurrent && x === selx && z === selz) return null; let fy = null;
  for (let y = by; y >= by - 2; y -= 1) { const b = blockAt(bot, x, y, z); if (!b) return `unknown ${x},${y},${z}`; if (moldHot(b) || moldFluid(b)) return `lava ${x},${y},${z}`; if (moldCellIsSolid(b)) { fy = y; break; } }
  if (fy == null) return `void ${x},${by},${z}`;
  for (const y of [fy + 1, fy + 2]) { const b = blockAt(bot, x, y, z); if (!b) return `unknown ${x},${y},${z}`; if (moldHot(b) || moldFluid(b)) return `lava ${x},${y},${z}`; if (moldStepCellBad(b, false)) return `blocked ${x},${y},${z}`; }
  for (let y = fy - 1; y >= fy - 4; y -= 1) { const b = blockAt(bot, x, y, z); if (!b) return `unknown ${x},${y},${z}`; if (moldHot(b) || moldFluid(b)) return `lava under ${x},${y},${z}`; if (moldCellIsSolid(b)) break; } return null; }

function moldLocalPathSafe(bot, stance, { edgeGuard = true, relaxStart = false } = {}) {
  const p = bot?.entity?.position;
  const tx = Number(stance?.x), ty = Math.floor(Number(stance?.y)), tz = Number(stance?.z);
  if (!p || ![tx, Number(stance?.y), tz].every(Number.isFinite)) return false;
  const sx = Number(p.x), sz = Number(p.z), dx = tx - sx, dz = tz - sz;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.4));
  let curY = Math.floor(Number(p.y)), prev = [Math.floor(sx), Math.floor(sz)];
  const check = (cx, cz, fixed) => {
    for (const y of fixed === undefined ? [curY, curY + 1, curY - 1] : [fixed]) {
      if (Math.abs(y - curY) > 1) continue;
      if (moldStepCellBad(blockAt(bot, cx, y - 1, cz), true)) continue;
      if (moldStepCellBad(blockAt(bot, cx, y, cz), false)) continue;
      if (moldStepCellBad(blockAt(bot, cx, y + 1, cz), false)) continue;
      curY = y;
      return true;
    }
    return false;
  };
  for (let i = 1; i <= steps; i += 1) {
    const cx = Math.floor(sx + (dx * i) / steps), cz = Math.floor(sz + (dz * i) / steps);
    const last = i === steps;
    if (relaxStart && cx === Math.floor(sx) && cz === Math.floor(sz)) { prev = [cx, cz]; continue; }
    if (prev && cx !== prev[0] && cz !== prev[1] && (!check(cx, prev[1]) || !check(prev[0], cz))) return false;
    if (!check(cx, cz, last ? ty : undefined)) return false;
    if (edgeGuard && moldLavaEdgeUnsafe(bot, cx, curY, cz)) return false;
    prev = [cx, cz];
  }
  return true;
}

async function moldManualLocalStep(bot, ctx, stance, opts = {}) {
  if (!moldLocalDestSafe(bot, stance) || moldLavaEdgeUnsafe(bot, stance?.x, stance?.y, stance?.z) || !moldLocalPathSafe(bot, stance, opts)) return { ok: false, unsafe: true, why: "local step unsafe" };
  const p0 = bot?.entity?.position; if (!p0) return { ok: false, why: "no position" };
  const start = { x: Number(p0.x), y: Number(p0.y), z: Number(p0.z) };
  const badStep = (h) => ({ ok: false, why: `local step hazard: ${h}`, unsafe: true });
  const stopCtl = () => { try { bot.setControlState?.("forward", false); bot.setControlState?.("jump", false); } catch { /* controls absent in a mock */ } };
  const startSafe = moldLocalFootingSafe(bot, { x: Math.floor(Number(p0.x)), y: Math.floor(Number(p0.y)), z: Math.floor(Number(p0.z)) });
  for (let pulse = 0; pulse < 2; pulse += 1) {
    let hazard = moldAheadHazard(bot, startSafe); if (hazard) return badStep(hazard);
    const p = bot.entity.position, dy = Number(stance.y) - Number(p.y);
    const pulseMs = Math.max(250, Math.min(450, Math.round((Math.hypot(Number(stance.x) - Number(p.x), Number(stance.z) - Number(p.z)) / 4.317) * 1000) || 250));
    let release = null; const aborted = new Promise((resolve) => { release = resolve; });
    const watch = () => { if (hazard) return; hazard = moldAheadHazard(bot, startSafe); if (!hazard) return; stopCtl(); release?.(); };
    if (typeof bot?.on === "function") bot.on("physicsTick", watch);
    try {
      try { await bot.lookAt?.(new Vec3(Number(stance.x), Number(stance.y) + 1.2, Number(stance.z)), true); } catch { /* look is best-effort */ }
      hazard = hazard || moldAheadHazard(bot, startSafe) || (startSafe && !moldLocalFootingSafe(bot, { x: Math.floor(Number(bot.entity.position.x)), y: Math.floor(Number(bot.entity.position.y)), z: Math.floor(Number(bot.entity.position.z)) }) ? "footing lost" : null); if (hazard) return badStep(hazard);
      try { bot.setControlState?.("forward", true); bot.setControlState?.("jump", dy > 0.4); } catch { /* controls absent in a mock */ }
      await Promise.race([moldSleep(ctx, null, pulseMs), aborted]);
    } finally { stopCtl(); if (typeof bot?.removeListener === "function") bot.removeListener("physicsTick", watch); }
    if (hazard) return badStep(hazard);
    const cur = bot?.entity?.position, curOk = !!cur && moldLocalFootingSafe(bot, { x: Math.floor(Number(cur.x)), y: Math.floor(Number(cur.y)), z: Math.floor(Number(cur.z)) }), movedNow = !!cur && Math.hypot(Number(cur.x) - start.x, Number(cur.z) - start.z) > 0.2;
    hazard = curOk ? moldAheadHazard(bot, startSafe) : startSafe || movedNow ? "footing lost" : null; if (hazard) return badStep(hazard);
    if (moldStanceNear(bot, stance, 0.35)) return { ok: true };
  }
  const moved = Math.hypot(Number(bot.entity.position.x) - start.x, Number(bot.entity.position.z) - start.z);
  return { ok: false, why: moved > 0.2 ? "manual local step short" : "manual local step blocked" };
}

const MOLD_STAND_BAN_MS = 25000;
const MOLD_WORK_BAN_MS = 60 * 1000;
function moldStandKey(stance) { return `${Math.floor(Number(stance?.cell?.x ?? stance?.x))},${Math.floor(Number(stance?.cell?.y ?? stance?.y))},${Math.floor(Number(stance?.cell?.z ?? stance?.z))}`; }
function moldWorkStandBanned(state, stance) { const bans = state && typeof state === "object" ? moldScoopBans(state) : null; if (!bans) return false; const key = moldStandKey(stance); const now = Date.now(); return Number(bans[`workstand:${key}`]) > now || Number(bans[`workblock:${key}`]) > now; }
function moldBanWorkStand(state, stance, ms = MOLD_STAND_BAN_MS) { if (!state || typeof state !== "object") return; moldScoopBans(state)[`workstand:${moldStandKey(stance)}`] = Date.now() + Math.max(1000, Number(ms) || MOLD_STAND_BAN_MS); }
function moldBanWorkApproach(state, stance, ms = MOLD_WORK_BAN_MS) {
  if (!state || typeof state !== "object" || !stance) return;
  const bans = moldScoopBans(state);
  const [x, y, z] = moldStandKey(stance).split(",").map(Number);
  const until = Date.now() + Math.max(1000, Number(ms) || MOLD_WORK_BAN_MS);
  for (const dy of [0, -1, 1]) bans[`workblock:${x},${y + dy},${z}`] = until;
}
function moldStandNearScore(bot, stance) {
  const p = bot?.entity?.position;
  if (!p) return 0;
  const flat = Math.hypot(Number(p.x) - Number(stance.x), Number(p.z) - Number(stance.z));
  const dy = Math.abs(Number(p.y) - Number(stance.y));
  const stair = stance.kind === "stair" || (stance.kind === "wallstair" && Number(stance.feetV) > 0) ? -3 : 0;
  const local = flat <= 6 && dy <= 2 ? -6 + flat * 0.15 + dy * 0.8 : 0;
  return local + stair;
}
function moldBanWetStance(state, target) {
  if (!state || !target) return;
  if (target.shoreKey) moldBanLavaScoop(state, target.srcKey || null, target.shoreKey, { standToo: true, ttl: 60000 });
  else moldBanWorkStand(state, target, 60000);
}
function moldShoreishStance(state, stance) {
  const sources = (state && (state._lavaMold || state))?.pool?.sources || [];
  const x = Number(stance?.x), y = Number(stance?.y), z = Number(stance?.z);
  return sources.some((s) => Math.hypot(Number(s.x) - x, Number(s.z) - z) <= 5.5 && y >= Number(s.y) && y <= Number(s.y) + 3);
}

async function moldMoveToStand(bot, ctx, stance, move) {
  if (moldStanceCurrent(bot, stance)) return { ok: true, moved: false };
  const p = bot?.entity?.position;
  const flat = p ? Math.hypot(Number(stance.x) - Number(p.x), Number(stance.z) - Number(p.z)) : 99;
  const dy = p ? Math.abs(Number(stance.y) - Number(p.y)) : 99;
  if (flat <= 4 && dy <= 1 && moldLocalDestSafe(bot, { x: Math.floor(Number(stance.x)), y: Math.floor(Number(stance.y)), z: Math.floor(Number(stance.z)) })) {
    const direct = await moldManualLocalStep(bot, ctx, stance);
    if (direct.unsafe) { moldBanUnsafeRoute(ctx?.state, stance, direct.why, ctx?.log); return { ok: false, deferred: true, reason: "unsafe-route", why: direct.why, unsafeEdge: direct.why }; } if (direct.ok) { move.moved = true; return { ok: true, moved: true, manual: true }; }
  }
  return await moldGoto(bot, ctx, stance, move);
}

async function moldGoto(bot, ctx, stance, move) {
  if (moldStanceCurrent(bot, stance)) return { ok: true, moved: false };
  if (move.moved) return { ok: false, deferred: true, why: "already moved this beat" };
  // m2m4: move with the same live primitive the portal stage uses
  // (actions.js:executeAction -> pathfinder GoalNear). The planner ctx
  // (goal-planner.js:baseCtx) carries no executeAction, so it can only be an
  // optional override for tests — never a hard requirement. Requiring it here
  // turned every approach beat into "no goto action: ctx.executeAction is
  // missing" on the live server.
  const action = typeof ctx?.executeAction === "function" ? ctx.executeAction : liveExecuteAction;
  if (!moldSpendGoto(ctx)) return { ok: false, deferred: true, reason: "goto-budget", why: "goto budget spent" };
  const mold = ctx?.state?._lavaMold || null;
  let target = stance;
  if (mold && !stance?.shoreKey && !stance?.stairEntry) {
    const p = bot?.entity?.position;
    const entry = moldStairEntry(bot, mold, ctx?.state);
    if (p && entry && !moldWorkStandBanned(ctx?.state, entry) && !moldStanceNear(bot, entry, Number(entry.tol) || 1.0)) {
      const far = Math.hypot(Number(stance.x) - Number(p.x), Number(stance.z) - Number(p.z)) > 7;
      if (far) target = entry;
    }
  }
  const p = bot?.entity?.position;
  const flat = p ? Math.hypot(Number(target.x) - Number(p.x), Number(target.z) - Number(p.z)) : 99;
  const dy = p ? Math.abs(Number(target.y) - Number(p.y)) : 99;
  const local = flat <= 2.5 && dy <= 1.0;
  const range = Number(target?.range) || (local ? 0.75 : flat <= 12 ? 0.9 : 1.0);
  const timeoutMs = local ? 2500 : flat <= 12 ? 4000 : 4500;
  // m2b3: a wet stance is not a footing. Refuse the walk before the body can
  // enter deep water; the site survives and the next selection stays dry.
  const workStand = !target.shoreKey && target.kind !== "shore" && !moldShoreishStance(ctx?.state, target);
  if ((target.shoreKey || target.kind === "shore" || target.kind === "evac") && moldLavaEdgeUnsafe(bot, target.x, target.y, target.z)) { moldBanUnsafeRoute(ctx?.state, target, `${moldStandKey(target)} lava-edge`, ctx?.log); return { ok: false, deferred: true, reason: "unsafe-route", why: "destination stance is at a lava edge" }; }
  if (!moldLocalDestSafe(bot, { x: Math.floor(Number(target.x)), y: Math.floor(Number(target.y)), z: Math.floor(Number(target.z)) })) {
    moldBanWetStance(ctx?.state, target);
    return { ok: false, deferred: true, reason: "wet-stance", why: "destination stance is not dry" };
  }
  const result = await moldGuardedGoto(bot, ctx, action, { type: "goto", x: target.x, y: target.y, z: target.z, range, timeoutMs });
  if (result?.unsafeEdge) { moldStopLavaGoal(bot); moldBanUnsafeRoute(ctx?.state, target, result.unsafeEdge, ctx?.log); return { ok: false, deferred: true, reason: "unsafe-route", why: `unsafe path ${result.unsafeEdge}`, unsafeEdge: result.unsafeEdge }; }
  if (result && result.ok === false) {
    const why = result.message || "goto refused";
    const timedOut = result.reason === "pathfinder_timeout" || /timeout/i.test(why);
    const posNow = bot?.entity?.position;
    const rough = timedOut || /goal superseded|no path|no route/i.test(why);
    const dangerous = moldInLavaContact(bot) || (posNow && moldLavaEdgeUnsafe(bot, posNow.x, posNow.y, posNow.z)) || moldLavaEdgeUnsafe(bot, target.x, target.y, target.z);
    const shoreStance = !!target.shoreKey || target.kind === "shore" || target.kind === "evac";
    if (dangerous || (rough && shoreStance)) {
      moldStopLavaGoal(bot);
      const edge = `${posNow ? `${Math.floor(posNow.x)},${Math.floor(posNow.y)},${Math.floor(posNow.z)}` : "-"}->${moldStandKey(target)}${dangerous ? " lava-edge" : " timeout"}`;
      if (dangerous) moldBanUnsafeRoute(ctx?.state, target, edge, ctx?.log);
      else if (target.shoreKey) { const mo = ctx?.state?._lavaMold, standToo = Number(mo?.pit) > 0 || Number(mo?.wet) > 0 || (mo?.scooped?.length || 0) > 0; moldBanLavaScoop(ctx?.state, target.srcKey || null, target.shoreKey, { ...(standToo ? { standToo: true } : {}), ttl: MOLD_LAVA_EDGE_BAN_MS }); try { ctx?.log?.(`[mold] unsafe-route edge=${edge} srcKey=${target.srcKey || "-"} shoreKey=${target.shoreKey || "-"}`); } catch { /* diagnostics only */ } }
      else moldBanUnsafeRoute(ctx?.state, target, edge, ctx?.log);
      return { ok: false, deferred: true, reason: "unsafe-route", why: `${why} at a lava edge`, timeout: timedOut };
    }
    if (/deep water|wet|shallow/i.test(why)) {
      if (local || (workStand && flat <= 4 && dy <= 1)) {
        const manual = await moldManualLocalStep(bot, ctx, target);
        if (manual.unsafe) { moldBanUnsafeRoute(ctx?.state, target, manual.why, ctx?.log); return { ok: false, deferred: true, reason: "unsafe-route", why: manual.why, unsafeEdge: manual.why }; } if (manual.ok) { move.moved = true; return { ok: true, moved: true, manual: true }; }
      }
      moldBanWetStance(ctx?.state, target);
      return { ok: false, deferred: true, reason: "wet-route", why };
    }
    if (local || (timedOut && flat <= 4 && dy <= 2) || (workStand && flat <= 4 && dy <= 1)) {
      const manual = await moldManualLocalStep(bot, ctx, target);
      if (manual.unsafe) { moldBanUnsafeRoute(ctx?.state, target, manual.why, ctx?.log); return { ok: false, deferred: true, reason: "unsafe-route", why: manual.why, unsafeEdge: manual.why }; } if (manual.ok) { move.moved = true; return { ok: true, moved: true, manual: true }; }
    }
    if ((timedOut || /no path|no route|goal superseded/i.test(why)) && (workStand || target.shoreKey || target.kind === "shore" || moldShoreishStance(ctx?.state, target))) {
      moldStopLavaGoal(bot);
      if (workStand) {
        moldBanWorkStand(ctx?.state, target);
        moldBanWorkApproach(ctx?.state, target);
      } else if (target.shoreKey) {
        moldBanLavaScoop(ctx?.state, target.srcKey || null, target.shoreKey, { standToo: true });
      }
    }
    return { ok: false, blocked: true, timeout: timedOut, why };
  }
  if (!moldStanceNear(bot, target, Number(target?.tol) || 0.8)) {
    if (local) {
      const manual = await moldManualLocalStep(bot, ctx, target);
      if (manual.unsafe) { moldBanUnsafeRoute(ctx?.state, target, manual.why, ctx?.log); return { ok: false, deferred: true, reason: "unsafe-route", why: manual.why, unsafeEdge: manual.why }; } if (manual.ok) { move.moved = true; return { ok: true, moved: true, manual: true }; }
    }
    return { ok: false, blocked: true, why: "goto did not land on the stance" };
  }
  move.moved = true;
  return { ok: true, moved: true };
}

// Scooping is chosen dynamically from the live lava state: every remaining
// source (lava + metadata/level 0) is paired with any dry, safe stand on the
// lake perimeter whose 3D eye ray reaches it within 4.0m without a solid brow
// in the way. Bad pairs are banned for 120s instead of pinning one shore cell.
function moldLiveLavaSources(bot, mold) {
  const base = (Array.isArray(mold?.pool?.sources) ? mold.pool.sources : []).map(posOf).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const p of base) {
    for (let dx = -2; dx <= 2; dx += 1) {
      for (let dz = -2; dz <= 2; dz += 1) {
        if (Math.hypot(dx, dz) > 2.5) continue;
        for (let dy = -1; dy <= 1; dy += 1) {
          const x = p.x + dx, y = p.y + dy, z = p.z + dz;
          const key = `${x},${y},${z}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!moldLavaSource(blockAt(bot, x, y, z))) continue;
          out.push({ x, y, z, key });
        }
      }
    }
  }
  return out;
}

function moldDryShoreStands(bot, poolSources, state = null) {
  const seen = new Set();
  const out = [];
  for (const s of poolSources) {
    for (let dx = -SHORE_SEARCH_RADIUS; dx <= SHORE_SEARCH_RADIUS; dx += 1) {
      for (let dz = -SHORE_SEARCH_RADIUS; dz <= SHORE_SEARCH_RADIUS; dz += 1) {
        if (Math.hypot(dx, dz) > SHORE_SEARCH_RADIUS + 0.5) continue;
        for (const dy of [-1, 0, 1, 2, 3]) {
          const x = s.x + dx, y = s.y + dy, z = s.z + dz;
          const key = `${x},${y},${z}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!moldLocalFootingSafe(bot, { x, y, z })) continue;
          if (moldLavaEdgeUnsafe(bot, x, y, z)) { const f = moldFeet(bot); if (state && f && f.x === x && f.y === y && f.z === z) moldBanLavaScoop(state, null, key, { standToo: true, ttl: MOLD_LAVA_EDGE_BAN_MS }); continue; }
          out.push({ x, y, z, key, eye: new Vec3(x + 0.5, y + MOLD_EYE_HEIGHT, z + 0.5) });
        }
      }
    }
  }
  return out;
}

function moldLavaRayBlocked(bot, eye, src, aimY = Number(src.y) + 0.5) {
  const dx = src.x + 0.5 - eye.x, dy = Number(aimY) - eye.y, dz = src.z + 0.5 - eye.z;
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 0.05)) return true;
  const steps = Math.max(4, Math.ceil(len * 10));
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const x = Math.floor(eye.x + dx * t), y = Math.floor(eye.y + dy * t), z = Math.floor(eye.z + dz * t);
    if (x === src.x && y === src.y && z === src.z) return false;
    const b = blockAt(bot, x, y, z);
    if (!b || moldCellIsSolid(b)) return true;
  }
  return false;
}

async function moldLavaVisibleFrom(bot, eye, src, maxDist) {
  if (!(moldCenter(src).distanceTo(eye) <= maxDist + 0.001)) return { ok: false };
  for (const aimY of [Number(src.y) + 0.5, Number(src.y) + 0.9]) {
    const delta = new Vec3(Number(src.x) + 0.5, aimY, Number(src.z) + 0.5).subtract(eye);
    const distance = delta.norm();
    if (moldLavaRayBlocked(bot, eye, src, aimY)) continue;
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / distance), Math.max(0.05, distance - 0.05));
    if (hit && moldCellIsSolid(hit)) continue;
    if (!moldFluidRayReaches(bot, eye, src, distance, aimY)) continue;
    return { ok: true, distance, aimY };
  }
  return { ok: false };
}

async function moldLavaAimOk(bot, eye, src, maxDist) {
  const vis = await moldLavaVisibleFrom(bot, eye, src, maxDist);
  if (!vis.ok) {
    const distance = moldCenter(src).distanceTo(eye);
    return { ok: false, distance, why: distance > maxDist + 0.001 ? "out of reach" : "brow" };
  }
  return { ok: true, distance: vis.distance, aimY: vis.aimY };
}

function moldSourceHasStand(state, src, stands) {
  return stands.some((s) => !moldScoopBanned(state, src.key, s.key)
    && moldCenter(src).distanceTo(s.eye) <= MOLD_SCOOP_STAND_REACH + 0.001);
}

async function moldScoopLavaOnce(bot, ctx, options, cell, minCount = 1) {
  const equip = await ensureMoldItemEquipped(bot, new Set(["bucket"]), ["bucket"], { ctx, options });
  if (!equip.ok || equip.held !== "bucket") return { ok: false, why: "empty bucket missing for the lava scoop" };
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    if (moldCount(bot, "bucket") <= 0) {
      const again = await ensureMoldItemEquipped(bot, new Set(["bucket"]), ["bucket"], { ctx, options });
      if (!again.ok || again.held !== "bucket") return { ok: false, why: "empty bucket missing for the lava scoop" };
    }
    const aim = await moldAimFluidSource(bot, cell, { reach: MOLD_SCOOP_REACH });
    if (!aim.ok) return { ok: false, aim: true, why: `lava scoop aim: ${aim.why}` };
    await moldSleep(ctx, options, Number(options?.aimSettleMs) || 45);
    if (!(await moldActivate(bot))) return { ok: false, aim: true, why: "lava scoop activate failed" };
    const got = await moldAwaitItem(bot, "lava_bucket", ctx, options, 350, 50, minCount);
    if (got && moldCount(bot, "lava_bucket") >= minCount) return { ok: true };
  }
  return { ok: false, noItem: true, why: "lava_bucket not confirmed after scoop" };
}

function moldScaffoldScoopSpots(bot, live, used) {
  const out = [];
  for (const src of live) {
    if (used.has(src.key)) continue;
    for (let dx = -4; dx <= 4; dx += 1) {
      for (let dz = -4; dz <= 4; dz += 1) {
        if (Math.hypot(dx, dz) > 4.5) continue;
        for (let dy = 0; dy <= 3; dy += 1) {
          const c = { x: src.x + dx, y: src.y + dy, z: src.z + dz };
          const b = blockAt(bot, c.x, c.y, c.z);
          if (!b || (!moldAir(b) && !moldSoft(b)) || moldFluid(b) || moldHot(b)) continue;
          const foot = blockAt(bot, c.x, c.y + 1, c.z);
          const head = blockAt(bot, c.x, c.y + 2, c.z);
          if (!foot || !head || foot.boundingBox === "block" || head.boundingBox === "block") continue;
          if (moldFluid(foot) || moldHot(foot) || moldFluid(head) || moldHot(head)) continue;
          if (!NEIGHBOUR_FACES.some(([fx, fy, fz]) => moldCellIsSolid(blockAt(bot, c.x + fx, c.y + fy, c.z + fz)))) continue;
          const eye = new Vec3(c.x + 0.5, c.y + 1 + MOLD_EYE_HEIGHT, c.z + 0.5);
          const d = moldCenter(src).distanceTo(eye);
          if (!(d <= MOLD_SCOOP_STAND_REACH + 0.001)) continue;
          if (moldLavaRayBlocked(bot, eye, src)) continue;
          if (!moldFluidRayReaches(bot, eye, src, d)) continue;
          out.push({ cell: c, src, d });
        }
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

async function moldPlaceScoopScaffold(bot, ctx, mold, options, move, live, used, stands) {
  const placed = Array.isArray(mold.scoopScaffold) ? mold.scoopScaffold : (mold.scoopScaffold = []);
  if (placed.length >= 2) return { state: "none" };
  for (const spot of moldScaffoldScoopSpots(bot, live, used).slice(0, 8)) {
    if (moldProtectedAuxCell(moldGeometry(mold), spot.cell)) continue;
    const key = `${spot.cell.x},${spot.cell.y},${spot.cell.z}`;
    if (placed.includes(key)) continue;
    let stance = null;
    const curEye = moldEye(bot);
    if (curEye && (await moldVisiblePlacementFace(bot, spot.cell, curEye))) stance = { current: true };
    if (!stance) {
      for (const sh of stands) {
        if (moldScoopBanned(ctx?.state, null, sh.key)) continue;
        if (moldCenter(spot.cell).distanceTo(sh.eye) > MOLD_REACH + 0.001) continue;
        if (!(await moldVisiblePlacementFace(bot, spot.cell, sh.eye))) continue;
        stance = { x: sh.x + 0.5, y: sh.y, z: sh.z + 0.5, kind: "shore", shoreKey: sh.key, range: 0.5, tol: 0.6 };
        break;
      }
    }
    if (!stance) continue;
    if (!stance.current && !moldStanceCurrent(bot, stance)) {
      const moved = await moldGoto(bot, ctx, stance, move);
      if (!moved.ok) return { state: moved.reason === "unsafe-route" ? "unsafe" : moved.reason === "goto-budget" ? "budget" : "blocked", why: moved.why, unsafeEdge: moved.unsafeEdge };
      return { state: "moved" };
    }
    const item = moldScaffoldItem(bot);
    if (!item) return { state: "none" };
    const res = await moldPlaceSolid(bot, spot.cell, item, ctx, options, move);
    if (res.ok) {
      placed.push(key);
      mold.built = (Number(mold.built) || 0) + 1;
      moldCommit(ctx, mold);
      return { state: "placed" };
    }
  }
  return { state: "none" };
}

async function moldScoopSource(bot, ctx, mold, options, move) {
  const state = ctx?.state || {};
  const used = new Set(Array.isArray(mold.scooped) ? mold.scooped : []);
  const eye = moldEye(bot);
  if (!eye) return { ok: false, fail: "no eye" };
  const live = moldLiveLavaSources(bot, mold);
  const poolSources = (mold?.pool?.sources || []).map(posOf).filter(Boolean);
  const direct = [];
  for (const src of live) {
    if (used.has(src.key) || moldScoopBanned(state, src.key, null)) continue;
    const d = moldCenter(src).distanceTo(eye);
    if (!(d <= MOLD_SCOOP_VERIFY_REACH + 0.001)) continue;
    direct.push({ src, d });
  }
  direct.sort((a, b) => a.d - b.d);
  const wantDouble = remainingMoldCasts(mold) >= 2 && moldCount(bot, "bucket") >= 2;
  for (const cand of direct) {
    if (!(await moldLavaAimOk(bot, eye, cand.src, MOLD_SCOOP_VERIFY_REACH)).ok) continue;
    const res = await moldScoopLavaOnce(bot, ctx, options, cand.src);
    if (res.ok) {
      const loot = [cand.src];
      if (wantDouble && moldCount(bot, "bucket") >= 1 && moldCount(bot, "lava_bucket") < 2) {
        const eye2 = moldEye(bot) || eye;
        const skip = new Set([...used, cand.src.key]);
        for (const c2 of direct) {
          if (loot.length >= 2) break;
          if (skip.has(c2.src.key) || moldScoopBanned(state, c2.src.key, null) || moldCount(bot, "bucket") <= 0) continue;
          if (!(await moldLavaAimOk(bot, eye2, c2.src, MOLD_SCOOP_VERIFY_REACH)).ok) continue;
          if ((await moldScoopLavaOnce(bot, ctx, options, c2.src, 2)).ok) {
            loot.push(c2.src);
            skip.add(c2.src.key);
            break;
          }
        }
      }
      mold.scooped = [...new Set([...used, ...loot.map((src) => src.key)])];
      mold.pit = (Number(mold.pit) || 0) + loot.length;
      mold.sub = 0;
      mold.scoopFails = {};
      mold.scoopRepos = null;
      const extra = loot[1] ? ` (+ ${loot[1].x},${loot[1].y},${loot[1].z})` : "";
      return { ok: true, scooped: cand.src, message: `scooped lava at ${cand.src.x},${cand.src.y},${cand.src.z}${extra}` };
    }
    if (res.noItem) {
      moldBanLavaScoop(state, cand.src.key, null, { sourceToo: true });
    } else if (moldNoteScoopFail(mold, `direct:${cand.src.key}`) >= 2) {
      const stands = moldDryShoreStands(bot, poolSources, state);
      moldBanLavaScoop(state, cand.src.key, null, { sourceToo: !moldSourceHasStand(state, cand.src, stands) });
    }
    moldCommit(ctx, mold);
  }
  const stands = moldDryShoreStands(bot, poolSources, state);
  for (let tries = 0; tries < 6; tries += 1) {
    const prev = mold.scoopRepos;
    const minFrom = prev && Number(prev.n) >= 1 ? { x: prev.x, z: prev.z, dist: 1.5 } : null;
    const sources = live.filter((s) => !used.has(s.key) && !moldScoopBanned(state, s.key, null));
    const me = bot?.entity?.position;
    const cand = [];
    for (const src of sources) {
      for (const stand of stands) {
        if (moldScoopBanned(state, src.key, stand.key)) continue;
        if (minFrom && Math.hypot(stand.x - minFrom.x, stand.z - minFrom.z) < minFrom.dist) continue;
        const d = moldCenter(src).distanceTo(stand.eye);
        if (!(d <= MOLD_SCOOP_STAND_REACH + 0.001)) continue;
        const near = me ? Math.hypot(Number(me.x) - (stand.x + 0.5), Number(me.z) - (stand.z + 0.5)) : d;
        const rank = near * 0.5 + (me ? Math.abs(Number(me.y) - stand.y) * 3 : 0);
        cand.push({ src, stand, d, near, rank });
      }
    }
    cand.sort((a, b) => a.rank - b.rank || a.d - b.d);
    let choice = null;
    for (const c of cand.slice(0, 120)) {
      if (!(await moldLavaAimOk(bot, c.stand.eye, c.src, MOLD_SCOOP_STAND_REACH)).ok) continue;
      choice = c;
      break;
    }
    if (!choice) {
      const scaf = await moldPlaceScoopScaffold(bot, ctx, mold, options, move, live, used, stands);
      if (scaf.state === "placed") return { ok: false, deferred: true, why: "placed a dry scoop scaffold at the lake edge" };
      if (scaf.state === "moved") return { ok: false, deferred: true, why: "moved to place a dry scoop scaffold" };
      if (scaf.state === "unsafe") return { ok: false, deferred: true, reason: "unsafe-route", why: scaf.why, unsafeEdge: scaf.unsafeEdge }; if (scaf.state === "blocked") return { ok: false, deferred: true, why: scaf.why || "scoop scaffold blocked" };
      if (scaf.state === "budget") return { ok: false, deferred: true, why: "goto budget spent" };
      break;
    }
    const stance = {
      x: choice.stand.x + 0.5, y: choice.stand.y, z: choice.stand.z + 0.5,
      kind: "shore", shoreKey: choice.stand.key, srcKey: choice.src.key,
      range: 0.5, tol: 0.6,
    };
    const before = bot?.entity?.position;
    const p0 = before ? { x: Number(before.x), y: Number(before.y), z: Number(before.z) } : null;
    const moved = await moldGoto(bot, ctx, stance, move);
    if (!moved.ok) {
      if (moved.reason !== "goto-budget") {
        const n = moldNoteScoopFail(mold, `goto:${choice.stand.key}`);
        if (n >= 2) {
          moldBanLavaScoop(state, choice.src.key, choice.stand.key, {
            standToo: true,
            sourceToo: !moldSourceHasStand(state, choice.src, stands),
          });
          delete mold.scoopFails[`goto:${choice.stand.key}`];
        }
        moldCommit(ctx, mold);
      }
      return { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why || "scoop stance" };
    }
    const after = bot?.entity?.position;
    const disp = p0 && after ? Math.hypot(Number(after.x) - p0.x, Number(after.y) - p0.y, Number(after.z) - p0.z) : 0;
    if (disp < 0.6) {
      moldBanLavaScoop(state, choice.src.key, choice.stand.key, {
        standToo: true,
        sourceToo: !moldSourceHasStand(state, choice.src, stands),
      });
      mold.scoopFails = {};
      moldCommit(ctx, mold);
      if (move.moved) return { ok: false, deferred: true, why: `lava scoop stance stalled at ${stance.shoreKey} — switching shore` };
      continue;
    }
    const sameNear = prev && Math.hypot(choice.stand.x - Number(prev.x), choice.stand.z - Number(prev.z)) < 1.5;
    const n = sameNear ? (Number(prev.n) || 0) + 1 : 1;
    if (n > 2) {
      moldBanLavaScoop(state, choice.src.key, choice.stand.key, {
        standToo: true,
        sourceToo: !moldSourceHasStand(state, choice.src, stands),
      });
      mold.scoopRepos = { x: choice.stand.x, z: choice.stand.z, n: 0 };
      moldCommit(ctx, mold);
      if (move.moved) return { ok: false, deferred: true, why: "lava scoop reposition stalled — switching shore" };
      continue;
    }
    mold.scoopRepos = { x: choice.stand.x, z: choice.stand.z, n };
    moldCommit(ctx, mold);
    return { ok: true, moved: true, message: "repositioned for a lava scoop" };
  }
  return { ok: false, fail: "no reachable lava source left in the chosen pool" };
}

function moldCommit(ctx, mold) {
  if (!ctx?.state || typeof ctx.state !== "object") return;
  ctx.state._lavaMold = {
    ...mold,
    pool: mold.pool ? { ...mold.pool, sources: (mold.pool.sources || []).map((s) => ({ x: s.x, y: s.y, z: s.z })) } : null,
    scooped: [...(mold.scooped || [])],
    placed: [...(mold.placed || [])],
    steps: mold.steps,
  };
}

export const MOLD_REACH_FAIL_LIMIT = 3;
export const MOLD_REACH_SITE_BAN_MS = 180 * 1000;

function moldRefusal(ctx, mold, why, options = {}) {
  const state = ctx?.state || {};
  const key = moldSiteKey(mold);
  const text = String(why || "");
  if (/no reachable reference face|unreachable from the front terrace/i.test(text)) {
    if (!state._moldReachFails || typeof state._moldReachFails !== "object") state._moldReachFails = {};
    const cellMatch = text.match(/(-?\d+),(-?\d+),(-?\d+)/);
    const cellKey = cellMatch ? `${cellMatch[1]},${cellMatch[2]},${cellMatch[3]}` : "shape";
    const failKey = `${key}:${cellKey}`;
    const n = (Number(state._moldReachFails[failKey]) || 0) + 1;
    state._moldReachFails[failKey] = n;
    if (n >= MOLD_REACH_FAIL_LIMIT) {
      banMoldSite(state, mold, MOLD_REACH_SITE_BAN_MS);
      delete state._lavaMold;
      delete state._lavaMoldIdle;
      delete state._moldReachFails[failKey];
      return {
        ok: true,
        banned: true,
        bannedMs: MOLD_REACH_SITE_BAN_MS,
        message: `lava mold: site ${key} reach failure ${n}x (${why}) — banned 180s, rotating with buckets kept`,
        i: Number(mold.i) || 0,
        wet: Number(mold.wet) || 0,
        pit: Number(mold.pit) || 0,
      };
    }
    return {
      ok: true,
      message: `lava mold: ${why} at ${key} (reach retry ${n}/${MOLD_REACH_FAIL_LIMIT})`,
      retry: true,
      i: Number(mold.i) || 0,
      wet: Number(mold.wet) || 0,
      pit: Number(mold.pit) || 0,
    };
  }
  if (!state._moldStepFails || typeof state._moldStepFails !== "object") state._moldStepFails = {};
  const limit = Math.max(4, Number(options?.failureLimit) || 4);
  const n = (Number(state._moldStepFails[key]) || 0) + 1;
  state._moldStepFails[key] = n;
  if (n >= limit) {
    banMoldSite(state, mold);
    delete state._lavaMold;
    return { ok: false, message: `lava mold: site ${key} failed ${n}x (${why}) — banned`, banned: true, i: Number(mold.i) || 0 };
  }
  return { ok: true, message: `lava mold: ${why} at ${key} (retry ${n}/${limit})`, retry: true, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 };
}
function moldResetStepFails(ctx, mold) {
  const state = ctx?.state;
  const key = moldSiteKey(mold);
  if (state && typeof state === "object" && state._moldStepFails && key) delete state._moldStepFails[key];
}

// A beat that neither moved nor changed the mold is the only kind that may
// strike. The counter is per site, so a new pad starts clean.
function moldNoteIdle(ctx, mold, detail, reason) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  if (!state) return { key: null, n: 0 };
  const key = moldSiteKey(mold);
  const prev = state._lavaMoldIdle && typeof state._lavaMoldIdle === "object" ? state._lavaMoldIdle : null;
  const n = prev && prev.key === key ? (Number(prev.n) || 0) + 1 : 1;
  state._lavaMoldIdle = {
    key,
    n,
    reason: String(reason || "reposition"),
    detail: String(detail || "").slice(0, 160),
    at: Date.now(),
  };
  return state._lavaMoldIdle;
}

function moldResetIdle(ctx) {
  const state = ctx?.state;
  if (state && typeof state === "object" && state._lavaMoldIdle) delete state._lavaMoldIdle;
}
function moldProgressSignature(bot, mold) {
  return `${Number(mold?.i) || 0}:${Number(mold?.built) || 0}:${Number(mold?.dug) || 0}:${Number(mold?.wet) || 0}:${Number(mold?.pit) || 0}:${(mold?.placed || []).length}:${(mold?.scooped || []).length}:${moldRingObsidianCount(bot, mold)}`;
}
function moldNoteDeferredFailure(ctx, mold, bot) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null, key = moldSiteKey(mold);
  if (!state || !key) return { n: 0, key: null, banned: false };
  const sig = moldProgressSignature(bot, mold), fails = state._lavaMoldDeferredFails && typeof state._lavaMoldDeferredFails === "object" ? state._lavaMoldDeferredFails : (state._lavaMoldDeferredFails = {}), sigs = state._lavaMoldDeferredSig && typeof state._lavaMoldDeferredSig === "object" ? state._lavaMoldDeferredSig : (state._lavaMoldDeferredSig = {});
  const n = (sigs[key] === sig ? (Number(fails[key]) || 0) : 0) + 1;
  sigs[key] = sig; fails[key] = n;
  if (n >= 4) { banMoldSite(state, mold); delete fails[key]; delete sigs[key]; delete state._lavaMold; delete state._lavaMoldIdle; return { n, key, banned: true }; }
  return { n, key, banned: false };
}
function moldResetDeferredFailures(ctx, mold) {
  const state = ctx?.state, key = moldSiteKey(mold);
  if (state && typeof state === "object" && key) { if (state._lavaMoldDeferredFails) delete state._lavaMoldDeferredFails[key]; if (state._lavaMoldDeferredSig) delete state._lavaMoldDeferredSig[key]; }
}

function moldWorkStance(bot, mold, options = {}, { allowFrame = false } = {}) {
  const candidates = moldStanceCandidates(mold, { planned: false, bot });
  const prefs = candidates.filter((s) => s.kind === "corridor" || (allowFrame && s.kind === "frame"));
  if (!prefs.length) return null;
  const ordered = [...prefs].sort((a, b) => {
    const da = Math.hypot(Number(bot?.entity?.position?.x ?? 0) - a.x, Number(bot?.entity?.position?.z ?? 0) - a.z);
    const db = Math.hypot(Number(bot?.entity?.position?.x ?? 0) - b.x, Number(bot?.entity?.position?.z ?? 0) - b.z);
    return da - db;
  });
  return ordered[0] || null;
}

// A build column must be worked from the stance directly in front of it: the
// freshly placed neighbour in an adjacent column otherwise crosses the ray to
// the reference top face. Corridor first, the frame plane as the fallback.
function moldAlignedWorkStance(bot, mold, u) {
  const candidates = moldStanceCandidates(mold, { planned: false, bot });
  const same = candidates.filter((s) => (s.kind === "corridor" || s.kind === "frame") && s.u === Number(u));
  const pick = same.find((s) => s.kind === "corridor") || same.find((s) => s.kind === "frame");
  return pick || null;
}

// A surface stance is any dry cell whose floor is not one of the pending grade
// cells. It lets Phase A work from the slope above the frame instead of
// requiring the raw corridor to be walkable before anything has been dug.
function moldPrepStances(bot, mold) {
  const geom = moldGeometry(mold);
  if (!geom) return [];
  const blockedFloors = new Set();
  const grade = mold.grade && mold.grade.v === 1 ? mold.grade : null;
  if (grade) {
    for (const d of grade.digs || []) blockedFloors.add(`${d.x},${d.y},${d.z}`);
    for (const f of grade.fills || []) {
      const live = blockAt(bot, f.x, f.y, f.z);
      if (!moldCellIsSolid(live)) blockedFloors.add(`${f.x},${f.y},${f.z}`);
    }
  }
  const seen = new Set();
  const out = [];
  const add = (cell, kind) => {
    const key = `${cell.x},${cell.y},${cell.z}`;
    if (seen.has(key)) return;
    const foot = blockAt(bot, cell.x, cell.y, cell.z);
    const head = blockAt(bot, cell.x, cell.y + 1, cell.z);
    const floor = blockAt(bot, cell.x, cell.y - 1, cell.z);
    if (!moldCellIsSolid(floor)) return;
    if (!moldAir(foot) && !moldSoft(foot)) return;
    if (!moldAir(head) && !moldSoft(head)) return;
    if (moldFluid(foot) || moldHot(foot) || moldHot(head)) return;
    if (blockedFloors.has(`${cell.x},${cell.y - 1},${cell.z}`)) return;
    seen.add(key);
    out.push({
      id: `${kind}:${key}`,
      kind,
      x: cell.x + 0.5,
      y: cell.y,
      z: cell.z + 0.5,
      eye: new Vec3(cell.x + 0.5, cell.y + MOLD_EYE_HEIGHT, cell.z + 0.5),
    });
  };
  for (const stance of moldStanceCandidates(mold, { planned: false, bot })) {
    add({ x: Math.floor(stance.cell.x), y: Math.floor(stance.cell.y), z: Math.floor(stance.cell.z) }, stance.kind);
  }
  const cx = geom.axis === "x" ? geom.ox + 1.5 : geom.ox + 0.5;
  const cz = geom.axis === "x" ? geom.oz + 0.5 : geom.oz + 1.5;
  for (let x = Math.floor(cx) - MOLD_PREP_RADIUS; x <= Math.ceil(cx) + MOLD_PREP_RADIUS; x += 1) {
    for (let z = Math.floor(cz) - MOLD_PREP_RADIUS; z <= Math.ceil(cz) + MOLD_PREP_RADIUS; z += 1) {
      for (let y = geom.oy - 2; y <= geom.oy + MOLD_TERRACE_MAX - 1; y += 1) {
        add({ x, y, z }, "surface");
      }
    }
  }
  const me = bot?.entity?.position;
  out.sort((a, b) => {
    const da = me ? Math.hypot(Number(me.x) - a.x, Number(me.z) - a.z) : 0;
    const db = me ? Math.hypot(Number(me.x) - b.x, Number(me.z) - b.z) : 0;
    return da - db;
  });
  return out;
}

function moldPrepStanceFor(bot, stances, target, state = null, geom = null, excludeProtected = false) {
  const center = moldCenter(target);
  let best = null;
  for (const stance of stances) {
    if (state && moldWorkStandBanned(state, stance)) continue;
    if (excludeProtected && geom && moldProtectedAuxCell(geom, { x: Math.floor(Number(stance.x)), y: Math.floor(Number(stance.y)), z: Math.floor(Number(stance.z)) })) continue;
    const current = moldStanceCurrent(bot, stance);
    // A live stance may be up to 0.8m off its nominal centre; reach must be
    // measured from the real eye or the dig/place contract lies.
    const eye = current ? moldEye(bot) || stance.eye : stance.eye;
    const d = center.distanceTo(eye);
    if (!(d <= MOLD_REACH - 0.12)) continue;
    const p = bot?.entity?.position;
    const flat = p ? Math.hypot(Number(p.x) - stance.x, Number(p.z) - stance.z) : 99;
    const dy = p ? Math.abs(Number(p.y) - stance.y) : 99;
    const local = flat <= 4 && dy <= 1 && moldLocalPathSafe(bot, stance);
    const score = d - (current ? 5 : 0) + moldStandNearScore(bot, stance) - (local ? 1.5 : 0);
    if (!best || score < best.score) best = { ...stance, eye, reach: d, score };
  }
  return best;
}

// m2m9: a support fill prefers a visible side wall at its own level, then the
// floor below. The stance must be outside the target AABB so placing never
// starts on the bot's own feet.
async function moldPlacementFace(bot, cell, eye, maxReach = MOLD_REACH) {
  if (!eye) return null;
  const dirs = [
    [[1, 0, 0], MOLD_FACE_WEST, new Vec3(-1, 0, 0)],
    [[-1, 0, 0], MOLD_FACE_EAST, new Vec3(1, 0, 0)],
    [[0, 0, 1], MOLD_FACE_NORTH, new Vec3(0, 0, -1)],
    [[0, 0, -1], MOLD_FACE_SOUTH, new Vec3(0, 0, 1)],
    [[0, -1, 0], MOLD_FACE_TOP, new Vec3(0, 1, 0)],
    [[0, 1, 0], MOLD_FACE_BOTTOM, new Vec3(0, -1, 0)],
  ];
  let best = null;
  for (let i = 0; i < dirs.length; i += 1) {
    const [[dx, dy, dz], face, faceVec] = dirs[i];
    const refPos = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
    const ref = blockAt(bot, refPos.x, refPos.y, refPos.z);
    if (!moldCellIsSolid(ref)) continue;
    const facePoint = new Vec3(refPos.x + 0.5, refPos.y + 0.5, refPos.z + 0.5).add(faceVec.clone().scale(0.5));
    const distance = facePoint.distanceTo(eye);
    if (!(distance <= maxReach + 0.001)) continue;
    const delta = facePoint.clone().subtract(eye);
    const len = delta.norm();
    if (!(len > 0.01)) continue;
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / len), len + 0.5);
    const hitPos = hit ? moldOwnerCell(hit) : null;
    if (!hitPos || hitPos.x !== refPos.x || hitPos.y !== refPos.y || hitPos.z !== refPos.z) continue;
    if (Number(hit.face) !== face) continue;
    const score = dy === 0 ? 0 : dy === -1 ? 1 : 2;
    if (best == null || score < best) best = score;
    if (best === 0) break;
  }
  return best;
}

async function moldPrepFillStance(bot, stances, target) {
  const center = moldCenter(target);
  const reach = Math.min(MOLD_REACH - 0.12, 4.0);
  let best = null;
  for (const stance of stances) {
    if (moldHitboxOverlapsCell({
      entity: { position: { x: stance.x, y: stance.y, z: stance.z } },
      width: bot?.width,
      height: bot?.height,
    }, target)) continue;
    const current = moldStanceCurrent(bot, stance);
    const eye = current ? moldEye(bot) || stance.eye : stance.eye;
    const d = center.distanceTo(eye);
    if (!(d <= reach)) continue;
    const face = await moldPlacementFace(bot, target, eye, reach);
    if (face == null) continue;
    const score = d + face * 0.4 - (current ? 5 : 0);
    if (!best || score < best.score) best = { ...stance, eye, reach: d, score };
  }
  return best;
}

function moldGradeToolNames(name) {
  return /_(log|wood|stem|hyphae)$/.test(normalizeName(name))
    ? ["stone_axe", "wooden_axe", "golden_axe", "copper_axe"]
    : ["stone_pickaxe", "wooden_pickaxe", "golden_pickaxe", "copper_pickaxe"];
}

async function moldEquipGradeTool(bot, name, ctx = null, options = null) {
  for (const tool of moldGradeToolNames(name)) {
    if (moldCount(bot, tool) > 0 && (await moldEquip(bot, tool, ctx, options))) return tool;
  }
  return null;
}

async function moldDigGrade(bot, cell, ctx = null, options = null) {
  const live = blockAt(bot, cell.x, cell.y, cell.z);
  if (moldAir(live)) return { ok: true, already: true };
  const name = normalizeName(live?.name);
  if (!moldCellIsSolid(live) || !MOLD_GRADE_CLEAR_RE.test(name)) {
    return { ok: false, why: `grading target changed to ${name || "unknown"}` };
  }
  const unsafe = moldGradeShellUnsafe(bot, cell);
  if (unsafe) return { ok: false, why: unsafe };
  if (!(await moldEquipGradeTool(bot, name, ctx, options))) return { ok: false, why: `no stone/wood tool for ${name}` };
  try {
    await bot.lookAt?.(moldCenter(cell), true);
  } catch {
    /* dig still attempted */
  }
  const dg = await moldSafeDig(bot, live);
  if (!dg.ok) return { ok: false, why: dg.why || "grading dig threw" };
  return moldAir(blockAt(bot, cell.x, cell.y, cell.z))
    ? { ok: true }
    : { ok: false, why: `grading dig did not clear ${name}` };
}

// m2m9: two consecutive no-progress beats on one support-fill cell, or three
// on the site's grading, ban the site for 180s instead of looping to STALL.
function moldNoteFillFailure(ctx, mold, detail) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  if (!state) return null;
  const key = moldSiteKey(mold) || "site";
  const match = String(detail || "").match(/(-?\d+),(-?\d+),(-?\d+)/);
  const cell = match ? `${match[1]},${match[2]},${match[3]}` : "shape";
  const fails = state._moldFillFails && typeof state._moldFillFails === "object" ? state._moldFillFails : (state._moldFillFails = {});
  const ck = `${key}:${cell}`;
  const sk = `${key}:*`;
  const nCell = (Number(fails[ck]) || 0) + 1;
  const nSite = (Number(fails[sk]) || 0) + 1;
  fails[ck] = nCell;
  fails[sk] = nSite;
  if (nCell >= 2 || nSite >= 3) {
    banMoldSite(state, mold, MOLD_REACH_SITE_BAN_MS);
    delete state._lavaMold;
    delete fails[ck];
    delete fails[sk];
    return {
      ok: false,
      banned: true,
      bannedMs: MOLD_REACH_SITE_BAN_MS,
      fail: `${detail} — site ${key} support-fill no-progress ${nCell}/${nSite}, banned 180s`,
    };
  }
  return null;
}
function moldResetFillFails(ctx, mold, cell = null) {
  const state = ctx?.state;
  if (!state || typeof state !== "object" || !state._moldFillFails) return;
  const key = moldSiteKey(mold) || "site";
  if (cell) delete state._moldFillFails[`${key}:${cell}`];
  delete state._moldFillFails[`${key}:*`];
}

async function moldPrepare(bot, ctx, mold, options, move) {
  const geom = moldGeometry(mold);
  if (!geom) return { ok: false, fail: "no mould geometry for the terrain grading" };
  if (!mold.grade || mold.grade.v !== 1) {
    const plan = moldGradePlan(bot, geom, mold.pool || options.pool || ctx.pool || null);
    if (!plan.ok) return { ok: false, fail: `site grading plan failed: ${plan.why}` };
    mold.grade = { v: 1, digs: plan.digs, fills: plan.fills, cost: plan.cost, naturalWall: plan.naturalWall };
    moldCommit(ctx, mold);
  }
  const plan = mold.grade;
  const stances = moldPrepStances(bot, mold);
  if (!stances.length) return { ok: false, fail: "no dry prep stance beside the graded site" };
  const batch = Math.max(1, Math.min(12, Number(options.gradeBatch) || 8));
  let actions = 0;
  // Clear from the top down; a falling sand/gravel column is rejected in the
  // plan, and every live dig re-checks the six neighbours before touching it.
  const digs = [...plan.digs].sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
  for (const target of digs) {
    const live = blockAt(bot, target.x, target.y, target.z);
    if (moldAir(live)) continue;
    let stance = moldPrepStanceFor(bot, stances, target, ctx?.state);
    if (!stance) return { ok: false, fail: `no prep stance reaches grading cell ${target.x},${target.y},${target.z}` };
    if (!moldStanceCurrent(bot, stance)) {
      let moved = await moldGoto(bot, ctx, stance, move);
      if (!moved.ok && moved.reason !== "goto-budget" && moved.reason !== "unsafe-route" && !move.moved && !moldShoreishStance(ctx?.state, stance)) {
        const alt = moldPrepStanceFor(bot, stances, target, ctx?.state, moldGeometry(mold), true);
        if (alt && moldStandKey(alt) !== moldStandKey(stance)) moved = await moldMoveToStand(bot, ctx, alt, move);
      }
      return moved.ok
        ? { ok: true, deferred: true, message: moved.moved ? "moved to a terrain grading stance" : null }
        : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
    }
    let dug;
    if (moldSoft(live)) {
      try {
        await bot.lookAt?.(moldCenter(target), true);
      } catch {
        /* dig still attempted */
      }
      dug = { ok: await moldDigSoft(bot, target) };
      if (!dug.ok) dug.why = `soft grading cell ${target.x},${target.y},${target.z} would not clear`;
    } else {
      dug = await moldDigGrade(bot, target, ctx, options);
    }
    moldCommit(ctx, mold);
    if (!dug.ok) return { ok: false, fail: dug.why || `grading cell ${target.x},${target.y},${target.z} would not clear` };
    mold.dug = (Number(mold.dug) || 0) + 1;
    moldResetFillFails(ctx, mold);
    actions += 1;
    if (actions >= batch) return { ok: true, deferred: true, message: "grading the mold site" };
  }
  // Ground the v=-1 row from the bottom up; the fill never enters a source or a
  // fluid cell, and a fill under the frame/stair keeps the later placeBlock
  // references valid on a slope.
  const fills = [...plan.fills].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  for (const target of fills) {
    const live = blockAt(bot, target.x, target.y, target.z);
    if (moldCellIsSolid(live)) continue;
    if (live && (moldFluid(live) || moldHot(live))) {
      return { ok: false, fail: `support fill cell ${target.x},${target.y},${target.z} holds ${normalizeName(live.name)}` };
    }
    if (poolSourceAt(mold.pool, target.x, target.y, target.z)) {
      return { ok: false, fail: `support fill cell ${target.x},${target.y},${target.z} is a lake source` };
    }
    if (moldProtectedAuxCell(geom, target)) return { ok: false, fail: `support fill cell ${target.x},${target.y},${target.z} is a protected pour/water cell` };
    const stance = await moldPrepFillStance(bot, stances, target);
    if (!stance) {
      const why = `no prep stance reaches support fill ${target.x},${target.y},${target.z}`;
      const banned = moldNoteFillFailure(ctx, mold, why);
      return banned || { ok: false, fail: why };
    }
    if (!moldStanceCurrent(bot, stance)) {
      try {
        ctx?.log?.(`[mold] fill ${target.x},${target.y},${target.z} from stance ${stance.x},${stance.y},${stance.z}`);
      } catch {
        /* diagnostics only */
      }
      const moved = await moldGoto(bot, ctx, stance, move);
      return moved.ok
        ? { ok: true, deferred: true, message: moved.moved ? "moved to a support fill stance" : null }
        : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
    }
    const item = moldScaffoldItem(bot);
    if (!item) return { ok: false, fail: "no cobblestone for the terrain support" };
    const placed = await moldPlaceSolid(bot, target, item, ctx, options, move);
    if (placed.ok) {
      mold.built = (Number(mold.built) || 0) + 1;
      moldResetFillFails(ctx, mold, `${target.x},${target.y},${target.z}`);
    }
    moldCommit(ctx, mold);
    if (!placed.ok) {
      const detail = `support fill at ${target.x},${target.y},${target.z} from ${stance.x},${stance.y},${stance.z}: ${placed.why}`;
      const banned = moldNoteFillFailure(ctx, mold, detail);
      if (banned) return banned;
      return placed.retry ? { ok: false, retry: true, why: detail } : { ok: false, fail: detail };
    }
    actions += 1;
    if (actions >= batch) return { ok: true, deferred: true, message: "grading the mold site" };
  }
  return {
    ok: true,
    done: true,
    message: `terrain graded (${plan.digs.length} digs, ${plan.fills.length} fills)`,
  };
}

function moldRowBuildStance(bot, mold, v) {
  const geom = moldGeometry(mold);
  const candidates = moldStanceCandidates(mold, { planned: false, bot }).filter((s) => s.kind !== "frame");
  let best = null;
  for (const stance of candidates) {
    if (!(stance.eye.y > geom.oy + Number(v) + 0.05)) continue;
    let maxDistance = 0;
    let ok = true;
    for (let u = 0; u <= 3; u += 1) {
      const ref = moldCellAt(geom, u, v - 1, -1);
      const topFace = new Vec3(ref.x + 0.5, ref.y + 1, ref.z + 0.5);
      const d = topFace.distanceTo(stance.eye);
      if (!(d <= MOLD_REACH + 0.001)) { ok = false; break; }
      maxDistance = Math.max(maxDistance, d);
    }
    if (!ok) continue;
    const kindPenalty = stance.kind === "corridor" || stance.kind === "ground" ? 0 : 0.15;
    const score = maxDistance + kindPenalty;
    if (!best || score < best.score) best = { ...stance, score };
  }
  return best;
}

async function moldBuildStair(bot, ctx, mold, options, move) {
  const geom = moldGeometry(mold);
  // m2m7: the lower back-wall layer v=0,1 (and v=2 when already reachable from
  // the open front terrace) is built BEFORE the stair exists, so the terrace
  // w=0/+1/+2 is unobstructed by the stair blocks.
  const base = await moldBuildWall(bot, ctx, mold, options, move, "base");
  if (!base.ok || !base.done) return base;
  const stairStance = (u) => {
    const cands = moldStanceCandidates(mold, { planned: false, bot }).filter((s) => s.kind === "stair" && !moldWorkStandBanned(ctx?.state, s));
    return cands.find((s) => s.u === u) || cands.sort((a, b) => moldStandNearScore(bot, a) - moldStandNearScore(bot, b))[0] || null;
  };
  const phases = [
    { v: 0, cells: [0, 1, 2, 3], stance: () => moldAlignedWorkStance(bot, mold, 1) || moldWorkStance(bot, mold, options, { allowFrame: true }) },
    { v: 1, cells: [1, 2, 3], stance: () => stairStance(0) },
    { v: 2, cells: [2, 3], stance: () => stairStance(1) },
  ];
  const phase = phases.find((p) => p.cells.some((u) => {
    const cell = moldCellAt(geom, u, p.v, 2);
    return !moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z));
  }));
  if (!phase) return { ok: true, done: true, message: "stair 1,2,3,3 is solid" };
  const stance = phase.stance();
  if (!stance) return { ok: false, fail: `no standable stair stance for layer v=${phase.v}` };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? `moved to stair layer v=${phase.v}` : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the stair" };
  const uStance = moldStanceU(geom, stance);
  const order = [...phase.cells].sort((a, b) => Math.abs(b - uStance) - Math.abs(a - uStance));
  for (const u of order) {
    const cell = moldCellAt(geom, u, phase.v, 2);
    if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) continue;
    if (moldProtectedAuxCell(geom, cell)) return { ok: false, fail: `stair cell ${cell.x},${cell.y},${cell.z} is a protected pour/water cell` };
    const placed = await moldPlaceSolid(bot, cell, item, ctx, options, move);
    if (placed.ok) mold.built = (Number(mold.built) || 0) + 1;
    moldCommit(ctx, mold);
    if (!placed.ok) {
      const detail = `stair at ${cell.x},${cell.y},${cell.z}: ${placed.why}`;
      return placed.retry ? { ok: false, retry: true, why: detail } : { ok: false, fail: detail };
    }
  }
  const all = [0, 1, 2, 3, 1, 2, 3, 2, 3];
  const built = all.every((u, idx) => {
    const v = idx <= 3 ? 0 : idx <= 6 ? 1 : 2;
    const cell = moldCellAt(geom, u, v, 2);
    return moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z));
  });
  if (built) return { ok: true, done: true, message: "stair 1,2,3,3 is solid" };
  return { ok: true, deferred: true, message: `stair layer v=${phase.v} placed` };
}

async function moldBuildWall(bot, ctx, mold, options, move, phase = null) {
  const geom = moldGeometry(mold);
  const basePhase = phase === "base";
  const rows = basePhase ? [0, 1, 2] : [0, 1, 2, 3, 4];
  for (const v of rows) {
    for (const u of [0, 1, 2, 3]) {
      const cell = moldCellAt(geom, u, v, -1);
      const live = blockAt(bot, cell.x, cell.y, cell.z);
      if (moldCellIsSolid(live)) continue;
      if (live && (moldFluid(live) || moldHot(live) || moldUnbreakable(live))) {
        return { ok: false, fail: `back wall cell ${cell.x},${cell.y},${cell.z} holds ${normalizeName(live.name)}` };
      }
      if (moldProtectedAuxCell(geom, cell)) return { ok: false, fail: `back wall cell ${cell.x},${cell.y},${cell.z} is a protected pour/water cell` };
      let found = null;
      const currentEye = moldEye(bot);
      if (currentEye) {
        const face = await moldVisiblePlacementFace(bot, cell, currentEye);
        if (face) {
          found = {
            stance: {
              x: Number(bot.entity.position.x),
              y: Number(bot.entity.position.y),
              z: Number(bot.entity.position.z),
              eye: currentEye,
              tol: 0.8,
              range: 0.8,
              current: true,
            },
            face,
          };
        }
      }
      if (!found) found = await moldFindBuildStance(bot, mold, cell, ctx?.state);
      if (!found) {
        if (basePhase && v >= 2) continue;
        return { ok: false, fail: `back wall at ${cell.x},${cell.y},${cell.z}: no reachable reference face from the front terrace` };
      }
      if (!found.stance.current && !moldStanceCurrent(bot, found.stance)) {
        let moved = await moldGoto(bot, ctx, found.stance, move);
        if (!moved.ok && moved.reason !== "goto-budget" && moved.reason !== "unsafe-route" && !move.moved && !moldShoreishStance(ctx?.state, found.stance)) {
          const alt = await moldFindBuildStance(bot, mold, cell, ctx?.state, true);
          if (alt && moldStandKey(alt.stance) !== moldStandKey(found.stance)) { found = alt; moved = await moldMoveToStand(bot, ctx, alt.stance, move); }
        }
        if (!moved.ok) {
          if (moved.reason === "goto-budget" || move.moved) {
            return { ok: true, deferred: true, message: `moved for the back wall at ${cell.x},${cell.y},${cell.z}` };
          }
          return { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
        }
      }
      const item = moldScaffoldItem(bot);
      if (!item) return { ok: false, fail: "no cobblestone for the back wall" };
      const placed = await moldPlaceSolid(bot, cell, item, ctx, options, move);
      if (placed.ok) mold.built = (Number(mold.built) || 0) + 1;
      moldCommit(ctx, mold);
      if (!placed.ok) {
        const detail = `back wall at ${cell.x},${cell.y},${cell.z}: ${placed.why}`;
        return placed.retry ? { ok: false, retry: true, why: detail } : { ok: false, fail: detail };
      }
      if (move.moved) {
        return { ok: true, deferred: true, message: `back wall layer v=${v} building from the front terrace` };
      }
    }
  }
  if (basePhase) {
    let missingBase = false;
    for (const v of [0, 1]) {
      for (const u of [0, 1, 2, 3]) {
        const cell = moldCellAt(geom, u, v, -1);
        if (!moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) { missingBase = true; break; }
      }
      if (missingBase) break;
    }
    if (missingBase) return { ok: false, fail: "back wall base layers v=0..1 are not solid" };
    return { ok: true, done: true, message: "back wall base layers v=0..1 are solid before the stair" };
  }
  let left = false;
  for (let v = 0; v <= 4 && !left; v += 1) {
    for (let u = 0; u <= 3; u += 1) {
      const cell = moldCellAt(geom, u, v, -1);
      if (!moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) { left = true; break; }
    }
  }
  if (left) return { ok: true, deferred: true, message: "back wall layer placed" };
  // The bottom corner scaffolds sit in the frame plane directly in front of
  // the wall's bottom cells. They are placed only after the wall is complete,
  // otherwise their cubes occlude the wall's top-face reference rays.
  const cornerStance = moldAlignedWorkStance(bot, mold, 1) || moldWorkStance(bot, mold, options, { allowFrame: true });
  if (!cornerStance) return { ok: false, fail: "no standable stance for the bottom corners" };
  if (!moldStanceCurrent(bot, cornerStance)) {
    const moved = await moldGoto(bot, ctx, cornerStance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the bottom corners" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the back wall" };
  for (const u of [0, 3]) {
    const cell = moldCellAt(geom, u, 0, 0);
    if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) continue;
    const placed = await moldPlaceSolid(bot, cell, item, ctx, options, move);
    if (placed.ok) mold.built = (Number(mold.built) || 0) + 1;
    moldCommit(ctx, mold);
    if (!placed.ok) {
      const detail = `bottom corner at ${cell.x},${cell.y},${cell.z}: ${placed.why}`;
      return placed.retry ? { ok: false, retry: true, why: detail } : { ok: false, fail: detail };
    }
  }
  return { ok: true, done: true, message: "4x5 back wall is solid" };
}

function moldCoolSpec(pour) {
  return pour?.cool || null;
}

async function moldEnsureSupportBlock(bot, ctx, mold, u, v, options, move) {
  const geom = moldGeometry(mold);
  const cell = moldCellAt(geom, u, v, 0);
  if (moldProtectedAuxCell(geom, cell)) return { ok: true, done: true, message: "protected frame cell needs no auxiliary support" };
  if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) return { ok: true, done: true };
  const stance = moldPickStance(bot, mold, u, v, { planned: false });
  if (!stance) return { ok: false, fail: `no stance for temporary support ${cell.x},${cell.y},${cell.z}` };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the temporary support" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the temporary support" };
  const placed = await moldPlaceSolid(bot, cell, item, ctx, options, move);
  if (placed.ok) mold.built = (Number(mold.built) || 0) + 1;
  moldCommit(ctx, mold);
  if (!placed.ok) {
    const detail = `temporary support at ${cell.x},${cell.y},${cell.z}: ${placed.why}`;
    return placed.retry ? { ok: false, retry: true, why: detail } : { ok: false, fail: detail };
  }
  return { ok: true, done: true, message: "temporary support is in place" };
}

async function moldClearPourCell(bot, ctx, cell, existing, options) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  const key = `_moldPourClears:${cell.x},${cell.y},${cell.z}`;
  if ((Number(state?.[key]) || 0) >= 2) return { ok: false, fail: `pour cell ${cell.x},${cell.y},${cell.z} clear limit reached` };
  if (state) state[key] = (Number(state[key]) || 0) + 1;
  const unsafe = NEIGHBOUR_FACES.find(([dx, dy, dz]) => { const nb = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz); return !nb || moldFluid(nb) || moldHot(nb); });
  if (unsafe) return { ok: false, fail: `pour cell neighbour unsafe at ${cell.x + unsafe[0]},${cell.y + unsafe[1]},${cell.z + unsafe[2]}` };
  if (!(await moldEquip(bot, "stone_pickaxe", ctx, options))) return { ok: false, fail: "no stone_pickaxe for pour-cell clear" };
  try {
    await bot.lookAt?.(moldCenter(cell), true);
  } catch (err) {
    return { ok: false, fail: err?.message || "pour-cell dig threw" };
  }
  const dg = await moldSafeDig(bot, existing);
  if (!dg.ok) return { ok: false, fail: dg.why || "pour-cell dig threw" };
  if (moldAir(blockAt(bot, cell.x, cell.y, cell.z))) {
    if (state) delete state[key];
    return { ok: true };
  }
  return { ok: false, fail: `pour cell ${cell.x},${cell.y},${cell.z} still holds ${normalizeName(existing?.name)}` };
}
async function moldRotateBlockedFace(bot, ctx, mold, move, u, v, stance, why, cool = null) {
  moldBanPour(mold, u, v, stance);
  const alt = moldPickStance(bot, mold, u, v, { planned: false, lineOfSight: true, state: ctx?.state, pour: true, cool });
  if (!alt) return { ok: false, deferred: true, reason: "pour-stance", why: `${why} — no alternative dry stance for ${u},${v}` };
  const moved = await moldGoto(bot, ctx, alt, move);
  if (!moved.ok) { moldStopLavaGoal(bot); return { ok: false, deferred: true, reason: moved.reason === "unsafe-route" ? "unsafe-route" : "pour-stance", why: `${why} — alternative stance blocked: ${moved.why || "no route"}`, unsafeEdge: moved.unsafeEdge }; }
  return { ok: true, deferred: true, message: `${why} — rotated to an alternative dry stance for ${u},${v}` };
}
async function moldPourLava(bot, ctx, mold, pour, options, move) {
  const geom = moldGeometry(mold);
  const ring = moldCellAt(geom, pour.u, pour.v, 0);
  const existing = blockAt(bot, ring.x, ring.y, ring.z);
  if (normalizeName(existing?.name) === "obsidian") return { ok: true, done: true };
  if (isLavaSource(existing)) { mold.sub = 1; return { ok: true, done: false }; }
  if (!moldAir(existing)) {
    if (MOLD_POUR_CLEAR_RE.test(normalizeName(existing?.name))) {
      const cleared = await moldClearPourCell(bot, ctx, ring, existing, options);
      if (cleared.ok) return { ok: true, deferred: true, message: `cleared pour cell ${ring.x},${ring.y},${ring.z}` };
      return { ok: false, fail: cleared.fail };
    }
    return { ok: false, fail: `pour cell ${ring.x},${ring.y},${ring.z} holds ${normalizeName(existing?.name) || "unknown"}` };
  }
  if (!moldFrameBottom(bot, mold)) return { ok: false, fail: "frame bottom support row is not solid" };
  const hasLava = moldCount(bot, "lava_bucket") > 0;
  const doneObsidian = moldRingObsidianCount(bot, mold);
  const needed = Math.max(0, MOLD_CAST_BLOCKS - doneObsidian - (hasLava ? 1 : 0));
  if (!hasLava) {
    if (needed <= 0) return { ok: true, done: true };
    const scoop = await moldScoopSource(bot, ctx, mold, options, move);
    if (!scoop.ok) return scoop;
    moldCommit(ctx, mold);
    return { ok: true, deferred: true, message: scoop.message || (scoop.moved ? "moved for a lava scoop" : "lava scooped") };
  }
  const cool = moldCoolSpec(pour);
  const pick = () => moldPickStance(bot, mold, pour.u, pour.v, { planned: false, lineOfSight: true, state: ctx?.state, pour: true, cool });
  const stance = pick();
  if (!stance) return { ok: false, deferred: true, reason: "pour-stance", why: `no verified pour stance for ${pour.u},${pour.v}` };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    if (!moved.ok) moldStopLavaGoal(bot);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the lava pour" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
  }
  const verified = await moldVerifyStanceFace(bot, mold, stance, pour.u, pour.v);
  if (!verified.ok) return await moldRotateBlockedFace(bot, ctx, mold, move, pour.u, pour.v, stance, `pour face ${pour.u},${pour.v}: ${verified.why}`, cool);
  const aim = await moldAimBackFace(bot, mold, pour.u, pour.v, { reach: MOLD_REACH, point: verified.point });
  if (!aim.ok) return await moldRotateBlockedFace(bot, ctx, mold, move, pour.u, pour.v, stance, `lava pour face ${pour.u},${pour.v}: ${aim.why}`, cool);
  if (!(await moldEquip(bot, "lava_bucket", ctx, options))) return { ok: false, fail: "lava bucket missing for the pour" };
  if (!(await moldActivate(bot))) return { ok: false, fail: "lava pour activate failed" };
  await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
  const after = blockAt(bot, ring.x, ring.y, ring.z);
  if (!isLavaSource(after)) return await moldRotateBlockedFace(bot, ctx, mold, move, pour.u, pour.v, stance, `lava pour face ${pour.u},${pour.v}: lava did not land in the pour cell`, cool);
  mold.sub = 1;
  mold.placed = [...(mold.placed || []), moldCellKeyOf(ring)];
  return { ok: true, message: `lava poured at ${ring.x},${ring.y},${ring.z}` };
}

async function moldCoolAndScoop(bot, ctx, mold, pour, options, move) {
  const geom = moldGeometry(mold);
  const ring = moldCellAt(geom, pour.u, pour.v, 0);
  const cool = moldCoolSpec(pour);
  if (!cool) return { ok: false, fail: "pour has no cooling cell" };
  const coolCell = moldCellAt(geom, cool.u, cool.v, 0);
  const ringBlock = blockAt(bot, ring.x, ring.y, ring.z);
  const capBlock = blockAt(bot, coolCell.x, coolCell.y, coolCell.z);
  const ringObsidian = normalizeName(ringBlock?.name) === "obsidian";
  const capWater = normalizeName(capBlock?.name) === "water";
  if (ringObsidian) {
    if (!capWater) return { ok: true, done: true };
    mold.sub = 2;
  }
  if (!ringObsidian && !isLavaSource(ringBlock)) return { ok: false, fail: "cooling a cell that is not lava" };
  if (mold.sub === 0) mold.sub = 1;
  if (mold.sub === 1) {
    if (!ringObsidian && !capWater) {
      if (moldCount(bot, "water_bucket") <= 0) {
        const supply = await moldEnsureWaterSupply(bot, ctx, mold, options, move);
        if (supply.moved) return { ...supply, deferred: true };
        if (!supply.ok || supply.soft) {
          return supply.reason === "unsafe-route" ? supply : { ok: false, needsWater: true, message: supply.message || "lava mold: water_bucket refill needed — site preserved" };
        }
      }
      const stance = moldPickStance(bot, mold, cool.u, cool.v, { planned: false, lineOfSight: true, state: ctx?.state, pour: true });
      if (!stance) return { ok: false, deferred: true, reason: "pour-stance", why: `no verified cooling stance for ${cool.u},${cool.v}` };
      if (!moldStanceCurrent(bot, stance)) {
        const moved = await moldGoto(bot, ctx, stance, move);
        return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the water cap" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
      }
      const verified = await moldVerifyStanceFace(bot, mold, stance, cool.u, cool.v);
      if (!verified.ok) return await moldRotateBlockedFace(bot, ctx, mold, move, cool.u, cool.v, stance, `cooling face ${cool.u},${cool.v}: ${verified.why}`);
      const aim = await moldAimBackFace(bot, mold, cool.u, cool.v, { reach: MOLD_REACH, point: verified.point });
      if (!aim.ok) return await moldRotateBlockedFace(bot, ctx, mold, move, cool.u, cool.v, stance, `water face: ${aim.why}`);
      if (!(await moldEquip(bot, "water_bucket", ctx, options))) {
        const supply = await moldEnsureWaterSupply(bot, ctx, mold, options, move);
        if (supply.moved) return { ...supply, deferred: true };
        if (!supply.ok || supply.soft || !(await moldEquip(bot, "water_bucket", ctx, options))) {
          return supply.reason === "unsafe-route" ? supply : { ok: false, needsWater: true, message: supply.message || "lava mold: water_bucket missing for the cap — site preserved" };
        }
      }
      await moldSleep(ctx, options, Number(options?.aimSettleMs) || 45);
      if (!(await moldActivate(bot))) return { ok: false, fail: "water cap activate failed" };
      await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 35);
      if (normalizeName(blockAt(bot, coolCell.x, coolCell.y, coolCell.z)?.name) !== "water") {
        return await moldRotateBlockedFace(bot, ctx, mold, move, cool.u, cool.v, stance, "water did not land in the cooling cell");
      }
      mold.wet = (Number(mold.wet) || 0) + 1;
      mold.sub = 2;
      // m2b3: let the cap finish the conversion, then scoop it back in this
      // same beat. One fewer planner round-trip means the water cannot spread
      // into the corridor and strand the body in deep water.
      await moldSleep(ctx, options, Number(options?.capConvertMs) || 120);
      if (normalizeName(blockAt(bot, ring.x, ring.y, ring.z)?.name) !== "obsidian") {
        return { ok: true, message: `water cap placed at ${coolCell.x},${coolCell.y},${coolCell.z}` };
      }
    }
    mold.sub = 2;
  }
  if (mold.sub === 2) {
    if (normalizeName(blockAt(bot, ring.x, ring.y, ring.z)?.name) === "obsidian") {
      // The lava converted; scoop the cap back so the doorway/corner is dry.
      const capBlock = blockAt(bot, coolCell.x, coolCell.y, coolCell.z);
      if (moldFluid(capBlock)) {
        const stance = await moldFluidScoopStance(bot, mold, coolCell);
        if (!stance) return { ok: false, fail: `no verified water-scoop stance for ${cool.u},${cool.v}` };
        if (!moldStanceCurrent(bot, stance)) {
          const moved = await moldGoto(bot, ctx, stance, move);
          return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the water scoop" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
        }
        const scooped = await moldScoopWaterCell(bot, ctx, options, coolCell);
        if (!scooped.ok) {
          const capAfter = blockAt(bot, coolCell.x, coolCell.y, coolCell.z);
          if (moldFluid(capAfter)) {
            return { ok: false, retry: true, why: scooped.why || "water cap would not scoop back" };
          }
          const supply = await moldEnsureWaterSupply(bot, ctx, mold, options, move);
          if (supply.moved) return { ...supply, deferred: true };
          if (!supply.ok || supply.soft) {
            return supply.reason === "unsafe-route" ? supply : { ok: false, needsWater: true, message: supply.message || "lava mold: water_bucket refill needed — site preserved" };
          }
        }
        if (moldFluid(blockAt(bot, coolCell.x, coolCell.y, coolCell.z))) {
          return { ok: false, retry: true, why: "water cap would not scoop back" };
        }
      }
      if (moldCount(bot, "water_bucket") <= 0) {
        const supply = await moldEnsureWaterSupply(bot, ctx, mold, options, move);
        if (supply.moved) return { ...supply, deferred: true };
        if (!supply.ok || supply.soft) {
          return supply.reason === "unsafe-route" ? supply : { ok: false, needsWater: true, message: supply.message || "lava mold: water_bucket refill needed — site preserved" };
        }
        if (moldCount(bot, "water_bucket") <= 0) {
          return { ok: false, needsWater: true, message: "lava mold: water_bucket missing after the cap scoop — site preserved" };
        }
      }
      mold.sub = 0;
      if (ctx?.state?._moldNoSiteFails) delete ctx.state._moldNoSiteFails[moldLakeAnchorKey(mold.pool?.sources)];
      return { ok: true, done: true, message: `obsidian at ${ring.x},${ring.y},${ring.z}; water recovered` };
    }
    return { ok: false, fail: "lava did not turn to obsidian under the water cap" };
  }
  return { ok: false, fail: "unknown cooling sub-state" };
}

async function moldCleanInterior(bot, ctx, mold, options, move) {
  const geom = moldGeometry(mold);
  let cleaned = 0;
  for (const [u, v] of MOLD_INTERIOR_UV) {
    const cell = moldCellAt(geom, u, v, 0);
    const b = blockAt(bot, cell.x, cell.y, cell.z);
    if (moldAir(b) || normalizeName(b?.name) === "nether_portal") continue;
    if (moldFluid(b)) {
      if (!(await moldEquip(bot, "bucket", ctx, options))) return { ok: false, fail: "empty bucket missing for the doorway scoop" };
      const scooped = await moldAimFluidSource(bot, cell, { reach: MOLD_SCOOP_REACH }).then((r) => r.ok && moldActivate(bot));
      if (!scooped) return { ok: false, fail: `water in doorway cell ${cell.x},${cell.y},${cell.z} would not scoop` };
      await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
      if (!moldAir(blockAt(bot, cell.x, cell.y, cell.z))) return { ok: false, fail: "doorway fluid persisted" };
      cleaned += 1;
      continue;
    }
    const stance = moldPickStance(bot, mold, u, v, { planned: false, state: ctx?.state });
    if (!stance) return { ok: false, fail: `no interior-clean stance for ${u},${v}` };
    if (!moldStanceCurrent(bot, stance)) {
      const moved = await moldGoto(bot, ctx, stance, move);
      return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the doorway cleanup" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
    }
    const dug = await moldDigInterior(bot, cell, ctx, options);
    moldCommit(ctx, mold);
    if (!dug) return { ok: false, fail: `doorway cell ${cell.x},${cell.y},${cell.z} would not clear` };
    cleaned += 1;
  }
  return { ok: true, done: true, message: clearedMessage(cleaned) };
}
function clearedMessage(n) {
  return n ? `cleared ${n} doorway cell(s)` : "doorway is already dry";
}

async function moldReadyFrame(bot, ctx, mold, options, move) {
  const geom = moldGeometry(mold);
  if (moldRingObsidianCount(bot, mold) < MOLD_CAST_BLOCKS) {
    return { ok: false, fail: `frame has only ${moldRingObsidianCount(bot, mold)}/10 obsidian` };
  }
  for (const [u, v] of MOLD_INTERIOR_UV) {
    const cell = moldCellAt(geom, u, v, 0);
    const name = normalizeName(blockAt(bot, cell.x, cell.y, cell.z)?.name);
    if (name && name !== "nether_portal" && !MOLD_AIR_RE.test(name)) {
      return { ok: false, fail: `doorway cell ${cell.x},${cell.y},${cell.z} still holds ${name}` };
    }
  }
  const stance = moldWorkStance(bot, mold, options);
  if (!stance) return { ok: false, fail: "no standable lighting stance" };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved to the lighting stance" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
  }
  return { ok: true, done: true, message: "frame is complete and the lighting stance is ready" };
}

async function moldLightFrame(bot, ctx, mold, options, move) {
  const geom = moldGeometry(mold);
  if (moldPortalInsideFrame(bot, mold)) {
    mold.lit = true;
    return { ok: true, done: true, lit: true, message: "6/6 nether_portal with the frame axis" };
  }
  if (moldRingObsidianCount(bot, mold) < MOLD_CAST_BLOCKS) return { ok: false, fail: "cannot light: ring is incomplete" };
  const stance = moldWorkStance(bot, mold, options);
  if (!stance) return { ok: false, fail: "no lighting stance" };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved to ignite the frame" : null } : { ok: false, deferred: true, reason: moved.reason, unsafeEdge: moved.unsafeEdge, why: moved.why };
  }
  const lighter = moldCount(bot, "flint_and_steel") > 0 ? "flint_and_steel" : moldCount(bot, "fire_charge") > 0 ? "fire_charge" : null;
  if (!lighter) return { ok: false, fail: "no flint_and_steel for the frame" };
  let rim = null;
  for (const u of [1, 2]) {
    const cell = moldCellAt(geom, u, 0, 0);
    if (normalizeName(blockAt(bot, cell.x, cell.y, cell.z)?.name) !== "obsidian") continue;
    const above = moldCellAt(geom, u, 1, 0);
    if (!moldAir(blockAt(bot, above.x, above.y, above.z))) continue;
    const eye = moldEye(bot);
    const top = new Vec3(cell.x + 0.5, cell.y + 1, cell.z + 0.5);
    const delta = top.clone().subtract(eye);
    const len = delta.norm();
    if (!(len <= MOLD_REACH + 0.001)) continue;
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / len), len + 0.5);
    const p = hit ? moldOwnerCell(hit) : null;
    if (!p || p.x !== cell.x || p.y !== cell.y || p.z !== cell.z) continue;
    if (Number(hit.face) !== MOLD_FACE_TOP) continue;
    rim = { cell, top: hit.intersect && typeof hit.intersect.distanceTo === "function" ? hit.intersect : top, distance: len };
    break;
  }
  if (!rim) return { ok: false, fail: "no visible rim top face for the lighter" };
  if (!(await moldEquip(bot, lighter, ctx, options))) return { ok: false, fail: `cannot hold ${lighter}` };
  try {
    await bot.lookAt(rim.top, true);
  } catch {
    return { ok: false, fail: "lookAt failed before ignition" };
  }
  if (!(await moldActivate(bot))) return { ok: false, fail: "lighter activate failed" };
  await moldSleep(ctx, options, Number(options?.lightWaitMs) || 350);
  if (moldPortalInsideFrame(bot, mold)) {
    mold.lit = true;
    return { ok: true, done: true, lit: true, message: "frame ignited: 6/6 nether_portal with the frame axis" };
  }
  mold.fireTries = (Number(mold.fireTries) || 0) + 1;
  if (mold.fireTries >= 3) return { ok: false, fail: "frame did not light after three lighter clicks" };
  return { ok: true, deferred: true, message: `ignition attempt ${mold.fireTries}/3 did not verify yet` };
}

// ---------------------------------------------------------------------------
// Site selection. One final plane is chosen here (never four planes and never
// progression.js:moldSiteInit). Bans are filtered before scoring, the frame,
// wall and corridor keep a one-block buffer from the lake, and the stair may
// touch the shore but never a source cell.
// ---------------------------------------------------------------------------
export function moldSiteFootprint(geom) {
  const out = [];
  for (let u = 0; u <= 3; u += 1) {
    for (let v = -1; v <= 4; v += 1) {
      for (let w = -1; w <= 2; w += 1) {
        const cell = moldCellAt(geom, u, v, w);
        if (cell) out.push({ u, v, w, ...cell });
      }
    }
  }
  return out;
}

// m2m9: the real down-step under the whole form support: frame plane, back
// wall, both bottom corners, the front terrace and the stair base. A site
// needing two stacked support fills (drop >= 2) is a deep-pit site and must
// lose to a flat neighbour (drop <= 1) around the same lake.
export function moldSiteMaxDrop(bot, geom) {
  let maxDrop = 0;
  for (let u = 0; u <= 3; u += 1) {
    for (let w = -1; w <= 2; w += 1) {
      const cell = moldCellAt(geom, u, -1, w);
      if (!cell) continue;
      let drop = 0;
      while (drop <= 3) {
        const b = blockAt(bot, cell.x, geom.oy - drop, cell.z);
        if (!b) { drop = 4; break; }
        if (solidDry(b)) break;
        if (moldFluid(b) || moldHot(b)) { drop = 4; break; }
        drop += 1;
      }
      if (drop > maxDrop) maxDrop = drop;
    }
  }
  return maxDrop;
}

async function moldRayClearToCell(bot, eye, cell) {
  const center = moldCenter(cell);
  const delta = center.clone().subtract(eye);
  const distance = delta.norm();
  if (!(distance > 0.01)) return false;
  const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / distance), Math.max(0.05, distance - 0.05));
  return !hit || !moldCellIsSolid(hit);
}

function moldGradeShellUnsafe(bot, cell) {
  for (const [dx, dy, dz] of NEIGHBOUR_FACES) {
    const b = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz);
    if (!b) return "unloaded neighbour";
    if (moldFluid(b) || moldHot(b)) return `fluid neighbour ${normalizeName(b.name)}`;
  }
  for (let up = 1; up <= 3; up += 1) {
    const b = blockAt(bot, cell.x, cell.y + up, cell.z);
    if (!b) return "unloaded column";
    if (MOLD_GRAVITY_RE.test(normalizeName(b.name))) return `gravity block above ${normalizeName(b.name)}`;
  }
  return null;
}

function moldNaturalBackboardUnsafe(bot, cell) {
  for (const [dx, dy, dz] of NEIGHBOUR_FACES) {
    const b = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz);
    if (!b) return "unloaded neighbour";
    if (moldFluid(b) || moldHot(b)) return `fluid next to the natural backboard (${normalizeName(b.name)})`;
  }
  return null;
}

// Phase A is bounded: at most 32 safe terrain blocks may be cleared and the
// v=-1 row may be grounded up to three blocks down. The plan is computed from
// the live world for every candidate, so a plane is judged by the shape Phase A
// will produce, never by the raw slope/tree that will be removed. A natural
// stone/dirt/grass/cobble/andesite/diorite/granite cell at w=-1 is a ready
// backboard and does not have to be rebuilt.
export function moldGradePlan(bot, geom, pool) {
  const sourceKeys = poolSourceKeys(pool);
  const footprint = moldSiteFootprint(geom);
  const digs = [];
  const fills = [];
  let naturalWall = 0;
  for (const cell of footprint) {
    const b = blockAt(bot, cell.x, cell.y, cell.z);
    if (!b) return { ok: false, why: `unloaded footprint ${cell.x},${cell.y},${cell.z}` };
    if (sourceKeys.has(`${cell.x},${cell.y},${cell.z}`)) {
      return { ok: false, why: `footprint covers source ${cell.x},${cell.y},${cell.z}` };
    }
    if (cell.v >= 0 && cell.v <= 4) {
      const name = normalizeName(b.name);
      if (cell.w === -1) {
        if (moldAir(b) || moldSoft(b)) continue;
        if (moldCellIsSolid(b) && MOLD_NATURAL_WALL_RE.test(name)) {
          const unsafe = moldNaturalBackboardUnsafe(bot, cell);
          if (unsafe) return { ok: false, why: `${unsafe} at ${cell.x},${cell.y},${cell.z}` };
          naturalWall += 1;
          continue;
        }
        return { ok: false, why: `back board blocked by ${name || "unknown"} at ${cell.x},${cell.y},${cell.z}` };
      }
      if (moldAir(b)) continue;
      if (moldSoft(b)) {
        const unsafe = moldGradeShellUnsafe(bot, cell);
        if (unsafe) return { ok: false, why: `${unsafe} at ${cell.x},${cell.y},${cell.z}` };
        digs.push({ ...cell, stage: "soft", name });
        continue;
      }
      if (moldCellIsSolid(b) && MOLD_GRADE_CLEAR_RE.test(name)) {
        const unsafe = moldGradeShellUnsafe(bot, cell);
        if (unsafe) return { ok: false, why: `${unsafe} at ${cell.x},${cell.y},${cell.z}` };
        digs.push({ ...cell, stage: "solid", name });
        continue;
      }
      if (cell.w === 0 && name === "obsidian" && MOLD_RING_UV.some(([ru, rv]) => ru === cell.u && rv === cell.v)) continue;
      return { ok: false, why: `working volume blocked by ${name || "unknown"} at ${cell.x},${cell.y},${cell.z}` };
    }
    if (moldCellIsSolid(b)) continue;
    if (moldFluid(b) || moldHot(b)) {
      return { ok: false, why: `pad support holds ${normalizeName(b.name)} at ${cell.x},${cell.y},${cell.z}` };
    }
    let base = null;
    for (let down = 1; down <= 3; down += 1) {
      const below = blockAt(bot, cell.x, cell.y - down, cell.z);
      if (!below) return { ok: false, why: `unloaded support column ${cell.x},${cell.y - down},${cell.z}` };
      if (moldCellIsSolid(below)) {
        base = cell.y - down;
        break;
      }
      if (moldFluid(below) || moldHot(below)) {
        return { ok: false, why: `pad support column holds ${normalizeName(below.name)} at ${cell.x},${cell.y - down},${cell.z}` };
      }
    }
    if (base == null) return { ok: false, why: `pad support has no solid base within 3 at ${cell.x},${cell.y},${cell.z}` };
    for (let y = base + 1; y <= cell.y; y += 1) {
      const fill = blockAt(bot, cell.x, y, cell.z);
      if (!fill) return { ok: false, why: `unloaded support fill ${cell.x},${y},${cell.z}` };
      if (sourceKeys.has(`${cell.x},${y},${cell.z}`) || moldFluid(fill) || moldHot(fill)) {
        return { ok: false, why: `support fill would touch lake fluid at ${cell.x},${y},${cell.z}` };
      }
      fills.push({ x: cell.x, y, z: cell.z });
    }
  }
  if (digs.length + fills.length > MOLD_GRADE_MAX_BLOCKS) {
    return { ok: false, why: `grading cost ${digs.length + fills.length} > ${MOLD_GRADE_MAX_BLOCKS}` };
  }
  return { ok: true, digs, fills, cost: digs.length + fills.length, naturalWall };
}

function moldShoreStances(bot, pool) {
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean) : [];
  const seen = new Set();
  const out = [];
  for (const source of sources) {
    for (let dx = -SHORE_SEARCH_RADIUS; dx <= SHORE_SEARCH_RADIUS; dx += 1) {
      for (let dz = -SHORE_SEARCH_RADIUS; dz <= SHORE_SEARCH_RADIUS; dz += 1) {
        if (Math.hypot(dx, dz) > SHORE_SEARCH_RADIUS + 0.2) continue;
        for (const dy of [1, 0, 2, 3, -1]) {
          const cell = { x: source.x + dx, y: source.y + dy, z: source.z + dz };
          const key = cellKey(cell);
          if (seen.has(key)) continue;
          seen.add(key);
          if (!moldLocalFootingSafe(bot, cell)) continue;
          if (moldLavaEdgeUnsafe(bot, cell.x, cell.y, cell.z)) continue;
          out.push({ ...cell, d: Math.hypot(dx, dz) + Math.abs(dy) });
        }
      }
    }
  }
  out.sort((a, b) => a.d - b.d);
  return out;
}

// Scooping and pouring do not have to happen from the same cell. The frame may
// stand on a terrace; the lava has to be visible from some dry shoreline stance
// within 4.2m with a free Fluid.SOURCE_ONLY ray.
async function moldShorePlan(bot, pool, options = {}) {
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean) : [];
  const wanted = Math.min(MOLD_CAST_BLOCKS, sources.length);
  if (!wanted) return { ok: false, reachable: 0, wanted, stances: [] };
  const stances = moldShoreStances(bot, pool);
  if (!stances.length) return { ok: false, reachable: 0, wanted, stances };
  const center = posOf(pool?.shore) || posOf(pool?.pos) || sources[0];
  const ordered = [...stances].sort(
    (a, b) => Math.hypot(a.x - center.x, a.z - center.z) - Math.hypot(b.x - center.x, b.z - center.z)
  );
  const probeLimit = Math.max(12, Math.min(64, Number(options.shoreProbeLimit) || 64));
  const live = [...new Map(sources.filter((s) => isLavaSource(blockAt(bot, s.x, s.y, s.z))).map((s) => [cellKey(s), s])).values()];
  const reached = new Set();
  let best = 0;
  let stance = null;
  for (const shore of ordered.slice(0, probeLimit)) {
    const eye = new Vec3(shore.x + 0.5, shore.y + MOLD_EYE_HEIGHT, shore.z + 0.5);
    let visible = 0;
    for (const source of live) {
      if (!(await moldLavaVisibleFrom(bot, eye, source, MOLD_SHORE_SCOOP_REACH)).ok) continue;
      reached.add(cellKey(source));
      visible += 1;
      if (visible >= wanted) break;
    }
    if (visible > best) {
      best = visible;
      stance = shore;
    }
    if (best >= wanted) break;
  }
  const reachable = reached.size;
  return { ok: reachable >= wanted, reachable, wanted, stance: stance || ordered[0] || null, stances };
}

// The old site check: how many live lake sources the planned frame stances can
// actually see. Kept as a score preference so a frame that can scoop from its
// own stair outranks a terrace, while a terrace remains valid via the shore
// plan when this is zero.
async function moldFrameSourceReach(bot, geom, sources) {
  const wanted = Math.min(MOLD_CAST_BLOCKS, sources.length);
  if (!wanted) return 0;
  const stances = moldStanceCandidates(geom, { planned: true }).filter((s) => s.kind === "stair" || s.kind === "ground");
  if (!stances.length) return 0;
  let reachable = 0;
  for (const source of sources) {
    let seen = false;
    for (const stance of stances) {
      const d = moldCenter(source).distanceTo(stance.eye);
      if (!(d <= MOLD_SCOOP_REACH + 0.001)) continue;
      if (!(await moldRayClearToCell(bot, stance.eye, source))) continue;
      if (!moldFluidRayReaches(bot, stance.eye, source, d)) continue;
      seen = true;
      break;
    }
    if (seen) reachable += 1;
    if (reachable >= wanted) break;
  }
  return reachable;
}

function moldGradeVirtualSets(grade) {
  const digs = new Set();
  const fills = new Set();
  for (const d of grade?.digs || []) digs.add(`${Math.floor(d.x)},${Math.floor(d.y)},${Math.floor(d.z)}`);
  for (const f of grade?.fills || []) fills.add(`${Math.floor(f.x)},${Math.floor(f.y)},${Math.floor(f.z)}`);
  return { digs, fills };
}
function moldVirtualSolid(bot, sets, x, y, z) {
  const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  if (sets.fills.has(key)) return true;
  if (sets.digs.has(key)) return false;
  return moldCellIsSolid(blockAt(bot, x, y, z));
}
function moldVirtualBlocked(bot, sets, x, y, z) {
  const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  if (sets.fills.has(key)) return true;
  if (sets.digs.has(key)) return false;
  const b = blockAt(bot, x, y, z);
  if (!b) return true;
  if (moldFluid(b) || moldHot(b)) return true;
  return moldCellIsSolid(b);
}
function moldVirtualStandable(bot, sets, x, y, z) {
  if (!moldVirtualSolid(bot, sets, x, y - 1, z)) return false;
  if (moldVirtualBlocked(bot, sets, x, y, z)) return false;
  if (moldVirtualBlocked(bot, sets, x, y + 1, z)) return false;
  return true;
}
function moldVirtualRayClear(bot, sets, from, to, ignore) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dy, dz);
  if (!(len > 0.05)) return true;
  const steps = Math.max(2, Math.ceil(len * 8));
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const x = from.x + dx * t;
    const y = from.y + dy * t;
    const z = from.z + dz * t;
    const key = `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    if (ignore.has(key)) continue;
    if (moldVirtualBlocked(bot, sets, x, y, z)) return false;
  }
  return true;
}

// Phase A proves the whole back wall and stair can be built from the graded
// front terrace before any block is placed. Clearable terrain inside the
// footprint is already in grade.digs; a cell whose support or face is still
// unreachable after grading rejects the site immediately instead of burning
// the cast on "no reachable reference face".
function moldMouldBuildReach(bot, geom, grade) {
  const sets = moldGradeVirtualSets(grade);
  const groundStances = [];
  for (let w = 0; w <= 2; w += 1) {
    for (let u = -2; u <= 5; u += 1) {
      for (let fv = 0; fv <= 4; fv += 1) {
        const cell = moldCellAt(geom, u, fv, w);
        if (!cell) continue;
        if (!moldVirtualStandable(bot, sets, cell.x, cell.y, cell.z)) continue;
        groundStances.push({
          x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5,
          eye: { x: cell.x + 0.5, y: cell.y + MOLD_EYE_HEIGHT, z: cell.z + 0.5 },
          u, w, fv, floorLayer: -1,
        });
      }
    }
  }
  if (!groundStances.length) return { ok: false, why: "no dry front terrace stance after grading" };
  const stairStances = [];
  for (let u = 0; u <= 3; u += 1) {
    const fv = moldStairHeight(u);
    const cell = moldCellAt(geom, u, fv, 2);
    if (!cell) continue;
    stairStances.push({
      plannedStair: true,
      x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5,
      eye: { x: cell.x + 0.5, y: cell.y + MOLD_EYE_HEIGHT, z: cell.z + 0.5 },
      u, w: 2, fv, floorLayer: fv - 1,
    });
  }
  const allStances = [...groundStances, ...stairStances];
  const clear = (ref, stances) => {
    const ordered = [...stances].sort((a, b) => {
      const da = Math.hypot(ref.facePoint.x - a.eye.x, ref.facePoint.y - a.eye.y, ref.facePoint.z - a.eye.z);
      const db = Math.hypot(ref.facePoint.x - b.eye.x, ref.facePoint.y - b.eye.y, ref.facePoint.z - b.eye.z);
      return da - db;
    });
    for (const st of ordered) {
      if (!(st.eye.y > ref.facePoint.y + 0.02)) continue;
      const d = Math.hypot(ref.facePoint.x - st.eye.x, ref.facePoint.y - st.eye.y, ref.facePoint.z - st.eye.z);
      if (!(d <= MOLD_REACH + 0.001)) continue;
      if (!moldVirtualRayClear(bot, sets, st.eye, ref.facePoint, ref.ignore)) continue;
      return true;
    }
    return false;
  };
  for (let v = 0; v <= 4; v += 1) {
    for (let u = 0; u <= 3; u += 1) {
      const cell = moldCellAt(geom, u, v, -1);
      const cellKey = `${cell.x},${cell.y},${cell.z}`;
      if (moldVirtualSolid(bot, sets, cell.x, cell.y, cell.z) && !sets.digs.has(cellKey)) continue;
      const below = moldCellAt(geom, u, v - 1, -1);
      if (v === 0 && !moldVirtualSolid(bot, sets, below.x, below.y, below.z)) {
        return { ok: false, why: `back wall support missing at ${below.x},${below.y},${below.z}` };
      }
      const refs = [{
        facePoint: { x: below.x + 0.5, y: below.y + 1, z: below.z + 0.5 },
        ignore: new Set([`${below.x},${below.y},${below.z}`, cellKey]),
      }];
      for (const du of [-1, 1]) {
        const nu = u + du;
        if (nu < 0 || nu > 3) continue;
        const nb = moldCellAt(geom, nu, v, -1);
        if (!moldVirtualSolid(bot, sets, nb.x, nb.y, nb.z)) continue;
        refs.push({
          facePoint: {
            x: (nb.x + cell.x) / 2 + 0.5,
            y: nb.y + 0.5,
            z: (nb.z + cell.z) / 2 + 0.5,
          },
          ignore: new Set([`${nb.x},${nb.y},${nb.z}`, cellKey]),
        });
      }
      const stances = v >= 2 ? allStances : groundStances;
      if (!refs.some((ref) => clear(ref, stances))) {
        return { ok: false, why: `back wall cell ${cell.x},${cell.y},${cell.z} unreachable from the front terrace` };
      }
    }
  }
  const stairPlan = [[0, 0], [1, 0], [2, 0], [3, 0], [1, 1], [2, 1], [3, 1], [2, 2], [3, 2]];
  for (const [u, v] of stairPlan) {
    const cell = moldCellAt(geom, u, v, 2);
    const below = moldCellAt(geom, u, v - 1, 2);
    if (v === 0 && !moldVirtualSolid(bot, sets, below.x, below.y, below.z)) {
      return { ok: false, why: `stair support missing at ${below.x},${below.y},${below.z}` };
    }
    const ref = {
      facePoint: { x: below.x + 0.5, y: below.y + 1, z: below.z + 0.5 },
      ignore: new Set([`${below.x},${below.y},${below.z}`, `${cell.x},${cell.y},${cell.z}`]),
    };
    const available = [...groundStances, ...stairStances.filter((s) => s.floorLayer < v)];
    if (!clear(ref, available)) {
      return { ok: false, why: `stair cell ${cell.x},${cell.y},${cell.z} unreachable from the front terrace` };
    }
  }
  // m2m9: close support fills and both bottom corners in Phase A, before any
  // stair block exists. A site whose pit can only be reached after the stair
  // is built is rejected here instead of burning the whole cast.
  const reachableCell = (cell, stances) => {
    for (const [dx, dy, dz] of NEIGHBOUR_FACES) {
      const nb = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
      if (!moldVirtualSolid(bot, sets, nb.x, nb.y, nb.z)) continue;
      const ref = {
        facePoint: { x: nb.x + 0.5 - dx * 0.5, y: nb.y + 0.5 - dy * 0.5, z: nb.z + 0.5 - dz * 0.5 },
        ignore: new Set([`${nb.x},${nb.y},${nb.z}`, `${cell.x},${cell.y},${cell.z}`]),
      };
      const open = stances.filter((st) => !(Math.floor(st.x) === cell.x && Math.floor(st.y) === cell.y && Math.floor(st.z) === cell.z));
      if (clear(ref, open)) return true;
    }
    return false;
  };
  const fillStances = groundStances.filter((st) => !sets.fills.has(`${Math.floor(st.x)},${Math.floor(st.y) - 1},${Math.floor(st.z)}`));
  for (const u of [0, 3]) {
    const cell = moldCellAt(geom, u, 0, 0);
    const below = moldCellAt(geom, u, -1, 0);
    if (!moldVirtualSolid(bot, sets, below.x, below.y, below.z)) {
      return { ok: false, why: `bottom corner support missing at ${below.x},${below.y},${below.z}` };
    }
    if (!reachableCell(cell, fillStances)) {
      return { ok: false, why: `bottom corner ${cell.x},${cell.y},${cell.z} unreachable before the stair` };
    }
  }
  for (const fill of grade.fills || []) {
    if (!reachableCell(fill, fillStances)) {
      return { ok: false, why: `support fill ${fill.x},${fill.y},${fill.z} unreachable from the front terrace` };
    }
  }
  return { ok: true };
}

async function moldSiteGeometry(bot, geom, pool, options = {}, shorePlan = null) {
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean) : [];
  const footprint = moldSiteFootprint(geom);
  // The raw-world test is the bounded Phase A plan: clearable terrain inside the
  // working volume is judged by its post-prep shape, natural w=-1 solids are a
  // ready backboard, and v=-1 may be grounded up to three blocks down.
  const grade = moldGradePlan(bot, geom, pool);
  if (!grade.ok) return grade;
  const reach = moldMouldBuildReach(bot, geom, grade);
  if (!reach.ok) return reach;
  // Buffer: the frame, back wall and corridor stay at least one cell away from
  // every source. The stair may stand on the shore but not on the source.
  for (const cell of footprint) {
    if (cell.w === 2) continue;
    for (const source of sources) {
      if (Math.max(Math.abs(source.x - cell.x), Math.abs(source.y - cell.y), Math.abs(source.z - cell.z)) < 2) {
        return { ok: false, why: `no one-block lake buffer at ${cell.x},${cell.y},${cell.z}` };
      }
    }
  }
  // Every ring cell needs a pour stance within reach and lateral alignment.
  const plannedStances = moldStanceCandidates(geom, { planned: true }).filter((s) => s.kind === "stair" || s.kind === "ground");
  for (const [u, v] of MOLD_RING_UV) {
    const ok = plannedStances.some((stance) => moldStanceFaceReach(bot, geom, stance, u, v, { verify: false }).ok);
    if (!ok) return { ok: false, why: `ring cell ${u},${v} has no pour stance` };
  }
  // Scooping is decoupled from the frame: ten live sources must be visible from
  // a dry shore stance with a free Fluid.SOURCE_ONLY ray. The frame itself may
  // stand on a terrace several blocks away.
  if (!shorePlan?.ok) {
    return {
      ok: false,
      why: `only ${shorePlan?.reachable || 0}/${shorePlan?.wanted || MOLD_CAST_BLOCKS} lake sources reach a dry shore`,
    };
  }
  return {
    ok: true,
    reachable: shorePlan.reachable,
    fills: grade.fills.length,
    grade,
    maxDrop: moldSiteMaxDrop(bot, geom),
  };
}

function moldPoolKeyFor(pool, sources) {
  if (pool?.key != null) return String(pool.key);
  const p = posOf(pool?.pos) || (Array.isArray(sources) ? sources[0] : null);
  return p ? `${Math.round(p.x / 8)},${Math.round(p.z / 8)}` : "unknown";
}

// The pool key drifts as sources are scooped, so consecutive no-site failures
// must be tracked by the lake centroid anchor instead of the current key.
export function moldLakeAnchorKey(sources) {
  const list = Array.isArray(sources) ? sources.map(posOf).filter(Boolean) : [];
  if (!list.length) return null;
  const cx = list.reduce((sum, s) => sum + s.x, 0), cz = list.reduce((sum, s) => sum + s.z, 0);
  return `${Math.round(cx / list.length / 8)},${Math.round(cz / list.length / 8)}`;
}

function moldReasonKey(why) {
  return String(why || "unknown")
    .replace(/ at -?\d+,-?\d+,-?\d+$/, "")
    .replace(/-?\d+,-?\d+,-?\d+/g, "cell")
    .replace(/\b\d+\/\d+\b/g, "N/M")
    .replace(/\b\d+\b/g, "N");
}

export async function chooseLavaMoldSite(bot, ctx, pool, options = {}) {
  const feet = moldFeet(bot);
  if (!feet) return null;
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean) : [];
  if (!sources.length) return null;
  const state = ctx?.state || {};
  const log = typeof options.log === "function" ? options.log : typeof ctx?.log === "function" ? ctx.log : null;
  const diagnostics = options.diagnostics && typeof options.diagnostics === "object" ? options.diagnostics : null;
  const reasons = {};
  let tested = 0;
  const reject = (why) => {
    const key = moldReasonKey(why);
    reasons[key] = (Number(reasons[key]) || 0) + 1;
  };
  const logNoSite = () => {
    if (diagnostics) {
      diagnostics.tested = tested;
      diagnostics.reasons = { ...reasons };
    }
    try {
      log?.(`[mold] no site: tested=${tested} reasons=${JSON.stringify(reasons)}`);
    } catch {
      /* diagnostics must never break the cast */
    }
  };
  const shorePlan = await moldShorePlan(bot, pool, options);
  if (!shorePlan.ok) {
    reject(`only ${shorePlan.reachable}/${shorePlan.wanted} lake sources reach a dry shore`);
    logNoSite();
    return null;
  }
  const poolY = Math.max(...sources.map((s) => s.y));
  const centroid = {
    x: sources.reduce((sum, s) => sum + s.x, 0) / sources.length,
    z: sources.reduce((sum, s) => sum + s.z, 0) / sources.length,
  };
  const candidates = [];
  const seen = new Set();
  const consider = async (origin, meta = {}) => {
    const geom = moldGeometry(origin);
    if (!geom) return;
    if (geom.oy < poolY || geom.oy > poolY + MOLD_TERRACE_MAX) {
      reject(`oy ${geom.oy} outside ${poolY}..${poolY + MOLD_TERRACE_MAX}`);
      return;
    }
    const centerX = geom.axis === "x" ? geom.ox + 1.5 : geom.ox + 0.5;
    const centerZ = geom.axis === "x" ? geom.oz + 0.5 : geom.oz + 1.5;
    const dcent = Math.hypot(centerX - centroid.x, centerZ - centroid.z);
    if (dcent > MOLD_SITE_MAX_DIST) {
      reject(`distance ${Math.round(dcent)}m > ${MOLD_SITE_MAX_DIST}`);
      return;
    }
    const key = `${geom.ox},${geom.oy},${geom.oz},${geom.axis},${geom.front}`;
    if (seen.has(key)) return;
    seen.add(key);
    tested += 1;
    if (moldSiteBanned(state, geom)) {
      reject("banned plane");
      return;
    }
    const geometry = await moldSiteGeometry(bot, geom, pool, options, shorePlan);
    if (!geometry.ok) {
      reject(geometry.why);
      return;
    }
    const stances = moldStanceCandidates(geom, { planned: true }).filter((s) => s.kind === "stair" || s.kind === "ground");
    let nearest = Infinity;
    for (const stance of stances) {
      const d = Math.hypot(Number(feet.fx) - stance.x, Number(feet.fz) - stance.z);
      if (d < nearest) nearest = d;
    }
    // A frame that still sees the lake is a cheaper, safer cast than a terrace
    // that has to walk to the shore for every scoop. It is a preference, never a
    // requirement: the terrace sites are validated by the shore plan instead.
    const frameReach = meta.local && options.frameReach !== false
      ? await moldFrameSourceReach(bot, geom, sources)
      : 0;
    const score =
      shorePlan.reachable * 50 +
      frameReach * 6 -
      geometry.grade.cost * 4 +
      geometry.grade.naturalWall * 2 -
      nearest * 3 -
      dist(feet, posOf(pool.pos) || sources[0]) * 0.2 -
      dcent * 0.2 -
      (meta.local && Number(meta.dy) !== 0 ? 12 : 0) -
      Math.abs(Number(meta.uOff) || 0) * 0.6 -
      (meta.local ? 0 : dcent * 0.3) -
      Math.max(0, Number(geometry.maxDrop) - 1) * 80;
    candidates.push({
      ...geom,
      score,
      maxDrop: geometry.maxDrop,
      reachable: shorePlan.reachable,
      frameReach,
      fills: geometry.fills,
      grade: geometry.grade,
      pool: { key: moldPoolKeyFor(pool, sources), sources, count: sources.length },
    });
  };
  const radius = Math.max(1, Math.min(8, Number(options.radius) || 4));
  for (const axis of ["x", "z"]) {
    for (const front of [1, -1]) {
      for (let uOff = -1; uOff <= 4; uOff += 1) {
        for (const dy of [0, -1, 1]) {
          const origin = axis === "x"
            ? { ox: feet.x - uOff, oy: feet.y + dy, oz: feet.z - 2 * front, axis, front }
            : { ox: feet.x - 2 * front, oy: feet.y + dy, oz: feet.z - uOff, axis, front };
          if (Math.abs(origin.ox - feet.x) > radius + 4 || Math.abs(origin.oz - feet.z) > radius + 4) continue;
          await consider(origin, { local: true, uOff, dy });
        }
      }
    }
  }
  // A shore that has no acceptable plane beside the bot still has terraces
  // around the lake. Scan the pool ring only when the local planes all failed.
  if (!candidates.length && options.extended !== false) {
    const span = MOLD_SITE_MAX_DIST;
    const step = 2;
    const maxTests = Math.max(1, Math.min(6000, Number(options.maxSiteTests) || 4000));
    const baseX = Math.round(centroid.x);
    const baseZ = Math.round(centroid.z);
    const origins = [];
    for (let ox = baseX - span; ox <= baseX + span; ox += step) {
      for (let oz = baseZ - span; oz <= baseZ + span; oz += step) {
        for (const axis of ["x", "z"]) {
          for (const front of [1, -1]) {
            const centerX = axis === "x" ? ox + 1.5 : ox + 0.5;
            const centerZ = axis === "x" ? oz + 0.5 : oz + 1.5;
            const d = Math.hypot(centerX - centroid.x, centerZ - centroid.z);
            if (d < 4 || d > MOLD_SITE_MAX_DIST) continue;
            origins.push({ ox, oz, axis, front, d });
          }
        }
      }
    }
    origins.sort((a, b) => a.d - b.d);
    let scanned = 0;
    for (const origin of origins) {
      for (let oy = poolY; oy <= poolY + MOLD_TERRACE_MAX; oy += 1) {
        if (scanned >= maxTests) break;
        scanned += 1;
        await consider({ ox: origin.ox, oy, oz: origin.oz, axis: origin.axis, front: origin.front }, { local: false });
      }
      if (scanned >= maxTests) break;
    }
  }
  candidates.sort((a, b) => (Number(a.maxDrop) >= 2 ? 1 : 0) - (Number(b.maxDrop) >= 2 ? 1 : 0) || b.score - a.score || a.ox - b.ox || a.oz - b.oz);
  const best = candidates[0] || null;
  const siteLakeKey = best ? moldLakeAnchorKey(sources) : null;
  if (siteLakeKey && state._moldNoSiteFails) delete state._moldNoSiteFails[siteLakeKey];
  if (!best) logNoSite();
  else if (diagnostics) {
    diagnostics.tested = tested;
    diagnostics.reasons = { ...reasons };
    diagnostics.site = `${best.ox},${best.oy},${best.oz}`;
  }
  return best;
}

export function createMoldState(site, pool) {
  const geom = moldGeometry(site);
  if (!geom) return null;
  const steps = [
    { t: "prep" },
    { t: "build", what: "stair" },
    { t: "build", what: "wall" },
  ];
  const pours = [
    { u: 1, v: 0, cool: { u: 1, v: 1 } },
    { u: 2, v: 0, cool: { u: 2, v: 1 } },
    { u: 0, v: 1, cool: { u: 0, v: 2 } },
    { u: 3, v: 1, cool: { u: 3, v: 2 } },
    { u: 0, v: 2, cool: { u: 0, v: 3 } },
    { u: 3, v: 2, cool: { u: 3, v: 3 } },
    { u: 0, v: 3, cool: { u: 0, v: 4 } },
    { u: 3, v: 3, cool: { u: 3, v: 4 } },
    { u: 1, v: 4, cool: { u: 0, v: 4 } },
    { u: 2, v: 4, cool: { u: 3, v: 4 } },
  ];
  for (const pour of pours) steps.push({ t: "cast", ...pour });
  steps.push({ t: "clean" });
  steps.push({ t: "ready" });
  steps.push({ t: "light" });
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean).map((s) => ({ x: s.x, y: s.y, z: s.z })) : [];
  const grade = site?.grade
    ? {
        v: 1,
        digs: (site.grade.digs || []).map((d) => ({
          u: d.u, v: d.v, w: d.w, x: d.x, y: d.y, z: d.z, stage: d.stage, name: d.name,
        })),
        fills: (site.grade.fills || []).map((f) => ({ x: f.x, y: f.y, z: f.z })),
        cost: Number(site.grade.cost) || 0,
        naturalWall: Number(site.grade.naturalWall) || 0,
      }
    : null;
  return {
    v: 2,
    ...geom,
    pool: { key: pool?.key || null, sources, count: sources.length },
    grade,
    steps,
    i: 0,
    sub: 0,
    wet: 0,
    pit: 0,
    scooped: [],
    placed: [],
    fireTries: 0,
    lit: false,
  };
}

async function moldLavaEvacuate(bot, ctx, move) {
  const f = moldFeet(bot); if (!f) return null;
  const cells = [];
  for (let dx = -5; dx <= 5; dx += 1) for (let dz = -5; dz <= 5; dz += 1) for (const dy of [0, -1, 1]) { const flat = Math.hypot(dx, dz), x = f.x + dx, y = f.y + dy, z = f.z + dz; if (flat >= 0.5 && moldEvacCellSafe(bot, x, y, z)) cells.push({ x, y, z, flat, ady: Math.abs(dy), d: flat + Math.abs(dy) * 1.5 }); }
  cells.sort((a, b) => a.d - b.d); const p = cells[0]; if (!p) return { ok: false, deferred: true, reason: "lava-contact", why: "lava contact — no safe dry stance nearby" };
  const had = !!bot._toolLock;
  try {
    bot._toolLock = true; moldStopLavaGoal(bot);
    const stance = { x: p.x + 0.5, y: p.y, z: p.z + 0.5, tol: 0.7 };
    const man = p.flat <= 4 && p.ady <= 1 ? await moldManualLocalStep(bot, ctx, stance, { edgeGuard: false, relaxStart: true }) : null; if (man?.unsafe) return { ok: false, deferred: true, reason: "unsafe-route", why: man.why, unsafeEdge: man.why }; let moved = !!man?.ok;
    if (!moved && moldSpendGoto(ctx)) { const exec = typeof ctx?.executeAction === "function" ? ctx.executeAction : liveExecuteAction; const res = await moldGuardedGoto(bot, ctx, exec, { type: "goto", x: stance.x, y: stance.y, z: stance.z, range: 0.7, timeoutMs: 2500 }); if (res?.unsafeEdge) return { ok: false, deferred: true, reason: "unsafe-route", why: `lava evacuation path unsafe ${res.unsafeEdge}`, unsafeEdge: res.unsafeEdge }; moved = res?.ok !== false; }
    if (!moved) return { ok: false, deferred: true, reason: "lava-contact", why: "lava contact — dry stance unreachable" };
    move.moved = true; return { ok: true, deferred: true, message: `lava mold: evacuated to dry stance ${p.x},${p.y},${p.z}` };
  } finally { bot._toolLock = had; }
}

export function reconstructLavaMold(bot, mold) {
  if (!mold || mold.v !== 2) return mold;
  const geom = moldGeometry(mold);
  if (!geom) return mold;
  // Skip every completed build/pour step from the live world instead of
  // replaying a stale i. A pour is complete when its ring cell is obsidian.
  for (let guard = 0; guard < mold.steps.length + 2; guard += 1) {
    const step = mold.steps[mold.i];
    if (!step) break;
    if (step.t === "cast") {
      if (mold.sub === 0 && moldRingObsidianCount(bot, mold) >= MOLD_CAST_BLOCKS) {
        mold.i = mold.steps.length - 3;
        mold.sub = 0;
        continue;
      }
      const ring = moldCellAt(geom, step.u, step.v, 0);
      const b = blockAt(bot, ring.x, ring.y, ring.z);
      const cool = moldCoolSpec(step);
      const coolCell = cool ? moldCellAt(geom, cool.u, cool.v, 0) : null;
      const capWater = coolCell ? normalizeName(blockAt(bot, coolCell.x, coolCell.y, coolCell.z)?.name) === "water" : false;
      if (normalizeName(b?.name) === "obsidian") {
        if (capWater && coolCell) {
          // The lava converted but the cap is still in the world: do not skip
          // the step before the water is recovered.
          mold.sub = 2;
          break;
        }
        mold.i += 1;
        mold.sub = 0;
        continue;
      }
      if (isLavaSource(b)) {
        mold.sub = mold.sub === 2 ? 2 : 1;
        break;
      }
      break;
    }
    if (step.t === "clean") {
      const done = MOLD_INTERIOR_UV.every(([u, v]) => {
        const p = moldCellAt(geom, u, v, 0);
        const name = normalizeName(blockAt(bot, p.x, p.y, p.z)?.name);
        return !name || name === "nether_portal";
      });
      if (done) {
        mold.i += 1;
        continue;
      }
      break;
    }
    if (step.t === "ready") {
      if (moldRingObsidianCount(bot, mold) >= MOLD_CAST_BLOCKS) {
        mold.i += 1;
        continue;
      }
      break;
    }
    if (step.t === "light") {
      if (moldPortalInsideFrame(bot, mold)) {
        mold.lit = true;
        break;
      }
      break;
    }
    break;
  }
  return mold;
}

function moldNoSiteState(state, key) {
  if (!state || typeof state !== "object") return null;
  const current = state._lavaMoldNoSite;
  if (current && current.key === key) return current;
  const fresh = { key, fails: 0, approach: false };
  state._lavaMoldNoSite = fresh;
  return fresh;
}

function moldBanPool(state, key, ms = MOLD_POOL_BAN_MS) {
  if (!state || typeof state !== "object" || !key) return null;
  state._portalPoolBans = state._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
  state._portalPoolBans[key] = Date.now() + Math.max(1000, Number(ms) || MOLD_POOL_BAN_MS);
  return key;
}

function moldDryApproachCell(bot, pool, sources) {
  const usable = Array.isArray(sources) ? sources.map(posOf).filter(Boolean) : [];
  if (!usable.length) return null;
  const cx = usable.reduce((sum, p) => sum + p.x, 0) / usable.length;
  const cz = usable.reduce((sum, p) => sum + p.z, 0) / usable.length;
  const poolY = Math.max(...usable.map((s) => s.y));
  const me = posOf(bot?.entity?.position);
  const cells = [];
  for (let dx = -9; dx <= 9; dx += 1) {
    for (let dz = -9; dz <= 9; dz += 1) {
      const flat = Math.hypot(dx, dz);
      if (flat < 5 || flat > 9) continue;
      const x = Math.round(cx) + dx;
      const z = Math.round(cz) + dz;
      for (let y = poolY + 4; y >= poolY - 3; y -= 1) {
        if (!surfaceStandable(bot, x, y, z)) continue;
        if (!surfaceCliffFree(bot, x, y, z)) continue;
        const d = me ? Math.hypot(Number(me.x) - (x + 0.5), Number(me.z) - (z + 0.5)) : flat;
        if (d < 2) break;
        cells.push({ x, y, z, d });
        break;
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  return cells[0] || null;
}

async function moldRecoverDryFooting(bot, ctx, mold, options, move) {
  const feet = moldFeet(bot); if (!feet || moldLocalFootingSafe(bot, feet)) return { ok: true, moved: false };
  const geom = moldGeometry(mold), seen = new Set(), picks = []; let unsafe = null;
  const add = (cell, bias = 0) => { const k = cellKey(cell); if (seen.has(k) || !moldLocalFootingSafe(bot, cell) || moldLavaEdgeUnsafe(bot, cell.x, cell.y, cell.z) || (geom && moldProtectedAuxCell(geom, cell)) || !moldLocalPathSafe(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, { edgeGuard: true, relaxStart: true })) return; seen.add(k); picks.push({ x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, d: Math.hypot(cell.x - feet.x, cell.z - feet.z) + Math.abs(cell.y - feet.y) * 1.5 + bias }); };
  if (mold) { const e = moldStairEntry(bot, mold, ctx?.state); if (e) add({ x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) }, -1); for (const s of moldStanceCandidates(mold, { planned: false, bot })) if (s.kind !== "frame") add({ x: Math.floor(s.x), y: Math.floor(s.y), z: Math.floor(s.z) }); }
  for (let dx = -4; dx <= 4; dx += 1) for (let dz = -4; dz <= 4; dz += 1) if (Math.hypot(dx, dz) <= 4.2) for (const dy of [0, 1, -1, 2]) add({ x: feet.x + dx, y: feet.y + dy, z: feet.z + dz });
  picks.sort((a, b) => a.d - b.d); const had = !!bot._toolLock;
  try {
    bot._toolLock = true;
    for (const p of picks.slice(0, 6)) {
      const man = Math.hypot(p.x - feet.fx, p.z - feet.fz) <= 3.2 && Math.abs(p.y - feet.fy) <= 1.2 ? await moldManualLocalStep(bot, ctx, p, { edgeGuard: true, relaxStart: true }) : null; if (man?.unsafe) { unsafe = man.why; break; } let moved = !!man?.ok;
      if (!moved && moldSpendGoto(ctx)) { const action = typeof ctx?.executeAction === "function" ? ctx.executeAction : liveExecuteAction; const res = await moldGuardedGoto(bot, ctx, action, { type: "goto", x: p.x, y: p.y, z: p.z, range: 0.7, timeoutMs: 2500 }); if (res?.unsafeEdge) { unsafe = res.unsafeEdge; break; } moved = res?.ok !== false; }
      const now = moldFeet(bot); if (moved && now && moldLocalFootingSafe(bot, now) && !moldLavaEdgeUnsafe(bot, now.x, now.y, now.z)) { move.moved = true; return { ok: true, moved: true, message: `lava mold: recovered dry footing to ${now.x},${now.y},${now.z}` }; }
    }
    const item = moldScaffoldItem(bot);
    if (!unsafe && item) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [-1, 0]) {
      const cell = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz }, uv = geom ? moldFrameUV(geom, cell) : null; if (geom && (!uv || WATER_CHANNEL.has(`${uv.u},${uv.v}`))) continue;
      const at = blockAt(bot, cell.x, cell.y, cell.z), st = { x: cell.x, y: cell.y + 1, z: cell.z }, f = blockAt(bot, st.x, st.y, st.z), h = blockAt(bot, st.x, st.y + 1, st.z);
      if (!at || !(moldAir(at) || moldSoft(at)) || moldFluid(at) || moldHot(at) || !f || !h || !(moldAir(f) || moldSoft(f)) || !(moldAir(h) || moldSoft(h)) || moldFluid(f) || moldHot(f) || moldFluid(h) || moldHot(h)) continue;
      if (moldLavaEdgeUnsafe(bot, cell.x, cell.y, cell.z) || moldLavaEdgeUnsafe(bot, st.x, st.y, st.z)) continue;
      if (!(await moldPlaceSolid(bot, cell, item, ctx, options, move)).ok) continue;
      await moldManualLocalStep(bot, ctx, { x: st.x + 0.5, y: st.y, z: st.z + 0.5 }, { edgeGuard: true, relaxStart: true });
      const now = moldFeet(bot); if (!now || !moldLocalFootingSafe(bot, now) || moldLavaEdgeUnsafe(bot, now.x, now.y, now.z)) continue;
      move.moved = true; return { ok: true, moved: true, message: `lava mold: placed dry footing at ${cell.x},${cell.y},${cell.z}` };
    }
  } finally { bot._toolLock = had; }
  return unsafe ? { ok: false, moved: false, unsafeEdge: unsafe, why: `recovery path unsafe ${unsafe}` } : { ok: false, moved: false };
}

export async function executeLavaMoldStep(bot, ctx = {}, options = {}) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : {};
  const move = { moved: false };
  const hpNow = Number(bot?.health ?? 20);
  const hpStored = Number(state._lavaMoldHpStart);
  const hpStart = Number.isFinite(hpStored) ? Math.max(hpNow, hpStored) : hpNow;
  delete state._lavaMoldHpStart;
  const urgentLava = () => moldInLavaContact(bot) || Number(bot?.health ?? 20) <= 14 || Number(bot?.health ?? 20) <= hpStart - 4;
  if (urgentLava()) { const evac = await moldLavaEvacuate(bot, ctx, move); if (evac) return evac; }
  const preFeet = moldFeet(bot);
  if (preFeet && !moldLocalFootingSafe(bot, preFeet)) { const rec = await moldRecoverDryFooting(bot, ctx, state._lavaMold || null, options, move); if (rec.unsafeEdge) { const lm = state._lavaMold; if (lm && moldRingObsidianCount(bot, lm) === 0) { const note = moldNoteDeferredFailure(ctx, lm, bot); if (note.banned) return { ok: true, banned: true, deferred: true, reason: "unsafe-route", message: `lava mold: site ${note.key} unsafe-route stalled ${note.n}x (${rec.why || "unsafe route"}) — banned`, unsafeEdge: rec.unsafeEdge, i: Number(lm.i) || 0, wet: Number(lm.wet) || 0, pit: Number(lm.pit) || 0 }; } return { ok: false, deferred: true, reason: "unsafe-route", message: rec.why, unsafeEdge: rec.unsafeEdge }; } if (rec.moved) return { ok: true, deferred: true, message: rec.message, i: Number(state._lavaMold?.i) || 0, wet: Number(state._lavaMold?.wet) || 0, pit: Number(state._lavaMold?.pit) || 0 }; }
  const startPos = bot?.entity?.position ? { x: Number(bot.entity.position.x), y: Number(bot.entity.position.y), z: Number(bot.entity.position.z) } : null;
  let mold = state._lavaMold;
  if (mold && mold.v !== 2) {
    // A mold from the old progression engine has a different step table. Do
    // not try to reinterpret it: ban its site and start from the real world.
    banMoldSite(state, mold);
    delete state._lavaMold;
    mold = null;
  }
  if (!mold) {
    const pool = options.pool || ctx.pool || null;
    const sources = Array.isArray(pool?.sources) ? pool.sources : [];
    const poolKey = moldPoolKeyFor(pool, sources);
    if (pool && Number(state._portalPoolBans?.[poolKey]) > Date.now()) {
      return {
        ok: true,
        declined: true,
        banned: true,
        message: `lava mold: lake ${poolKey} is banned — scouting another shore`,
        i: 0,
        wet: 0,
        pit: 0,
      };
    }
    const failBook = state._moldNoSiteFails && typeof state._moldNoSiteFails === "object" ? state._moldNoSiteFails : (state._moldNoSiteFails = {});
    const lakeKey = moldLakeAnchorKey(sources) || poolKey;
    if ((Number(failBook[lakeKey]) || 0) >= MOLD_NO_SITE_LIMIT) {
      if (Number(state._portalPoolBans?.[lakeKey]) > Date.now()) {
        moldBanPool(state, poolKey);
        return {
          ok: true,
          declined: true,
          banned: true,
          banMs: MOLD_POOL_BAN_MS,
          message: `lava mold: lake ${poolKey} is banned — scouting another shore (anchor ${lakeKey})`,
          i: 0,
          wet: 0,
          pit: 0,
        };
      }
      delete failBook[lakeKey];
    }
    const diagnostics = {};
    let site = await chooseLavaMoldSite(bot, ctx, pool, { ...options, diagnostics });
    let noSite = null;
    if (!site) {
      noSite = moldNoSiteState(state, lakeKey);
      if (noSite && !noSite.approach) {
        noSite.approach = true;
        const target = moldDryApproachCell(bot, pool, sources);
        if (target) {
          const moved = await moldGoto(bot, ctx, { x: target.x + 0.5, y: target.y, z: target.z + 0.5 }, move);
          if (moved.reason === "unsafe-route") return { ok: true, deferred: true, reason: "unsafe-route", message: moved.why || "unsafe route", unsafeEdge: moved.unsafeEdge, i: 0, wet: 0, pit: 0 }; if (moved.ok && moved.moved) {
            // One dry approach, then an extended search around pool.center.
            site = await chooseLavaMoldSite(bot, ctx, pool, { ...options, diagnostics, extended: true });
            if (!site) {
              return {
                ok: true,
                deferred: true,
                moved: true,
                message: `lava mold: no valid raycast-proven site yet — dry approach to ${target.x},${target.y},${target.z} (tested=${diagnostics.tested || 0})`,
                i: 0,
                wet: 0,
                pit: 0,
              };
            }
          }
        }
      }
      if (!site) {
        const fails = (Number(failBook[lakeKey]) || 0) + 1;
        failBook[lakeKey] = fails;
        if (noSite) noSite.fails = fails;
        const summary = `tested=${diagnostics.tested || 0} reasons=${JSON.stringify(diagnostics.reasons || {})}`;
        state._lavaMoldLastNoSite = {
          at: Date.now(),
          pool: poolKey,
          fails,
          tested: diagnostics.tested || 0,
          reasons: { ...(diagnostics.reasons || {}) },
        };
        if (fails >= MOLD_NO_SITE_LIMIT) {
          moldBanPool(state, poolKey);
          if (lakeKey !== poolKey) moldBanPool(state, lakeKey);
          delete state._lavaMold;
          delete state._lavaMoldIdle;
          delete state._lavaMoldNoSite;
          return {
            ok: true,
            declined: true,
            banned: true,
            banMs: MOLD_POOL_BAN_MS,
            message: `lava mold: no valid raycast-proven site near the chosen pool — lake ${poolKey} banned after ${fails} searches (${summary})`,
            i: 0,
            wet: 0,
            pit: 0,
          };
        }
        return {
          ok: true,
          declined: true,
          message: `lava mold: no valid raycast-proven site near the chosen pool (${summary}; search ${fails}/${MOLD_NO_SITE_LIMIT})`,
          i: 0,
          wet: 0,
          pit: 0,
        };
      }
    }
    if (noSite) delete state._lavaMoldNoSite;
    delete failBook[lakeKey];
    mold = createMoldState(site, pool || site.pool);
    moldCommit(ctx, mold);
    moldResetIdle(ctx);
    return {
      ok: true,
      message: `lava mold: site ${mold.ox},${mold.oy},${mold.oz} axis=${mold.axis} front=${mold.front} (${site.reachable} sources in reach, grade ${mold.grade?.cost ?? 0})`,
      i: 0,
      wet: 0,
      pit: 0,
      selected: true,
    };
  }
  if (!mold.pool || !Array.isArray(mold.pool.sources) || !mold.pool.sources.length) {
    const pool = options.pool || ctx.pool || null;
    if (pool?.sources?.length) mold.pool = { key: pool.key || null, sources: pool.sources.map(posOf).filter(Boolean), count: pool.sources.length };
  }
  reconstructLavaMold(bot, mold);
  moldCommit(ctx, mold);
  if (mold.lit || mold.i >= mold.steps.length) {
    const litCell = moldCellAt(moldGeometry(mold), ...MOLD_INTERIOR_UV[0], 0);
    const summaryMold = {
      ox: mold.ox, oy: mold.oy, oz: mold.oz, axis: mold.axis, front: mold.front,
      i: mold.i, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0, scooped: [...(mold.scooped || [])],
    };
    delete state._lavaMold;
    return { ok: true, lit: { position: new Vec3(litCell.x, litCell.y, litCell.z) }, mold: summaryMold, message: "lava mold complete", i: mold.steps.length, wet: mold.wet, pit: mold.pit, scooped: mold.scooped };
  }
  const step = mold.steps[mold.i];
  const progressMark = () => moldProgressSignature(bot, mold);
  const progressBefore = progressMark();
  const noteProgress = () => {
    if (progressMark() !== progressBefore) { moldResetStepFails(ctx, mold); moldResetDeferredFailures(ctx, mold); }
  };
  let result;
  try {
    if (step.t === "prep") result = await moldPrepare(bot, ctx, mold, options, move);
    else if (step.t === "build" && step.what === "stair") result = await moldBuildStair(bot, ctx, mold, options, move);
    else if (step.t === "build" && step.what === "wall") result = await moldBuildWall(bot, ctx, mold, options, move);
    else if (step.t === "cast") {
      if (step.support) {
        const support = await moldEnsureSupportBlock(bot, ctx, mold, step.support.u, step.support.v, options, move);
        if (!support.ok) result = support;
        else if (!support.done) {
          moldCommit(ctx, mold);
          noteProgress();
          if (urgentLava()) { const evac = await moldLavaEvacuate(bot, ctx, move); if (evac) return { ...evac, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 }; }
          state._lavaMoldHpStart = hpStart;
          return { ok: true, message: support.message || "temporary support pending", i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
        }
      }
      if (!result) {
        const castGeom = moldGeometry(mold);
        const ring = moldCellAt(castGeom, step.u, step.v, 0);
        const ringBlock = ring ? blockAt(bot, ring.x, ring.y, ring.z) : null;
        if (mold.sub >= 1 || isLavaSource(ringBlock)) {
          result = await moldCoolAndScoop(bot, ctx, mold, step, options, move);
        } else {
          const lava = await moldPourLava(bot, ctx, mold, step, options, move);
          if (!lava.ok) result = lava;
          else if (lava.done) result = { ok: true, done: true };
          else {
            moldCommit(ctx, mold);
            if (lava.deferred || mold.sub === 0) {
              noteProgress();
              if (urgentLava()) { const evac = await moldLavaEvacuate(bot, ctx, move); if (evac) return { ...evac, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 }; }
              state._lavaMoldHpStart = hpStart;
              return { ok: true, message: lava.message || "lava pour pending", i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
            }
            result = await moldCoolAndScoop(bot, ctx, mold, step, options, move);
          }
        }
      }
    } else if (step.t === "clean") result = await moldCleanInterior(bot, ctx, mold, options, move);
    else if (step.t === "ready") result = await moldReadyFrame(bot, ctx, mold, options, move);
    else if (step.t === "light") result = await moldLightFrame(bot, ctx, mold, options, move);
    else return { ok: false, message: `lava mold: unknown step ${step.t}` };
  } catch (err) {
    result = { ok: false, fail: err?.message || String(err) };
  }
  if (!result) result = { ok: false, fail: "step produced no result" };
  if (urgentLava() && result?.reason !== "unsafe-route") { const evac = await moldLavaEvacuate(bot, ctx, move); if (evac) return { ...evac, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 }; }
  noteProgress();
  if (result.ok === false && result.reason === "unsafe-route") {
    if (progressMark() === progressBefore && moldRingObsidianCount(bot, mold) === 0) {
      const note = moldNoteDeferredFailure(ctx, mold, bot);
      if (note.banned) return { ok: true, banned: true, deferred: true, reason: "unsafe-route", message: `lava mold: site ${note.key} unsafe-route stalled ${note.n}x (${result.why || "unsafe route"}) — banned`, unsafeEdge: result.unsafeEdge, i: Number(mold?.i) || 0, wet: Number(mold?.wet) || 0, pit: Number(mold?.pit) || 0 };
    }
    return { ok: true, deferred: true, reason: "unsafe-route", message: result.why || "unsafe route", unsafeEdge: result.unsafeEdge, i: Number(mold?.i) || 0, wet: Number(mold?.wet) || 0, pit: Number(mold?.pit) || 0 };
  }
  if (result.ok === false && result.needsWater) {
    moldCommit(ctx, mold);
    return {
      ok: true,
      deferred: true,
      needsWater: true,
      reason: "cast-water-refill",
      message: result.message || "lava mold: water_bucket refill needed — site preserved",
      i: Number(mold.i) || 0,
      wet: Number(mold.wet) || 0,
      pit: Number(mold.pit) || 0,
    };
  }
  if (result.ok === false && result.retry) {
    return {
      ok: true,
      retry: true,
      message: `lava mold: ${result.why || "safe retry"}`,
      i: Number(mold.i) || 0,
      wet: Number(mold.wet) || 0,
      pit: Number(mold.pit) || 0,
    };
  }
  if (result.ok === false && result.fail) {
    const refusal = result.banned && result.bannedMs
      ? { ok: true, banned: true, bannedMs: result.bannedMs, message: result.fail, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 }
      : moldRefusal(ctx, mold, result.fail, options);
    if (refusal?.banned && state._lavaMold === undefined) {
      const pool = options.pool || ctx.pool || (mold.pool
        ? { key: mold.pool.key, sources: mold.pool.sources || [], count: mold.pool.count || (mold.pool.sources || []).length }
        : null);
      if (pool?.sources?.length) {
        const diagnostics = {};
        const nextSite = await chooseLavaMoldSite(bot, ctx, pool, { ...options, diagnostics });
        if (nextSite) {
          const nextMold = createMoldState(nextSite, pool || nextSite.pool);
          moldCommit(ctx, nextMold);
          moldResetIdle(ctx);
          return {
            ok: true,
            banned: true,
            selected: true,
            message: `${refusal.message}; next site ${nextMold.ox},${nextMold.oy},${nextMold.oz}`,
            i: 0,
            wet: 0,
            pit: 0,
          };
        }
      }
    }
    return refusal;
  }
  if (result.ok === false && result.deferred) {
    if (result.reason === "lava-edge" || result.reason === "lava-contact") { const evac = await moldLavaEvacuate(bot, ctx, move); if (evac) return { ...evac, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 }; }
    const dfeet = moldFeet(bot);
    if (dfeet && !moldLocalFootingSafe(bot, dfeet)) { const rec = await moldRecoverDryFooting(bot, ctx, mold, options, move); if (rec.moved) { moldResetIdle(ctx); return { ok: true, message: rec.message, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0, deferred: true }; } }
    const activeProgress = moldActiveProgress(bot, mold);
    const detail = String(result.why || "lava mold repositioning");
    const nowPos = bot?.entity?.position;
    const drift = startPos && nowPos ? Math.hypot(Number(nowPos.x) - startPos.x, Number(nowPos.z) - startPos.z) : 0;
    if (move.moved || drift >= 2) {
      const site = moldSiteKey(mold) || "site";
      const rep = state._moldRepos?.key === site ? state._moldRepos : (state._moldRepos = { key: site, cells: {}, n: 0 });
      const cellOf = (p) => (p ? `${Math.floor(Number(p.x))},${Math.floor(Number(p.y))},${Math.floor(Number(p.z))}` : null);
      if (startPos) rep.cells[cellOf(startPos)] = 1;
      const cell = cellOf(nowPos);
      if (cell && !rep.cells[cell]) {
        rep.cells[cell] = 1; rep.n = 0; moldResetIdle(ctx); moldResetStepFails(ctx, mold);
        return { ok: true, message: detail, i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
      }
      rep.n = (Number(rep.n) || 0) + 1;
      if (rep.n < 5) return { ok: true, message: detail, i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
    }
    const wet = result.reason === "wet-stance" || /wet goal rejected|not dry/i.test(detail);
    if (wet || /deep water|wet goal rejected|not dry|shallow/i.test(detail)) {
      const key = moldSiteKey(mold) || "site";
      const wetLimit = activeProgress ? MOLD_IDLE_ESCALATE + 1 : 3;
      const n = !wet ? 0 : state._lavaMoldWet?.key === key ? (Number(state._lavaMoldWet.n) || 0) + 1 : 1;
      if (n < wetLimit) {
        if (wet) state._lavaMoldWet = { key, n };
        moldResetIdle(ctx);
        return { ok: true, message: `lava mold: ${detail} — site preserved, dry reroute next beat`, i: Number(mold.i) || 0, wet: mold.wet, pit: mold.pit, deferred: true };
      }
      const wetBan = Object.keys(moldScoopBans(state)).find((k) => k.startsWith("stand:"));
      if (wetBan) { const [bx, by, bz] = wetBan.slice(6).split(",").map(Number); await moldGoto(bot, ctx, { x: bx + 0.5, y: by, z: bz + 0.5, kind: "shore", shoreKey: wetBan.slice(6), range: 0.5, tol: 0.6 }, move); }
      const wetKey = banMoldSite(state, mold);
      delete state._lavaMold; delete state._lavaMoldIdle;
      const wetLive = moldLiveLavaSources(bot, mold).map((s) => ({ x: s.x, y: s.y, z: s.z }));
      const wetPool = options.pool?.sources?.length ? options.pool : wetLive.length ? { key: mold.pool?.key || null, sources: wetLive, count: wetLive.length } : null;
      let wetSite = wetPool ? await chooseLavaMoldSite(bot, ctx, wetPool, { ...options }) : null;
      if (!wetSite && wetPool) for (const o of moldPadOrigins(bot)) if (!moldSiteBanned(state, o) && moldPadPlan(bot, o, wetPool).ok) { wetSite = o; break; }
      if (wetSite) {
        const nextMold = createMoldState(wetSite, wetPool || wetSite.pool);
        moldCommit(ctx, nextMold); moldResetIdle(ctx);
        return { ok: true, banned: true, selected: true, deferred: true, message: `lava mold: ${n} wet-route beats at site ${wetKey} (${detail}) — site banned; next site ${nextMold.ox},${nextMold.oy},${nextMold.oz}`, i: 0, wet: 0, pit: 0 };
      }
      return { ok: true, escalated: true, deferred: true, message: `lava mold: ${n} wet-route beats at site ${wetKey} (${detail}) — site banned, re-siting`, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 };
    }
    const chk = `${moldSiteKey(mold) || "site"}|${Number(mold.i) || 0}|${Number(mold.pit) || 0}|${moldRingObsidianCount(bot, mold)}`;
    if (state._moldStanceChurn && state._moldStanceChurn.key !== chk) delete state._moldStanceChurn;
    if (state._moldStanceChurnDone && state._moldStanceChurnDone !== chk) delete state._moldStanceChurnDone;
    const stanceChurn = activeProgress && !!step && step.t !== "prep" && /pathfinder|timeout|no path|no route|superseded/i.test(detail);
    if (stanceChurn && state._moldStanceChurnDone !== chk) {
      const ch = state._moldStanceChurn && state._moldStanceChurn.key === chk ? state._moldStanceChurn : (state._moldStanceChurn = { key: chk, n: 0 });
      ch.n = (Number(ch.n) || 0) + 1;
      if (ch.n <= MOLD_IDLE_ESCALATE * 2) {
        delete state._lavaMoldIdle;
        return { ok: true, message: `lava mold: ${detail} — rotating a local stance`, i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
      }
      state._moldStanceChurnDone = chk;
      delete state._moldStanceChurn;
    }
    const idle = moldNoteIdle(ctx, mold, detail, result.reason);
    try {
      ctx?.log?.(`[mold] idle reason=${result.reason || "reposition"} detail=${detail} strike=${idle.n}/${MOLD_IDLE_ESCALATE} site=${idle.key}`);
    } catch {
      /* diagnostics must never break the cast */
    }
    const strikeLimit = /pathfinder|timeout|blocked|refused/i.test(detail) ? (activeProgress ? MOLD_IDLE_ESCALATE : 2) : MOLD_IDLE_ESCALATE;
    if ((state._moldRepos?.key === (moldSiteKey(mold) || "site") && Number(state._moldRepos?.n) >= 5) || idle.n >= strikeLimit) {
      // Same spot, same refusal, three beats: the pad is dead. Ban it and move
      // to another valid dry site at the same lake (never ban the whole lake).
      const key = banMoldSite(state, mold);
      delete state._lavaMold;
      delete state._lavaMoldIdle;
      const live = moldLiveLavaSources(bot, mold).map((s) => ({ x: s.x, y: s.y, z: s.z }));
      const resitPool = options.pool?.sources?.length
        ? options.pool
        : (live.length ? { key: mold.pool?.key || null, sources: live, count: live.length } : null);
      const nextSite = resitPool ? await chooseLavaMoldSite(bot, ctx, resitPool, { ...options }) : null;
      if (nextSite) {
        const nextMold = createMoldState(nextSite, resitPool);
        moldCommit(ctx, nextMold);
        moldResetIdle(ctx);
        return {
          ok: true,
          banned: true,
          selected: true,
          message: `lava mold: ${idle.n} idle beats at site ${key} (${detail}) — site banned; next site ${nextMold.ox},${nextMold.oy},${nextMold.oz}`,
          i: 0,
          wet: 0,
          pit: 0,
        };
      }
      return {
        ok: true,
        escalated: true,
        deferred: true,
        message: `lava mold: ${idle.n} idle beats at site ${key} (${detail}) — site banned, re-siting`,
        i: Number(mold.i) || 0,
        wet: Number(mold.wet) || 0,
        pit: Number(mold.pit) || 0,
      };
    }
    return { ok: true, message: detail, i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
  }
  if (result.ok === false) return result;
  moldResetIdle(ctx);
  if (result.done) {
    mold.i += 1;
    mold.sub = 0;
    moldCommit(ctx, mold);
    moldResetStepFails(ctx, mold);
  } else if (move.moved) {
    moldCommit(ctx, mold);
    moldResetStepFails(ctx, mold);
  } else {
    moldCommit(ctx, mold);
    moldResetStepFails(ctx, mold);
  }
  if (mold.i >= mold.steps.length && mold.lit) {
    const geom = moldGeometry(mold);
    const first = moldCellAt(geom, ...MOLD_INTERIOR_UV[0], 0);
    const lit = { position: new Vec3(first.x, first.y, first.z) };
    const summaryMold = {
      ox: mold.ox, oy: mold.oy, oz: mold.oz, axis: mold.axis, front: mold.front,
      i: mold.i, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0, scooped: [...(mold.scooped || [])],
    };
    const summary = { ok: true, lit, mold: summaryMold, message: "lava mold complete: 6/6 nether_portal", i: mold.i, wet: mold.wet, pit: mold.pit, scooped: mold.scooped };
    delete state._lavaMold;
    return summary;
  }
  return {
    ok: true,
    message: result.message || (result.done ? `step ${mold.i}/${mold.steps.length} complete` : "working"),
    i: mold.i,
    wet: Number(mold.wet) || 0,
    pit: Number(mold.pit) || 0,
    lit: result.lit ? { position: litCellOf(mold) } : undefined,
    deferred: !!result.deferred,
  };
}

function litCellOf(mold) {
  const geom = moldGeometry(mold);
  const first = geom ? moldCellAt(geom, ...MOLD_INTERIOR_UV[0], 0) : { x: 0, y: 0, z: 0 };
  return new Vec3(first.x, first.y, first.z);
}
