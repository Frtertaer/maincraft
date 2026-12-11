import { defineStage, acted, blocked, done, waiting } from "../../planner/stage.js";
import { countExact, isNetherDimension } from "../../planner/snapshot.js";
import { equipmentDeficits, equipmentStep, needsOverworldResupply } from "./equipment.js";
import { barterComplete, barterStep } from "./barter.js";
import { knownFortressTarget, retreatToShelter, travelStep } from "./travel.js";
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

function legacyAsStage(result) {
  return result?.ok
    ? acted(result.message || "legacy overworld/portal step", { milestone: result.milestone, telemetry: result.telemetry })
    : blocked(result?.message || "legacy overworld/portal step failed", { reason: "legacy-supply" });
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

async function legacyStepAsStage(bot, ctx) {
  if (!ctx.legacyAdapter) return blocked("legacy adapter unavailable for overworld preparation", { reason: "legacy-missing" });
  const deficits = equipmentDeficits(ctx.snapshot);
  if (!deficits.coreReady) {
    return waiting(`overworld armor preparation held by expedition: ${deficits.coreMissing.join("+") || "armor"}`, {
      phase: "nether_prep",
      reason: "armor-prep-hold",
    });
  }
  return legacyAsStage(await ctx.legacyAdapter.step(bot, ctx.mcData, ctx.state, ctx.log));
}

/**
 * Milestone-1 prepared Nether expedition. This is deliberately a stage, not
 * a copy of progression.js: it sequences the migrated concerns (kit, gold
 * helmet, conservative barter, travel, prepared blaze fight) and uses the
 * sole legacy adapter only for still-unmigrated overworld/portal supply work.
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
      if (overworld && ["food_armor", "diamond"].includes(phase) && !equipmentDeficits(ctx?.snapshot).coreReady) return true;
      if (overworld && split3SurfaceKit(ctx?.snapshot)) return true;
      const rods = countExact(ctx?.snapshot || {}, "blaze_rod");
      return rods > 0 || !!ctx?.state?.fortressContact;
    },

    estimate(snapshot) {
      if ((countExact(snapshot, "blaze_rod") || 0) >= 7) return { deficit: 0, cost: 1, utility: 0, goal: "done" };
      const eq = equipmentDeficits(snapshot);
      if (!eq.coreReady) return { deficit: 10, cost: 180, utility: 10 / 180, goal: "armor_shield_food" };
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

      const initialDeficits = equipmentDeficits(snapshot);
      if (!initialDeficits.ready) {
        const equipment = await equipmentStep(bot, ctx);
        if (equipment.status === "blocked" && inNether) {
          return await travelStep(bot, ctx, "resupply");
        }
        return { phase: "nether_prep", ...equipment };
      }

      // Fully prepared but still outside: the portal/overworld ladder is the
      // unmigrated part of Milestone 1. This is the sole legacy call in this
      // planner step and it happens before any Nether combat goal exists.
      if (!inNether) {
        const legacy = await legacyStepAsStage(bot, ctx);
        return { phase: ctx.phase || "portal", ...legacy };
      }

      if (needsOverworldResupply(snapshot)) {
        return await travelStep(bot, ctx, "resupply");
      }

      if (!barterComplete(snapshot)) {
        const barter = await barterStep(bot, ctx);
        if (barter.status === "blocked" && /gold-shortage|kit-shortage/.test(String(barter.reason || ""))) {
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
