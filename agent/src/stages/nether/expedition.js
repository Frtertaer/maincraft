import { defineStage, done, waiting } from "../../planner/stage.js";
import { countExact, dimensionName, isNetherDimension } from "../../planner/snapshot.js";
import {
  activeSpeedrunCast,
  equipmentDeficits,
  equipmentStep,
  needsOverworldResupply,
  portalSupplyDeficits,
} from "./equipment.js";
import { barterComplete, barterStep, barterTransactionActive, clearBarterMemory } from "./barter.js";
import { knownFortressTarget, retreatToShelter, scoutDryBfs, scoutStep, travelStep } from "./travel.js";
import { syncGoldReachabilityBans } from "./gold-route.js";
import { ensureNetherStonePickStep, netherGoldApproachBlocked, recordNetherGoldStep } from "./nether-survival.js";
import { blazeStep } from "./blazes.js";

function countAny(snapshot, names) {
  return names.reduce((sum, name) => sum + (countExact(snapshot, name) || 0), 0);
}

function split3SurfaceKit(snapshot) {
  return (
    countAny(snapshot, ["iron_pickaxe", "diamond_pickaxe", "netherite_pickaxe"]) > 0 &&
    countExact(snapshot, "shield") > 0 &&
    countAny(snapshot, ["bucket", "water_bucket", "lava_bucket", "milk_bucket"]) > 0
  );
}

function goldHelmetPrepAvailable(snapshot) {
  if (snapshot?.armor?.hasGoldHelmet === true) return false;
  return (
    countExact(snapshot, "golden_helmet") > 0 ||
    countExact(snapshot, "gold_ingot") + Math.floor((countExact(snapshot, "gold_nugget") || 0) / 9) >= 5
  );
}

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
  if (typeof a.distanceTo === "function") {
    try {
      return a.distanceTo(b);
    } catch {
      /* fall through */
    }
  }
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

/**
 * Milestone-1 prepared Nether expedition stage: kit, gold helmet, conservative barter, travel, blaze fight; portal owned by overworld.portal.
 */
