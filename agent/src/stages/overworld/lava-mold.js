import { Vec3 } from "vec3";
import { isLavaSource } from "../../actions.js";

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const STONE_SCAFFOLD_RE = /^(cobblestone|cobbled_deepslate|blackstone|stone|deepslate|andesite|diorite|granite|tuff)$/;
const WOOD_SCAFFOLD_RE = /^(.*_planks|.*_log|.*_wood|.*_stem|.*_hyphae)$/;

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

function assessShore(bot, sources, me) {
  const shores = shoreCandidatesAround(bot, sources);
  let best = null;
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
    if (accessible >= sources.length) break;
  }
  return best;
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
    const shore = assessShore(bot, cluster.sources, me);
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
function moldFindItem(bot, name) {
  const wanted = normalizeName(name);
  return moldItems(bot).find((it) => normalizeName(it?.name) === wanted && (Number(it.count) || 0) > 0) || null;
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
  for (const name of ["cobblestone", "cobbled_deepslate", "blackstone", "stone"]) {
    if (moldCount(bot, name) > 0) return name;
  }
  return null;
}
function moldSleep(ctx, options, ms) {
  const fn = options?.sleep || ctx?.moldSleep;
  if (typeof fn === "function") return Promise.resolve(fn(ms));
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}
async function moldEquip(bot, name) {
  const item = moldFindItem(bot, name);
  if (!item || typeof bot?.equip !== "function") return false;
  try {
    await bot.equip(item, "hand");
    return true;
  } catch {
    return false;
  }
}
async function moldEquipCheapPickaxe(bot) {
  for (const name of MOLD_PICK_ORDER) {
    if (moldCount(bot, name) > 0 && (await moldEquip(bot, name))) return name;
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
  if (!geom) return { ok: false, why: "no geometry" };
  const cell = moldCellAt(geom, u, v, -1);
  if (!cell) return { ok: false, why: "no cell" };
  const back = blockAt(bot, cell.x, cell.y, cell.z);
  if (!moldCellIsSolid(back)) return { ok: false, why: "back wall missing", cell };
  const eye = moldEye(bot);
  if (!eye) return { ok: false, why: "no eye" };
  const center = moldCenter(cell);
  const delta = center.clone().subtract(eye);
  const distance = delta.norm();
  if (!(distance > 0.01)) return { ok: false, why: "zero ray" };
  const dir = delta.scale(1 / distance);
  const hit = await moldWorldRaycast(bot, eye, dir, distance + 1.5);
  const hitPos = hit ? moldOwnerCell(hit) : null;
  if (!hitPos || hitPos.x !== cell.x || hitPos.y !== cell.y || hitPos.z !== cell.z) {
    return { ok: false, why: "ray missed the back wall", cell, hit: hitPos };
  }
  const expected = geom.axis === "x"
    ? geom.front === 1 ? MOLD_FACE_SOUTH : MOLD_FACE_NORTH
    : geom.front === 1 ? MOLD_FACE_EAST : MOLD_FACE_WEST;
  if (Number(hit.face) !== expected) {
    return { ok: false, why: `ray hit face ${hit.face}, want ${expected}`, cell, hit: hitPos };
  }
  const facePoint = hit.intersect && typeof hit.intersect.distanceTo === "function" ? hit.intersect : center;
  const faceDistance = facePoint.distanceTo(eye);
  const reach = Number(options.reach) || MOLD_REACH;
  if (!(faceDistance <= reach + 0.001)) return { ok: false, why: `face ${faceDistance.toFixed(2)}m out of reach`, cell, distance: faceDistance };
  if (options.aim !== false) {
    try {
      await bot.lookAt(facePoint, true);
    } catch {
      return { ok: false, why: "lookAt failed", cell };
    }
  }
  return { ok: true, cell, distance: faceDistance, hit, facePoint };
}

async function moldAimFluidSource(bot, cell, options = {}) {
  const eye = moldEye(bot);
  if (!eye) return { ok: false, why: "no eye" };
  const center = moldCenter(cell);
  const delta = center.clone().subtract(eye);
  const distance = delta.norm();
  const reach = Number(options.reach) || MOLD_SCOOP_REACH;
  if (!(distance <= reach + 0.001)) return { ok: false, why: `source ${distance.toFixed(2)}m out of reach` };
  const dir = delta.scale(1 / distance);
  const blockHit = await moldWorldRaycast(bot, eye, dir, Math.max(0.05, distance - 0.05));
  if (blockHit && moldCellIsSolid(blockHit)) {
    return { ok: false, why: "source ray blocked", hit: moldOwnerCell(blockHit) };
  }
  if (options.aim !== false) {
    try {
      await bot.lookAt(center, true);
    } catch {
      return { ok: false, why: "lookAt failed" };
    }
  }
  return { ok: true, cell, distance };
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

// A cube is placed through the real placeBlock primitive against a verified
// reference face. This keeps the engine free of the action layer's implicit
// goto while the test can still assert the exact face and held item.
async function moldPlaceSolid(bot, cell, item) {
  const existing = blockAt(bot, cell.x, cell.y, cell.z);
  if (moldCellIsSolid(existing)) return { ok: true, already: true };
  if (existing && !moldAir(existing) && !moldSoft(existing)) {
    return { ok: false, why: `target occupied by ${normalizeName(existing.name)}` };
  }
  if (existing && moldSoft(existing)) {
    const dug = await moldDigSoft(bot, cell);
    if (!dug) return { ok: false, why: "soft target would not clear" };
  }
  const eye = moldEye(bot);
  if (!eye) return { ok: false, why: "no eye" };
  const dirs = [
    [[0, -1, 0], MOLD_FACE_TOP, new Vec3(0, 1, 0)],
    [[0, 1, 0], MOLD_FACE_BOTTOM, new Vec3(0, -1, 0)],
    [[0, 0, -1], MOLD_FACE_SOUTH, new Vec3(0, 0, 1)],
    [[0, 0, 1], MOLD_FACE_NORTH, new Vec3(0, 0, -1)],
    [[-1, 0, 0], MOLD_FACE_EAST, new Vec3(1, 0, 0)],
    [[1, 0, 0], MOLD_FACE_WEST, new Vec3(-1, 0, 0)],
  ];
  for (const [[dx, dy, dz], face, faceVec] of dirs) {
    const refPos = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
    const ref = blockAt(bot, refPos.x, refPos.y, refPos.z);
    if (!moldCellIsSolid(ref)) continue;
    const facePoint = new Vec3(refPos.x + 0.5, refPos.y + 0.5, refPos.z + 0.5).add(faceVec.clone().scale(0.5));
    const distance = facePoint.distanceTo(eye);
    if (!(distance <= 4.2 + 0.001)) continue;
    const delta = facePoint.clone().subtract(eye);
    const len = delta.norm();
    const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / len), len + 0.5);
    const hitPos = hit ? moldOwnerCell(hit) : null;
    if (!hitPos || hitPos.x !== refPos.x || hitPos.y !== refPos.y || hitPos.z !== refPos.z) continue;
    if (Number(hit.face) !== face) continue;
    if (!(await moldEquip(bot, item))) return { ok: false, why: `no ${item}` };
    try {
      await bot.placeBlock(ref, faceVec);
    } catch (err) {
      return { ok: false, why: err?.message || "placeBlock threw" };
    }
    const after = blockAt(bot, cell.x, cell.y, cell.z);
    return moldCellIsSolid(after) ? { ok: true } : { ok: false, why: "placement did not verify" };
  }
  return { ok: false, why: "no reachable reference face" };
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
  try {
    if (typeof bot.dig === "function") await bot.dig(b, true);
    else return false;
  } catch {
    return false;
  }
  return moldAir(blockAt(bot, cell.x, cell.y, cell.z));
}

