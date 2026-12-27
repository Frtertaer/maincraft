// m2b23 independent adversarial QA for commit 8ed5244 (surface admission + enter-nether handoff).
// Strictly additive: real planner/equipment exports on synthetic bot/snapshots, no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { collectSnapshot } from "../src/planner/snapshot.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import { createNetherExpeditionStage } from "../src/stages/nether/expedition.js";
import { createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import { acted, waiting } from "../src/planner/stage.js";
import {
  ARMOR_SOFT_BYPASS_TTL_MS,
  equipmentDeficits,
  isOnOpenSurface,
  portalSupplyDeficits,
} from "../src/stages/nether/equipment.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");

function item(name, count = 1, extra = {}) {
  return { name, count, type: 1, slot: -1, metadata: 0, nbt: null, durabilityUsed: 0, ...extra };
}

function makeBot({ inventory = [], armor = {}, offhand = null, surface = true, dimension = "minecraft:overworld" } = {}) {
  const bot = new EventEmitter();
  let liveSurface = surface;
  const slots = Array(46).fill(null);
  let nextSlot = 9;
  const place = (it, slot) => { const s = slot ?? nextSlot++; slots[s] = { ...it, slot: s }; };
  for (const it of inventory) place(it);
  if (offhand) place(offhand, 45);
  const armorSlot = { head: 5, torso: 6, legs: 7, feet: 8 };
  for (const [part, it] of Object.entries(armor)) if (it) place(it, armorSlot[part]);
  bot.username = "m2b23qa";
  bot.registry = null;
  bot.entity = { id: 0, position: new Vec3(0.5, surface ? 64 : 19, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true };
  bot.entities = {}; bot.players = {}; bot.game = { dimension, minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 };
  bot.inventory = { slots, items() { return slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); } };
  bot.heldItem = null;
  bot.blockAt = (pos) => {
    const x = Math.floor(Number(pos?.x)), y = Math.floor(Number(pos?.y)), z = Math.floor(Number(pos?.z));
    if (![x, y, z].every(Number.isFinite)) return null;
    if (liveSurface) return { name: "air", boundingBox: "empty", skyLight: 15, position: { x, y, z } };
    return y >= Math.floor(bot.entity.position.y) + 2
      ? { name: "stone", boundingBox: "block", skyLight: 0, position: { x, y, z } }
      : { name: "air", boundingBox: "empty", skyLight: 0, position: { x, y, z } };
  };
  bot.setSurface = (value) => { liveSurface = value === true; bot.entity.position = new Vec3(0.5, liveSurface ? 64 : 19, 0.5); };
  bot.findBlock = () => null; bot.findBlocks = () => [];
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.pathfinder = { movements: { canDig: false }, goal: null, setGoal(g) { this.goal = g; }, goto: async () => {}, stop() {} };
  bot.world = { raycast: () => null };
  return bot;
}

function coreBot(opts = {}) {
  const inv = [item("stone_pickaxe", 1, { maxDurability: 131, durabilityUsed: 131 - (opts.stoneUses ?? 95) })];
  if (opts.ironPick !== false) inv.push(item("iron_pickaxe", 1, { maxDurability: 250, durabilityUsed: 0 }));
  if (opts.buckets !== false) inv.push(item("bucket"), item("water_bucket"));
  inv.push(item("cooked_beef", opts.food ?? 2), item("crafting_table"), item("cobblestone", 64));
  inv.push(item("oak_log", 2), item("stick", 4), item("flint_and_steel"));
  const bypassUntil = opts.bypassUntil ?? Date.now() + ARMOR_SOFT_BYPASS_TTL_MS;
  const bot = makeBot({
    inventory: inv, armor: opts.armor === false ? {} : { torso: item("iron_chestplate") },
    offhand: opts.shield === false ? null : item("shield"),
    surface: opts.surface !== false, dimension: opts.dimension || "minecraft:overworld",
  });
  return { bot, state: { memory: { armorSoftBypass: { until: bypassUntil } } }, bypassUntil };
}

function snapOf(bot, state, over = {}) {
  const snap = collectSnapshot(bot, state);
  const until = Number(state?.memory?.armorSoftBypass?.until) || 0;
  if (until > Date.now()) snap._armorSoftBypassUntil = until;
  return Object.assign(snap, over);
}