export function createNetherExpeditionStage() {
  return defineStage({
    id: "nether.expedition",
    goals: ["armor_shield_food", "gold_helmet", "fire_resistance_barter", "fortress", "seven_blaze_rods"],

    canRun(ctx) {
      const phase = String(ctx?.phase || ctx?.state?.phase || "");
      if (isNetherDimension(ctx?.snapshot?.dimension)) return true;
      if (["portal", "nether", "blaze"].includes(phase)) return true;
      const overworld = String(ctx?.snapshot?.dimension || "").includes("overworld");
      if (overworld) {
        const activeCast = activeSpeedrunCast(ctx?.state);
        const deficits = equipmentDeficits(ctx?.snapshot);
        if (["food_armor", "diamond"].includes(phase) && !deficits.coreReady) return true;
        // Core armor is only half the entry kit: a missing stone pick, wood,
        // table, cobble, bucket or lighter keeps supply recovery here instead
        // of letting the portal stage act without a surface contract.
        if (!activeCast && deficits.coreReady && !portalSupplyDeficits(null, ctx?.snapshot, { state: ctx?.state }).ready) return true;
        if (!activeCast && split3SurfaceKit(ctx?.snapshot)) return true;
      }
      const rods = countExact(ctx?.snapshot || {}, "blaze_rod");
      return rods > 0 || !!ctx?.state?.fortressContact;
    },

    estimate(snapshot, ctx) {
      if ((countExact(snapshot, "blaze_rod") || 0) >= 7) return { deficit: 0, cost: 1, utility: 0, goal: "done" };
      const eq = equipmentDeficits(snapshot);
      if (!eq.coreReady) return { deficit: 10, cost: 180, utility: 10 / 180, goal: "armor_shield_food" };
      const inNether = isNetherDimension(snapshot?.dimension);
      // In the overworld the gold helmet is only an immediate convenience
      // craft when its materials are already aboard. Without them the direct
      // overworld.portal stage owns enter_nether; gold ore/nuggets are a
      // Nether-side expedition concern, never a legacy phaseDiamond detour.
      if (!inNether) {
        if (goldHelmetPrepAvailable(snapshot)) return { deficit: 5, cost: 20, utility: 0.25, goal: "gold_helmet" };
        const supply = portalSupplyDeficits(null, snapshot, { state: ctx?.state });
        if (!supply.ready) return { deficit: 9, cost: 90, utility: 0.1, goal: "armor_shield_food" };
        return { deficit: 0, cost: 1, utility: 0, goal: "enter_nether" };
      }
      if (!snapshot?.armor?.hasGoldHelmet) return { deficit: 8, cost: 90, utility: 8 / 90, goal: "gold_helmet" };
      if (!barterComplete(snapshot)) return { deficit: 7, cost: 150, utility: 7 / 150, goal: "fire_resistance_barter" };
      const rods = countExact(snapshot, "blaze_rod") || 0;
      return { deficit: 7 - rods, cost: 150, utility: Math.max(0.01, (7 - rods) / 150), goal: "seven_blaze_rods" };
    },

    isDone(ctx) {
      return countExact(ctx?.snapshot || {}, "blaze_rod") >= 7;
    },

    async step(bot, ctx) {
      const state = ctx.state || {};
      state.plannerMetrics = state.plannerMetrics || {};
      const snapshot = ctx.snapshot;
      const inNether = isNetherDimension(snapshot?.dimension);
      const rods = countExact(snapshot, "blaze_rod") || 0;
      if (rods >= 7) return done("7 blaze rods secured", { phase: "blaze", milestone: "BLAZE_RODS_7" });

      if (inNether && (snapshot.hp || 20) < 8) {
        return await retreatToShelter(bot, ctx, "critical-hp");
      }

      const tx = state._plannerBarter, txUntil = tx ? Number(tx.claimedAt ? tx.payoutDeadline : tx.hardDeadline) : 0;
      if (inNether && snapshot?.armor?.hasGoldHelmet === true && barterComplete(snapshot)) { if (state._plannerBarter) state._plannerBarter = null; clearBarterMemory(state); }
      if (inNether && snapshot?.armor?.hasGoldHelmet === true && !barterComplete(snapshot) && barterTransactionActive(state)) {
        if (!tx?.claimedAt && Number.isFinite(txUntil) && Date.now() >= txUntil) state._plannerBarter = null;
        if (barterTransactionActive(state)) return { phase: "barter", ...(await barterStep(bot, ctx)) };
      }

      const pickRes = await ensureNetherStonePickStep(bot, ctx);
      if (pickRes) return pickRes;

      const initialDeficits = equipmentDeficits(snapshot);
      const overworldGoldPrep = !inNether && goldHelmetPrepAvailable(snapshot);
      const overworldSupply = !inNether && initialDeficits.coreReady && !portalSupplyDeficits(bot, snapshot, { state: ctx.state }).ready;
      if (inNether && netherGoldApproachBlocked(bot, ctx)) {
        state._forceTunnelRelocate = true;
        if (state.memory && typeof state.memory === "object") state.memory._forceTunnelRelocate = true;
        return await scoutStep(bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 14, timeoutMs: 6500, forcedRelocate: true, snapshot });
      }
      if (overworldSupply || (!initialDeficits.ready && (!initialDeficits.coreReady || inNether || overworldGoldPrep))) {
        if (dimensionName(snapshot?.dimension) === "the_nether" && !snapshot?.armor?.hasGoldHelmet &&
            typeof bot?.findBlocks === "function" && typeof bot.blockAt === "function" &&
            !goldHelmetPrepAvailable(snapshot) && !goldHelmetPrepAvailable(bot) &&
            !countExact(snapshot, "gold_helmet") && !countExact(bot, "gold_helmet")) {
          syncGoldReachabilityBans(bot, ctx, scoutDryBfs);
        }
        const equipment = await equipmentStep(bot, ctx);
        if (recordNetherGoldStep(bot, ctx, equipment)) {
          state._forceTunnelRelocate = true;
          if (state.memory && typeof state.memory === "object") state.memory._forceTunnelRelocate = true;
          return await scoutStep(bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 14, timeoutMs: 6500, forcedRelocate: true, snapshot });
        }
        if (equipment.status === "blocked" && inNether) {
          // Nether-local gold scarcity is not an overworld kit failure. Shop
          // the nearby netherrack shelves first; only a real core deficit
          // (armor/shield/food) may route the bot back through the portal.
          if (/gold-shortage/.test(String(equipment.reason || ""))) {
            const forcedRelocate = state._forceTunnelRelocate === true || state.memory?._forceTunnelRelocate === true;
            return await scoutStep(bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 14, timeoutMs: 6500, forcedRelocate, snapshot });
          }
          if (needsOverworldResupply(snapshot)) {
            return await travelStep(bot, ctx, "resupply");
          }
        }
        return { phase: "nether_prep", ...equipment };
      }

      // Core-ready overworld preparation ends here. overworld.portal owns the
      // enter_nether goal directly; a missing gold helmet is mined/crafted in
      // the Nether and must never reopen progression.js phaseDiamond supply.
      if (!inNether) {
        return waiting("core kit ready — enter_nether is owned by overworld.portal", {
          phase: "portal",
          reason: "enter-nether-next",
        });
      }

      if (needsOverworldResupply(snapshot)) {
        return await travelStep(bot, ctx, "resupply");
      }

      if (!barterComplete(snapshot)) {
        const barter = await barterStep(bot, ctx);
        // gold-shortage already scouts the Nether inside barter.js; it must
        // never bounce the bot to the overworld while the core kit is intact.
        if (barter.status === "blocked" && /kit-shortage/.test(String(barter.reason || "")) && needsOverworldResupply(snapshot)) {
          return await travelStep(bot, ctx, "resupply");
        }
        return { phase: "barter", ...barter };
      }

      // Fortress-search timing starts when the expedition first accepts the
      // fortress goal, not when travel happens to execute a long goto. If the
      // fortress is already known within 7 blocks, stamp found-at as well so
      // a skipped travelStep still produces a complete (possibly zero) split.
      if (!state.plannerMetrics.fortressGoalAcceptedAt) state.plannerMetrics.fortressGoalAcceptedAt = Date.now();
      const fortress = knownFortressTarget(bot, state, snapshot);
      if (fortress && !state.plannerMetrics.fortressFoundAt) state.plannerMetrics.fortressFoundAt = Date.now();
      const me = posOf(bot?.entity?.position);
      if (!fortress || dist(me, fortress) > 7) {
        const travel = await travelStep(bot, ctx, "fortress");
        return { phase: "travel", ...travel };
      }

      const blaze = await blazeStep(bot, ctx);
      return { phase: "blaze", ...blaze };
    },
  });
}

export class NetherExpeditionStage {
  constructor() {
    return createNetherExpeditionStage();
  }
}