async function moldDigInterior(bot, cell) {
  const b = blockAt(bot, cell.x, cell.y, cell.z);
  if (moldAir(b) || normalizeName(b?.name) === "nether_portal") return true;
  if (moldFluid(b) || moldHot(b) || moldUnbreakable(b)) return false;
  if (!(await moldEquipCheapPickaxe(bot))) return false;
  try {
    await bot.lookAt?.(moldCenter(cell), true);
  } catch {
    /* dig still attempted */
  }
  try {
    if (typeof bot.dig === "function") await bot.dig(b, true);
    else return false;
  } catch {
    return false;
  }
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
  const face = moldFacePoint(geom, u, v);
  if (!face) return { ok: false, why: "no face" };
  const back = blockAt(bot, face.back.x, face.back.y, face.back.z);
  if (!moldCellIsSolid(back)) return { ok: false, why: "back wall missing" };
  const delta = face.point.clone().subtract(stance.eye);
  const len = delta.norm();
  if (!(len <= MOLD_REACH + 0.001)) return { ok: false, why: "reach" };
  const hit = await moldWorldRaycast(bot, stance.eye, delta.scale(1 / len), len + 0.5);
  const p = hit ? moldOwnerCell(hit) : null;
  if (!p || p.x !== face.back.x || p.y !== face.back.y || p.z !== face.back.z) return { ok: false, why: "ray miss" };
  const expected = geom.axis === "x"
    ? geom.front === 1 ? MOLD_FACE_SOUTH : MOLD_FACE_NORTH
    : geom.front === 1 ? MOLD_FACE_EAST : MOLD_FACE_WEST;
  if (Number(hit.face) !== expected) return { ok: false, why: "wrong face" };
  return { ok: true };
}

