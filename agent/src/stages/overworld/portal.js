import { Vec3 } from "vec3";
import { executeAction, isLavaSource, isWaterSource } from "../../actions.js";
import { fillWaterBucket, inventoryItems, moldBlockedUnderground, portalFrameCells, portalScaffoldName, siteRecord } from "../../progression.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, defineStage, done, waiting } from "../../planner/stage.js";
import { countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { activeSpeedrunCast, craftEquipmentItem, dryScoopWaterForSupply, equipmentDeficits, equipCheapestPickaxe, ensurePortalPickaxe, ensureStonePickaxeSupply, guardedDig, portalFoodSoftBypass, portalSupplyDeficits, stonePickCraftMaterials, STONE_PICK_ASCENT_USES } from "../nether/equipment.js";
import { controlStepToCell } from "../../fire-utils.js";
import { portalLandingSafe, rememberNetherPortal } from "../../nether-guard.js";
import { hasLosTo } from "../../insurance.js";
import { isHostileMobName } from "../../world.js";
import { ASCENT_DIRS, ascentClass, ascentDigNeedsPick, ascentLateralFluid, ascentPickUses, isAscentFluid, pillarPlan, scanEscapeRun, surfaceColumnPlan, waterRouteAbove } from "./ascent.js";
import {
  banMoldSite,
  executeLavaMoldStep,
  findAccessibleLavaPools,
  installMoldScaffoldGuard,
  LAVA_LAKE_MIN_SOURCES,
  moldLakeAnchorKey,
  moldPadOrigins,
  moldPadPlan,
  moldPortalInsideFrame,
  moldSiteBanned,
  moldSiteKey,
  projectSurfaceStand,
  remainingMoldCasts,
  safeSurfaceScoutCell,
  scoutSectorKey,
  surfaceStandable,
} from "./lava-mold.js";
import { cancelSteps } from "../../stepctl.js";
import {
  adaptiveHopSteps,
  bridgeStep as shorelineBridgeStep,
  clearWaterRoute,
  directRayBlocked,
  dryLowlandAllowed,
  feetInWater,
  flankHop as shorelineFlankHop,
  paceHop as shorelinePaceHop,
  shoreDescentHop,
  sectorWaterCovered,
  SHORELINE_BRIDGE_MIN_COBBLE, SHORELINE_FLANK_BUDGET_M, SHORELINE_HILL_STEPS, SHORELINE_SECTOR_FAIL_LIMIT, SHORELINE_WATER_TTL_MS,
  findBridgeLaunchPlan, surfaceColumn, terrainScore, waterlineExitHop, waterState,
} from "./shoreline.js";
import { executeSpeedrunCastStep } from "./speedrun-cast.js";
const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const CANOPY_RE = /^(.*_leaves|.*_log|.*_wood|.*_stem|.*_hyphae)$/;
// m2j3: the strict far-scan sky test allows only air and leaves. A log, plank,
// stem or any other solid block above a lava source is a roof.
const LEAF_RE = /^.*_leaves$/;
const UNBREAKABLE_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest)$/;
const COBBLE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
const PLANK_RE = /_planks$/;
const LOG_RE = /(?:_log|_wood)$/;
const ASCENT_BATCH = 8;
const ASCENT_BUDGET_MS = 20000;
const ASCENT_MOVE_MS = 3000;
const ASCENT_DIG_MS = 4000;
const ASCENT_FALL_PAUSE_MS = 650;
const ASCENT_ESCAPE_MIN = 6;
const ASCENT_ESCAPE_RETRY_MIN = 2;
const ASCENT_ESCAPE_MAX = 16;
const ASCENT_PILLAR_MIN = 4;
const ASCENT_PILLAR_MAX = 8;
const ASCENT_PILLAR_COBBLE = 8;
const ASCENT_JUMP_MS = 240;
// m2j9: a dry staircase can dead-end under a water/gravel cap. Instead of
// parking on "no lateral retreat", step back down the dug shaft, cut a guarded
// 1x2 tunnel until the cap is behind, then restart the shaft at the new column.
const ASCENT_STEPBACK_MIN = 4;
const ASCENT_STEPBACK_MAX = 8;
const ASCENT_TUNNEL_MIN = 12;
const ASCENT_TUNNEL_MAX = 20;
const ASCENT_DIRECT_TUNNEL_MIN = 8;
const ASCENT_TUNNEL_RADIUS = 24;
const ASCENT_TUNNEL_BAN_MS = 60000;
const WATER_CEILING_BAND = [60, 64];
const WATER_CEILING_BAN_MS = 60000;
const ASCENT_TRAJECTORY_DISTANCES = [8, 16, 24, 32, 40];
const ASCENT_TRAJECTORY_MIN_Y = 58;
const ASCENT_TRAJECTORY_MAX_Y = 85;
const ASCENT_BLOCKED_RADIUS = 4;
const ASCENT_DIR_NAMES = ["east", "south", "west", "north"];
const ASCENT_SIX_DIRS = [[0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1]];
const SCOUT_STEP_MIN = 14;
const SCOUT_STEP_MAX = 18;
const SCOUT_COMPACT_STEPS = [10, 9, 8];
const SCOUT_COMPACT_TIMEOUT_MS = 3000;
// Expanding search rings around the lava-course anchor. The old scout clamped
// every target to a 12/15/18m hop, so 48 bearings all died inside a 53m disc
// around the lake. Each ring walks its full radius; only the advancement step
// between beats stays short (14-18m).
const SCOUT_RING_RADII = [18, 36, 54, 72, 96, 120, 144, 160];
const SCOUT_TIMEOUT_MS = 4500, SCOUT_TERRAIN_TTL_MS = 180000, SCOUT_TERRAIN_FAIL_LIMIT = 2, SCOUT_RECENT_TIMEOUT_MS = 20000, SCOUT_GOTO_RANGE_FLAT = 2.5, SCOUT_GOTO_RANGE_HILL = 2.0;
const SCOUT_FAIL_TTL_MS = 90000;
const SCOUT_EMPTY_HISTORY_LIMIT = 24, SCOUT_EMPTY_MERGE_DIST = 24, SCOUT_OSC_WINDOW = 7, SCOUT_OSC_NET = 20, SCOUT_OSC_BAN_MS = 180000;
const SCOUT_REACHED_RANGE = 3;
const SCOUT_PROGRESS_MIN = 4;
const SCOUT_MEMORY_LIMIT = 256;
// m2e: one 35-49m canDig=false walk across hills/forest burned the 11s
// pathfinder timeout on nearly every beat of run #11. The course now walks a
// single 14-18m hop per beat and only re-centres the ladder on real progress.
const SCOUT_ANCHOR_DRIFT = 24;
const SCOUT_APPROACH_MAX = 12;
const SCOUT_APPROACH_HANDOFF = 20;
const SCOUT_POOL_APPROACH_FAILS = 2;
const SCOUT_HEADING_HOLD = 3;
// m2i: a hurt with a phantom 1-2m away was read as "ranged defense" and each
// beat banned one more azimuth (run #15: bearings 2,4,5,6,7,0,1,2,3,4 in 2.5
// minutes) while the bot never left the phantom's trigger bubble. A defense
// now owns the threat's spatial zone and a dry away vector, not the whole
// compass.
const SCOUT_THREAT_RADIUS = 20;
const SCOUT_THREAT_ZONE_RADIUS = 19;
const SCOUT_THREAT_ZONE_MS = 90000;
const SCOUT_THREAT_BEARING_LIMIT = 2;
const SCOUT_BEARING_CASCADE_LIMIT = 5;
const SCOUT_RETREAT_MIN = 20;
const SCOUT_RETREAT_MAX = 26;
const SCOUT_RETREAT_KEEP_DIST = 22;
const SCOUT_RETREAT_TIMEOUT_MS = 4500;
const SCOUT_RETREAT_PROGRESS = 8;
const SCOUT_RANGED_THREATS = new Set(["skeleton", "stray", "bogged", "pillager", "witch", "blaze", "ghast", "illusioner", "evoker"]);
const SCOUT_UNREACHABLE_MELEE = new Set(["phantom"]);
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
const FAR_LAVA_SCAN_RADIUS = 112;
// m2j6: the active beacon keeps a flat [x,y,z,...] list of its open sources so
// every use of it can be live-verified. A synthetic solid mirror may hold tens
// of thousands of sources; the list is capped so one verification stays cheap.
const FAR_LAVA_BEACON_SOURCES_CAP = 4096;
const FAR_LAVA_SCAN_COUNT = 512;
// m2j3: the old pass switched the budget off whenever <=64 columns were loaded,
// so 64 and 225 chunk maps could both run 190-416ms in one event-loop tick. The
// budget is now unconditional for the scan AND the clustering, with a hard wall
// below the audit's 25ms ceiling, and the cursor resumes on the next beat.
// m2j7: 5ms soft exit with one clock read per 64 iterations in every loop.
// A call stops on the next check, so the audit's 18ms CPU bound holds even when
// the slice includes one DSU growth; the allocation slices are prepared apart.
const FAR_LAVA_SCAN_BUDGET_MS = 4.5;
// m2j8: one beat used to run exactly one 4.5ms slice, so a loaded 225-chunk
// window needed 14 beats to reach the lake. m2j10: up to eight light 3ms slices
// share the same hard 12ms step wall. Smaller slices leave more headroom for
// re-entry and avoid one heavy slice eating the whole wall, so a moving scout
// (and a CPU-contended test runner) finishes the 225-chunk pass in <=6 beats
// while the per-call CPU audit (<18ms) still holds.
const FAR_LAVA_SCAN_SLICES = 8;
const FAR_LAVA_SCAN_SLICE_BUDGET_MS = 3;
const FAR_LAVA_SCAN_STEP_BUDGET_MS = 8;
const FAR_LAVA_RAW_CHUNK_CAP = 64;
// m2j7: the wall/CPU budget alone cannot bound a call when the platform clock is
// coarse (a 16ms tick let a 4.5ms slice run 25-28ms on the audit host). Every
// loop also stops after this many iterations of real work per call, so the
// 18ms ceiling holds independently of the clock.
const FAR_LAVA_SCAN_MAX_WORK = 8192;
// A source revalidation walks a whole sky column, so its per-call cap is lower:
// 2048 live reads is well under the 18ms wall even on an interpreter.
const FAR_LAVA_SCAN_MAX_SOURCES = 512;
// m2j7: a small lake is verified source by source on every use. A huge synthetic
// cluster keeps a capped source sample and trusts sampled chunks whose revision
// has not moved, so a 4096-source verification still early-exits at component 8.
const FAR_LAVA_BEACON_DIRECT_SOURCES = 512;
// m2j6: above this source count the filter's typed backing stores are several
// megabytes, so their allocation gets a dedicated budget slice. A compact lake
// stays below it and keeps its whole scan inside three calls.
const FAR_LAVA_FILTER_OWN_SLICE = 16384;
const FAR_LAVA_RESUME_MOVE = 64;
const FAR_LAVA_POOL_BAN_RADIUS = 16;
const FAR_LAVA_MIN_Y = 30;
// A lake is a compact pool, not scattered drops: neighbours within 2 blocks
// horizontally (Manhattan, so a (2,2) diagonal chain does not connect) and 1
// vertically. A chain of 10 single sources every 6m is ten one-source
// clusters and never a beacon.
const FAR_LAVA_CLUSTER_DXZ = 2;
const FAR_LAVA_CLUSTER_DY = 1;
const FAR_LAVA_CLUSTER_MIN = 8;
const FAR_LAVA_RESCAN_MOVE = 12;
const FAR_LAVA_RESCAN_MS = 20000;
// The near 48m pool scan owns the shore, but it can see only closed edge
// sources from 40-47m (run #16). A far beacon is accepted from 20m outward
// (the near scan already failed by the time the scout is asked) and is handed
// over only inside 20m, where every source is inside the near window.
const FAR_LAVA_ARRIVE_RANGE = 20;
const FAR_LAVA_FAIL_LIMIT = 3;
const FAR_LAVA_BAN_MS = 90000;
const FAR_LAVA_RAW_REJECT_MS = 300000;
// A refused hop must bend around the obstacle with a real lateral offset: the
// full fan plus a shortened 10-14m step, never the same (0,64,18) three times
// and never a ±1m nudge on the same blocked ray.
const BEACON_FLANK_DEG = [0, 30, -30, 60, -60, 90, -90];
const BEACON_STEPS = [18, 16, 14, 12, 10, 8];
const BEACON_HOP_BAN_RADIUS = 5;
const BEACON_RAY_BAN_DEG = 20;
const BEACON_RAY_BAN_RANGE = 12;
const BEACON_RAY_TTL_MS = 90000;
// A lateral hop that really moved the body is not a refusal: only a streak of
// four useless flanks (no approach, no way out) counts as one beacon fail.
const BEACON_LATERAL_FAIL_LIMIT = 4;
const SCOUT_FLANK_SECTOR_LIMIT = 3;
// m2j10: re-walking covered ground is not exploration. A sweep sector that
// boomerangs more than once is closed (water_blocked) instead of being
// re-selected, so the scout cannot orbit a bay edge nine times (run #18P).
const BOOMERANG_SECTOR_LIMIT = 1;
const PORTAL_SCAN_COUNT = 32;
const RECOVERY_FLANK_DEG = [0, 30, -30, 60, -60, 90, -90];
const RECOVERY_STEPS = [18, 16, 14, 12, 10, 8];
const BEACON_WIDE_DEG = BEACON_FLANK_DEG.concat([120, -120], [150, -150]);
const BEACON_WIDE_STEPS = RECOVERY_STEPS.concat([6]);
const COVER_CELL = 24;
const COVER_RING_RADII = [28, 56, 72];
const COVER_ARRIVE = 6;
const COVER_STUCK_LIMIT = 2;
// A base sector skipped only because a threat zone covered its stand is
// deferred, never marked covered: it returns to the sweep when the zone lapses.
const SWEEP_DEFER_MS = 60000;
const NIGHT_WORK_MS = 6 * 60 * 1000;
const CAST_KIT_COBBLE = 32;
const MOLD_CAST_BUDGET_MS = 60000;
export const PORTAL_ENTRY_BUDGET_MS = 20000;
const PORTAL_STABLE_NETHER_MS = 2000;
const MOLD_DECLINE_RESITE_AFTER = 3;
// Two scaffold refusals on one plane are enough: the mould spends its own six
// tries before re-siting, and a re-site only re-picks the same wall because
// the score never saw the missing reference face.
const MOLD_SITE_FAIL_LIMIT = 2;
const MOLD_PAD_MOVE_MIN = 3;
const MOLD_PAD_MOVE_MAX = 8;
const MOLD_PAD_POOL_REACH = 14;
const MOLD_PAD_FILL_LIMIT = 6;
const FRAME = portalFrameCells();
const RING_SET = new Set(FRAME.ring);
const INTERIOR_SET = new Set(FRAME.interior);
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") { try { return a.distanceTo(b); } catch { /* numeric fallback */ } }
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}
function blockAt(bot, x, y, z) {
  try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null; } catch { return null; }
}
function open(block) { return !block || AIR_RE.test(normalizeName(block.name)); }
function exactCount(bot, name) {
  const wanted = normalizeName(name);
  return inventoryItems(bot).reduce((sum, it) => sum + (normalizeName(it?.name) === wanted ? Number(it.count) || 0 : 0), 0);
}
function anyBucketCount(source) { return countExact(source, "bucket") + countExact(source, "water_bucket") + countExact(source, "lava_bucket"); }
function countAny(bot, re) { return inventoryItems(bot).reduce((sum, it) => sum + (re.test(normalizeName(it?.name)) ? Number(it.count) || 0 : 0), 0); }
function lighterName(bot) {
  return exactCount(bot, "flint_and_steel") > 0 ? "flint_and_steel" : exactCount(bot, "fire_charge") > 0 ? "fire_charge" : null;
}
async function runAction(bot, ctx, action) {
  const exec = ctx.executeAction || executeAction;
  return await controlled(ctx.control, ctx.token, async () => exec(bot, action, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) })));
}
// m2j4: portal search reads the loaded chunk sections directly. A section whose
// palette holds no nether_portal state skips all 4096 cells without a single
// block read. The old portalPositions -> findBlock -> findBlocks chain scanned
// the same world up to three times per step (798,720 blockAt, 1.92s per step);
// one palette pass replaces all of it and the result is reused by the step.
const portalStateCache = new WeakMap();
function portalStateIds(bot) {
  const registry = bot?.registry;
  const portal = registry?.blocksByName?.nether_portal;
  if (!registry?.blocksByStateId || !portal) return null;
  let ids = portalStateCache.get(registry);
  if (ids) return ids;
  const lo = Number(portal.minStateId);
  const hi = Number(portal.maxStateId);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  ids = new Set();
  for (let id = lo; id <= hi; id += 1) ids.add(id);
  portalStateCache.set(registry, ids);
  return ids;
}
function sectionHoldsPortal(section, portalIds) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) {
      if (portalIds.has(palette[i])) return true;
    }
    return false;
  }
  const container = section?.data;
  if (container && typeof container.value === "number" && !Array.isArray(container.palette)) {
    return portalIds.has(container.value);
  }
  return true;
}
function scanLoadedPortalPositions(bot, maxDistance = 48) {
  const world = bot?.world;
  const portalIds = portalStateIds(bot);
  const me = posOf(bot?.entity?.position);
  if (!world || typeof world.getColumn !== "function" || !portalIds || !me) return null;
  const maxSq = maxDistance * maxDistance;
  const out = [];
  const cell = { x: 0, y: 0, z: 0 };
  const cx0 = Math.floor((me.x - maxDistance) / 16);
  const cx1 = Math.floor((me.x + maxDistance) / 16);
  const cz0 = Math.floor((me.z - maxDistance) / 16);
  const cz1 = Math.floor((me.z + maxDistance) / 16);
  for (let cx = cx0; cx <= cx1; cx += 1) {
    for (let cz = cz0; cz <= cz1; cz += 1) {
      // sqrt(8^2+8^2) covers the far corner of the column box.
      if (Math.hypot(cx * 16 + 8 - me.x, cz * 16 + 8 - me.z) - 12 > maxDistance) continue;
      let column = null;
      try {
        column = world.getColumn(cx, cz);
      } catch {
        column = null;
      }
      if (!column || !Array.isArray(column.sections)) continue;
      const minY = Number(column.minY ?? bot?.game?.minY ?? -64);
      for (let index = 0; index < column.sections.length; index += 1) {
        const section = column.sections[index];
        if (!section || typeof section.get !== "function" || !sectionHoldsPortal(section, portalIds)) continue;
        const baseY = minY + index * 16;
        for (let ly = 0; ly < 16; ly += 1) {
          for (let lz = 0; lz < 16; lz += 1) {
            for (let lx = 0; lx < 16; lx += 1) {
              cell.x = lx;
              cell.y = ly;
              cell.z = lz;
              let state = -1;
              try {
                state = section.get(cell);
              } catch {
                continue;
              }
              if (!portalIds.has(state)) continue;
              const x = cx * 16 + lx;
              const y = baseY + ly;
              const z = cz * 16 + lz;
              const dx = x - me.x;
              const dy = y - me.y;
              const dz = z - me.z;
              if (dx * dx + dy * dy + dz * dz > maxSq) continue;
              out.push({ x, y, z });
            }
          }
        }
      }
    }
  }
  // m2j5: every lit portal is built before the 32 cap is applied. Cutting the
  // unsorted scan first kept whichever frame the chunk walk met first (a 6x6
  // frame at X=-30.5 shadowed the near 2x3 gate at X=2.5).
  out.sort((a, b) => dist(me, a) - dist(me, b));
  return out.slice(0, PORTAL_SCAN_COUNT);
}
// After a frame is lit or the bot crossed, the fresh portal must be found. The
// palette pass is authoritative when the world exposes sections; mock worlds
// without prismarine-chunk fall back to exactly one block search.
function findPortalBlock(bot, maxDistance = 48) {
  const scanned = scanLoadedPortalPositions(bot, maxDistance);
  if (scanned) {
    const p = scanned[0];
    return p ? blockAt(bot, p.x, p.y, p.z) || { name: "nether_portal", position: new Vec3(p.x, p.y, p.z) } : null;
  }
  try {
    if (typeof bot?.findBlock === "function") {
      const hit = bot.findBlock({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance });
      if (hit) return hit;
    } else if (typeof bot?.findBlocks === "function") {
      const hits = bot.findBlocks({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance, count: 1 }) || [];
      const p = posOf(hits[0]);
      if (p) return blockAt(bot, p.x, p.y, p.z) || { name: "nether_portal", position: new Vec3(p.x, p.y, p.z) };
    }
  } catch {
    /* no scan available */
  }
  return null;
}
function portalPositions(bot, maxDistance = 48) {
  const scanned = scanLoadedPortalPositions(bot, maxDistance);
  if (scanned) return scanned;
  try {
    if (typeof bot?.findBlocks === "function") {
      const raw = bot.findBlocks({
        matching: (b) => normalizeName(b?.name) === "nether_portal",
        maxDistance,
        count: PORTAL_SCAN_COUNT,
      }) || [];
      return raw.map(posOf).filter(Boolean);
    }
    if (typeof bot?.findBlock === "function") {
      const one = posOf(bot.findBlock({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance }));
      return one ? [one] : [];
    }
  } catch {
    /* no scan available */
  }
  return [];
}
// The block under the feet is the frame/floor, never the gate itself. The bot
// is inside the gate only when its feet or head occupy a nether_portal cell;
// counting dy=-1 made a bot standing on a portal block look "inside" and
// skipped the actual step-in.
function insidePortalColumn(bot) {
  const me = posOf(bot?.entity?.position);
  return !!me && [0, 1].some((dy) => normalizeName(blockAt(bot, me.x, me.y + dy, me.z)?.name) === "nether_portal");
}
function approachStandable(bot, cell) {
  const foot = blockAt(bot, cell.x, cell.y, cell.z);
  const head = blockAt(bot, cell.x, cell.y + 1, cell.z);
  const below = blockAt(bot, cell.x, cell.y - 1, cell.z);
  if (!foot || !head || !below) return false;
  if (foot.boundingBox === "block" || FLUID_RE.test(normalizeName(foot.name)) || HOT_RE.test(normalizeName(foot.name))) return false;
  if (head.boundingBox === "block" || FLUID_RE.test(normalizeName(head.name)) || HOT_RE.test(normalizeName(head.name))) return false;
  if (below.boundingBox !== "block" || HOT_RE.test(normalizeName(below.name))) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (HOT_RE.test(normalizeName(blockAt(bot, cell.x + dx, cell.y, cell.z + dz)?.name))) return false;
  }
  return true;
}
function portalApproachCells(bot, frame, me) {
  const xs = frame.map((p) => p.x);
  const ys = frame.map((p) => p.y);
  const zs = frame.map((p) => p.z);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const axis = maxX - minX >= maxZ - minZ ? "x" : "z";
  const cells = [];
  if (axis === "x") {
    for (const z of [minZ - 1, maxZ + 1]) {
      for (let x = minX; x <= maxX; x += 1) {
        for (const y of [minY, minY + 1]) cells.push({ x, y, z });
      }
    }
  } else {
    for (const x of [minX - 1, maxX + 1]) {
      for (let z = minZ; z <= maxZ; z += 1) {
        for (const y of [minY, minY + 1]) cells.push({ x, y, z });
      }
    }
  }
  return cells
    .filter((cell) => approachStandable(bot, cell))
    .sort((a, b) => dist(me, a) - dist(me, b))
    .slice(0, 4);
}
async function holdInPortal(bot, deadline) {
  try {
    bot.clearControlStates?.();
  } catch {
    /* controls may be absent in a mock */
  }
  while (Date.now() < deadline && !isNetherDimension(bot)) {
    if (!insidePortalColumn(bot)) return false;
    await sleep(100);
  }
  return isNetherDimension(bot);
}
async function waitStableNether(bot, stableMs, deadline) {
  if (!isNetherDimension(bot)) return false;
  const end = Math.min(deadline, Date.now() + Math.max(0, stableMs));
  while (Date.now() < end) {
    await sleep(100);
    if (!isNetherDimension(bot)) return false;
  }
  return isNetherDimension(bot);
}
// m1t M7: the nether corner-cut veto from actions.js. A diagonal step sweeps
// the two adjacent corner columns at foot level, and getMoveDiagonal never
// consults maxDropDown — a void corner lets the hitbox slip over the lip.
// Copied (not imported) because actions.js keeps it private; the same
// per-instance guard is attached to pathfinder and collectBlock movements.
function netherCornerVeto(movements) {
  if (!movements || movements._cornerVeto) return;
  if (typeof movements.getMoveDiagonal !== "function" || typeof movements.getBlock !== "function") return;
  const orig = movements.getMoveDiagonal.bind(movements);
  movements._cornerVeto = true;
  movements.getMoveDiagonal = function (node, dir, neighbors) {
    try {
      // mirror getMoveDiagonal's own foot level: 1 when the landing cell
      // is a solid step-up, else 0
      const stepY = movements.getBlock(node, dir.x, 0, dir.z).physical ? 1 : 0;
      for (const [cx, cz] of [[dir.x, 0], [0, dir.z]]) {
        let open = 0;
        for (let dy = stepY - 1; dy >= stepY - 3; dy--) {
          const b = movements.getBlock(node, cx, dy, cz);
          if (b?.physical) break; // floor inside 2 — corner is ride-over
          open += 1; // air/liquid/unloaded all count as void below
        }
        if (open > 2) return; // >maxDropDown void under a corner — no cut
      }
    } catch {
      /* a probing failure must not hang the A* — fall through to orig */
    }
    return orig(node, dir, neighbors);
  };
}
// mineflayer keeps the overworld Movements instance across a dimension flip.
// Re-apply the complete nether profile through bot.pathfinder (actions.js
// setupMovements is left untouched): lava priced as a wall, no
// parkour/sprint/free motion, shallow drop budget and the corner veto.
function installNetherMovementProfile(bot) {
  const movements = bot?.pathfinder?.movements;
  // A partial object must never advertise itself as our configured profile:
  // actions.js restores the full Nether Movements (netherCornerVeto, lava
  // pricing, scaffold reserve) only while `_ours` is absent. Drop the stale
  // overworld tag so the next executeAction rebuilds the complete profile.
  if (movements) {
    try {
      delete movements._ours;
    } catch {
      /* frozen mock movements still get the explicit nether floors below */
    }
    try {
      movements.liquidCost = 10000;
      movements.lavaCost = 10000;
      if ("maxDropDown" in movements) movements.maxDropDown = 2;
      movements.allowParkour = false;
      movements.allowSprinting = false;
      movements.allow1by1towers = false;
      movements.allowFreeMotion = false;
      netherCornerVeto(movements);
      bot.pathfinder?.setMovements?.(movements);
    } catch {
      /* the explicit floors are best-effort; _ours is still cleared */
    }
  }
  const collectMovements = bot?.collectBlock?.movements;
  if (collectMovements) {
    try {
      collectMovements.liquidCost = 10000;
      if ("lavaCost" in collectMovements) collectMovements.lavaCost = 10000;
      if ("maxDropDown" in collectMovements) collectMovements.maxDropDown = 2;
      collectMovements.allowParkour = false;
      collectMovements.allowSprinting = false;
      collectMovements.allow1by1towers = false;
      collectMovements.allowFreeMotion = false;
      netherCornerVeto(collectMovements);
    } catch {
      /* collectBlock may expose a frozen object in tests */
    }
  }
  return !!movements;
}
// m1t M7: once the entry deadline passes, the landing callback may still be
// running. From then on it must neither place blocks nor write
// state._portalLanded — a late "landed" would fake a safe crossing.
function guardNetherLanding(bot, state, expired) {
  const target = state && typeof state === "object" ? state : {};
  const originalPlace = typeof bot?.placeBlock === "function" ? bot.placeBlock : null;
  const view = new Proxy(target, {
    set(obj, prop, value) {
      if (prop === "_portalLanded" && expired()) return true;
      return Reflect.set(obj, prop, value);
    },
  });
  if (originalPlace) {
    bot.placeBlock = function guardedPlaceBlock(...args) {
      if (expired()) return Promise.reject(new Error("portal entry deadline exceeded"));
      return originalPlace.apply(bot, args);
    };
  }
  return {
    state: view,
    restore() {
      if (originalPlace && bot.placeBlock !== originalPlace) bot.placeBlock = originalPlace;
    },
  };
}
function netherFootingSafe(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  const foot = blockAt(bot, me.x, me.y, me.z);
  const head = blockAt(bot, me.x, me.y + 1, me.z);
  const below = blockAt(bot, me.x, me.y - 1, me.z);
  const openEnough = (b) => !b || b.boundingBox !== "block" || normalizeName(b.name) === "nether_portal";
  return (
    openEnough(foot) &&
    openEnough(head) &&
    below?.boundingBox === "block" &&
    !HOT_RE.test(normalizeName(below.name)) &&
    !HOT_RE.test(normalizeName(foot?.name)) &&
    !HOT_RE.test(normalizeName(head?.name))
  );
}
async function stepToSafeNetherFooting(bot, ctx, deadline) {
  if (netherFootingSafe(bot)) return true;
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  const cells = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        if (!dx && !dz && !dy) continue;
        const cell = { x: Math.floor(me.x) + dx, y: Math.floor(me.y) + dy, z: Math.floor(me.z) + dz };
        if (!approachStandable(bot, cell)) continue;
        cells.push({ ...cell, d: Math.hypot(dx, dy, dz) });
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  for (const cell of cells.slice(0, 3)) {
    const left = deadline - Date.now();
    if (left < 1200) return false;
    if (!spendGotoBudget(ctx?.gotoBudget || null)) return false;
    await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: Math.min(3000, left - 500),
    }));
    if (netherFootingSafe(bot)) return true;
  }
  return netherFootingSafe(bot);
}
/**
 * Enter the nearest lit portal and confirm the real dimension flip. One call
 * is hard-bounded to 20s: the old four-side walk could burn 100s inside one
 * clear-run step. The approach uses a verified standable cell beside the
 * portal plane, never a blind control-state shove.
 */
export async function enterLitPortal(bot, ctx) {
  if (isNetherDimension(bot)) return { ok: true, message: "already in the_nether" };
  const budgetMs = Math.max(1000, Math.min(Number(ctx?.portalEntryBudgetMs) || PORTAL_ENTRY_BUDGET_MS, PORTAL_ENTRY_BUDGET_MS));
  const deadline = Date.now() + budgetMs;
  const left = () => deadline - Date.now();
  // m1t M7: once the deadline fires the landing callback may still be alive.
  // `cancelled` turns every later placement / _portalLanded write into a no-op
  // and the first deadline hit also cancels the bot's controls.
  let cancelled = false;
  const expired = () => cancelled || left() <= 0;
  // Re-read the contract from the live bag: snapshot counts go stale the
  // moment the stage crafts the missing table/pick in this same beat.
  const liveSnapshot = ctx?.snapshot
    ? { ...ctx.snapshot, inventory: { ...(ctx.snapshot.inventory || {}), exact: null, items: null } }
    : null;
  const supply = portalSupplyDeficits(bot, liveSnapshot, { state: ctx?.state });
  if (!supply.ready) {
    return {
      ok: false,
      reason: "supply-shortage",
      missing: supply.missing,
      message: `portal entry refuses an incomplete kit: ${supply.missing.join("+") || "unknown"}`,
    };
  }
  const me0 = posOf(bot?.entity?.position);
  // m2j3: the stage step already ran the 48m nether_portal scan before calling
  // in; reuse its positions instead of walking the same blocks twice.
  const knownPortals = Array.isArray(ctx?.knownPortals) ? ctx.knownPortals.map(posOf).filter(Boolean) : [];
  const portals = knownPortals.length ? knownPortals : portalPositions(bot, 48);
  if (!me0 || !portals.length) return { ok: false, message: "no lit portal" };
  const nearest = portals.reduce((a, b) => (dist(me0, a) <= dist(me0, b) ? a : b));
  const frame = portals.filter((p) => Math.hypot(p.x - nearest.x, p.z - nearest.z) <= 3);
  const floor = (frame.length ? frame : [nearest]).reduce((a, b) => (b.y < a.y ? b : a));
  try {
    siteRecord(bot, ctx.state, "portal", floor, { dim: "overworld" });
  } catch {
    /* memory is best-effort */
  }
  const center = { x: floor.x + 0.5, y: floor.y, z: floor.z + 0.5 };
  const frameBlocks = frame.length ? frame : [nearest];
  let crossed = false;
  if (insidePortalColumn(bot)) {
    crossed = await holdInPortal(bot, Math.min(deadline, Date.now() + 7000));
  }
  if (!crossed) {
    const candidates = portalApproachCells(bot, frameBlocks, me0);
    for (const cell of candidates.slice(0, 2)) {
      if (left() < 3500) break;
      if (!spendGotoBudget(ctx?.gotoBudget || null)) break;
      const moved = await withoutPathDigging(bot, () => runAction(bot, ctx, {
        type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: Math.min(6000, Math.max(1500, left() - 2500)),
      }));
      const after = posOf(bot?.entity?.position);
      const arrived = after && dist(after, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }) <= 2.2;
      if (!arrived && moved?.ok === false) continue;
      try {
        await bot.lookAt?.(new Vec3(center.x, center.y + 0.4, center.z), true);
      } catch {
        /* steering is best-effort */
      }
      try {
        bot.setControlState?.("forward", true);
        const pushUntil = Math.min(deadline, Date.now() + 2500);
        while (Date.now() < pushUntil && !isNetherDimension(bot) && !insidePortalColumn(bot)) await sleep(100);
      } finally {
        try {
          bot.setControlState?.("forward", false);
        } catch {
          /* controls may be absent in a mock */
        }
      }
      if (isNetherDimension(bot)) {
        crossed = true;
        break;
      }
      if (insidePortalColumn(bot)) {
        crossed = await holdInPortal(bot, Math.min(deadline, Date.now() + 8000));
        if (crossed) break;
      }
    }
  }
  if (!crossed) return { ok: false, message: "portal entry: still overworld within the 20s budget" };
  // Every wait after the flip shares the same 20s deadline: an unloaded chunk
  // must not extend the beat past the budget.
  const chunkWait = Promise.resolve()
    .then(() => bot.waitForChunksToLoad?.())
    .catch(() => {});
  await Promise.race([chunkWait, sleep(Math.max(0, Math.min(3000, left())))]);
  if (!isNetherDimension(bot)) return { ok: false, message: "the_nether flip did not hold while chunks loaded" };
  const stable = await waitStableNether(bot, Number(ctx?.netherStableMs ?? PORTAL_STABLE_NETHER_MS), deadline);
  if (!stable) return { ok: false, message: "the_nether flip was not stable — refusing to move blind" };
  installNetherMovementProfile(bot);
  if (expired()) {
    // The stable wait spent the whole budget: no landing, no memory write.
    cancelled = true;
    cancelSteps(bot);
    return { ok: false, message: "portal entry deadline exceeded before landing" };
  }
  // Only a real nether_portal block may be remembered as the return gate; the
  // bot's feet right after the flip are not portal coordinates.
  const portalHere = findPortalBlock(bot, 16);
  let remembered = null;
  if (portalHere && !expired()) {
    try {
      remembered = rememberNetherPortal(bot, ctx.state);
    } catch {
      /* portal memory is best-effort */
    }
  }
  const landingBudget = Math.max(0, Math.min(8000, left() - 300));
  let timer = null;
  const landingFn = ctx?.portalLandingSafe || portalLandingSafe;
  let landing;
  if (landingBudget < 400) {
    landing = { ok: false, message: "portal landing budget spent" };
  } else {
    const landingGuard = guardNetherLanding(bot, ctx.state, expired);
    const landingPromise = Promise.resolve()
      .then(() => landingFn(bot, ctx.mcData, landingGuard.state, ctx.log))
      .catch((err) => ({ ok: false, message: err?.message || String(err) }))
      // The orphan callback keeps the body blocked until it really settles;
      // only then is the original placeBlock restored.
      .finally(() => landingGuard.restore());
    landing = await Promise.race([
      landingPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          cancelled = true;
          cancelSteps(bot);
          resolve({ ok: false, timeout: true, message: "portal landing budget" });
        }, landingBudget);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  if (expired() && !cancelled) {
    cancelled = true;
    cancelSteps(bot);
  }
  try {
    bot.clearControlStates?.();
  } catch {
    /* controls may be absent */
  }
  const footing = !expired() && left() > 500 ? await stepToSafeNetherFooting(bot, ctx, deadline) : false;
  if (expired() || landing?.ok !== true || footing !== true) {
    // A crossing without a confirmed landing is a pending beat, not a done
    // PORTAL milestone: the next step re-confirms the nether footing first.
    return {
      ok: false,
      cancelled: expired(),
      remembered,
      landing,
      footing,
      message: expired()
        ? "portal entry deadline exceeded — landing cancelled"
        : `portal crossed; landing ${landing?.ok ? "safe" : landing?.message || "pending"}; footing ${footing ? "safe" : "unverified"}`,
    };
  }
  return {
    ok: true,
    remembered,
    landing,
    footing,
    message: "portal crossed; landing safe",
  };
}
function frameCell(origin, orient, x, y) {
  return orient === "z" ? { x: origin.x, y: origin.y + y, z: origin.z + x } : { x: origin.x + x, y: origin.y + y, z: origin.z };
}
export function evaluateFrameSite(bot, origin, orient, me = null) {
  let ringHave = 0;
  let ringOpen = 0;
  let floorOpen = 0;
  const blockers = [];
  const floorGaps = [];
  const interior = [];
  let fatal = 0;
  for (const [x, y, , kind] of FRAME.cells) {
    const p = frameCell(origin, orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    const key = `${x},${y}`;
    const name = normalizeName(b?.name);
    if (RING_SET.has(key)) {
      if (name === "obsidian") ringHave += 1;
      else if (open(b)) ringOpen += 1;
      else if (FLUID_RE.test(name) || UNBREAKABLE_RE.test(name)) fatal += 1;
      else blockers.push(p);
    } else if (kind === "corner" && FLUID_RE.test(name)) fatal += 1;
  }
  // The doorway is 2x3 cells and none of them belong to FRAME.cells. Check
  // all six explicitly: temporary cobble/water inside the opening must be
  // cleared before the lighter is used, otherwise the frame cannot light.
  for (const key of INTERIOR_SET) {
    const [x, y] = key.split(",").map(Number);
    const p = frameCell(origin, orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    const name = normalizeName(b?.name);
    if (open(b) || name === "nether_portal") continue;
    if (UNBREAKABLE_RE.test(name)) fatal += 1;
    else interior.push({ ...p, name: name || "unknown" });
  }
  for (let x = 0; x <= 3; x += 1) {
    const p = frameCell(origin, orient, x, -1);
    const floor = blockAt(bot, p.x, p.y, p.z);
    const name = normalizeName(floor?.name);
    if (floor?.boundingBox === "block" && !FLUID_RE.test(name) && !HOT_RE.test(name)) continue;
    const below = blockAt(bot, p.x, p.y - 1, p.z);
    if (open(floor) && below?.boundingBox === "block" && !HOT_RE.test(normalizeName(below.name))) {
      floorOpen += 1;
      floorGaps.push(p);
    } else fatal += 1;
  }
  let botInside = false;
  if (me) {
    const fx = Math.floor(me.x);
    const fy = Math.floor(me.y);
    const fz = Math.floor(me.z);
    for (const key of [...RING_SET, ...INTERIOR_SET]) {
      const [x, y] = key.split(",").map(Number);
      const p = frameCell(origin, orient, x, y);
      if (fx === p.x && fz === p.z && (fy === p.y || fy + 1 === p.y)) botInside = true;
    }
  }
  const missing = Math.max(0, 10 - ringHave);
  const viable = fatal === 0 && blockers.length <= 10;
  return {
    origin,
    orient,
    ringHave,
    ringOpen,
    missing,
    blockers,
    floorGaps,
    interior,
    fatal,
    viable,
    botInside,
    complete: ringHave >= 10,
    readyToLight: fatal === 0 && ringHave >= 10 && interior.length === 0,
  };
}
function scanObsidianFrame(bot, maxDistance = 24) {
  let hits = [];
  try {
    hits = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "obsidian", maxDistance, count: 64 }) || [];
  } catch {
    hits = [];
  }
  const positions = hits.map(posOf).filter(Boolean);
  if (!positions.length) return null;
  const me = posOf(bot?.entity?.position);
  let best = null;
  for (const p of positions) {
    for (const orient of ["x", "z"]) {
      for (const key of FRAME.ring) {
        const [x, y] = key.split(",").map(Number);
        const origin = orient === "z" ? { x: p.x, y: p.y - y, z: p.z - x } : { x: p.x - x, y: p.y - y, z: p.z };
        const ev = evaluateFrameSite(bot, origin, orient, me);
        if (!ev.viable || ev.ringHave < 4) continue;
        const score = ev.ringHave * 100 - ev.blockers.length * 15 - ev.interior.length * 18 - ev.floorGaps.length * 4 - dist(me, origin);
        if (!best || score > best.score) best = { ...ev, score };
      }
    }
  }
  return best;
}
function newPortalSites(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return [];
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  const offsets = [
    ["x", 2, 0], ["x", -5, 1], ["x", 2, 2], ["x", 2, -2],
    ["z", 2, 2], ["z", -2, 2], ["z", 1, -5], ["z", 1, 2],
  ];
  return offsets
    .map(([orient, dx, dz]) => evaluateFrameSite(bot, { x: bx + dx, y: by, z: bz + dz }, orient, me))
    .filter((site) => site.viable && !site.botInside)
    .sort((a, b) => a.blockers.length + a.floorGaps.length - (b.blockers.length + b.floorGaps.length));
}
function faceFor(frameFace, orient) {
  return orient !== "z" ? frameFace : frameFace === "east" ? "south" : frameFace === "west" ? "north" : frameFace;
}
async function digFrameBlockers(bot, ctx, site) {
  const unique = [];
  const seen = new Set();
  for (const p of site.blockers) {
    const key = `${p.x},${p.y},${p.z}`;
    if (!seen.has(key)) { seen.add(key); unique.push(p); }
  }
  for (const p of unique.slice(0, 8)) {
    const b = blockAt(bot, p.x, p.y, p.z);
    if (open(b)) continue;
    if (!b || FLUID_RE.test(normalizeName(b.name)) || UNBREAKABLE_RE.test(normalizeName(b.name))) return false;
    const dug = await runAction(bot, ctx, { type: "dig", x: p.x, y: p.y, z: p.z, timeoutMs: 9000 });
    if (!dug?.ok && !open(blockAt(bot, p.x, p.y, p.z))) return false;
  }
  return true;
}
async function placeFrameBlock(bot, ctx, item, p, face) {
  const placed = await runAction(bot, ctx, { type: "place", item, x: p.x, y: p.y, z: p.z, face });
  return placed?.ok === true || normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === normalizeName(item);
}
// A doorway water source is scoopable with an empty bucket; everything else
// must be displaced by a direct world placement. executeAction("place")
// refuses a water target ("placement target occupied by water"), so the cube
// goes through bot.placeBlock against a verified solid face instead.
async function scoopWaterCell(bot, ctx, cell) {
  const block = blockAt(bot, cell.x, cell.y, cell.z);
  if (normalizeName(block?.name) !== "water") return false;
  const level = block?.stateProperties?.level;
  if (level != null && Number(level) !== 0) return false;
  if (exactCount(bot, "bucket") < 1) return false;
  await runAction(bot, ctx, {
    type: "use_block",
    block: "water",
    item: "bucket",
    x: cell.x,
    y: cell.y,
    z: cell.z,
    maxDistance: 6,
  });
  await sleep(80);
  return !FLUID_RE.test(normalizeName(blockAt(bot, cell.x, cell.y, cell.z)?.name));
}
async function placeCubeDirect(bot, ctx, itemName, cell) {
  const carried = inventoryItems(bot).find(
    (it) => normalizeName(it?.name) === normalizeName(itemName) && (Number(it?.count) || 0) > 0
  );
  if (!carried) return false;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0]]) {
    const ref = blockAt(bot, cell.x + dx, cell.y + dy, cell.z + dz);
    if (!ref || ref.boundingBox !== "block" || FLUID_RE.test(normalizeName(ref.name))) continue;
    try {
      await controlled(ctx.control, ctx.token, async () => {
        await bot.equip?.(carried, "hand");
        await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true);
        await bot.placeBlock?.(ref, new Vec3(-dx, -dy, -dz));
      });
    } catch {
      continue;
    }
    const now = blockAt(bot, cell.x, cell.y, cell.z);
    if (now && now.boundingBox === "block" && !FLUID_RE.test(normalizeName(now.name))) return true;
  }
  return false;
}
export async function clearFrameInterior(bot, ctx, site) {
  const cells = site?.interior || [];
  if (!cells.length) return true;
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  for (const cell of cells) {
    let b = blockAt(bot, cell.x, cell.y, cell.z);
    if (open(b) || normalizeName(b?.name) === "nether_portal") continue;
    let name = normalizeName(b?.name);
    if (UNBREAKABLE_RE.test(name)) return false;
    if (FLUID_RE.test(name)) {
      // A fluid cell cannot be dug. Scoop a water source, otherwise displace
      // the fluid with a cube (direct placeBlock on a solid face), then dig
      // that cube back out so the doorway ends as air.
      const scooped = name === "water" ? await scoopWaterCell(bot, ctx, cell) : false;
      if (scooped) {
        b = blockAt(bot, cell.x, cell.y, cell.z);
        name = normalizeName(b?.name);
      } else {
        if (!scaffold) return false;
        const placed = (await placeCubeDirect(bot, ctx, scaffold, cell)) || (await placeFrameBlock(bot, ctx, scaffold, cell, "top"));
        if (!placed) return false;
        b = blockAt(bot, cell.x, cell.y, cell.z);
        name = normalizeName(b?.name);
        if (FLUID_RE.test(name) || !b || b.boundingBox !== "block") return false;
      }
    }
    if (FLUID_RE.test(name)) return false;
    const dug = await runAction(bot, ctx, { type: "dig", x: cell.x, y: cell.y, z: cell.z, timeoutMs: 9000 });
    if (!dug?.ok && !open(blockAt(bot, cell.x, cell.y, cell.z))) return false;
  }
  return true;
}
function interiorReady(bot, site) {
  for (const key of INTERIOR_SET) {
    const [x, y] = key.split(",").map(Number);
    const p = frameCell(site.origin, site.orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    if (!open(b) && normalizeName(b?.name) !== "nether_portal") return false;
  }
  return true;
}
async function lightFrame(bot, ctx, site) {
  const lighter = lighterName(bot);
  if (!lighter) return null;
  // Never spark a doorway that still holds temporary supports or water.
  if (!interiorReady(bot, site)) return null;
  const me = () => bot?.entity?.position?.floored?.() || posOf(bot?.entity?.position);
  const insideDoor = () => {
    const f = me();
    if (!f) return true;
    for (const key of INTERIOR_SET) {
      const [x, y] = key.split(",").map(Number);
      const p = frameCell(site.origin, site.orient, x, y);
      const plane = site.orient === "z" ? f.x === p.x : f.z === p.z;
      if (plane && f.x === p.x && f.z === p.z && (f.y === p.y || f.y + 1 === p.y)) return true;
    }
    return false;
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (insideDoor()) {
      if (!spendGotoBudget(ctx?.gotoBudget || null)) return null;
      const f = me();
      const sideways = site.orient === "z" ? { x: (f?.x ?? site.origin.x) >= site.origin.x ? 3 : -2, z: 0 } : { x: 0, z: (f?.z ?? site.origin.z) >= site.origin.z ? 3 : -2 };
      await runAction(bot, ctx, {
        type: "goto",
        x: site.origin.x + (site.orient === "z" ? sideways.x : 1.5),
        y: site.origin.y,
        z: site.origin.z + (site.orient === "x" ? sideways.z : 1.5),
        range: 1,
        timeoutMs: 7000,
      });
    }
    const rim = FRAME.rim.map(([x, y]) => frameCell(site.origin, site.orient, x, y)).find((p) => normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian");
    if (!rim) return null;
    await runAction(bot, ctx, { type: "use_block", block: "obsidian", item: lighter, x: rim.x, y: rim.y, z: rim.z, face: "top" });
    await sleep(500);
    const lit = findPortalBlock(bot, 24);
    if (lit) return lit;
  }
  return null;
}
async function buildObsidianPortal(bot, ctx, preferred = null) {
  if (!lighterName(bot)) return null;
  const sites = preferred ? [preferred] : newPortalSites(bot);
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  for (const site of sites) {
    if (!site?.viable) continue;
    const neededObsidian = Math.max(0, 10 - site.ringHave);
    if (exactCount(bot, "obsidian") < neededObsidian) continue;
    if (!(await digFrameBlockers(bot, ctx, site))) continue;
    if (!(await clearFrameInterior(bot, ctx, site))) continue;
    for (const gap of site.floorGaps) {
      if (!scaffold) break;
      await placeFrameBlock(bot, ctx, scaffold, gap, "top");
    }
    let ringDone = 0;
    for (const [x, y, face, kind] of FRAME.cells) {
      const key = `${x},${y}`;
      const isRing = RING_SET.has(key);
      const p = frameCell(site.origin, site.orient, x, y);
      const before = blockAt(bot, p.x, p.y, p.z);
      if (isRing && normalizeName(before?.name) === "obsidian") {
        ringDone += 1;
        continue;
      }
      if (!isRing && before?.boundingBox === "block") continue;
      let item = isRing ? "obsidian" : scaffold;
      if (!isRing && !item) {
        if (exactCount(bot, "obsidian") < 14) continue;
        item = "obsidian";
      }
      if (!item) continue;
      await placeFrameBlock(bot, ctx, item, p, faceFor(face, site.orient));
      if (isRing && normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian") ringDone += 1;
    }
    if (ringDone < 10) continue;
    if (!(await clearFrameInterior(bot, ctx, site))) continue;
    const lit = await lightFrame(bot, ctx, site);
    if (lit) return lit;
  }
  return null;
}
async function ensureLighter(bot, ctx) {
  if (lighterName(bot)) return { ready: true };
  if (exactCount(bot, "flint") >= 1 && exactCount(bot, "iron_ingot") >= 1 && ctx.mcData?.itemsByName?.flint_and_steel) {
    const crafted = await runAction(bot, ctx, { type: "craft", item: "flint_and_steel", count: 1 });
    if (crafted?.ok) return { ready: true, result: acted("crafted flint_and_steel for the portal", { reason: "craft-flint-and-steel" }) };
  }
  return { ready: false, missing: "flint_and_steel" };
}
function findWaterSource(bot, maxDistance = 24) {
  try { return posOf((bot?.findBlocks?.({ matching: (b) => b && isWaterSource(b), maxDistance, count: 4 }) || [])[0]); } catch { return null; }
}
export function castKitStatus(bot) {
  const missing = [];
  if (exactCount(bot, "water_bucket") < 1) missing.push("water_bucket");
  // A held lava_bucket is the dipper's other half: water_bucket + lava_bucket
  // is a complete kit even when no empty bucket is left in the bag (m2m
  // interruption after the first lava scoop).
  if (exactCount(bot, "bucket") < 1 && exactCount(bot, "lava_bucket") < 1) missing.push("bucket");
  if (!lighterName(bot)) missing.push("flint_and_steel");
  if (countAny(bot, COBBLE_RE) < CAST_KIT_COBBLE) missing.push("cobblestone");
  if (inventoryPickUses(bot) <= 0) missing.push("pickaxe");
  return { ready: missing.length === 0, missing };
}
async function prepareCastKit(bot, ctx) {
  const light = await ensureLighter(bot, ctx);
  if (light.result) return { ready: false, result: light.result };
  const missing = [];
  if (!light.ready) missing.push(light.missing);
  const cobble = countAny(bot, COBBLE_RE);
  if (cobble < CAST_KIT_COBBLE) {
    const state = ctx.state || {};
    const now = Date.now();
    if (now >= (state._portalCobbleRetryAt || 0)) {
      state._portalCobbleRetryAt = now + 20000;
      await runAction(bot, ctx, { type: "collect", block: "stone", count: Math.min(48, CAST_KIT_COBBLE - cobble + 8), maxDistance: 24, timeoutMs: 26000 });
      return { ready: false, result: acted(`gathering cobblestone for the portal mold ${cobble}/${CAST_KIT_COBBLE}`, { reason: "collect-cobblestone" }) };
    }
    missing.push("cobblestone");
  }
  // Both buckets are part of the contract before a new mold starts: one holds
  // the water caps, the second runs the lava dips. A 3x3 bucket craft goes
  // through the confirmed world table, never a bare inventory craft.
  if (exactCount(bot, "bucket") < 1) {
    if (exactCount(bot, "iron_ingot") >= 3 && ctx.mcData?.itemsByName?.bucket) {
      const crafted = await craftEquipmentItem(bot, ctx, "bucket", 1);
      if (crafted?.ok) return { ready: false, result: acted("crafted a bucket at the confirmed crafting_table for portal casting", { reason: "craft-bucket" }) };
      if (crafted?.relocated) return { ready: false, result: acted(crafted.message || "relocated for the bucket craft", { reason: "relocate-for-craft" }) };
    }
    missing.push("bucket");
  }
  if (exactCount(bot, "water_bucket") < 1) {
    if (exactCount(bot, "bucket") >= 1) {
      const source = findWaterSource(bot, 24);
      if (source) {
        const filled = await runAction(bot, ctx, { type: "use_block", block: "water", item: "bucket", x: source.x, y: source.y, z: source.z, maxDistance: 24 });
        if (filled?.ok || exactCount(bot, "water_bucket") > 0) return { ready: false, result: acted("filled water_bucket for portal casting", { reason: "fill-water-bucket" }) };
      }
      if (!moldBlockedUnderground(bot)) {
        const filled = await fillWaterBucket(bot, ctx.mcData, ctx.state, ctx.log).catch(() => false);
        if (filled || exactCount(bot, "water_bucket") > 0) return { ready: false, result: acted("filled water_bucket for portal casting", { reason: "fill-water-bucket" }) };
      }
    }
    if (exactCount(bot, "water_bucket") < 1) missing.push("water_bucket");
  }
  const contract = castKitStatus(bot);
  for (const item of contract.missing) if (!missing.includes(item)) missing.push(item);
  return { ready: missing.length === 0, missing };
}
// `surfaceStandable` accepts a cave floor too, so an underground lava lake
// reports a dry "shore" the canDig=false approach can never walk to. Run #6
// sat on @170,63,147 retrying the shore of a 17-source lake at y=29 under the
// hill. A reachable shore needs its own column open to the sky; a canopy
// (leaves/logs) is not a cave roof.
function skyColumnAbove(bot, x, fromY, z) {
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
function shoreUnderSky(bot, shore) {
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
function poolMirrorUnderSky(bot, pool) {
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
function poolMirrorAnyUnderSky(bot, pool) {
  const sources = Array.isArray(pool?.sources) ? pool.sources : [];
  if (!sources.length) return false;
  const want = Math.min(16, sources.length);
  const stride = Math.max(1, Math.floor(sources.length / want));
  let sampled = 0;
  for (let i = 0; i < sources.length && sampled < want; i += stride, sampled += 1) {
    const source = sources[i];
    if (skyColumnAbove(bot, Math.floor(source.x), Math.floor(source.y) + 1, Math.floor(source.z))) return true;
  }
  return false;
}
// m2b29: a raw/shoreOnly beacon must keep its shore or mirror open to the sky,
// not just a cave_air pocket above the lava. Returns null when the deadline
// expires before a verdict.
function beaconSkyOpen(bot, beacon, deadline = Infinity) {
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
function lavaPoolNear(bot, state, maxDistance = 48, { minSources = LAVA_LAKE_MIN_SOURCES, ignoreBans = false } = {}) {
  const bans = state?._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
  const approachBans = state?._portalPoolApproachBans && typeof state._portalPoolApproachBans === "object" ? state._portalPoolApproachBans : {};
  const now = Date.now();
  const pools = findAccessibleLavaPools(bot, { maxDistance, minSources });
  for (const pool of pools) {
    const anchorKey = pool.anchorKey || moldLakeAnchorKey(pool.sources);
    const nearApproach = Number(approachBans[pool.key]) > now && !!bot?.entity?.position && Math.hypot(Number(bot.entity.position.x) - Number((pool.shore || pool.pos).x), Number(bot.entity.position.z) - Number((pool.shore || pool.pos).z)) <= SCOUT_APPROACH_MAX;
    const banned = (Number(bans[pool.key]) > now
      || (pool.anchorKey != null && Number(bans[pool.anchorKey]) > now)
      || (anchorKey != null && Number(bans[anchorKey]) > now)) && !nearApproach;
    if (!ignoreBans && banned) {
      const choice = state?._portalPoolChoice;
      if (choice && choice.x === pool.pos.x && choice.y === pool.pos.y && choice.z === pool.pos.z) {
        delete state._portalPoolChoice;
      }
      continue;
    }
    if (!ignoreBans && !poolMirrorUnderSky(bot, pool) && !(shoreUnderSky(bot, pool.shore || pool.pos) && poolMirrorAnyUnderSky(bot, pool))) continue;
    if (state && typeof state === "object") {
      state._portalPoolChoice = {
        x: pool.pos.x,
        y: pool.pos.y,
        z: pool.pos.z,
        count: pool.count,
        accessible: pool.accessible,
        shore: pool.shore,
        minSources,
        at: now,
      };
      state._portalOwnedUntil = now + NIGHT_WORK_MS;
    }
    return pool;
  }
  return null;
}
function footingSafe(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  const feet = blockAt(bot, me.x, me.y, me.z);
  const head = blockAt(bot, me.x, me.y + 1, me.z);
  const below = blockAt(bot, me.x, me.y - 1, me.z);
  const belowName = normalizeName(below?.name);
  if (FLUID_RE.test(normalizeName(feet?.name)) || HOT_RE.test(normalizeName(feet?.name)) || feet?.waterlogged
    || FLUID_RE.test(normalizeName(head?.name)) || HOT_RE.test(normalizeName(head?.name)) || head?.waterlogged) return false;
  if (below?.boundingBox === "block" && !FLUID_RE.test(belowName) && !HOT_RE.test(belowName) && !below?.waterlogged) return true;
  // m2b45: a 1-block jump has air at y-1 while onGround is false; the floor
  // is the solid safe block at y-2 unless lava/water/fire sits underneath.
  if (!bot?.entity?.onGround && AIR_RE.test(belowName) && !below?.waterlogged) {
    const below2 = blockAt(bot, me.x, me.y - 2, me.z);
    const below2Name = normalizeName(below2?.name);
    return !!below2 && below2.boundingBox === "block" && !below2.waterlogged && !FLUID_RE.test(below2Name) && !HOT_RE.test(below2Name);
  }
  return false;
}
function banPool(state, pool, ms = 60000, opts = {}) {
  if (!state || !pool?.key) return;
  state._portalPoolBans = state._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
  state._portalPoolBans[pool.key] = Date.now() + ms;
  if (opts?.approachOnly) { state._portalPoolApproachBans = state._portalPoolApproachBans && typeof state._portalPoolApproachBans === "object" ? state._portalPoolApproachBans : {}; state._portalPoolApproachBans[pool.key] = state._portalPoolBans[pool.key]; } else if (state._portalPoolApproachBans) delete state._portalPoolApproachBans[pool.key];
}
// m2e: a pool 35-49m away cannot be reached by one canDig=false goto (run #11
// burned the whole beat on pathfinder timeouts). Walk a dry 14-20m hop along
// the line to the shore and give the next beat the rest of the distance.
function approachHopTarget(bot, from, goal, maxStep = SCOUT_APPROACH_MAX) {
  const dx = Number(goal?.x) - Number(from?.x);
  const dz = Number(goal?.z) - Number(from?.z);
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || !(span > maxStep)) return null;
  const step = Math.min(maxStep, Math.max(SCOUT_STEP_MIN, span - 2));
  const k = step / span;
  const x = Math.round(Number(from.x) + dx * k);
  const z = Math.round(Number(from.z) + dz * k);
  const hint = Math.max(Number(from.y) || 64, Number(goal?.y) || 64);
  for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const y = projectSurfaceStand(bot, x + ox, z + oz, hint);
    if (y == null) continue;
    if (maxStep <= 12 && Math.hypot(x + ox - Number(from.x), z + oz - Number(from.z)) > 12) continue;
    if (!surfaceStandable(bot, x + ox, y, z + oz)) continue;
    if (!dryLowlandAllowed(bot, x + ox, y, z + oz)) continue;
    if (!shoreUnderSky(bot, { x: x + ox, y, z: z + oz })) continue;
    return { x: x + ox, y, z: z + oz };
  }
  return null;
}
// A refused/timed-out approach is not a pool verdict: count only real
// no-progress beats and ban the pool on the second one, never on the first
// timeout or a ranged-defense interrupt.
function notePoolApproachFailure(state, pool) {
  const key = pool?.key || `${Math.round(pool?.pos?.x ?? 0)},${Math.round(pool?.pos?.y ?? 0)},${Math.round(pool?.pos?.z ?? 0)}`;
  if (!state) return { key, fails: 0, ban: false };
  state._portalPoolApproach = state._portalPoolApproach && typeof state._portalPoolApproach === "object" ? state._portalPoolApproach : {};
  const fails = (Number(state._portalPoolApproach[key]) || 0) + 1;
  state._portalPoolApproach[key] = fails;
  return { key, fails, ban: fails >= SCOUT_POOL_APPROACH_FAILS };
}
function clearPoolApproachFailure(state, pool) {
  if (!state || !pool?.key || !state._portalPoolApproach) return;
  delete state._portalPoolApproach[pool.key];
}
// An unsafe casting stance must actually move: the old path returned waiting
// and re-read the same lip forever.
async function stepOffDanger(bot, ctx) {
  const me = posOf(bot?.entity?.position);
  if (!me || footingSafe(bot)) return null;
  const cells = [];
  for (let dx = -2; dx <= 2; dx += 1) {
    for (let dz = -2; dz <= 2; dz += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        if (!dx && !dz && !dy) continue;
        const cell = { x: Math.floor(me.x) + dx, y: Math.floor(me.y) + dy, z: Math.floor(me.z) + dz };
        if (!approachStandable(bot, cell)) continue;
        cells.push({ ...cell, d: Math.hypot(dx, dy, dz) });
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  for (const cell of cells.slice(0, 2)) {
    if (!spendGotoBudget(ctx?.gotoBudget || null)) break;
    const moved = await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: 5000,
    }));
    if (footingSafe(bot)) {
      return acted(`stepped off unsafe lava-cast footing to ${cell.x},${cell.y},${cell.z}`, {
        phase: "portal",
        reason: "cast-unsafe-footing",
      });
    }
    if (moved?.ok === false) break;
  }
  return waiting("unsafe casting footing and no verified dry step nearby", { phase: "portal", reason: "cast-unsafe-footing" });
}
function controlHeld(ctx) {
  if (!ctx?.control?.assertOwner || !ctx?.token) return true;
  try {
    ctx.control.assertOwner(ctx.token);
    return true;
  } catch {
    return false;
  }
}
// m1t M6: the stage budget cannot kill the cast promise. Hand it a private
// draft of state._lavaMold through a proxy and commit that draft only while
// the beat is still live; a late write after the 60s budget (or a hurt /
// ownership cancel) lands in the discarded draft, so state._lavaMold.tries and
// the frame shape cannot change after the timeout.
function cloneMoldDraft(mold) {
  if (!mold || typeof mold !== "object") return mold;
  try {
    return JSON.parse(JSON.stringify(mold));
  } catch {
    return { ...mold };
  }
}
function isolateMoldState(state) {
  const target = state && typeof state === "object" ? state : {};
  let draft = cloneMoldDraft(target._lavaMold);
  let deleted = !target._lavaMold;
  let open = true;
  const view = new Proxy(target, {
    get(obj, prop, recv) {
      if (prop === "_lavaMold") return deleted ? undefined : draft;
      return Reflect.get(obj, prop, recv);
    },
    set(obj, prop, value) {
      if (prop === "_lavaMold") {
        if (open) {
          draft = value;
          deleted = false;
        }
        return true;
      }
      return Reflect.set(obj, prop, value);
    },
    deleteProperty(obj, prop) {
      if (prop === "_lavaMold") {
        if (open) {
          draft = undefined;
          deleted = true;
        }
        return true;
      }
      return Reflect.deleteProperty(obj, prop);
    },
  });
  return {
    state: view,
    commit() {
      if (!open) return false;
      open = false;
      if (deleted) delete target._lavaMold;
      else target._lavaMold = draft;
      return true;
    },
    discard() {
      open = false;
    },
  };
}
async function castWithinBudget(bot, ctx, { pool = null } = {}) {
  if (!controlHeld(ctx)) return { ok: false, cancelled: true, message: "lava mold cancelled: control ownership changed" };
  // An explicitly injected cast (tests and legacy callers) keeps the old
  // draft-isolation contract. The production path is m2m's own engine, which
  // writes every world/inventory change atomically and therefore must see the
  // real state object.
  const injected = typeof ctx.castPortalLavaMold === "function" ? ctx.castPortalLavaMold : null;
  const budgetMs = Math.max(250, Math.min(Number(ctx?.moldCastBudgetMs) || MOLD_CAST_BUDGET_MS, MOLD_CAST_BUDGET_MS));
  let timer = null;
  let hurt = false;
  const hpAtStart = Number(bot?.health ?? 20);
  const scaffoldGuard = installMoldScaffoldGuard(bot);
  const moldIsolation = injected ? isolateMoldState(ctx.state) : null;
  const castState = moldIsolation ? moldIsolation.state : ctx.state || {};
  const liveState = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  const moldBeforeHurt = !moldIsolation && liveState?._lavaMold ? cloneMoldDraft(liveState._lavaMold) : null;
  const moldKeyBeforeHurt = moldBeforeHurt ? moldSiteKey(moldBeforeHurt) : null;
  const stepFailsBeforeHurt = moldKeyBeforeHurt && liveState?._moldStepFails ? liveState._moldStepFails[moldKeyBeforeHurt] : undefined;
  const siteBanBeforeHurt = moldKeyBeforeHurt && liveState?._moldSiteBans ? liveState._moldSiteBans[moldKeyBeforeHurt] : undefined;
  // m2j7: the mould's own executeAction goto (the final park on the recorded
  // anchor, progression.js:24906) must draw from the same stage-wide budget as
  // enterLitPortal. progression.js is frozen, so the interception sits on
  // bot.pathfinder.setGoal: the real goto helper marks bot._phaseMove before
  // it sets the goal, which distinguishes a movement goto from a reflex goal.
  // A third movement goal is not installed; the goto helper then sees a
  // superseded goal (pathfinder.goal !== its goal) on the next 250ms poll.
  const gotoBudget = ctx?.gotoBudget || null;
  const pathfinder = bot?.pathfinder;
  const originalSetGoal = gotoBudget && pathfinder && typeof pathfinder.setGoal === "function"
    ? pathfinder.setGoal
    : null;
  if (originalSetGoal) {
    pathfinder.setGoal = function moldSetGoal(goal, ...rest) {
      if (goal && bot?._phaseMove === goal && !spendGotoBudget(gotoBudget)) {
        try {
          originalSetGoal.call(pathfinder, null, ...rest);
        } catch {
          /* pathfinder torn down */
        }
        return;
      }
      return originalSetGoal.call(pathfinder, goal, ...rest);
    };
  }
  // cast.hurt is reported only if the mold notices; low HP can also arrive
  // between its actions. Watch the live health and cancel the running step.
  const healthWatch = setInterval(() => {
    if (Number(bot?.health ?? 20) < hpAtStart) {
      hurt = true;
      cancelSteps(bot);
    }
  }, 200);
  // m2m3: the mold engine moves with the stage's own live helper. The planner
  // ctx (goal-planner.js:baseCtx) carries no executeAction key, so spreading
  // it into lava-mold.js left moldGoto without an adapter and every approach
  // beat became "no goto action". runAction is the exact goto the rest of this
  // stage uses: actions.js:executeAction (GoalNear + timeout) under the step's
  // control token, with the same gotoBudget the m2j7 setGoal interceptor reads.
  const moldCtx = {
    ...ctx,
    state: castState,
    executeAction: (targetBot, action) => runAction(targetBot, ctx, action),
  };
  const run = Promise.resolve()
    .then(() => (
      injected
        ? injected(bot, ctx.mcData, castState, ctx.log)
        : executeLavaMoldStep(bot, moldCtx, { pool })
    ))
    .catch((err) => ({ ok: false, message: err?.message || String(err) }));
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, timeout: true, message: `lava mold exceeded the ${Math.round(budgetMs / 1000)}s stage budget` }),
      budgetMs
    );
  });
  let result;
  try {
    result = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    clearInterval(healthWatch);
    if (originalSetGoal) {
      try {
        pathfinder.setGoal = originalSetGoal;
      } catch {
        /* pathfinder torn down */
      }
    }
    // The adapter's inventory view is restored immediately, even when the
    // cast promise is still pending after the stage budget expired.
    scaffoldGuard.restore();
  }
  if (hurt) result = { ...(result || {}), ok: false, hurt: true, message: result?.message || "lava mold interrupted by damage" };
  if (hurt && liveState && moldBeforeHurt) {
    if (!liveState._lavaMold || typeof liveState._lavaMold !== "object") {
      liveState._lavaMold = cloneMoldDraft(moldBeforeHurt);
    }
    if (moldKeyBeforeHurt) {
      if (liveState._moldSiteBans && typeof liveState._moldSiteBans === "object") {
        if (siteBanBeforeHurt === undefined) delete liveState._moldSiteBans[moldKeyBeforeHurt];
        else liveState._moldSiteBans[moldKeyBeforeHurt] = siteBanBeforeHurt;
      }
      if (liveState._moldStepFails && typeof liveState._moldStepFails === "object") {
        if (stepFailsBeforeHurt === undefined) delete liveState._moldStepFails[moldKeyBeforeHurt];
        else liveState._moldStepFails[moldKeyBeforeHurt] = stepFailsBeforeHurt;
      }
      delete liveState._lavaMoldIdle;
    }
  }
  const live = !result?.timeout && !result?.cancelled && !hurt && controlHeld(ctx);
  if (moldIsolation) {
    if (live) moldIsolation.commit();
    else moldIsolation.discard();
  }
  if (result?.timeout || result?.cancelled || hurt || !controlHeld(ctx)) {
    try {
      bot.pathfinder?.setGoal?.(null);
    } catch {
      /* no pathfinder */
    }
    // Bump the step generation and clear controls so the orphaned cast
    // unwinds at its next bot action instead of fighting the next beat.
    cancelSteps(bot);
    if (result && !result.cancelled) result = { ...result, cancelled: !controlHeld(ctx) };
  }
  return result;
}
function activeMoldKitMissing(bot) {
  const missing = [];
  if (inventoryPickUses(bot) <= 0) missing.push("pickaxe");
  const buckets = exactCount(bot, "bucket") + exactCount(bot, "water_bucket") + exactCount(bot, "lava_bucket");
  if (buckets < 1) missing.push("bucket");
  if (!lighterName(bot)) missing.push("flint_and_steel");
  return missing;
}
function moldDeclineDiagnostic(bot) {
  if (moldBlockedUnderground(bot)) return "still underground";
  const missing = activeMoldKitMissing(bot);
  if (missing.length) return `kit missing: ${missing.join("+")}`;
  return "no scoopable source / water in cast reach";
}
function moldPoolKey(mold) {
  const x = Number(mold?.px ?? mold?.ox);
  const z = Number(mold?.pz ?? mold?.oz);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  return `${Math.round(x / 8)},${Math.round(z / 8)}`;
}
function moldOrigin(mold) {
  if (!mold || typeof mold !== "object") return null;
  const ox = Math.floor(Number(mold.ox));
  const oy = Math.floor(Number(mold.oy));
  const oz = Math.floor(Number(mold.oz));
  return [ox, oy, oz].every(Number.isFinite) ? { ox, oy, oz } : null;
}
async function groundMoldCell(bot, ctx, cell, item) {
  if (blockAt(bot, cell.x, cell.y, cell.z)?.boundingBox === "block") return true;
  const placed = await runAction(bot, ctx, { type: "place", item, x: cell.x, y: cell.y, z: cell.z, face: "top" });
  if (placed?.ok || blockAt(bot, cell.x, cell.y, cell.z)?.boundingBox === "block") return true;
  // a plant or a fluid body makes the stock action refuse the cell; the raw
  // placement replaces it, exactly like the mould's own fallback
  const direct = await placeCubeDirect(bot, ctx, item, cell);
  return direct || blockAt(bot, cell.x, cell.y, cell.z)?.boundingBox === "block";
}
// A bad plane is not a bad lake. moldSiteInit re-derives the wall from the
// bot's feet, so the only way off a refused plane is to stand elsewhere: a dry
// standable cell by the same shore whose four candidate planes are all out of
// the ban and structurally fixable.
async function chooseMoldPad(bot, ctx, state, pool) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const cells = [];
  for (let dx = -MOLD_PAD_MOVE_MAX; dx <= MOLD_PAD_MOVE_MAX; dx += 1) {
    for (let dz = -MOLD_PAD_MOVE_MAX; dz <= MOLD_PAD_MOVE_MAX; dz += 1) {
      const flat = Math.hypot(dx, dz);
      if (flat < MOLD_PAD_MOVE_MIN || flat > MOLD_PAD_MOVE_MAX) continue;
      for (const dy of [0, -1, 1]) {
        const cell = { x: Math.floor(me.x) + dx, y: Math.floor(me.y) + dy, z: Math.floor(me.z) + dz };
        if (!approachStandable(bot, cell)) continue;
        if (pool && Math.hypot(cell.x - pool.pos.x, cell.z - pool.pos.z) > MOLD_PAD_POOL_REACH) continue;
        const origins = moldPadOrigins({ x: cell.x, y: cell.y, z: cell.z });
        if (!origins.length) continue;
        if (origins.some((o) => moldSiteBanned(state, o))) continue;
        if (origins.some((o) => !moldPadPlan(bot, o).ok)) continue;
        cells.push({ ...cell, d: flat });
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  for (const cell of cells.slice(0, 3)) {
    // m2j6: the re-site walk draws from the same two-goto stage budget. Three
    // noPath candidates in one beat were the audit's third goto.
    if (!spendGotoBudget(ctx?.gotoBudget || null)) break;
    await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: 6000,
    }));
    const after = posOf(bot?.entity?.position);
    if (after && Math.hypot(after.x - me.x, after.z - me.z) >= 2) return cell;
  }
  return null;
}
// The mould only picks a site when state._lavaMold is empty, and its own scan
// never checks whether the bottom corners have a face to place against. Ground
// those two corners first — the frame floor row is a cell the mould already
// fills for its ring pours, so nothing about the lit shape changes.
async function ensureMoldPad(bot, ctx, mold, pool) {
  const state = ctx.state || {};
  const origin = moldOrigin(mold);
  if (mold && (!origin || (Number(mold.i) || 0) > 1)) return null;
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  if (!scaffold) return null;
  if (mold) {
    const plan = moldPadPlan(bot, origin);
    if (!plan.ok) {
      const key = banMoldSite(state, origin);
      delete state._lavaMold;
      state._moldScaffoldFail = null;
      const moved = await chooseMoldPad(bot, ctx, state, pool);
      if (moved) {
        return acted(`lava portal cast: site ${key} cannot hold its scaffold (${plan.bad[0]?.why || "no face"}) — banned 5 min, moved to ${moved.x},${moved.y},${moved.z}`, {
          phase: "portal",
          reason: "cast-lava-portal-resite",
        });
      }
      return blocked(`lava portal cast: site ${key} cannot hold its scaffold (${plan.bad[0]?.why || "no face"}) — banned, no dry pad in reach`, {
        phase: "portal",
        reason: "cast-lava-portal-resite",
      });
    }
    if (!plan.fills.length) return null;
    let grounded = 0;
    for (const cell of plan.fills) {
      if (!(await groundMoldCell(bot, ctx, cell, scaffold))) {
        return blocked(`lava portal cast: cannot ground the mould corner above ${cell.x},${cell.y},${cell.z}`, {
          phase: "portal",
          reason: "cast-lava-portal-resite",
        });
      }
      grounded += 1;
    }
    return acted(`lava portal cast: grounded ${grounded} mould corner(s) at ${origin.ox},${origin.oy},${origin.oz}`, {
      phase: "portal",
      reason: "cast-lava-portal-prep",
    });
  }
  const origins = moldPadOrigins(bot).filter((o) => !moldSiteBanned(state, o));
  if (!origins.length) {
    const moved = await chooseMoldPad(bot, ctx, state, pool);
    if (moved) {
      return acted(`lava portal cast: every mould plane off this stance is banned — moved to ${moved.x},${moved.y},${moved.z}`, {
        phase: "portal",
        reason: "cast-lava-portal-resite",
      });
    }
    return blocked("lava portal cast: every mould plane off this stance is banned and no dry pad is in reach", {
      phase: "portal",
      reason: "cast-lava-portal-resite",
    });
  }
  let grounded = 0;
  for (const originOffer of origins) {
    const plan = moldPadPlan(bot, originOffer);
    if (!plan.ok) continue;
    for (const cell of plan.fills.slice(0, MOLD_PAD_FILL_LIMIT)) {
      if (!(await groundMoldCell(bot, ctx, cell, scaffold))) continue;
      grounded += 1;
    }
  }
  if (!grounded) return null;
  return acted(`lava portal cast: grounded ${grounded} mould corner(s) for the shore pad`, {
    phase: "portal",
    reason: "cast-lava-portal-prep",
  });
}
// A scaffold refusal that changes nothing is dead-site evidence, not progress.
// Count it per plane and hand back the origin once the limit is reached.
function noteMoldScaffoldFailure(state, moldBefore, cast, afterMold) {
  const beforeI = Number(moldBefore?.i) || 0;
  const afterI = Number(afterMold?.i) || 0;
  // "scaffold X,Y failed" is the corner place refusal; the mould's own
  // re-site after six tries names the same cell and counts the same way.
  const refused = /scaffold \d+,\d+ failed|re-siting \(cell \d+,\d+ resisted\)/.test(String(cast?.message || ""));
  const origin = moldOrigin(moldBefore);
  if (!origin || !refused || beforeI > 1 || afterI > 1) {
    state._moldScaffoldFail = null;
    return null;
  }
  const key = moldSiteKey(origin);
  const prev = state._moldScaffoldFail;
  // a re-site means the mould itself already spent six tries on this plane
  const resite = /re-siting \(cell \d+,\d+ resisted\)/.test(String(cast?.message || ""));
  const n = resite ? MOLD_SITE_FAIL_LIMIT : prev?.key === key ? Number(prev.n) + 1 : 1;
  state._moldScaffoldFail = { key, n };
  return n >= MOLD_SITE_FAIL_LIMIT ? origin : null;
}
async function handleMoldOutcome(bot, ctx, cast, moldBefore, { active, pool, beforePos }) {
  const state = ctx.state || {};
  if (!cast) {
    if (!active) {
      banPool(state, pool);
      return null;
    }
    const why = moldDeclineDiagnostic(bot);
    state._lavaMoldDeclines = (Number(state._lavaMoldDeclines) || 0) + 1;
    if (state._lavaMoldDeclines >= MOLD_DECLINE_RESITE_AFTER) {
      delete state._lavaMold;
      state._lavaMoldDeclines = 0;
      const key = pool?.key || moldPoolKey(moldBefore);
      if (key) {
        state._portalPoolBans = state._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
        state._portalPoolBans[key] = Date.now() + 60000;
        if (state._portalPoolApproachBans) delete state._portalPoolApproachBans[key];
      }
      return acted(`lava mold declined ${MOLD_DECLINE_RESITE_AFTER}x (${why}) — rotating the casting site`, {
        phase: "portal",
        reason: "cast-lava-portal-resite",
      });
    }
    return waiting(`lava mold declined: ${why}`, { phase: "portal", reason: "cast-lava-portal-declined" });
  }
  // m2m2: the mold's own site search exhausted this shore. Three failed searches
  // ban the lake in the shared _portalPoolBans map, so lavaPoolNear skips it and
  // seekLavaStep owns the next beat instead of a blind 36-beat retry loop.
  if (cast.declined) {
    const why = cast.message || "no valid raycast-proven site";
    if (cast.banned) {
      banPool(state, pool, Number(cast.banMs) || 60000);
      return acted(`lava portal cast: ${why} — rotating the casting pool`, {
        phase: "portal",
        reason: "cast-lava-portal-resite",
      });
    }
    return waiting(`lava portal cast declined: ${why}`, {
      phase: "portal",
      reason: "cast-lava-portal-declined",
    });
  }
  if (cast.hurt) {
    state._lavaMoldPausedUntil = Date.now() + 15000;
    return blocked(`lava mold interrupted by damage: ${cast.message || "hurt"}`, {
      phase: "portal",
      reason: "cast-lava-portal-hurt",
    });
  }
  // m2m7: a missing water_bucket is a refill request, never a dead site. Keep
  // _lavaMold (coordinates, axis and already-cast obsidian) and let the kit
  // supply path fill the bucket; the next beat resumes the same platform.
  if (cast.needsWater) {
    if (state._lavaMold && exactCount(bot, "bucket") >= 1) {
      const scooped = await dryScoopWaterForSupply(bot, ctx, state);
      if (scooped) {
        const at = posOf(bot?.entity?.position);
        if (scooped.reason === "supply-water-bucket" || (beforePos && at && dist(beforePos, at) > 0.25)) state._lavaMoldWaterFails = 0;
        if (scooped.reason === "supply-water-bucket") return scooped;
        return waiting(`${scooped.message} — dry shore refill keeps the preserved mold`, { phase: "portal", reason: "cast-water-refill" });
      }
    }
    const afterPos = posOf(bot?.entity?.position);
    const stillThere = exactCount(bot, "water_bucket") <= 0 && !(beforePos && afterPos && dist(beforePos, afterPos) > 0.25);
    const fails = (Number(state._lavaMoldWaterFails) || 0) + (stillThere ? 1 : 0);
    state._lavaMoldWaterFails = stillThere ? fails : 0;
    if (stillThere && fails > 3) {
      const siteKey = banMoldSite(state, moldOrigin(moldBefore));
      delete state._lavaMold;
      state._lavaMoldWaterFails = 0;
      banPool(state, pool, 60000);
      return acted(`lava portal cast: water_bucket dead-end ${fails}x at site ${siteKey || "unknown"} (${cast.message || "no dry refill water"}) — site banned, re-siting the waterless pad`, {
        phase: "portal",
        reason: "cast-water-refill-deadend",
      });
    }
    if (state._lavaMold && exactCount(bot, "bucket") >= 1) {
      return waiting("lava portal cast: water_bucket refill pending — dry shore refill keeps the preserved mold", {
        phase: "portal",
        reason: "cast-water-refill",
      });
    }
    const prep = await prepareCastKit(bot, ctx);
    if (prep.result) return prep.result;
    if (prep.ready) {
      return waiting("lava portal cast: water_bucket refilled — resuming the preserved mold", {
        phase: "portal",
        reason: "cast-water-refill",
      });
    }
    return waiting(`lava portal cast: water_bucket refill pending (${cast.message || "site preserved"})`, {
      phase: "portal",
      reason: "cast-water-refill",
    });
  }
  const lit = cast.lit || cast.portal || (normalizeName(cast.name) === "nether_portal" ? cast : null);
  if (lit) {
    const litPos = posOf(lit);
    const verified = moldBefore ? moldPortalInsideFrame(bot, moldBefore) : !!litPos && dist(litPos, posOf(bot?.entity?.position)) <= 12;
    if (!verified) {
      return blocked("lava mold reported a portal outside the target frame", {
        phase: "portal",
        reason: "cast-lit-unverified",
      });
    }
    return await enterAfterLight(bot, ctx, lit, "cast-lava-portal");
  }
  const afterMold = state._lavaMold;
  // A plane whose bottom corner refuses the scaffold twice is dead: the mould
  // would re-site onto the same wall (its score never checks the reference
  // face), so ban it and move to another dry stance by the same shore.
  const refusedSite = noteMoldScaffoldFailure(state, moldBefore, cast, afterMold);
  if (refusedSite) {
    const key = banMoldSite(state, refusedSite);
    delete state._lavaMold;
    state._moldScaffoldFail = null;
    const moved = await chooseMoldPad(bot, ctx, state, pool);
    if (moved) {
      return acted(
        `lava portal cast: site ${key} refused its scaffold ${MOLD_SITE_FAIL_LIMIT}x — banned 5 min, moved to ${moved.x},${moved.y},${moved.z}`,
        { phase: "portal", reason: "cast-lava-portal-resite" }
      );
    }
    return blocked(`lava portal cast: site ${key} refused its scaffold ${MOLD_SITE_FAIL_LIMIT}x — banned, no dry pad in reach`, {
      phase: "portal",
      reason: "cast-lava-portal-resite",
    });
  }
  if (cast.ok === false || cast.timeout || cast.cancelled) {
    if (!active && !/wet goal rejected|wet-route|deep water|shallow/i.test(String(cast.message || ""))) banPool(state, pool);
    const why = cast.message || (cast.cancelled ? "control ownership changed" : "no result");
    return blocked(`lava portal cast failed: ${why}`, { phase: "portal", reason: "cast-lava-portal-failed" });
  }
  const beforeI = Number(moldBefore?.i) || 0;
  const afterI = Number(afterMold?.i) || 0;
  const beforeWet = Number(moldBefore?.wet) || 0;
  const afterWet = Number(afterMold?.wet) || 0;
  const beforePit = Number(moldBefore?.pit) || 0;
  const afterPit = Number(afterMold?.pit) || 0;
  // A placed frame/stair cube or a scooped source is world progress even when
  // the body did not move and the step index did not advance: the mold writes
  // those lists under the same state lock as the block change.
  const beforePlaced = Array.isArray(moldBefore?.placed) ? moldBefore.placed.length : 0;
  const afterPlaced = Array.isArray(afterMold?.placed) ? afterMold.placed.length : 0;
  const beforeScooped = Array.isArray(moldBefore?.scooped) ? moldBefore.scooped.length : 0;
  const afterScooped = Array.isArray(afterMold?.scooped) ? afterMold.scooped.length : 0;
  // Scaffold cubes and grading digs are the non-indexed work: a stair layer can
  // place four blocks without advancing i or moving the body, and that is
  // construction, not an idle beat.
  const beforeBuilt = Number(moldBefore?.built) || 0;
  const afterBuilt = Number(afterMold?.built) || 0;
  const beforeDug = Number(moldBefore?.dug) || 0;
  const afterDug = Number(afterMold?.dug) || 0;
  const afterPos = posOf(bot?.entity?.position);
  const moved = !!(beforePos && afterPos && dist(beforePos, afterPos) >= 0.5);
  const progressed =
    cast.selected === true ||
    afterI > beforeI ||
    afterWet !== beforeWet ||
    afterPit !== beforePit ||
    afterPlaced !== beforePlaced ||
    afterScooped !== beforeScooped ||
    afterBuilt > beforeBuilt ||
    afterDug > beforeDug ||
    moved ||
    (!!moldBefore && !afterMold) ||
    (!moldBefore && !!afterMold);
  if (progressed) {
    state._lavaMoldDeclines = 0;
    state._moldScaffoldFail = null;
    state._lavaMoldWaterFails = 0;
    return acted(`lava portal cast: ${cast.message || "working"}`, { phase: "portal", reason: "cast-lava-portal" });
  }
  return waiting(`lava portal cast reported no progress: ${cast.message || "working"}`, {
    phase: "portal",
    reason: "cast-lava-portal-idle",
  });
}
function holdNightWork(ctx) {
  if (ctx?.state && typeof ctx.state === "object") ctx.state._portalNightWorkUntil = Date.now() + NIGHT_WORK_MS;
}
function clearNightWork(ctx) {
  if (ctx?.state && typeof ctx.state === "object") ctx.state._portalNightWorkUntil = 0;
}
const SKY_SCAN_MAX = 160;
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

const ASCENT_PLAN_ORDER = ["trail", "column", "stair", "escape"];
function ascentMemory(state) {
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
function resetAscentGuard(mem, y, plan = false) {
  if (!mem || typeof mem !== "object") return;
  Object.assign(mem, { trailAbandoned: false, trailRollbacks: 0, trailLastIndex: null, trailSeen: [], stuckDigY: null, stuckDigCount: 0, exhausted: false, noProgress: 0, blockedStreak: 0 });
  if (plan) { mem.planIndex = 0; mem.plan = "trail"; }
  if (Number.isFinite(Number(y))) mem.trailAnchorY = Number(y);
}
// m2j11: a dry staircase interruption must not restart the climb from the
// bottom in a new direction. Keep the achieved top, the heading and the dry
// cells that were already walked so the next beat resumes from that ladder.
function noteAscentLadder(state, feet, dir = null) {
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
function travelKey(pos) {
  return `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
}
function ascentInventorySignature(bot) {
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
function reverseEdgeBlocked(state, from, to, signature) {
  const last = ascentMemory(state).lastEdge;
  if (!last) return false;
  return (
    last.from === travelKey(to) &&
    last.to === travelKey(from) &&
    Math.floor(Number(last.y)) === Math.floor(Number(from.y)) &&
    last.sig === signature
  );
}
function noteAscentEdge(state, from, to, signature) {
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
function noteConfirmedY(state, feet) {
  if (!feet) return;
  const mem = ascentMemory(state);
  if (mem.maxY == null || feet.y > mem.maxY) mem.maxY = feet.y;
}
function ascendProgressed(result) {
  return !!result && (result.rise > 0 || result.escaped > 0 || result.trailProgress > 0 || result.columnProgress > 0 || result.cleared > 0 || !!result.recovery || !!result.maneuver);
}
function advanceAscentPlan(state) {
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
function trailPoints(state) {
  const trail = state?.memory?.ironTunnel?.trail;
  return Array.isArray(trail)
    ? trail.filter((p) => p && [p.x, p.y, p.z].every((v) => Number.isFinite(Number(v))))
    : [];
}
function nearestTrailIndex(points, feet, maxDistance = 2.5) {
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
function trailCellWalkable(read, point) {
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
async function walkTrailBackward(bot, ctx, feet, guard, within, maxSteps = 6, budget = null) {
  const points = trailPoints(ctx.state);
  const index = nearestTrailIndex(points, feet);
  const mem = ascentMemory(ctx.state);
  mem.returnPathIndex = index;
  if (index <= 0) return { moved: 0, index };
  const read = ascentRead(bot);
  const signature = ascentInventorySignature(bot);
  let currentIndex = index;
  let moved = 0;
  let flatStalled = false;
  let from = feet;
  for (let i = index - 1; i >= 0 && moved < maxSteps && within(); i -= 1) {
    let point = points[i];
    if (!trailCellWalkable(read, point)) break;
    // m2b7-fix: flat trail steps must not burn the goto budget needed for a
    // same-tick dry stair; collapse the flat run into one goto, then abandon.
    const nextPoint = i > 0 ? points[i - 1] : null;
    const flatStep = Number(point.y) <= Math.floor(Number(from?.y ?? point.y));
    const flatTrail = flatStep && (!nextPoint || Number(nextPoint.y) <= Number(point.y));
    if (flatTrail && budget) {
      flatStalled = true;
      while (i > 0 && Number(points[i - 1].y) <= Number(point.y) && trailCellWalkable(read, points[i - 1])) { i -= 1; point = points[i]; }
    }
    if (reverseEdgeBlocked(ctx.state, from, point, signature)) break;
    // The trail shares the two-goto budget of the seekLavaStep call: six
    // recorded points must not become six pathfinder calls in one beat.
    if (budget && !spendGotoBudget(budget)) break;
    guard();
    const walked = await withoutPathDigging(bot, () =>
      runAction(bot, ctx, { type: "goto", x: point.x + 0.5, y: point.y, z: point.z + 0.5, range: 0.8, timeoutMs: ASCENT_MOVE_MS })
    );
    const after = posOf(bot?.entity?.position);
    const reached =
      after &&
      Math.hypot(after.x - (point.x + 0.5), after.z - (point.z + 0.5)) <= 1.2 &&
      Math.abs(after.y - point.y) <= 1.2;
    if (walked?.ok === false || !reached) break;
    noteAscentVisited(ctx.state, point.x, point.y, point.z);
    noteConfirmedY(ctx.state, after);
    noteAscentEdge(ctx.state, from, after, signature);
    from = after;
    currentIndex = i;
    moved += 1;
    if (flatStalled) break;
  }
  mem.returnPathIndex = currentIndex;
  return { moved, index: currentIndex, flatStalled };
}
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
function ascentRead(bot) {
  return (x, y, z) => {
    const b = blockAt(bot, x, y, z);
    return { name: normalizeName(b?.name), solid: b?.boundingBox === "block", block: b };
  };
}
function ascentVisitedKey(x, y, z) {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}
function noteAscentVisited(state, x, y, z) {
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
function clearAscentVisitedNear(state, x, y, z, radius = 3) {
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
function inventoryPickUses(bot) {
  try {
    return ascentPickUses(bot?.inventory?.items?.() || []);
  } catch {
    return 0;
  }
}
// m2j11: an active dry ladder with a working pick owns the climb. A mid-ascent
// sufficiency craft used to walk the bot back to the base table (y=33->21) and
// restart a second staircase in the opposite direction.
function ascentOwnsWorkingPick(state, bot) {
  if (inventoryPickUses(bot) <= 0) return false;
  const mem = state?._portalAscentMemory;
  return !!(state?._portalAscentColumn || mem?.ladderTop);
}
// mineflayer-pathfinder canDig tunnelled through the y=50 rock while the bot
// was only scouting for lava and silently spent both picks. Scout/ascent gotos
// are pre-dug, so the pathfinder never needs to break another block.
async function withoutPathDigging(bot, run) {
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
const SCOUT_PATCH_REF = new WeakMap(), SCOUT_GUARDS = new WeakMap(), SCOUT_HAZARD_RE = /^(cactus|sweet_berry_bush|campfire|soul_campfire|wither_rose)$/, EMPTY_SCAFFOLD = Object.freeze([]);
async function withSafeScoutMovements(bot, run) { const pf = bot?.pathfinder;
  if (!pf) return await run();
  const restores = [], seen = new Set();
  const patchProp = (obj, key, value) => { let map = SCOUT_PATCH_REF.get(obj); if (!map) { map = new Map(); SCOUT_PATCH_REF.set(obj, map); }
    if (map.has(key)) map.get(key).count += 1;
    else { const desc = Object.getOwnPropertyDescriptor(obj, key);
      try { Object.defineProperty(obj, key, { get: () => value, set() {}, configurable: true, enumerable: desc ? desc.enumerable : true }); } catch { if (!map.size) SCOUT_PATCH_REF.delete(obj); return false; }
      map.set(key, { count: 1, desc });
    }
    restores.push(() => { const e = map.get(key); if (!e) return; e.count -= 1; if (e.count > 0) return;
      try { if (e.desc) Object.defineProperty(obj, key, e.desc); else delete obj[key]; } catch { /* best effort */ }
      map.delete(key); if (!map.size) SCOUT_PATCH_REF.delete(obj);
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
    if ("allowSprinting" in m) patchProp(m, "allowSprinting", false);
    if ("scafoldingBlocks" in m) patchProp(m, "scafoldingBlocks", EMPTY_SCAFFOLD);
    if (typeof m.maxDropDown === "number") patchProp(m, "maxDropDown", Math.min(m.maxDropDown, 2));
    return true;
  };
  let guards = SCOUT_GUARDS.get(pf); if (!guards) SCOUT_GUARDS.set(pf, guards = new Set()); guards.add(guard);
  const reject = () => { const err = new Error("unsafe-route: canDig=true movements"); err.reason = "unsafe-route"; return err; };
  try {
    if (!guard(pf.movements)) return { ok: true, message: "arrived" };
    if (typeof pf.setMovements === "function") { const origSet = pf.setMovements;
      patchProp(pf, "setMovements", function (m, ...rest) { const active = [...(SCOUT_GUARDS.get(this) || guards)];
        if (!active.every((g) => g(m))) return origSet.apply(this, [m, ...rest]);
        const prev = this?.movements, out = origSet.apply(this, [m, ...rest]);
        if (!active.every((g) => g(this?.movements))) { try { if (this) this.movements = prev; } catch { /* frozen */ } throw reject(); }
        return out; });
    }
    return await run();
  } finally { for (let i = restores.length - 1; i >= 0; i--) restores[i]();
    guards.delete(guard); if (!guards.size) SCOUT_GUARDS.delete(pf); }
}
// m2i: a failed top-up craft is not a route closure when a working pick can
// still finish the climb. Run #15 blocked enter_nether at y=60 with 59 uses
// left because the 160-use reserve tried a 3x3 craft without a table.
function absorbCraftPickaxeFailure(result, bot) {
  if (result?.status !== "blocked" || result?.reason !== "craft-pickaxe-failed") return result;
  return inventoryPickUses(bot) > 0 ? null : result;
}
function noteFloodedFace(state, x, y, z, dir) {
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
function floodedFaceAt(state, x, y, z, dir) {
  const hit = state?._portalAscentFlooded?.[ascentVisitedKey(x, y, z)];
  return !!hit && Number(hit.dir) === (((dir % 4) + 4) % 4);
}
async function sealAscentBreachNear(bot, ctx, feet, guard, within) {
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
async function sealBreachCell(bot, ctx, cell, guard, within) {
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
function isBlockWaterlogged(block) { if (!block) return false; try { return block.waterlogged === true || block.isWaterlogged === true || block.getProperties?.()?.waterlogged === true || block._properties?.waterlogged === true || block.stateProperties?.waterlogged === true; } catch { return false; } }
const ascentWaterlogged = isBlockWaterlogged;
function ascentToolLeft(it) { const max = Number(it?.maxDurability) || 131; return it?.durabilityUsed != null ? max - Number(it.durabilityUsed) : Number(it?.durability ?? max); }
function ascentHasStonePick(bot) { return inventoryItems(bot).some((it) => normalizeName(it?.name) === "stone_pickaxe" && ascentToolLeft(it) > 0); }
function ascentAquiferBlocked(state, x, y, z, now = Date.now()) { const es = [state?.memory?.ironTunnel?._aquiferEscalate, state?.memory?._aquiferEscalate]; return es.some((e) => { if (!e || !e.center || !(Number(e.until) > now)) return false; const r = Number(e.radius) || 0; const limit = Number.isFinite(Number(e.escapeY)) ? Number(e.escapeY) : Number(e.center.y) + 10; return r > 0 && Math.hypot(x - Number(e.center.x), z - Number(e.center.z)) <= r && y < limit; }); }
function ascentDryColumn(read, x, y, z) { for (let dy = 2; dy <= 12; dy += 1) { const c = read(x, y + dy, z); if (!c.name || isAscentFluid(c.name) || ascentWaterlogged(c.block) || ascentClass(c.name) === "falling") return false; } return true; }
function ascentDryDownHazard(read, x, y, z) {
  const cells = [read(x, y, z), read(x, y + 1, z), read(x, y - 1, z), read(x, y + 2, z), read(x + 1, y, z), read(x - 1, y, z), read(x, y, z + 1), read(x, y, z - 1)];
  if (!cells.every((c) => c.name)) return "void";
  if (cells.some((c) => isAscentFluid(c.name) || ascentWaterlogged(c.block))) return "water";
  if (cells.some((c) => ascentClass(c.name) === "hard" || ascentClass(c.name) === "falling")) return "banned";
  return cells[2].solid ? null : "void";
}
function ascentDryStandCell(bot, read, x, y, z) { const foot = read(x, y, z), head = read(x, y + 1, z), floor = read(x, y - 1, z); if (!foot.name || !head.name || !floor.name) return false; if (isAscentFluid(foot.name) || isAscentFluid(head.name) || isAscentFluid(floor.name)) return false; if (ascentWaterlogged(foot.block) || ascentWaterlogged(head.block) || ascentWaterlogged(floor.block)) return false; if (foot.solid || head.solid || !floor.solid) return false; return surfaceStandable(bot, x, y, z); }
function ascentBotInWater(bot, read, feet) { if (!feet) return true; if (bot?.entity?.isInWater === true || Number(bot?.entity?.waterDepth) > 0) return true; const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z); const foot = read(fx, fy, fz), head = read(fx, fy + 1, fz); if (!foot.name || !head.name) return false; return isAscentFluid(foot.name) || isAscentFluid(head.name) || ascentWaterlogged(foot.block) || ascentWaterlogged(head.block); }
function ascentWaterRoofAhead(read, fx, fy, fz) { const wet = (x, y, z) => { const c = read(x, y, z); return !!c.name && (isAscentFluid(c.name) || ascentWaterlogged(c.block)); }; const cols = [[fx, fz], ...ASCENT_DIRS.map(([dx, dz]) => [fx + dx, fz + dz])]; const top = Math.max(WATER_CEILING_BAND[1], fy + 4); for (const [x, z] of cols) { for (let y = fy + 1; y <= top; y += 1) if (wet(x, y, z)) return true; for (let y = fy + 2; y <= fy + 4; y += 1) for (const [dx, dy, dz] of ASCENT_SIX_DIRS) if (wet(x + dx, y + dy, z + dz)) return true; } return false; }
async function ascentDryBypass(bot, ctx, feet, guard, within, opts = {}) {
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : null; if (!state) return { moved: false, message: "dry bypass unavailable" }; const read = ascentRead(bot), budget = opts.budget || null, key = ascentVisitedKey(feet.x, feet.y, feet.z), now = Date.now();
  if (ascentBotInWater(bot, read, feet)) return { moved: false, blockedBy: "water", message: "dry bypass refused from water" };
  if (state._portalAscentDryBypassExhaustedKey === key) return { moved: false, message: "ascent dry bypass exhausted on this cell — resuming stair plan" };
  const bp = state._portalAscentDryBypass = state._portalAscentDryBypass && typeof state._portalAscentDryBypass === "object" ? state._portalAscentDryBypass : {}; bp.bans = bp.bans && typeof bp.bans === "object" ? bp.bans : {}; if (bp.key !== key) { bp.key = key; bp.bans = {}; bp.fails = 0; bp.failKey = key; if (state._portalAscentDryBypassExhaustedKey && state._portalAscentDryBypassExhaustedKey !== key) delete state._portalAscentDryBypassExhaustedKey; } const hasPick = ascentHasStonePick(bot);
  const hasItem = !!portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {}) || countAny(bot, COBBLE_RE) > 0; const dir = Number.isInteger(bp.dir) ? bp.dir : Math.max(0, Number(state._portalAscentDir) || 0); if (ascentAquiferBlocked(state, Math.floor(feet.x), Math.floor(feet.y), Math.floor(feet.z))) { bp.active = true; bp.dir = (dir + 1) % 4; state._portalAscentDir = bp.dir; return { moved: false, blockedBy: "banned", message: `dry bypass blocked: aquifer zone dir=${ASCENT_DIR_NAMES[dir]}` }; } const esc = await escapeHorizontally(bot, ctx, feet, guard, within, dir, { hasPick, minLen: ASCENT_ESCAPE_RETRY_MIN, maxLen: ASCENT_ESCAPE_MAX, budget });
  if (esc.moved > 0) {
    const after = posOf(bot?.entity?.position) || feet, fx0 = Math.floor(after.x), fy0 = Math.floor(after.y), fz0 = Math.floor(after.z), ready = ascentDryColumn(read, fx0, fy0, fz0) && [0, 1, 2, 3].some((d) => { const [dx, dz] = ASCENT_DIRS[d], c = read(fx0 + dx, fy0, fz0 + dz); return !!(c.name && c.solid && ascentClass(c.name) === "plain" && !ascentWaterlogged(c.block)); }); bp.active = true; bp.dir = Number.isInteger(esc.dir) ? esc.dir : dir; state._portalAscentDir = bp.dir % 4; if (ready) delete state._portalAscentDryBypass;
    return { moved: true, escaped: esc.moved, cleared: esc.cleared || 0, dir: esc.dir, message: `ascent dry bypass dir=${ASCENT_DIR_NAMES[bp.dir]}${ready ? " — dry ceiling, resuming stair" : ""}` };
  }
  if (Number.isInteger(esc.dir)) bp.bans[esc.dir] = now + 15000; const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z), ty = fy - 1, downs = Number(bp.down) || 0;
  const refuse = (why, blocked) => {
    bp.fails = (bp.failKey === key ? (bp.fails || 0) : 0) + 1;
    bp.failKey = key;
    bp.dir = (dir + 1) % 4;
    state._portalAscentDir = bp.dir;
    if (bp.fails >= 4) { state._portalAscentDryBypassExhaustedKey = key; delete state._portalAscentDryBypass; }
    else { bp.active = true; }
    return { moved: false, blockedBy: blocked, message: `dry bypass blocked: ${why} dir=${ASCENT_DIR_NAMES[dir]}` };
  };
  if (downs >= 3 || ascentAquiferBlocked(state, fx, ty, fz) || ascentAquiferBlocked(state, fx, fy, fz)) return refuse("no dry lateral retreat; step-down refused", "banned"); const dh = ascentDryDownHazard(read, fx, ty, fz); if (dh || !hasPick) return refuse(`step-down refused (${dh || "pick"})`, dh || "pick");
  if (budget && Number(budget.count ?? budget.used ?? 0) >= Number(budget.max)) return { moved: false, budgetSpent: true, message: "dry bypass step-down goto budget spent" }; const dug = await digAscentCell(bot, ctx, { x: fx, y: ty, z: fz }, guard, within, { stoneOnly: true }); if (!dug.ok) return refuse("step-down dig blocked", "dig");
  let after = posOf(bot?.entity?.position), atDown = after && after.y <= ty + 0.5 && Math.abs(after.y - ty) <= 1.05 && Math.hypot(after.x - (fx + 0.5), after.z - (fz + 0.5)) <= 1.2;
  if (!atDown) {
    if (!spendGotoBudget(budget)) return { moved: false, cleared: dug.dug || 0, budgetSpent: true, message: "dry bypass step-down goto budget spent" }; guard(); const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, { type: "goto", x: fx + 0.5, y: ty, z: fz + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS })); after = posOf(bot?.entity?.position); if (walked?.ok === false || !after || after.y > ty + 0.5 || Math.abs(after.y - ty) > 1.05 || Math.hypot(after.x - (fx + 0.5), after.z - (fz + 0.5)) > 1.2) return refuse("step-down move blocked", "move");
  }
  bp.active = true; bp.down = downs + 1; bp.key = ascentVisitedKey(fx, ty, fz); bp.bans = {}; bp.fails = 0; bp.failKey = bp.key; noteAscentVisited(state, fx, ty, fz); if (after) { noteConfirmedY(state, after); noteAscentEdge(state, feet, after, ascentInventorySignature(bot)); }
  return { moved: true, escaped: 1, cleared: dug.dug || 0, message: `ascent dry step-down to y=${ty}` };
}
async function digAscentCell(bot, ctx, cell, guard, within, digOpts = null) {
  if (!within()) return { ok: false, dug: 0 };
  guard();
  if (ctx.state && ascentAquiferBlocked(ctx.state, cell.x, cell.y, cell.z)) return { ok: false, dug: 0, blockedBy: "banned" };
  if (ascentBotInWater(bot, ascentRead(bot), posOf(bot?.entity?.position))) return { ok: false, dug: 0, wet: true };
  // The ascent always used the "dig" action; guardedDig keeps that contract
  // (equipment tunnel veins use their own "mine" default).
  const dug = await guardedDig(bot, ctx, cell, { timeoutMs: ASCENT_DIG_MS, action: "dig", stoneOnly: true, ...(digOpts || {}) });
  if (dug.result && ctx.state) ctx.state._portalToolRecovery = dug.result;
  return { ok: dug.ok === true || open(blockAt(bot, cell.x, cell.y, cell.z)), dug: dug.dug || 0 };
}
function chooseEscape(bot, state, feet, dir, opts = {}) {
  const read = ascentRead(bot);
  const visited = state?._portalAscentVisited && typeof state._portalAscentVisited === "object" ? state._portalAscentVisited : {};
  const last = Number(state?._portalAscentEscapeDir);
  const hasPick = opts.hasPick !== false;
  const minLen = Number.isFinite(Number(opts.minLen)) ? Number(opts.minLen) : ASCENT_ESCAPE_MIN;
  const maxLen = Number.isFinite(Number(opts.maxLen)) ? Number(opts.maxLen) : ASCENT_ESCAPE_MAX;
  const order = [];
  if (Number.isInteger(last)) order.push(((last % 4) + 4) % 4);
  for (let turn = 0; turn < 4; turn += 1) order.push((dir + turn) % 4);
  const seen = new Set();
  let best = null;
  for (const d of order) {
    if (seen.has(d) || Number(state?._portalAscentDryBypass?.bans?.[d]) > Date.now()) continue;
    seen.add(d);
    const cells = scanEscapeRun(read, feet, ASCENT_DIRS[d], maxLen, { hasPick }); while (cells.length && ascentBodyHazard(read, cells[cells.length - 1].x, cells[cells.length - 1].y, cells[cells.length - 1].z, hasPick)) cells.pop();
    if (cells.length < minLen) continue;
    const firstVisited = !!visited[ascentVisitedKey(cells[0].x, feet.y, cells[0].z)];
    const reverse = Number.isInteger(last) && d === (last + 2) % 4;
    const score = cells.length * 2 - (firstVisited ? 50 : 0) - (reverse ? 1 : 0);
    if (!best || score > best.score) best = { dir: d, cells, score };
  }
  return best;
}
async function escapeHorizontally(bot, ctx, feet, guard, within, dir, opts = {}) {
  const plan = chooseEscape(bot, ctx.state, feet, dir, opts);
  if (!plan) return { moved: 0, cleared: 0, message: "no dry horizontal escape" };
  const hasPick = opts.hasPick !== false;
  const budget = opts.budget || null;
  const read = ascentRead(bot);
  const signature = ascentInventorySignature(bot);
  let moved = 0;
  let cleared = 0;
  let from = feet;
  for (const cell of plan.cells) {
    if (!within()) break;
    if (ascentAquiferBlocked(ctx.state, cell.x, cell.y, cell.z) || ascentAquiferBlocked(ctx.state, cell.x, cell.y + 1, cell.z)) break;
    const foot = read(cell.x, cell.y, cell.z);
    const head = read(cell.x, cell.y + 1, cell.z);
    const floor = read(cell.x, cell.y - 1, cell.z);
    if (ascentBodyHazard(read, cell.x, cell.y, cell.z, hasPick)) break;
    if (ascentClass(foot.name) === "hard" || ascentClass(head.name) === "hard") break;
    if (ascentClass(floor.name) === "hard" || !floor.solid) break;
    if (!hasPick && (ascentDigNeedsPick(foot.name) || ascentDigNeedsPick(head.name))) break;
    let falling = false;
    let dug = true;
    // 1x2 body cells only: the foot is dy=0, the head is dy=1. The old
    // dy=1..2 offsets skipped the foot cell and dug the ceiling instead.
    for (const [dy, b] of [[0, foot], [1, head]]) {
      if (open(b.block)) continue;
      if (!ascentHasStonePick(bot)) { dug = false; break; }
      if (!hasPick && ascentDigNeedsPick(b.name)) { dug = false; break; }
      const result = await digAscentCell(bot, ctx, { x: cell.x, y: cell.y + dy, z: cell.z }, guard, within, { stoneOnly: true });
      cleared += result.dug || 0;
      if (!result.ok) { dug = false; break; }
      if (ascentClass(b.name) === "falling") falling = true;
    }
    if (!dug) break;
    if (falling) await sleep(ASCENT_FALL_PAUSE_MS);
    const foot2 = read(cell.x, cell.y, cell.z);
    const head2 = read(cell.x, cell.y + 1, cell.z);
    if (ascentClass(foot2.name) !== "plain" || ascentClass(head2.name) !== "plain") break;
    if (!within()) break;
    const target = { x: cell.x, y: cell.y, z: cell.z };
    if (reverseEdgeBlocked(ctx.state, from, target, signature)) break;
    if (!spendGotoBudget(budget)) break;
    guard();
    const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS,
    }));
    const after = posOf(bot?.entity?.position);
    const reached = after && Math.abs(after.y - cell.y) <= 1.2 && Math.hypot(after.x - (cell.x + 0.5), after.z - (cell.z + 0.5)) <= 1.2;
    if (walked?.ok === false || !reached) break;
    moved += 1;
    noteAscentVisited(ctx.state, cell.x, cell.y, cell.z);
    noteConfirmedY(ctx.state, after);
    noteAscentEdge(ctx.state, from, after, signature);
    from = after;
  }
  if (ctx.state && moved > 0) ctx.state._portalAscentEscapeDir = plan.dir;
  return { moved, cleared, dir: plan.dir, message: moved > 0 ? `escaped ${moved}m horizontally` : `horizontal escape blocked dir=${ASCENT_DIR_NAMES[plan.dir]}` };
}
async function pillarUp(bot, ctx, feet, guard, within) {
  const cobble = ["cobblestone", "cobbled_deepslate", "blackstone"].find((name) => exactCount(bot, name) > 0);
  if (!cobble || countAny(bot, COBBLE_RE) < ASCENT_PILLAR_COBBLE) return { rise: 0, message: "pillar needs 8 cobble" };
  const read = ascentRead(bot);
  const hasPick = inventoryPickUses(bot) > 0;
  const fx0 = Math.floor(feet.x), fy0 = Math.floor(feet.y), fz0 = Math.floor(feet.z);
  const dryStart = bot?.entity?.isInWater !== true && !isAscentFluid(read(fx0, fy0, fz0).name) && !isAscentFluid(read(fx0, fy0 + 1, fz0).name);
  const height = Math.min(ASCENT_PILLAR_MAX, pillarPlan(read, feet, ASCENT_PILLAR_MAX, { hasPick, allowWater: !dryStart }));
  if (height < ASCENT_PILLAR_MIN) {
    return { rise: 0, message: `pillar blocked above (${height} safe${hasPick ? "" : ", no pick"})` };
  }
  let rise = 0;
  let cleared = 0;
  let blockedByPick = false;
  for (let lift = 0; lift < height; lift += 1) {
    if (!within()) break;
    const at = posOf(bot?.entity?.position);
    if (!at) break;
    const fx = Math.floor(at.x);
    const fy = Math.floor(at.y);
    const fz = Math.floor(at.z);
    const headNow = read(fx, fy + 1, fz);
    if (Number(headNow.block?.skyLight) >= 15 && ascentClass(headNow.name) !== "hard") break;
    if (read(fx, fy + 1, fz).solid) break;
    const ceiling = read(fx, fy + 2, fz);
    if (ceiling.solid) {
      if (ascentClass(ceiling.name) !== "plain") break;
      if (!hasPick && ascentDigNeedsPick(ceiling.name)) { blockedByPick = true; break; }
      const dug = await digAscentCell(bot, ctx, { x: fx, y: fy + 2, z: fz }, guard, within);
      cleared += dug.dug || 0;
      if (!dug.ok) break;
    }
    if (!within()) break;
    guard();
    try {
      bot.setControlState?.("jump", true);
      await sleep(ASCENT_JUMP_MS);
    } finally {
      try { bot.setControlState?.("jump", false); } catch { /* controls may be absent in a mock */ }
    }
    const placed = await runAction(bot, ctx, { type: "place", item: cobble, x: fx, y: fy, z: fz, face: "top" });
    if (!placed?.ok && open(blockAt(bot, fx, fy, fz))) break;
    const after = posOf(bot?.entity?.position);
    if (!after || after.y < fy + 0.8) break;
    rise += 1;
  }
  if (rise > 0) return { rise, cleared, message: `pillar-up ${rise}m` };
  if (blockedByPick) return { rise: 0, cleared, message: "pillar-up refused: stone ceiling needs a pick" };
  return { rise, cleared, message: "pillar-up refused" };
}
async function swimUpOpenWater(bot, ctx, feet, guard, within) {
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
async function hopSideways(bot, ctx, feet, guard, within, dir, budget = null) {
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
function ascentHazardClass(name) {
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
function ascentBodyHazard(read, x, y, z, hasPick = true, opts = {}) {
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
function planAscentTunnel(read, start, dir, opts = {}) {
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
function ascentTrajectorySample(read, x, z) {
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
function ascentDrySkyColumn(read, x, z, fromY) {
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
function scanAscentDryEdge(read, start) {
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
function nearestAscentDryEdge(read, feet, state) {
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
function ascentDirToward(feet, edge) {
  if (!edge) return null;
  const dx = Number(edge.x) - Math.floor(feet.x);
  const dz = Number(edge.z) - Math.floor(feet.z);
  if (Math.abs(dx) >= Math.abs(dz) && dx !== 0) return dx > 0 ? 0 : 2;
  if (dz !== 0) return dz > 0 ? 1 : 3;
  return null;
}
function ascentTunnelBanned(state, x, z, dir) {
  const mem = ascentMemory(state);
  const now = Date.now();
  mem.tunnelBans = (mem.tunnelBans || []).filter((ban) => Number(ban?.until) > now);
  return mem.tunnelBans.some((ban) => Number(ban?.dir) === dir && Math.hypot(Number(ban.x) - x, Number(ban.z) - z) <= 6);
}
function noteAscentTunnelBan(state, x, z, dir) {
  if (!state || typeof state !== "object") return;
  const mem = ascentMemory(state);
  mem.tunnelBans = (mem.tunnelBans || []).filter((ban) => Number(ban?.until) > Date.now()).slice(-31);
  mem.tunnelBans.push({ x: Math.floor(x), z: Math.floor(z), dir: ((Number(dir) % 4) + 4) % 4, until: Date.now() + ASCENT_TUNNEL_BAN_MS });
}
function chooseAscentTunnel(read, start, state, opts = {}) {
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
function ascentColumnBackOpen(read, x, y, z, targetY) {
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
function ascentBodyOpen(read, x, y, z) {
  const foot = read(x, y, z);
  const head = read(x, y + 1, z);
  return AIR_RE.test(foot.name) && AIR_RE.test(head.name);
}
function ascentStepBackCandidates(read, feet, state, hasPick) {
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
async function runAscentTunnelStep(bot, ctx, guard, within, opts = {}) {
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : {};
  const tunnel = state._portalAscentTunnel;
  if (!tunnel || !Array.isArray(tunnel.cells)) return { moved: false, message: "no ascent tunnel" };
  const read = ascentRead(bot);
  const hasPick = opts.hasPick !== false;
  const budget = opts.budget || null;
  let moved = 0;
  let cleared = 0;
  let hazard = null;
  let budgetSpent = false;
  while (tunnel.index < tunnel.cells.length && within()) {
    const cell = tunnel.cells[tunnel.index];
    if (!within()) break;
    if (ascentAquiferBlocked(state, cell.x, cell.y, cell.z) || ascentAquiferBlocked(state, cell.x, cell.y + 1, cell.z)) { hazard = "banned"; break; }
    const bad = ascentBodyHazard(read, cell.x, cell.y, cell.z, hasPick);
    if (bad) { hazard = bad; break; }
    if (!spendGotoBudget(budget)) { budgetSpent = true; break; }
    let dugOk = true;
    for (const dy of [0, 1]) {
      const body = read(cell.x, cell.y + dy, cell.z);
      if (open(body.block)) continue;
      if (!hasPick && ascentDigNeedsPick(body.name)) { hazard = "pick"; dugOk = false; break; }
      const result = await digAscentCell(bot, ctx, { x: cell.x, y: cell.y + dy, z: cell.z }, guard, within);
      cleared += result.dug || 0;
      if (!result.ok) { hazard = "dig"; dugOk = false; break; }
    }
    if (!dugOk) break;
    const foot2 = read(cell.x, cell.y, cell.z);
    const head2 = read(cell.x, cell.y + 1, cell.z);
    if (!AIR_RE.test(foot2.name) || !AIR_RE.test(head2.name)) {
      hazard = "seep";
      for (const dy of [0, 1]) {
        const body = read(cell.x, cell.y + dy, cell.z);
        if (!isAscentFluid(body.name)) continue;
        await sealBreachCell(bot, ctx, { x: cell.x, y: cell.y + dy, z: cell.z }, guard, within);
      }
      break;
    }
    guard();
    const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS,
    }));
    const after = posOf(bot?.entity?.position);
    const reached = after && Math.abs(after.y - cell.y) <= 1.2 && Math.hypot(after.x - (cell.x + 0.5), after.z - (cell.z + 0.5)) <= 1.2;
    if (walked?.ok === false || !reached) { hazard = "move"; break; }
    moved += 1;
    tunnel.index += 1;
    noteAscentVisited(state, cell.x, cell.y, cell.z);
    noteConfirmedY(state, after);
  }
  if (hazard) {
    noteAscentTunnelBan(state, tunnel.x0, tunnel.z0, tunnel.dir);
    delete state._portalAscentTunnel;
    return {
      moved: moved > 0,
      escaped: moved,
      cleared,
      maneuver: moved > 0 ? "lateral-tunnel" : null,
      blockedBy: hazard,
      message: `ascent lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} stopped by ${hazard} after ${moved}m`,
    };
  }
  if (tunnel.index >= tunnel.cells.length) {
    const end = posOf(bot?.entity?.position) || { x: tunnel.x0, y: tunnel.y0, z: tunnel.z0 };
    delete state._portalAscentTunnel;
    delete state._portalAscentColumn;
    const mem = ascentMemory(state);
    mem.noProgress = 0;
    mem.exhausted = false;
    mem.blockedStreak = 0;
    mem.blockedAt = null;
    mem.planIndex = Math.max(0, ASCENT_PLAN_ORDER.indexOf("stair"));
    mem.plan = "stair";
    state._portalAscentRestart = { at: Date.now(), x: end.x, y: end.y, z: end.z };
    const nextDir = ascentDirToward(end, nearestAscentDryEdge(read, end, state));
    if (nextDir != null) state._portalAscentDir = nextDir;
    noteAscentLadder(state, end, nextDir != null ? nextDir : tunnel.dir);
    const at = `${Math.floor(end.x)},${Math.floor(end.y)},${Math.floor(end.z)}`;
    ctx.log?.(`[ascent] restart-shaft @${at} after lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} dist=${tunnel.planned}`);
    return {
      moved: true,
      escaped: moved,
      cleared,
      maneuver: "restart-shaft",
      message: `ascent restart-shaft @${at} after lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} dist=${tunnel.planned}`,
    };
  }
  return {
    moved: moved > 0,
    escaped: moved,
    cleared,
    maneuver: moved > 0 ? "lateral-tunnel" : null,
    budgetSpent,
    message: moved > 0
      ? `ascent lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} ${tunnel.index}/${tunnel.planned}`
      : `ascent lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} budget spent`,
  };
}
function ascentBlockersText(counts) {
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
async function ascentDeadEndEscape(bot, ctx, feet, guard, within, opts = {}) {
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : {};
  const read = ascentRead(bot);
  const hasPick = opts.hasPick !== false;
  const budget = opts.budget || null;
  const blockedBy = opts.blockedBy || null;
  if (state._portalAscentTunnel) return await runAscentTunnelStep(bot, ctx, guard, within, { hasPick, budget });
  await sealAscentBreachNear(bot, ctx, feet, guard, within);
  let last = "ascent dead-end";
  for (const candidate of ascentStepBackCandidates(read, feet, state, hasPick)) {
    if (!within()) return { moved: false, exhausted: false, blockedBy, message: "ascent step-back budget spent" };
    const tunnel = chooseAscentTunnel(read, { x: candidate.x + 0.5, y: candidate.y, z: candidate.z + 0.5 }, state, { dir: opts.dir, hasPick });
    if (!tunnel) continue;
    if (!spendGotoBudget(budget)) return { moved: false, exhausted: false, blockedBy, message: "ascent step-back goto budget spent" };
    guard();
    const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: candidate.x + 0.5, y: candidate.y, z: candidate.z + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS,
    }));
    const after = posOf(bot?.entity?.position);
    const reached = after && Math.abs(after.y - candidate.y) <= 1.2 && Math.hypot(after.x - (candidate.x + 0.5), after.z - (candidate.z + 0.5)) <= 1.2;
    if (walked?.ok === false || !reached) { last = "ascent step-back blocked"; continue; }
    noteAscentVisited(state, candidate.x, candidate.y, candidate.z);
    noteConfirmedY(state, after);
    const planned = tunnel.cells.length;
    state._portalAscentTunnel = {
      x0: candidate.x, y0: candidate.y, z0: candidate.z,
      dir: tunnel.dir, cells: tunnel.cells, index: 0, planned, phase: "lateral-tunnel", startedAt: Date.now(),
    };
    ctx.log?.(`[ascent] step-back ${candidate.dy}m to ${candidate.x},${candidate.y},${candidate.z}${blockedBy ? ` (blocked: ${blockedBy})` : ""}`);
    ctx.log?.(`[ascent] lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} dist=${planned} at ${candidate.x},${candidate.y},${candidate.z}`);
    const step = await runAscentTunnelStep(bot, ctx, guard, within, { hasPick, budget });
    if (step.moved) return { ...step, escaped: step.escaped || 0, cleared: step.cleared || 0, blockedBy: step.blockedBy || blockedBy, message: `ascent step-back ${candidate.dy}m to y=${candidate.y}; ${step.message}` };
    return {
      moved: true, escaped: 0, cleared: 0, maneuver: "step-back", blockedBy,
      message: `ascent step-back ${candidate.dy}m to y=${candidate.y}; lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} dist=${planned}`,
    };
  }
  const tunnel = chooseAscentTunnel(read, feet, state, { dir: opts.dir, hasPick, minLen: ASCENT_DIRECT_TUNNEL_MIN });
  if (!tunnel) {
    return {
      moved: false,
      exhausted: true,
      blockedBy: blockedBy || "no-dry-tunnel",
      message: `ascent dead-end: no dry step-back or safe tunnel${blockedBy ? ` (blocked: ${blockedBy})` : ""}`,
    };
  }
  state._portalAscentTunnel = {
    x0: Math.floor(feet.x), y0: Math.floor(feet.y), z0: Math.floor(feet.z),
    dir: tunnel.dir, cells: tunnel.cells, index: 0, planned: tunnel.cells.length, phase: "lateral-tunnel", startedAt: Date.now(),
  };
  ctx.log?.(`[ascent] lateral-tunnel dir=${ASCENT_DIR_NAMES[tunnel.dir]} dist=${tunnel.cells.length} at ${Math.floor(feet.x)},${Math.floor(feet.y)},${Math.floor(feet.z)}${blockedBy ? ` (blocked: ${blockedBy})` : ""}`);
  const step = await runAscentTunnelStep(bot, ctx, guard, within, { hasPick, budget });
  return {
    ...step,
    maneuver: step.maneuver || (step.moved ? "lateral-tunnel" : null),
    exhausted: step.moved ? false : step.budgetSpent !== true && !!step.blockedBy,
    blockedBy: step.blockedBy || blockedBy,
    message: step.message || last,
  };
}
// Walk one already-open cell toward the verified exit column. This never digs:
// the column plan owns the vertical cut, the staircase owns new terrain.
async function walkColumnBase(bot, ctx, feet, column, guard, within, budget = null) {
  if (!column) return { moved: 0, columnProgress: 0, message: "no exit column" };
  const bx = Math.floor(feet.x);
  const bz = Math.floor(feet.z);
  if (bx === column.x && bz === column.z) return { moved: 0, columnProgress: 0, atColumn: true, message: "on the exit column" };
  if (!within()) return { moved: 0, columnProgress: 0, message: "column approach budget spent" };
  const dx = column.x - bx;
  const dz = column.z - bz;
  const step = Math.abs(dx) >= Math.abs(dz) && dx !== 0 ? [Math.sign(dx), 0] : [0, Math.sign(dz)];
  if (!step[0] && !step[1]) return { moved: 0, columnProgress: 0, message: "no column step" };
  const nx = bx + step[0];
  const nz = bz + step[1];
  const read = ascentRead(bot);
  const foot = read(nx, feet.y, nz);
  const head = read(nx, feet.y + 1, nz);
  const floor = read(nx, feet.y - 1, nz);
  const ceiling = read(nx, feet.y + 2, nz);
  if (!foot.name || !head.name || !floor.name || !ceiling.name) return { moved: 0, columnProgress: 0, message: "column approach unloaded" };
  if (ascentAquiferBlocked(ctx.state, nx, feet.y, nz) || ascentAquiferBlocked(ctx.state, nx, feet.y + 1, nz)) return { moved: 0, columnProgress: 0, message: "column approach aquifer zone" };
  if (isAscentFluid(foot.name) || isAscentFluid(head.name)) return { moved: 0, columnProgress: 0, message: "column approach wet" };
  if (!floor.solid) return { moved: 0, columnProgress: 0, message: "column approach has no floor" };
  // m2j9: an approach cut under a gravel lid or a water pocket pulls the cap
  // into the newly opened 1x2. Refuse the cut; the step-back/tunnel owns it.
  if (isAscentFluid(ceiling.name) || ascentClass(ceiling.name) === "falling") {
    return { moved: 0, columnProgress: 0, message: "column approach ceiling hazard" };
  }
  // The planner picked this column; a rocky approach is a 1x2 cut, not a
  // reason to abandon the route. The cut runs through guardedDig (stone pick).
  if (foot.solid || head.solid) {
    if (inventoryPickUses(bot) <= 0) return { moved: 0, columnProgress: 0, message: "column approach needs a pick" };
    for (const [dy, b] of [[0, foot], [1, head]]) {
      if (!b.solid) continue;
      if (ascentClass(b.name) === "hard") return { moved: 0, columnProgress: 0, message: "column approach is hard rock" };
      const result = await digAscentCell(bot, ctx, { x: nx, y: feet.y + dy, z: nz }, guard, within);
      if (!result.ok) return { moved: 0, columnProgress: 0, message: "column approach cut blocked" };
    }
  }
  const signature = ascentInventorySignature(bot);
  const target = { x: nx, y: feet.y, z: nz };
  if (reverseEdgeBlocked(ctx.state, feet, target, signature)) return { moved: 0, columnProgress: 0, message: "column approach reverse edge" };
  if (!spendGotoBudget(budget)) return { moved: 0, columnProgress: 0, message: "column approach goto budget spent" };
  guard();
  const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, {
    type: "goto", x: nx + 0.5, y: feet.y, z: nz + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS,
  }));
  const after = posOf(bot?.entity?.position);
  const reached = after && Math.abs(after.y - feet.y) <= 1.2 && Math.hypot(after.x - (nx + 0.5), after.z - (nz + 0.5)) <= 1.2;
  if (walked?.ok === false || !reached) return { moved: 0, columnProgress: 0, message: "column approach blocked" };
  const before = Math.hypot(column.x - bx, column.z - bz);
  const remaining = Math.hypot(column.x - Math.floor(after.x), column.z - Math.floor(after.z));
  noteConfirmedY(ctx.state, after);
  noteAscentEdge(ctx.state, feet, after, signature);
  return {
    moved: 1,
    columnProgress: remaining < before ? 1 : 0,
    atColumn: Math.floor(after.x) === column.x && Math.floor(after.z) === column.z,
    message: `approached the exit column ${Math.round(remaining)}m`,
  };
}
async function ascentWaterCeilingEscape(bot, ctx, feet, guard, within, budget) {
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z);
  if (fy < WATER_CEILING_BAND[0] || fy > WATER_CEILING_BAND[1]) return null;
  const read = ascentRead(bot);
  const wetCell = (c) => !!c.name && (isAscentFluid(c.name) || ascentWaterlogged(c.block));
  if (!wetCell(read(fx, fy, fz)) && !wetCell(read(fx, fy + 1, fz)) && !ascentBotInWater(bot, read, feet)) return null;
  const state = ctx.state && typeof ctx.state === "object" ? ctx.state : {};
  const now = Date.now();
  const bans = state._portalWaterCeilingBans && typeof state._portalWaterCeilingBans === "object"
    ? state._portalWaterCeilingBans : (state._portalWaterCeilingBans = Object.create(null));
  const colKey = `${fx},${fz}`;
  bans[colKey] = now + WATER_CEILING_BAN_MS;
  const finish = (target, after, distM) => {
    noteAscentVisited(state, target.x, target.y, target.z);
    noteConfirmedY(state, after);
    const dx = target.x - fx, dz = target.z - fz;
    const dir = Math.abs(dx) >= Math.abs(dz) && dx !== 0 ? (dx > 0 ? 0 : 2) : (dz > 0 ? 1 : 3);
    state._portalAscentDir = dir;
    delete state._portalAscentColumn;
    delete state._portalAscentTunnel;
    noteAscentLadder(state, after, dir);
    ctx.log?.(`[ascent] water-ceiling dry exit ${target.x},${target.y},${target.z} from flooded ${colKey} (${distM}m) — column banned`);
    return { moved: true, escaped: distM, cleared: 0, dir, message: `ascent water-ceiling dry exit to ${target.x},${target.y},${target.z} (${distM}m)` };
  };
  const mem = state._portalAscentMemory && typeof state._portalAscentMemory === "object" ? state._portalAscentMemory : {};
  if (mem.blockedAt && (Math.hypot(feet.x - Number(mem.blockedAt.x), feet.z - Number(mem.blockedAt.z)) >= ASCENT_BLOCKED_RADIUS || Math.abs(feet.y - Number(mem.blockedAt.y)) >= ASCENT_BLOCKED_RADIUS)) { mem.blockedStreak = 0; mem.blockedAt = null; }
  if (Number(mem.blockedStreak) >= 2) {
    let local = null;
    for (const dy of [0, 1, -1]) {
      for (const [dx, dz] of ASCENT_DIRS) {
        const x = fx + dx, z = fz + dz, y = fy + dy;
        if (Number(bans[`${x},${z}`]) > now) continue;
        if (ascentDryStandCell(bot, read, x, y, z)) { local = { x, y, z }; break; }
      }
      if (local) break;
    }
    if (!local || !within()) return { moved: false, exhausted: true, message: local ? `water-ceiling local shore ${local.x},${local.y},${local.z} ready — budget spent; column ${colKey} banned` : `water-ceiling dead-end: column ${colKey} banned, no adjacent dry shore` };
    guard();
    let stepped = false;
    try {
      stepped = await controlStepToCell(bot, local, {
        timeoutMs: 1400,
        shouldAbort: () => { try { guard(); } catch { return true; } return !within(); },
      });
    } catch { stepped = false; }
    guard();
    const after = posOf(bot?.entity?.position);
    const landed = !!after && stepped === true && Math.floor(after.x) === local.x && Math.floor(after.z) === local.z
      && ascentDryStandCell(bot, read, Math.floor(after.x), Math.floor(after.y), Math.floor(after.z)) && !ascentBotInWater(bot, read, after);
    if (!landed) { bans[`${local.x},${local.z}`] = now + WATER_CEILING_BAN_MS; return { moved: false, exhausted: true, message: `water-ceiling local shore ${local.x},${local.y},${local.z} blocked; column ${colKey} banned` }; }
    return finish(local, after, 1);
  }
  const target = waterlineExitHop(bot, feet, { banned: (x, z) => Number(bans[`${x},${z}`]) > now });
  if (!target) return { moved: false, exhausted: true, message: `water-ceiling dead-end: column ${colKey} banned, no dry shore stand in reach` };
  if (!within() || !spendGotoBudget(budget)) return { moved: false, message: `water-ceiling dry shore ${target.x},${target.y},${target.z} ready — budget spent; column ${colKey} banned` };
  guard();
  const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, {
    type: "goto", x: target.x + 0.5, y: target.y, z: target.z + 0.5, range: 0.9, timeoutMs: ASCENT_MOVE_MS,
  }));
  const after = posOf(bot?.entity?.position);
  const reached = after && Math.abs(after.y - target.y) <= 1.3 && Math.hypot(after.x - target.x - 0.5, after.z - target.z - 0.5) <= 1.3;
  const landed = reached && Math.floor(after.x) === target.x && Math.floor(after.z) === target.z
    && ascentDryStandCell(bot, read, Math.floor(after.x), Math.floor(after.y), Math.floor(after.z)) && !ascentBotInWater(bot, read, after);
  if (walked?.ok === false || !landed) { bans[`${target.x},${target.z}`] = now + WATER_CEILING_BAN_MS; return { moved: false, exhausted: true, message: `water-ceiling dry shore ${target.x},${target.y},${target.z} blocked; column ${colKey} banned` }; }
  const distM = Math.max(1, Math.round(target.dist || Math.hypot(target.x - fx, target.z - fz)));
  return finish(target, after, distM);
}
export async function ascendToSurface(bot, ctx, maxSteps = ASCENT_BATCH, opts = {}) {
  const t0 = Date.now();
  const start = posOf(bot?.entity?.position);
  if (!start) return { ok: false, rise: 0, escaped: 0, moved: false, message: "no position" };
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  const guard = () => ctx.control?.assertOwner?.(ctx.token);
  const within = () => Date.now() - t0 <= ASCENT_BUDGET_MS;
  const read = ascentRead(bot);
  const mem = ascentMemory(ctx.state);
  // m2j4: the underground seekLavaStep branch passes its two-goto budget here.
  // Without it the recorded trail walked up to six pathfinder calls per beat.
  // Only the trail walk shares it: the staircase/escape geometry keeps its own
  // bounded batch, which existing ascent tests depend on.
  const gotoBudget = opts?.gotoBudget || null;
  noteConfirmedY(ctx.state, start);
  if (skyExit(bot, start)) {
    resetAscentGuard(mem, start.y, true);
    noteSurfaceAnchor(ctx.state, start);
    return { ok: true, rise: 0, escaped: 0, cleared: 0, trailProgress: 0, columnProgress: 0, moved: false, message: `surface y=${Math.floor(start.y)}` };
  }
  let trailProgress = 0;
  let columnProgress = 0;
  let cleared = 0;
  if (mem.plan === "trail" && !mem.trailAbandoned) {
    const idx = nearestTrailIndex(trailPoints(ctx.state), start);
    const seen = mem.trailSeen;
    if (mem.trailAnchorY == null) mem.trailAnchorY = start.y;
    if (start.y >= mem.trailAnchorY + 2) { mem.trailAnchorY = start.y; mem.trailRollbacks = 0; mem.trailLastIndex = null; seen.length = 0; }
    const prevIdx = mem.trailLastIndex;
    const repeat = idx >= 0 && seen.includes(idx);
    const rollback = (prevIdx != null && idx >= 0 && idx >= prevIdx) || repeat;
    if (rollback) mem.trailRollbacks += 1;
    if (idx >= 0 && !seen.includes(idx)) { seen.push(idx); if (seen.length > 12) seen.shift(); }
    if (repeat || mem.trailRollbacks >= 2) {
      // Monotonic guard: an oscillating trail (e.g. 86 <-> 85 at one y) is dead.
      mem.trailAbandoned = true;
      if (mem.planIndex < 2) { mem.planIndex = 2; mem.plan = "stair"; }
      mem.noProgress = 0; mem.blockedStreak = 0; mem.blockedAt = null;
    } else {
      const trail = await walkTrailBackward(bot, ctx, start, guard, within, 6, gotoBudget);
      trailProgress += trail.moved;
      if (trail.moved > 0 && prevIdx != null && idx >= 0 && idx < prevIdx) mem.trailRollbacks = 0;
      mem.trailLastIndex = idx;
      if (trail.moved > 0) {
        const at = posOf(bot?.entity?.position) || start;
        // m2b7: a multi-step trail that gains no height is a flat mine loop.
        // Abandon it for a dry 1x2 stair instead of crawling the old tunnel.
        if ((trail.moved >= 2 || trail.flatStalled) && Math.floor(at.y) <= Math.floor(start.y)) {
          mem.trailAbandoned = true;
          if (mem.planIndex < 2) { mem.planIndex = 2; mem.plan = "stair"; }
          mem.noProgress = 0; mem.blockedStreak = 0; mem.blockedAt = null;
          trailProgress = 0;
        } else {
          mem.noProgress = 0;
          return { ok: true, rise: 0, escaped: 0, cleared: 0, trailProgress, columnProgress: 0, returnPathIndex: trail.index, moved: true, plan: mem.plan, exhausted: false, message: `returned ${trail.moved} trail steps to index ${trail.index} at y=${Math.floor(at.y)}` };
        }
      }
    }
  }
  const trajectory = chooseAscentTrajectoryDir(read, start, ctx.state?._lastSurfaceAnchor);
  const ladderResume = !!(mem.ladderTop && start.y < Number(mem.ladderTop.y) - 0.5);
  let column = ctx.state?._portalAscentColumn;
  if (ladderResume) {
    column = { x: mem.ladderTop.x, y: Math.floor(start.y), z: mem.ladderTop.z };
    if (ctx.state) {
      ctx.state._portalAscentColumn = column;
      mem.targetColumn = `${column.x},${column.y},${column.z}`;
    }
  } else if (!column || Math.hypot(column.x - start.x, column.z - start.z) > 24) {
    column = surfaceColumnPlan(read, start, { radius: 8 });
    if (ctx.state) {
      ctx.state._portalAscentColumn = column;
      mem.targetColumn = column ? `${column.x},${column.y},${column.z}` : null;
    }
  }
  let dir = Math.max(0, Number(ctx.state?._portalAscentDir) || 0);
  // m2j11: an interrupted dry ladder resumes its own heading/top; a fresh
  // ascent scores the whole 8..40m trajectory instead of one point.
  if (mem.ladderDir != null && (ladderResume || (mem.ladderTop && Math.abs(Number(mem.ladderTop.y) - start.y) <= 1))) {
    dir = mem.ladderDir;
  } else if (trajectory && (trajectory.dry > 0 || trajectory.wet > 0)) {
    dir = trajectory.dir;
  } else if (column) {
    // Bias the staircase toward the verified dry exit column instead of digging
    // blindly into the nearest ceiling.
    const dx = Number(column.x) - Math.floor(start.x);
    const dz = Number(column.z) - Math.floor(start.z);
    if (Math.abs(dx) >= Math.abs(dz) && dx !== 0) dir = dx > 0 ? 0 : 2;
    else if (dz !== 0) dir = dz > 0 ? 1 : 3;
  }
  let rise = 0;
  let escaped = 0;
  let last = "stair blocked";
  let hasPick = inventoryPickUses(bot) > 0;
  let usedEscape = false;
  let usedPillar = false;
  let usedWater = false;
  let widened = false;
  let hopped = false;
  let maneuversExhausted = false, waterExitBlocked = false;
  let blockedBy = null;
  for (let step = 0; step < maxSteps && within(); step += 1) {
    guard();
    hasPick = inventoryPickUses(bot) > 0;
    const feet = posOf(bot?.entity?.position);
    if (!feet) break;
    if (skyExit(bot, feet)) {
      resetAscentGuard(mem, feet.y, true);
      noteSurfaceAnchor(ctx.state, feet);
      if (ctx.state) ctx.state._portalAscentDir = dir % 4;
      return { ok: true, rise, escaped, cleared, trailProgress, columnProgress, moved: true, plan: mem.plan, exhausted: false, message: `surface y=${Math.floor(feet.y)}` };
    }
    // m2j9: a pending lateral tunnel owns the beat. Resume it before any new
    // staircase work so the capped column is never re-entered.
    if (ctx.state?._portalAscentTunnel) {
      const tunnel = await runAscentTunnelStep(bot, ctx, guard, within, { hasPick, budget: gotoBudget });
      escaped += tunnel.escaped || 0;
      cleared += tunnel.cleared || 0;
      last = tunnel.message || last;
      if (tunnel.moved) continue;
      if (tunnel.budgetSpent) break;
    }
    const wetExit = await ascentWaterCeilingEscape(bot, ctx, feet, guard, within, gotoBudget);
    if (wetExit) {
      if (!wetExit.moved) { last = wetExit.message; blockedBy = "water"; maneuversExhausted = true; waterExitBlocked = true; break; }
      escaped += wetExit.escaped || 0;
      cleared += wetExit.cleared || 0;
      last = wetExit.message;
      if (wetExit.dir != null) dir = wetExit.dir;
      if (ctx.state) ctx.state._portalAscentDir = dir % 4;
      continue;
    }
    if (ctx.state && !ctx.state._portalAscentDryBypass?.active && !ascentBotInWater(bot, read, feet)) {
      const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z);
      const exhaustKey = ascentVisitedKey(fx, fy, fz);
      if (ctx.state._portalAscentDryBypassExhaustedKey !== exhaustKey) delete ctx.state._portalAscentDryBypassExhaustedKey;
      const footNow = read(fx, fy, fz), headNow = read(fx, fy + 1, fz), floorNow = read(fx, fy - 1, fz);
      const dryStart = fy >= WATER_CEILING_BAND[0] - 5 && [footNow, headNow, floorNow].every((c) => !!c.name && !isAscentFluid(c.name) && !ascentWaterlogged(c.block)) && !footNow.solid && !headNow.solid && floorNow.solid;
      if (dryStart && ascentWaterRoofAhead(read, fx, fy, fz) && ctx.state._portalAscentDryBypassExhaustedKey !== exhaustKey) {
        ctx.state._portalAscentDryBypass = { active: true, dir: ((dir % 4) + 4) % 4, bans: {}, key: ascentVisitedKey(fx, fy, fz) };
        ctx.log?.(`[ascent] dry bypass armed before water ceiling at y=${fy}`);
      }
    }
    // m2b22: when the stair/water ceiling hits "no lateral retreat", keep the
    // dry 1x2 bypass (or bounded dry step-down) active until the column above
    // is dry again; never park on the empty hop branch for dozens of beats.
    if (ctx.state?._portalAscentDryBypass?.active) {
      if (ascentBotInWater(bot, read, feet)) { last = "ascent dry bypass refused from water"; blockedBy = "water"; maneuversExhausted = true; waterExitBlocked = true; break; }
      const dry = await ascentDryBypass(bot, ctx, feet, guard, within, { hasPick, budget: gotoBudget });
      escaped += dry.escaped || 0;
      cleared += dry.cleared || 0;
      last = dry.message || last;
      if (dry.moved) continue;
      blockedBy = dry.blockedBy || blockedBy;
      maneuversExhausted = true;
      if (dry.budgetSpent) last = "ascent goto budget spent";
      break;
    }
    // Two blocked beats inside the same 4m cell escalate without another stair
    // attempt: the tunnel must take a new orthogonal course.
    const escalated = mem.blockedStreak >= 2;
    const blockers = { water: 0, lava: 0, gravity: 0, void: 0, banned: 0, dig: 0, pick: 0, move: 0 };
    const block = (kind) => { blockers[kind] = (blockers[kind] || 0) + 1; };
    const bx = Math.floor(feet.x);
    const bz = Math.floor(feet.z);
    const signature = ascentInventorySignature(bot);
    let moved = false;
    for (let turn = 0; turn < 4 && !moved && !escalated && within(); turn += 1) {
      const [dx, dz] = ASCENT_DIRS[dir % 4];
      const cx = bx + dx;
      const cz = bz + dz;
      const cell = (dy) => read(cx, feet.y + dy, cz);
      const foot = cell(1);
      const head = cell(2);
      const above = cell(3);
      const turnAway = () => { dir += 1; };
      if (!foot.name || !head.name || !above.name || !cell(0).name) { block("void"); turnAway(); continue; }
      if (floodedFaceAt(ctx.state, bx, feet.y, bz, dir)) { block("banned"); turnAway(); continue; }
      // A dry face can still be the last wall in front of a side aquifer:
      // breaking it floods the whole 1x2 stair, so refuse the direction and
      // remember it for the next beat instead of re-opening the same pocket.
      if (ascentLateralFluid(read, cx, feet.y + 1, cz, { x: bx, z: bz })) {
        noteFloodedFace(ctx.state, bx, feet.y, bz, dir);
        last = "lateral aquifer behind the stair face";
        block("water");
        turnAway();
        continue;
      }
      // The jump-up node also needs the cell above the CURRENT head open
      // (movements.js jump-up branch). Clearing only the destination column
      // left a stone lid over the bot and the stair move never resolved.
      const currentAbove = read(bx, feet.y + 2, bz);
      if (!open(currentAbove.block)) {
        if (ascentClass(currentAbove.name) === "hard" || isAscentFluid(currentAbove.name)) {
          last = "current head ceiling blocked";
          block(isAscentFluid(currentAbove.name) ? (/lava/.test(currentAbove.name) ? "lava" : "water") : "banned");
          turnAway();
          continue;
        }
        if (ascentClass(currentAbove.name) === "falling") {
          last = "current head ceiling is falling";
          block("gravity");
          turnAway();
          continue;
        }
        if (!hasPick && ascentDigNeedsPick(currentAbove.name)) {
          last = "current head ceiling needs a pick";
          block("pick");
          turnAway();
          continue;
        }
        const lid = await digAscentCell(bot, ctx, { x: bx, y: feet.y + 2, z: bz }, guard, within);
        cleared += lid.dug || 0;
        if (!lid.ok) {
          last = "current head ceiling dig failed";
          block("dig");
          mem.trailAbandoned = true;
          if (mem.planIndex < 2) { mem.planIndex = 2; mem.plan = "stair"; }
          dir = (dir + 1) % 4;
          break;
        }
      }
      const hardCell = [foot, head, above, cell(0)].some((b) => ascentClass(b.name) === "hard");
      if (hardCell) {
        const fluid = [foot, head, above, cell(0)].find((b) => isAscentFluid(b.name));
        block(fluid ? (/lava/.test(fluid.name) ? "lava" : "water") : "banned");
        turnAway();
        continue;
      }
      if (ascentClass(above.name) === "falling" || [4, 5, 6].some((dy) => ascentClass(cell(dy).name) === "falling")) { block("gravity"); turnAway(); continue; }
      // A pickless bot never spends the 4s budget on a stone face. Dirt,
      // sand and gravel still count as progress; stone requires retreating to
      // an open cave or a water route.
      if (!hasPick && (ascentDigNeedsPick(foot.name) || ascentDigNeedsPick(head.name))) {
        last = "stair face needs a pick";
        block("pick");
        turnAway();
        continue;
      }
      // Gravel/sand collapses into the freshly opened 1x2 face; dig it with a
      // pause long enough for the column to settle, then re-read the face.
      if (ascentClass(foot.name) === "falling" || ascentClass(head.name) === "falling") {
        let fallingDug = true;
        for (const [dy, b] of [[1, foot], [2, head]]) {
          if (ascentClass(b.name) !== "falling") continue;
          const result = await digAscentCell(bot, ctx, { x: cx, y: feet.y + dy, z: cz }, guard, within);
          cleared += result.dug || 0;
          if (!result.ok) { fallingDug = false; break; }
        }
        if (!fallingDug) { block("gravity"); turnAway(); continue; }
        await sleep(ASCENT_FALL_PAUSE_MS);
        const foot2 = cell(1);
        const head2 = cell(2);
        if (ascentClass(foot2.name) !== "plain" || ascentClass(head2.name) !== "plain") { block("gravity"); turnAway(); continue; }
      }
      let opened = true;
      // Clear the full 1x2 passage plus the third cell above the current head:
      // mineflayer-pathfinder refuses a stair step unless that ceiling cell is
      // open, and leaving it produced "stair move failed" loops.
      for (const dy of [3, 2, 1]) {
        if (!within()) { opened = false; break; }
        const b = cell(dy);
        if (open(b.block)) continue;
        if (ascentClass(b.name) === "hard") { block("banned"); opened = false; break; }
        if (!hasPick && ascentDigNeedsPick(b.name)) { opened = false; last = "stair face needs a pick"; block("pick"); break; }
        const result = await digAscentCell(bot, ctx, { x: cx, y: feet.y + dy, z: cz }, guard, within);
        cleared += result.dug || 0;
        if (!result.ok) { block("dig"); opened = false; break; }
      }
      if (!opened) { turnAway(); continue; }
      const breached = ascentClass(cell(1).name) === "hard" || ascentClass(cell(2).name) === "hard";
      if (breached) {
        noteFloodedFace(ctx.state, bx, feet.y, bz, dir);
        await sealBreachCell(bot, ctx, { x: cx, y: feet.y + 2, z: cz }, guard, within);
        if (ascentClass(cell(1).name) === "hard") {
          await sealBreachCell(bot, ctx, { x: cx, y: feet.y + 1, z: cz }, guard, within);
        }
        last = "opened a lateral water pocket — sealed and turned away";
        block("water");
        turnAway();
        continue;
      }
      const floor = cell(0);
      const under = cell(-1);
      if (open(floor.block)) {
        const item = scaffold || (countAny(bot, COBBLE_RE) > 0 ? "cobblestone" : null);
        if (!item || open(under.block) || FLUID_RE.test(under.name)) { block("void"); turnAway(); continue; }
        if (!within()) break;
        guard();
        const placed = await runAction(bot, ctx, { type: "place", item, x: cx, y: feet.y, z: cz, face: "top" });
        if (!placed?.ok && open(blockAt(bot, cx, feet.y, cz))) { block("void"); turnAway(); continue; }
      }
      if (!within()) break;
      const target = { x: cx, y: feet.y + 1, z: cz };
      if (reverseEdgeBlocked(ctx.state, feet, target, signature)) {
        last = "reverse A->B->A edge blocked";
        block("banned");
        turnAway();
        continue;
      }
      guard();
      // m2j5: a ready staircase climbs at most two pathfinder steps per beat;
      // the remaining rise continues on the next beat with the same plan.
      if (!spendGotoBudget(gotoBudget)) {
        last = "ascent goto budget spent";
        break;
      }
      const walked = await withoutPathDigging(bot, () => runAction(bot, ctx, {
        type: "goto", x: cx + 0.5, y: feet.y + 1, z: cz + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS,
      }));
      const after = posOf(bot?.entity?.position);
      const reached =
        after &&
        after.y >= feet.y + 0.8 &&
        Math.hypot(after.x - (cx + 0.5), after.z - (cz + 0.5)) <= 1.2;
      if (walked?.ok === false || !reached) { last = walked?.message || "stair move failed"; block("move"); turnAway(); continue; }
      rise += 1;
      noteConfirmedY(ctx.state, after);
      resetAscentGuard(mem, after?.y);
      // m2j9: the cells the staircase really walked are the step-back trail.
      noteAscentVisited(ctx.state, cx, feet.y + 1, cz);
      noteAscentLadder(ctx.state, after, dir);
      noteAscentEdge(ctx.state, feet, after, signature);
      moved = true;
    }
    if (moved) { mem.stuckDigCount = 0; mem.stuckDigY = null; continue; }
    if ((blockers.dig || 0) > 0) {
      const yNow = Math.floor(feet.y);
      mem.stuckDigCount = mem.stuckDigY === yNow ? mem.stuckDigCount + 1 : 1;
      mem.stuckDigY = yNow;
    }
    if ((blockers.dig || 0) >= 2 || mem.stuckDigCount >= 2) {
      mem.trailAbandoned = true;
      if (mem.planIndex < 2) { mem.planIndex = 2; mem.plan = "stair"; }
      dir = (dir + 1) % 4;
      mem.stuckDigCount = 0;
      if (ctx.state) ctx.state._portalAscentDir = dir % 4;
    }
    if (!escalated && Object.values(blockers).some((value) => value > 0)) blockedBy = ascentBlockersText(blockers);
    // The recovery ladder owns more pathfinder calls: once the shared budget is
    // spent, the beat ends with the progress made instead of opening a third
    // goto from an escape/pillar/hop branch.
    if (gotoBudget && Number(gotoBudget.count ?? gotoBudget.used ?? 0) >= gotoBudget.max) {
      last = "ascent goto budget spent";
      break;
    }
    const toolRecovery = ctx.state?._portalToolRecovery;
    if (toolRecovery) {
      delete ctx.state._portalToolRecovery;
      return {
        ok: false,
        rise,
        escaped,
        cleared,
        trailProgress,
        columnProgress,
        recovery: toolRecovery,
        moved: false,
        plan: mem.plan,
        exhausted: false,
        message: toolRecovery.message || "tool recovery owns the ascent",
      };
    }
    // m2j9: before the legacy ladder parks on "no lateral retreat", step back
    // 2-6 blocks down the dug shaft and cut a guarded 1x2 tunnel toward the
    // loaded dry edge. This is the only branch allowed to spend the second
    // goto of the beat after a capped stair.
    const deadEnd = await ascentDeadEndEscape(bot, ctx, feet, guard, within, {
      dir, hasPick, budget: gotoBudget, blockedBy,
    });
    escaped += deadEnd.escaped || 0;
    cleared += deadEnd.cleared || 0;
    last = deadEnd.message || last;
    if (deadEnd.moved) continue;
    if (deadEnd.exhausted) maneuversExhausted = true;
    if (column) {
      if (Math.floor(feet.x) === column.x && Math.floor(feet.z) === column.z) {
        const pillar = await pillarUp(bot, ctx, feet, guard, within);
        cleared += pillar.cleared || 0;
        last = pillar.message || last;
        if (pillar.rise > 0) {
          rise += pillar.rise;
          columnProgress += pillar.rise;
          continue;
        }
      } else {
        const columnStep = await walkColumnBase(bot, ctx, feet, column, guard, within, gotoBudget);
        last = columnStep.message || last;
        if (columnStep.moved > 0) {
          columnProgress += columnStep.columnProgress || 0;
          continue;
        }
      }
    }
    if (!usedEscape) {
      usedEscape = true;
      const escape = await escapeHorizontally(bot, ctx, feet, guard, within, dir, { hasPick, budget: gotoBudget });
      last = escape.message;
      cleared += escape.cleared || 0;
      if (escape.moved > 0) { escaped += escape.moved; continue; }
    }
    if (!usedPillar) {
      usedPillar = true;
      const pillar = await pillarUp(bot, ctx, feet, guard, within);
      last = pillar.message || last;
      cleared += pillar.cleared || 0;
      if (pillar.rise > 0) { rise += pillar.rise; continue; }
    }
    if (!usedWater) {
      usedWater = true;
      const swim = await swimUpOpenWater(bot, ctx, feet, guard, within);
      last = swim.message || last;
      if (swim.rise > 0) { rise += swim.rise; continue; }
    }
    if (!widened) {
      widened = true;
      clearAscentVisitedNear(ctx.state, feet.x, feet.y, feet.z, 3);
      const escape = await escapeHorizontally(bot, ctx, feet, guard, within, dir, {
        hasPick,
        minLen: ASCENT_ESCAPE_RETRY_MIN,
        maxLen: ASCENT_ESCAPE_MAX,
        budget: gotoBudget,
      });
      last = escape.message || last;
      cleared += escape.cleared || 0;
      dir += 2;
      if (escape.moved > 0) { escaped += escape.moved; continue; }
      continue;
    }
    if (!hopped) {
      hopped = true;
      const hop = await hopSideways(bot, ctx, feet, guard, within, dir, gotoBudget);
      last = hop.message || last;
      if (hop.moved > 0) { escaped += hop.moved; continue; }
    }
    const dry = await ascentDryBypass(bot, ctx, feet, guard, within, { hasPick, budget: gotoBudget });
    escaped += dry.escaped || 0;
    cleared += dry.cleared || 0;
    last = dry.message || last;
    if (dry.moved) continue;
    if (dry.blockedBy) blockedBy = dry.blockedBy;
    break;
  }
  if (ctx.state) ctx.state._portalAscentDir = dir % 4;
  const end = posOf(bot?.entity?.position) || start;
  const y = Math.floor(end.y);
  const progressed = rise > 0 || escaped > 0 || trailProgress > 0 || columnProgress > 0 || cleared > 0;
  if (progressed) {
    mem.noProgress = 0;
    mem.exhausted = false;
    mem.blockedStreak = 0;
    mem.blockedAt = null;
  } else {
    mem.noProgress += 1;
    // m2j9: two blocked beats inside the same 4m cell force the next beat into
    // the lateral tunnel instead of repeating the same stair face.
    const near = mem.blockedAt
      && Math.hypot(end.x - Number(mem.blockedAt.x), end.z - Number(mem.blockedAt.z)) < ASCENT_BLOCKED_RADIUS
      && Math.abs(end.y - Number(mem.blockedAt.y)) < ASCENT_BLOCKED_RADIUS;
    mem.blockedStreak = near ? mem.blockedStreak + 1 : 1;
    mem.blockedAt = { x: end.x, y: end.y, z: end.z, at: Date.now() };
    // Two stalled beats mean the current plan is wrong (blind stair, wrong
    // column, blocked trail). Switch plan; only an exhausted plan list is a
    // hard stop — never a fake "acted".
    if (waterExitBlocked) mem.exhausted = true;
    if (mem.noProgress >= 2 && !mem.exhausted) {
      advanceAscentPlan(ctx.state);
      last = `${last}; switching ascent plan to ${mem.plan}`;
    }
  }
  const blockerNote = !progressed && blockedBy ? ` (blocked: ${blockedBy})` : "";
  const message = rise > 0
    ? `climbed ${rise}m to y=${y}`
    : columnProgress > 0
      ? `exit column progress ${columnProgress} at y=${y}`
      : trailProgress > 0
        ? `trail return progress ${trailProgress} at y=${y}`
        : escaped > 0
          ? `escaped ${escaped}m horizontally at y=${y}`
          : `${last}${blockerNote}`;
  return {
    ok: progressed,
    rise,
    escaped,
    cleared,
    trailProgress,
    columnProgress,
    moved: progressed,
    plan: mem.plan,
    exhausted: mem.exhausted,
    maneuversExhausted: !progressed && (maneuversExhausted || waterExitBlocked),
    escalated: !progressed && !waterExitBlocked && mem.blockedStreak >= 2,
    blockedBy: progressed ? null : blockedBy,
    message,
  };
}
function plankSource(bot) {
  const pools = {};
  for (const it of inventoryItems(bot)) {
    const name = normalizeName(it.name);
    const n = Number(it.count) || 0;
    if (PLANK_RE.test(name)) pools[name] = (pools[name] || 0) + n;
    else if (LOG_RE.test(name)) {
      const planks = `${name.replace(LOG_RE, "")}_planks`;
      pools[planks] = (pools[planks] || 0) + n * 4;
    }
  }
  return Object.entries(pools).sort((a, b) => b[1] - a[1])[0] || null;
}
// Nether entry with no bench strands every nugget→ingot and golden_helmet craft.
async function ensureNetherCraftingTable(bot, ctx) {
  if (exactCount(bot, "crafting_table") > 0) return null;
  const source = plankSource(bot);
  if (!source) return null;
  const [plankName, available] = source;
  if (available < 4) return null;
  const have = exactCount(bot, plankName);
  if (have < 4) {
    const planks = await runAction(bot, ctx, { type: "craft", item: plankName, count: 4 - have });
    if (!planks?.ok && exactCount(bot, plankName) < 4) return null;
  }
  if (exactCount(bot, plankName) < 4) return null;
  const table = await runAction(bot, ctx, { type: "craft", item: "crafting_table", count: 1 });
  return table?.ok ? "crafted crafting_table for the nether" : null;
}
async function enterAfterLight(bot, ctx, lit, reason) {
  const p = posOf(lit);
  if (p) {
    try {
      siteRecord(bot, ctx.state, "portal", p, { dim: "overworld" });
    } catch {
      /* memory is best-effort */
    }
  }
  const pick = await ensurePortalPickaxe(bot, ctx, {
    onSurface: skyExit(bot, posOf(bot?.entity?.position)),
    require: true,
  });
  if (pick) return pick;
  const tableNote = await ensureNetherCraftingTable(bot, ctx);
  const entered = await enterLitPortal(bot, ctx);
  if (entered.ok) {
    clearNightWork(ctx);
    return done(`entered the_nether${tableNote ? `; ${tableNote}` : ""}`, { phase: "portal", milestone: "PORTAL", reason });
  }
  if (entered.reason === "supply-shortage") {
    return blocked(`portal lit but entry refused: ${entered.message || "supply shortage"}`, {
      phase: "portal",
      reason: "portal-entry-supply",
    });
  }
  return waiting(`portal lit; entry pending: ${entered.message || "still overworld"}`, { phase: "portal", reason });
}
function activeMold(state) {
  return state?._lavaMold && typeof state._lavaMold === "object" ? state._lavaMold : null;
}
// Value snapshot: the cast mutates state._lavaMold in place, so holding the
// live reference made every real i: 0 -> 4 beat look like "no progress".
// The frame geometry (ox/oy/oz/ax/az/front/k/px/pz and any future field)
// must survive too: moldPortalInsideFrame reads the snapshot's ox/oy/oz, and
// without them a portal lit inside this very frame read as unverified.
export function moldSnapshot(mold) {
  if (!mold || typeof mold !== "object") return null;
  const wet = Array.isArray(mold.wet) ? mold.wet.length : Number(mold.wet);
  const pit = Array.isArray(mold.pit) ? mold.pit.length : Number(mold.pit);
  return {
    ...mold,
    i: Number(mold.i) || 0,
    tries: Number(mold.tries) || 0,
    wet: Number.isFinite(wet) ? wet : 0,
    pit: Number.isFinite(pit) ? pit : 0,
  };
}
async function runLavaMold(bot, ctx, pool, { active = false, gotoBudget = null } = {}) {
  const me = posOf(bot?.entity?.position);
  if (!me) return blocked("no position for lava casting", { reason: "no-position" });
  const pick = await ensurePortalPickaxe(bot, ctx, { onSurface: skyExit(bot, me), minUses: 1 });
  if (pick) return pick;
  // Surface first: a pool seen through rock is not a reachable casting site.
  // An ACTIVE mold is already poured at its chosen shore — even under a
  // canopy (skyLight < 15) it keeps the shape instead of re-running the
  // surface-for-lava-cast ascent forever.
  if (!active && !activeSpeedrunCast(ctx.state) && needsSurfaceAscent(bot, me)) {
    holdNightWork(ctx);
    if (!ascentOwnsWorkingPick(ctx.state, bot)) {
      const stone = absorbCraftPickaxeFailure(await ensureStonePickaxeSupply(bot, ctx, STONE_PICK_ASCENT_USES), bot);
      if (stone) return stone;
    }
    const up = await ascendToSurface(bot, ctx, ASCENT_BATCH, { gotoBudget });
    if (up.recovery) return up.recovery;
    const afterPos = posOf(bot?.entity?.position);
    const after = Math.floor(afterPos?.y ?? me.y);
    if (/^surface/.test(up.message)) {
      return acted(`surfaced for lava cast y=${Math.floor(me.y)}->${after}: ${up.message}`, { reason: "surface-for-lava-cast" });
    }
    if (!ascendProgressed(up)) {
      if (inventoryPickUses(bot) <= 0 && !stonePickCraftMaterials(bot)) {
        return waiting(`no pick and no wood/cobble — holding the open route at y=${Math.floor(me.y)}: ${up.message}`, {
          reason: "surface-ascent-tool-shortage",
        });
      }
      return blocked(`surface ascent exhausted at y=${Math.floor(me.y)}: ${up.message}`, {
        reason: "surface-ascent-blocked",
        ascentExhausted: up.maneuversExhausted === true,
        ascentEscalated: up.escalated === true,
        ascentBlockedBy: up.blockedBy || null,
        ascentManeuver: up.maneuver || null,
      });
    }
    return acted(`surfacing for lava cast y=${Math.floor(me.y)}->${after}: ${up.message}`, { reason: "surface-for-lava-cast" });
  }
  holdNightWork(ctx);
  const danger = await stepOffDanger(bot, ctx);
  if (danger) return danger;
  if (active) {
    const missing = activeMoldKitMissing(bot);
    if (missing.length) {
      return blocked(`active lava mold paused: ${missing.join("+")}`, { phase: "portal", reason: "cast-kit-missing" });
    }
    const pausedUntil = Number(ctx.state?._lavaMoldPausedUntil) || 0;
    if (Date.now() < pausedUntil) {
      // A declared, bounded hold: the planner must not read three beats of the
      // 15s post-damage pause as a dead route (that armed a 45s cooldown and
      // handed the next beat to nether.expedition / supply-bucket).
      return waiting("lava mold holding for defense", {
        phase: "portal",
        reason: "cast-lava-portal-hurt",
        expectedWait: true,
        pauseUntil: pausedUntil,
      });
    }
    const pad = typeof ctx.castPortalLavaMold === "function" ? await ensureMoldPad(bot, ctx, activeMold(ctx.state), pool) : null;
    if (pad) return pad;
    const beforeMold = moldSnapshot(activeMold(ctx.state));
    const beforePos = posOf(bot?.entity?.position);
    const cast = await castWithinBudget(bot, ctx, { pool });
    return await handleMoldOutcome(bot, ctx, cast, beforeMold, { active: true, pool, beforePos });
  }
  const srActive = Boolean(ctx.state && typeof ctx.state === "object" && ctx.state._speedrunCast) && !(Number(ctx.state?._lavaMold?.i) > 0);
  const prep = srActive ? { ready: true, missing: [] } : await prepareCastKit(bot, ctx);
  if (prep.result) return prep.result;
  if (!prep.ready) return blocked(`portal casting kit missing: ${prep.missing.join("+")}`, { reason: "cast-kit-missing" });
  const nowPos = posOf(bot?.entity?.position);
  if (!srActive && pool && nowPos) {
    const goal = pool.shore || pool.pos;
    const before = Math.hypot(Number(nowPos.x) - Number(goal.x), Number(nowPos.z) - Number(goal.z));
    // m2e: one long canDig=false walk at a 35-49m shore was the main
    // pathfinder-timeout source (run #11). Approach in short dry hops and
    // ban the pool only after repeated real no-progress beats.
    const farBeacon = ctx.state?._portalLavaBeacon;
    const beaconPending = farBeacon && (String(farBeacon.key) === String(pool?.key) || Math.hypot(Number(farBeacon.x) - Number(goal.x), Number(farBeacon.z) - Number(goal.z)) <= FAR_LAVA_POOL_BAN_RADIUS) && Math.hypot(Number(nowPos.x) - Number(farBeacon.x), Number(nowPos.z) - Number(farBeacon.z)) > FAR_LAVA_ARRIVE_RANGE;
    if (before > SCOUT_APPROACH_MAX || beaconPending) {
      if (beaconPending && before <= SCOUT_APPROACH_HANDOFF) return await seekLavaStep(bot, ctx, { maxAttempts: 1, gotoBudget });
      // m2j8: the far beacon already owns this exact mirror from >20m and its
      // straight ray is real water. A 20m approach hop toward a shore across
      // the bay is water, not a dead pool; counting it banned the lake and
      // killed the half-built causeway. A dry ray keeps the m2e retry/ban.
      if (
        farBeacon
        && pool?.key != null
        && String(farBeacon.key) === String(pool.key)
        && directRayBlocked(bot, nowPos, farBeacon).blocked
      ) {
        return await seekLavaStep(bot, ctx, { maxAttempts: 1, gotoBudget });
      }
      const approachCourse = ctx.state?._portalLavaCourse || {};
      const approachMax = scoutHillMode(approachCourse, nowPos, goal) ? 12 : before <= SCOUT_APPROACH_HANDOFF ? SCOUT_APPROACH_MAX : SCOUT_APPROACH_HANDOFF;
      const hop = approachHopTarget(bot, nowPos, goal, approachMax);
      // m2j8: no dry 20m hop toward the shore is water (or a cliff), not a dead
      // pool. Counting it would ban the mirror and silently drop the far beacon
      // that is still driving the dry shoreline route. The seek step below owns
      // the water obstacle via the flank/bridge.
      if (!hop && before > SCOUT_APPROACH_HANDOFF) {
        return await seekLavaStep(bot, ctx, { maxAttempts: 1, gotoBudget });
      }
      // m2j5: the shore approach draws from the stage-wide two-goto budget; the
      // following seekLavaStep sees the remaining allowance, so a refused
      // approach plus a hurt on the beacon cannot add a third goto.
      if (hop && spendGotoBudget(gotoBudget)) {
        await equipCheapestPickaxe(bot, ctx);
        await scoutGoto(bot, ctx, { x: hop.x, y: hop.y, z: hop.z, range: 2, timeoutMs: SCOUT_TIMEOUT_MS }).catch(() => null);
        const afterPos = posOf(bot?.entity?.position) || nowPos;
        const after = Math.hypot(Number(afterPos.x) - Number(goal.x), Number(afterPos.z) - Number(goal.z));
        if (Number.isFinite(after) && before - after >= 0.5) {
          clearPoolApproachFailure(ctx.state, pool);
          return acted(
            `approaching accessible lava shore ${goal.x},${goal.y},${goal.z} — dry hop to ${hop.x},${hop.y},${hop.z} (${Math.round(after)}m left, ${pool.accessible}/${pool.count} sources scoopable)`,
            { reason: "seek-lava-pool" }
          );
        }
      }
      const failure = notePoolApproachFailure(ctx.state, pool);
      const handoff = before <= SCOUT_APPROACH_HANDOFF && (!hop || failure.fails >= SCOUT_POOL_APPROACH_FAILS);
      if (failure.ban && !handoff) banPool(ctx.state, pool, 60000, { approachOnly: true });
      ctx.log?.(
        `[pool] approach ${failure.key} failed ${failure.fails}/${SCOUT_POOL_APPROACH_FAILS}${handoff ? " — handing off to speedrun-cast" : failure.ban ? " — banned" : " — rotating"}`
      );
      if (handoff) clearPoolApproachFailure(ctx.state, pool);
      else return await seekLavaStep(bot, ctx, { maxAttempts: 1, gotoBudget });
    }
  }
  const contract = castKitStatus(bot);
  if (!contract.ready && !srActive) return blocked(`portal casting kit missing: ${contract.missing.join("+")}`, { reason: "cast-kit-missing" });
  const srState = ctx.state && typeof ctx.state === "object" ? ctx.state : null;
  const scSite = srState && activeSpeedrunCast(srState) ? srState._speedrunCast.site : null;
  const srPool = pool || (scSite ? { key: srState._speedrunCast.poolKey || scSite.key, lakeY: scSite.oy, sources: srState._speedrunCast.sources || [] } : null);
  const srPoolKey = srPool?.key || `${Math.round(pool?.pos?.x ?? 0)},${Math.round(pool?.pos?.y ?? 0)},${Math.round(pool?.pos?.z ?? 0)}`;
  const srBannedUntil = Number(srState?._speedrunFallbackForPool?.[srPoolKey]) || 0;
  if (srPool && srState && !(Number(srState._lavaMold?.i) > 0) && srBannedUntil <= Date.now()) {
    const srCtx = { ...ctx, state: srState, gotoBudget: gotoBudget || ctx.gotoBudget || null };
    let lastSr = null, fellBack = false;
    for (let n = 0; n < 64; n += 1) {
      const sr = await executeSpeedrunCastStep(bot, srState, srPool, srCtx, runAction, ctx.log);
      if (sr?.lit || sr?.done) {
        const litCast = { ...sr, lit: sr.portal && typeof sr.portal === "object" ? sr.portal : sr.lit || true };
        return await handleMoldOutcome(bot, ctx, litCast, null, { active: false, pool: srPool, beforePos: posOf(bot?.entity?.position) });
      }
      if (sr?.fallback) {
        ctx.log?.(`[speedrun] fallback key=${srPoolKey} reason=${sr.reason || "unknown"}: ${sr.message || ""}`);
        srState._speedrunFallbackForPool = srState._speedrunFallbackForPool && typeof srState._speedrunFallbackForPool === "object" ? srState._speedrunFallbackForPool : {};
        srState._speedrunFallbackForPool[srPoolKey] = Date.now() + 90000;
        fellBack = true;
        break;
      }
      lastSr = sr;
      if (sr?.cooled || sr?.reason === "speedrun-cool") return sr;
      if (!sr || !sr?.acted || sr?.nostall) return sr;
    }
    if (!fellBack && lastSr) return lastSr;
  }
  const pad = typeof ctx.castPortalLavaMold === "function" ? await ensureMoldPad(bot, ctx, activeMold(ctx.state), pool) : null;
  if (pad) return pad;
  const beforeMold = moldSnapshot(activeMold(ctx.state));
  const beforePos = posOf(bot?.entity?.position);
  const cast = await castWithinBudget(bot, ctx, { pool });
  return await handleMoldOutcome(bot, ctx, cast, beforeMold, { active: false, pool, beforePos });
}
async function tryLavaCast(bot, ctx, pool) {
  return await runLavaMold(bot, ctx, pool, { active: false, gotoBudget: ctx.gotoBudget || null });
}
async function continueActiveMold(bot, ctx) {
  const state = ctx.state || {};
  const mold = activeMold(state);
  const remaining = Math.max(1, Math.min(LAVA_LAKE_MIN_SOURCES, remainingMoldCasts(mold)));
  const pool = lavaPoolNear(bot, state, 48, { minSources: remaining, ignoreBans: true });
  state._portalMoldTelemetry = {
    at: Date.now(),
    i: Number(mold?.i) || 0,
    steps: Array.isArray(mold?.steps) ? mold.steps.length : null,
    remainingCasts: remaining,
    pool: pool ? { x: pool.pos.x, y: pool.pos.y, z: pool.pos.z, count: pool.count, accessible: pool.accessible } : null,
  };
  return await runLavaMold(bot, ctx, pool, { active: true, gotoBudget: ctx.gotoBudget || null });
}
const frontierChunkKey = (x, z) => `${Math.floor(Number(x)) >> 4},${Math.floor(Number(z)) >> 4}`;
function frontierBook(course) {
  if (!course) return Object.create(null);
  return course.chunks && typeof course.chunks === "object" ? course.chunks : (course.chunks = Object.create(null));
}
function noteFrontierChunk(course, x, z, state = "scanned") {
  if (!course || !Number.isFinite(Number(x)) || !Number.isFinite(Number(z))) return;
  const book = frontierBook(course);
  book[frontierChunkKey(x, z)] = state;
  const keys = Object.keys(book);
  if (keys.length > SCOUT_MEMORY_LIMIT * 2) for (const key of keys.slice(0, keys.length - SCOUT_MEMORY_LIMIT)) delete book[key];
}
function frontierGain(course, me, bearing, radius) {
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
function noteSurfaceAnchor(state, feet) {
  const p = state && typeof state === "object" && feet ? posOf(feet) : null;
  if (p) state._lastSurfaceAnchor = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: Date.now() };
}
// m2b12: a beach point that refused 3 descent hops is closed for the TTL.
function shorePointBanned(state, cell, now = Date.now()) {
  const bans = state?._portalShoreBans;
  if (!bans || !cell) return false;
  return Object.entries(bans).some(([key, until]) => {
    const [x, z] = String(key).split(",").map(Number);
    return Number(until) > now && Math.hypot(x - Number(cell.x), z - Number(cell.z)) <= BEACON_HOP_BAN_RADIUS;
  });
}
function shoreLakeWithin80(bot, state, at) {
  const now = Date.now();
  const course = state?._portalLavaCourse && typeof state._portalLavaCourse === "object" ? state._portalLavaCourse : null;
  const banned = (lake) => !lake || beaconKeyBanned(state, course, lake.key, at, now) || poolBanNear(state, lake, now) || shorePointBanned(state, lake, now);
  const cached = state?._portalShoreLake;
  if (cached && Number(cached.until) > now && !banned(cached) && candidateChunkLoaded(bot, cached) && dist(at, cached) <= 80) {
    const live = blockAt(bot, cached.x, cached.y, cached.z);
    if (live && /^(lava|flowing_lava)$/.test(normalizeName(live.name))) return cached;
    if (state && typeof state === "object") state._portalShoreLake = null;
  }
  let pools = []; try { pools = findAccessibleLavaPools(bot, { maxDistance: 80, minSources: LAVA_LAKE_MIN_SOURCES }); } catch { pools = []; }
  const pool = pools.filter((p) => p && dist(at, p.pos || p) <= 80).map((p) => { const key = `shore:${p.key}`; const prev = [cached, state?._portalLavaBeacon].find((o) => o && typeof o === "object" && (String(o.key) === key || String(o.key) === String(p.key))); return { key, x: p.pos.x, y: p.pos.y, z: p.pos.z, count: p.count || 0, shoreOnly: true, until: now + 60000, fails: Number(prev?.fails) || 0, lateralStreak: Number(prev?.lateralStreak) || 0 }; })
    .filter((lake) => !banned(lake)).sort((a, b) => dist(at, a) - dist(at, b))[0];
  if (!pool) return null;
  if (state && typeof state === "object") state._portalShoreLake = pool;
  return pool;
}
function portalCourse(state, me) {
  state._portalLavaCourse = state._portalLavaCourse && typeof state._portalLavaCourse === "object"
    ? state._portalLavaCourse
    : { anchor: null, ring: 0, slot: 0, heading: 0, stretch: 0, visited: Object.create(null), failed: Object.create(null), sectors: Object.create(null) };
  const course = state._portalLavaCourse;
  course.chunks = course.chunks && typeof course.chunks === "object" ? course.chunks : Object.create(null);
  course.visited = course.visited && typeof course.visited === "object" ? course.visited : Object.create(null);
  course.failed = course.failed && typeof course.failed === "object" ? course.failed : Object.create(null);
  course.sectors = course.sectors && typeof course.sectors === "object" ? course.sectors : Object.create(null);
  course.hops = course.hops && typeof course.hops === "object" ? course.hops : Object.create(null);
  course.cover = course.cover && typeof course.cover === "object" ? course.cover : Object.create(null);
  course.sweep = course.sweep && typeof course.sweep === "object" ? course.sweep : Object.create(null);
  course.sweepFailed = course.sweepFailed && typeof course.sweepFailed === "object" ? course.sweepFailed : Object.create(null);
  course.sweepDeferred = course.sweepDeferred && typeof course.sweepDeferred === "object" ? course.sweepDeferred : Object.create(null);
  course.sweepWater = course.sweepWater && typeof course.sweepWater === "object" ? course.sweepWater : Object.create(null);
  course.sweepWaterFails = course.sweepWaterFails && typeof course.sweepWaterFails === "object" ? course.sweepWaterFails : Object.create(null);
  course.boomerangs = course.boomerangs && typeof course.boomerangs === "object" ? course.boomerangs : Object.create(null);
  course.flankTries = course.flankTries && typeof course.flankTries === "object" ? course.flankTries : Object.create(null);
  course.terrainBlocked = course.terrainBlocked && typeof course.terrainBlocked === "object" ? course.terrainBlocked : Object.create(null);
  course.terrainFails = course.terrainFails && typeof course.terrainFails === "object" ? course.terrainFails : Object.create(null);
  course.scoutDone = course.scoutDone && typeof course.scoutDone === "object" ? course.scoutDone : Object.create(null);
  course.beaconWater = course.beaconWater && typeof course.beaconWater === "object" ? course.beaconWater : null;
  course.beaconEmpty = course.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty : Object.create(null);
  course.hopAreas = Array.isArray(course.hopAreas) ? course.hopAreas : [];
  course.sweepTarget = course.sweepTarget && typeof course.sweepTarget === "object" ? course.sweepTarget : null;
  course.sweepLock = course.sweepLock === true;
  course.scoutNoPath = Number(course.scoutNoPath) || 0;
  course.hopTimeoutStreak = Number(course.hopTimeoutStreak) || 0;
  course.hopCleanStreak = Number(course.hopCleanStreak) || 0;
  course.scanEmptyHistory = Array.isArray(course.scanEmptyHistory) ? course.scanEmptyHistory : [];
  noteScanEmpty(course, state?._portalLavaScanEmpty && typeof state._portalLavaScanEmpty === "object" ? state._portalLavaScanEmpty : null);
  // m2j: the surface exit is the survey origin for the sector sweep. An
  // unvisited base azimuth is preferred whenever the ring ladder would stall
  // or re-walk an already covered 24m cell.
  if (!course.origin || typeof course.origin !== "object" || dist(course.origin, me) > COVER_RING_RADII[COVER_RING_RADII.length - 1] * 3) {
    course.origin = { x: Math.round(Number(me.x)), y: Math.round(Number(me.y)), z: Math.round(Number(me.z)) };
    course.sweep = Object.create(null);
    course.sweepFailed = Object.create(null);
    course.sweepDeferred = Object.create(null);
    course.sweepWater = Object.create(null);
    course.sweepWaterFails = Object.create(null);
    course.boomerangs = Object.create(null);
    course.flankTries = Object.create(null);
    course.terrainBlocked = Object.create(null);
    course.terrainFails = Object.create(null);
    course.scoutDone = Object.create(null);
    course.beaconWater = null;
    course.beaconEmpty = Object.create(null);
    course.sweepTarget = null;
    course.sweepLock = false;
    course.scoutNoPath = 0; course.shoreHandoff = null; course.hopTimeoutStreak = 0; course.hopCleanStreak = 0; course.scoutWindow = null; course.scoutPockets = [];
  }
  course.heading = ((Number(course.heading) || 0) % 8 + 8) % 8;
  course.stretch = Number(course.stretch) || 0;
  if (!course.anchor || dist(course.anchor, me) > 180) course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
  // m2e: shift the course with the bot instead of pulling every fresh ring
  // back to the already-searched centre (run #11 circled rings 0-2 for 11
  // minutes around a fixed 124,131 anchor).
  else if (Math.hypot(Number(me.x) - Number(course.anchor.x), Number(me.z) - Number(course.anchor.z)) > SCOUT_ANCHOR_DRIFT) {
    course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
  }
  return course;
}
function scoutTargetKey(target) {
  return `${target.x},${target.y},${target.z}`;
}
function pruneScoutFailures(course, now) {
  for (const key of Object.keys(course.failed)) {
    if (!(Number(course.failed[key]) > now)) delete course.failed[key];
  }
  pruneScoutThreats(course, now);
}
function scoutBanned(course, target, now) {
  const exact = Number(course.failed[`t:${scoutTargetKey(target)}`]) || 0;
  const bearing = Number(course.failed[`b:${target.bearing}`]) || 0;
  const sector = Number(course.failed[`s:${scoutSectorKey(target)}`]) || 0;
  return exact > now || bearing > now || sector > now || scoutThreatBanned(course, target, now);
}
function trimScoutMemory(course) {
  for (const book of [course.visited, course.failed, course.sectors, course.hops]) {
    if (!book || typeof book !== "object") continue;
    const keys = Object.keys(book);
    if (keys.length <= SCOUT_MEMORY_LIMIT) continue;
    keys.sort((a, b) => (Number(book[a]) || 0) - (Number(book[b]) || 0));
    for (const key of keys.slice(0, keys.length - SCOUT_MEMORY_LIMIT)) delete book[key];
  }
}
function scoutEmptyClearance(course, center, now = Date.now()) {
  let clear = Infinity;
  const probe = (e, ttl) => { if (e && Number(e.radius) > 0 && (!ttl || (now - Number(e.at || 0) >= 0 && now - Number(e.at || 0) <= ttl))) clear = Math.min(clear, Math.hypot(Number(center?.x) - Number(e.x), Number(center?.z) - Number(e.z)) - Number(e.radius)); };
  probe(course?.scanEmpty, 60000);
  for (const entry of Array.isArray(course?.scanEmptyHistory) ? course.scanEmptyHistory : []) probe(entry, 0);
  return Number.isFinite(clear) ? clear : 0;
}
function scoutEmptyRadius(course, center, now = Date.now()) { const clear = scoutEmptyClearance(course, center, now); return clear < 0 ? -clear : 0; }
function noteScanEmpty(course, empty) {
  if (!course) return;
  const next = empty && typeof empty === "object" && Number(empty.radius) > 0 ? empty : null;
  course.scanEmpty = next;
  if (!next) return;
  const x = Math.round(Number(next.x)), z = Math.round(Number(next.z));
  if (!Number.isFinite(x) || !Number.isFinite(z)) return;
  const history = (course.scanEmptyHistory = Array.isArray(course.scanEmptyHistory) ? course.scanEmptyHistory : []);
  if (history.some((e) => Math.hypot(Number(e.x) - x, Number(e.z) - z) < SCOUT_EMPTY_MERGE_DIST)) return;
  history.push({ x, z, radius: Number(next.radius), at: Number(next.at) || Date.now() });
  if (history.length > SCOUT_EMPTY_HISTORY_LIMIT) history.splice(0, history.length - SCOUT_EMPTY_HISTORY_LIMIT);
}
function pocketBanned(course, point, now = Date.now(), staleBefore = 0) {
  return (Array.isArray(course?.scoutPockets) ? course.scoutPockets : []).some((p) => Number(p?.until) > now && !(staleBefore && (!Number.isFinite(staleBefore) || (Number.isFinite(Number(p?.at)) ? Number(p.at) : Number(p?.until) - SCOUT_OSC_BAN_MS) < staleBefore)) && Math.hypot(Number(point?.x) - Number(p.x), Number(point?.z) - Number(p.z)) <= Number(p.radius));
}
function noteScoutProgress(course, me, now = Date.now()) {
  if (!course || !me) return false;
  const w = course.scoutWindow && typeof course.scoutWindow === "object" ? course.scoutWindow : null;
  if (!w || !Number.isFinite(Number(w.x)) || !Number.isFinite(Number(w.z))) { course.scoutWindow = { x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), n: 0 }; return false; }
  w.n = (Number(w.n) || 0) + 1;
  if (Math.hypot(Number(me.x) - Number(w.x), Number(me.z) - Number(w.z)) >= SCOUT_OSC_NET) { course.scoutWindow = { x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), n: 0 }; return false; }
  if (w.n < SCOUT_OSC_WINDOW) return false;
  const bearing = course.lastScoutBearing != null && course.lastScoutBearing !== "" && Number.isFinite(Number(course.lastScoutBearing)) ? ((Number(course.lastScoutBearing) % 8) + 8) % 8 : null;
  if (bearing != null) course.failed[`b:${bearing}`] = now + SCOUT_OSC_BAN_MS;
  course.scoutPockets = (Array.isArray(course.scoutPockets) ? course.scoutPockets : []).filter((p) => Number(p?.until) > now);
  course.scoutPockets.push({ x: Math.round(Number(w.x)), z: Math.round(Number(w.z)), radius: SCOUT_OSC_NET, until: now + SCOUT_OSC_BAN_MS });
  course.scoutPockets = course.scoutPockets.slice(-16);
  if (course.sweepTarget) { course.sweepFailed[sweepKey(course.sweepTarget.ring, course.sweepTarget.bearing)] = now + SCOUT_OSC_BAN_MS; course.sweepTarget = null; }
  delete course.lastScoutBearing;
  course.scoutWindow = { x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), n: 0 };
  return true;
}
function noteScoutHopOutcome(course, { timedOut = false, moved = 0, clean = false } = {}) {
  if (!course) return;
  if (timedOut) {
    course.hopCleanStreak = 0;
    if (moved >= 3) course.hopTimeoutStreak = Math.min(4, (Number(course.hopTimeoutStreak) || 0) + 1);
  } else if (clean) {
    course.hopCleanStreak = (Number(course.hopCleanStreak) || 0) + 1;
    if (course.hopCleanStreak >= 2) { course.hopTimeoutStreak = 0; course.hopCleanStreak = 0; }
  }
}
// m2e: hold one compass heading for a few hops so the 14-18m steps walk
// outward instead of closing a rosette around the start; a failed or hot
// bearing turns to the nearest neighbouring azimuth.
function turnScoutHeading(course, { failed = false } = {}) {
  if (!course) return;
  const heading = ((Number(course.heading) || 0) % 8 + 8) % 8;
  if (failed) {
    course.heading = (heading + 1) % 8;
    course.stretch = 0;
    return;
  }
  const stretch = (Number(course.stretch) || 0) + 1;
  if (stretch >= SCOUT_HEADING_HOLD) {
    course.heading = (heading + 1) % 8;
    course.stretch = 0;
  } else {
    course.stretch = stretch;
  }
}
function noteScoutFailure(course, target, now = Date.now()) {
  if (!course || !target) return;
  course.failed[`t:${scoutTargetKey(target)}`] = now + SCOUT_FAIL_TTL_MS;
  // A timed-out bearing is a bad azimuth, not a bad sector: ban only that one
  // ray for a while so the eight walk attempts do not repeat, while the other
  // seven bearings (and every larger ring) stay explorable.
  course.failed[`b:${target.bearing}`] = now + Math.min(45000, SCOUT_FAIL_TTL_MS);
  trimScoutMemory(course);
}
const terrainBlocked = (course, sweep, ring, bearing, now = Date.now()) =>
  Number(course?.terrainBlocked?.[`${sweep ? "w" : "s"}:${ring}:${bearing}`]) > now;
function noteTerrainFailure(course, sector, { timeout = false, sweep = false } = {}, log = null, now = Date.now()) {
  if (!course || !sector) return { fails: 0, blocked: false };
  const ring = Math.max(0, Number(sector.ring) || 0), bearing = ((Number(sector.bearing) || 0) % 8 + 8) % 8;
  const key = `${sweep ? "w" : "s"}:${ring}:${bearing}`;
  if (timeout) course.terrainTimeoutAt = now;
  course.terrainBlocked ||= Object.create(null); course.terrainFails ||= Object.create(null);
  const fails = (Number(course.terrainFails[key]) || 0) + 1;
  course.terrainFails[key] = fails;
  if (fails < SCOUT_TERRAIN_FAIL_LIMIT) return { fails, blocked: false };
  course.terrainBlocked[key] = now + SCOUT_TERRAIN_TTL_MS; course.terrainFails[key] = 0;
  if (Number.isFinite(Number(sector.cx)) && Number.isFinite(Number(sector.cz))) noteFrontierChunk(course, sector.cx, sector.cz, "terrain_blocked");
  else if (Number.isFinite(Number(sector.x)) && Number.isFinite(Number(sector.z))) noteFrontierChunk(course, sector.x, sector.z, "terrain_blocked");
  try { log?.(`[scout] sector bearing=${bearing} ring=${ring} terrain_blocked (${fails} ${timeout ? "timeouts" : "no-progress"}) — excluded`); } catch { /* ignore */ }
  return { fails, blocked: true };
}
function resetTerrainFailure(course, sector, sweep = false) {
  if (!course || !sector) return;
  const bearing = ((Number(sector.bearing) || 0) % 8 + 8) % 8;
  course.terrainFails ||= Object.create(null);
  course.terrainFails[`${sweep ? "w" : "s"}:${Math.max(0, Number(sector.ring) || 0)}:${bearing}`] = 0;
}
function scoutHillMode(course, me, target, now = Date.now()) {
  const my = Number(me?.y) || 64, ty = Number.isFinite(Number(target?.y)) ? Number(target.y) : my;
  return Math.abs(ty - my) >= 4 || ty >= 82 || Number(course?.terrainTimeoutAt || 0) > now - SCOUT_RECENT_TIMEOUT_MS;
}
const hillJumpBad = (me, cell, hill, use) =>
  (hill || Math.abs(Number(cell.y) - Number(me.y)) >= 4 || Number(cell.y) >= 82)
  && (use > 12 || Math.hypot(Number(cell.x) - Number(me.x), Number(cell.z) - Number(me.z)) > 12);
function cellTerrainScore(bot, cell, me = null) {
  const y = Number(cell?.y);
  if (!Number.isFinite(y)) return 0;
  const bx = Math.floor(Number(cell.x)), by = y - 1, bz = Math.floor(Number(cell.z));
  let slope = 0;
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
    for (let dy = 3; dy >= -3; dy -= 1) {
      if (blockAt(bot, bx + dx, by + dy, bz + dz)?.boundingBox === "block") { slope = Math.max(slope, Math.abs(dy)); break; }
    }
  }
  return terrainScore(y, slope) + (me ? Math.abs(y - (Number(me.y) || y)) * 0.1 : 0);
}
const scoutPathCellBad = (bot, x, y, z, floor = false) => {
  const b = blockAt(bot, x, y, z); if (!b || isBlockWaterlogged(b) || FLUID_RE.test(normalizeName(b.name))) return true;
  const name = normalizeName(b.name), hazard = HOT_RE.test(name) || /^(cactus|sweet_berry_bush|campfire|soul_campfire|wither_rose)$/.test(name);
  if (floor && hazard) return true;
  if (floor && b.boundingBox !== "block") {
    const below = blockAt(bot, x, y - 1, z), belowName = below ? normalizeName(below.name) : "";
    if (AIR_RE.test(name)) return true;
    return !below || below.boundingBox !== "block" || isBlockWaterlogged(below) || FLUID_RE.test(belowName) || HOT_RE.test(belowName) || /^(cactus|sweet_berry_bush|campfire|soul_campfire|wither_rose)$/.test(belowName);
  }
  return floor ? b.boundingBox !== "block" : b.boundingBox === "block";
};
function scoutStartStraddleSafe(bot, pos, px, py, pz) {
  if (bot?.entity?.onGround !== true || ![pos?.x, pos?.y, pos?.z].every(Number.isFinite)) return false;
  if (scoutPathCellBad(bot, px, py, pz, false) || scoutPathCellBad(bot, px, py + 1, pz, false)) return false;
  const hazard = (b) => !!b && (isBlockWaterlogged(b) || FLUID_RE.test(normalizeName(b.name)) || HOT_RE.test(normalizeName(b.name)) || SCOUT_HAZARD_RE.test(normalizeName(b.name)));
  const centerFloor = blockAt(bot, px, py - 1, pz), below = blockAt(bot, px, py - 2, pz);
  if (!centerFloor || !AIR_RE.test(normalizeName(centerFloor.name)) || hazard(centerFloor) || !below || hazard(below)) return false;
  const minX = Math.floor(pos.x - 0.3), maxX = Math.floor(pos.x + 0.3), minZ = Math.floor(pos.z - 0.3), maxZ = Math.floor(pos.z + 0.3);
  if (minX === maxX && minZ === maxZ) return false;
  let support = false;
  for (let cx = minX; cx <= maxX; cx += 1) for (let cz = minZ; cz <= maxZ; cz += 1) {
    for (const y of [py - 1, py, py + 1]) { const b = blockAt(bot, cx, y, cz);
      if (hazard(b) || (y > py - 1 && b?.boundingBox === "block")) return false; }
    if (cx !== px || cz !== pz) { const sup = blockAt(bot, cx, py - 1, cz);
      if (sup?.boundingBox === "block" && !hazard(sup)) support = true; }
  }
  return support;
}
function scoutPathUnsafe(bot, path) {
  const p = bot?.entity?.position; if (!p || !Array.isArray(path)) return null; let px = Math.floor(Number(p.x)), py = Math.floor(Number(p.y)), pz = Math.floor(Number(p.z));
  const badCell = (x, y, z) => scoutPathCellBad(bot, x, y - 1, z, true) || scoutPathCellBad(bot, x, y, z) || scoutPathCellBad(bot, x, y + 1, z);
  if (badCell(px, py, pz) && !scoutStartStraddleSafe(bot, p, px, py, pz)) return `${px},${py},${pz} start`;
  for (const node of path) {
    const x = Math.floor(Number(node?.x)), y = Math.floor(Number(node?.y)), z = Math.floor(Number(node?.z)); if (![x, y, z].every(Number.isFinite)) return `${px},${py},${pz}->invalid`;
    if (node?.parkour === true) return `${px},${py},${pz}->${x},${y},${z} parkour`;
    if ((Array.isArray(node?.toBreak) && node.toBreak.length) || (Array.isArray(node?.toPlace) && node.toPlace.length)) return `${px},${py},${pz}->${x},${y},${z} modify`;
    const dx = x - px, dy = y - py, dz = z - pz; if (Math.abs(dx) > 1 || Math.abs(dz) > 1 || Math.abs(dy) > 1) return `${px},${py},${pz}->${x},${y},${z} leap`;
    if (dy === 1 && scoutPathCellBad(bot, px, py + 2, pz)) return `${px},${py},${pz}->${x},${y},${z} headroom`;
    if (dy === -1 && scoutPathCellBad(bot, x, y + 2, z)) return `${px},${py},${pz}->${x},${y},${z} headroom`;
    if (dx !== 0 && dz !== 0) {
      const lo = Math.min(py, y), hi = Math.max(py, y);
      for (const [sx, sz] of [[x, pz], [px, z]]) if (badCell(sx, lo, sz) || scoutPathCellBad(bot, sx, hi + 1, sz)) return `${px},${py},${pz}->${x},${y},${z} side ${sx},${sz}`;
    }
    if (badCell(x, y, z)) return `${px},${py},${pz}->${x},${y},${z} body`; px = x; py = y; pz = z;
  } return null;
}
async function scoutGoto(bot, ctx, { x, y, z, range = SCOUT_GOTO_RANGE_FLAT, timeoutMs = SCOUT_TIMEOUT_MS }) {
  const bound = Math.max(1000, Math.min(SCOUT_TIMEOUT_MS, Number(timeoutMs) || SCOUT_TIMEOUT_MS));
  let timer, unsafeEdge = null, cancel = null;
  const stopped = new Promise((resolve) => { cancel = resolve; });
  const onPath = (r) => {
    if (!r || !Array.isArray(r.path) || r.path.length === 0) return;
    const bad = scoutPathUnsafe(bot, r.path); if (!bad) return;
    if (!unsafeEdge) unsafeEdge = bad;
    r.path.length = 0;
    try { bot?.pathfinder?.setGoal?.(null); } catch { /* ignore */ } try { bot?.clearControlStates?.(); } catch { /* ignore */ }
    cancel?.({ ok: false, reason: "unsafe-route", message: `unsafe path ${bad}`, unsafeEdge: bad });
  };
  if (typeof bot?.on === "function") bot.on("path_update", onPath);
  try {
    const result = await withSafeScoutMovements(bot, async () => {
      const actionP = Promise.resolve().then(() => runAction(bot, ctx, { type: "goto", x, y, z, range, timeoutMs: bound }));
      actionP.catch(() => {});
      return Promise.race([
        actionP,
        new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, reason: "pathfinder_timeout", message: "scout hop timeout" }), bound + 250); }),
        stopped,
      ]);
    });
    if (unsafeEdge) return { ok: false, reason: "unsafe-route", message: `unsafe path ${unsafeEdge}`, unsafeEdge };
    if (result && /step cancelled \(watchdog\)/i.test(String(result.message || ""))) return { ...result, reason: "step-cancelled", message: "scout hop stopped (step abandoned)" };
    return result;
  } finally {
    clearTimeout(timer); if (typeof bot?.removeListener === "function") bot.removeListener("path_update", onPath);
    try { bot?.pathfinder?.setGoal?.(null); } catch { /* ignore */ } try { bot?.clearControlStates?.(); } catch { /* ignore */ }
  }
}
const PIT_BLOCKS = ["cobblestone", "cobbled_deepslate", "blackstone", "stone", "dirt", "deepslate", "netherrack", "andesite", "diorite", "granite"]; function pitCell(bot, x, y, z, kind = null) { const b = blockAt(bot, x, y, z); if (!b || isBlockWaterlogged(b) || FLUID_RE.test(normalizeName(b.name))) return false; if (kind === "floor") return b.boundingBox === "block"; if (kind === "free") return b.boundingBox !== "block"; if (kind === "air") return AIR_RE.test(normalizeName(b.name)); return true; }
// m2b36: a 1x1 open-sky well/shaft with 3+ walls and no dry |ΔY|<=1 skyExit step out.
function pitTrapped(bot, feet) {
  if (!feet) return false; const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z), dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (!skyExit(bot, feet) || !surfaceStandable(bot, fx, fy, fz) || !pitCell(bot, fx, fy - 1, fz, "floor") || !pitCell(bot, fx, fy, fz, "free") || !pitCell(bot, fx, fy + 1, fz, "free")) return false;
  for (let dy = -1; dy <= 3; dy += 1) if (!pitCell(bot, fx, fy + dy, fz)) return false; for (const [dx, dz] of dirs) for (let dy = 0; dy <= 2; dy += 1) if (!pitCell(bot, fx + dx, fy + dy, fz + dz)) return false;
  const exit = (dx, dz, dy) => { const nx = fx + dx, nz = fz + dz, ny = fy + dy; if (!pitCell(bot, nx, ny - 1, nz, "floor") || !pitCell(bot, nx, ny, nz, "free") || !pitCell(bot, nx, ny + 1, nz, "free") || !pitCell(bot, nx, ny + 2, nz, "free")) return false; if (dx !== 0 && dz !== 0) for (const [sx, sz] of [[nx, fz], [fx, nz]]) { const lo = Math.min(fy, ny), hi = Math.max(fy, ny); if (!pitCell(bot, sx, lo - 1, sz, "floor") || !pitCell(bot, sx, lo, sz, "free") || !pitCell(bot, sx, lo + 1, sz, "free") || !pitCell(bot, sx, hi + 2, sz, "free")) return false; } return skyExit(bot, { x: nx, y: ny, z: nz }); };
  for (const [dx, dz] of [...dirs, [1, 1], [1, -1], [-1, 1], [-1, -1]]) for (let dy = -1; dy <= 1; dy += 1) if (exit(dx, dz, dy)) return false; return dirs.filter(([dx, dz]) => !pitCell(bot, fx + dx, fy, fz + dz, "free") || !pitCell(bot, fx + dx, fy + 1, fz + dz, "free")).length >= 3; }
function findDryPitRim(bot, feet) { if (!feet) return null;
  const fx = Math.floor(feet.x), fy = Math.floor(feet.y), fz = Math.floor(feet.z), cands = [];
  for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) if (dx || dz) cands.push({ dx, dz, d: Math.max(Math.abs(dx), Math.abs(dz)) * 10 + Math.hypot(dx, dz) }); cands.sort((a, b) => a.d - b.d);
  for (const { dx, dz } of cands) for (let y = fy + 1; y <= fy + 5; y += 1) {
    if (!pitCell(bot, fx + dx, y - 1, fz + dz, "floor") || !pitCell(bot, fx + dx, y, fz + dz, "free") || !pitCell(bot, fx + dx, y + 1, fz + dz, "free") || !skyExit(bot, { x: fx + dx, y, z: fz + dz })) continue;
    const sx = Math.sign(dx), sz = Math.sign(dz), mids = Math.max(Math.abs(dx), Math.abs(dz)) === 2 ? (Math.abs(dx) === 2 ? [[sx, 0], sz ? [sx, sz] : null] : [[0, sz], sx ? [sx, sz] : null]) : (dx && dz ? [[sx, 0], [0, sz]] : []); if (mids.some((m) => m && [y - 1, y, y + 1].some((yy) => !pitCell(bot, fx + m[0], yy, fz + m[1])))) continue;
    return { x: fx + dx, y, z: fz + dz };
  } return null; }
async function pitEscapeStep(bot, ctx, course, budget) {
  const me = posOf(bot?.entity?.position), feet = me ? { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) } : null;
  if (!feet || !course || typeof course !== "object" || !pitTrapped(bot, feet)) return null;
  const state = ctx?.state && typeof ctx.state === "object" ? ctx.state : null, memory = ctx?.memory && typeof ctx.memory === "object" ? ctx.memory : null;
  if (state?._forceTunnelRelocate || state?.memory?._forceTunnelRelocate || memory?._forceTunnelRelocate) { if (state) state._forceTunnelRelocate = false; if (state?.memory && typeof state.memory === "object") state.memory._forceTunnelRelocate = false; if (memory) memory._forceTunnelRelocate = false; course.scoutNoPath = 0; }
  const key = `${feet.x},${feet.y},${feet.z}`, fail = () => { course.pitFail = { key, n: (Number(course.pitFail?.n) || 0) + 1 }; }, clear = () => { course.pitFail = { key: "", n: 0 }; };
  if (!course.pitFail || course.pitFail.key !== key) course.pitFail = { key, n: 0 }; if (course.pitFail.n >= 3) return null;
  const rim = findDryPitRim(bot, feet); if (!rim) { fail(); return null; }
  let curY = feet.y, pillar = null;
  if (feet.y < rim.y - 1) {
    const blockName = pitCell(bot, feet.x, feet.y + 2, feet.z, "air") ? PIT_BLOCKS.find((n) => exactCount(bot, n) > 0) : null; if (!blockName) { fail(); return null; }
    const item = inventoryItems(bot).find((it) => normalizeName(it?.name) === blockName), had = !!bot._toolLock;
    try { bot._toolLock = true; try { if (typeof bot.equip === "function") await bot.equip(item, "hand"); } catch { /* mock equip */ } bot.setControlState?.("jump", true); await sleep(ASCENT_JUMP_MS); try { bot.setControlState?.("jump", false); } catch { /* mock controls */ } await runAction(bot, ctx, { type: "place", item: blockName, x: feet.x, y: feet.y, z: feet.z, face: "top" }); } finally { try { bot.setControlState?.("jump", false); } catch { /* mock controls */ } bot._toolLock = had; }
    const after = posOf(bot?.entity?.position); curY = Math.floor(after?.y ?? feet.y); if (curY <= feet.y) { fail(); return null; }
    pillar = acted(`pit escape: pillared y=${feet.y}->${curY} with ${blockName}`, { reason: "pit-escape-pillar", ok: true, acted: true });
    if (rim.y - curY > 1) { clear(); return pillar; }
  }
  const cap = Number(budget?.max ?? 2), used = Number(budget?.count ?? budget?.used ?? 0);
  if (used < cap && spendGotoBudget(budget)) {
    const pre = posOf(bot?.entity?.position) || me, preGotoX = Math.floor(pre.x), preGotoY = Math.floor(pre.y), preGotoZ = Math.floor(pre.z);
    const res = await scoutGoto(bot, ctx, { x: rim.x, y: rim.y, z: rim.z, range: 0.7, timeoutMs: SCOUT_TIMEOUT_MS }), pos = posOf(bot?.entity?.position) || pre;
    const onRimOrMoved = Math.floor(pos.x) !== preGotoX || Math.floor(pos.y) !== preGotoY || Math.floor(pos.z) !== preGotoZ || (Math.floor(pos.x) === Math.floor(rim.x) && Math.floor(pos.y) === Math.floor(rim.y) && Math.floor(pos.z) === Math.floor(rim.z));
    if (res?.ok === true && onRimOrMoved) { clear(); if (state) state._portalScoutStuck = 0; course.scoutNoPath = 0; return acted(`pit escape: stepped out to rim ${rim.x},${rim.y},${rim.z}`, { reason: "pit-escape-exit", ok: true, acted: true }); }
  }
  if (pillar) return pillar; fail(); return null;
}
// A sector is explored only after the bot actually stood there. Reserving it
// before the walk treated repeated one-metre dithering as coverage.
function noteScoutReached(course, target, now = Date.now()) {
  if (!course || !target) return;
  course.visited[scoutTargetKey(target)] = now;
  course.sectors[scoutSectorKey(target)] = now;
  if (target.local !== true && Number.isFinite(Number(target.ring)) && Number.isFinite(Number(target.bearing))) {
    (course.scoutDone ||= Object.create(null))[`${Number(target.ring)}:${((Number(target.bearing) % 8) + 8) % 8}`] = now;
  }
  noteFrontierChunk(course, target.x, target.z, "scanned");
  trimScoutMemory(course);
}
function scoutRingRadius(ring) {
  const index = Math.max(0, Math.min(SCOUT_RING_RADII.length - 1, Math.floor(Number(ring) || 0)));
  return SCOUT_RING_RADII[index];
}
// A dry scout cell within 16m of a drowned is a water ambush: the pod that
// spawned at the shore follows inland (run 20261212: the scout crossed the
// lake at 127,61,153, then drowned chased 20+ blocks up the hill to
// @106,75,149 and killed the bot with thrown tridents).
const SCOUT_DROWNED_RADIUS = 16;
function drownedNear(bot, cell, radius = SCOUT_DROWNED_RADIUS) {
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const name = String(e.name || "").replace(/^minecraft:/, "").toLowerCase();
    if (name !== "drowned") continue;
    let d = Infinity;
    try {
      d = e.position.distanceTo(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5));
    } catch {
      continue;
    }
    if (Number.isFinite(d) && d <= radius) return true;
  }
  return false;
}
function tridentDrownedNear(bot, radius = 14) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const name = String(e.name || "").replace(/^minecraft:/, "").toLowerCase();
    if (name !== "drowned") continue;
    const held = e.heldItem?.name || (Array.isArray(e.equipment) ? e.equipment[0]?.name : "") || "";
    if (!/(^|:)trident$/.test(String(held).toLowerCase())) continue;
    const d = dist(me, e.position);
    if (Number.isFinite(d) && d <= radius) return true;
  }
  return false;
}
function mobName(entity) {
  return String(entity?.name || "").replace(/^minecraft:/, "").toLowerCase();
}
function holdsTrident(entity) {
  const held = entity?.heldItem?.name || (Array.isArray(entity?.equipment) ? entity.equipment[0]?.name : "") || "";
  return /(^|:)trident$/.test(String(held).toLowerCase());
}
function wetFeet(bot, position) {
  const block = blockAt(bot, position?.x, position?.y, position?.z);
  return FLUID_RE.test(normalizeName(block?.name));
}
// m2i: only a real ranged mob (skeleton/pillager/blaze/trident-drowned), an
// unreachable flier (phantom) or a body off the scout's dry level justifies
// leaving the lane. A zombie/spider at melee reach is the reflex's kill.
function nearestScoutThreat(bot, radius = SCOUT_THREAT_RADIUS) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  let best = null;
  let defense = null;
  for (const e of Object.values(bot?.entities || {})) {
    if (!e?.position || e === bot?.entity || e.isValid === false) continue;
    const name = mobName(e);
    const ranged = SCOUT_RANGED_THREATS.has(name) || (name === "drowned" && holdsTrident(e));
    if (!(ranged || isHostileMobName(name) || e.kind === "Hostile mobs")) continue;
    const d = dist(me, e.position);
    if (!Number.isFinite(d) || d > radius) continue;
    if (name === "phantom" && !(d <= 6.5 && Number(e.position.y) - Number(me.y) <= 4.5)) continue;
    const info = {
      id: e.id,
      name,
      position: { x: Number(e.position.x), y: Number(e.position.y), z: Number(e.position.z) },
      d,
      dy: Number(e.position.y) - Number(me.y),
      ranged,
      inWater: wetFeet(bot, e.position),
      unreachable: SCOUT_UNREACHABLE_MELEE.has(name),
    };
    if (!best || d < best.d) best = info;
    // A closer zombie must not hide a trident thrower 9m out: pick the nearest
    // body that actually justifies a disengage before the plain nearest.
    if (scoutThreatNeedsRetreat(bot, info) && (!defense || d < defense.d)) defense = info;
  }
  return defense || best;
}
function phantomOnlyThreat(bot, radius = SCOUT_THREAT_RADIUS) {
  const threat = nearestScoutThreat(bot, radius);
  if (threat) return threat.name === "phantom";
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  return Object.values(bot?.entities || {}).some((e) => {
    if (!e?.position || e === bot?.entity || e.isValid === false || mobName(e) !== "phantom") return false;
    const d = dist(me, e.position);
    return Number.isFinite(d) && d <= radius && !(d <= 6.5 && Number(e.position.y) - Number(me.y) <= 4.5);
  });
}
// m3a-aggro: an armed, healthy bot never abandons its scouting sector. With a
// sword and armor in hand a lone zombie/spider/skeleton/phantom is the reflex's
// kill, not a reason to ban the bearing and walk away (#18S banned its own
// sector on three phantom dives and stalled at 0m). The passive dry disengage
// survives only for the true emergency: hp < 8, or six+ hostiles on top of us.
function scoutArmedForClear(bot) {
  const hp = Number(bot?.health ?? 20);
  if (!(hp >= 8)) return false;
  const items = bot?.inventory?.items?.() || [];
  const weapon = items.some((i) => /_(sword|axe)$/.test(String(i?.name || "")));
  const armorSlots = bot?.inventory?.slots || [];
  const carried = items.concat([5, 6, 7, 8].map((slot) => armorSlots[slot]).filter(Boolean));
  const armor = carried.some((i) =>
    /^(iron|diamond|netherite|golden|chainmail|leather)_(helmet|chestplate|leggings|boots)$/.test(String(i?.name || ""))
  );
  if (!weapon || !armor) return false;
  const me = posOf(bot?.entity?.position);
  const mobs = Object.values(bot?.entities || {}).filter((e) => {
    if (!e?.position || e === bot?.entity || e.isValid === false) return false;
    const name = mobName(e);
    if (!(isHostileMobName(name) || e.kind === "Hostile mobs")) return false;
    const d = dist(me, e.position);
    return Number.isFinite(d) && d <= 12;
  }).length;
  return mobs < 6;
}
export function scoutThreatNeedsRetreat(bot, threat) {
  if (!threat) return false;
  if (scoutArmedForClear(bot)) return false;
  const hp = Number(bot?.health ?? 20);
  const dryLand = !threat.inWater && Math.abs(threat.dy) <= 3
    && surfaceStandable(bot, Math.floor(threat.position.x), Math.floor(threat.position.y), Math.floor(threat.position.z));
  if (threat.ranged) {
    // A lone shooter on reachable dry land at <=8m and hp>=15 is a safe kill;
    // everything else is a dry disengage instead of a standing firefight.
    return !(hp >= 15 && threat.d <= 8 && dryLand);
  }
  if (threat.unreachable) return true;
  return threat.inWater || Math.abs(threat.dy) > 3;
}
function scoutDistantRangedPassive(bot, threat) {
  if (!threat || threat.ranged !== true || !(Number(threat.d) > 8)) return false;
  if (!/^(skeleton|stray|bogged)$/.test(String(threat.name || ""))) return false;
  if (tridentDrownedNear(bot, 14) || nearestScoutThreat(bot, 8)) return false;
  try {
    return !hasLosTo(bot, new Vec3(Number(threat.position.x), Number(threat.position.y), Number(threat.position.z)));
  } catch {
    return false;
  }
}
function scoutBearingTowards(from, to) {
  const angle = Math.atan2(Number(to.z) - Number(from.z), Number(to.x) - Number(from.x));
  return ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
}
function scoutAwayBearing(from, threat) {
  return scoutBearingTowards(threat.position, from);
}
function scoutThreatZones(course) {
  if (!course) return Object.create(null);
  course.threats = course.threats && typeof course.threats === "object" ? course.threats : Object.create(null);
  return course.threats;
}
function pruneScoutThreats(course, now) {
  const threats = scoutThreatZones(course);
  for (const key of Object.keys(threats)) {
    if (!(Number(threats[key]?.until) > now)) delete threats[key];
  }
}
function scoutThreatBanned(course, target, now) {
  for (const zone of Object.values(scoutThreatZones(course))) {
    if (!(Number(zone?.until) > now)) continue;
    if (Math.hypot(Number(target.x) - Number(zone.x), Number(target.z) - Number(zone.z)) <= SCOUT_THREAT_ZONE_RADIUS) return true;
  }
  return false;
}
function noteScoutThreatZone(course, bot, threat, now = Date.now()) {
  const me = posOf(bot?.entity?.position);
  if (!course || !me || !threat?.position) return null;
  const threats = scoutThreatZones(course);
  const key = `${Math.round(threat.position.x)},${Math.round(threat.position.z)}`;
  const prev = threats[key];
  const banned = Array.isArray(prev?.banned) ? prev.banned.slice() : [];
  const bearing = scoutBearingTowards(me, threat.position);
  // Ban the threat's own sector only: its bearing and at most one adjacent
  // ray. The away vector is >= 90 degrees off and is never blacklisted.
  for (const ray of [bearing, (bearing + 1) % 8, (bearing + 7) % 8]) {
    if (banned.length >= SCOUT_THREAT_BEARING_LIMIT) break;
    if (banned.includes(ray)) continue;
    course.failed[`b:${ray}`] = now + SCOUT_THREAT_ZONE_MS;
    banned.push(ray);
  }
  threats[key] = { x: Math.round(threat.position.x), z: Math.round(threat.position.z), until: now + SCOUT_THREAT_ZONE_MS, banned, at: now };
  trimScoutMemory(course);
  return threats[key];
}
// m3a-aggro: even the emergency disengage may never ban the sector that holds
// the active far lake beacon — that lake is the errand itself.
function scoutThreatZoneSafeToBan(state, threat) {
  const beacon = state?._portalLavaBeacon;
  if (!beacon || !threat?.position) return true;
  return Math.hypot(
    Number(threat.position.x) - Number(beacon.x),
    Number(threat.position.z) - Number(beacon.z)
  ) > SCOUT_THREAT_ZONE_RADIUS;
}
function scoutBannedBearingCount(course, now) {
  let banned = 0;
  for (let bearing = 0; bearing < 8; bearing += 1) {
    if (Number(course?.failed?.[`b:${bearing}`]) > now) banned += 1;
  }
  return banned;
}
function farthestBearingFromThreats(course, bot, now = Date.now()) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const zones = Object.values(scoutThreatZones(course)).filter((zone) => Number(zone?.until) > now);
  if (!zones.length) return null;
  let best = null;
  let bestScore = -Infinity;
  for (let bearing = 0; bearing < 8; bearing += 1) {
    const angle = bearing * (Math.PI / 4);
    const x = Number(me.x) + Math.cos(angle);
    const z = Number(me.z) + Math.sin(angle);
    let score = Infinity;
    for (const zone of zones) score = Math.min(score, Math.hypot(x - Number(zone.x), z - Number(zone.z)));
    if (score > bestScore) {
      bestScore = score;
      best = bearing;
    }
  }
  return best;
}
function dryRetreatLane(bot, me, target) {
  for (const t of [0.5, 0.8]) {
    const x = Math.round(Number(me.x) + (Number(target.x) - Number(me.x)) * t);
    const z = Math.round(Number(me.z) + (Number(target.z) - Number(me.z)) * t);
    const y = projectSurfaceStand(bot, x, z, Math.max(Number(me.y) || 64, Number(target.y) || 64));
    if (y == null || !surfaceStandable(bot, x, y, z)) return false;
  }
  return true;
}
function scoutRetreatTarget(bot, me, threat) {
  if (!me || !threat?.position) return null;
  const dx = Number(me.x) - Number(threat.position.x);
  const dz = Number(me.z) - Number(threat.position.z);
  const len = Math.hypot(dx, dz) || 1;
  const ux = dx / len;
  const uz = dz / len;
  const hint = Math.max(Number(me.y) || 64, 64);
  for (const run of [SCOUT_RETREAT_MAX, 24, SCOUT_RETREAT_MIN]) {
    for (const [ox, oz] of [[0, 0], [uz * 0.4, -ux * 0.4], [-uz * 0.4, ux * 0.4]]) {
      const x = Math.round(Number(me.x) + ux * run + ox);
      const z = Math.round(Number(me.z) + uz * run + oz);
      const y = projectSurfaceStand(bot, x, z, hint);
      if (y == null) continue;
      if (Math.hypot(x - Number(threat.position.x), z - Number(threat.position.z)) < SCOUT_RETREAT_KEEP_DIST) continue;
      if (!safeSurfaceScoutCell(bot, x, y, z)) continue;
      if (!dryLowlandAllowed(bot, x, y, z)) continue;
      if (!dryRetreatLane(bot, me, { x, y, z })) continue;
      return { x, y, z };
    }
  }
  return null;
}
// A bearing that produced a trident hit is a water ambush: keep it out of the
// rotation for a minute so the eight walk attempts do not retrace it.
function banScoutBearing(course, target, ms = 60000, now = Date.now()) {
  if (!course || !target) return;
  course.failed[`b:${target.bearing}`] = now + ms;
  course.failed[`s:${scoutSectorKey(target)}`] = now + ms;
  course.failed[`t:${scoutTargetKey(target)}`] = now + ms;
  trimScoutMemory(course);
}
// A fresh hurt with no named attacker still means the scouting lane is hot.
function scoutRouteHot(bot, sinceMs = 5000) {
  if (tridentDrownedNear(bot, 14)) return true;
  return Date.now() - Number(bot?._lastHurtAt || 0) <= sinceMs;
}
// Expanding rings (18, 36, 54, 72, 96, 120, 144, 160m) around a rolling
// anchor, eight bearings per ring. The Y is projected onto the real surface
// column: the arena cave at y=49 has no sky, and a target stamped at the cave
// level only drills at rock. A sector is not marked visited here; seekLavaStep
// does that only after arrival.
export function nextScoutTarget(bot, state) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const course = portalCourse(state, me);
  const now = Date.now();
  pruneScoutFailures(course, now);
  // m2i: once five of the eight azimuths are blacklisted, the local bans are
  // no longer coverage — they are a carousel around one threat. Drop them and
  // re-aim the course at the ray farthest from every live threat zone.
  if (scoutBannedBearingCount(course, now) >= SCOUT_BEARING_CASCADE_LIMIT) {
    const away = farthestBearingFromThreats(course, bot, now);
    if (away != null) {
      for (const key of Object.keys(course.failed)) {
        if (key.startsWith("b:") || key.startsWith("s:")) delete course.failed[key];
      }
      course.heading = away;
      course.stretch = 0;
    }
  }
  const maxRing = SCOUT_RING_RADII.length - 1;
  const emptyR = scoutEmptyRadius(course, course.anchor, now);
  let startRing = Math.max(0, Math.min(maxRing, Number(course.ring) || 0));
  while (startRing < maxRing && scoutRingRadius(startRing) <= emptyR) startRing += 1;
  const baseRef = ((course.lastScoutBearing != null && course.lastScoutBearing !== "" && Number.isFinite(Number(course.lastScoutBearing)) ? Number(course.lastScoutBearing) : Number(course.heading) || 0) % 8 + 8) % 8;
  const circ = (a, b) => { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d); };
  for (let pass = 0; pass < 2; pass += 1) {
    for (let round = 0; round < 2; round += 1) {
    const farOk = round === 1;
    let expanded = false;
    for (let ring = startRing; ring <= maxRing; ring += 1) {
      const ringRadius = scoutRingRadius(ring);
      const hint = Math.max(Number(course.anchor.y) || me.y, me.y);
      const point = (b) => {
        const a = b * (Math.PI / 4) + (ring % 2) * (Math.PI / 8);
        return { x: Math.round(course.anchor.x + Math.cos(a) * ringRadius), z: Math.round(course.anchor.z + Math.sin(a) * ringRadius) };
      };
      const order = [0, 1, 2, 3, 4, 5, 6, 7];
      const spatial = (b) => { const p = point(b); return Math.hypot(p.x - Number(me.x), p.z - Number(me.z)); };
      const flat = (b) => { if (!expanded) return 0; const p = point(b), y = projectSurfaceStand(bot, p.x, p.z, hint); return y != null && dryLowlandAllowed(bot, p.x, y, p.z) ? cellTerrainScore(bot, { x: p.x, y, z: p.z }) : Infinity; };
      const turnTier = (b) => circ(b, baseRef);
      const emptyClear = (b) => scoutEmptyClearance(course, point(b), now);
      order.sort((a, b) => (emptyClear(b) - emptyClear(a)) || (turnTier(a) - turnTier(b)) || (frontierGain(course, me, b, ringRadius) - frontierGain(course, me, a, ringRadius)) || (spatial(a) - spatial(b)) || (flat(a) - flat(b)));
      let chosen = null;
      for (const bearing of order) {
        if (!farOk && circ(bearing, baseRef) > 1) continue;
        if (Number(course.scoutDone[`${ring}:${bearing}`]) > 0) continue;
        if (terrainBlocked(course, false, ring, bearing, now)) continue;
        const p = point(bearing);
        const y = projectSurfaceStand(bot, p.x, p.z, hint);
        if (y == null) continue;
        if (!dryLowlandAllowed(bot, p.x, y, p.z)) continue;
        if (scoutEmptyRadius(course, p, now) > 0) continue;
        if (pocketBanned(course, p, now)) continue;
        const target = { x: p.x, y, z: p.z, slot: course.slot, ring, bearing, step: SCOUT_STEP_MAX, radius: ringRadius, ringRadius };
        if (course.visited[scoutTargetKey(target)] || scoutBanned(course, target, now)) continue;
        if (!safeSurfaceScoutCell(bot, p.x, y, p.z) || drownedNear(bot, target)) continue;
        chosen = target;
        break;
      }
      if (chosen) {
        noteFrontierChunk(course, chosen.x, chosen.z, "scanned");
        chosen.step = scoutHillMode(course, me, chosen, now) ? SHORELINE_HILL_STEPS[0] : SCOUT_STEP_MAX;
        const sel = ring === startRing ? (Number(course.ringSelections) || 0) + 1 : 1;
        course.ringSelections = sel >= 8 ? 0 : sel;
        course.ring = sel >= 8 ? Math.min(maxRing, ring + 1) : ring;
        course.slot = (Number(course.slot) || 0) + 1;
        course.lastScoutBearing = chosen.bearing;
        course.heading = chosen.bearing;
        return chosen;
      }
      if (ring === startRing) course.ring = Math.min(maxRing, ring + 1);
      expanded = true;
    }
    if (round === 0) {
      const turns = [0, 1, 7].map((turn) => (baseRef + turn) % 8);
      const turnClear = (b) => scoutEmptyClearance(course, { x: Math.round(Number(me.x) + Math.cos(b * (Math.PI / 4)) * 18), z: Math.round(Number(me.z) + Math.sin(b * (Math.PI / 4)) * 18) }, now);
      turns.sort((a, b) => turnClear(b) - turnClear(a));
      for (const bearing of turns) {
        if (terrainBlocked(course, false, startRing, bearing, now)) continue;
        const angle = bearing * (Math.PI / 4);
        for (const step of [18, 16, 14, 12]) {
          const cell = dryScoutCell(bot, course, Math.round(Number(me.x) + Math.cos(angle) * step), Math.round(Number(me.z) + Math.sin(angle) * step), Math.max(Number(me.y) || 64, 64));
          if (!cell || (step > 12 && scoutHillMode(course, me, cell, now))) continue;
          if (pocketBanned(course, cell, now)) continue;
          const target = { ...cell, slot: course.slot, ring: startRing, bearing, step, radius: step, ringRadius: step };
          if (course.visited[scoutTargetKey(target)] || scoutBanned(course, target, now)) continue;
          noteFrontierChunk(course, cell.x, cell.z);
          course.slot = (Number(course.slot) || 0) + 1;
          course.lastScoutBearing = course.heading = bearing;
          return target;
        }
      }
    }
    }
    for (const key of Object.keys(course.failed)) if (!(Number(course.failed[key]) > now)) delete course.failed[key];
    course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
    course.ring = 0;
    course.slot = 0;
    course.ringSelections = 0;
    course.lastScoutBearing = null;
  }
  return null;
}
// Last resort before declaring the scout dead: a nearby dry surface cell
// around the bot (outside water/drowned) keeps the beat moving outward.
function nearestDryScoutCell(bot, me, course = null, radius = 14) {
  const now = Date.now(), cells = [];
  for (let dx = -radius; dx <= radius; dx += 1) {
    for (let dz = -radius; dz <= radius; dz += 1) {
      const x = Math.round(me.x) + dx;
      const z = Math.round(me.z) + dz;
      const d = Math.hypot(x - Number(me.x), z - Number(me.z));
      if (d < SCOUT_PROGRESS_MIN + SCOUT_GOTO_RANGE_FLAT || d > radius) continue;
      const y = projectSurfaceStand(bot, x, z, me.y);
      if (y == null) continue;
      if (!dryLowlandAllowed(bot, x, y, z)) continue;
      if (!safeSurfaceScoutCell(bot, x, y, z)) continue;
      if (!shoreUnderSky(bot, { x, y, z })) continue;
      if (drownedNear(bot, { x, y, z })) continue;
      const candidate = { x, y, z };
      if (course) {
        const key = scoutTargetKey(candidate);
        if (course.visited?.[key] || Number(course.failed?.[`t:${key}`]) > now) continue;
        if (scoutHopBanned(course, x, y, z, now) || pocketBanned(course, candidate, now) || scoutThreatBanned(course, candidate, now)) continue;
      }
      cells.push({ x, y, z, d });
    }
  }
  cells.sort((a, b) => a.d - b.d);
  const cell = cells[0];
  if (!cell) return null;
  return { x: cell.x, y: cell.y, z: cell.z, slot: -1, ring: 0, bearing: scoutBearingTowards(me, cell), step: Math.round(cell.d), radius: cell.d, ringRadius: cell.d, local: true };
}
// m2e: one 35-49m canDig=false walk across hills/forest burned the 11s
// pathfinder timeout on almost every beat (run #11 advanced 7-49m but only
// via timeout). Every beat now walks a single 14-18m dry surface hop along
// the chosen bearing; the next beat continues from the new position.
// A hop that was already attempted (and timed out) is not re-walked while it
// stays in the short memory: the same compass cell after an azimuth wrap is a
// circle, not fresh coverage.
function noteScoutHop(course, cell, now = Date.now()) {
  if (!course || !cell) return;
  course.hops[scoutTargetKey(cell)] = now + SCOUT_FAIL_TTL_MS;
  trimScoutMemory(course);
}
// m2j3: a refused or firing-swept hop bans a spatial neighbourhood, not one
// exact cell. The audit watched a wall at (0,64,18) become (1,64,18) and
// (-1,64,18) — the same blocked ray, one metre apart. The area ban keeps every
// dry-cell probe off that bubble for the TTL; the exact cell is still written
// into course.hops as the hop memory of record.
function noteScoutHopArea(course, cell, radius = BEACON_HOP_BAN_RADIUS) {
  if (!course || !cell) return;
  const now = Date.now();
  const x = Math.floor(Number(cell.x));
  const y = Math.floor(Number(cell.y));
  const z = Math.floor(Number(cell.z));
  course.hops[scoutTargetKey({ x, y, z })] = now + SCOUT_FAIL_TTL_MS;
  course.hopAreas = Array.isArray(course.hopAreas) ? course.hopAreas : [];
  course.hopAreas.push({ x, y, z, radius: Math.max(BEACON_HOP_BAN_RADIUS, Number(radius) || 0), until: now + SCOUT_FAIL_TTL_MS });
  course.hopAreas = course.hopAreas.filter((area) => Number(area?.until) > now).slice(-32);
  trimScoutMemory(course);
}
function hopAreaBanned(course, x, y, z, now = Date.now(), staleBefore = 0) {
  const areas = Array.isArray(course?.hopAreas) ? course.hopAreas : [];
  for (const area of areas) {
    if (!(Number(area?.until) > now)) continue;
    if (staleBefore && (!Number.isFinite(staleBefore) || (Number.isFinite(Number(area?.at)) ? Number(area.at) : Number(area.until) - SCOUT_FAIL_TTL_MS) < staleBefore)) continue;
    if (Math.abs(Number(x) - Number(area.x)) > Number(area.radius)) continue;
    if (Math.abs(Number(z) - Number(area.z)) > Number(area.radius)) continue;
    if (Math.abs(Number(y) - Number(area.y)) > 3) continue;
    return true;
  }
  return false;
}
function scoutHopBanned(course, x, y, z, now = Date.now(), staleBefore = 0) {
  return Number(course?.hops?.[`${x},${y},${z}`]) > now || hopAreaBanned(course, x, y, z, now, staleBefore);
}
// The approach rays that just refused a hop are banned from the same stance.
// m2j4: bans accumulate instead of overwriting — 0° then -30° must both stay
// banned so the next beat walks +30° instead of retrying 0° under a new angle.
function pruneBeaconRayBans(course, now = Date.now()) {
  const rays = Array.isArray(course?.beaconRays) ? course.beaconRays : [];
  course.beaconRays = rays.filter((ray) => Number(ray?.until) > now);
  return course.beaconRays;
}
function noteBeaconRayBan(course, me, deg, beaconKey = null, now = Date.now()) {
  if (!course || !me) return;
  const x = Math.round(Number(me.x));
  const z = Math.round(Number(me.z));
  const d = Number(deg) || 0;
  const rays = pruneBeaconRayBans(course, now);
  const same = rays.find(
    (ray) =>
      Math.abs(Number(ray.deg) - d) < 1 &&
      Math.hypot(Number(ray.x) - x, Number(ray.z) - z) <= 1 &&
      String(ray.key ?? "") === String(beaconKey ?? "")
  );
  if (same) {
    same.x = x;
    same.z = z;
    same.deg = d;
    same.until = now + BEACON_RAY_TTL_MS;
    return;
  }
  rays.push({ x, z, deg: d, key: beaconKey ?? null, until: now + BEACON_RAY_TTL_MS });
  while (rays.length > 16) rays.shift();
}
function beaconRayBanned(course, me, deg, beaconKey = null, now = Date.now()) {
  const rays = Array.isArray(course?.beaconRays) ? course.beaconRays : [];
  for (const ban of rays) {
    if (!(Number(ban?.until) > now)) continue;
    // m2j5: a ray banned on the northern lake never fences the direct approach
    // to the eastern one. Legacy untagged rays only apply without a beacon.
    if (ban?.key != null && String(ban.key) !== String(beaconKey ?? "")) continue;
    if (ban?.key == null && beaconKey != null) continue;
    if (Math.hypot(Number(me.x) - Number(ban.x), Number(me.z) - Number(ban.z)) > BEACON_RAY_BAN_RANGE) continue;
    if (Math.abs(Number(deg) - Number(ban.deg)) < BEACON_RAY_BAN_DEG) return true;
  }
  return false;
}
// m2b12: descent probes are absolute bearings, so their refusals keep an
// absolute-beam TTL registry; no descent fallback may re-pick a banned beam.
function descentRayBanned(course, me, deg, key = null, now = Date.now()) {
  const d = ((Number(deg) || 0) % 360 + 360) % 360;
  course.descentRays = (course.descentRays || []).filter((r) => Number(r?.until) > now);
  return course.descentRays.some((r) => (r.key == null || String(r.key) === String(key ?? ""))
    && Math.hypot(me.x - r.x, me.z - r.z) <= BEACON_RAY_BAN_RANGE
    && Math.abs(((d - r.deg) % 360 + 540) % 360 - 180) < BEACON_RAY_BAN_DEG);
}
function noteDescentRayBan(course, me, deg, key = null, now = Date.now()) {
  course.descentRays = (course.descentRays || []).filter((r) => Number(r?.until) > now);
  course.descentRays.push({ x: Math.round(me.x), z: Math.round(me.z), deg: ((Number(deg) || 0) % 360 + 360) % 360, key: key ?? null, until: now + BEACON_RAY_TTL_MS });
  if (course.descentRays.length > 16) course.descentRays.shift();
}
function shortScoutHop(bot, me, target, course) {
  const dx = Number(target.x) - Number(me.x);
  const dz = Number(target.z) - Number(me.z);
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 1) return null;
  const hint = Math.max(Number(me.y) || 64, Number(target.y) || 64), now = Date.now();
  const hill = scoutHillMode(course, me, target, now);
  const compact = Number(course?.hopTimeoutStreak) >= 2;
  const flatStep = Math.max(SCOUT_STEP_MIN, Math.min(SCOUT_STEP_MAX, Number(target.step) || SCOUT_STEP_MIN));
  const leadStep = compact ? SCOUT_COMPACT_STEPS[0] : flatStep;
  if (!hill && span <= leadStep + 0.5) return { ...target, hop: false };
  for (const step of compact ? SCOUT_COMPACT_STEPS : hill ? SHORELINE_HILL_STEPS : [SCOUT_STEP_MAX, 16, 14]) {
    const use = hill ? Math.min(step, span) : step;
    if ((hill && use < 6) || use > span + 0.5) continue;
    const k = use / span, x = Math.round(Number(me.x) + dx * k), z = Math.round(Number(me.z) + dz * k);
    for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const y = projectSurfaceStand(bot, x + ox, z + oz, hint);
      if (y == null) continue;
      if (Math.hypot(x + ox - Number(me.x), z + oz - Number(me.z)) > 12 && (hill || Math.abs(Number(y) - Number(me.y)) >= 4 || Number(y) >= 82)) continue;
      if (scoutHopBanned(course, x + ox, y, z + oz, now)) continue;
      if (!surfaceStandable(bot, x + ox, y, z + oz)) continue;
      if (!dryLowlandAllowed(bot, x + ox, y, z + oz)) continue;
      if (!safeSurfaceScoutCell(bot, x + ox, y, z + oz)) continue;
      if (!shoreUnderSky(bot, { x: x + ox, y, z: z + oz })) continue;
      return { ...target, x: x + ox, y, z: z + oz, step: use, hop: true, hill };
    }
  }
  return null;
}
async function scoutDisengageStep(bot, ctx, threat, { aborted = false, budget = null } = {}) {
  const state = ctx.state || {};
  const me = posOf(bot?.entity?.position);
  const course = me ? portalCourse(state, me) : null;
  const label = `${threat.name}@${threat.d.toFixed(1)}m`;
  const target = me ? scoutRetreatTarget(bot, me, threat) : null;
  // The next scout beat continues outward on the reverse ray; the shield/yaw
  // stay owned by the combat reflex while the dry walk runs.
  if (course && me) {
    course.heading = scoutAwayBearing(me, threat);
    course.stretch = 0;
  }
  if (!target) {
    state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "hot", threat: label, until: Date.now() + NIGHT_WORK_MS };
    return waiting(`lava scout defense: ${label}${aborted ? " aborted the walk" : ""} — its sector is banned, no dry retreat cell in ${SCOUT_RETREAT_MIN}-${SCOUT_RETREAT_MAX}m`, {
      reason: "seek-lava-pool-defense",
      expectedWait: true,
    });
  }
  if (course) course.anchor = { x: target.x, y: target.y, z: target.z };
  await equipCheapestPickaxe(bot, ctx);
  // m2j3: the retreat shares the two-goto budget of the whole seekLavaStep call.
  // A hurt on the second hop must never launch a third goto in the same beat.
  if (!budget || spendGotoBudget(budget)) {
    try {
      await scoutGoto(bot, ctx, { x: target.x, y: target.y, z: target.z, range: 2, timeoutMs: SCOUT_RETREAT_TIMEOUT_MS });
    } catch {
      /* the reflex took the body; the post-check below owns the verdict */
    }
  }
  const after = posOf(bot?.entity?.position) || me;
  const moved = Math.hypot(Number(after.x) - Number(me.x), Number(after.z) - Number(me.z));
  const gap = dist(after, threat.position);
  if (gap >= SCOUT_RETREAT_KEEP_DIST || moved >= SCOUT_RETREAT_PROGRESS) {
    state._portalScout = {
      at: Date.now(),
      phase: "disengage",
      threat: label,
      position: after,
      moved: Math.round(moved),
      until: Date.now() + NIGHT_WORK_MS,
    };
    return acted(
      `lava scout defense: ${label}${aborted ? " aborted the walk" : ""} — threat zone banned, dry disengage ${Math.round(moved)}m to ${target.x},${target.y},${target.z} (${Math.round(gap)}m off)`,
      { reason: "seek-lava-pool", threat: label }
    );
  }
  state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "hot", threat: label, until: Date.now() + NIGHT_WORK_MS };
  return waiting(`lava scout defense: ${label} — dry retreat stalled at ${Math.round(moved)}m (${Math.round(gap)}m off), threat sector still banned`, {
    reason: "seek-lava-pool-defense",
    expectedWait: true,
  });
}
function spendGotoBudget(budget) {
  if (!budget) return true;
  // m2j5: the audit's budget object is {count, max}; `used` is kept as the same
  // counter so existing ascent/trail callers share one object without drift.
  const used = Number(budget.count ?? budget.used ?? 0);
  if (used >= budget.max) return false;
  budget.count = used + 1;
  budget.used = used + 1;
  return true;
}
export async function handleScoutDefense(bot, ctx, target, { aborted = false, banBearing = true, budget = null, hop = null } = {}) {
  const state = ctx.state || {};
  const course = portalCourse(state, posOf(bot?.entity?.position));
  // m2j3: a hurt on the beacon route carries the beacon, never the stale
  // compass target/bearing of the previous normal-scout beat. The interrupted
  // hop also joins the spatial hop memory so the bot does not re-enter the same
  // firing point from the same stance.
  if (target?.beacon) {
    state._portalScout = {
      ...(state._portalScout || {}),
      at: Date.now(),
      target: { x: Number(target.x), y: Number(target.y), z: Number(target.z) },
      bearing: Number(target.bearing) || 0,
      beacon: true,
      until: Date.now() + NIGHT_WORK_MS,
    };
    if (hop) noteScoutHopArea(course, hop);
  }
  // m2i/m2j2: the threat handler reads the live attacker, not the old scout
  // target. A hurt on the way to the same beacon with no visible attacker must
  // not ban bearing 0, then 1, then 2 on three consecutive beats.
  const threat = nearestScoutThreat(bot);
  if (threat) {
    const label = `${threat.name}@${threat.d.toFixed(1)}m`;
    if (scoutThreatNeedsRetreat(bot, threat)) {
      if (scoutThreatZoneSafeToBan(state, threat)) noteScoutThreatZone(course, bot, threat);
      return await scoutDisengageStep(bot, ctx, threat, { aborted, budget });
    }
    // Reachable melee / safely killable ranged: the reflex owns the body and
    // the compass keeps its bearings.
    if (scoutDistantRangedPassive(bot, threat)) {
      state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "moving", threat: label, until: Date.now() + NIGHT_WORK_MS };
      return waiting(`lava scout continuing march past distant ${label} (no LoS) — no bearing ban`, { reason: "seek-lava-pool-defense", expectedWait: true });
    }
    state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "hot", threat: label, until: Date.now() + NIGHT_WORK_MS };
    if (threat.name === "phantom") return waiting(`lava scout continuing march under shield: ${label} — no bearing ban`, { reason: "seek-lava-pool-defense", expectedWait: true });
    return waiting(`lava scout holding for melee defense: ${label} — no bearing ban`, {
      reason: "seek-lava-pool-defense",
      expectedWait: true,
    });
  }
  if (phantomOnlyThreat(bot)) {
    state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "hot", threat: "phantom@air", until: Date.now() + NIGHT_WORK_MS };
    return waiting("lava scout continuing march under shield: phantom airborne — no bearing ban", { reason: "seek-lava-pool-defense", expectedWait: true });
  }
  if (!banBearing) {
    // The route target is a beacon, not a compass ray: hold the lane and keep
    // the beacon target intact for the next beat.
    state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "hot", until: Date.now() + NIGHT_WORK_MS };
    return waiting(`lava scout ${aborted ? "aborted" : "interrupted"} by damage with no visible attacker — beacon route kept, no bearing ban`, {
      reason: "seek-lava-pool-defense",
      expectedWait: true,
    });
  }
  // A hit with no live thrower in range keeps the old single-ray ban so a
  // trident volley from an unloaded mob is not walked into twice.
  banScoutBearing(course, target);
  turnScoutHeading(course, { failed: true });
  state._portalScout = { ...(state._portalScout || {}), at: Date.now(), phase: "hot", until: Date.now() + NIGHT_WORK_MS };
  return waiting(`lava scout ${aborted ? "aborted" : "interrupted"} by ranged defense: bearing=${target.bearing} banned 60s`, {
    reason: "seek-lava-pool-defense",
    expectedWait: true,
  });
}
// m2j: visited-ground memory on a 24m grid. `visited`/`sectors` above key the
// compass slot (step:bearing:ring), so they cannot tell that a fresh-looking
// ring target is the same field the bot already walked. Run #16 looped a
// 25-35m circle around the surface exit and re-crossed its own trail for the
// last six minutes.
function coverCellKey(x, z) {
  return `${Math.floor(Number(x) / COVER_CELL)},${Math.floor(Number(z) / COVER_CELL)}`;
}
function noteCover(course, x, z, now = Date.now()) {
  if (!course) return;
  course.cover[coverCellKey(x, z)] = now;
  noteFrontierChunk(course, x, z, "scanned");
  const keys = Object.keys(course.cover);
  if (keys.length > SCOUT_MEMORY_LIMIT) {
    keys.sort((a, b) => (Number(course.cover[a]) || 0) - (Number(course.cover[b]) || 0));
    for (const key of keys.slice(0, keys.length - SCOUT_MEMORY_LIMIT)) delete course.cover[key];
  }
}
function coveredElsewhere(course, me, cell) {
  if (!course || !cell) return false;
  const key = coverCellKey(cell.x, cell.z);
  return key !== coverCellKey(me.x, me.z) && Number(course.cover[key]) > 0;
}
// A dry standable cell for a short hop. Mirrors shortScoutHop's five-offset
// rounding probe, plus the drowned/threat filters and the hop memory: a cell a
// previous beat already failed must not be re-walked.
function dryScoutCell(bot, course, x, z, hint, relax = 0) {
  const now = Date.now();
  for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const px = x + ox;
    const pz = z + oz;
    const y = projectSurfaceStand(bot, px, pz, hint);
    if (y == null) continue;
    if (!dryLowlandAllowed(bot, px, y, pz)) continue;
    if (scoutHopBanned(course, px, y, pz, now, relax)) continue;
    if (pocketBanned(course, { x: px, z: pz }, now, relax)) continue;
    if (!surfaceStandable(bot, px, y, pz)) continue;
    if (!safeSurfaceScoutCell(bot, px, y, pz)) continue;
    if (!shoreUnderSky(bot, { x: px, y, z: pz })) continue;
    if (drownedNear(bot, { x: px, y, z: pz })) continue;
    if (scoutThreatBanned(course, { x: px, z: pz }, now)) continue;
    return { x: px, y, z: pz };
  }
  return null;
}
// A 14-18m dry hop plus the obstacle fan (±30/±60/±90 and a shortened 8-12m
// step). The list is ranked by distance to the intended cell, so the direct
// route wins whenever it is dry and the fan only bends around a bank/ridge.
function fanHop(bot, course, me, target, offsets = RECOVERY_FLANK_DEG, steps = RECOVERY_STEPS, compact = false, relax = 0) {
  const dx = Number(target?.x) - Number(me.x);
  const dz = Number(target?.z) - Number(me.z);
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 1) return null;
  const base = Math.atan2(dz, dx);
  const hint = Math.max(Number(me.y) || 64, Number(target?.y) || 64);
  const hill = scoutHillMode(course, me, target);
  const useSteps = compact ? SCOUT_COMPACT_STEPS : hill ? SHORELINE_HILL_STEPS : steps;
  let best = null;
  for (const deg of offsets) {
    const angle = base + (deg * Math.PI) / 180;
    for (const step of useSteps) {
      const use = Math.min(step, span);
      if (use < 6) continue;
      const x = Math.round(Number(me.x) + Math.cos(angle) * use);
      const z = Math.round(Number(me.z) + Math.sin(angle) * use);
      const cell = dryScoutCell(bot, course, x, z, hint, relax);
      if (!cell) continue;
      if (hillJumpBad(me, cell, hill, use)) continue;
      const score = Math.hypot(Number(cell.x) - Number(target.x), Number(cell.z) - Number(target.z))
        - (deg === 0 ? 1 : 0)
        + cellTerrainScore(bot, cell, me);
      if (!best || score < best.score) best = { ...cell, step: use, deg, score, hop: true, hill: hill || Math.abs(Number(cell.y) - Number(me.y)) >= 4 || Number(cell.y) >= 82 };
    }
  }
  return best;
}
function beaconHop(bot, course, me, beacon, relax = 0) {
  const dx = Number(beacon.x) - Number(me.x);
  const dz = Number(beacon.z) - Number(me.z);
  const span = Math.hypot(dx, dz);
  if (!Number.isFinite(span) || span <= 1) return null;
  const base = Math.atan2(dz, dx);
  const hint = Math.max(Number(me.y) || 64, Number(beacon.y) || 64);
  const hill = scoutHillMode(course, me, beacon);
  const useSteps = hill ? SHORELINE_HILL_STEPS : BEACON_STEPS;
  let best = null;
  for (const deg of BEACON_FLANK_DEG) {
    // The ray that just refused is banned from this stance: only a real
    // lateral fan (+-30/60/90) may answer a refused direct hop.
    if (beaconRayBanned(course, me, deg, beacon.key)) continue;
    const angle = base + (deg * Math.PI) / 180;
    for (const step of useSteps) {
      const use = Math.min(step, span);
      if (use < 6) continue;
      const x = Math.round(Number(me.x) + Math.cos(angle) * use);
      const z = Math.round(Number(me.z) + Math.sin(angle) * use);
      const cell = dryScoutCell(bot, course, x, z, hint, relax);
      if (!cell) continue;
      if (hillJumpBad(me, cell, hill, use)) continue;
      const drop = Math.max(0, Number(me.y) - Number(cell.y));
      const d = dist(cell, beacon) + Math.min(4, drop) * 1.5 + cellTerrainScore(bot, cell, me) * 0.1;
      if (!best || d < best.d) best = { ...cell, step: use, deg, d, hill: hill || Math.abs(Number(cell.y) - Number(me.y)) >= 4 || Number(cell.y) >= 82 };
    }
  }
  return best;
}
// The defense handler needs the live route target, not the old compass ray: a
// hurt on the way to the beacon carries the beacon's bearing and coordinates.
function beaconRouteTarget(me, beacon) {
  return {
    x: Number(beacon.x),
    y: Number(beacon.y),
    z: Number(beacon.z),
    bearing: scoutBearingTowards(me, beacon),
    beacon: true,
  };
}
// Surface lava is a source whose own column is open: the cell above is sky-lit
// air, or a leaf canopy (m2j3: leaves are not a roof, logs/wood/planks are).
// A cave lake has rock or 0-sky air above its sources and never reaches a
// beacon, so m1z holds before the cluster sample even runs.
function surfaceLavaSource(bot, block) {
  const p = posOf(block);
  if (!p) return false;
  const above = blockAt(bot, p.x, p.y + 1, p.z);
  if (!above) return false;
  const name = normalizeName(above.name);
  if (AIR_RE.test(name)) return Number(above.skyLight) >= 15;
  // m2j3: leaves are the only canopy the strict sky rule allows; a log, wood or
  // plank directly above a source is a roof.
  return LEAF_RE.test(name);
}
// State ids and names for the direct section pass. `matching` in mineflayer is
// called with a positionless palette probe, so every position-dependent test
// lives here instead: state id -> name is read from the registry.
const lavaStateCache = new WeakMap();
function lavaStateIds(bot) {
  const registry = bot?.registry;
  const lava = registry?.blocksByName?.lava;
  if (!registry?.blocksByStateId || !lava) return null;
  // m2j6: the filter reads this set once per saved source. Rebuilding a 16-id
  // Set per source (tens of thousands per solid mirror) was pure GC churn.
  let cached = lavaStateCache.get(registry);
  if (cached) return cached;
  const lo = Number(lava.minStateId);
  const hi = Number(lava.maxStateId);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) return null;
  const ids = new Set();
  for (let id = lo; id <= hi; id += 1) ids.add(id);
  const source = Number(lava.defaultState);
  cached = { ids, source: Number.isFinite(source) ? source : lo };
  lavaStateCache.set(registry, cached);
  return cached;
}
// m2j6: the truth for a saved source coordinate is the live chunk section, not
// a WeakRef identity. mineflayer@4.39.0 applies map_chunk in place on the same
// ChunkColumn object and block_change mutates a cell in place (blocks.js:50-64),
// so liveCol === ref.deref() proves nothing about the block. This O(1) read of
// the live state id (plus the strict sky test) catches both packet kinds.
// Returns: true (still a level-0 lava source), false (stale), undefined (no
// section API or registry, so the caller keeps the historical WeakRef fallback).
function liveLavaStateVerdict(bot, column, x, y, z) {
  if (!column || typeof column.getBlockStateId !== "function") return undefined;
  const states = lavaStateIds(bot);
  if (!states) return undefined;
  skyProbe.x = Math.floor(Number(x)) & 15;
  skyProbe.y = Math.floor(Number(y));
  skyProbe.z = Math.floor(Number(z)) & 15;
  let state = -1;
  try {
    state = column.getBlockStateId(skyProbe);
  } catch {
    return false;
  }
  // A block_change that turns the source into a flowing level is stale for a
  // beacon exactly like stone: the cursor only ever records level-0 sources.
  return Number(state) === states.source;
}
// Palette prefilter for one 4096-cell section: "skip" means not a single cell
// read, "scan" means the section holds lava and must be walked. prismarine-chunk
// uses a single-value container (palette undefined, one `value`) for uniform
// sections and an array palette for mixed ones; a direct/global palette cannot
// be prefiltered and falls through to scan.
function sectionHoldsLava(section, lavaIds) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) {
      if (lavaIds.has(palette[i])) return true;
    }
    return false;
  }
  const container = section?.data;
  if (container && typeof container.value === "number" && !Array.isArray(container.palette)) {
    return lavaIds.has(container.value);
  }
  return true;
}
function columnHasLight(column) {
  const sections = column?.skyLightSections;
  if (!Array.isArray(sections)) return false;
  for (let i = 0; i < sections.length; i += 1) {
    if (sections[i] !== null && sections[i] !== undefined) return true;
  }
  return false;
}
function darkSkySection(column, index) {
  const s = column?.skyLightSections;
  if (!Array.isArray(s) || s.length < column.sections.length + 2) return false;
  const zero = (x) => Boolean(x && x.data && typeof x.data.length === "number" && x.data.length > 0 && !x.data.some((v) => v));
  return Boolean(zero(s[index + 1]) && zero(s[index + 2]));
}
const transparentIdCache = new WeakMap();
// Reused probe object for the strict sky scan (the column API reads x/y/z
// immediately and never retains the argument).
const skyProbe = { x: 0, y: 0, z: 0 };
// Air and leaves are the only blocks the strict sky test may skip. Every state
// of every air/leaf block is registered, so the column scan compares integers.
function transparentStateIds(bot) {
  const registry = bot?.registry;
  if (!registry?.blocksByName) return new Set([0]);
  let ids = transparentIdCache.get(registry);
  if (ids) return ids;
  ids = new Set();
  for (const block of Object.values(registry.blocksByName)) {
    if (!block || !(AIR_RE.test(normalizeName(block.name)) || LEAF_RE.test(normalizeName(block.name)))) continue;
    const lo = Number(block.minStateId);
    const hi = Number(block.maxStateId);
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi < lo) continue;
    for (let id = lo; id <= hi; id += 1) ids.add(id);
  }
  transparentIdCache.set(registry, ids);
  return ids;
}
function sectionSkyTransparent(section, transparent) {
  const palette = section?.palette;
  if (Array.isArray(palette)) {
    for (let i = 0; i < palette.length; i += 1) {
      if (!transparent.has(palette[i])) return false;
    }
    return true;
  }
  const container = section?.data;
  if (container && typeof container.value === "number") return transparent.has(container.value);
  return false;
}
// The open-sky test for a column read. Coordinates are chunk-local x/z with an
// absolute y: that is what prismarine-chunk's getBlockStateId/getSkyLight
// expect (bot.world.getBlock does the x/z masking before it calls in).
// m2j3: only air and leaves may stand above a source. Any solid block — stone,
// dirt, planks, logs, wood, stems — is a roof, and the column is walked to the
// top of the loaded chunk (no +64 cut, so a roof at +65 still rejects). With
// real light data a pitch-dark cell directly above the source is a roof too.
// Uniform/palette-clean sections are skipped without reading a single cell.
// Returns null when the time budget expired before the verdict; the caller
// rewinds its cursor onto the same source and resumes next call.
// m2j7: allocation-free sky budget. The old per-call `expired` closure and the
// `skyLightSections.some(arrow)` allocated 16k closures/arrays per mirror scan,
// which fed scavenges inside measured calls. A module-level counter is safe:
// columnSkyOpen is synchronous and never re-entered.
let skyLocalTicks = 0;
function skyExpired(budget, deadline) {
  if (budget) {
    budget.ticks += 1;
    return (budget.ticks & 63) === 0 && (budget.ticks >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline);
  }
  skyLocalTicks += 1;
  return (skyLocalTicks & 63) === 0 && (skyLocalTicks >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline);
}
function columnSkyOpen(bot, column, lx, y, lz, deadline = Infinity, budget = null) {
  // m2j6: one shared tick counter for the whole call. The old per-section
  // clock read ran once per source section (thousands of reads per call); the
  // audit asks for one check per 64 iterations.
  skyLocalTicks = 0;
  const transparent = transparentStateIds(bot);
  const minY = Number(column.minY ?? -64);
  const topY = minY + Number(column.worldHeight ?? 384) - 1;
  const sections = Array.isArray(column.sections) ? column.sections : null;
  let yy = y + 1;
  while (yy <= topY) {
    const index = (yy - minY) >> 4;
    const base = minY + index * 16;
    const end = Math.min(topY, base + 15);
    const section = sections ? sections[index] : null;
    if (sections && (!section || sectionSkyTransparent(section, transparent))) {
      if (skyExpired(budget, deadline)) return null;
      yy = end + 1;
      continue;
    }
    for (; yy <= end; yy += 1) {
      if (skyExpired(budget, deadline)) return null;
      let state = -1;
      skyProbe.x = lx;
      skyProbe.y = yy;
      skyProbe.z = lz;
      try {
        state = column.getBlockStateId(skyProbe);
      } catch {
        return false;
      }
      if (!transparent.has(state)) return false;
    }
  }
  return true;
}
// m2j4: a resumable scanner. `columns` holds coordinates only — never live
// column objects — because a chunk can unload between two cursor calls. Every
// resume re-reads the column from bot.world.getColumn(cx, cz); the cursor
// (col/sec/ly/lz/lx) and accumulated sources live in the per-bot scan state, so
// a budget cut continues where it stopped instead of restarting at chunk 0.
function lavaScanColumns(me) {
  const columns = [];
  const cx0 = Math.floor((Number(me.x) - FAR_LAVA_SCAN_RADIUS) / 16);
  const cx1 = Math.floor((Number(me.x) + FAR_LAVA_SCAN_RADIUS) / 16);
  const cz0 = Math.floor((Number(me.z) - FAR_LAVA_SCAN_RADIUS) / 16);
  const cz1 = Math.floor((Number(me.z) + FAR_LAVA_SCAN_RADIUS) / 16);
  for (let cx = cx0; cx <= cx1; cx += 1) {
    for (let cz = cz0; cz <= cz1; cz += 1) {
      // sqrt(8^2+8^2) = 11.3 covers the far corner of the column box
      const d = Math.hypot(cx * 16 + 8 - Number(me.x), cz * 16 + 8 - Number(me.z));
      if (d - 12 > FAR_LAVA_SCAN_RADIUS) continue;
      columns.push({ cx, cz, d });
    }
  }
  // Nearest chunks first: a budget cut keeps the close half of the search.
  columns.sort((a, b) => a.d - b.d);
  return columns;
}
function newLavaScan(me) {
  return {
    pos: { x: Number(me.x), y: Number(me.y), z: Number(me.z) },
    columns: null,
    col: 0,
    sec: 0,
    ly: 0,
    lz: 0,
    lx: 0,
    tick: 0,
    // m2j5: explicit finalization phases instead of the overloaded `done` flag.
    // fidx resets only on the first columns -> filter transition; an interrupted
    // filter resumes monotonically (the 225-chunk mirror never restarts at 0).
    phase: "columns",
    // WeakRefs of every scanned column, keyed by chunk. A chunk unloaded or
    // replaced in place invalidates its cached sources without pinning the old
    // column in memory (a strong ref would keep an unloaded 4MB chunk alive).
    columnRefs: new Map(),
    columnSources: new Map(),
    rawByChunk: new Map(),
    // Chunks whose column vanished or was replaced; their sources never reach
    // a candidate list again.
    deadChunks: new Set(),
    // m2j7: chunk revisions captured when the column was read. A packet that
    // mutates or replaces the chunk later bumps the bot-level counter and puts
    // the chunk into the dirty recheck instead of a silent trust.
    chunkRevs: new Map(),
    touchedChunks: new Set(),
    dirtyChunks: new Set(),
    dirtyNow: null,
    recheckIdx: 0,
    rebuildDirty: null,
    // m2j4: the DSU lives in typed arrays (external memory); a 57k-source
    // solid mirror in plain arrays was promoted to old space and a
    // Mark-Compact could land inside a measured call. `count` is the logical
    // length and the backing stores are reused across scans.
    count: 0,
    capacity: 0,
    sourceX: new Float64Array(0),
    sourceY: new Float64Array(0),
    sourceZ: new Float64Array(0),
    // Chunk keys that contributed a source, so the final pass can drop a lake
    // whose chunks were unloaded while the cursor was still walking.
    chunks: new Set(),
    parent: new Int32Array(0),
    size: new Int32Array(0),
    sumX: new Float64Array(0),
    sumY: new Float64Array(0),
    sumZ: new Float64Array(0),
    // 2x2x1 buckets as intrusive linked lists (bucket key -> newest source,
    // source -> previous source in the same bucket) in a preallocated
    // open-addressing table. A growing Map here kept triggering V8 GC inside
    // measured calls on solid mirrors.
    bucketCap: 0,
    bucketMask: 0,
    bucketCount: 0,
    bucketKeys: null,
    bucketHeads: null,
    next: new Int32Array(0),
    big: new Set(),
    filtered: null,
    fidx: 0,
    // m2j6: after the monotonic filter cursor completes, every source already
    // in the filtered DSU is re-validated. A chunk that changed after its
    // source was accepted forces a rebuild from the saved source list; fidx
    // itself never moves backwards.
    revalidateIdx: 0,
    rebuildIdx: 0,
    // m2j6: a resumable backing-store growth. The 9 DSU arrays of a 225-chunk
    // mirror are ~4.5MB; allocating them in one measured slice inflated that
    // call (and its GC) past the audit's 18ms ceiling. The prepare phase grows
    // one array per budget check.
    growPlan: null,
  };
}
// m2j6: clear the logical DSU state but keep the typed arrays and bucket table.
// A completed scan resets in place; re-faulting the 4-8MB of backing pages for
// every new pass was the largest single call on the 225-chunk mirror.
function clearLavaDsu(scan, me = null) {
  if (me && scan.pos) {
    scan.pos.x = Number(me.x);
    scan.pos.y = Number(me.y);
    scan.pos.z = Number(me.z);
  }
  scan.col = 0;
  scan.sec = 0;
  scan.ly = 0;
  scan.lz = 0;
  scan.lx = 0;
  scan.tick = 0;
  scan.count = 0;
  scan.chunks.clear();
  scan.columnRefs.clear();
  scan.columnSources.clear();
  scan.rawByChunk.clear();
  scan.deadChunks.clear();
  scan.chunkRevs.clear();
  scan.touchedChunks.clear();
  scan.dirtyChunks.clear();
  scan.dirtyNow = null;
  scan.recheckIdx = 0;
  scan.rebuildDirty = null;
  scan.bucketCount = 0;
  if (scan.bucketHeads) scan.bucketHeads.fill(-1);
  scan.big.clear();
  scan.revalidateIdx = 0;
  scan.rebuildIdx = 0;
  scan.growPlan = null;
  return scan;
}
function resetLavaScan(scan, me) {
  clearLavaDsu(scan, me);
  scan.columns = null;
  scan.phase = "columns";
  if (scan.filtered) clearLavaDsu(scan.filtered);
  scan.fidx = 0;
  return scan;
}
const lavaScans = new WeakMap();
const lavaStateScans = new WeakMap();
// Read-only cursor view for the regression tests: fidx must never go backwards
// while a scan is invalidated by an unload or an in-place chunk replacement.
export function lavaScanDiagnostics(bot) {
  const scan = lavaScans.get(bot);
  if (!scan) return null;
  return {
    phase: scan.phase,
    fidx: scan.fidx,
    count: scan.count,
    filtered: scan.filtered ? scan.filtered.count : 0,
    big: scan.filtered ? scan.filtered.big.size : 0,
    dead: scan.deadChunks.size,
    touched: scan.touchedChunks.size,
    revalidateIdx: scan.revalidateIdx,
    recheckIdx: scan.recheckIdx,
    dirty: scan.dirtyChunks.size + (scan.dirtyNow ? scan.dirtyNow.size : 0),
  };
}
function lavaScanFor(bot, me, state) {
  const scoped = state && typeof state === "object";
  const scan = (scoped ? lavaStateScans : lavaScans).get(scoped ? state : bot);
  if (!scan) {
    const fresh = newLavaScan(me);
    (scoped ? lavaStateScans : lavaScans).set(scoped ? state : bot, fresh);
    lavaScans.set(bot, fresh);
    return fresh;
  }
  if (scoped) lavaScans.set(bot, scan);
  // m2j13: keep an unfinished scan cursor across movement; only a done pass restarts.
  if (scan.phase === "done") {
    return resetLavaScan(scan, me);
  }
  return scan;
}
function lavaScanState(bot, state) {
  const scan = (state && typeof state === "object" ? lavaStateScans.get(state) : null) || lavaScans.get(bot) || null;
  if (scan) lavaScans.set(bot, scan);
  return scan;
}
function lavaScanRoot(scan, index) {
  let root = index;
  while (scan.parent[root] !== root) {
    scan.parent[root] = scan.parent[scan.parent[root]];
    root = scan.parent[root];
  }
  return root;
}
function unionLavaCluster(scan, a, b) {
  let ra = lavaScanRoot(scan, a);
  let rb = lavaScanRoot(scan, b);
  if (ra === rb) return ra;
  if (scan.size[ra] < scan.size[rb]) {
    const swap = ra;
    ra = rb;
    rb = swap;
  }
  scan.parent[rb] = ra;
  scan.size[ra] += scan.size[rb];
  scan.sumX[ra] += scan.sumX[rb];
  scan.sumY[ra] += scan.sumY[rb];
  scan.sumZ[ra] += scan.sumZ[rb];
  scan.big.delete(rb);
  if (scan.size[ra] >= FAR_LAVA_CLUSTER_MIN) scan.big.add(ra);
  return ra;
}
// Incremental connected components with strict Manhattan connectivity
// (|dx| + |dz| <= 2 and |dy| <= 1): (1,0), (1,1) and (2,0) join a cluster, a
// (2,2) diagonal chain stays single sources. Buckets are 2x2x1 and every
// neighbour is re-checked against the real distance. Sources are kept in flat
// number arrays and the bucket key is numeric: no per-source object or
// 27-string allocation burst (the old allocator fed 100-200ms GC pauses).
const LAVA_BUCKET_X = 1048576;
const LAVA_BUCKET_Y = 1024;
// Chunk coordinates are signed; a plain cx*65536+cz key decodes negative z as
// a different chunk. Bias both axes so the key is a non-negative integer.
const CHUNK_KEY_BIAS = 32768;
function lavaChunkKey(cx, cz) {
  return (cx + CHUNK_KEY_BIAS) * 65536 + (cz + CHUNK_KEY_BIAS);
}
function lavaChunkKeyParts(key) {
  const z = key % 65536;
  return { cx: (key - z) / 65536 - CHUNK_KEY_BIAS, cz: z - CHUNK_KEY_BIAS };
}
// m2j7: revision counters at the bot level. mineflayer@4.39.0 applies map_chunk
// in place and block_change mutates a cell on the same ChunkColumn, so column
// identity alone cannot tell whether an accepted source is still the block that
// was read. Load/unload/mutation packets bump a per-chunk counter; every scan
// records the revision of each chunk it read, and a changed chunk is rechecked
// instead of being silently trusted (the late-dead 225-chunk mirror returned
// 39428 pre-unload sources instead of 38660).
const chunkRevisionState = new WeakMap();
function chunkRevisionStore(bot) {
  let store = chunkRevisionState.get(bot);
  if (!store) {
    store = { revisions: new Map(), bound: false, cleanup: null };
    chunkRevisionState.set(bot, store);
  }
  return store;
}
function chunkRevisionAt(bot, cx, cz) {
  const store = chunkRevisionState.get(bot);
  if (!store) return 0;
  return store.revisions.get(lavaChunkKey(cx, cz)) || 0;
}
function bumpChunkRevision(bot, cx, cz) {
  const x = Number(cx);
  const z = Number(cz);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return;
  const store = chunkRevisionStore(bot);
  const key = lavaChunkKey(x, z);
  store.revisions.set(key, (store.revisions.get(key) || 0) + 1);
}
function bumpChunkAt(bot, x, z) {
  const bx = Number(x);
  const bz = Number(z);
  if (!Number.isFinite(bx) || !Number.isFinite(bz)) return;
  bumpChunkRevision(bot, Math.floor(bx / 16), Math.floor(bz / 16));
}
function installChunkRevisionListeners(bot) {
  const store = chunkRevisionStore(bot);
  if (store.bound) return store;
  store.bound = true;
  const attached = [];
  const on = (emitter, event, handler) => {
    if (!emitter || typeof emitter.on !== "function") return;
    try {
      emitter.on(event, handler);
      attached.push([emitter, event, handler]);
    } catch {
      /* a mock or a torn-down emitter */
    }
  };
  const world = bot?.world;
  on(world, "chunkColumnLoad", (corner) => bumpChunkAt(bot, corner?.x, corner?.z));
  on(world, "chunkColumnUnload", (corner) => bumpChunkAt(bot, corner?.x, corner?.z));
  on(world, "blockUpdate", (oldBlock) => {
    const p = oldBlock?.position || oldBlock;
    bumpChunkAt(bot, p?.x, p?.z);
  });
  const client = bot?._client;
  on(client, "map_chunk", (packet) => bumpChunkRevision(bot, packet?.x, packet?.z));
  on(client, "unload_chunk", (packet) => bumpChunkRevision(bot, packet?.chunkX, packet?.chunkZ));
  on(client, "block_change", (packet) => {
    const p = packet?.location;
    bumpChunkAt(bot, p?.x, p?.z);
  });
  on(client, "multi_block_change", (packet) => {
    const coordinates = packet?.chunkCoordinates;
    if (coordinates) bumpChunkRevision(bot, coordinates.x, coordinates.z);
    else bumpChunkRevision(bot, packet?.chunkX, packet?.chunkZ);
  });
  store.cleanup = () => {
    for (const [emitter, event, handler] of attached) {
      try {
        emitter.removeListener?.(event, handler);
      } catch {
        /* emitter already torn down */
      }
    }
    attached.length = 0;
    store.bound = false;
    store.cleanup = null;
  };
  if (typeof bot?.once === "function") {
    try {
      bot.once("end", store.cleanup);
    } catch {
      /* mock bot without lifecycle */
    }
  }
  return store;
}
function scanChunkIsDirty(bot, scan, chunkKey) {
  const { cx, cz } = lavaChunkKeyParts(chunkKey);
  let column = null;
  try {
    column = bot?.world?.getColumn?.(cx, cz) || null;
  } catch {
    column = null;
  }
  if (!column) return true;
  return chunkRevisionAt(bot, cx, cz) !== (scan.chunkRevs.get(chunkKey) || 0);
}
function collectDirtyScanChunks(bot, scan, deadline) {
  const dirty = new Set(scan.dirtyChunks);
  let checked = 0;
  for (const chunkKey of scan.touchedChunks) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    checked += 1;
    if (scan.deadChunks.has(chunkKey) || scanChunkIsDirty(bot, scan, chunkKey)) dirty.add(chunkKey);
  }
  return dirty;
}
function ensureLavaCapacity(scan, needed) {
  if (scan.capacity >= needed) return;
  let capacity = scan.capacity || 8192;
  while (capacity < needed) capacity *= 2;
  const grow = (array, Type) => {
    const next = new Type(capacity);
    next.set(array.subarray(0, scan.count));
    return next;
  };
  scan.sourceX = grow(scan.sourceX, Float64Array);
  scan.sourceY = grow(scan.sourceY, Float64Array);
  scan.sourceZ = grow(scan.sourceZ, Float64Array);
  scan.parent = grow(scan.parent, Int32Array);
  scan.size = grow(scan.size, Int32Array);
  scan.sumX = grow(scan.sumX, Float64Array);
  scan.sumY = grow(scan.sumY, Float64Array);
  scan.sumZ = grow(scan.sumZ, Float64Array);
  scan.next = grow(scan.next, Int32Array);
  scan.capacity = capacity;
}
// m2j6: resumable variant of ensureLavaCapacity. One typed array is allocated
// per budget check, so the prepare slice after the cursor can never grow into
// the audit's 18ms ceiling. The logical capacity only advances once all nine
// arrays are in place; addLavaSource never runs during prepare.
const LAVA_DSO_ARRAYS = [
  ["sourceX", Float64Array], ["sourceY", Float64Array], ["sourceZ", Float64Array],
  ["parent", Int32Array], ["size", Int32Array],
  ["sumX", Float64Array], ["sumY", Float64Array], ["sumZ", Float64Array],
  ["next", Int32Array],
];
function prepareLavaCapacity(scan, needed, deadline) {
  let capacity = scan.capacity || 8192;
  while (capacity < needed) capacity *= 2;
  if (scan.capacity >= capacity) {
    scan.growPlan = null;
    return true;
  }
  if (!scan.growPlan || scan.growPlan.capacity !== capacity) {
    scan.growPlan = { capacity, idx: 0 };
  }
  const plan = scan.growPlan;
  // Small backing stores (a compact lake) are allocated in this call so the
  // audit's three-call lake scan still holds. Only a large mirror reservation
  // is sliced one array per call, which keeps its cold slice under 18ms.
  const perCall = capacity > 8192 ? 1 : LAVA_DSO_ARRAYS.length;
  let allocated = 0;
  while (plan.idx < LAVA_DSO_ARRAYS.length && allocated < perCall) {
    if (performance.now() >= deadline) return false;
    const [key, Type] = LAVA_DSO_ARRAYS[plan.idx];
    const next = new Type(capacity);
    next.set(scan[key].subarray(0, scan.count));
    scan[key] = next;
    plan.idx += 1;
    allocated += 1;
  }
  if (plan.idx < LAVA_DSO_ARRAYS.length) return false;
  scan.capacity = capacity;
  scan.growPlan = null;
  return true;
}
function bucketHash(key) {
  const lo = key % 4294967296;
  const hi = Math.floor(key / 4294967296);
  let h = Math.imul(lo | 0, 0x9E3779b1) ^ Math.imul(hi | 0, 0x85ebca77);
  h ^= h >>> 15;
  return h >>> 0;
}
// m2j7: a fixed-size chained table instead of a growing open-addressing one.
// Growing a 65k->131k table inside a scan call rehashed every slot and took
// 137ms on an interpreter, which no deadline check can interrupt. The table is
// sized once from the scan's worst-case source count and never rehashes; a slot
// may hold sources of several keys, and addLavaSource's real distance test
// filters them, so collision handling stays exact.
function ensureBucketTable(scan, needed) {
  if (scan.bucketCap) return;
  // A 131k-slot table took 128ms to allocate+fill on an interpreter. 16k slots
  // (64KB) keeps the allocation far below the 18ms ceiling; the chained table
  // tolerates load > 1 and the distance test keeps each lookup exact.
  let capacity = 1024;
  while (capacity < 65536 && capacity * 2 < needed) capacity *= 2;
  scan.bucketKeys = null;
  scan.bucketHeads = new Int32Array(capacity).fill(-1);
  scan.bucketCap = capacity;
  scan.bucketMask = capacity - 1;
  scan.bucketCount = 0;
}
function bucketFind(scan, key) {
  return scan.bucketHeads[bucketHash(key) & scan.bucketMask];
}
function bucketSet(scan, key, head) {
  scan.bucketHeads[bucketHash(key) & scan.bucketMask] = head;
}
function addLavaSource(scan, x, y, z) {
  if (!scan.bucketCap) ensureBucketTable(scan, Math.max(1024, (scan.columns?.length || 0) * 256));
  const index = scan.count;
  ensureLavaCapacity(scan, index + 1);
  scan.count = index + 1;
  scan.sourceX[index] = x;
  scan.sourceY[index] = y;
  scan.sourceZ[index] = z;
  scan.parent[index] = index;
  scan.size[index] = 1;
  scan.sumX[index] = x;
  scan.sumY[index] = y;
  scan.sumZ[index] = z;
  scan.next[index] = -1;
  const baseKey = Math.floor(x / FAR_LAVA_CLUSTER_DXZ) * LAVA_BUCKET_X + Math.floor(y) * LAVA_BUCKET_Y + Math.floor(z / FAR_LAVA_CLUSTER_DXZ);
  let root = index;
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dz = -1; dz <= 1; dz += 1) {
        for (let other = bucketFind(scan, baseKey + dx * LAVA_BUCKET_X + dy * LAVA_BUCKET_Y + dz); other >= 0; other = scan.next[other]) {
          if (Math.abs(x - scan.sourceX[other]) + Math.abs(z - scan.sourceZ[other]) > FAR_LAVA_CLUSTER_DXZ) continue;
          if (Math.abs(y - scan.sourceY[other]) > FAR_LAVA_CLUSTER_DY) continue;
          root = unionLavaCluster(scan, root, other);
        }
      }
    }
  }
  // Push the source onto its bucket slot's intrusive list.
  scan.next[index] = bucketFind(scan, baseKey);
  bucketSet(scan, baseKey, index);
}
function lavaScanCandidates(scan, deadline = Infinity, { collectSources = false } = {}) {
  const candidates = [];
  let roots = 0;
  for (const root of scan.big) {
    if ((roots & 63) === 0 && (roots >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline)) return { candidates, complete: false };
    roots += 1;
    if (scan.parent[root] !== root) continue;
    const count = scan.size[root];
    if (count < FAR_LAVA_CLUSTER_MIN) continue;
    const x = Math.round(scan.sumX[root] / count);
    const y = Math.round(scan.sumY[root] / count);
    const z = Math.round(scan.sumZ[root] / count);
    candidates.push({ x, y, z, count, key: `${Math.round(x / 8)},${Math.round(z / 8)}`, root });
  }
  // m2j7: every candidate carries a capped source sample. The old code skipped
  // candidates > 4096 sources entirely, which left liveBeaconSources() without a
  // source list and silently validated a huge cluster as healthy forever. The
  // cap keeps the push cheap on a 57k mirror while still giving a 4102-source
  // cluster 4096 coordinates to live-check.
  if (collectSources && candidates.length) {
    const eligible = new Map();
    const cap = FAR_LAVA_BEACON_SOURCES_CAP * 3;
    for (const candidate of candidates) {
      // m2j7: preallocate the exact sample size (capped for a huge mirror) so
      // the measured candidate slice never grows a 12k-element array by push.
      candidate.sources = new Array(Math.min(cap, candidate.count * 3));
      candidate.sourceCount = 0;
      candidate.truncated = candidate.count > FAR_LAVA_BEACON_SOURCES_CAP;
      candidate.chunkRevs = [];
      eligible.set(candidate.root, candidate);
      delete candidate.root;
    }
    const chunkKeys = new Map();
    let remaining = candidates.length;
    for (let index = 0; index < scan.count && remaining > 0; index += 1) {
      if ((index & 63) === 0 && performance.now() >= deadline) return { candidates: [], complete: false };
      const root = lavaScanRoot(scan, index);
      const candidate = eligible.get(root);
      if (!candidate || candidate.sourceCount >= candidate.sources.length) continue;
      const sx = scan.sourceX[index];
      const sy = scan.sourceY[index];
      const sz = scan.sourceZ[index];
      const at = candidate.sourceCount;
      candidate.sources[at] = sx;
      candidate.sources[at + 1] = sy;
      candidate.sources[at + 2] = sz;
      candidate.sourceCount = at + 3;
      const chunkKey = lavaChunkKey(sx >> 4, sz >> 4);
      let keys = chunkKeys.get(root);
      if (!keys) {
        keys = new Set();
        chunkKeys.set(root, keys);
      }
      if (!keys.has(chunkKey)) {
        keys.add(chunkKey);
        candidate.chunkRevs.push([chunkKey, scan.chunkRevs.get(chunkKey) || 0]);
      }
      if (candidate.sourceCount >= candidate.sources.length) remaining -= 1;
    }
    // m2j7: a candidate whose sample is full needs no further roots; the old
    // loop still walked all 57k raw indices after the cap was reached.
    for (const candidate of candidates) {
      candidate.sources.length = candidate.sourceCount;
      delete candidate.sourceCount;
    }
  }
  return { candidates, complete: true };
}
// Direct pass over the chunk sections mineflayer already holds, nearest chunk
// first, inside an unconditional per-call budget. Only level-0 lava sources at
// y >= 30 survive; sections whose palette holds no lava state cost one palette
// loop. The cursor is advanced only over work that was really completed, so a
// budget cut resumes exactly on the next cell.
function scanLoadedLavaSources(bot, me, deadline, scan) {
  const world = bot?.world;
  const states = lavaStateIds(bot);
  if (!world || typeof world.getColumn !== "function" || !states) return null;
  if (!scan.columns) {
    scan.columns = lavaScanColumns(me);
    // m2j7: no one-shot 57k-slot DSU reservation. The old full-window reserve
    // (225 columns * 256) allocated ~3MB inside the first measured call even
    // when only 64 chunks were loaded, which was the cold-mirror 28ms spike.
    // The typed stores grow one array per call; only the small fixed bucket
    // table is sized here from the window's worst-case source count.
    const worstSources = scan.columns.length * 256;
    if (scan.bucketCap && scan.bucketCap < 65536 && scan.bucketCap * 2 < worstSources) {
      scan.bucketCap = 0;
      scan.bucketHeads = null;
    }
    ensureBucketTable(scan, worstSources);
  }
  const columns = scan.columns;
  const meX = Number(me.x);
  const meY = Number(me.y);
  const meZ = Number(me.z);
  const maxSq = FAR_LAVA_SCAN_RADIUS * FAR_LAVA_SCAN_RADIUS;
  // One reusable position object: 4096 object allocations per section were the
  // remaining GC source on a palette-loaded map.
  const cell = { x: 0, y: 0, z: 0 };
  // One shared clock budget for the cursor and every sky walk of this call.
  const callBudget = { ticks: 0 };
  const tickStart = scan.tick;
  let budgetHit = false;
  const resetCell = () => { scan.ly = 0; scan.lz = 0; scan.lx = 0; };
  while (scan.col < columns.length) {
    if (performance.now() >= deadline) { budgetHit = true; break; }
    const entry = columns[scan.col];
    // m2j4: never keep a live column between calls. A chunk that unloaded after
    // the previous cursor call is skipped here and its stale sources are
    // removed by the final loaded-chunk filter.
    let column = null;
    try {
      column = world.getColumn(entry.cx, entry.cz);
    } catch {
      column = null;
    }
    if (!column || !Array.isArray(column.sections)) {
      scan.sec = 0;
      resetCell();
      scan.col += 1;
      continue;
    }
    const chunkKey = lavaChunkKey(entry.cx, entry.cz);
    // m2j7: remember exactly which revision of this chunk was read. The capture
    // is synchronous with getColumn, so a packet that lands before the next
    // revalidate check is visible as a revision mismatch.
    scan.chunkRevs.set(chunkKey, chunkRevisionAt(bot, entry.cx, entry.cz));
    scan.touchedChunks.add(chunkKey);
    // m2j5: a column replaced at the same (cx, cz) invalidates every source the
    // cursor already collected there; the new column is re-walked from section 0
    // so the cache never mixes two different chunks.
    const previous = scan.columnRefs.get(chunkKey);
    if (previous && previous.deref() !== column) {
      scan.deadChunks.add(chunkKey);
      scan.sec = 0;
      resetCell();
    }
    if (!previous) scan.columnRefs.set(chunkKey, new WeakRef(column));
    else if (previous.deref() !== column) scan.columnRefs.set(chunkKey, new WeakRef(column));
    let columnRaw = scan.rawByChunk.get(chunkKey) || null;
    let columnSourceAdded = false;
    const minY = Number(column.minY ?? bot?.game?.minY ?? -64);
    const litColumn = columnHasLight(column);
    while (scan.sec < column.sections.length) {
      if (performance.now() >= deadline) { budgetHit = true; break; }
      const baseY = minY + scan.sec * 16;
      const section = column.sections[scan.sec];
      // Not one cell read below the surface floor or in a lava-free palette.
      if (baseY + 15 < FAR_LAVA_MIN_Y || !section || typeof section.get !== "function" || !sectionHoldsLava(section, states.ids)) {
        scan.sec += 1;
        resetCell();
        continue;
      }
      if (litColumn && darkSkySection(column, scan.sec)) { scan.sec += 1; resetCell(); continue; }
      // m2j7: reserve this section's worst-case 4096 source slots one typed
      // array at a time. A cut here leaves the section cursor untouched; the
      // next call finishes the growth before reading a single cell.
      if (scan.capacity < scan.count + 4096 && !prepareLavaCapacity(scan, scan.count + 4096, deadline)) {
        budgetHit = true;
        break;
      }
      for (; scan.ly < 16 && !budgetHit; scan.ly += 1) {
        const y = baseY + scan.ly;
        if (y < FAR_LAVA_MIN_Y) {
          scan.lz = 0;
          scan.lx = 0;
          continue;
        }
        for (; scan.lz < 16 && !budgetHit; scan.lz += 1) {
          for (; scan.lx < 16; scan.lx += 1) {
            scan.tick += 1;
            // m2j7: the audit cadence is one clock read per 64 iterations,
            // plus a hard per-call iteration cap for coarse-clock platforms.
            if (
              (scan.tick & 63) === 0
              && (scan.tick - tickStart >= FAR_LAVA_SCAN_MAX_WORK || callBudget.ticks >= FAR_LAVA_SCAN_MAX_WORK || performance.now() >= deadline)
            ) {
              budgetHit = true;
              break;
            }
            cell.x = scan.lx;
            cell.y = scan.ly;
            cell.z = scan.lz;
            if (section.get(cell) !== states.source) continue;
            const x = entry.cx * 16 + scan.lx;
            const z = entry.cz * 16 + scan.lz;
            const dx = x - meX;
            const dy = y - meY;
            const dz = z - meZ;
            const d2 = dx * dx + dy * dy + dz * dz; if (d2 > maxSq) continue;
            if (!columnRaw) scan.rawByChunk.set(chunkKey, columnRaw = []);
            let dup = false; for (let ii = 0; !dup && ii < columnRaw.length; ii += 4) dup = columnRaw[ii] === x && columnRaw[ii + 1] === y && columnRaw[ii + 2] === z;
            if (!dup) { if (columnRaw.length < FAR_LAVA_RAW_CHUNK_CAP * 4) { columnRaw.push(x, y, z, d2); if (columnRaw.length === 4 || d2 > columnRaw.wd) { columnRaw.wd = d2; columnRaw.w = columnRaw.length - 1; } }
            else if (d2 < columnRaw.wd) { columnRaw[columnRaw.w - 3] = x; columnRaw[columnRaw.w - 2] = y; columnRaw[columnRaw.w - 1] = z; columnRaw[columnRaw.w] = d2; columnRaw.w = 3; columnRaw.wd = columnRaw[3]; for (let ii = 7; ii < columnRaw.length; ii += 4) if (columnRaw[ii] > columnRaw.wd) { columnRaw.w = ii; columnRaw.wd = columnRaw[ii]; } } }
            const open = columnSkyOpen(bot, column, scan.lx, y, scan.lz, deadline, callBudget);
            if (open === null) { budgetHit = true; break; }
            if (!open) continue;
            addLavaSource(scan, x, y, z);
            scan.columnSources.set(chunkKey, (scan.columnSources.get(chunkKey) || 0) + 1);
            if (!columnSourceAdded) {
              scan.chunks.add(chunkKey);
              columnSourceAdded = true;
            }
          }
          if (budgetHit) break;
          scan.lx = 0;
        }
        if (budgetHit) break;
        scan.lz = 0;
        scan.lx = 0;
      }
      if (budgetHit) break;
      scan.ly = 0;
      scan.lz = 0;
      scan.lx = 0;
      scan.sec += 1;
    }
    if (budgetHit) break;
    scan.sec = 0;
    scan.ly = 0;
    scan.lz = 0;
    scan.lx = 0;
    scan.col += 1;
  }
  const cursorDone = !budgetHit && scan.col >= columns.length;
  if (cursorDone && scan.phase === "columns") {
    // m2j6: the filter DSU is sized from the final source count, and that
    // allocation (tens of MB on a solid mirror) is spread over the prepare
    // phase instead of landing in this measured cursor slice.
    scan.phase = "prepare";
    if (scan.filtered) clearLavaDsu(scan.filtered);
    else scan.filtered = newLavaScan(scan.pos);
    scan.fidx = 0;
  }
  return { complete: cursorDone };
}
// m2j6: budgeted filter preparation. The target capacity is the whole scanned
// source list; a solid 225-chunk mirror reserves ~6MB here. Each call allocates
// one array per clock check, so the transition call (which used to allocate all
// of it after the last cursor slice) stays far below the 18ms ceiling.
function prepareFilteredLavaScan(scan, deadline) {
  if (!scan.filtered) scan.filtered = newLavaScan(scan.pos);
  const filtered = scan.filtered;
  const needed = Math.max(64, scan.count);
  if (!prepareLavaCapacity(filtered, needed, deadline)) return null;
  if (performance.now() >= deadline) return null;
  if (filtered.bucketCap && filtered.bucketCap < 65536 && filtered.bucketCap * 2 < needed) {
    filtered.bucketCap = 0;
    filtered.bucketHeads = null;
  }
  ensureBucketTable(filtered, needed);
  scan.fidx = 0;
  scan.phase = "filter";
  return scan;
}
// m2j5: re-check every scanned column against its WeakRef before any candidate
// is emitted. A chunk unloaded or replaced at the same (cx, cz) invalidates its
// cached sources immediately; they can never reach a partial or complete list.
// Returns -1 when the ref sweep itself hit the deadline (the caller then reports
// no candidates instead of risking a stale one).
function refreshScannedLavaColumns(bot, scan, deadline) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function" || scan.columnRefs.size === 0) return 0;
  let stale = 0;
  let checked = 0;
  for (const [chunkKey, ref] of scan.columnRefs) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return -1;
    checked += 1;
    // Decode inline: an array allocation per column per call re-fired the GC
    // that the typed-array DSU removed.
    const z = chunkKey % 65536;
    const cx = (chunkKey - z) / 65536 - CHUNK_KEY_BIAS;
    const cz = z - CHUNK_KEY_BIAS;
    let column = null;
    try {
      column = world.getColumn(cx, cz);
    } catch {
      column = null;
    }
    if (column && ref.deref() === column) continue;
    scan.deadChunks.add(chunkKey);
    scan.columnRefs.delete(chunkKey);
    scan.columnSources.delete(chunkKey);
    stale += 1;
  }
  return stale;
}
function lavaColumnFresh(scan, column, cx, cz) {
  const chunkKey = lavaChunkKey(cx, cz);
  if (scan.deadChunks.has(chunkKey)) return false;
  const ref = scan.columnRefs.get(chunkKey);
  return !ref || ref.deref() === column;
}
// m2j4: the cursor may finish after chunks were unloaded. Before any candidate
// is emitted, rebuild the DSU from sources whose live chunk cell is still an
// open lava source. The pass is incremental (and budgeted), so a 57k-source
// mirror cannot blow the wall.
// m2j6: fidx is strictly monotonic. A chunk unloaded or replaced in place must
// never reset the cursor: the source is live-checked against the current column
// and simply skipped when stale. The WeakRef is only a cheap prefilter; the
// getBlockStateId read is the truth for map_chunk in-place and block_change.
function finalizeLoadedLavaScan(bot, scan, deadline) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") return scan;
  if (!scan.filtered) {
    scan.filtered = newLavaScan(scan.pos);
    // m2j6: reserve the whole DSU once so a solid mirror cannot trigger a GC
    // pause inside a measured slice while the filter grows it step by step.
    ensureLavaCapacity(scan.filtered, Math.max(64, scan.count));
    if (scan.filtered.bucketCap && scan.filtered.bucketCap < 65536 && scan.filtered.bucketCap * 2 < Math.max(64, scan.count)) {
      scan.filtered.bucketCap = 0;
      scan.filtered.bucketHeads = null;
    }
    ensureBucketTable(scan.filtered, Math.max(64, scan.count));
    scan.fidx = 0;
  }
  // Column objects repeat for every source of the same chunk; only that
  // one-entry cache remains. m2j7: the old sky verdict cache was keyed
  // (cx, sy, cz) and applied the first source's open sky to all 16 cells of the
  // chunk layer, so a roof over 15 sources still read 16/16. Sky is now read
  // for every source coordinate.
  let lastCx = NaN;
  let lastCz = NaN;
  let lastColumn = null;
  let lastFresh = false;
  const callBudget = { ticks: 0 };
  const fidxStart = scan.fidx;
  while (scan.fidx < scan.count) {
    if ((scan.fidx & 63) === 0 && (scan.fidx - fidxStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    const sx = scan.sourceX[scan.fidx];
    const sy = scan.sourceY[scan.fidx];
    const sz = scan.sourceZ[scan.fidx];
    const cx = sx >> 4;
    const cz = sz >> 4;
    if (cx !== lastCx || cz !== lastCz) {
      lastCx = cx;
      lastCz = cz;
      try {
        lastColumn = world.getColumn(cx, cz);
      } catch {
        lastColumn = null;
      }
      lastFresh = !!lastColumn && lavaColumnFresh(scan, lastColumn, cx, cz);
    }
    if (lastFresh) {
      const state = liveLavaStateVerdict(bot, lastColumn, sx, sy, sz);
      if (state === undefined) {
        // A mock column without getBlockStateId keeps the WeakRef fallback.
        addLavaSource(scan.filtered, sx, sy, sz); scan.filtered.chunkRevs.set(lavaChunkKey(cx, cz), scan.chunkRevs.get(lavaChunkKey(cx, cz)) || 0);
      } else if (state === true) {
        const sky = columnSkyOpen(bot, lastColumn, sx & 15, sy, sz & 15, deadline, callBudget);
        // A deadline cut leaves the cursor on this source: no verdict yet.
        if (sky === null) return null;
        if (sky) addLavaSource(scan.filtered, sx, sy, sz);
        if (sky) scan.filtered.chunkRevs.set(lavaChunkKey(cx, cz), scan.chunkRevs.get(lavaChunkKey(cx, cz)) || 0);
      }
    }
    scan.fidx += 1;
  }
  // Every accepted source is re-validated by revalidateFilteredLavaScan before
  // any candidate is emitted. A resumed revalidation keeps its own cursor.
  if (scan.phase === "filter") {
    scan.phase = "revalidate";
    scan.revalidateIdx = 0;
  }
  return scan.filtered;
}
function liveLavaSourceNow(bot, column, sx, sy, sz, deadline) {
  if (!column) return false;
  const state = liveLavaStateVerdict(bot, column, sx, sy, sz);
  if (state === undefined) return true;
  if (state === false) return false;
  const sky = columnSkyOpen(bot, column, sx & 15, sy, sz & 15, deadline);
  return sky === null ? null : sky;
}
// m2j6: the monotonic filter accepts a source when it is read. A chunk can be
// unloaded or replaced in place later in the same pass, leaving an accepted but
// now stale source in the filtered DSU. This pass re-reads every accepted
// source; the first stale one drops the DSU and rebuilds it from the immutable
// source list. Both cursors are monotonic and budgeted.
// m2j7: when no source was stale but a touched chunk's revision moved (map_chunk
// in place, block_change, unload), only the sources of those chunks are
// rechecked before cluster. Clean chunks are never walked again; a stale source
// still forces the rebuild, which trusts clean chunks and live-checks the dirty
// ones.
function revalidateFilteredLavaScan(bot, scan, deadline) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") {
    scan.phase = "cluster";
    return scan;
  }
  for (;;) {
    if (scan.phase === "revalidate") {
      let stale = false;
      const revalidateStart = scan.revalidateIdx;
      while (scan.revalidateIdx < scan.filtered.count) {
        if (
          (scan.revalidateIdx & 63) === 0
          && (scan.revalidateIdx - revalidateStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)
        ) return null;
        const index = scan.revalidateIdx;
        const sx = scan.filtered.sourceX[index];
        const sy = scan.filtered.sourceY[index];
        const sz = scan.filtered.sourceZ[index];
        let column = null;
        try {
          column = world.getColumn(sx >> 4, sz >> 4);
        } catch {
          column = null;
        }
        const live = liveLavaSourceNow(bot, column, sx, sy, sz, deadline);
        if (live === null) return null;
        if (!live) {
          stale = true;
          break;
        }
        scan.revalidateIdx += 1;
      }
      if (stale) {
        clearLavaDsu(scan.filtered);
        scan.rebuildIdx = 0;
        scan.rebuildDirty = null;
        scan.phase = "rebuild";
        continue;
      }
      const dirty = collectDirtyScanChunks(bot, scan, deadline);
      if (dirty === null) return null;
      if (dirty.size) {
        scan.dirtyNow = dirty;
        scan.recheckIdx = 0;
        scan.phase = "recheck";
        continue;
      }
      scan.phase = "cluster";
      return scan;
    }
    if (scan.phase === "recheck") {
      let stale = false;
      const dirty = scan.dirtyNow || new Set();
      const recheckStart = scan.recheckIdx;
      while (scan.recheckIdx < scan.filtered.count) {
        if (
          (scan.recheckIdx & 63) === 0
          && (scan.recheckIdx - recheckStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)
        ) return null;
        const index = scan.recheckIdx;
        const sx = scan.filtered.sourceX[index];
        const sy = scan.filtered.sourceY[index];
        const sz = scan.filtered.sourceZ[index];
        if (!dirty.has(lavaChunkKey(sx >> 4, sz >> 4))) {
          scan.recheckIdx += 1;
          continue;
        }
        let column = null;
        try {
          column = world.getColumn(sx >> 4, sz >> 4);
        } catch {
          column = null;
        }
        const live = liveLavaSourceNow(bot, column, sx, sy, sz, deadline);
        if (live === null) return null;
        if (!live) {
          stale = true;
          break;
        }
        scan.recheckIdx += 1;
      }
      if (stale) {
        scan.rebuildDirty = new Set(dirty);
        clearLavaDsu(scan.filtered);
        scan.rebuildIdx = 0;
        scan.phase = "rebuild";
        continue;
      }
      // Every accepted source of the changed chunks is still live; the clean
      // filtered sources were validated by the revalidate pass. Adopt the new
      // revisions so this verdict is not recomputed next call. A replaced chunk
      // that really still holds live sources loses its dead mark; a vanished
      // one leaves the touched set so the check cannot retrigger forever.
      for (const chunkKey of dirty) {
        const { cx, cz } = lavaChunkKeyParts(chunkKey);
        let column = null;
        try {
          column = world.getColumn(cx, cz);
        } catch {
          column = null;
        }
        if (!column) {
          scan.touchedChunks.delete(chunkKey);
          scan.chunkRevs.delete(chunkKey);
          scan.deadChunks.delete(chunkKey);
          continue;
        }
        scan.deadChunks.delete(chunkKey);
        const rev = chunkRevisionAt(bot, cx, cz);
        scan.chunkRevs.set(chunkKey, rev); scan.filtered.chunkRevs.set(chunkKey, rev);
      }
      scan.dirtyNow = null;
      scan.phase = "cluster";
      return scan;
    }
    if (scan.phase === "rebuild") {
      const dirty = scan.rebuildDirty;
      const rebuildStart = scan.rebuildIdx;
      while (scan.rebuildIdx < scan.count) {
        if (
          (scan.rebuildIdx & 63) === 0
          && (scan.rebuildIdx - rebuildStart >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)
        ) return null;
        const index = scan.rebuildIdx;
        const sx = scan.sourceX[index];
        const sy = scan.sourceY[index];
        const sz = scan.sourceZ[index];
        const cx = sx >> 4;
        const cz = sz >> 4;
        const chunkKey = lavaChunkKey(cx, cz);
        let column = null;
        try {
          column = world.getColumn(cx, cz);
        } catch {
          column = null;
        }
        if (column && lavaColumnFresh(scan, column, cx, cz)) {
          // m2j7: a clean chunk whose revision did not move was already fully
          // validated; only changed chunks need another live read.
          if (dirty && !dirty.has(chunkKey) && chunkRevisionAt(bot, cx, cz) === (scan.chunkRevs.get(chunkKey) || 0)) {
            addLavaSource(scan.filtered, sx, sy, sz); scan.filtered.chunkRevs.set(chunkKey, scan.chunkRevs.get(chunkKey) || 0);
          } else {
            const live = liveLavaSourceNow(bot, column, sx, sy, sz, deadline);
            if (live === null) return null;
            if (live) addLavaSource(scan.filtered, sx, sy, sz);
            if (live) scan.filtered.chunkRevs.set(chunkKey, scan.chunkRevs.get(chunkKey) || 0);
          }
        }
        scan.rebuildIdx += 1;
      }
      if (dirty) {
        for (const chunkKey of dirty) { const { cx, cz } = lavaChunkKeyParts(chunkKey); let column = null; try { column = world.getColumn(cx, cz); } catch { column = null; } if (!column) { scan.touchedChunks.delete(chunkKey); scan.chunkRevs.delete(chunkKey); scan.deadChunks.delete(chunkKey); scan.filtered.chunkRevs.delete(chunkKey); continue; } scan.deadChunks.delete(chunkKey); const rev = chunkRevisionAt(bot, cx, cz); scan.chunkRevs.set(chunkKey, rev); scan.filtered.chunkRevs.set(chunkKey, rev); }
        scan.rebuildDirty = null;
        scan.dirtyNow = null;
        scan.phase = "cluster";
        return scan;
      }
      scan.phase = "revalidate";
      scan.revalidateIdx = 0;
      continue;
    }
    return scan;
  }
}
function candidateChunkLoaded(bot, candidate) {
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") return true;
  try {
    return !!world.getColumn(Math.floor(Number(candidate.x) / 16), Math.floor(Number(candidate.z) / 16));
  } catch {
    return false;
  }
}
function startDirtyRecheck(scan, dirty) {
  scan.dirtyNow = dirty instanceof Set ? dirty : new Set(dirty);
  scan.recheckIdx = 0;
  scan.phase = "recheck";
}
// m2j7: a candidate's own chunks must still be loaded at the revision that was
// scanned before complete=true is handed out. The cluster pass can span several
// budgeted calls, so the boundary check from the end of revalidate is not enough.
function candidateLateDirtyChunks(bot, candidates, deadline) {
  const dirty = new Set();
  let checked = 0;
  for (const candidate of candidates) {
    const revs = candidate?.chunkRevs;
    if (!Array.isArray(revs) || revs.length === 0) {
      if (!candidateChunkLoaded(bot, candidate)) dirty.add(lavaChunkKey(Math.floor(Number(candidate.x) / 16), Math.floor(Number(candidate.z) / 16)));
      continue;
    }
    for (const entry of revs) {
      if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
      checked += 1;
      const chunkKey = Array.isArray(entry) ? entry[0] : entry;
      const revision = Array.isArray(entry) ? entry[1] : 0;
      const { cx, cz } = lavaChunkKeyParts(chunkKey);
      let column = null;
      try {
        column = bot?.world?.getColumn?.(cx, cz) || null;
      } catch {
        column = null;
      }
      if (!column || chunkRevisionAt(bot, cx, cz) !== revision) dirty.add(chunkKey);
    }
  }
  return dirty;
}
// mineflayer@4.39.0 contract: `matching` runs on a positionless palette probe
// (blocks.js:122-134), so it must stay position-independent; the position test
// belongs in `useExtraInfo`, which is only called on real blocks. Each returned
// position is re-validated, so a mock that ignores useExtraInfo still cannot
// turn a cave source into a beacon.
function fallbackLavaSources(bot, me) {
  if (typeof bot?.findBlocks !== "function") return null;
  let hits = [];
  try {
    hits = bot.findBlocks({
      matching: (block) => isLavaSource(block),
      useExtraInfo: (block) => surfaceLavaSource(bot, block),
      maxDistance: FAR_LAVA_SCAN_RADIUS,
      count: FAR_LAVA_SCAN_COUNT,
    }) || [];
  } catch {
    return null;
  }
  const seen = new Set();
  const sources = [];
  for (const hit of hits) {
    const p = posOf(hit);
    if (!p || p.y < FAR_LAVA_MIN_Y) continue;
    const key = `${p.x},${p.y},${p.z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const block = blockAt(bot, p.x, p.y, p.z) || hit;
    if (!surfaceLavaSource(bot, block)) continue;
    if (Math.hypot(p.x - Number(me.x), p.y - Number(me.y), p.z - Number(me.z)) > FAR_LAVA_SCAN_RADIUS) continue;
    sources.push(p);
  }
  return { sources, complete: true };
}
// One budgeted pass over the loaded chunks. A beacon is the centre of an open
// pool of >=8 sources at y >= 30; every cluster is returned so a banned mirror
// can never shadow another valid one. When the scan is still incomplete the
// candidates are partial evidence only — `complete` tells the caller.
export function farSurfaceLavaBeacons(bot, me, opts = {}) {
  if (!me) return { candidates: [], complete: true };
  installChunkRevisionListeners(bot);
  // The budget clock must be monotonic: Date.now() can freeze for tens of ms
  // during a CPU-bound scan in a virtualised runtime, so the deadline would
  // never fire and one call grew to 190-416ms.
  const callStart = performance.now();
  const budgetMs = Math.max(0.001, Math.min(Number(opts?.budgetMs) || FAR_LAVA_SCAN_BUDGET_MS, FAR_LAVA_SCAN_BUDGET_MS));
  const deadline = callStart + budgetMs;
  const scan = lavaScanFor(bot, me, opts?.state);
  const result = scanLoadedLavaSources(bot, me, deadline, scan);
  let candidates;
  let complete;
  if (!result) {
    // No section API (or registry): the findBlocks fallback is a single pass.
    // It is clustered through the same strict DSU so a (2,2) chain stays apart.
    const fallback = fallbackLavaSources(bot, me);
    if (!fallback) return { candidates: [], complete: true };
    const temp = newLavaScan(me);
    for (const source of fallback.sources) addLavaSource(temp, source.x, source.y, source.z);
    candidates = lavaScanCandidates(temp).candidates;
    complete = true;
  } else {
    // m2j6: no candidate is emitted before the live per-source filter finishes.
    // A partial cluster from the raw cursor DSU can still contain sources of a
    // chunk that was replaced in place, so partial evidence is no evidence.
    // m2j7: chunk revisions are checked at every phase boundary. A late unload,
    // map_chunk in place or block_change never completes the scan; its sources
    // are rechecked (and, if stale, the DSU is rebuilt) before any candidate.
    const refreshed = refreshScannedLavaColumns(bot, scan, deadline);
    let reported = null;
    if (refreshed < 0 || scan.phase === "columns") {
      candidates = [];
      complete = false;
    } else if (scan.phase === "prepare") {
      // m2j6: a large filter reservation (a solid mirror needs ~6MB of external
      // typed arrays) is its own slice, so a GC fired by the reservation never
      // stacks on top of filter work in the same measured call. Compact lakes
      // reserve only 0.5MB and filter immediately, keeping their scan at three
      // calls as the audit requires.
      const large = Math.max(64, scan.count) > FAR_LAVA_FILTER_OWN_SLICE;
      const prepared = prepareFilteredLavaScan(scan, deadline);
      if (large || !prepared) {
        candidates = [];
        complete = false;
      } else {
        const filtered = finalizeLoadedLavaScan(bot, scan, deadline);
        if (!filtered) {
          candidates = [];
          complete = false;
        } else if (revalidateFilteredLavaScan(bot, scan, deadline) && scan.phase === "cluster") {
          const dirty = collectDirtyScanChunks(bot, scan, deadline);
          if (dirty === null || dirty.size) {
            if (dirty) startDirtyRecheck(scan, dirty);
            candidates = [];
            complete = false;
          } else {
            reported = lavaScanCandidates(filtered, deadline, { collectSources: true });
            if (reported.complete) {
              const late = candidateLateDirtyChunks(bot, reported.candidates, deadline);
              if (late === null || late.size) {
                if (late) startDirtyRecheck(scan, late);
                candidates = [];
                complete = false;
              } else {
                candidates = reported.candidates;
                complete = true;
                scan.phase = "done";
              }
            } else {
              candidates = [];
              complete = false;
            }
          }
        } else {
          candidates = [];
          complete = false;
        }
      }
    } else {
      const filtered = finalizeLoadedLavaScan(bot, scan, deadline);
      if (!filtered) {
        candidates = [];
        complete = false;
      } else if (revalidateFilteredLavaScan(bot, scan, deadline) && scan.phase === "cluster") {
        const dirty = collectDirtyScanChunks(bot, scan, deadline);
        if (dirty === null || dirty.size) {
          if (dirty) startDirtyRecheck(scan, dirty);
          candidates = [];
          complete = false;
        } else {
          reported = lavaScanCandidates(filtered, deadline, { collectSources: true });
          if (reported.complete) {
            const late = candidateLateDirtyChunks(bot, reported.candidates, deadline);
            if (late === null || late.size) {
              if (late) startDirtyRecheck(scan, late);
              candidates = [];
              complete = false;
            } else {
              candidates = reported.candidates;
              complete = true;
              scan.phase = "done";
            }
          } else {
            candidates = [];
            complete = false;
          }
        }
      } else {
        candidates = [];
        complete = false;
      }
    }
    // m2j4: a partial cursor is not a verdict. Never hand back a centroid whose
    // chunk was unloaded in the meantime (the stale lake must not guide a hop).
    // m2j7: a candidate that carries its verified source chunks is already
    // live-checked chunk by chunk; its centroid may legitimately sit in a chunk
    // that just unloaded while 38,660 live sources remain. The centroid-only
    // check stays for a source-less (legacy) candidate.
    candidates = candidates.filter((candidate) =>
      (Array.isArray(candidate.chunkRevs) && candidate.chunkRevs.length > 0) || candidateChunkLoaded(bot, candidate)
    );
  }
  let filtered = 0;
  if (opts?.state) { const st = opts.state, now = Date.now(), course = st._portalLavaCourse, before = candidates.length; candidates = candidates.filter((candidate) => candidate && !beaconKeyBanned(st, course, candidate.key, me, now) && !poolBanNear(st, candidate, now) && !shorePointBanned(st, candidate, now) && !beaconProximityBan(st, candidate, now)); filtered = before - candidates.length; }
  candidates.sort((a, b) => dist(me, a) - dist(me, b));
  // A completed pass is a snapshot: the next call resets this scan object in
  // place (arrays and buckets are reused, no fresh multi-megabyte DSU).
  return { candidates, complete, filtered };
}
// m2j3: a lake banned by the near shore approach must not come back as a far
// beacon. Pool keys are the 8m grid cells from lava-mold.js, so a ban covers
// the pool radius (12-16m) around the key's centre.
function poolBanNear(state, point, now = Date.now()) {
  const bans = state?._portalPoolBans;
  if (!bans || typeof bans !== "object") return false;
  for (const [key, until] of Object.entries(bans)) {
    if (!(Number(until) > now)) continue;
    if (Number(state?._portalPoolApproachBans?.[key]) > now) continue;
    const [bx, bz] = String(key).split(",").map(Number);
    if (!Number.isFinite(bx) || !Number.isFinite(bz)) continue;
    if (Math.hypot(Number(point.x) - bx * 8, Number(point.z) - bz * 8) <= FAR_LAVA_POOL_BAN_RADIUS) return true;
  }
  return false;
}
const banPoint = (state, key, kind) => { const k = String(key || ""), base = k.replace(/^shore:/, ""), s = state?._portalLavaBeaconCenters && typeof state._portalLavaBeaconCenters === "object" ? (state._portalLavaBeaconCenters[k] || state._portalLavaBeaconCenters[base]) : null; if (s) { const sx = Number(s.x ?? s[0]), sz = Number(s.z ?? s[1]); if (Number.isFinite(sx) && Number.isFinite(sz)) return [sx, sz]; } if (k.startsWith("beacon:")) return null; const [bx, bz] = base.split(",").map(Number); if (!Number.isFinite(bx) || !Number.isFinite(bz)) return null; return kind === "point" ? [bx, bz] : [bx * 8, bz * 8]; };
function beaconProximityBan(state, point, now = Date.now()) { if (!state || !point) return false; for (const [map, kind] of [[state._portalLavaBeaconBans, "grid"], [state._portalShoreBans, "point"]]) { if (!map || typeof map !== "object") continue; for (const [key, until] of Object.entries(map)) { if (!(Number(until) > now)) continue; const c = banPoint(state, key, kind); if (c && Math.hypot(Number(point.x) - c[0], Number(point.z) - c[1]) <= FAR_LAVA_POOL_BAN_RADIUS) return true; } } return false; }
const keepBeaconSince = (state, key, now) => { if (!state) return; const p = state._portalLavaBeaconSince; if (!p || String(p.key) !== String(key)) state._portalLavaBeaconSince = { key, at: now }; };
function beaconRelaxSince(state) { const b = state?._portalLavaBeacon; if (!b) return 0; const s = state._portalLavaBeaconSince; if (s && String(s.key) === String(b.key) && Number.isFinite(Number(s.at))) return Number(s.at); const t = Number(b.at); return Number.isFinite(t) ? t : Infinity; }
const LAVA_CLUSTER_OFFSETS = [];
for (let dx = -FAR_LAVA_CLUSTER_DXZ; dx <= FAR_LAVA_CLUSTER_DXZ; dx += 1) {
  for (let dz = -FAR_LAVA_CLUSTER_DXZ; dz <= FAR_LAVA_CLUSTER_DXZ; dz += 1) {
    if ((!dx && !dz) || Math.abs(dx) + Math.abs(dz) > FAR_LAVA_CLUSTER_DXZ) continue;
    for (let dy = -FAR_LAVA_CLUSTER_DY; dy <= FAR_LAVA_CLUSTER_DY; dy += 1) LAVA_CLUSTER_OFFSETS.push([dx, dy, dz]);
  }
}
// m2j7: live connectivity of a beacon's own sources. The verdict is the largest
// connected open component (Manhattan |dx|+|dz| <= 2, |dy| <= 1), so a lake split
// into two groups of four is dropped exactly like a fully vanished one. A small
// lake is read source by source; a capped huge sample trusts chunks whose
// revision did not move and exits as soon as eight connected live sources are
// confirmed (O(8), no 4096-block walk). A mock beacon without sources keeps the
// historical behaviour (undefined); a deadline cut is not a verdict (null).
function liveBeaconSources(bot, beacon, deadline = Infinity) {
  const sources = beacon?.sources;
  if (!Array.isArray(sources) || sources.length < 3) return undefined;
  const world = bot?.world;
  if (!world || typeof world.getColumn !== "function") return undefined;
  const total = Math.floor(sources.length / 3);
  const trusted = beacon?.truncated === true || total > FAR_LAVA_BEACON_DIRECT_SOURCES;
  const revs = new Map();
  if (Array.isArray(beacon?.chunkRevs)) {
    for (const entry of beacon.chunkRevs) {
      if (Array.isArray(entry)) revs.set(entry[0], entry[1]);
      else revs.set(entry, 0);
    }
  }
  const chunkState = new Map();
  let checked = 0;
  for (const [chunkKey, revision] of revs) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    checked += 1;
    const { cx, cz } = lavaChunkKeyParts(chunkKey);
    let column = null;
    try {
      column = world.getColumn(cx, cz);
    } catch {
      column = null;
    }
    if (!column) chunkState.set(chunkKey, "dead");
    else if (trusted && chunkRevisionAt(bot, cx, cz) === revision) chunkState.set(chunkKey, "trusted");
    else chunkState.set(chunkKey, "check");
  }
  if (revs.size) {
    let liveChunks = 0;
    for (const state of chunkState.values()) if (state !== "dead") liveChunks += 1;
    if (liveChunks === 0) return { component: 0, count: 0, x: beacon.x, y: beacon.y, z: beacon.z };
  }
  const parent = new Map();
  const sizes = new Map();
  const sums = new Map();
  let best = 0;
  let bestRoot = null;
  let liveCount = 0;
  function findRoot(key) {
    let root = key;
    while (parent.get(root) !== root) {
      parent.set(root, parent.get(parent.get(root)));
      root = parent.get(root);
    }
    return root;
  }
  const addLive = (x, y, z) => {
    const key = `${x},${y},${z}`;
    if (parent.has(key)) return;
    parent.set(key, key);
    sizes.set(key, 1);
    sums.set(key, [x, y, z]);
    let root = key;
    for (const [dx, dy, dz] of LAVA_CLUSTER_OFFSETS) {
      const other = parent.get(`${x + dx},${y + dy},${z + dz}`);
      if (other === undefined) continue;
      let ra = findRoot(root);
      let rb = findRoot(other);
      if (ra === rb) continue;
      if (sizes.get(ra) < sizes.get(rb)) {
        const swap = ra;
        ra = rb;
        rb = swap;
      }
      parent.set(rb, ra);
      sizes.set(ra, sizes.get(ra) + sizes.get(rb));
      const sa = sums.get(ra);
      const sb = sums.get(rb);
      sa[0] += sb[0];
      sa[1] += sb[1];
      sa[2] += sb[2];
      root = ra;
    }
    const size = sizes.get(root);
    if (size > best) {
      best = size;
      bestRoot = root;
    }
  };
  for (let i = 0; i + 2 < sources.length; i += 3) {
    if ((checked & 63) === 0 && (checked >= FAR_LAVA_SCAN_MAX_SOURCES || performance.now() >= deadline)) return null;
    checked += 1;
    const sx = Number(sources[i]);
    const sy = Number(sources[i + 1]);
    const sz = Number(sources[i + 2]);
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) continue;
    const state = chunkState.get(lavaChunkKey(sx >> 4, sz >> 4));
    if (state === "dead") continue;
    if (state !== "trusted") {
      let column = null;
      try {
        column = world.getColumn(sx >> 4, sz >> 4);
      } catch {
        column = null;
      }
      if (!column) continue;
      const verdict = liveLavaStateVerdict(bot, column, sx, sy, sz);
      if (verdict === undefined) return undefined;
      if (verdict === false) continue;
      const sky = (beacon.raw === true || beacon.shoreOnly === true)
        ? openAboveLava(bot, sx, sy, sz)
        : columnSkyOpen(bot, column, sx & 15, sy, sz & 15, deadline);
      if (sky === null) return null;
      if (!sky) continue;
    }
    addLive(sx, sy, sz);
    liveCount += 1;
    if (trusted && best >= FAR_LAVA_CLUSTER_MIN) break;
  }
  if (!bestRoot) return { component: 0, count: 0, x: beacon.x, y: beacon.y, z: beacon.z };
  if (beacon.raw === true || beacon.shoreOnly === true) {
    const sky = beaconSkyOpen(bot, beacon, deadline);
    if (sky === null) return null;
    if (!sky) return { component: 0, count: 0, x: beacon.x, y: beacon.y, z: beacon.z };
  }
  const sum = sums.get(bestRoot);
  return {
    component: best,
    count: trusted ? Math.max(best, liveCount) : best,
    x: Math.round(sum[0] / best),
    y: Math.round(sum[1] / best),
    z: Math.round(sum[2] / best),
  };
}
function liveLevel0Lava(bot, x, y, z) { const b = blockAt(bot, x, y, z); return !!b && normalizeName(b.name) === "lava" && Number(b.metadata ?? b._metadata ?? 0) === 0; }
function openAboveLava(bot, x, y, z) { const a = blockAt(bot, x, y + 1, z); return !!a && AIR_RE.test(normalizeName(a.name)); }
function openBeaconSources(bot, sources) { if (!Array.isArray(sources)) return 0; let live = 0; for (let i = 0; i + 2 < sources.length && live < LAVA_LAKE_MIN_SOURCES; i += 3) { const x = Number(sources[i]), y = Number(sources[i + 1]), z = Number(sources[i + 2]); if (liveLevel0Lava(bot, x, y, z) && openAboveLava(bot, x, y, z)) live += 1; } return live; }
// The scan is throttled by real displacement (>=12m) or 20s, never by the tick.
// Banned mirrors are filtered before the best candidate is chosen: a banned
// near lake must not hide a valid one inside the 112m window.
function rawLavaBeaconFallback(bot, state, me, scan, now, note, deadline) {
  const book = scan?.rawByChunk, cands = []; if (book && book.size) for (const [key, raw] of book) { if (raw.length < LAVA_LAKE_MIN_SOURCES * 4) continue; const { cx, cz } = lavaChunkKeyParts(key); cands.push({ key, raw, cx, cz, d: Math.hypot(cx * 16 + 8 - me.x, cz * 16 + 8 - me.z) }); }
  cands.sort((a, b) => b.raw.length - a.raw.length || a.d - b.d);
  const saved = state._portalLavaRawCursor && typeof state._portalLavaRawCursor === "object" ? state._portalLavaRawCursor : null;
  let start = saved ? cands.findIndex((c) => c.key === saved.key) : -1; if (start < 0) start = 0;
  const stop = (key, i, v = [], o = [], rev = undefined) => { state._portalLavaRawCursor = { key, i, rev, verified: v, open: o }; state._portalLavaRawPending = true; return null; };
  const rejects = state && typeof state === "object" ? (state._portalLavaRawRejects && typeof state._portalLavaRawRejects === "object" ? state._portalLavaRawRejects : (state._portalLavaRawRejects = {})) : null;
  const unloadedBook = state && typeof state === "object" ? (state._portalLavaRawUnloaded && typeof state._portalLavaRawUnloaded === "object" ? state._portalLavaRawUnloaded : (state._portalLavaRawUnloaded = {})) : null;
  for (let ci = start; ci < cands.length; ci += 1) {
    const best = cands[ci];
    const sameSaved = saved && saved.key === best.key;
    if (performance.now() >= deadline) return stop(best.key, sameSaved ? Number(saved.i) || 0 : 0, sameSaved ? saved.verified : [], sameSaved ? saved.open : [], sameSaved ? saved.rev : undefined);
    if (!book.has(best.key)) continue;
    let column = null; try { column = bot.world.getColumn(best.cx, best.cz); } catch { column = null; }
    if (!column) { book.delete(best.key); if (unloadedBook) unloadedBook[best.key] = 1; continue; }
    const rev = chunkRevisionAt(bot, best.cx, best.cz);
    if (scan.deadChunks.has(best.key) || rev !== (scan.chunkRevs.get(best.key) || 0)) { book.delete(best.key); continue; }
    const rej = rejects ? rejects[best.key] : null;
    if (rej && rej.rev === rev && Number(rej.until) > now) continue;
    if (rej) delete rejects[best.key];
    const resuming = !!(saved && saved.key === best.key && saved.rev === rev);
    const verified = resuming && Array.isArray(saved.verified) ? saved.verified.slice() : [];
    const open = resuming && Array.isArray(saved.open) ? saved.open.slice() : [];
    const from = resuming ? Number(saved.i) || 0 : 0;
    for (let i = from; i < best.raw.length; i += 4) {
      if (performance.now() >= deadline) return stop(best.key, i, verified, open, rev);
      const x = best.raw[i], y = best.raw[i + 1], z = best.raw[i + 2];
      const live = liveLavaStateVerdict(bot, column, x, y, z);
      if (live === false || !liveLevel0Lava(bot, x, y, z)) continue;
      verified.push({ x, y, z });
      if (openAboveLava(bot, x, y, z)) open.push({ x, y, z });
    }
    state._portalLavaRawCursor = null;
    if (performance.now() >= deadline) return stop(best.key, best.raw.length, verified, open, rev);
    if (verified.length < LAVA_LAKE_MIN_SOURCES || open.length < LAVA_LAKE_MIN_SOURCES) continue;
    const rawOpen = Number(scan.columnSources.get(best.key)) || 0;
    let cut = false, unloaded = false;
    const read = (x, y, z) => { if (performance.now() >= deadline) { cut = true; return null; } const b = blockAt(bot, x, y, z); if (!b && verified.some((p) => Math.hypot(x - p.x, z - p.z) <= 4 && Math.abs(y - p.y) <= 4)) unloaded = true; return b; };
    const sky = (x, fromY, z) => { for (let y = fromY; y <= fromY + 48; y += 1) { if (performance.now() >= deadline) { cut = true; return false; } const b = read(x, y, z); if (!b) return false; const name = normalizeName(b.name); if (FLUID_RE.test(name)) return false; if (AIR_RE.test(name)) { if (Number(b.skyLight) >= 15) return true; continue; } if (CANOPY_RE.test(name)) continue; return false; } return false; };
    const underSky = (pool) => { const shore = pool.shore; if (shore && sky(Math.floor(shore.x), Math.floor(shore.y) + 2, Math.floor(shore.z))) return true; if (cut) return false; const src = Array.isArray(pool.sources) ? pool.sources : []; if (!src.length) return false; const want = Math.min(16, src.length), stride = Math.max(1, Math.floor(src.length / want)); let live = 0, sampled = 0; for (let i = 0; i < src.length && sampled < want && !cut; i += stride, sampled += 1) { const s = src[i]; if (sky(Math.floor(s.x), Math.floor(s.y) + 1, Math.floor(s.z))) live += 1; } return live >= 2 && live * 4 >= sampled; };
    const blocks = open.map((p) => ({ name: "lava", position: new Vec3(p.x, p.y, p.z), getProperties: () => ({ level: 0 }) }));
    const adapter = { entity: { position: { x: me.x, y: me.y, z: me.z } }, blockAt: (v) => read(v.x, v.y, v.z), findBlocks: ({ matching, maxDistance } = {}) => blocks.filter((b) => (!matching || matching(b)) && dist(me, b.position) <= (Number(maxDistance) || Infinity)).slice(0, FAR_LAVA_RAW_CHUNK_CAP) };
    let pools = []; try { pools = findAccessibleLavaPools(adapter, { maxDistance: FAR_LAVA_SCAN_RADIUS, minSources: LAVA_LAKE_MIN_SOURCES }); } catch { pools = []; }
    if (cut || performance.now() >= deadline) return stop(best.key, best.raw.length, verified, open, rev);
    note(`[pool] far beacon raw chunk=${best.cx},${best.cz} raw=${best.raw.length >> 2} open=${rawOpen} verified=${verified.length} accessible=${pools[0]?.accessible ?? 0}`);
    let roofed = false, openSeen = false;
    for (const pool of pools) {
      if (Number(pool.accessible) < LAVA_LAKE_MIN_SOURCES) continue;
      const near = dist(me, pool.pos) < FAR_LAVA_ARRIVE_RANGE;
      const banned = near || beaconProximityBan(state, pool.pos, now) || poolBanNear(state, pool.pos, now) || shorePointBanned(state, pool.pos, now) || beaconKeyBanned(state, state._portalLavaCourse, pool.key, me, now);
      const skyOpen = !cut && underSky(pool);
      if (cut || performance.now() >= deadline) return stop(best.key, best.raw.length, verified, open, rev);
      if (skyOpen) { if (banned) { openSeen = true; continue; } const sources = [], chunkRevs = new Map(); for (const p of pool.sources) { sources.push(p.x, p.y, p.z); const cx = Math.floor(p.x / 16), cz = Math.floor(p.z / 16); const ck = lavaChunkKey(cx, cz); if (!chunkRevs.has(ck)) chunkRevs.set(ck, chunkRevisionAt(bot, cx, cz)); } note(`[pool] far beacon ${pool.key} pos=${pool.pos.x},${pool.pos.y},${pool.pos.z} n=${pool.accessible} dist=${Math.round(dist(me, pool.pos))}m raw chunk=${best.cx},${best.cz} raw=${best.raw.length >> 2} open=${rawOpen}`); state._portalLavaRawCursor = null; state._portalLavaRawPending = false; return { key: pool.key, x: pool.pos.x, y: pool.pos.y, z: pool.pos.z, count: pool.accessible, accessible: pool.accessible, shore: pool.shore, shoreOnly: true, sources, chunkRevs: [...chunkRevs], truncated: true, fails: 0, lateralStreak: 0, at: now, raw: true }; }
      if (!banned && !unloaded) roofed = true;
    }
    if (rejects && roofed && !cut && !unloaded && !openSeen) rejects[best.key] = { rev, until: now + FAR_LAVA_RAW_REJECT_MS };
  }
  state._portalLavaRawCursor = null;
  state._portalLavaRawPending = false; return null;
}
export function farLavaBeacon(bot, state, me, log = null, scanDeadline = null) {
  const now = Date.now();
  const scanStart = performance.now();
  const scanEnd = scanDeadline == null ? scanStart + FAR_LAVA_SCAN_STEP_BUDGET_MS : Math.min(scanStart + FAR_LAVA_SCAN_STEP_BUDGET_MS, Number(scanDeadline));
  const note = (line) => { try { log?.(line); } catch { /* logging is best-effort */ } };
  const bans = state?._portalLavaBeaconBans && typeof state?._portalLavaBeaconBans === "object" ? state._portalLavaBeaconBans : {};
  for (const key of Object.keys(bans)) if (!(Number(bans[key]) > now)) delete bans[key];
  const un = state?._portalLavaRawUnloaded;
  if (un && typeof un === "object") for (const key of Object.keys(un)) { const { cx, cz } = lavaChunkKeyParts(Number(key)); let col = null; try { col = bot?.world?.getColumn(cx, cz); } catch { col = null; } if (col) { delete un[key]; state._portalLavaScan = null; state._portalLavaRawPending = true; state._portalLavaRawCursor = null; break; } }
  let beacon = state?._portalLavaBeacon && typeof state._portalLavaBeacon === "object" ? state._portalLavaBeacon : null;
  const previousKey = beacon?.key ?? null;
  const held = !!beacon && beaconKeyBanned(state, state._portalLavaCourse, beacon.key, me, now);
  if (beacon && (Number(bans[beacon.key]) > now || held || poolBanNear(state, beacon, now) || shorePointBanned(state, beacon, now) || dist(me, beacon) <= FAR_LAVA_ARRIVE_RANGE)) {
    const why = Number(bans[beacon.key]) > now || held ? "banned" : poolBanNear(state, beacon, now) ? "pool banned" : shorePointBanned(state, beacon, now) ? "shore banned" : "inside the 20m near-pool window";
    note(`[pool] far beacon ${beacon.key} dropped (${why}) at ${Math.round(dist(me, beacon))}m`);
    state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
    beacon = null;
  }
  // m2j6: verify the active beacon's own sources before every use — including
  // the fresh && !moved shortcut. map_chunk in-place and block_change leave the
  // column object identity untouched, so WeakRefs alone kept a vanished lake
  // alive and sent the bot to its stale centre.
  let skyOk = false;
  if (beacon) {
    const live = liveBeaconSources(bot, beacon, performance.now() + 4);
    if (live === null) {
      // No verdict this beat: never walk to a beacon that could not be checked.
      return null;
    }
    if (live && (beacon.raw === true || beacon.shoreOnly === true)) skyOk = live.component >= FAR_LAVA_CLUSTER_MIN;
    if (live && (beacon.raw === true || beacon.shoreOnly === true) && openBeaconSources(bot, beacon.sources) < LAVA_LAKE_MIN_SOURCES) {
      note(`[pool] far beacon ${beacon.key} dropped (live open sources < ${LAVA_LAKE_MIN_SOURCES})`);
      state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
      state._portalLavaScan = null;
      beacon = null;
    } else if (live && live.component < FAR_LAVA_CLUSTER_MIN) {
      note(`[pool] far beacon ${beacon.key} dropped (live component ${live.component} < ${FAR_LAVA_CLUSTER_MIN})`);
      state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
      state._portalLavaScan = null;
      beacon = null;
    } else if (live && beacon.truncated !== true) {
      // m2j7: the surviving connected component owns the beacon now. A roof or
      // a split cannot leave the old 16-source count/centre in place.
      beacon.count = live.count;
      beacon.x = live.x;
      beacon.y = live.y;
      beacon.z = live.z;
      // The live component may have moved the centre into a banned pool; the
      // fresh&&!moved shortcut below must not hand it out unchecked.
      if (poolBanNear(state, beacon, now)) {
        note(`[pool] far beacon ${beacon.key} dropped (live component centre moved into a banned pool)`);
        state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
        beacon = null;
      }
    }
  }
  const scan = state?._portalLavaScan;
  const fresh = scan && now - Number(scan.at || 0) < FAR_LAVA_RESCAN_MS;
  const moved = !scan?.pos || Math.hypot(Number(me.x) - Number(scan.pos.x), Number(me.z) - Number(scan.pos.z)) >= FAR_LAVA_RESCAN_MOVE;
  if (fresh && !moved) { if (!beacon && state._portalLavaRawPending) { const raw = rawLavaBeaconFallback(bot, state, me, lavaScanState(bot, state), now, note, scanEnd); if (raw) { state._portalLavaBeacon = raw; keepBeaconSince(state, raw.key, now); return raw; } } return beacon; }
  // m2j7: strictly one scanner call per beat. The old three-slice loop stacked
  // up to 3x5ms of scan work plus the active-beacon verification in one
  // farLavaBeacon call (the audit's 20.99-22.06ms). A short cursor resumes on
  // the next beat through the same state._portalLavaScan cursor.
  // m2j8: up to three light 4ms slices per beat under a hard 12ms step wall.
  // The cursor still resumes across beats, but a loaded 225-chunk window now
  // reaches its lake in <=6 beats instead of 14; the per-slice work stays
  // bounded, so no single measured call can stack three full 4.5ms slices.
  const sliceBudget = () => Math.max(0.001, Math.min(FAR_LAVA_SCAN_SLICE_BUDGET_MS, scanEnd - performance.now()));
  let found = { complete: false, candidates: [] };
  if (scanEnd > scanStart) {
    found = farSurfaceLavaBeacons(bot, me, { budgetMs: sliceBudget(), state });
    let slices = 1;
    while (!found.complete && slices < FAR_LAVA_SCAN_SLICES && performance.now() < scanEnd) {
      found = farSurfaceLavaBeacons(bot, me, { budgetMs: sliceBudget(), state });
      slices += 1;
    }
  }
  // A budget-cut scan is not evidence of absence: keep it retryable.
  const scanDiag = found.complete ? lavaScanDiagnostics(bot) : null;
  state._portalLavaScan = { at: found.complete ? now : 0, pos: { x: me.x, y: me.y, z: me.z } };
  // m2j3: an active beacon survives an incomplete scan even when the cursor has
  // not reached its chunk yet (run #17 lost a 47.01m mirror exactly here). A
  // partial cursor is not a verdict; only a complete pass may clear it.
  if (!found.complete) {
    if (!(Number(state._portalLavaScanNoteAt) > now - 30000)) {
      state._portalLavaScanNoteAt = now;
      const d = lavaScanDiagnostics(bot);
      note(`[pool] far beacon scan in progress — phase=${d?.phase || "?"} loaded=${d?.touched ?? 0} sources=${d?.count ?? 0} at ${Math.round(Number(me.x))},${Math.round(Number(me.z))}`);
    }
    if (beacon) {
      const same = found.candidates.find((candidate) => candidate.key === beacon.key);
      if (same) {
        beacon.x = same.x;
        beacon.y = same.y;
        beacon.z = same.z;
        beacon.count = same.count;
        if (Array.isArray(same.sources)) beacon.sources = same.sources;
        beacon.truncated = same.truncated === true;
        if (Array.isArray(same.chunkRevs)) beacon.chunkRevs = same.chunkRevs;
        // m2j4: the key can stay 0,6 while the recomputed centre drifts
        // (z=50 -> z=47). Re-check the updated centre against _portalPoolBans
        // over the full ban radius; a centre inside a banned pool resets now.
        if (poolBanNear(state, beacon, now)) {
          note(`[pool] far beacon ${beacon.key} dropped (rescanned centre moved into a banned pool)`);
          state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
          return null;
        }
      }
      return beacon;
    }
  }
  // An active beacon survives on re-scan until the near pool scan really picks
  // the mirror up, or the bot is inside 20m. A new beacon is accepted from
  // 20m outward: the near scan already failed when the scout is asked, so the
  // old 48m trigger left a 20-48m blind zone.
  const pick = (beacon && found.candidates.find((candidate) => candidate.key === beacon.key))
    || found.candidates.find(
      (candidate) =>
        dist(me, candidate) >= FAR_LAVA_ARRIVE_RANGE &&
        !(Number(bans[candidate.key]) > now) &&
        !poolBanNear(state, candidate, now) && !shorePointBanned(state, candidate, now) && !beaconKeyBanned(state, state._portalLavaCourse, candidate.key, me, now)
    );
  if (!pick) {
    state._portalLavaScanEmpty = null;
    if (found.complete && found.candidates.length === 0) { const raw = rawLavaBeaconFallback(bot, state, me, lavaScanState(bot, state), now, note, scanEnd); if (raw) { state._portalLavaBeacon = raw; keepBeaconSince(state, raw.key, now); return raw; } }
    // A live-verified raw/shoreOnly beacon is absent from the sky scan by
    // design: an empty complete pass or a budget cut must not wipe it.
    if (beacon && (beacon.raw === true || beacon.shoreOnly === true)) {
      if (skyOk || beaconSkyOpen(bot, beacon, Infinity) === true) return beacon;
      note(`[pool] far beacon ${beacon.key} dropped (buried shore and mirror)`);
      state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
      state._portalLavaScan = null;
      beacon = null;
    }
    // A complete pass that no longer holds the active mirror is real evidence.
    if (beacon) note(`[pool] far beacon ${beacon.key} dropped (complete rescan no longer holds it)`);
    else if (found.complete && found.candidates.length) {
      // m2j10: run #18P logged zero beacon lines because every candidate was
      // filtered silently by the 20m arrive window, a ban or a pool opt-out.
      // Surface that suppression so the next forensic has the exact reason.
      note(`[pool] far beacon suppressed (${found.candidates.length} candidate(s) filtered by arrive-window/ban/pool) at ${Math.round(Number(me.x))},${Math.round(Number(me.z))}`);
    } else if (found.complete && Number(scanDiag?.big) > 0) {
      note(`[pool] far beacon suppressed (${found.filtered ?? 0} filtered by pool/beacon/shore ban, clusters=${scanDiag.big}) at ${Math.round(Number(me.x))},${Math.round(Number(me.z))}`);
    } else if (found.complete) {
      const touched = Math.max(1, Number(scanDiag?.touched) || 0);
      const radius = Math.max(16, (Math.max(1, Math.floor(Math.sqrt(touched) / 2) - 1)) * 16);
      if (radius >= 48) state._portalLavaScanEmpty = { at: now, x: Math.round(Number(me.x)), z: Math.round(Number(me.z)), radius };
      note(`[pool] far beacon none — complete scan loaded=${scanDiag?.touched ?? 0} chunks sources=${scanDiag?.count ?? 0} clusters=${scanDiag?.big ?? 0} at ${Math.round(Number(me.x))},${Math.round(Number(me.z))}`);
    }
    state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
    return null;
  }
  state._portalLavaScanEmpty = null;
  if (beacon && beacon.key === pick.key) {
    beacon.x = pick.x;
    beacon.y = pick.y;
    beacon.z = pick.z;
    beacon.count = pick.count;
    if (Array.isArray(pick.sources)) beacon.sources = pick.sources;
    beacon.truncated = pick.truncated === true;
    if (Array.isArray(pick.chunkRevs)) beacon.chunkRevs = pick.chunkRevs;
    // The picked centre was not filtered by the ban when it matched the active
    // key; re-check the fresh coordinates before it guides another hop.
    if (poolBanNear(state, beacon, now)) {
      note(`[pool] far beacon ${beacon.key} dropped (picked centre moved into a banned pool)`);
      state._portalLavaBeacon = null; state._portalLavaBeaconSince = null;
      return null;
    }
    return beacon;
  }
  // m2j5: switching the active mirror drops the previous lake's approach rays.
  // A 0-degree ban measured against the northern lake must not fence the
  // straight line to the eastern one.
  if (!beacon || beacon.key !== pick.key) {
    const course = state?._portalLavaCourse;
    if (course) {
      course.beaconRays = (Array.isArray(course.beaconRays) ? course.beaconRays : []).filter(
        (ray) => ray?.key == null || String(ray.key) === String(pick.key)
      );
      course.beaconKey = pick.key ?? null;
    }
  }
  state._portalLavaBeacon = { ...pick, fails: 0, lateralStreak: 0, at: now }; keepBeaconSince(state, pick.key, now);
  if (previousKey !== pick.key) {
    const was = previousKey ? ` (was ${previousKey})` : "";
    note(`[pool] far beacon ${pick.key} pos=${pick.x},${pick.y},${pick.z} n=${pick.count} dist=${Math.round(dist(me, pick))}m${was}`);
  }
  return state._portalLavaBeacon;
}
// A ban needs three real no-progress approaches, never a single timeout.
const beaconKeyAliases = (key) => { const k = String(key || ""), base = k.replace(/^shore:/, ""); return base ? [...new Set([k, base, `shore:${base}`])] : (k ? [k] : []); };
function deleteBeaconEmpty(course, key) {
  if (!course?.beaconEmpty || typeof course.beaconEmpty !== "object") return;
  for (const alt of beaconKeyAliases(key)) delete course.beaconEmpty[alt];
}
function beaconKeyBanned(state, course, key, at, now = Date.now()) {
  const banMap = state?._portalLavaBeaconBans && typeof state._portalLavaBeaconBans === "object" ? state._portalLavaBeaconBans : null;
  for (const alt of beaconKeyAliases(key)) { if (Number(banMap?.[alt]) > now) return true;
    const e = course?.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty[alt] : null; if (!e) continue;
    if (Math.hypot(Number(at.x) - Number(e.x), Number(at.z) - Number(e.z)) >= 4) { delete course.beaconEmpty[alt]; continue; } if (e.held === true) return true; }
  const entries = course?.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty : null;
  for (const [alt, e] of Object.entries(entries || {})) { if (e?.held !== true) continue; const kc = banPoint(state, key, "grid"), c = banPoint(state, alt, "grid"); if (!kc || !c || Math.hypot(kc[0] - c[0], kc[1] - c[1]) > FAR_LAVA_POOL_BAN_RADIUS) continue; if (Math.hypot(Number(at?.x) - Number(e.x), Number(at?.z) - Number(e.z)) >= 4) { delete entries[alt]; continue; } return true; }
  return false; }
function noteBeaconEmpty(course, beacon, at) {
  if (!course || !beacon) return { ban: false };
  course.beaconEmpty = course.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty : Object.create(null);
  let e = null, foundKey = null;
  for (const alt of beaconKeyAliases(beacon.key)) {
    const cur = course.beaconEmpty[alt]; if (!cur) continue;
    if (Math.hypot(Number(at.x) - Number(cur.x), Number(at.z) - Number(cur.z)) >= 4) { delete course.beaconEmpty[alt]; continue; }
    if (!e) { e = cur; foundKey = alt; }
  }
  if (!e) e = course.beaconEmpty[beacon.key] = { n: 0, x: Number(at.x), z: Number(at.z), held: false };
  else if (foundKey !== beacon.key) { delete course.beaconEmpty[foundKey]; course.beaconEmpty[beacon.key] = e; }
  if (e.held === true) return { ban: true, n: Number(e.n) || FAR_LAVA_FAIL_LIMIT };
  e.n = (Number(e.n) || 0) + 1; if (e.n < FAR_LAVA_FAIL_LIMIT) return { ban: false, n: e.n }; e.held = true; return { ban: true, n: e.n }; }
function banBeaconEverywhere(state, beacon, at = null, now = Date.now()) {
  if (!state || !beacon) return;
  const key = String(beacon.key || ""), base = key.startsWith("shore:") ? key.slice(6) : key, bans = state?._portalLavaBeaconBans && typeof state._portalLavaBeaconBans === "object" ? state._portalLavaBeaconBans : (state._portalLavaBeaconBans = {});
  if (base) { bans[base] = now + FAR_LAVA_BAN_MS; bans[`shore:${base}`] = now + FAR_LAVA_BAN_MS; }
  const points = state._portalShoreBans && typeof state._portalShoreBans === "object" ? state._portalShoreBans : (state._portalShoreBans = {});
  points[`${Math.round(Number(beacon.x))},${Math.round(Number(beacon.z))}`] = now + FAR_LAVA_BAN_MS; state._portalLavaBeacon = null; state._portalShoreLake = null; state._portalLavaBeaconSince = null;
  const sites = state._portalLavaBeaconCenters && typeof state._portalLavaBeaconCenters === "object" ? state._portalLavaBeaconCenters : (state._portalLavaBeaconCenters = {}); if (base) { sites[base] = { x: Math.round(Number(beacon.x)), z: Math.round(Number(beacon.z)) }; sites[`shore:${base}`] = sites[base]; }
  const course = state._portalLavaCourse && typeof state._portalLavaCourse === "object" ? state._portalLavaCourse : null; if (!course) return;
  course.beaconWater = null; course.shoreHandoff = null; course.scoutNoPath = 0; course.beaconEmpty = course.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty : Object.create(null);
  let e = null; for (const alt of beaconKeyAliases(key)) if (course.beaconEmpty[alt]) { e = course.beaconEmpty[alt]; break; }
  if (!e) e = course.beaconEmpty[key] = { n: FAR_LAVA_FAIL_LIMIT, x: Number((at || beacon).x), z: Number((at || beacon).z), held: true };
  e.n = Math.max(Number(e.n) || 0, FAR_LAVA_FAIL_LIMIT); e.held = true; }
function noteBeaconFails(state, beacon, at = null) {
  if (!state || !beacon) return { fails: 0, ban: false };
  beacon.fails = (Number(beacon.fails) || 0) + 1; if (beacon.fails < FAR_LAVA_FAIL_LIMIT) return { fails: beacon.fails, ban: false };
  banBeaconEverywhere(state, beacon, at); beacon.fails = 0; return { fails: FAR_LAVA_FAIL_LIMIT, ban: true }; }
function sweepKey(ring, bearing) {
  return `${ring}:${bearing}`;
}
// m2j3: temporary unavailability is not coverage. An unloaded column, a drowned
// pod inside the stand's bubble and a live threat zone all defer the sector
// with a TTL; only a real dry stand that is walked to may close it.
function sweepStand(bot, course, x, z, hint) {
  let deferred = false;
  let best = null;
  const now = Date.now();
  for (const [ox, oz] of [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2], [4, 0], [-4, 0], [0, 4], [0, -4]]) {
    const cx = x + ox;
    const cz = z + oz;
    const y = projectSurfaceStand(bot, cx, cz, hint);
    if (y == null) {
      deferred = true;
      continue;
    }
    if (!surfaceStandable(bot, cx, y, cz)) continue;
    if (!dryLowlandAllowed(bot, cx, y, cz)) continue;
    if (!safeSurfaceScoutCell(bot, cx, y, cz)) continue;
    if (!shoreUnderSky(bot, { x: cx, y, z: cz })) continue;
    if (drownedNear(bot, { x: cx, y, z: cz })) {
      deferred = true;
      continue;
    }
    // A threat zone is temporary: the sector is deferred, never inspected.
    if (scoutThreatBanned(course, { x: cx, z: cz }, now)) {
      deferred = true;
      continue;
    }
    const cell = { x: cx, y, z: cz };
    const score = cellTerrainScore(bot, cell) + Math.hypot(ox, oz) * 0.5;
    if (!best || score < best.score) best = { ...cell, score };
  }
  if (best) {
    const { score, ...cell } = best;
    return cell;
  }
  return deferred ? { deferred: true } : null;
}
// A base azimuth that is not covered yet keeps its sweep priority: heading
// hold and anchor drift must not push the bot 140m one way while a whole
// hemisphere of the 28m ring stays unvisited. The guard sits at the 56m ring
// so normal outward progress is not fenced inside the base ring.
const SWEEP_BASE_GUARD = COVER_RING_RADII[1];
function sweepWaterBlocked(course, key, now = Date.now()) {
  return Number(course?.sweepWater?.[key]) > now;
}
export function baseSweepPending(course, now = Date.now()) {
  for (let bearing = 0; bearing < 8; bearing += 1) {
    const key = sweepKey(0, bearing);
    if (Number(course?.sweep?.[key]) > 0) continue;
    if (Number(course?.sweepFailed?.[key]) > now) continue;
    if (Number(course?.sweepDeferred?.[key]) > now) continue;
    // m2j8: a water-covered sector is excluded, not deferred forever: the base
    // ring must be able to finish so the sweeping lock releases.
    if (sweepWaterBlocked(course, key, now)) continue;
    if (terrainBlocked(course, true, 0, bearing, now)) continue;
    return true;
  }
  return false;
}
// Sector sweep around the surface exit: bearing 0..7 at 28m, then 56m, then
// 72m. A bearing the bot already walked is marked without a detour; a water or
// cliff bearing with no dry stand at all is marked as inspected, while an
// unloaded column, a drowned pod or a threat-banned bearing is only deferred so
// it returns to the sweep when the obstruction lapses. A sector is closed by
// noteSweepArrived only after the bot really stood within COVER_ARRIVE metres.
export function sweepTargetFor(bot, course, me, log = null) {
  if (!course?.origin) return null;
  const now = Date.now();
  const pending = course.sweepTarget;
  if (pending) {
    const key = sweepKey(pending.ring, pending.bearing);
    if (Number(course.sweep[key]) > 0) course.sweepTarget = null;
    else if (sweepWaterBlocked(course, key, now)) course.sweepTarget = null;
    else if (terrainBlocked(course, true, pending.ring, pending.bearing, now)) course.sweepTarget = null;
    else if (scoutEmptyRadius(course, { x: pending.cx ?? pending.x, z: pending.cz ?? pending.z }, now) > 0) course.sweepTarget = null;
    else if (pocketBanned(course, { x: pending.cx ?? pending.x, z: pending.cz ?? pending.z }, now)) course.sweepTarget = null;
    else {
      const hint = Math.max(Number(pending.y) || 64, Number(me.y) || 64);
      const y = projectSurfaceStand(bot, pending.x, pending.z, hint);
      // m2j4: the pending sector is re-validated before every step. A chunk
      // that unloaded after selection, a drowned pod or a threat zone that
      // appeared in the meantime defers it for 60s — the bot never walks into
      // it and the sector is never counted as visited.
      // m2j5: a stand farther than the 6m arrival window from the control point
      // cannot close the sector either; the audit's 9.62m/20.11m cases are
      // deferred, never walked as coverage.
      const loaded = y != null;
      const wet = drownedNear(bot, { x: pending.x, y: pending.y ?? hint, z: pending.z });
      const hot = scoutThreatBanned(course, { x: pending.x, z: pending.z }, now);
      const shifted = Math.hypot(
        Number(pending.x) - Number(pending.cx ?? pending.x),
        Number(pending.z) - Number(pending.cz ?? pending.z)
      ) > COVER_ARRIVE;
      const standable = loaded && surfaceStandable(bot, pending.x, y, pending.z) && safeSurfaceScoutCell(bot, pending.x, y, pending.z);
      if (standable && !wet && !hot && !shifted) return pending;
      if (!loaded || wet || hot || shifted) course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
      course.sweepTarget = null;
    }
  }
  const hint = Math.max(Number(course.origin.y) || 64, Number(me.y) || 64);
  const refBearing = scoutBearingTowards(course.origin, me);
  const circ = (a, b) => { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d); };
  let expanded = false;
  for (let ring = 0; ring < COVER_RING_RADII.length; ring += 1) {
    const radius = COVER_RING_RADII[ring];
    const controlOf = (b) => {
      const a = b * (Math.PI / 4);
      return { bx: Math.round(Number(course.origin.x) + Math.cos(a) * radius), bz: Math.round(Number(course.origin.z) + Math.sin(a) * radius) };
    };
    const spatial = (b) => { const p = controlOf(b); return Math.hypot(p.bx - Number(me.x), p.bz - Number(me.z)); };
    const order = [0, 1, 2, 3, 4, 5, 6, 7].filter((b) => {
      const key = sweepKey(ring, b);
      return !(Number(course.sweep[key]) > 0) && !(Number(course.sweepFailed[key]) > now) && !(Number(course.sweepDeferred[key]) > now)
        && !sweepWaterBlocked(course, key, now) && !terrainBlocked(course, true, ring, b, now);
    });
    if (!order.length) { expanded = true; continue; }
    const flat = (b) => { if (!expanded) return 0; const p = controlOf(b); const y = projectSurfaceStand(bot, p.bx, p.bz, hint); return y == null ? Infinity : cellTerrainScore(bot, { x: p.bx, y, z: p.bz }); };
    const emptyClear = (b) => { const p = controlOf(b); return scoutEmptyClearance(course, { x: p.bx, z: p.bz }, now); };
    order.sort((a, b) => (emptyClear(b) - emptyClear(a)) || (circ(a, refBearing) - circ(b, refBearing)) || (spatial(a) - spatial(b)) || (flat(a) - flat(b)));
    for (const bearing of order) {
      const key = sweepKey(ring, bearing);
      // m2j10: a sector that already boomeranged more than once is closed, not
      // re-walked. Run #18P re-selected the same outer-ring bay sectors nine
      // times; the second return is the last legal one.
      const booms = Number(course.boomerangs?.[key]) || 0;
      if (booms > BOOMERANG_SECTOR_LIMIT) {
        course.sweepWater[key] = now + SHORELINE_WATER_TTL_MS;
        noteFrontierChunk(course, controlOf(bearing).bx, controlOf(bearing).bz, "water_blocked");
        try {
          log?.(`[scout] sector bearing=${bearing} ring=${ring} water_blocked (${booms} boomerangs) — excluded from baseSweepPending`);
        } catch { /* logging is best-effort */ }
        continue;
      }
      const { bx, bz } = controlOf(bearing);
      if (scoutEmptyRadius(course, { x: bx, z: bz }, now) > 0) continue;
      if (pocketBanned(course, { x: bx, z: bz }, now)) continue;
      const stand = sweepStand(bot, course, bx, bz, hint);
      // m2j5: a sector with no safe stand is temporary unavailability, never
      // coverage. The old base-ring shortcut marked every such bearing visited
      // for good (a water/cliff bearing was never re-checked).
      if (!stand || stand.deferred) {
        // m2j8: water at the control point is a permanent verdict for this
        // course, not a 60s defer that re-arms the base lock and boomerangs
        // east. A water column also reads as `deferred` because no surface
        // stand projects through the water sheet. Two dry-less evaluations
        // waive a non-water sector too.
        const water = sectorWaterCovered(bot, bx, bz, hint);
        if (water.covered) {
          course.sweepWater[key] = now + SHORELINE_WATER_TTL_MS;
          noteFrontierChunk(course, bx, bz, "water_blocked");
          course.sweepWaterFails[key] = (Number(course.sweepWaterFails[key]) || 0) + 1;
          try {
            log?.(`[scout] sector bearing=${bearing} ring=${ring} water_blocked (control point is water) — excluded from baseSweepPending`);
          } catch { /* logging is best-effort */ }
          continue;
        }
        if (!stand) {
          const fails = (Number(course.sweepWaterFails[key]) || 0) + 1;
          course.sweepWaterFails[key] = fails;
          if (fails >= SHORELINE_SECTOR_FAIL_LIMIT) {
            course.sweepWater[key] = now + SHORELINE_WATER_TTL_MS;
            noteFrontierChunk(course, bx, bz, "water_blocked");
            try {
              log?.(`[scout] sector bearing=${bearing} ring=${ring} water_blocked (${fails} dry-less evaluations) — excluded from baseSweepPending`);
            } catch { /* logging is best-effort */ }
            continue;
          }
        }
        course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
        continue;
      }
      // m2j5: the stand must belong to this sector. A stand shifted farther
      // than the arrival window from the control point cannot close it.
      if (Math.hypot(Number(stand.x) - bx, Number(stand.z) - bz) > COVER_ARRIVE) {
        course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
        continue;
      }
      // m2j4: a 24m cover cell is not a stand. The sector closes only when the
      // bot really stood within COVER_ARRIVE metres of its control point, and
      // only after the control point itself passed the safety checks.
      if (Math.hypot(Number(me.x) - bx, Number(me.z) - bz) <= COVER_ARRIVE) {
        if (sweepControlPointBlocked(bot, course, { x: bx, y: hint, z: bz }, now)) {
          course.sweepDeferred[key] = now + SWEEP_DEFER_MS;
          continue;
        }
        course.sweep[key] = now;
        continue;
      }
      const target = { ...stand, cx: bx, cz: bz, bearing, ring, radius };
      course.sweepTarget = target;
      return target;
    }
    expanded = true;
  }
  return null;
}
// m2j5: loaded chunk + no drowned pod + no live threat zone at the sector's
// control point. Shared by target selection and by the arrival check, which
// must run before noteSweepArrived can count anything.
function sweepControlPointBlocked(bot, course, point, now = Date.now()) {
  if (!point) return true;
  let y = null;
  try {
    y = projectSurfaceStand(bot, Number(point.x), Number(point.z), Number(point.y));
  } catch {
    y = null;
  }
  if (y == null) return true;
  if (drownedNear(bot, { x: point.x, y, z: point.z })) return true;
  return scoutThreatBanned(course, { x: point.x, z: point.z }, now);
}
function deferSweepTarget(course, pending, now = Date.now()) {
  if (!course || !pending) return;
  course.sweepDeferred[sweepKey(pending.ring, pending.bearing)] = now + SWEEP_DEFER_MS;
  course.sweepTarget = null;
}
function noteSweepArrived(course, me, bot = null) {
  const pending = course?.sweepTarget;
  if (!pending || !me) return false;
  const cx = Number(pending.cx ?? pending.x);
  const cz = Number(pending.cz ?? pending.z);
  const near = Math.hypot(Number(me.x) - cx, Number(me.z) - cz) <= COVER_ARRIVE
    && Math.abs(Number(me.y) - Number(pending.y)) <= 2;
  if (!near) return false;
  // m2j6: arrival is a fresh verdict. The shore can change while the bot walks
  // (the audit's (25.5,64,0.5) case), so a 6m distance is not coverage by
  // itself: the control point must still be loaded, dry and threat-free, and
  // sweepStand() must still return a real dry stand right now.
  if (!bot) {
    deferSweepTarget(course, pending);
    return false;
  }
  const hint = Math.max(Number(pending.y) || 64, Number(me.y) || 64);
  if (sweepControlPointBlocked(bot, course, { x: cx, y: pending.y, z: cz })) {
    deferSweepTarget(course, pending);
    return false;
  }
  const stand = sweepStand(bot, course, cx, cz, hint);
  if (!stand || stand.deferred || Math.hypot(Number(stand.x) - cx, Number(stand.z) - cz) > COVER_ARRIVE) {
    deferSweepTarget(course, pending);
    return false;
  }
  course.sweep[sweepKey(pending.ring, pending.bearing)] = Date.now();
  course.sweepTarget = null;
  return true;
}
function noteSweepFailure(course, sweep) {
  if (!course || !sweep) return;
  course.sweepFailed[sweepKey(sweep.ring, sweep.bearing)] = Date.now() + SCOUT_FAIL_TTL_MS;
  course.sweepTarget = null;
}
async function seekLavaStep(bot, ctx, opts = {}) {
  const state = ctx.state || {};
  const me = posOf(bot?.entity?.position);
  if (!me) return blocked("no position for lava scouting", { reason: "no-position" });
  if (skyExit(bot, me)) state._portalEverSurfaced = true;
  // m2j5: one shared goto budget for the whole portal stage beat. runLavaMold
  // hands its shore approach into this same object, so refusal #1 + beacon hurt
  // #2 can never launch a third disengage goto. A bare seekLavaStep call keeps
  // the historical two-goto cap.
  const gotoBudget = opts.gotoBudget || { used: 0, max: 2 };
  // moldBlockedUnderground trusts y>=50, but the cave at @135,49..54 has no
  // sky. Gate the scout on a real sky exit or the bot pathfinds inside rock.
  if (!activeSpeedrunCast(state) && needsSurfaceAscent(bot, me)) {
    holdNightWork(ctx);
    const tod = bot.time?.timeOfDay;
    const night = typeof tod === "number" && (tod % 24000) >= 12542 && (tod % 24000) <= 23460;
    if (night && me.y >= 48) {
      const fx = Math.floor(me.x), fy = Math.floor(me.y), fz = Math.floor(me.z);
      const hostile = Object.values(bot.entities || {}).some((e) => e?.position && e !== bot.entity && e.isValid !== false
        && (isHostileMobName(mobName(e)) || e.kind === "Hostile mobs")
        && Math.hypot(Number(e.position.x) - me.x, Number(e.position.z) - me.z) <= 16
        && Math.abs(Number(e.position.y) - me.y) <= 8);
      const roof = [2, 3, 4].some((dy) => {
        const b = blockAt(bot, fx, fy + dy, fz);
        const n = normalizeName(b?.name);
        return !!b && (COBBLE_RE.test(n) || ((b.boundingBox == null || b.boundingBox === "block") && !AIR_RE.test(n) && !FLUID_RE.test(n) && !CANOPY_RE.test(n)));
      });
      if (hostile || state._portalEverSurfaced === true || roof || bot._inShelter === true) {
        ctx.log?.("[portal] night shelter hold — skipping surface ascent until dawn/clear");
        return waiting(`night shelter hold at y=${fy} — skipping surface ascent until dawn/clear`, { reason: "night-shelter-hold", expectedWait: true });
      }
    }
    const before = Math.floor(me.y);
    const pick = await ensurePortalPickaxe(bot, ctx, { onSurface: false, minUses: 1 });
    if (pick) return pick;
    // m2i (run #15 19:31): the ascent column already owns the climb and a
    // working 59-use stone pick could finish it, yet the 160-use reserve forced
    // a 3x3 pick craft at y=60 with no sticks/planks/table and returned
    // craft-pickaxe-failed, blocking enter_nether. Mirror runLavaMold's gate:
    // an active ascent column with any working pick does not re-craft supply.
    const stone = ascentOwnsWorkingPick(ctx.state, bot)
      ? null
      : absorbCraftPickaxeFailure(await ensureStonePickaxeSupply(bot, ctx, STONE_PICK_ASCENT_USES), bot);
    if (stone) return stone;
    // m2j4: the underground/trail branch shares the same two-goto budget as
    // the surface beats; six recorded trail points may not spend six gotos.
    const up = await ascendToSurface(bot, ctx, ASCENT_BATCH, { gotoBudget });
    if (up.recovery) return up.recovery;
    const afterPos = posOf(bot?.entity?.position);
    const after = Math.floor(afterPos?.y ?? before);
    if (/^surface/.test(up.message)) {
      return acted(`surfacing for lava reconnaissance y=${before}->${after}: ${up.message}`, { reason: "surface-for-lava-cast" });
    }
    if (!ascendProgressed(up)) {
      if (inventoryPickUses(bot) <= 0 && !stonePickCraftMaterials(bot)) {
        return waiting(`no pick and no wood/cobble — holding the open route at y=${before}: ${up.message}`, {
          reason: "surface-ascent-tool-shortage",
        });
      }
      if (up.blockedBy === "water" && ctx.state && typeof ctx.state === "object") {
        ctx.state._portalAscentDir = ((Number(ctx.state._portalAscentDir) || 0) + 1) % 4;
        ctx.log?.(`[pool] far beacon deferred — water-ceiling dead-end at y=${before}; rotating dry vector dir=${ctx.state._portalAscentDir} (${up.message})`);
      }
      return blocked(`surface ascent exhausted at y=${before}: ${up.message}`, {
        reason: "surface-ascent-blocked",
        ascentExhausted: up.maneuversExhausted === true,
        ascentEscalated: up.escalated === true,
        ascentBlockedBy: up.blockedBy || null,
        ascentManeuver: up.maneuver || null,
      });
    }
    return acted(`surfacing for lava reconnaissance y=${before}->${after}: ${up.message}`, { reason: "surface-for-lava-cast" });
  }
  noteSurfaceAnchor(ctx.state, me);
  const pick = await ensurePortalPickaxe(bot, ctx, { onSurface: true, minUses: 1 });
  if (pick) return pick;
  const course = portalCourse(state, me);
  const pit = await pitEscapeStep(bot, ctx, course, gotoBudget);
  if (pit) return pit;
  noteCover(course, me.x, me.z);
  // m2j5: the pending sector's control point is validated BEFORE the arrival
  // check. A bot at (23,64,0) within 5m of a control point at (28,64,0) whose
  // bubble holds a threat or a drowned pod defers the sector instead of
  // recording it as visited.
  if (course.sweepTarget) {
    const target = course.sweepTarget;
    const point = { x: target.cx ?? target.x, y: target.y, z: target.cz ?? target.z };
    const shifted = Math.hypot(Number(target.x) - point.x, Number(target.z) - point.z) > COVER_ARRIVE;
    if (shifted || sweepControlPointBlocked(bot, course, point)) deferSweepTarget(course, target);
    else noteSweepArrived(course, me, bot);
  }
  holdNightWork(ctx);
  const meleeNear = Object.values(bot.entities || {}).filter((e) => {
    if (!e?.position || e === bot.entity || e.isValid === false) return false;
    const n = mobName(e);
    if (!(isHostileMobName(n) || e.kind === "Hostile mobs")) return false;
    if (/^(phantom|ghast|blaze|creeper|skeleton|stray|bogged|witch|pillager|evoker|vex|shulker|guardian|elder_guardian)$/.test(n)) return false;
    return Math.hypot(Number(e.position.x) - me.x, Number(e.position.z) - me.z) <= 8
      && Math.abs(Number(e.position.y) - me.y) <= 4;
  }).length;
  if (meleeNear >= 3 || (meleeNear >= 1 && Number(bot.health ?? 20) < 16)) {
    return waiting("lava scout holding for melee defense", { reason: "seek-lava-pool-defense", expectedWait: true });
  }
  // Never start a walking beat while tridents are in the air: the shield
  // owns the bot until the thrower is dead or out of range.
  if (scoutRouteHot(bot, 3000)) {
    // m2i: a hurt from a phantom 1-2m away used to park the scout in place for
    // every beat while its bearing bans rotated the whole compass. If the
    // threat cannot be safely killed on dry land, leave its bubble instead.
    const threat = nearestScoutThreat(bot);
    if (threat && scoutThreatNeedsRetreat(bot, threat)) {
      if (scoutThreatZoneSafeToBan(state, threat)) noteScoutThreatZone(course, bot, threat);
      return await scoutDisengageStep(bot, ctx, threat, { budget: gotoBudget });
    }
    if (!phantomOnlyThreat(bot) && !scoutDistantRangedPassive(bot, threat)) {
      return waiting("lava scout holding for ranged defense", {
        reason: "seek-lava-pool-defense",
        expectedWait: true,
      });
    }
  }
  // At most two real goto attempts per stage beat: a failed direct beacon hop
  // plus one immediate flank. The old recursion issued up to four gotos,
  // re-walked the same refused cell (run #16: (0,64,18) three times) and used
  // _portalScoutDepth as a re-entry guard; the bounded loop replaces it, so the
  // counter is pinned to zero and can never leak into a next beat.
  state._portalScoutDepth = 0;
  if (state._portalLavaBeacon) course.scoutWindow = null;
  else if (noteScoutProgress(course, me)) ctx.log?.(`[scout] no net progress over ${SCOUT_OSC_WINDOW} hops — pocket and trapped bearing banned ${Math.round(SCOUT_OSC_BAN_MS / 1000)}s, rotating to an outer vector`);
  const maxAttempts = Math.max(1, Math.min(2, Number(opts.maxAttempts) || 2));
  const farScanDeadline = performance.now() + FAR_LAVA_SCAN_STEP_BUDGET_MS;
  let lastMessage = "no reachable lava scout bearing";
  let retryTarget = null;
  let wetReroute = false;
  const wetReject = (r) => !!r && (r.reason === "wet_goal" || r.reason === "wet_goal_repeat" || /wet goal rejected/i.test(String(r.message || "")));
  attemptLoop: for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const at = posOf(bot?.entity?.position) || me;
    let target = retryTarget;
    retryTarget = null;
    if (!target) target = nextScoutTarget(bot, state);
    if (!target) target = nearestDryScoutCell(bot, at, course);
    if (!target) return blocked(lastMessage, { reason: "seek-lava-pool" });
    // m2j: a loaded surface mirror beyond the 48m findBlocks window is the real
    // goal. One 14-18m dry hop per beat, bending ±30/±60/±90 and shortening to
    // 8-12m around banks; the near pool scan hands the shore over at 20m.
    let beacon = farLavaBeacon(bot, state, at, ctx.log, farScanDeadline)
      || ((Number(course.scoutNoPath) >= 2 || course.shoreHandoff) ? shoreLakeWithin80(bot, state, at) : null);
    noteScanEmpty(course, state._portalLavaScanEmpty);
    if (beacon) {
      const dryCell = (x, z, hint) => dryScoutCell(bot, course, x, z, hint, beaconRelaxSince(state));
      const ray = directRayBlocked(bot, at, beacon);
      const shoreHandoff = beacon.shoreOnly === true || course.shoreHandoff === beacon.key || Number(course.scoutNoPath) >= 2;
      if (beacon.shoreOnly === true) course.shoreHandoff = beacon.key;
      let hop = null;
      let waterMode = false;
      let crossed = false;
      const budgetLeft = () => (gotoBudget ? Math.max(0, Number(gotoBudget.max ?? 2) - Number(gotoBudget.count ?? gotoBudget.used ?? 0)) : 2);
      if (ray.blocked || shoreHandoff || Number(course?.beaconWater?.bridge?.placed) > 0) {
        // m2j8: the confirmed beacon's straight ray is real water. Lock one
        // bank (Bug2), walk it in dry hops, and only a stalled flank hands the
        // crossing to the dry cobble causeway. No silent beaconHop=null.
        waterMode = true;
        const water = waterState(course, beacon.key);
        if (!Number.isFinite(water.bestBeaconDist)) water.bestBeaconDist = Infinity; if (!Number.isFinite(water.stagnantMeters)) water.stagnantMeters = 0;
        if (beacon.shoreOnly === true || course.shoreHandoff === beacon.key || (shoreHandoff && !ray.blocked)) {
          hop = shoreDescentHop(bot, at, beacon, {
            banned: (x, z) => scoutHopBanned(course, x, Math.floor(at.y), z),
            rayBanned: (deg) => descentRayBanned(course, at, deg, beacon.key),
          });
          if (hop && water.exhausted && (hop.side === water.visitedSide || Math.hypot(hop.x + 0.5 - at.x, hop.z + 0.5 - at.z) < 3)) {
            ctx.log?.(`[scout] no path x2 -> shoreline descent ${hop.x},${hop.y},${hop.z} deg=${hop.deg} skipped (passed shore side or sub-3m nudge)`);
            hop = null;
          }
          if (hop) ctx.log?.(`[scout] no path x2 -> shoreline descent ${hop.x},${hop.y},${hop.z} deg=${hop.deg} step=${hop.step} toward ${beacon.x},${beacon.z}`);
        }
        if (!hop) hop = shorelineFlankHop(bot, course, at, beacon, {
          dryCell,
          recentTimeout: Number(course.terrainTimeoutAt || 0) > Date.now() - SCOUT_RECENT_TIMEOUT_MS,
          rayBanned: (deg) => beaconRayBanned(course, at, deg, beacon.key),
        });
        if (hop) {
          ctx.log?.(`[pool] far beacon ${beacon.key} beaconHop=null water-blocked at ${ray.at?.x ?? Math.round(at.x)},${ray.at?.z ?? Math.round(at.z)} -> flank ${hop.deg}° at ${Math.round(hop.step)}m (shore side ${hop.side > 0 ? "left" : "right"}${water.locked ? ", locked" : ""}${hop.stalled ? ", bridge next" : ""})`);
        }
        const bridgeActive = !!(water.bridge && typeof water.bridge === "object" && Number(water.bridge.placed) > 0);
        const stagnantBridge = Number(water.stagnantMeters) >= SHORELINE_FLANK_BUDGET_M && (!hop || dist(at, beacon) >= Number(hop.d ?? dist(at, beacon)) - 2);
        if (bridgeActive || !hop || hop.stalled || stagnantBridge) {
          for (let bridgeTries = 0; bridgeTries < 2; bridgeTries += 1) {
          const activeNow = !!(water.bridge && typeof water.bridge === "object" && Number(water.bridge.placed) > 0);
          const shieldUp = bot?._combatReflex?._blocking === true || (bot?.usingHeldItem === true && normalizeName(bot?.inventory?.slots?.[45]?.name || "") === "shield");
          if (budgetLeft() < 1 || shieldUp || !footingSafe(bot)) { if (activeNow) return waiting(`lava beacon ${beacon.key} causeway step deferred (${budgetLeft() < 1 ? `goto budget spent ${gotoBudget?.used ?? gotoBudget?.count ?? 0}/${gotoBudget?.max ?? 2}` : shieldUp ? "shield raised" : "unsafe footing"}) — not placing a block (${countAny(bot, COBBLE_RE)} cobble)`, { reason: "seek-lava-pool", expectedWait: true }); break; }
          const bridged = await shorelineBridgeStep(bot, ctx, course, posOf(bot?.entity?.position) || at, beacon, {
            minCobble: SHORELINE_BRIDGE_MIN_COBBLE,
            maxWidth: 28,
          });
          if (bridged?.deferred) return waiting(`lava beacon ${beacon.key} causeway step deferred (${bridged.reason}) — not placing a block (${countAny(bot, COBBLE_RE)} cobble)`, { reason: "seek-lava-pool", expectedWait: true });
          const wideFlank = state._portalLavaBeacon ? fanHop(bot, course, at, beacon, BEACON_WIDE_DEG, BEACON_WIDE_STEPS, false, beaconRelaxSince(state)) : null;
          if (bridged?.reason === "no-narrow-strip" && !bridgeActive && !(wideFlank && dist(wideFlank, beacon) < dist(at, beacon) - 2)) {
            const bans = state._bridgeLaunchBans || (state._bridgeLaunchBans = {});
            const banned = (x, z) => Number(bans[`${x},${z}`]) > Date.now();
            const fromPos = posOf(bot?.entity?.position) || at;
            const lp = findBridgeLaunchPlan(bot, fromPos, beacon, { maxWidth: 28, isBanned: banned, waterY: ray.at?.y });
            if (lp && lp.dist > 0.5 && !banned(lp.launch.x, lp.launch.z)) {
              let dest = lp.launch;
              if (lp.dist > 16) { const ux = (lp.launch.x - fromPos.x) / lp.dist, uz = (lp.launch.z - fromPos.z) / lp.dist; for (let d = 16; d >= 4; d -= 2) { const wx = Math.round(fromPos.x + ux * d), wz = Math.round(fromPos.z + uz * d), c = surfaceColumn(bot, wx, wz, fromPos.y); if (c && !c.water && !c.fluid && Math.abs(c.y + 1 - fromPos.y) <= 2) { dest = { x: wx, y: c.y + 1, z: wz }; break; } } }
              if (!spendGotoBudget(gotoBudget)) return blocked(`lava beacon bridge launch approach budget spent (${gotoBudget.used}/${gotoBudget.max} gotos)`, { reason: "seek-lava-pool" });
              const walked = await scoutGoto(bot, ctx, { x: dest.x, y: dest.y, z: dest.z, range: 0.7, timeoutMs: Math.min(6000, SCOUT_TIMEOUT_MS) });
              const atPos = posOf(bot?.entity?.position) || fromPos;
              const arrived = walked?.ok === true && Math.abs(Number(atPos.y) - Number(dest.y)) <= 1.2 && Math.hypot(Number(atPos.x) - Number(dest.x), Number(atPos.z) - Number(dest.z)) <= 1.2;
              if (!arrived || feetInWater(bot)) { bans[`${lp.launch.x},${lp.launch.z}`] = Date.now() + 60000; ctx.log?.(`[pool] bridge launch ${lp.launch.x},${lp.launch.y},${lp.launch.z} approach failed (${walked?.message || "not arrived"}) — banned 60s`); break; }
              ctx.log?.(`[pool] bridge launch approach ${dest.x},${dest.y},${dest.z}${dest === lp.launch ? " (at launch)" : ` step of ${Math.round(lp.dist)}m`}`);
              if (dest !== lp.launch) return acted(`lava beacon ${beacon.key}: dry approach step to bridge launch ${dest.x},${dest.y},${dest.z} (${Math.round(lp.dist)}m to launch)`, { reason: "seek-lava-pool" });
              continue;
            }
          }
          if (bridged?.done) {
            clearWaterRoute(course, beacon.key);
            ctx.log?.(`[pool] far beacon ${beacon.key} water-blocked -> causeway reached the far bank, resuming the direct route`);
            crossed = true;
            break;
          } else if (bridged?.hop) {
            ctx.log?.(`[pool] far beacon ${beacon.key} beaconHop=null water-blocked -> bridge waterY=${bridged.waterY} step ${bridged.hop.x},${bridged.hop.y},${bridged.hop.z} face=${bridged.face.x},${bridged.face.z} (${countAny(bot, COBBLE_RE)} cobble)`);
            if (!spendGotoBudget(gotoBudget)) {
              return blocked(`lava beacon bridge hop budget spent (${gotoBudget.used}/${gotoBudget.max} gotos)`, { reason: "seek-lava-pool" });
            }
            const before = dist(at, beacon);
            const walked = await scoutGoto(bot, ctx, { x: bridged.hop.x, y: bridged.hop.y, z: bridged.hop.z, range: 0.7, timeoutMs: Math.min(6000, SCOUT_TIMEOUT_MS) });
            const after = posOf(bot?.entity?.position) || at;
            const landed = Math.abs(Number(after.y) - Number(bridged.hop.y)) <= 1.2
              && Math.hypot(Number(after.x) - Number(bridged.hop.x), Number(after.z) - Number(bridged.hop.z)) <= 1.2;
            if (!landed || feetInWater(bot)) {
              noteScoutHopArea(course, bridged.hop);
              const failure = noteBeaconFails(state, beacon, at);
              ctx.log?.(`[pool] far beacon ${beacon.key} bridge step ${bridged.hop.x},${bridged.hop.y},${bridged.hop.z} failed (${walked?.message || "not on the causeway"}) ${failure.fails}/${FAR_LAVA_FAIL_LIMIT}${failure.ban ? " — banned" : " — retrying"}`);
              lastMessage = `lava beacon bridge step ${bridged.hop.x},${bridged.hop.y},${bridged.hop.z} failed: ${walked?.message || "not on the causeway"}`;
              continue attemptLoop;
            }
            beacon.fails = 0;
            beacon.lateralStreak = 0;
            deleteBeaconEmpty(course, beacon.key);
            noteCover(course, after.x, after.z);
            state._portalScout = {
              at: Date.now(),
              phase: "beacon",
              target: { x: beacon.x, y: beacon.y, z: beacon.z },
              bearing: scoutBearingTowards(at, beacon),
              position: { x: after.x, y: after.y, z: after.z },
              moved: Math.round(before - dist(after, beacon)),
              until: Date.now() + NIGHT_WORK_MS,
            };
            const leftBridge = dist(after, beacon);
            if (leftBridge <= FAR_LAVA_ARRIVE_RANGE) {
              state._portalLavaBeacon = null; state._portalLavaBeaconSince = null; course.shoreHandoff = null; state._portalShoreLake = null; course.scoutNoPath = 0;
              clearWaterRoute(course, beacon.key);
              return acted(
                `lava beacon reached the near-pool window ${beacon.x},${beacon.y},${beacon.z} (${Math.round(leftBridge)}m, ${beacon.count} sources) — findAccessibleLavaPools owns the shore`,
                { reason: "seek-lava-pool" }
              );
            }
            if (bridgeTries >= 1 || (gotoBudget && Number(gotoBudget.count ?? gotoBudget.used ?? 0) >= Number(gotoBudget.max || 2))) {
              return acted(
                `lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: dry causeway block at ${bridged.hop.x},${bridged.hop.y},${bridged.hop.z} (${Math.round(leftBridge)}m left, ${bridged.remaining} water cells ahead)`,
                { reason: "seek-lava-pool" }
              );
            }
            continue;
          } else if (bridged) {
            if (activeNow && water.bridge && typeof water.bridge === "object") {
              const bw = water.bridge, why = bridged.message || bridged.reason, fails = (Number(bw.consecutiveFails) || 0) + 1;
              bw.consecutiveFails = fails; ctx.log?.(`[bridge] place-failed ${beacon.key} causeway step (${bridged.reason}: ${why}) ${fails}/3`);
              if (fails < 3) {
                const lcb = bw.lastConfirmedBlock, cur = posOf(bot?.entity?.position) || at;
                if (lcb && Math.hypot(Number(cur.x) - (Number(lcb.x) + 0.5), Number(cur.z) - (Number(lcb.z) + 0.5)) > 0.9 && budgetLeft() >= 1 && spendGotoBudget(gotoBudget)) {
                  const back = await scoutGoto(bot, ctx, { x: Number(lcb.x) + 0.5, y: Number(lcb.y), z: Number(lcb.z) + 0.5, range: 0.7, timeoutMs: Math.min(6000, SCOUT_TIMEOUT_MS) });
                  if (back?.ok !== false && !feetInWater(bot)) return acted(`lava beacon ${beacon.key} causeway recovery: back on lastConfirmedBlock ${Math.round(lcb.x)},${Math.round(lcb.y)},${Math.round(lcb.z)} after ${bridged.reason} (${fails}/3)`, { reason: "seek-lava-pool" });
                }
                return waiting(`lava beacon ${beacon.key} causeway step deferred (${bridged.reason}: ${why}) — keeping the active bridge (${fails}/3)`, { reason: "seek-lava-pool", expectedWait: true });
              }
              bw.consecutiveFails = 0; water.bridge = null; ctx.log?.(`[pool] far beacon ${beacon.key} causeway reset safely after ${fails} step failures — re-planning from the bank`);
              return acted(`lava beacon ${beacon.key} causeway reset after ${fails} step failures — re-planning from the bank`, { reason: "seek-lava-pool" });
            }
            ctx.log?.(bridged.reason === "place-failed" ? `[bridge] place-failed ${beacon.key}: ${bridged.message || bridged.reason}` : `[pool] far beacon ${beacon.key} beaconHop=null water-blocked -> ${hop ? "bridge not ready, keeping the shore flank" : "no dry flank and no bridge"} (${bridged.reason}${bridged.need ? `, need ${bridged.need} cobble` : ""})`);
            break;
          }
          }
        }
      } else {
        if (clearWaterRoute(course, beacon.key)) {
          ctx.log?.(`[pool] far beacon ${beacon.key} water cleared -> direct hop`);
        }
        // m2j8: on open dry ground the >20m target is walked in one clean
        // 18-20m hop; the frozen scout contract caps every dry leg at 21m.
        // A pace hop is allowed only after one real direct hop already worked
        // and never on a ray the scout just banned.
        const paceReady = !!course.beaconPace
          && String(course.beaconPace.key) === String(beacon.key)
          && Number(course.beaconPace.n) >= 2;
        const pace = paceReady
          ? shorelinePaceHop(bot, course, at, beacon, {
            dryCell,
            recentTimeout: Number(course.terrainTimeoutAt || 0) > Date.now() - SCOUT_RECENT_TIMEOUT_MS,
            rayBanned: (deg) => beaconRayBanned(course, at, deg, beacon.key),
          })
          : null;
        hop = pace || beaconHop(bot, course, at, beacon, beaconRelaxSince(state));
      }
      if (crossed) {
        return acted(
          `lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: dry causeway crossed the water, direct route resumes`,
          { reason: "seek-lava-pool" }
        );
      }
      if (hop) {
        ctx.log?.(`[pool] far beacon ${beacon.key} hop=${hop.x},${hop.y},${hop.z} deg=${hop.deg} step=${Math.round(hop.step)} dist=${Math.round(dist(at, beacon))}m`);
        if (!spendGotoBudget(gotoBudget)) {
          return blocked(`lava beacon hop budget spent (${gotoBudget.used}/${gotoBudget.max} gotos)`, { reason: "seek-lava-pool" });
        }
        const before = dist(at, beacon);
        const hpStart = Number(bot.health);
        let result = { ok: false, message: "no dry beacon hop" };
        const hopStart = performance.now();
        try {
          const hopHill = hop.hill === true || scoutHillMode(course, at, hop);
          result = await scoutGoto(bot, ctx, { x: hop.x, y: hop.y, z: hop.z, range: hopHill ? SCOUT_GOTO_RANGE_HILL : SCOUT_GOTO_RANGE_FLAT, timeoutMs: SCOUT_TIMEOUT_MS });
        } catch (err) {
          if (scoutRouteHot(bot, 5000) || Number(bot.health) < hpStart - 0.5) {
            if (!scoutDistantRangedPassive(bot, nearestScoutThreat(bot))) {
              noteScoutHopArea(course, hop);
              noteBeaconRayBan(course, at, hop.deg, beacon.key);
              return await handleScoutDefense(bot, ctx, beaconRouteTarget(at, beacon), { aborted: true, banBearing: false, budget: gotoBudget, hop });
            }
            result = { ok: false, message: "distant ranged threat non-blocking — continuing march" };
          } else throw err;
        }
        ctx.log?.(`[pool] far beacon ${beacon.key} hop goto=${Math.round(performance.now() - hopStart)}ms`);
        if (wetReject(result)) {
          noteScoutHopArea(course, hop);
          noteBeaconRayBan(course, at, hop.deg, beacon.key);
          noteScoutFailure(course, beaconRouteTarget(at, beacon));
          const failure = noteBeaconFails(state, beacon, at);
          if (!failure.ban) course.shoreHandoff = beacon.key; else { course.shoreHandoff = null; course.scoutNoPath = 0; }
          ctx.log?.(`[scout] wet goal rejected on beacon hop ${hop.x},${hop.y},${hop.z} — dry shoreline reroute`);
          lastMessage = `lava beacon hop ${hop.x},${hop.y},${hop.z} blocked: ${result?.message || "wet goal rejected"}`;
          if (attempt + 1 < maxAttempts) retryTarget = nextScoutTarget(bot, state);
          continue;
        }
        if (result?.reason === "pathfinder_timeout") course.terrainTimeoutAt = Date.now();
        if ((scoutRouteHot(bot, 5000) || Number(bot.health) < hpStart - 0.5) && !scoutDistantRangedPassive(bot, nearestScoutThreat(bot))) {
          noteScoutHopArea(course, hop);
          noteBeaconRayBan(course, at, hop.deg, beacon.key);
          return await handleScoutDefense(bot, ctx, beaconRouteTarget(at, beacon), { banBearing: false, budget: gotoBudget, hop });
        }
        const after = posOf(bot?.entity?.position) || at;
        const left = dist(after, beacon);
        const movedFromAt = dist(after, at);
        if (movedFromAt >= 2) course.scoutNoPath = 0;
        else if (result?.reason !== "pathfinder_timeout" && /no path|route blocked|no route/i.test(String(result?.message || ""))) course.scoutNoPath = (Number(course.scoutNoPath) || 0) + 1;
        noteCover(course, after.x, after.z);
        state._portalScout = {
          at: Date.now(),
          phase: "beacon",
          target: { x: beacon.x, y: beacon.y, z: beacon.z },
          bearing: scoutBearingTowards(at, beacon),
          position: { x: after.x, y: after.y, z: after.z },
          moved: Math.round(before - left),
          until: Date.now() + NIGHT_WORK_MS,
        };
        if (left <= FAR_LAVA_ARRIVE_RANGE) {
          deleteBeaconEmpty(course, beacon.key);
          state._portalLavaBeacon = null; state._portalLavaBeaconSince = null; course.shoreHandoff = null; state._portalShoreLake = null; course.scoutNoPath = 0;
          return acted(
            `lava beacon reached the near-pool window ${beacon.x},${beacon.y},${beacon.z} (${Math.round(left)}m, ${beacon.count} sources) — findAccessibleLavaPools owns the shore`,
            { reason: "seek-lava-pool" }
          );
        }
        const wst = waterState(course, beacon.key);
        const baseBest = Number.isFinite(wst.bestBeaconDist) ? wst.bestBeaconDist : before;
        if (!Number.isFinite(wst.stagnantMeters)) wst.stagnantMeters = 0;
        const improved = left <= baseBest - 2, lateralHop = hop.descent === true || Math.abs(Number(hop.deg) || 0) >= 30;
        if (!Number.isFinite(wst.bestBeaconDist) || improved) wst.bestBeaconDist = left; if (lateralHop && movedFromAt >= 3) wst.stagnantMeters += movedFromAt;
        if (before - left >= 2) {
          // m2j5: a hop that really closed the lake distance breaks the useless
          // lateral streak. Three flanks followed by a 15.93m approach and one
          // more flank must leave fails at zero.
          if (improved) { beacon.fails = 0; beacon.lateralStreak = 0; }
          deleteBeaconEmpty(course, beacon.key);
          if (!waterMode && Math.abs(Number(hop.deg) || 0) < 30) {
            const same = course.beaconPace && String(course.beaconPace.key) === String(beacon.key);
            course.beaconPace = { key: beacon.key, n: (same ? Number(course.beaconPace.n) || 0 : 0) + 1, at: Date.now() };
          }
          return acted(
            `lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: dry hop to ${hop.x},${hop.y},${hop.z} (${Math.round(left)}m left)${result?.ok ? "" : ` route=${result?.message || "no route"}`}`,
            { reason: "seek-lava-pool" }
          );
        }
        // m2j3: a pathfinder timeout that still moved the body >=2m is real
        // progress, not a retry trigger. Close the beat instead of launching the
        // second hop into the same lane.
        if (result?.reason === "pathfinder_timeout" && movedFromAt >= 2) {
          deleteBeaconEmpty(course, beacon.key);
          state._portalScoutStuck = 0;
          return acted(
            `lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: pathfinder timeout after ${Math.round(movedFromAt)}m of real movement — beat closed without a retry`,
            { reason: "seek-lava-pool" }
          );
        }
        // m2j4: a lateral flank that really moved the body (moved >= 3m) is not
        // a refusal, even when the euclidean distance to the lake did not
        // shrink on that detour. Only a hop that produced no real movement (or
        // four useless lateral hops in a row) counts as a beacon fail.
        const lateral = hop.descent === true || Math.abs(Number(hop.deg) || 0) >= 30;
        const movedEnough = movedFromAt >= 3;
        if (lateral && movedEnough) {
          deleteBeaconEmpty(course, beacon.key);
          if (waterMode) {
            if (improved) { beacon.fails = 0; beacon.lateralStreak = 0; }
            if (!improved && wst.stagnantMeters >= SHORELINE_FLANK_BUDGET_M) {
              wst.stagnantMeters = 0;
              const bBans = state._bridgeLaunchBans || (state._bridgeLaunchBans = {});
              const launch = findBridgeLaunchPlan(bot, after, beacon, { maxWidth: 28, isBanned: (x, z) => Number(bBans[`${x},${z}`]) > Date.now(), waterY: ray.at?.y });
              if (launch && launch.dist <= 0.5) { wst.stalled = true; return acted(`lava beacon ${beacon.key} 48m stagnation at the bridge start ${launch.launch.x},${launch.launch.y},${launch.launch.z} — crossing the water next`, { reason: "seek-lava-pool" }); }
              if (launch && budgetLeft() >= 1 && spendGotoBudget(gotoBudget)) {
                const walked = await scoutGoto(bot, ctx, { x: launch.launch.x + 0.5, y: launch.launch.y, z: launch.launch.z + 0.5, range: 0.7, timeoutMs: Math.min(6000, SCOUT_TIMEOUT_MS) });
                return acted(`lava beacon ${beacon.key} 48m stagnation — dry bridge start approach ${launch.launch.x},${launch.launch.y},${launch.launch.z} (${Math.round(launch.dist)}m, dry far bank ${launch.plan.far.x},${launch.plan.far.z})${walked?.ok === false ? ` (${walked.message || "no route"})` : ""}`, { reason: "seek-lava-pool" });
              }
              if (launch) return waiting(`lava beacon ${beacon.key} 48m stagnation — bridge start ${launch.launch.x},${launch.launch.y},${launch.launch.z} waits for the next beat budget`, { reason: "seek-lava-pool", expectedWait: true });
              if (!wst.sideSwitched) {
                const prevSide = Number(wst.side) || hop.side || 1;
                wst.visitedSide = prevSide; wst.side = -prevSide; wst.sideSwitched = true; wst.locked = true; wst.stuck = 0; wst.stagnantMeters = 0;
                ctx.log?.(`[pool] far beacon ${beacon.key} 48m stagnation without a bridge start — switching shore side ${prevSide > 0 ? "left" : "right"} -> ${wst.side > 0 ? "left" : "right"} (${prevSide > 0 ? "left" : "right"} sector recorded, beacon kept)`);
                return acted(`lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: 48m lateral stagnation without a bridge start — switching the shore flank to the ${wst.side > 0 ? "left" : "right"} side (passed sector recorded, beacon un-banned)`, { reason: "seek-lava-pool" });
              }
              wst.exhausted = true;
              const bx = Math.floor(Number(after.x)), by = Math.floor(Number(after.y)), bz = Math.floor(Number(after.z));
              course.hops = course.hops && typeof course.hops === "object" ? course.hops : Object.create(null);
              for (let dx = -2; dx <= 2; dx += 1) for (let dz = -12; dz <= 12; dz += 1) course.hops[`${bx + dx},${by},${bz + dz}`] = Date.now() + SCOUT_FAIL_TTL_MS;
              ctx.log?.(`[pool] far beacon ${beacon.key} 48m stagnation on the second shore side and no bridge start — local bank segment banned, beacon kept`);
              return acted(`lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: 48m stagnation on the second shore side and no bridge start — local bank segment banned, beacon kept`, { reason: "seek-lava-pool" });
            }
            return acted(
              `lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: shoreline flank ${hop.deg}° to ${hop.x},${hop.y},${hop.z} moved ${Math.round(movedFromAt)}m (${Math.round(left)}m left, water still blocks the direct ray)`,
              { reason: "seek-lava-pool" }
            );
          }
          beacon.lateralStreak = (Number(beacon.lateralStreak) || 0) + 1;
          const failsBefore = Number(beacon.fails) || 0;
          let failure = { fails: failsBefore, ban: false };
          if (beacon.lateralStreak >= BEACON_LATERAL_FAIL_LIMIT) {
            beacon.lateralStreak = 0;
            failure = noteBeaconFails(state, beacon, at);
          }
          // m2j5: the log text and the counter cannot disagree. When the streak
          // limit really counted a fail, the message says so.
          const counted = failure.fails > failsBefore;
          const outcome = failure.ban
            ? "banned"
            : counted
              ? `fail counted (${failure.fails}/${FAR_LAVA_FAIL_LIMIT})`
              : `no fail (${failure.fails}/${FAR_LAVA_FAIL_LIMIT})`;
          ctx.log?.(`[pool] far beacon ${beacon.key} lateral flank ${hop.deg}° moved ${Math.round(movedFromAt)}m without closing the lake — ${outcome}`);
          return acted(
            `lava beacon ${beacon.count} sources at ${beacon.x},${beacon.y},${beacon.z}: lateral flank to ${hop.x},${hop.y},${hop.z} moved ${Math.round(movedFromAt)}m (${Math.round(left)}m left)${failure.ban ? " — mirror banned after a useless flank streak" : counted ? ` — fail counted (${failure.fails}/${FAR_LAVA_FAIL_LIMIT})` : " — no fail counted"}`,
            { reason: "seek-lava-pool" }
          );
        }
        // A refused hop is memory, not a verdict: the hop bubble and the direct
        // approach ray are banned so the next attempt takes a real lateral fan,
        // never a ±1m nudge on the same blocked line.
        beacon.lateralStreak = 0;
        noteScoutHopArea(course, hop);
        noteBeaconRayBan(course, at, hop.deg, beacon.key);
        if (hop.descent === true) noteDescentRayBan(course, at, hop.bearing ?? hop.deg, beacon.key);
        const failure = noteBeaconFails(state, beacon, at);
        ctx.log?.(`[pool] far beacon ${beacon.key} hop ${hop.x},${hop.y},${hop.z} failed (${result?.message || "no route"}) ${failure.fails}/${FAR_LAVA_FAIL_LIMIT}${failure.ban ? " — banned" : " — flanking"}`);
        lastMessage = `lava beacon hop ${hop.x},${hop.y},${hop.z} blocked: ${result?.message || "no route"}`;
        if (failure.ban && (beacon.shoreOnly === true || course.shoreHandoff === beacon.key)) {
          course.shoreHandoff = null; course.scoutNoPath = 0; state._portalShoreLake = null;
          ctx.log?.(`[pool] far beacon ${beacon.key} shore point banned after ${FAR_LAVA_FAIL_LIMIT} refuses — rotating shore/frontier`);
        }
        continue;
      }
      if (shoreHandoff) {
        const scanIncomplete = state._portalLavaScan && !(Number(state._portalLavaScan.at) > 0);
        if (!(Number(beacon.fails) > 0 || shorePointBanned(state, beacon))) {
          if (scanIncomplete) return waiting(`lava beacon ${beacon.key} surface scan incomplete — holding the shoreline handoff`, { reason: "seek-lava-pool", expectedWait: true });
          const empty = noteBeaconEmpty(course, beacon, at);
          if (!empty.ban) return waiting(`lava beacon ${beacon.key} shoreline handoff — no dry descent/flank/bridge`, { reason: "seek-lava-pool", expectedWait: true });
          const bannedKey = beacon.key; banBeaconEverywhere(state, beacon, at); beacon = null;
          ctx.log?.(`[pool] far beacon ${bannedKey} banned after ${FAR_LAVA_FAIL_LIMIT} empty waits — rotating to the outer frontier`);
        } else if (course) { course.beaconEmpty = course.beaconEmpty && typeof course.beaconEmpty === "object" ? course.beaconEmpty : Object.create(null); let e = null; for (const alt of beaconKeyAliases(beacon.key)) if (course.beaconEmpty[alt]) { e = course.beaconEmpty[alt]; break; } if (!e) e = course.beaconEmpty[beacon.key] = { n: 0, x: Number(at.x), z: Number(at.z), held: false }; e.n = Math.max(Number(e.n) || 0, Number(beacon.fails) || 0); }
        course.shoreHandoff = null; course.scoutNoPath = 0; state._portalShoreLake = null;
      }
    }
    // m2j10: a confirmed, non-banned far beacon owns the beat. It never falls
    // through to the ring sweep/boomerang: run #18P let the boomerang drag the
    // scout east while the lake sat west. When the beacon produced no dry hop
    // this attempt, drive a dry lateral toward it (or hold), never the sweep.
    const beaconOwned = !!(beacon && state._portalLavaBeacon);
    const compactHop = !beaconOwned && Number(course.hopTimeoutStreak) >= 2;
    let goal = beaconOwned ? null : shortScoutHop(bot, at, target, course);
    if (!beaconOwned && (Number(course.hopTimeoutStreak) >= 1 || Number(course.terrainTimeoutAt || 0) > Date.now() - SCOUT_RECENT_TIMEOUT_MS)) { const lateral = fanHop(bot, course, at, target, RECOVERY_FLANK_DEG.slice(1), RECOVERY_STEPS, compactHop); if (lateral) goal = lateral; else if (attempt > 0) { lastMessage = "lava scout route blocked: timeout with no dry lateral flank"; break; } }
    if (!beaconOwned && wetReroute) {
      const descent = shoreDescentHop(bot, at, target, {
        banned: (x, z) => scoutHopBanned(course, x, Math.floor(at.y), z),
        rayBanned: (deg) => descentRayBanned(course, at, deg),
      });
      if (descent) { goal = { ...descent, hop: true }; wetReroute = false; }
    }
    if (goal?.hop) noteScoutHop(course, goal);
    const stuck = Number(state._portalScoutStuck) || 0;
    const boomerang = !beaconOwned && !!(goal && coveredElsewhere(course, at, goal));
    // m2j: hard priority for unvisited ground. The base 8 azimuths are walked
    // when the scout stalls (run #16: 12 blocked beats at @115,65,122), when the
    // ring/heading target would re-enter a 24m cell the bot already walked (the
    // final 25-35m circle), or while a started sector stand is still pending.
    // m2j2: the base ring is proactive — once the bot has moved a ring radius
    // off the exit, an unvisited base azimuth outranks the heading ladder so a
    // whole hemisphere cannot be skipped by one-way drift.
    const originDist = course.origin ? Math.hypot(Number(at.x) - Number(course.origin.x), Number(at.z) - Number(course.origin.z)) : 0;
    // Once drift is detected the base-ring commitment is sticky: walking back
    // inside the guard does not abandon the unvisited half of the ring.
    if (!course.sweepLock && originDist >= SWEEP_BASE_GUARD && baseSweepPending(course)) course.sweepLock = true;
    if (course.sweepLock && !baseSweepPending(course)) course.sweepLock = false;
    const sweepDue = !beaconOwned && (stuck >= COVER_STUCK_LIMIT
      || boomerang
      || !!course.sweepTarget
      || course.sweepLock);
    if (sweepDue) {
      const sweep = sweepTargetFor(bot, course, at, ctx.log);
      if (sweep) {
        const hop = fanHop(bot, course, at, sweep, RECOVERY_FLANK_DEG, RECOVERY_STEPS, compactHop);
        if (hop) {
          const why = stuck >= COVER_STUCK_LIMIT ? `stuck ${stuck}x` : boomerang ? "boomerang" : "base sector";
          ctx.log?.(`[scout] ${why} — covering unvisited sector bearing=${sweep.bearing} ring=${sweep.ring} toward ${sweep.x},${sweep.z}`);
          if (boomerang) {
            // m2j10: count the return per sweep sector so a repeat is bounded.
            course.boomerangs = course.boomerangs && typeof course.boomerangs === "object" ? course.boomerangs : Object.create(null);
            const bkey = sweepKey(sweep.ring, sweep.bearing);
            course.boomerangs[bkey] = (Number(course.boomerangs[bkey]) || 0) + 1;
          }
          goal = { ...hop, sweep };
        }
      }
    }
    if (beaconOwned) {
      const relax = beaconRelaxSince(state);
      let lateral = fanHop(bot, course, at, beacon, BEACON_WIDE_DEG, BEACON_WIDE_STEPS, false, relax);
      if (!lateral) lateral = shoreDescentHop(bot, at, beacon, { banned: (x, z) => scoutHopBanned(course, x, Math.floor(at.y), z), rayBanned: (deg) => descentRayBanned(course, at, deg, beacon.key) });
      if (lateral) {
        ctx.log?.(`[pool] far beacon ${beacon.key} no dry direct hop — dry flank ${lateral.deg}° at ${Math.round(lateral.step)}m (beacon owns the beat)`);
        goal = { ...lateral, beaconSweep: true, hop: true };
      } else {
        // Hold the beacon-owned beat. A real refused hop already counted its
        // fail above; a no-route beat must not ban a reachable lake (run #18P
        // was on the far shore and this must not release it to a boomerang).
        const scanIncomplete = state._portalLavaScan && !(Number(state._portalLavaScan.at) > 0);
        if (scanIncomplete) return waiting(`lava beacon ${beacon.key} surface scan incomplete — holding the causeway`, { reason: "seek-lava-pool", expectedWait: true });
        const empty = noteBeaconEmpty(course, beacon, at);
        if (!empty.ban) { ctx.log?.(`[pool] far beacon ${beacon.key} no dry hop and no dry lateral flank — holding the causeway route`);
          return waiting(`lava beacon ${beacon.key} water-locked with no dry flank — holding for the causeway`, { reason: "seek-lava-pool", expectedWait: true }); }
        const bannedKey = beacon.key; banBeaconEverywhere(state, beacon, at); beacon = null; goal = shortScoutHop(bot, at, target, course);
        ctx.log?.(`[pool] far beacon ${bannedKey} banned after ${FAR_LAVA_FAIL_LIMIT} empty waits — rotating to the outer frontier`);
      }
    }
    if (!goal) {
      const flankKey = `${Number(target.ring) || 0}:${((Number(target.bearing) % 8) + 8) % 8}`;
      course.flankTries = course.flankTries && typeof course.flankTries === "object" ? course.flankTries : Object.create(null);
      const tries = (Number(course.flankTries[flankKey]) || 0) + 1;
      if (tries > SCOUT_FLANK_SECTOR_LIMIT) {
        delete course.flankTries[flankKey];
        noteScoutFailure(course, target);
        course.ring = Math.min(SCOUT_RING_RADII.length - 1, Math.max(Number(course.ring) || 0, (Number(target.ring) || 0) + 1));
        const shore = shoreDescentHop(bot, at, target, { banned: (x, z) => scoutHopBanned(course, x, Math.floor(at.y), z) });
        if (shore) {
          goal = { ...shore, hop: true };
          ctx.log?.(`[scout] flank limit ${SCOUT_FLANK_SECTOR_LIMIT} on bearing=${target.bearing} ring=${target.ring} — sector banned, shoreline descent ${shore.x},${shore.y},${shore.z}`);
        } else {
          ctx.log?.(`[scout] flank limit ${SCOUT_FLANK_SECTOR_LIMIT} on bearing=${target.bearing} ring=${target.ring} — sector banned, ring shifted to ${course.ring}`);
          const retry = attempt + 1 < maxAttempts ? nextScoutTarget(bot, state) : null;
          if (retry) { retryTarget = retry; continue; }
        }
      } else {
        const flank = fanHop(bot, course, at, target, RECOVERY_FLANK_DEG, RECOVERY_STEPS, compactHop);
        if (flank) {
          course.flankTries[flankKey] = tries;
          goal = flank;
          ctx.log?.(`[scout] no dry ${SCOUT_STEP_MIN}-${SCOUT_STEP_MAX}m hop toward bearing=${target.bearing} — flanking ${flank.deg}° at ${Math.round(flank.step)}m (${tries}/${SCOUT_FLANK_SECTOR_LIMIT})`);
        }
      }
    }
    if (goal && gotoBudget && Number(gotoBudget.count ?? gotoBudget.used ?? 0) >= gotoBudget.max) {
      lastMessage = "lava scout goto budget spent";
      break;
    }
    // Every attempted endpoint joins the short hop memory, fan/sweep included:
    // a repeated ring radius must not re-walk the same compass cell.
    if (goal) noteScoutHop(course, goal);
    const sector = scoutSectorKey(target);
    state._portalScout = {
      at: Date.now(),
      phase: "moving",
      anchor: { ...course.anchor },
      target: { x: (goal || target).x, y: (goal || target).y, z: (goal || target).z },
      bearing: target.bearing,
      ring: target.ring,
      sector,
      until: Date.now() + NIGHT_WORK_MS,
    };
    await equipCheapestPickaxe(bot, ctx);
    const hpBefore = Number(bot.health);
    let result = { ok: false, message: "no dry short hop" };
    if (goal) {
      if (!spendGotoBudget(gotoBudget)) {
        lastMessage = "lava scout goto budget spent";
        break;
      }
      try {
        const goalHill = goal.hill === true || scoutHillMode(course, at, goal);
        const hopTimeout = compactHop ? Math.min(SCOUT_TIMEOUT_MS, SCOUT_COMPACT_TIMEOUT_MS) : SCOUT_TIMEOUT_MS;
        result = await scoutGoto(bot, ctx, { x: goal.x, y: goal.y, z: goal.z, range: goalHill ? SCOUT_GOTO_RANGE_HILL : SCOUT_GOTO_RANGE_FLAT, timeoutMs: hopTimeout });
      } catch (err) {
        // The combat reflex cancelled the step for a trident volley. Ban only
        // the live threat's sector and disengage away from it.
        const hotNow = scoutRouteHot(bot, 5000) || Number(bot.health) < hpBefore - 0.5;
        if (hotNow && !phantomOnlyThreat(bot) && !scoutDistantRangedPassive(bot, nearestScoutThreat(bot))) {
          return await handleScoutDefense(bot, ctx, target, { aborted: true, budget: gotoBudget });
        }
        if (hotNow) result = { ok: false, message: scoutDistantRangedPassive(bot, nearestScoutThreat(bot)) ? "distant ranged threat non-blocking — continuing march" : "phantom shield handled by combat reflex" };
        else throw err;
      }
    }
    // A hit landed (or a thrower appeared) during the walk: the bearing is a
    // water ambush, not a scout route. Ban its sector and let the shield finish
    // first; a dry disengage replaces standing inside the mob's trigger bubble.
    if ((scoutRouteHot(bot, 5000) || Number(bot.health) < hpBefore - 0.5) && !phantomOnlyThreat(bot) && !scoutDistantRangedPassive(bot, nearestScoutThreat(bot))) {
      return await handleScoutDefense(bot, ctx, target, { budget: gotoBudget });
    }
    const afterScout = posOf(bot?.entity?.position);
    const movedDist = afterScout ? dist(afterScout, at) : 0;
    const movedXZ = afterScout ? Math.hypot(afterScout.x - at.x, afterScout.z - at.z) : 0;
    const localGoal = goal?.local === true;
    if (wetReject(result) && movedDist < SCOUT_PROGRESS_MIN) {
      const wetAt = goal || target;
      noteScoutHopArea(course, wetAt);
      noteScoutFailure(course, target);
      if (goal?.sweep) noteSweepFailure(course, goal.sweep);
      if (beacon && goal?.deg != null) noteBeaconRayBan(course, at, goal.deg, beacon.key);
      wetReroute = true;
      ctx.log?.(`[scout] wet goal rejected at ${Math.round(Number(wetAt.x))},${Math.round(Number(wetAt.z))} — banned, switching to a dry shoreline flank`);
      lastMessage = `lava scout route blocked: ${result?.message || "wet goal rejected (route)"}`;
      if (attempt + 1 < maxAttempts) {
        const retry = nextScoutTarget(bot, state);
        retryTarget = retry;
        if (retry && `${retry.x},${retry.z}` !== `${target.x},${target.z}`) {
          ctx.log?.(`[scout] bearing=${target.bearing} blocked — rotating to bearing=${retry.bearing} ring=${retry.ring} in the same beat`);
        }
        continue;
      }
    }
    const timedOut = result?.reason === "pathfinder_timeout";
    if (timedOut) course.terrainTimeoutAt = Date.now();
    const terrainSector = goal?.sweep ? goal.sweep : target;
    const terrainSweep = !!goal?.sweep;
    const localOk = !localGoal || (result?.ok === true && movedXZ >= SCOUT_PROGRESS_MIN);
    const reached = !!goal && !!afterScout && Math.hypot(afterScout.x - goal.x, afterScout.z - goal.z) <= SCOUT_REACHED_RANGE + 0.5 && Math.abs(afterScout.y - goal.y) <= 2 && localOk;
    if (localOk && (reached || movedDist >= SCOUT_PROGRESS_MIN)) course.scoutNoPath = 0;
    else if (!timedOut && /no path|route blocked|no route|no dry short hop/i.test(String(result?.message || ""))) course.scoutNoPath = (Number(course.scoutNoPath) || 0) + 1;
    if (reached) {
      noteScoutHopOutcome(course, { timedOut, moved: movedDist, clean: result?.ok === true });
      resetTerrainFailure(course, terrainSector, terrainSweep);
      noteScoutReached(course, goal);
      if (course.flankTries) delete course.flankTries[`${Number(target.ring) || 0}:${((Number(target.bearing) % 8) + 8) % 8}`];
      noteCover(course, afterScout.x, afterScout.z);
      const sweepClosed = noteSweepArrived(course, afterScout, bot);
      state._portalScoutStuck = 0;
      turnScoutHeading(course, { failed: false });
      state._portalScout = {
        ...state._portalScout,
        at: Date.now(),
        phase: "reached",
        position: { x: afterScout.x, y: afterScout.y, z: afterScout.z },
        moved: Math.round(movedDist),
        until: Date.now() + NIGHT_WORK_MS,
      };
      if (goal.sweep) {
        // m2j6: the log cannot claim coverage when the sector was deferred. A
        // threat that appeared en route or a stand that vanished is an explicit
        // deferred message, never a "covered" one.
        // m2j7: a deferred message requires a sector that was really written to
        // sweepDeferred and removed from pending. An intermediate hop toward a
        // distant control point (X=60 -> X=42 -> X=28) is progress, not a
        // vanished stand, and must log as an approach.
        const sweepDeferredKey = sweepKey(goal.sweep.ring, goal.sweep.bearing);
        const sectorDeferred = Number(course.sweepDeferred?.[sweepDeferredKey]) > Date.now()
          && !course.sweepTarget;
        if (sweepClosed) {
          return acted(
            `lava scout covered unvisited sector bearing=${goal.sweep.bearing} ring=${goal.sweep.ring} stand=${goal.x},${goal.y},${goal.z} (moved ${Math.round(movedDist)}m)`,
            { reason: "seek-lava-pool" }
          );
        }
        if (sectorDeferred) {
          return waiting(
            `lava scout deferred unvisited sector bearing=${goal.sweep.bearing} ring=${goal.sweep.ring} stand=${goal.x},${goal.y},${goal.z} (moved ${Math.round(movedDist)}m) — the control point is no longer a safe dry stand`,
            { reason: "seek-lava-pool", expectedWait: true }
          );
        }
        return acted(
          `lava scout approaching unvisited sector bearing=${goal.sweep.bearing} ring=${goal.sweep.ring}: advanced ${Math.round(movedDist)}m to ${goal.x},${goal.y},${goal.z}, control point ${goal.sweep.cx ?? goal.sweep.x},${goal.sweep.cz ?? goal.sweep.z} still pending`,
          { reason: "seek-lava-pool" }
        );
      }
      if (goal.hop) {
        return acted(
          `lava scout advanced ${Math.round(movedDist)}m toward bearing=${target.bearing} ring=${target.ring} hop=${goal.x},${goal.z} target=${target.x},${target.z}`,
          { reason: "seek-lava-pool" }
        );
      }
      return acted(
        `reconnoitred lava sector bearing=${target.bearing} ring=${target.ring} target=${goal.x},${goal.y},${goal.z} step=${target.step}`,
        { reason: "seek-lava-pool" }
      );
    }
    // A one-metre shove is not exploration: only a real advance keeps the beat
    // honest, and the sector stays unvisited until the bot actually stands on it.
    // m2j3: a pathfinder timeout that still moved the body >=2m is progress —
    // close the beat instead of an immediate same-lane retry.
    const timedOutWithMove = timedOut && movedDist >= 2;
    if (localOk && (movedDist >= SCOUT_PROGRESS_MIN || timedOutWithMove)) {
      if (timedOut) {
        noteScoutHopOutcome(course, { timedOut: true, moved: movedDist });
        const tf = noteTerrainFailure(course, terrainSector, { timeout: true, sweep: terrainSweep }, ctx.log);
        if (tf.blocked) { noteScoutFailure(course, target); if (goal?.sweep) noteSweepFailure(course, goal.sweep); }
        state._portalScoutStuck = tf.blocked ? 0 : stuck;
      } else {
        noteScoutHopOutcome(course, { clean: result?.ok === true, moved: movedDist });
        resetTerrainFailure(course, terrainSector, terrainSweep);
        state._portalScoutStuck = 0;
      }
      noteCover(course, afterScout.x, afterScout.z);
      noteSweepArrived(course, afterScout, bot);
      turnScoutHeading(course, { failed: false });
      state._portalScout = {
        ...state._portalScout,
        at: Date.now(),
        phase: "advanced",
        position: afterScout ? { x: afterScout.x, y: afterScout.y, z: afterScout.z } : null,
        moved: Math.round(movedDist),
        until: Date.now() + NIGHT_WORK_MS,
      };
      return acted(
        `lava scout advanced ${Math.round(movedDist)}m toward bearing=${target.bearing} ring=${target.ring} target=${target.x},${target.z}${result?.ok ? "" : ` route=${result?.message || "no route"}`}`,
        { reason: "seek-lava-pool" }
      );
    }
    noteScoutHopOutcome(course, { timedOut, moved: movedDist });
    const terrainFail = noteTerrainFailure(course, terrainSector, { timeout: timedOut, sweep: terrainSweep }, ctx.log);
    if (!timedOut && /no path/i.test(String(result?.message || ""))) {
      noteScoutHopArea(course, goal || target);
      noteFrontierChunk(course, (goal || target).x, (goal || target).z, "terrain_blocked");
    }
    if (terrainFail.blocked) {
      if (!localGoal) state._portalScoutStuck = 0;
      if (goal?.sweep) noteSweepFailure(course, goal.sweep);
      noteScoutFailure(course, target);
      turnScoutHeading(course, { failed: true });
    } else if (timedOut) {
      state._portalScoutStuck = stuck;
    } else {
      if (goal?.sweep) noteSweepFailure(course, goal.sweep);
      noteScoutFailure(course, target);
      turnScoutHeading(course, { failed: true });
      state._portalScoutStuck = stuck + 1;
    }
    state._portalScout = { ...state._portalScout, at: Date.now(), phase: "failed", moved: Math.round(movedDist), until: Date.now() + NIGHT_WORK_MS };
    // m2e: a blocked bearing rotates to the next azimuth in this same beat, but
    // the course ring is NOT reset to 0 (run #11 did that five times and spent
    // 11 minutes orbiting 18-54m around the old centre).
    if (attempt + 1 < maxAttempts) {
      const retry = nextScoutTarget(bot, state);
      retryTarget = retry;
      if (retry && `${retry.x},${retry.z}` !== `${target.x},${target.z}`) {
        ctx.log?.(`[scout] bearing=${target.bearing} blocked — rotating to bearing=${retry.bearing} ring=${retry.ring} in the same beat`);
      }
    }
    lastMessage = `lava scout route blocked: ${result?.message || "no route"}`;
  }
  return blocked(lastMessage, { reason: "seek-lava-pool" });
}
/** Direct overworld Nether-entry stage: reuse, relight/build, or lava-cast a portal. */
export function createOverworldPortalStage(deps = {}) {
  // m2m: the production path is lava-mold.js:executeLavaMoldStep. An injected
  // cast is a test/legacy hook only; progression.js:castPortalLavaMold is not
  // referenced by this module any more.
  const castPortal = typeof deps.castPortalLavaMold === "function" ? deps.castPortalLavaMold : null;
  return defineStage({
    id: "overworld.portal",
    goals: ["enter_nether"],
    canRun(ctx) {
      if (isNetherDimension(ctx?.snapshot?.dimension)) return false;
      if (!normalizeName(ctx?.snapshot?.dimension).includes("overworld")) return false;
      if (anyBucketCount(ctx?.snapshot || ctx?.bot || null) === 0) return false;
      const core = equipmentDeficits(ctx?.snapshot);
      if (core.coreReady !== true && !(core.coreMissing.every((m) => m === "food") && portalFoodSoftBypass(null, ctx?.snapshot, ctx?.state))) return false;
      // An active mold owns the world state (staged fluids, its chosen shore).
      // A temporarily filled bucket pair (water_bucket + lava_bucket, so no
      // empty "bucket") must not hand the beat to supply recovery and strand
      // the half-poured frame.
      if (activeMold(ctx?.state) || activeSpeedrunCast(ctx?.state)) return true;
      // Core armor is not enough to leave the overworld. While any supply item
      // is short, nether.expedition owns the recovery so the portal path can
      // never be admitted without a pick/wood/table/bucket/lighter contract.
      return portalSupplyDeficits(null, ctx?.snapshot, { state: ctx?.state }).ready === true;
    },
    estimate(snapshot, ctx) {
      if (isNetherDimension(snapshot?.dimension)) return { deficit: 0, cost: 1, utility: 0, goal: "done" };
      if (anyBucketCount(snapshot) === 0) return { deficit: 8, cost: 60, utility: 0, goal: "armor_shield_food" };
      const core = equipmentDeficits(snapshot);
      if (core.coreReady !== true && !(core.coreMissing.every((m) => m === "food") && portalFoodSoftBypass(null, snapshot, ctx?.state))) return { deficit: 0, cost: 1, utility: 0, goal: "enter_nether" };
      if (activeMold(ctx?.state) || activeSpeedrunCast(ctx?.state)) return { deficit: 8, cost: 30, utility: 0.4, goal: "enter_nether" };
      if (!portalSupplyDeficits(null, snapshot, { state: ctx?.state }).ready) return { deficit: 5, cost: 60, utility: 0.05, goal: "armor_shield_food" };
      return { deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" };
    },
    isDone(ctx) {
      return isNetherDimension(ctx?.snapshot?.dimension);
    },
    async step(bot, ctx) {
      if (isNetherDimension(bot)) return done("already in the_nether", { phase: "nether", milestone: "PORTAL" });
      // m2j5: one budget object per portal stage beat, threaded through the
      // mold approach, the ascent, the seek hop and any hurt retreat.
      const stepCtx = { ...ctx, castPortalLavaMold: castPortal, gotoBudget: { count: 0, max: 2 } };
      // m2j3: one 48m nether_portal scan per step. Its positions are handed to
      // enterLitPortal so the entry does not repeat the same blockAt walk.
      const litPortals = portalPositions(bot, 48);
      const litAlready = litPortals.length
        ? blockAt(bot, litPortals[0].x, litPortals[0].y, litPortals[0].z)
          || { name: "nether_portal", position: new Vec3(litPortals[0].x, litPortals[0].y, litPortals[0].z) }
        : null;
      if (litAlready) {
        const pick = await ensurePortalPickaxe(bot, stepCtx, {
          onSurface: skyExit(bot, posOf(bot?.entity?.position)),
          require: true,
        });
        if (pick) return pick;
        const tableNote = await ensureNetherCraftingTable(bot, stepCtx);
        const entered = await enterLitPortal(bot, { ...stepCtx, knownPortals: litPortals });
        if (entered.ok) clearNightWork(stepCtx);
        if (entered.ok) {
          return done(`entered the_nether${tableNote ? `; ${tableNote}` : ""}`, {
            phase: "portal",
            milestone: "PORTAL",
            reason: "enter-nether-portal",
          });
        }
        if (entered.reason === "supply-shortage") {
          return blocked(`lit portal entry refused: ${entered.message || "supply shortage"}`, {
            phase: "portal",
            reason: "portal-entry-supply",
          });
        }
        return waiting(`entering lit portal: ${entered.message || "still overworld"}`, {
          phase: "portal",
          reason: "enter-nether-portal",
        });
      }
      // An active mold outranks reusing a half-built/complete frame and any new
      // pool scan: the mould and its staged fluids are real world progress.
      if (activeMold(ctx.state)) return await continueActiveMold(bot, stepCtx);
      const frame = scanObsidianFrame(bot, 24);
      const obsidian = exactCount(bot, "obsidian");
      if (frame && (frame.complete || obsidian >= frame.missing)) {
        const light = await ensureLighter(bot, stepCtx);
        if (light.result) return light.result;
        if (!light.ready) return blocked("standing portal frame needs flint_and_steel", { reason: "lighter-missing" });
        const lit = await buildObsidianPortal(bot, stepCtx, frame);
        if (lit) return await enterAfterLight(bot, stepCtx, lit, "light-portal");
        // Unchanged doorway blockers are not progress: report a waiting beat,
        // not an acted "resisted completion".
        if (!interiorReady(bot, frame)) {
          return waiting(`standing portal frame doorway still blocked ${frame.ringHave}/10`, {
            phase: "portal",
            reason: "light-portal-blocked",
          });
        }
        return acted(`standing portal frame resisted completion ${frame.ringHave}/10`, { phase: "portal", reason: "light-portal" });
      }
      if (obsidian >= 10) {
        const light = await ensureLighter(bot, stepCtx);
        if (light.result) return light.result;
        if (!light.ready) return blocked("obsidian portal build needs flint_and_steel", { reason: "lighter-missing" });
        const lit = await buildObsidianPortal(bot, stepCtx);
        if (lit) return await enterAfterLight(bot, stepCtx, lit, "build-obsidian-portal");
        return acted("obsidian portal site blocked; rotating build site", { phase: "portal", reason: "build-obsidian-portal" });
      }
      let pool = lavaPoolNear(bot, ctx.state, 48);
      if (!pool && activeSpeedrunCast(ctx.state)) { const sc = ctx.state._speedrunCast, site = sc.site; pool = { key: sc.poolKey || site.key, lakeY: site.oy, sources: Array.isArray(sc.sources) ? sc.sources : [] }; }
      if (pool) {
        const casted = await tryLavaCast(bot, stepCtx, pool);
        if (casted || activeSpeedrunCast(ctx.state)) return casted || waiting("speedrun cast resume pending", { phase: "portal", reason: "speedrun-resume" });
      }
      const meSurface = posOf(bot?.entity?.position);
      // The kit is a surface contract. Underground the ascent owns the beat;
      // gathering/crafting here would spend the climb budget in the cave.
      if (needsSurfaceAscent(bot, meSurface)) return await seekLavaStep(bot, stepCtx, { gotoBudget: stepCtx.gotoBudget });
      const pick = await ensurePortalPickaxe(bot, stepCtx, { onSurface: skyExit(bot, meSurface) });
      if (pick) return pick;
      const prep = await prepareCastKit(bot, stepCtx);
      if (prep.result) return prep.result;
      if (!prep.ready) return blocked(`portal casting kit missing: ${prep.missing.join("+")}`, { reason: "cast-kit-missing" });
      return await seekLavaStep(bot, stepCtx, { gotoBudget: stepCtx.gotoBudget });
    },
  });
}
export class OverworldPortalStage {
  constructor(deps = {}) {
    return createOverworldPortalStage(deps);
  }
}