function captureModule(record, handler) {
  return {
    id: "qa.capture", goals: ["enter_nether"], canRun: () => true, isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "enter_nether" }),
    step: async (_bot, ctx) => { record.push(await handler(ctx)); return acted("captured", { phase: "portal" }); },
  };
}

const mkPlanner = (modules, nowFn = () => 5_000_000_000, progressionStep = async () => ({ ok: true }), detectPhase = () => "diamond") =>
  createUtilityPlanner({ progressionStep, modules, detectPhase, now: nowFn });
const attachPlanner = (planner, bot, state) => planner.attach({ bot, mcData: { itemsByName: {}, blocksByName: {} }, state, generation: 1 });

describe("m2b23-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] #19W surface 40-use floor vs underground/non-overworld 96-use floor", async () => {
  const portalStage = createOverworldPortalStage();
  const expStage = createNetherExpeditionStage();
  {
    // 1A: overworld open surface, core kit + active armorSoftBypass, stonePickUses=95.
    const { bot, state, bypassUntil } = coreBot({ stoneUses: 95 });
    assert.equal(isOnOpenSurface(bot), true, "1A live open-surface predicate");
    assert.ok(bypassUntil - Date.now() > ARMOR_SOFT_BYPASS_TTL_MS - 5000, "1A bypass TTL active");
    const calls = [];
    let seen = null;
    const portal = {
      ...portalStage,
      step: async (_b, ctx) => {
        calls.push("portal");
        const refreshed = ctx.refreshSnapshot();
        seen = {
          stamped: ctx.snapshot._onSurface, refreshed: refreshed._onSurface,
          supplyNull: portalSupplyDeficits(null, ctx.snapshot, { state: ctx.state }),
          supplyLive: portalSupplyDeficits(bot, ctx.snapshot, { state: ctx.state }),
          refreshedSupply: portalSupplyDeficits(null, refreshed, { state: ctx.state }),
        };
        return acted("entered the_nether", { phase: "portal", reason: "enter-nether-portal" });
      },
    };
    const exp = { ...expStage, step: async () => { calls.push("exp"); return waiting("core kit ready", { phase: "portal", reason: "enter-nether-next" }); } };
    const planner = mkPlanner([portal, exp]);
    attachPlanner(planner, bot, state);
    const out = await planner.step();
    assert.deepEqual(calls, ["portal"], `1A overworld.portal claims enter_nether immediately: ${JSON.stringify(calls)}`);
    assert.equal(out.status, "acted", `1A planner result: ${JSON.stringify(out)}`);
    assert.equal(out.reason, "enter-nether-portal", `1A portal owns the beat: ${JSON.stringify(out)}`);
    assert.ok(seen, "1A portal capture ran");
    assert.equal(seen.stamped, true, "1A goal-planner stamps snapshot._onSurface=true");
    assert.equal(seen.refreshed, true, "1A refreshSnapshot keeps _onSurface=true");
    for (const [label, supply] of [["null", seen.supplyNull], ["live", seen.supplyLive], ["refreshed", seen.refreshedSupply]]) {
      assert.equal(supply.onSurface, true, `1A ${label}: surface floor selected`);
      assert.equal(supply.stonePickEntryUses, 40, `1A ${label}: entry floor 40 at 95 uses`);
      assert.equal(supply.ready, true, `1A ${label}: ready kit at 95 surface uses`);
      assert.equal(supply.missing.includes("stone_pickaxe"), false, `1A ${label}: no stone pick deficit`);
    }
    assert.equal(planner._routeCooldowns.size, 0, "1A zero route cooldown");
    assert.equal(planner._routeFailures.size, 0, "1A zero route refusal");
    assert.equal(planner._lastWait, null, "1A zero waiting hold");
    assert.equal([...planner._routeCooldowns.keys()].some((k) => k.startsWith("nether.expedition:")), false, "1A no expedition cooldown");
    assert.equal(planner.lastModuleId, "overworld.portal", "1A portal incumbent");
  }
  {
    // 1A-39: 39 uses on the surface is still a real stone-pick deficit.
    const { bot, state } = coreBot({ stoneUses: 39 });
    assert.equal(isOnOpenSurface(bot), true, "1A-39 surface predicate");
    const snap = snapOf(bot, state, { _onSurface: true });
    for (const [label, supply] of [["null", portalSupplyDeficits(null, snap, { state })], ["live", portalSupplyDeficits(bot, snap, { state })]]) {
      assert.equal(supply.onSurface, true, `1A-39 ${label}: surface floor`);
      assert.equal(supply.stonePickEntryUses, 40, `1A-39 ${label}: entry floor 40`);
      assert.ok(supply.missing.includes("stone_pickaxe"), `1A-39 ${label}: 39 uses still deficient`);
      assert.equal(supply.ready, false, `1A-39 ${label}: not ready`);
    }
    assert.equal(portalStage.canRun({ snapshot: snap, state }), false, "1A-39 overworld.portal not admitted");
    assert.equal(expStage.estimate(snap, { state }).goal, "armor_shield_food", "1A-39 expedition recovers pick");
  }
  {
    // 1B: underground stonePickUses=95 with unstamped snapshot keeps strict 96 floor.
    const { bot, state } = coreBot({ stoneUses: 95 });
    bot.setSurface(false);
    assert.equal(isOnOpenSurface(bot), false, "1B underground predicate");
    const raw = snapOf(bot, state);
    assert.equal(raw._onSurface, undefined, "1B unstamped snapshot has no _onSurface");
    for (const [label, supply] of [["null", portalSupplyDeficits(null, raw, { state })], ["live", portalSupplyDeficits(bot, raw, { state })]]) {
      assert.equal(supply.onSurface, false, `1B ${label}: underground floor`);
      assert.equal(supply.stonePickEntryUses, 96, `1B ${label}: strict 96 floor`);
      assert.ok(supply.missing.includes("stone_pickaxe"), `1B ${label}: 95 underground uses deficient`);
      assert.equal(supply.ready, false, `1B ${label}: not ready underground`);
    }
    assert.equal(portalStage.canRun({ snapshot: raw, state }), false, "1B overworld.portal not admitted underground");
    assert.notEqual(portalStage.estimate(raw, { state }).goal, "enter_nether", "1B portal gets no enter_nether goal");
    assert.equal(expStage.estimate(raw, { state }).goal, "armor_shield_food", "1B expedition keeps recovery goal");
    const seen = [];
    const planner = mkPlanner([captureModule(seen, (ctx) => {
      const refreshed = ctx.refreshSnapshot();
      const supply = portalSupplyDeficits(null, ctx.snapshot, { state: ctx.state });
      return {
        stamped: ctx.snapshot._onSurface,
        hasProperty: Object.prototype.hasOwnProperty.call(ctx.snapshot, "_onSurface"),
        refreshed: refreshed._onSurface, entry: supply.stonePickEntryUses,
        missing: supply.missing.includes("stone_pickaxe"),
      };
    })]);
    attachPlanner(planner, bot, state);
    await planner.step();
    assert.equal(seen[0].hasProperty, true, "1B planner stamps _onSurface on overworld snapshots");
    assert.equal(seen[0].stamped, false, "1B stamp is false underground");
    assert.equal(seen[0].refreshed, false, "1B refreshed stamp is false underground");
    assert.equal(seen[0].entry, 96, "1B stamped snapshot reads 96 underground");
    assert.equal(seen[0].missing, true, "1B stamped snapshot demands stone pick");
  }
  {
    // 1B-nether: non-overworld never gets stamped true.
    const { bot, state } = coreBot({ dimension: "minecraft:the_nether" });
    const seen = [];
    const planner = mkPlanner([captureModule(seen, (ctx) => {
      const refreshed = ctx.refreshSnapshot();
      return {
        stamped: ctx.snapshot._onSurface,
        hasProperty: Object.prototype.hasOwnProperty.call(ctx.snapshot, "_onSurface"),
        refreshed: refreshed._onSurface,
        refreshedHasProperty: Object.prototype.hasOwnProperty.call(refreshed, "_onSurface"),
      };
    })]);
    attachPlanner(planner, bot, state);
    await planner.step();
    assert.equal(seen[0].stamped, undefined, "1B-nether not stamped true");
    assert.equal(seen[0].hasProperty, false, "1B-nether snapshot has no stamp");
    assert.equal(seen[0].refreshed, undefined, "1B-nether refreshed not stamped true");
    assert.equal(seen[0].refreshedHasProperty, false, "1B-nether refreshed has no stamp");
  }
});

