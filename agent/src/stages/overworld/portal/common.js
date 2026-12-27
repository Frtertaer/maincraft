import { Vec3 } from "vec3";
import { executeAction } from "../../../actions.js";
import { inventoryItems } from "../../../progression.js";
import { controlled } from "../../../planner/control.js";
import { countExact, normalizeName } from "../../../planner/snapshot.js";
import { ascentPickUses } from "../ascent.js";
export const AIR_RE = /^(air|cave_air|void_air)$/;
export const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
export const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
export const CANOPY_RE = /^(.*_leaves|.*_log|.*_wood|.*_stem|.*_hyphae)$/;
// m2j3: the strict far-scan sky test allows only air and leaves. A log, plank,
// stem or any other solid block above a lava source is a roof.
export const LEAF_RE = /^.*_leaves$/;
export const UNBREAKABLE_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest)$/;
export const COBBLE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
export const PLANK_RE = /_planks$/;
export const LOG_RE = /(?:_log|_wood)$/;
export const ASCENT_BATCH = 8;
export const ASCENT_BUDGET_MS = 20000;
export const ASCENT_MOVE_MS = 3000;
export const ASCENT_DIG_MS = 4000;
export const ASCENT_FALL_PAUSE_MS = 650;
export const ASCENT_ESCAPE_MIN = 6;
export const ASCENT_ESCAPE_RETRY_MIN = 2;
export const ASCENT_ESCAPE_MAX = 16;
export const ASCENT_PILLAR_MIN = 4;
export const ASCENT_PILLAR_MAX = 8;
export const ASCENT_PILLAR_COBBLE = 8;
export const ASCENT_JUMP_MS = 240;
// m2j9: a dry staircase can dead-end under a water/gravel cap. Instead of
// parking on "no lateral retreat", step back down the dug shaft, cut a guarded
// 1x2 tunnel until the cap is behind, then restart the shaft at the new column.
export const ASCENT_STEPBACK_MIN = 4;
export const ASCENT_STEPBACK_MAX = 8;
export const ASCENT_TUNNEL_MIN = 12;
export const ASCENT_TUNNEL_MAX = 20;
export const ASCENT_DIRECT_TUNNEL_MIN = 8;
export const ASCENT_TUNNEL_RADIUS = 24;
export const ASCENT_TUNNEL_BAN_MS = 60000;
export const WATER_CEILING_BAND = [60, 64];
export const WATER_CEILING_BAN_MS = 60000;
export const ASCENT_TRAJECTORY_DISTANCES = [8, 16, 24, 32, 40];
export const ASCENT_TRAJECTORY_MIN_Y = 58;
export const ASCENT_TRAJECTORY_MAX_Y = 85;
export const ASCENT_BLOCKED_RADIUS = 4;
export const ASCENT_DIR_NAMES = ["east", "south", "west", "north"];
export const ASCENT_SIX_DIRS = [[0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]];
// Expanding search rings around the lava-course anchor. The old scout clamped
// every target to a 12/15/18m hop, so 48 bearings all died inside a 53m disc
// around the lake. Each ring walks its full radius; only the advancement step
// between beats stays short (14-18m).
export const SCOUT_RING_RADII = [18, 36, 54, 72, 96, 120, 144, 160];
export const SCOUT_FAIL_TTL_MS = 90000;
export const SCOUT_EMPTY_HISTORY_LIMIT = 24, SCOUT_EMPTY_MERGE_DIST = 24, SCOUT_OSC_WINDOW = 7, SCOUT_OSC_NET = 20, SCOUT_OSC_BAN_MS = 180000;
export const SCOUT_REACHED_RANGE = 3;
export const SCOUT_PROGRESS_MIN = 4;
export const SCOUT_MEMORY_LIMIT = 256;
// m2e: one 35-49m canDig=false walk across hills/forest burned the 11s
// pathfinder timeout on nearly every beat of run #11. The course now walks a
// single 14-18m hop per beat and only re-centres the ladder on real progress.
export const SCOUT_ANCHOR_DRIFT = 24;
export const SCOUT_POOL_APPROACH_FAILS = 2;
export const SCOUT_HEADING_HOLD = 3;
// m2i: a hurt with a phantom 1-2m away was read as "ranged defense" and each
// beat banned one more azimuth (run #15: bearings 2,4,5,6,7,0,1,2,3,4 in 2.5
// minutes) while the bot never left the phantom's trigger bubble. A defense
// now owns the threat's spatial zone and a dry away vector, not the whole
// compass.
export const SCOUT_THREAT_RADIUS = 20;
export const SCOUT_THREAT_ZONE_RADIUS = 19;
export const SCOUT_THREAT_ZONE_MS = 90000;
export const SCOUT_THREAT_BEARING_LIMIT = 2;
export const SCOUT_BEARING_CASCADE_LIMIT = 5;
export const SCOUT_RETREAT_MIN = 20;
export const SCOUT_RETREAT_MAX = 26;
export const SCOUT_RETREAT_KEEP_DIST = 22;
export const SCOUT_RETREAT_PROGRESS = 8;
export const SCOUT_RANGED_THREATS = new Set(["skeleton", "stray", "bogged", "pillager", "witch", "blaze", "ghast", "illusioner", "evoker"]);
export const SCOUT_UNREACHABLE_MELEE = new Set(["phantom"]);
// m2j: run #16 spent 13.5 minutes on the surface and never saw the only loaded
// surface mirror. The 55-source lake at 107,61,188 was 50.0m horizontal
// (51.7m 3D) from the closest scout point @104,74,136, while
// findAccessibleLavaPools scans only 48m — even though Paper view-distance 8
// (128m) had its chunks loaded the whole time. The scout now reads a far
// beacon out of bot.world and walks to it in the same 14-18m dry hops; the
// near 48m pool scan still owns the shore and the actual cast.
// m2j2: the m2j scan passed a position-dependent predicate as `matching`.
// mineflayer@4.39.0 (lib/plugins/blocks.js:122-134) first runs `matching` on
// Block.fromStateId(stateId, 0) — a palette probe whose position is null — so
// every lava section prefiltered as "no match" and the real surface lake was
// invisible. The same pass also walked all 4096 blocks of every loaded section
// on 225 chunks: 1.27M blockAt calls / 2336-2517ms of event-loop stall.
// The scan now reads chunk sections directly: sections whose maxY < 30 are
// skipped, a palette that holds no lava state skips its whole 4096 cells in
// O(1), and only level-0 sources above y=30 reach the open-sky test.
export const FAR_LAVA_SCAN_RADIUS = 112;
// m2j6: the active beacon keeps a flat [x,y,z,...] list of its open sources so
// every use of it can be live-verified. A synthetic solid mirror may hold tens
// of thousands of sources; the list is capped so one verification stays cheap.
export const FAR_LAVA_BEACON_SOURCES_CAP = 4096;
export const FAR_LAVA_SCAN_COUNT = 512;
// m2j3: the old pass switched the budget off whenever <=64 columns were loaded,
// so 64 and 225 chunk maps could both run 190-416ms in one event-loop tick. The
// budget is now unconditional for the scan AND the clustering, with a hard wall
// below the audit's 25ms ceiling, and the cursor resumes on the next beat.
// m2j7: 5ms soft exit with one clock read per 64 iterations in every loop.
// A call stops on the next check, so the audit's 18ms CPU bound holds even when
// the slice includes one DSU growth; the allocation slices are prepared apart.
export const FAR_LAVA_SCAN_BUDGET_MS = 4.5;
// m2j8: one beat used to run exactly one 4.5ms slice, so a loaded 225-chunk
// window needed 14 beats to reach the lake. m2j10: up to eight light 3ms slices
// share the same hard 12ms step wall. Smaller slices leave more headroom for
// re-entry and avoid one heavy slice eating the whole wall, so a moving scout
// (and a CPU-contended test runner) finishes the 225-chunk pass in <=6 beats
// while the per-call CPU audit (<18ms) still holds.
export const FAR_LAVA_SCAN_SLICES = 8;
export const FAR_LAVA_SCAN_SLICE_BUDGET_MS = 3;
export const FAR_LAVA_SCAN_STEP_BUDGET_MS = 8;
export const FAR_LAVA_RAW_CHUNK_CAP = 64;
// m2j7: the wall/CPU budget alone cannot bound a call when the platform clock is
// coarse (a 16ms tick let a 4.5ms slice run 25-28ms on the audit host). Every
// loop also stops after this many iterations of real work per call, so the
// 18ms ceiling holds independently of the clock.
export const FAR_LAVA_SCAN_MAX_WORK = 8192;
// A source revalidation walks a whole sky column, so its per-call cap is lower:
// 2048 live reads is well under the 18ms wall even on an interpreter.
export const FAR_LAVA_SCAN_MAX_SOURCES = 512;
// m2j7: a small lake is verified source by source on every use. A huge synthetic
// cluster keeps a capped source sample and trusts sampled chunks whose revision
// has not moved, so a 4096-source verification still early-exits at component 8.
export const FAR_LAVA_BEACON_DIRECT_SOURCES = 512;
// m2j6: above this source count the filter's typed backing stores are several
// megabytes, so their allocation gets a dedicated budget slice. A compact lake
// stays below it and keeps its whole scan inside three calls.
export const FAR_LAVA_FILTER_OWN_SLICE = 16384;
export const FAR_LAVA_RESUME_MOVE = 64;
export const FAR_LAVA_POOL_BAN_RADIUS = 16;
export const FAR_LAVA_MIN_Y = 30;
// A lake is a compact pool, not scattered drops: neighbours within 2 blocks
// horizontally (Manhattan, so a (2,2) diagonal chain does not connect) and 1
// vertically. A chain of 10 single sources every 6m is ten one-source
// clusters and never a beacon.
export const FAR_LAVA_CLUSTER_DXZ = 2;
export const FAR_LAVA_CLUSTER_DY = 1;
export const FAR_LAVA_CLUSTER_MIN = 8;
export const FAR_LAVA_RESCAN_MOVE = 12;
export const FAR_LAVA_RESCAN_MS = 20000;
// The near 48m pool scan owns the shore, but it can see only closed edge
// sources from 40-47m (run #16). A far beacon is accepted from 20m outward
// (the near scan already failed by the time the scout is asked) and is handed
// over only inside 20m, where every source is inside the near window.
export const FAR_LAVA_ARRIVE_RANGE = 20;
export const FAR_LAVA_BAN_MS = 90000;
export const FAR_LAVA_RAW_REJECT_MS = 300000;
// A refused hop must bend around the obstacle with a real lateral offset: the
// full fan plus a shortened 10-14m step, never the same (0,64,18) three times
// and never a ±1m nudge on the same blocked ray.
export const BEACON_FLANK_DEG = [0, 30, -30, 60, -60, 90, -90];
export const BEACON_STEPS = [18, 16, 14, 12, 10, 8];
export const BEACON_HOP_BAN_RADIUS = 5;
export const BEACON_RAY_BAN_DEG = 20;
export const BEACON_RAY_BAN_RANGE = 12;
export const BEACON_RAY_TTL_MS = 90000;
// A lateral hop that really moved the body is not a refusal: only a streak of
// four useless flanks (no approach, no way out) counts as one beacon fail.
export const BEACON_LATERAL_FAIL_LIMIT = 4;
// m2j10: re-walking covered ground is not exploration. A sweep sector that
// boomerangs more than once is closed (water_blocked) instead of being
// re-selected, so the scout cannot orbit a bay edge nine times (run #18P).
export const BOOMERANG_SECTOR_LIMIT = 1;
export const PORTAL_SCAN_COUNT = 32;
export const RECOVERY_FLANK_DEG = [0, 30, -30, 60, -60, 90, -90];
export const RECOVERY_STEPS = [18, 16, 14, 12, 10, 8];
export const BEACON_WIDE_DEG = BEACON_FLANK_DEG.concat([120, -120], [150, -150]);
export const BEACON_WIDE_STEPS = RECOVERY_STEPS.concat([6]);
export const COVER_CELL = 24;
export const COVER_RING_RADII = [28, 56, 72];
export const COVER_ARRIVE = 6;
export const COVER_STUCK_LIMIT = 2;
// A base sector skipped only because a threat zone covered its stand is
// deferred, never marked covered: it returns to the sweep when the zone lapses.
export const SWEEP_DEFER_MS = 60000;
export const NIGHT_WORK_MS = 6 * 60 * 1000;
export const CAST_KIT_COBBLE = 32;
export const MOLD_CAST_BUDGET_MS = 60000;
export const PORTAL_ENTRY_BUDGET_MS = 20000;
export const PORTAL_STABLE_NETHER_MS = 2000;
export const MOLD_DECLINE_RESITE_AFTER = 3;
// Two scaffold refusals on one plane are enough: the mould spends its own six
// tries before re-siting, and a re-site only re-picks the same wall because
// the score never saw the missing reference face.
export const MOLD_SITE_FAIL_LIMIT = 2;
export const MOLD_PAD_MOVE_MIN = 3;
export const MOLD_PAD_MOVE_MAX = 8;
export const MOLD_PAD_POOL_REACH = 14;
export const MOLD_PAD_FILL_LIMIT = 6;
export function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
export function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
export function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") { try { return a.distanceTo(b); } catch { /* numeric fallback */ } }
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}
export function blockAt(bot, x, y, z) {
  try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null; } catch { return null; }
}
export function open(block) { return !block || AIR_RE.test(normalizeName(block.name)); }
export function exactCount(bot, name) {
  const wanted = normalizeName(name);
  return inventoryItems(bot).reduce((sum, it) => sum + (normalizeName(it?.name) === wanted ? Number(it.count) || 0 : 0), 0);
}
export function anyBucketCount(source) { return countExact(source, "bucket") + countExact(source, "water_bucket") + countExact(source, "lava_bucket"); }
export function countAny(bot, re) { return inventoryItems(bot).reduce((sum, it) => sum + (re.test(normalizeName(it?.name)) ? Number(it.count) || 0 : 0), 0); }
export function lighterName(bot) {
  return exactCount(bot, "flint_and_steel") > 0 ? "flint_and_steel" : exactCount(bot, "fire_charge") > 0 ? "fire_charge" : null;
}
export async function runAction(bot, ctx, action) {
  const exec = ctx.executeAction || executeAction;
  return await controlled(ctx.control, ctx.token, async () => exec(bot, action, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) })));
}
// m2j4: portal search reads the loaded chunk sections directly. A section whose
// palette holds no nether_portal state skips all 4096 cells without a single
// block read. The old portalPositions -> findBlock -> findBlocks chain scanned
// the same world up to three times per step (798,720 blockAt, 1.92s per step);
// one palette pass replaces all of it and the result is reused by the step.
export function skyColumnAbove(bot, x, fromY, z) {
  for (let y = fromY; y <= fromY + 48; y += 1) {
    const b = blockAt(bot, x, y, z);
    if (!b) return false;
    const name = normalizeName(b.name);
    if (FLUID_RE.test(name)) return false;
    if (AIR_RE.test(name)) {
      if (Number(b.skyLight) >= 15) return true;
      continue;
    }
    if (CANOPY_RE.test(name)) continue;
    return false;
  }
  return false;
}
export function shoreUnderSky(bot, shore) {
  if (!shore) return false;
  return skyColumnAbove(bot, Math.floor(shore.x), Math.floor(shore.y) + 2, Math.floor(shore.z));
}
// m2e: the best scoop stance can sit under a 1-3 block rim/overhang while the
// lava mirror itself is open to the sky (run #11: the surface lake at
// 107,61,186 was dropped because its shore at 105,62,186 had a dirt+3 roof,
// while 18 of its 55 sources were open to the sky). Judge the lake by a
// spread sample of its own source columns: a cave lake keeps rock above all
// of them and stays rejected. The nearest-first findBlocks order is biased
// toward the rim edge, so sample with a stride, not the first eight.
export function poolMirrorUnderSky(bot, pool) {
  const sources = Array.isArray(pool?.sources) ? pool.sources : [];
  if (!sources.length) return false;
  const want = Math.min(16, sources.length);
  const stride = Math.max(1, Math.floor(sources.length / want));
  let open = 0;
  let sampled = 0;
  for (let i = 0; i < sources.length && sampled < want; i += stride, sampled += 1) {
    const source = sources[i];
    if (skyColumnAbove(bot, Math.floor(source.x), Math.floor(source.y) + 1, Math.floor(source.z))) open += 1;
  }
  return open >= 2 && open * 4 >= sampled;
}
// m2e: paired with shoreUnderSky so an open shore shaft cannot unlock a cave
// lake whose mirror is roofed over rock (open = 0 above every source).
// m2b29: a raw/shoreOnly beacon must keep its shore or mirror open to the sky,
// not just a cave_air pocket above the lava. Returns null when the deadline
// expires before a verdict.
export function beaconSkyOpen(bot, beacon, deadline = Infinity) {
  const shore = beacon?.shore;
  if (shore) {
    if (performance.now() >= deadline) return null;
    if (skyColumnAbove(bot, Math.floor(shore.x), Math.floor(shore.y) + 2, Math.floor(shore.z))) return true;
  }
  const src = beacon?.sources;
  if (!Array.isArray(src) || src.length < 3) return false;
  const total = Math.floor(src.length / 3), want = Math.min(16, total), stride = Math.max(1, Math.floor(total / want));
  let open = 0, sampled = 0;
  for (let i = 0; i < total && sampled < want; i += stride, sampled += 1) {
    if (performance.now() >= deadline) return null;
    if (skyColumnAbove(bot, Math.floor(Number(src[i * 3])), Math.floor(Number(src[i * 3 + 1])) + 1, Math.floor(Number(src[i * 3 + 2])))) open += 1;
  }
  return open >= 2 && open * 4 >= sampled;
}
export function banPool(state, pool, ms = 60000, opts = {}) {
  if (!state || !pool?.key) return;
  state._portalPoolBans = state._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
  state._portalPoolBans[pool.key] = Date.now() + ms;
  if (opts?.approachOnly) { state._portalPoolApproachBans = state._portalPoolApproachBans && typeof state._portalPoolApproachBans === "object" ? state._portalPoolApproachBans : {}; state._portalPoolApproachBans[pool.key] = state._portalPoolBans[pool.key]; } else if (state._portalPoolApproachBans) delete state._portalPoolApproachBans[pool.key];
}
// m2e: a pool 35-49m away cannot be reached by one canDig=false goto (run #11
// burned the whole beat on pathfinder timeouts). Walk a dry 14-20m hop along
// the line to the shore and give the next beat the rest of the distance.
export const SKY_SCAN_MAX = 160;
// A missing chunk is not sky. The surface is confirmed only by a continuous
// loaded, dry air column above the head that reaches real sky light; a rock
// ceiling, an unloaded chunk or a four-block cave pocket all return false.
export function skyExit(bot, feet) {
  if (!feet) return false;
  const x = Math.floor(feet.x);
  const y = Math.floor(feet.y);
  const z = Math.floor(feet.z);
  const foot = blockAt(bot, x, y, z);
  const head = blockAt(bot, x, y + 1, z);
  if (!foot || !head) return false;
  if (foot.boundingBox === "block" || head.boundingBox === "block") return false;
  // Feet standing in water is not a dry surface landing: the ascent must step
  // onto a neighbouring dry cell before it may report "surface".
  if (isBlockWaterlogged(foot) || isBlockWaterlogged(head)) return false;
  if (FLUID_RE.test(normalizeName(foot?.name))) return false;
  if (FLUID_RE.test(normalizeName(head?.name))) return false;
  for (let dy = 2; dy <= SKY_SCAN_MAX; dy += 1) {
    const block = blockAt(bot, x, y + dy, z);
    if (!block) return false;
    if (isBlockWaterlogged(block)) return false;
    const name = normalizeName(block.name);
    if (FLUID_RE.test(name)) return false;
    if (AIR_RE.test(name)) {
      if (Number(block.skyLight) >= 15) {
        for (let up = 1; up <= 6; up += 1) {
          const sky = blockAt(bot, x, y + dy + up, z), skyName = normalizeName(sky?.name);
          if (!sky || isBlockWaterlogged(sky) || FLUID_RE.test(skyName) || !(AIR_RE.test(skyName) || CANOPY_RE.test(skyName))) return false;
        }
        return true;
      }
      continue;
    }
    // m2c: run #9 stood on the surface at 95,71,137 under a tree and the first
    // leaf at y=73 read as a rock ceiling, so the stage kept "surfacing" to
    // y=72. A canopy is not a roof (same rule as shoreUnderSky); rock still is.
    if (CANOPY_RE.test(name)) continue;
    return false;
  }
  return false;
}
export function needsSurfaceAscent(bot, feet) {
  if (!feet) return false;
  return !skyExit(bot, feet);
}