function moldPickStance(bot, mold, u, v, { planned = false } = {}) {
  const candidates = moldStanceCandidates(mold, { planned, bot: planned ? null : bot }).filter((s) => s.kind === "stair" || s.kind === "ground");
  let best = null;
  for (const stance of candidates) {
    const reach = moldStanceFaceReach(bot, mold, stance, u, v, { verify: false });
    if (!reach.ok) continue;
    const score = reach.distance + (stance.kind === "stair" ? 0 : 0.15);
    if (!best || score < best.score) best = { ...stance, score, distance: reach.distance };
  }
  return best;
}

function moldStanceCurrent(bot, stance) {
  const p = bot?.entity?.position;
  if (!p || !stance) return false;
  return Math.abs(Number(p.y) - stance.y) <= 0.7 && Math.hypot(Number(p.x) - stance.x, Number(p.z) - stance.z) <= 0.8;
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

async function moldGoto(bot, ctx, stance, move) {
  if (moldStanceCurrent(bot, stance)) return { ok: true, moved: false };
  if (move.moved) return { ok: false, deferred: true, why: "already moved this beat" };
  if (!moldSpendGoto(ctx)) return { ok: false, deferred: true, why: "goto budget spent" };
  move.moved = true;
  const action = ctx?.executeAction;
  if (typeof action !== "function") return { ok: false, deferred: true, why: "no goto action" };
  const result = await action(bot, { type: "goto", x: stance.x, y: stance.y, z: stance.z, range: 0.7, timeoutMs: 5000 }).catch((err) => ({ ok: false, message: err?.message || String(err) }));
  if (result && result.ok === false) return { ok: false, blocked: true, why: result.message || "goto refused" };
  if (!moldStanceCurrent(bot, stance)) return { ok: false, blocked: true, why: "goto did not land on the stance" };
  return { ok: true, moved: true };
}

async function moldScoopSource(bot, ctx, mold, options, move) {
  const sources = Array.isArray(mold?.pool?.sources) ? mold.pool.sources : [];
  const used = new Set(Array.isArray(mold.scooped) ? mold.scooped : []);
  const eye = moldEye(bot);
  if (!eye) return { ok: false, fail: "no eye" };
  let best = null;
  for (const source of sources) {
    const p = posOf(source);
    if (!p || used.has(moldCellKeyOf(p))) continue;
    const b = blockAt(bot, p.x, p.y, p.z);
    if (!isLavaSource(b)) continue;
    const d = moldCenter(p).distanceTo(eye);
    if (!(d <= MOLD_SCOOP_REACH + 0.001)) continue;
    if (!(await moldRayClearToCell(bot, eye, p))) continue;
    if (!best || d < best.distance) best = { p, distance: d };
  }
  if (!best) {
    // The current stance cannot see a source; move to a planned scoop stance
    // that has a verified clear ray before declaring a site failure.
    const candidates = moldStanceCandidates(mold, { planned: false, bot }).filter((s) => s.kind === "stair" || s.kind === "ground");
    let choice = null;
    for (const source of sources) {
      const p = posOf(source);
      if (!p || used.has(moldCellKeyOf(p))) continue;
      if (!isLavaSource(blockAt(bot, p.x, p.y, p.z))) continue;
      for (const stance of candidates) {
        const d = moldCenter(p).distanceTo(stance.eye);
        if (!(d <= MOLD_SCOOP_REACH + 0.001)) continue;
        if (!(await moldRayClearToCell(bot, stance.eye, p))) continue;
        const score = d + (stance.kind === "stair" ? 0 : 0.1);
        if (!choice || score < choice.score) choice = { p, stance, score };
      }
    }
    if (!choice) return { ok: false, fail: "no reachable lava source left in the chosen pool" };
    const moved = await moldGoto(bot, ctx, choice.stance, move);
    if (!moved.ok) return { ok: false, deferred: true, why: moved.why || "scoop stance" };
    return { ok: true, moved: true, message: "repositioned for a lava scoop" };
  }
  if (moldHeldName(bot) !== "bucket") {
    if (!(await moldEquip(bot, "bucket"))) return { ok: false, fail: "empty bucket missing for the lava scoop" };
  }
  const aim = await moldAimFluidSource(bot, best.p, { reach: MOLD_SCOOP_REACH });
  if (!aim.ok) return { ok: false, fail: `lava scoop aim: ${aim.why}` };
  if (!(await moldActivate(bot))) return { ok: false, fail: "lava scoop activate failed" };
  await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
  const still = blockAt(bot, best.p.x, best.p.y, best.p.z);
  if (isLavaSource(still)) return { ok: false, fail: "lava source did not leave the lake" };
  mold.scooped = [...used, moldCellKeyOf(best.p)];
  mold.pit = (Number(mold.pit) || 0) + 1;
  mold.sub = 0;
  return { ok: true, scooped: best.p, message: `scooped lava at ${best.p.x},${best.p.y},${best.p.z}` };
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

function moldRefusal(ctx, mold, why, options = {}) {
  const state = ctx?.state || {};
  const key = moldSiteKey(mold);
  if (!state._moldStepFails || typeof state._moldStepFails !== "object") state._moldStepFails = {};
  const n = (Number(state._moldStepFails[key]) || 0) + 1;
  state._moldStepFails[key] = n;
  if (n >= Number(options?.failureLimit || 2)) {
    banMoldSite(state, mold);
    delete state._lavaMold;
    return { ok: false, message: `lava mold: site ${key} failed ${n}x (${why}) — banned`, banned: true, i: Number(mold.i) || 0 };
  }
  return { ok: true, message: `lava mold: ${why} at ${key} (retry ${n}/2)`, retry: true, i: Number(mold.i) || 0, wet: Number(mold.wet) || 0, pit: Number(mold.pit) || 0 };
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

async function moldPrepare(bot, ctx, mold, options, move) {
  const stance = moldWorkStance(bot, mold, options, { allowFrame: true });
  if (!stance) return { ok: false, fail: "no standable prep stance beside the frame" };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved to the mold prep stance" : null } : { ok: false, deferred: true, why: moved.why };
  }
  const geom = moldGeometry(mold);
  // Clear soft plants/snow/leaves in the whole working volume first: a plant
  // is not a support, and placeBlock refuses an occupied target.
  for (let w = -1; w <= 2; w += 1) {
    for (let v = -1; v <= 4; v += 1) {
      for (let u = 0; u <= 3; u += 1) {
        const cell = moldCellAt(geom, u, v, w);
        const b = blockAt(bot, cell.x, cell.y, cell.z);
        if (moldSoft(b)) {
          const dug = await moldDigSoft(bot, cell);
          moldCommit(ctx, mold);
          if (!dug) return { ok: false, fail: `soft block at ${cell.x},${cell.y},${cell.z} would not clear` };
        } else if (b && !moldAir(b) && !moldCellIsSolid(b)) {
          return { ok: false, fail: `non-solid obstacle ${normalizeName(b.name)} at ${cell.x},${cell.y},${cell.z}` };
        }
      }
    }
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the mold pad" };
  for (let w = -1; w <= 2; w += 1) {
    for (let u = 0; u <= 3; u += 1) {
      const cell = moldCellAt(geom, u, -1, w);
      if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) continue;
      const placed = await moldPlaceSolid(bot, cell, item);
      moldCommit(ctx, mold);
      if (!placed.ok) return { ok: false, fail: `pad support at ${cell.x},${cell.y},${cell.z}: ${placed.why}` };
    }
  }
  return { ok: true, done: true, message: "mold pad and supports are solid" };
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
  const phases = [
    { v: 0, cells: [0, 1, 2, 3], stance: () => moldAlignedWorkStance(bot, mold, 1) || moldWorkStance(bot, mold, options, { allowFrame: true }) },
    { v: 1, cells: [1, 2, 3], stance: () => moldStanceCandidates(mold, { planned: false, bot }).find((s) => s.kind === "stair" && s.u === 0) || null },
    { v: 2, cells: [2, 3], stance: () => moldStanceCandidates(mold, { planned: false, bot }).find((s) => s.kind === "stair" && s.u === 1) || null },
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
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? `moved to stair layer v=${phase.v}` : null } : { ok: false, deferred: true, why: moved.why };
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the stair" };
  const uStance = moldStanceU(geom, stance);
  const order = [...phase.cells].sort((a, b) => Math.abs(b - uStance) - Math.abs(a - uStance));
  for (const u of order) {
    const cell = moldCellAt(geom, u, phase.v, 2);
    if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) continue;
    const placed = await moldPlaceSolid(bot, cell, item);
    moldCommit(ctx, mold);
    if (!placed.ok) return { ok: false, fail: `stair at ${cell.x},${cell.y},${cell.z}: ${placed.why}` };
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

async function moldBuildWall(bot, ctx, mold, options, move) {
  const geom = moldGeometry(mold);
  let row = -1;
  for (let v = 0; v <= 4; v += 1) {
    const missing = [0, 1, 2, 3].some((u) => {
      const cell = moldCellAt(geom, u, v, -1);
      return !moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z));
    });
    if (missing) { row = v; break; }
  }
  if (row < 0) return { ok: true, done: true, message: "4x5 back wall is solid" };
  const stance = moldRowBuildStance(bot, mold, row);
  if (!stance) return { ok: false, fail: `no stance sees the back-wall layer v=${row}` };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? `moved to wall layer v=${row}` : null } : { ok: false, deferred: true, why: moved.why };
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the back wall" };
  const uStance = moldStanceU(geom, stance);
  const order = [0, 1, 2, 3].sort((a, b) => Math.abs(b - uStance) - Math.abs(a - uStance));
  for (const u of order) {
    const cell = moldCellAt(geom, u, row, -1);
    const b = blockAt(bot, cell.x, cell.y, cell.z);
    if (moldCellIsSolid(b)) continue;
    if (b && (moldFluid(b) || moldHot(b) || moldUnbreakable(b))) {
      return { ok: false, fail: `back wall cell ${cell.x},${cell.y},${cell.z} holds ${normalizeName(b.name)}` };
    }
    const placed = await moldPlaceSolid(bot, cell, item);
    moldCommit(ctx, mold);
    if (!placed.ok) return { ok: false, fail: `back wall at ${cell.x},${cell.y},${cell.z}: ${placed.why}` };
  }
  let left = false;
  for (let v = 0; v <= 4 && !left; v += 1) {
    for (let u = 0; u <= 3; u += 1) {
      const cell = moldCellAt(geom, u, v, -1);
      if (!moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) { left = true; break; }
    }
  }
  if (left) return { ok: true, deferred: true, message: `back wall layer v=${row} placed` };
  // The bottom corner scaffolds sit in the frame plane directly in front of
  // the wall's bottom cells. They are placed only after the wall is complete,
  // otherwise their cubes occlude the wall's top-face reference rays.
  const cornerStance = moldAlignedWorkStance(bot, mold, 1) || moldWorkStance(bot, mold, options, { allowFrame: true });
  if (!cornerStance) return { ok: false, fail: "no standable stance for the bottom corners" };
  if (!moldStanceCurrent(bot, cornerStance)) {
    const moved = await moldGoto(bot, ctx, cornerStance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the bottom corners" : null } : { ok: false, deferred: true, why: moved.why };
  }
  for (const u of [0, 3]) {
    const cell = moldCellAt(geom, u, 0, 0);
    if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) continue;
    const placed = await moldPlaceSolid(bot, cell, item);
    moldCommit(ctx, mold);
    if (!placed.ok) return { ok: false, fail: `bottom corner at ${cell.x},${cell.y},${cell.z}: ${placed.why}` };
  }
  return { ok: true, done: true, message: "4x5 back wall is solid" };
}

