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

// A portal that reports success must exist inside the mold's own 4x5 frame,
// not in some other 24m frame the bot happened to see. Interior cells only:
// portal blocks never stand in the obsidian ring.
export function moldPortalInsideFrame(bot, mold) {
  if (!mold) return false;
  const ox = Math.floor(Number(mold.ox));
  const oy = Math.floor(Number(mold.oy));
  const oz = Math.floor(Number(mold.oz));
  if (![ox, oy, oz].every(Number.isFinite)) return false;
  const matches = (p) => p && p.z === oz && p.x >= ox + 1 && p.x <= ox + 2 && p.y >= oy + 1 && p.y <= oy + 3;
  try {
    const hits = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance: 24, count: 16 }) || [];
    for (const hit of hits) {
      const p = posOf(hit);
      if (matches(p)) return true;
      const live = p ? blockAt(bot, p.x, p.y, p.z) : null;
      if (normalizeName(live?.name) === "nether_portal" && matches(posOf(live))) return true;
    }
  } catch {
    /* fall through to the direct cell scan */
  }
  for (let x = ox + 1; x <= ox + 2; x += 1) {
    for (let y = oy + 1; y <= oy + 3; y += 1) {
      if (normalizeName(blockAt(bot, x, y, oz)?.name) === "nether_portal") return true;
    }
  }
  return false;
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
  return block.boundingBox === "block";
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
// on the ring piece below them by the time their own step runs.
export function moldPadPlan(bot, origin) {
  const ox = Math.floor(Number(origin?.ox));
  const oy = Math.floor(Number(origin?.oy));
  const oz = Math.floor(Number(origin?.oz));
  if (![ox, oy, oz].every(Number.isFinite)) return { ok: false, fills: [], bad: [{ why: "no origin" }] };
  const fills = [];
  const bad = [];
  for (const corner of MOLD_PAD_CORNERS) {
    const x = ox + corner;
    const y = oy;
    const z = oz;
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
    if (below === "ref") {
      // the frame floor row is the mould's own pour plug, never a ring cell
      fills.push({ x, y: y - 1, z });
      continue;
    }
    bad.push({ x, y, z, why: `no placeable ground below (${below})` });
  }
  return { ok: bad.length === 0, fills, bad };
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
