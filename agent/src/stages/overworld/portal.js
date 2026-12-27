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
import { AIR_RE, ASCENT_BATCH, ASCENT_BLOCKED_RADIUS, ASCENT_BUDGET_MS, ASCENT_DIG_MS, ASCENT_DIRECT_TUNNEL_MIN, ASCENT_DIR_NAMES, ASCENT_ESCAPE_MAX, ASCENT_ESCAPE_MIN, ASCENT_ESCAPE_RETRY_MIN, ASCENT_FALL_PAUSE_MS, ASCENT_JUMP_MS, ASCENT_MOVE_MS, ASCENT_PILLAR_COBBLE, ASCENT_PILLAR_MAX, ASCENT_PILLAR_MIN, BEACON_FLANK_DEG, BEACON_LATERAL_FAIL_LIMIT, BEACON_RAY_TTL_MS, BEACON_STEPS, BEACON_WIDE_DEG, BEACON_WIDE_STEPS, CANOPY_RE, COBBLE_RE, COVER_ARRIVE, COVER_STUCK_LIMIT, FAR_LAVA_ARRIVE_RANGE, FAR_LAVA_BAN_MS, FAR_LAVA_CLUSTER_MIN, FAR_LAVA_FILTER_OWN_SLICE, FAR_LAVA_POOL_BAN_RADIUS, FAR_LAVA_RAW_CHUNK_CAP, FAR_LAVA_RAW_REJECT_MS, FAR_LAVA_RESCAN_MOVE, FAR_LAVA_RESCAN_MS, FAR_LAVA_SCAN_BUDGET_MS, FAR_LAVA_SCAN_RADIUS, FAR_LAVA_SCAN_SLICES, FAR_LAVA_SCAN_SLICE_BUDGET_MS, FAR_LAVA_SCAN_STEP_BUDGET_MS, FLUID_RE, HOT_RE, MOLD_DECLINE_RESITE_AFTER, MOLD_SITE_FAIL_LIMIT, NIGHT_WORK_MS, PORTAL_ENTRY_BUDGET_MS, RECOVERY_FLANK_DEG, RECOVERY_STEPS, SCOUT_BEARING_CASCADE_LIMIT, SCOUT_FAIL_TTL_MS, SCOUT_OSC_BAN_MS, SCOUT_OSC_WINDOW, SCOUT_POOL_APPROACH_FAILS, SCOUT_PROGRESS_MIN, SCOUT_REACHED_RANGE, SCOUT_RETREAT_KEEP_DIST, SCOUT_RETREAT_MAX, SCOUT_RETREAT_MIN, SCOUT_RETREAT_PROGRESS, SCOUT_RING_RADII, WATER_CEILING_BAND, WATER_CEILING_BAN_MS, anyBucketCount, ascentWaterlogged, banPool, beaconSkyOpen, blockAt, countAny, dist, exactCount, frontierGain, inventoryPickUses, isBlockWaterlogged, needsSurfaceAscent, noteFrontierChunk, open, pitCell, poolMirrorUnderSky, posOf, runAction, shoreUnderSky, skyColumnAbove, skyExit, sleep, spendGotoBudget, withoutPathDigging } from "./portal/common.js";
import { approachStandable, buildObsidianPortal, castKitStatus, clearFrameInterior, ensureLighter, enterLitPortal, evaluateFrameSite, interiorReady, portalPositions, prepareCastKit, scanObsidianFrame } from "./portal/frame.js";
import { activeMold, activeMoldKitMissing, castWithinBudget, chooseMoldPad, clearNightWork, clearPoolApproachFailure, ensureMoldPad, ensureNetherCraftingTable, enterAfterLight, holdNightWork, moldDeclineDiagnostic, moldOrigin, moldPoolKey, moldSnapshot, noteMoldScaffoldFailure, notePoolApproachFailure, noteSurfaceAnchor, shorePointBanned } from "./portal/mold.js";
import { ASCENT_PLAN_ORDER, absorbCraftPickaxeFailure, advanceAscentPlan, ascendProgressed, ascentAquiferBlocked, ascentBlockersText, ascentBodyHazard, ascentBotInWater, ascentDirToward, ascentDryColumn, ascentDryDownHazard, ascentDryStandCell, ascentHasStonePick, ascentInventorySignature, ascentMemory, ascentOwnsWorkingPick, ascentRead, ascentStepBackCandidates, ascentVisitedKey, ascentWaterRoofAhead, chooseAscentTrajectoryDir, chooseAscentTunnel, clearAscentVisitedNear, floodedFaceAt, hopSideways, nearestAscentDryEdge, nearestTrailIndex, noteAscentEdge, noteAscentLadder, noteAscentTunnelBan, noteAscentVisited, noteConfirmedY, noteFloodedFace, resetAscentGuard, reverseEdgeBlocked, sealAscentBreachNear, sealBreachCell, swimUpOpenWater, trailCellWalkable, trailPoints } from "./portal/ascent.js";
import { SWEEP_BASE_GUARD, banScoutBearing, baseSweepPending, beaconRayBanned, beaconRouteTarget, cellTerrainScore, coveredElsewhere, deferSweepTarget, descentRayBanned, drownedNear, farthestBearingFromThreats, findDryPitRim, hillJumpBad, mobName, nearestScoutThreat, noteBeaconRayBan, noteCover, noteScanEmpty, noteScoutFailure, noteScoutHop, noteScoutHopArea, noteScoutProgress, noteScoutThreatZone, noteSweepArrived, noteSweepFailure, noteTerrainFailure, phantomOnlyThreat, pitTrapped, pocketBanned, portalCourse, pruneScoutFailures, resetTerrainFailure, scoutAwayBearing, scoutBanned, scoutBannedBearingCount, scoutBearingTowards, scoutDistantRangedPassive, scoutEmptyClearance, scoutEmptyRadius, scoutHillMode, scoutPathCellBad, scoutRetreatTarget, scoutRingRadius, scoutRouteHot, scoutTargetKey, scoutThreatBanned, scoutThreatNeedsRetreat, scoutThreatZoneSafeToBan, sweepControlPointBlocked, sweepKey, sweepTargetFor, terrainBlocked, trimScoutMemory, turnScoutHeading } from "./portal/scout-sweep.js";
import { addLavaSource, banPoint, beaconProximityBan, beaconRelaxSince, candidateChunkLoaded, candidateLateDirtyChunks, chunkRevisionAt, collectDirtyScanChunks, columnHasLight, columnSkyOpen, darkSkySection, fallbackLavaSources, finalizeLoadedLavaScan, installChunkRevisionListeners, keepBeaconSince, lavaChunkKey, lavaChunkKeyParts, lavaScanCandidates, lavaScanDiagnostics, lavaScanFor, lavaScanState, liveBeaconSources, liveLavaStateVerdict, liveLevel0Lava, newLavaScan, openAboveLava, openBeaconSources, prepareFilteredLavaScan, refreshScannedLavaColumns, revalidateFilteredLavaScan, scanLoadedLavaSources, startDirtyRecheck } from "./portal/lava-scan.js";
export { PORTAL_ENTRY_BUDGET_MS, needsSurfaceAscent, skyExit, enterLitPortal, evaluateFrameSite, clearFrameInterior, castKitStatus, moldSnapshot, chooseAscentTrajectoryDir, scoutThreatNeedsRetreat, baseSweepPending, sweepTargetFor, lavaScanDiagnostics };
const SCOUT_STEP_MIN = 14;
const SCOUT_STEP_MAX = 18;
const SCOUT_COMPACT_STEPS = [10, 9, 8];
const SCOUT_COMPACT_TIMEOUT_MS = 3000;
const SCOUT_TIMEOUT_MS = 4500, SCOUT_TERRAIN_TTL_MS = 180000, SCOUT_TERRAIN_FAIL_LIMIT = 2, SCOUT_RECENT_TIMEOUT_MS = 20000, SCOUT_GOTO_RANGE_FLAT = 2.5, SCOUT_GOTO_RANGE_HILL = 2.0;
const SCOUT_APPROACH_MAX = 12;
const SCOUT_APPROACH_HANDOFF = 20;
const SCOUT_RETREAT_TIMEOUT_MS = 4500;
const FAR_LAVA_FAIL_LIMIT = 3;
const SCOUT_FLANK_SECTOR_LIMIT = 3;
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
const PIT_BLOCKS = ["cobblestone", "cobbled_deepslate", "blackstone", "stone", "dirt", "deepslate", "netherrack", "andesite", "diorite", "granite"];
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