function moldCoolSpec(pour) {
  return pour?.cool || null;
}

async function moldEnsureSupportBlock(bot, ctx, mold, u, v, options, move) {
  const geom = moldGeometry(mold);
  const cell = moldCellAt(geom, u, v, 0);
  if (moldCellIsSolid(blockAt(bot, cell.x, cell.y, cell.z))) return { ok: true, done: true };
  const stance = moldPickStance(bot, mold, u, v, { planned: false });
  if (!stance) return { ok: false, fail: `no stance for temporary support ${cell.x},${cell.y},${cell.z}` };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the temporary support" : null } : { ok: false, deferred: true, why: moved.why };
  }
  const item = moldScaffoldItem(bot);
  if (!item) return { ok: false, fail: "no cobblestone for the temporary support" };
  const placed = await moldPlaceSolid(bot, cell, item);
  moldCommit(ctx, mold);
  if (!placed.ok) return { ok: false, fail: `temporary support at ${cell.x},${cell.y},${cell.z}: ${placed.why}` };
  return { ok: true, done: true, message: "temporary support is in place" };
}

async function moldPourLava(bot, ctx, mold, pour, options, move) {
  const geom = moldGeometry(mold);
  const ring = moldCellAt(geom, pour.u, pour.v, 0);
  const existing = blockAt(bot, ring.x, ring.y, ring.z);
  if (normalizeName(existing?.name) === "obsidian") return { ok: true, done: true };
  if (isLavaSource(existing)) {
    mold.sub = 1;
    return { ok: true, done: false };
  }
  if (!moldAir(existing)) return { ok: false, fail: `pour cell ${ring.x},${ring.y},${ring.z} holds ${normalizeName(existing?.name) || "unknown"}` };
  if (!moldFrameBottom(bot, mold)) return { ok: false, fail: "frame bottom support row is not solid" };
  const hasLava = moldCount(bot, "lava_bucket") > 0;
  const doneObsidian = moldRingObsidianCount(bot, mold);
  const needed = Math.max(0, MOLD_CAST_BLOCKS - doneObsidian - (hasLava ? 1 : 0));
  if (!hasLava) {
    if (needed <= 0) return { ok: true, done: true };
    const scoop = await moldScoopSource(bot, ctx, mold, options, move);
    if (!scoop.ok) return scoop;
    moldCommit(ctx, mold);
    if (scoop.deferred || scoop.moved) return { ok: true, deferred: true, message: scoop.message || "moved for a lava scoop" };
    return { ok: true, deferred: true, message: scoop.message || "lava scooped" };
  }
  const stance = moldPickStance(bot, mold, pour.u, pour.v, { planned: false });
  if (!stance) return { ok: false, fail: `no verified pour stance for ${pour.u},${pour.v}` };
  if (!moldStanceCurrent(bot, stance)) {
    const moved = await moldGoto(bot, ctx, stance, move);
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the lava pour" : null } : { ok: false, deferred: true, why: moved.why };
  }
  const verified = await moldVerifyStanceFace(bot, mold, stance, pour.u, pour.v);
  if (!verified.ok) return { ok: false, fail: `pour face ${pour.u},${pour.v}: ${verified.why}` };
  const aim = await moldAimBackFace(bot, mold, pour.u, pour.v, { reach: MOLD_REACH });
  if (!aim.ok) return { ok: false, fail: `lava pour face: ${aim.why}` };
  if (!(await moldEquip(bot, "lava_bucket"))) return { ok: false, fail: "lava bucket missing for the pour" };
  if (!(await moldActivate(bot))) return { ok: false, fail: "lava pour activate failed" };
  await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
  const after = blockAt(bot, ring.x, ring.y, ring.z);
  if (!isLavaSource(after)) return { ok: false, fail: "lava did not land in the pour cell" };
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
      const stance = moldPickStance(bot, mold, cool.u, cool.v, { planned: false });
      if (!stance) return { ok: false, fail: `no verified cooling stance for ${cool.u},${cool.v}` };
      if (!moldStanceCurrent(bot, stance)) {
        const moved = await moldGoto(bot, ctx, stance, move);
        return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the water cap" : null } : { ok: false, deferred: true, why: moved.why };
      }
      const verified = await moldVerifyStanceFace(bot, mold, stance, cool.u, cool.v);
      if (!verified.ok) return { ok: false, fail: `cooling face ${cool.u},${cool.v}: ${verified.why}` };
      const aim = await moldAimBackFace(bot, mold, cool.u, cool.v, { reach: MOLD_REACH });
      if (!aim.ok) return { ok: false, fail: `water face: ${aim.why}` };
      if (!(await moldEquip(bot, "water_bucket"))) return { ok: false, fail: "water bucket missing for the cap" };
      if (!(await moldActivate(bot))) return { ok: false, fail: "water cap activate failed" };
      await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
      if (normalizeName(blockAt(bot, coolCell.x, coolCell.y, coolCell.z)?.name) !== "water") {
        return { ok: false, fail: "water did not land in the cooling cell" };
      }
      mold.wet = (Number(mold.wet) || 0) + 1;
      mold.sub = 2;
      return { ok: true, message: `water cap placed at ${coolCell.x},${coolCell.y},${coolCell.z}` };
    }
    mold.sub = 2;
  }
  if (mold.sub === 2) {
    if (normalizeName(blockAt(bot, ring.x, ring.y, ring.z)?.name) === "obsidian") {
      // The lava converted; scoop the cap back so the doorway/corner is dry.
      const stance = moldPickStance(bot, mold, cool.u, cool.v, { planned: false });
      if (!stance) return { ok: false, fail: `no verified water-scoop stance for ${cool.u},${cool.v}` };
      if (!moldStanceCurrent(bot, stance)) {
        const moved = await moldGoto(bot, ctx, stance, move);
        return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the water scoop" : null } : { ok: false, deferred: true, why: moved.why };
      }
      if (!(await moldEquip(bot, "bucket"))) return { ok: false, fail: "empty bucket missing for the water scoop" };
      const aim = await moldAimFluidSource(bot, coolCell, { reach: MOLD_SCOOP_REACH });
      if (!aim.ok) return { ok: false, fail: `water scoop aim: ${aim.why}` };
      if (!(await moldActivate(bot))) return { ok: false, fail: "water scoop activate failed" };
      await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
      if (moldFluid(blockAt(bot, coolCell.x, coolCell.y, coolCell.z))) {
        return { ok: false, fail: "water cap would not scoop back" };
      }
      mold.sub = 0;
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
      const scooped = await moldAimFluidSource(bot, cell, { reach: MOLD_SCOOP_REACH }).then((r) => r.ok && moldActivate(bot));
      if (!scooped) return { ok: false, fail: `water in doorway cell ${cell.x},${cell.y},${cell.z} would not scoop` };
      await moldSleep(ctx, options, Number(options?.bucketSettleMs) || 60);
      if (!moldAir(blockAt(bot, cell.x, cell.y, cell.z))) return { ok: false, fail: "doorway fluid persisted" };
      cleaned += 1;
      continue;
    }
    const stance = moldPickStance(bot, mold, u, v, { planned: false });
    if (!stance) return { ok: false, fail: `no interior-clean stance for ${u},${v}` };
    if (!moldStanceCurrent(bot, stance)) {
      const moved = await moldGoto(bot, ctx, stance, move);
      return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved for the doorway cleanup" : null } : { ok: false, deferred: true, why: moved.why };
    }
    const dug = await moldDigInterior(bot, cell);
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
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved to the lighting stance" : null } : { ok: false, deferred: true, why: moved.why };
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
    return moved.ok ? { ok: true, deferred: true, message: moved.moved ? "moved to ignite the frame" : null } : { ok: false, deferred: true, why: moved.why };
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
  if (!(await moldEquip(bot, lighter))) return { ok: false, fail: `cannot hold ${lighter}` };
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

async function moldRayClearToCell(bot, eye, cell) {
  const center = moldCenter(cell);
  const delta = center.clone().subtract(eye);
  const distance = delta.norm();
  if (!(distance > 0.01)) return false;
  const hit = await moldWorldRaycast(bot, eye, delta.scale(1 / distance), Math.max(0.05, distance - 0.05));
  return !hit || !moldCellIsSolid(hit);
}

async function moldSiteGeometry(bot, geom, pool, options = {}) {
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean) : [];
  const sourceKeys = new Set(sources.map(moldCellKeyOf));
  const lakeLevel = sources.length ? Math.min(...sources.map((s) => s.y)) : null;
  const notes = [];
  const footprint = moldSiteFootprint(geom);
  for (const cell of footprint) {
    const b = blockAt(bot, cell.x, cell.y, cell.z);
    if (!b) return { ok: false, why: `unloaded footprint ${cell.x},${cell.y},${cell.z}` };
    if (sourceKeys.has(`${cell.x},${cell.y},${cell.z}`)) {
      return { ok: false, why: `footprint covers source ${cell.x},${cell.y},${cell.z}` };
    }
    if (cell.v === -1) {
      if (b && (moldFluid(b) || moldHot(b) || moldUnbreakable(b))) return { ok: false, why: `pad support blocked by ${normalizeName(b.name)}` };
      if (!moldCellIsSolid(b)) {
        const hasRef = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([dx, dy, dz]) =>
          moldCellIsSolid(blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz))
        );
        if (!hasRef) return { ok: false, why: `pad support has no reference at ${cell.x},${cell.y},${cell.z}` };
      }
      continue;
    }
    if (cell.w === 2) {
      if (b && (moldFluid(b) || moldHot(b))) return { ok: false, why: `stair cell is fluid at ${cell.x},${cell.y},${cell.z}` };
      continue;
    }
    if (lakeLavaAt(bot, pool, cell.x, cell.y, cell.z, lakeLevel)) {
      return { ok: false, why: `lake lava inside the frame buffer at ${cell.x},${cell.y},${cell.z}` };
    }
    if (cell.w === -1 || cell.w === 1) {
      if (b && !moldAir(b) && !moldSoft(b)) return { ok: false, why: `working volume blocked by ${normalizeName(b.name)}` };
      if (b && moldFluid(b)) return { ok: false, why: "working volume holds fluid" };
      continue;
    }
    if (cell.w === 0) {
      const isRing = MOLD_RING_UV.some(([ru, rv]) => ru === cell.u && rv === cell.v);
      if (normalizeName(b?.name) === "obsidian" && isRing) continue;
      if (b && !moldAir(b) && !moldSoft(b)) return { ok: false, why: `frame plane blocked by ${normalizeName(b.name)}` };
    }
  }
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
  // The ten sources must be reachable from the planned stances. A pool with a
  // far source that no stance sees (rock over the lake, a source behind a rim)
  // is not a valid casting shore.
  let reachable = 0;
  const stanceEyes = plannedStances.map((s) => s.eye);
  for (const source of sources) {
    let seen = false;
    for (const eye of stanceEyes) {
      const center = moldCenter(source);
      const d = center.distanceTo(eye);
      if (!(d <= MOLD_SCOOP_REACH + 0.001)) continue;
      if (!(await moldRayClearToCell(bot, eye, source))) continue;
      seen = true;
      break;
    }
    if (seen) reachable += 1;
  }
  if (reachable < Math.min(MOLD_CAST_BLOCKS, sources.length)) {
    return { ok: false, why: `only ${reachable}/${sources.length} lake sources reach the stair` };
  }
  const fills = footprint.filter((cell) => cell.v === -1 && cell.w >= -1 && cell.w <= 2).length;
  return { ok: true, reachable, fills, notes, lakeLevel };
}