export function inventoryPickUses(bot) {
  try {
    return ascentPickUses(bot?.inventory?.items?.() || []);
  } catch {
    return 0;
  }
}
// m2j11: an active dry ladder with a working pick owns the climb. A mid-ascent
// sufficiency craft used to walk the bot back to the base table (y=33->21) and
// restart a second staircase in the opposite direction.
export async function withoutPathDigging(bot, run) {
  const movements = bot?.pathfinder?.movements;
  const previous = movements?.canDig;
  let changed = false;
  if (movements) { try { movements.canDig = false; changed = true; } catch { /* frozen movements */ } }
  if (movements && !changed && previous !== false) return { ok: true, message: "arrived" };
  try {
    return await run();
  } finally {
    if (changed && previous !== undefined) { try { movements.canDig = previous; } catch { /* frozen movements */ } }
  }
}
// m2b42: port the m2b41 locked-accessor pattern so pathfinder mutation from
// actions.js tuneFragile/setupMovements cannot reopen digging or unsafe moves.
export function isBlockWaterlogged(block) { if (!block) return false; try { return block.waterlogged === true || block.isWaterlogged === true || block.getProperties?.()?.waterlogged === true || block._properties?.waterlogged === true || block.stateProperties?.waterlogged === true; } catch { return false; } }
export const ascentWaterlogged = isBlockWaterlogged;
export const frontierChunkKey = (x, z) => `${Math.floor(Number(x)) >> 4},${Math.floor(Number(z)) >> 4}`;
export function frontierBook(course) {
  if (!course) return Object.create(null);
  return course.chunks && typeof course.chunks === "object" ? course.chunks : (course.chunks = Object.create(null));
}
export function noteFrontierChunk(course, x, z, state = "scanned") {
  if (!course || !Number.isFinite(Number(x)) || !Number.isFinite(Number(z))) return;
  const book = frontierBook(course);
  book[frontierChunkKey(x, z)] = state;
  const keys = Object.keys(book);
  if (keys.length > SCOUT_MEMORY_LIMIT * 2) for (const key of keys.slice(0, keys.length - SCOUT_MEMORY_LIMIT)) delete book[key];
}
export function frontierGain(course, me, bearing, radius) {
  const book = frontierBook(course);
  const angle = bearing * (Math.PI / 4);
  const span = Math.max(18, Math.min(96, Number(radius) || 18));
  const seen = new Set();
  let gain = 0;
  for (const d of [span * 0.5, span, span + 18, span + 36]) {
    const key = frontierChunkKey(Number(me.x) + Math.cos(angle) * d, Number(me.z) + Math.sin(angle) * d);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!book[key] || book[key] === "water_blocked" || book[key] === "terrain_blocked") gain += 1;
  }
  return gain;
}
export function spendGotoBudget(budget) {
  if (!budget) return true;
  // m2j5: the audit's budget object is {count, max}; `used` is kept as the same
  // counter so existing ascent/trail callers share one object without drift.
  const used = Number(budget.count ?? budget.used ?? 0);
  if (used >= budget.max) return false;
  budget.count = used + 1;
  budget.used = used + 1;
  return true;
}
export const SCOUT_TERRAIN_TTL_MS = 180000, SCOUT_TERRAIN_FAIL_LIMIT = 2, SCOUT_RECENT_TIMEOUT_MS = 20000;
export function pitCell(bot, x, y, z, kind = null) { const b = blockAt(bot, x, y, z); if (!b || isBlockWaterlogged(b) || FLUID_RE.test(normalizeName(b.name))) return false; if (kind === "floor") return b.boundingBox === "block"; if (kind === "free") return b.boundingBox !== "block"; if (kind === "air") return AIR_RE.test(normalizeName(b.name)); return true; }