test("[QA-2] live bot overrides stale snapshot surface, refreshSnapshot flips both ways", async () => {
  {
    // 2A: stale True snapshot, live underground bot.
    const { bot, state } = coreBot({ stoneUses: 95 });
    const staleTrue = snapOf(bot, state, { _onSurface: true });
    bot.setSurface(false);
    assert.equal(isOnOpenSurface(bot), false, "2A live underground predicate");
    const live = portalSupplyDeficits(bot, staleTrue, { state });
    assert.equal(live.onSurface, false, "2A live bot beats stale _onSurface=true");
    assert.equal(live.stonePickEntryUses, 96, "2A live underground floor is 96");
    assert.ok(live.missing.includes("stone_pickaxe"), "2A 95 deficient against live underground 96");
    assert.equal(portalSupplyDeficits(null, staleTrue, { state }).onSurface, true, "2A snapshot-only still trusts stamp");
  }
  {
    // 2A-reverse: stale False snapshot, live surface bot.
    const { bot, state } = coreBot({ stoneUses: 95 });
    const staleFalse = snapOf(bot, state, { _onSurface: false });
    const live = portalSupplyDeficits(bot, staleFalse, { state });
    assert.equal(isOnOpenSurface(bot), true, "2A-reverse live surface predicate");
    assert.equal(live.onSurface, true, "2A-reverse live bot beats stale _onSurface=false");
    assert.equal(live.stonePickEntryUses, 40, "2A-reverse live surface floor is 40");
    assert.equal(live.ready, true, "2A-reverse 95 surface uses ready with live bot");
    assert.equal(live.missing.includes("stone_pickaxe"), false, "2A-reverse no stone pick deficit");
    assert.equal(portalSupplyDeficits(null, staleFalse, { state }).onSurface, false, "2A-reverse snapshot-only trusts stale false");
  }
  {
    // 2B: refreshSnapshot flips underground->surface and surface->underground in step.
    const { bot, state } = coreBot({ stoneUses: 95, surface: false });
    state.nextSurface = true;
    const seen = [];
    const planner = mkPlanner([captureModule(seen, (ctx) => {
      const start = ctx.snapshot._onSurface;
      const same = ctx.refreshSnapshot()._onSurface;
      if (ctx.state.nextSurface != null) bot.setSurface(ctx.state.nextSurface);
      const refreshed = ctx.refreshSnapshot();
      const supplyRefreshed = portalSupplyDeficits(null, refreshed, { state: ctx.state });
      const startSupply = portalSupplyDeficits(null, ctx.snapshot, { state: ctx.state });
      return {
        start, same, toggled: refreshed._onSurface,
        refreshedOnSurface: supplyRefreshed.onSurface,
        refreshedEntry: supplyRefreshed.stonePickEntryUses,
        refreshedMissingStone: supplyRefreshed.missing.includes("stone_pickaxe"),
        startEntry: startSupply.stonePickEntryUses,
      };
    })]);
    attachPlanner(planner, bot, state);
    await planner.step();
    state.nextSurface = false;
    await planner.step();
    state.nextSurface = null;
    await planner.step();
    assert.equal(seen[0].start, false, "2B beat1 start underground");
    assert.equal(seen[0].same, false, "2B beat1 refresh underground");
    assert.equal(seen[0].toggled, true, "2B underground->surface refresh flips true");
    assert.equal(seen[0].refreshedOnSurface, true, "2B refreshed surface floor");
    assert.equal(seen[0].refreshedEntry, 40, "2B refreshed surface entry floor 40");
    assert.equal(seen[0].refreshedMissingStone, false, "2B refreshed surface has no stone pick deficit");
    assert.equal(seen[0].startEntry, 96, "2B beat1 step snapshot underground floor 96");
    assert.equal(seen[1].start, true, "2B beat2 step snapshot follows surface transition");
    assert.equal(seen[1].same, true, "2B beat2 refresh surface");
    assert.equal(seen[1].toggled, false, "2B surface->underground refresh flips false");
    assert.equal(seen[1].refreshedOnSurface, false, "2B refreshed snapshot restores underground floor");
    assert.equal(seen[1].refreshedEntry, 96, "2B refreshed underground entry floor 96");
    assert.equal(seen[1].refreshedMissingStone, true, "2B refreshed underground demands stone pick");
    assert.equal(seen[1].startEntry, 40, "2B beat2 step snapshot surface floor 40");
    assert.equal(seen[2].start, false, "2B beat3 re-stamps underground after beat2 transition");
    assert.equal(seen[2].same, false, "2B beat3 refresh matches underground");
    assert.equal(seen[2].toggled, false, "2B beat3 refresh remains underground");
    assert.equal(seen[2].startEntry, 96, "2B beat3 step snapshot underground floor 96");
  }
});