export async function chooseLavaMoldSite(bot, ctx, pool, options = {}) {
  const feet = moldFeet(bot);
  if (!feet) return null;
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean) : [];
  if (!sources.length) return null;
  const state = ctx?.state || {};
  const radius = Math.max(1, Math.min(8, Number(options.radius) || 4));
  const candidates = [];
  const seen = new Set();
  for (const axis of ["x", "z"]) {
    for (const front of [1, -1]) {
      for (let uOff = -1; uOff <= 4; uOff += 1) {
        for (const dy of [0, -1, 1]) {
          const origin = axis === "x"
            ? { ox: feet.x - uOff, oy: feet.y + dy, oz: feet.z - 2 * front, axis, front }
            : { ox: feet.x - 2 * front, oy: feet.y + dy, oz: feet.z - uOff, axis, front };
          const geom = moldGeometry(origin);
          if (!geom) continue;
          if (Math.abs(geom.ox - feet.x) > radius + 4 || Math.abs(geom.oz - feet.z) > radius + 4) continue;
          const key = `${geom.ox},${geom.oy},${geom.oz},${geom.axis},${geom.front}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (moldSiteBanned(state, geom)) continue;
          const geometry = await moldSiteGeometry(bot, geom, pool, options);
          if (!geometry.ok) continue;
          const stances = moldStanceCandidates(geom, { planned: true }).filter((s) => s.kind === "stair" || s.kind === "ground");
          const nearest = stances.reduce((best, s) => {
            const d = Math.hypot(Number(feet.fx) - s.x, Number(feet.fz) - s.z);
            return !best || d < best ? d : best;
          }, Infinity);
          const score = geometry.reachable * 50 - geometry.fills * 2 - nearest * 3 - dist(feet, pool.pos || sources[0]) * 0.2 - (dy === 0 ? 0 : 12) - Math.abs(uOff) * 0.6;
          candidates.push({ ...geom, score, reachable: geometry.reachable, fills: geometry.fills, pool: { key: pool.key || null, sources, count: sources.length } });
        }
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.ox - b.ox || a.oz - b.oz);
  return candidates[0] || null;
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
    { u: 1, v: 4, cool: { u: 0, v: 4 }, support: { u: 1, v: 3 } },
    { u: 2, v: 4, cool: { u: 3, v: 4 }, support: { u: 2, v: 3 } },
  ];
  for (const pour of pours) steps.push({ t: "cast", ...pour });
  steps.push({ t: "clean" });
  steps.push({ t: "ready" });
  steps.push({ t: "light" });
  const sources = Array.isArray(pool?.sources) ? pool.sources.map(posOf).filter(Boolean).map((s) => ({ x: s.x, y: s.y, z: s.z })) : [];
  return {
    v: 2,
    ...geom,
    pool: { key: pool?.key || null, sources, count: sources.length },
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

export async function executeLavaMoldStep(bot, ctx = {}, options = {}) {
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : {};
  const move = { moved: false };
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
    const site = await chooseLavaMoldSite(bot, ctx, pool, options);
    if (!site) return { ok: true, declined: true, message: "lava mold: no valid raycast-proven site near the chosen pool", i: 0, wet: 0, pit: 0 };
    mold = createMoldState(site, pool || site.pool);
    moldCommit(ctx, mold);
    return {
      ok: true,
      message: `lava mold: site ${mold.ox},${mold.oy},${mold.oz} axis=${mold.axis} front=${mold.front} (${site.reachable} sources in reach)`,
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
  if (result.ok === false && result.fail) return moldRefusal(ctx, mold, result.fail, options);
  if (result.ok === false && result.deferred) {
    return { ok: true, message: result.why || "lava mold repositioning", i: mold.i, wet: mold.wet, pit: mold.pit, deferred: true };
  }
  if (result.ok === false) return result;
  if (result.done) {
    mold.i += 1;
    mold.sub = 0;
    moldCommit(ctx, mold);
  } else if (move.moved) {
    moldCommit(ctx, mold);
  } else {
    moldCommit(ctx, mold);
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