test("[QA-3] enter-nether-next handoff: live portal handoff, no-alternative loop guard, no stuck handoff", async () => {
  const { bot, state } = coreBot({ stoneUses: 95 });
  {
    // 3A: live overworld.portal exists; handoff clears hysteresis refusal/cooldown next beat.
    const clock = { t: 10_000_000 };
    let expSteps = 0, portalSteps = 0;
    const exp = {
      id: "nether.expedition", goals: ["armor_shield_food"], canRun: () => true, isDone: () => false,
      estimate: () => ({ deficit: 1, cost: 20, utility: 0.05, goal: "armor_shield_food" }),
      step: async () => { expSteps += 1; return waiting("core kit ready — enter_nether is owned by overworld.portal", { phase: "portal", reason: "enter-nether-next" }); },
    };
    const portal = {
      id: "overworld.portal", goals: ["enter_nether"], canRun: () => true, isDone: () => false,
      estimate: () => ({ deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" }),
      step: async () => { portalSteps += 1; return acted("entered the_nether", { phase: "portal", reason: "enter-nether-portal" }); },
    };
    const planner = mkPlanner([exp, portal], () => clock.t);
    attachPlanner(planner, bot, state);
    planner.lastModuleId = "nether.expedition";
    const first = await planner.step();
    assert.equal(first.status, "waiting", `3A beat1 expedition holds: ${JSON.stringify(first)}`);
    assert.equal(first.reason, "enter-nether-next", "3A beat1 handoff reason preserved");
    assert.equal(expSteps, 1, "3A beat1 expedition ran via hysteresis");
    assert.equal(portalSteps, 0, "3A beat1 portal not yet run");
    assert.equal(planner._handoffModuleId, "nether.expedition", "3A handoff recorded");
    assert.equal(planner._routeFailures.size, 0, "3A no refusal armed by handoff message");
    assert.equal(planner._routeCooldowns.size, 0, "3A no cooldown armed by handoff message");
    assert.equal(planner._lastWait, null, "3A no waiting hold armed by handoff message");
    clock.t += 1000;
    const second = await planner.step();
    assert.equal(second.status, "acted", `3A beat2 portal acts: ${JSON.stringify(second)}`);
    assert.equal(second.reason, "enter-nether-portal", "3A beat2 portal owns enter_nether");
    assert.equal(portalSteps, 1, "3A beat2 portal ran");
    assert.equal(expSteps, 1, "3A beat2 expedition not re-run");
    assert.equal(planner._handoffModuleId, null, "3A handoff flag consumed");
    assert.equal(planner._routeCooldowns.size, 0, "3A still zero cooldown");
  }
  {
    // 3C: handoff does not stick; losing a core item immediately restores expedition ownership/goal.
    const clock = { t: 30_000_000 };
    const fixture = coreBot({ stoneUses: 95 });
    const fbot = fixture.bot, fstate = fixture.state;
    let expSteps = 0, portalSteps = 0, legacy = 0;
    const expCalls = [];
    const exp = {
      id: "nether.expedition", goals: ["armor_shield_food", "enter_nether"], isDone: () => false,
      canRun: (ctx) => {
        const eq = equipmentDeficits(ctx.snapshot, { state: ctx.state });
        return !eq.coreReady ? ["food_armor", "diamond"].includes(ctx.phase) : true;
      },
      estimate: (snapshot, ctx) => {
        const eq = equipmentDeficits(snapshot, { state: ctx.state });
        if (!eq.coreReady) return { deficit: 10, cost: 180, utility: 10 / 180, goal: "armor_shield_food" };
        const supply = portalSupplyDeficits(null, snapshot, { state: ctx.state });
        if (!supply.ready) return { deficit: 9, cost: 90, utility: 0.1, goal: "armor_shield_food" };
        return { deficit: 0.5, cost: 10, utility: 0.05, goal: "enter_nether" };
      },
      step: async (_b, ctx) => {
        expSteps += 1;
        const eq = equipmentDeficits(ctx.snapshot, { state: ctx.state });
        if (!eq.coreReady) { expCalls.push("armor_shield_food"); return acted("core deficit — resume armor_shield_food", { phase: "nether_prep", reason: "armor_shield_food" }); }
        expCalls.push("enter-nether-next");
        return waiting("core kit ready — enter_nether is owned by overworld.portal", { phase: "portal", reason: "enter-nether-next" });
      },
    };
    const portalStage = createOverworldPortalStage();
    const portal = {
      ...portalStage,
      step: async () => { portalSteps += 1; return acted("entered the_nether", { phase: "portal", reason: "enter-nether-portal" }); },
    };
    const planner = mkPlanner([exp, portal], () => clock.t, async () => { legacy += 1; return { ok: true }; });
    attachPlanner(planner, fbot, fstate);
    planner.lastModuleId = "nether.expedition";
    await planner.step();
    assert.equal(expSteps, 1, "3C beat1 expedition handoff");
    assert.equal(portalSteps, 0, "3C beat1 portal waits");
    clock.t += 1000;
    await planner.step();
    assert.equal(portalSteps, 1, "3C beat2 portal owns enter_nether");
    assert.equal(planner._handoffModuleId, null, "3C handoff flag cleared at beat2");
    fbot.inventory.slots[45] = null;
    clock.t += 1000;
    const third = await planner.step();
    assert.equal(third.status, "acted", `3C beat3 expedition resumes immediately: ${JSON.stringify(third)}`);
    assert.equal(third.reason, "armor_shield_food", "3C beat3 returns armor_shield_food");
    assert.equal(expCalls[expCalls.length - 1], "armor_shield_food", "3C beat3 expedition executed recovery");
    assert.equal(expSteps, 2, "3C beat3 expedition owns the beat");
    assert.equal(planner.lastEstimate?.goal, "armor_shield_food", "3C beat3 estimate goal armor_shield_food");
    assert.equal(planner._handoffModuleId, null, "3C no lingering handoff after resume");
    assert.equal([...planner._routeCooldowns.keys()].some((k) => k.startsWith("nether.expedition:")), false, "3C no expedition cooldown penalty");
    assert.equal([...planner._routeFailures.keys()].some((k) => k.startsWith("nether.expedition:")), false, "3C no expedition refusal penalty");
    fbot.inventory.slots[45] = { ...item("shield"), slot: 45 };
    clock.t += 1000;
    await planner.step();
    assert.equal(expSteps, 3, "3C beat4 restored expedition gets normal hysteresis");
    assert.equal(legacy, 0, "3C 0 legacy fallback");
  }
  for (const variant of [
    { label: "portal canRun=false", portalCanRun: false, portalCooldown: false },
    { label: "portal in route cooldown", portalCanRun: true, portalCooldown: true },
  ]) {
    // 3B: no live alternative -> handoff must not allow unguarded infinite spam.
    const clock = { t: 20_000_000 };
    let expSteps = 0, portalSteps = 0, legacy = 0;
    const exp = {
      id: "nether.expedition", goals: ["armor_shield_food"], canRun: () => true, isDone: () => false,
      estimate: () => ({ deficit: 9, cost: 90, utility: 0.1, goal: "armor_shield_food" }),
      step: async () => { expSteps += 1; return waiting("core kit ready — enter_nether is owned by overworld.portal", { phase: "portal", reason: "enter-nether-next" }); },
    };
    const portal = {
      id: "overworld.portal", goals: ["enter_nether"], canRun: () => variant.portalCanRun, isDone: () => false,
      estimate: () => ({ deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" }),
      step: async () => { portalSteps += 1; return acted("entered the_nether", { phase: "portal", reason: "enter-nether-portal" }); },
    };
    const planner = mkPlanner([exp, portal], () => clock.t, async () => { legacy += 1; return { ok: true }; });
    attachPlanner(planner, bot, state);
    if (variant.portalCooldown) {
      planner._routeCooldowns.set("overworld.portal:portal-blocked", clock.t + 60000);
      planner._routeCooldownMeta.set("overworld.portal:portal-blocked", { since: clock.t, ms: 60000, solo: true });
      planner._routeFailures.set("overworld.portal:portal-blocked", 2);
    }
    const results = [];
    for (let i = 0; i < 5; i += 1) { clock.t += 1000; results.push(await planner.step()); }
    assert.equal(legacy, 0, `3B ${variant.label}: 0 legacy fallback`);
    assert.equal(portalSteps, 0, `3B ${variant.label}: portal never runs`);
    const guarded =
      expSteps <= 2 ||
      results.some((r) => r.status === "yielded" && /holding migrated scope/.test(String(r.message || ""))) ||
      [...planner._routeCooldowns.keys()].some((k) => k.startsWith("nether.expedition:"));
    assert.ok(
      guarded,
      `3B ${variant.label}: waiting enter-nether-next looped ${expSteps} times with no alternative and no cooldown/hold (legacy=${legacy}, statuses=${JSON.stringify(results.map((r) => r.status))})`
    );
    assert.ok(expSteps <= 2, `3B ${variant.label}: identical enter-nether-next spam ran ${expSteps} times in 5 beats`);
  }
});

test("[QA-4] m2b16 armorSoftBypass TTL/core contract, migrated scope hold and 0 legacy fallback", async () => {
  assert.equal(ARMOR_SOFT_BYPASS_TTL_MS, 1800000, "30m TTL constant intact");
  {
    // 4A: surface (#19W, 95 uses + active bypass) baseline ready; any core loss/expiry reverts.
    const portalStage = createOverworldPortalStage();
    const expStage = createNetherExpeditionStage();
    const base = coreBot({ stoneUses: 95 });
    const baseSnap = snapOf(base.bot, base.state, { _onSurface: true });
    const baseSupply = portalSupplyDeficits(null, baseSnap, { state: base.state });
    assert.equal(baseSupply.ready, true, "4A baseline surface supply ready");
    assert.equal(baseSupply.onSurface, true, "4A baseline surface floor");
    assert.equal(baseSupply.stonePickEntryUses, 40, "4A baseline entry floor 40");
    assert.equal(portalStage.canRun({ snapshot: baseSnap, state: base.state }), true, "4A baseline portal runnable");
    assert.equal(expStage.estimate(baseSnap, { state: base.state }).goal, "enter_nether", "4A baseline expedition leaves enter_nether to portal");
    const expiredUntil = Date.now() - 1000;
    const cases = [
      { label: "lost shield", opts: { shield: false }, tokens: ["shield"] },
      { label: "lost buckets", opts: { buckets: false }, tokens: ["bucket", "water_bucket"] },
      { label: "lost iron_pickaxe", opts: { ironPick: false }, tokens: ["iron_pickaxe"] },
      { label: "armor<6", opts: { armor: false }, tokens: ["armor"] },
      { label: "food<16", opts: { food: 1 }, tokens: ["food"] },
      { label: "expired 30m TTL", opts: { bypassUntil: expiredUntil }, tokens: ["armor"], expired: true },
    ];
    for (const c of cases) {
      const { bot, state } = coreBot({ stoneUses: 95, ...c.opts });
      const snap = snapOf(bot, state, c.expired ? { _onSurface: true, _armorSoftBypassUntil: expiredUntil } : { _onSurface: true });
      const supply = portalSupplyDeficits(null, snap, { state });
      assert.equal(supply.ready, false, `4A ${c.label}: supply not ready`);
      assert.equal(supply.onSurface, true, `4A ${c.label}: surface floor remains 40`);
      assert.equal(supply.stonePickEntryUses, 40, `4A ${c.label}: stone pick 95 still allowed on surface`);
      for (const token of c.tokens) assert.ok(supply.missing.includes(token), `4A ${c.label}: missing ${token}: ${JSON.stringify(supply.missing)}`);
      assert.equal(portalStage.canRun({ snapshot: snap, state }), false, `4A ${c.label}: overworld.portal closed`);
      const expEstimate = expStage.estimate(snap, { state });
      assert.equal(expEstimate.goal, "armor_shield_food", `4A ${c.label}: expedition returns armor_shield_food`);
      assert.ok(expEstimate.deficit > 0, `4A ${c.label}: recovery deficit positive`);
      assert.equal(equipmentDeficits(snap, { state }).coreReady, false, `4A ${c.label}: coreReady=false without core element`);
    }
  }
  {
    // 4B: ordinary 2 refusals still arm a 5000ms route cooldown and holding migrated scope.
    const clock = { t: 50_000_000 };
    let steps = 0, legacy = 0;
    const mod = {
      id: "nether.expedition", goals: ["armor_shield_food"], canRun: () => true, isDone: () => false,
      estimate: () => ({ deficit: 9, cost: 90, utility: 0.1, goal: "armor_shield_food" }),
      step: async () => { steps += 1; return waiting("route blocked", { phase: "portal", reason: "route-blocked" }); },
    };
    const planner = mkPlanner([mod], () => clock.t, async () => { legacy += 1; return { ok: true }; });
    const { bot, state } = coreBot({ stoneUses: 95 });
    attachPlanner(planner, bot, state);
    await planner.step();
    clock.t += 100;
    await planner.step();
    clock.t += 100;
    await planner.step();
    const key = "nether.expedition:route-blocked";
    const armedAt = clock.t;
    assert.equal(planner._routeFailures.get(key), 2, "4B two ordinary refusals recorded");
    assert.equal(planner._routeCooldowns.get(key), armedAt + 5000, "4B solo route cooldown is exactly 5000ms");
    assert.equal(planner._routeCooldownMeta.get(key)?.solo, true, "4B cooldown marked solo backoff");
    assert.equal(state.memory.routeStrategyHint?.module, "nether.expedition", "4B strategy hint written");
    clock.t += 1000;
    const hold = await planner.step();
    assert.equal(hold.status, "yielded", `4B cooling-down beat holds scope: ${JSON.stringify(hold)}`);
    assert.match(String(hold.message), /holding migrated scope/, `4B hold message: ${hold.message}`);
    assert.equal(hold.reason, undefined, "4B hold is not enter-nether-next");
    assert.equal(steps, 3, "4B module not re-run while cooling down");
    assert.equal(legacy, 0, "4B cooling-down hold never falls back to legacy progression");
    assert.equal(state.plannerModuleOwned, true, "4B migrated ownership retained");
    assert.equal(planner.lastModuleId, "nether.expedition", "4B module remains incumbent");
  }
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
});
test("[QA-5] immutable git audit 18064e3..8ed5244, frozen files, coord literals and hygiene", () => { try { process.on("warning", onWarn);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const audited = ["agent/src/planner/goal-planner.js", "agent/src/stages/nether/equipment.js"];
  const rows = git("diff", "--numstat", "18064e3", "8ed5244", "--", "agent/src/")
    .trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  const byPath = Object.fromEntries(rows.map(([add, del, path]) => [path, { add: Number(add), del: Number(del) }]));
  assert.deepEqual(Object.keys(byPath).sort(), [...audited].sort(), "18064e3..8ed5244 touches only goal-planner.js + equipment.js");
  const net = rows.reduce((sum, [add, del]) => sum + Number(add) - Number(del), 0);
  assert.ok(Number.isFinite(net) && net > 0 && net <= 45, `18064e3..8ed5244 net ${net} <= +45`);
  assert.equal(git("diff", "--numstat", "18064e3", "8ed5244", "--", "agent/src/stages/nether/economy-turbo.js").trim(), "", "economy-turbo.js = 0 diff");
  const econLines = fs.readFileSync(new URL("../src/stages/nether/economy-turbo.js", import.meta.url), "utf8").split("\n").length - 1;
  assert.ok(econLines <= 350, `economy-turbo.js ${econLines} lines <= 350`);
  assert.equal(
    git("diff", "--name-only", "18064e3", "8ed5244", "--",
      "agent/src/stages/overworld/lava-mold.js",
      "agent/src/combat-reflex.js",
      "agent/src/stages/overworld/portal.js").trim(),
    "",
    "lava-mold.js / combat-reflex.js / portal.js = 0 diff"
  );
  assert.equal(git("diff", "--name-only", "18064e3", "8ed5244", "--", "agent/test/").trim(), "", "agent/test/ unchanged in 18064e3..8ed5244");
  const commitFiles = git("show", "--name-only", "--format=", "8ed5244").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, audited, "8ed5244 touches only the two audited files");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "8ed5244", "--", ...frozen).trim(), "", "frozen 875ed33..8ed5244 = 0");
  assert.equal(git("diff", "18064e3", "8ed5244", "--", ...frozen).trim(), "", "frozen 18064e3..8ed5244 = 0");
  const added = git("diff", "18064e3", "8ed5244", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z coordinate triples");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added x/y/z literal assignments");
  assert.equal(git("diff", "--check", "18064e3", "8ed5244").trim(), "", "git diff --check clean in the immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  const tipToken = "HE" + "AD";
  assert.equal(self.includes(tipToken), false, "no floating tip reference");
  assert.equal(/git\(\s*["']diff["']\s*,\s*["']8ed5244["']/.test(self), false, "no one-arg git diff 8ed5244");
  assert.equal(/\bsetTimeout\s*\(/.test(self), false, "no real timer calls in test file");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
} finally { process.off("warning", onWarn); } }); });
