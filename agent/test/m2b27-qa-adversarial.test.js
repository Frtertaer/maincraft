import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setImmediate as flush } from "node:timers/promises";
import registryFactory from "prismarine-registry";
import chunkFactory from "prismarine-chunk";
import worldFactory from "prismarine-world";
import { Vec3 } from "vec3";
import { executeAction } from "../src/actions.js";
import { collectSnapshot, countExact } from "../src/planner/snapshot.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import { createNetherExpeditionStage } from "../src/stages/nether/expedition.js";
import { createMoldState } from "../src/stages/overworld/lava-mold.js";
import { createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import {
  ARMOR_SOFT_BYPASS_TTL_MS, dryScoopWaterForSupply, equipmentDeficits,
  equipmentStep, findSafeIronOre, isOnOpenSurface, portalSupplyDeficits,
} from "../src/stages/nether/equipment.js";

const registry = registryFactory("1.21.1");
const Chunk = chunkFactory(registry), World = worldFactory(registry);
const blocks = registry.blocksByName;
const cell = (x, z = 0, y = 64) => new Vec3(x, y, z);
const key = p => [p.x, p.y, p.z].join(",");
const warnings = [];
const onWarning = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };

// Keep independent repros running even if the first assertion finds a defect.
function scenarios(body) {
  return async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    let now = 1800000000000;
    t.mock.method(Date, "now", () => now);
    const errors = [];
    async function check(label, fn) {
      try { await fn(); }
      catch (err) { errors.push(label + " — " + err.message + " " + err.stack.split("\n").find(s => s.includes(import.meta.filename))); }
    }
    await body(check, t, ms => { now += ms; });
    await flush();
    assert.deepEqual(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  };
}

// Drive the real action timeouts, inventory polls and mold watchdog on virtual time.
async function settle(t, promise) {
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let n = 0; !done && n < 800; n++) {
    await flush();
    if (!done) t.mock.timers.tick(100);
  }
  assert.ok(done, "stage exceeded 80 s of simulated time");
  return promise;
}

function fixture({ bucket = 2, lava = 0, legs = true, ingots = 0, raw = 0, mold = true, bypass = false } = {}) {
  const world = new World(null, null).sync;
  for (let x = -2; x <= 4; x++) for (let z = -2; z <= 3; z++) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) {
      chunk.setBlockStateId(cell(i, j, 63), blocks.stone.defaultState);
      chunk.setSkyLight(cell(i, j, 66), 15);
    }
    world.setColumn(x, z, chunk);
  }
  const placed = new Map(), slots = Array(46).fill(null);
  function put(p, name, id = blocks[name].defaultState) {
    world.setBlockStateId(p, id);
    placed.set(key(p), p);
  }
  const state = { memory: {} };
  if (bypass) state.memory.armorSoftBypass = { until: Date.now() + ARMOR_SOFT_BYPASS_TTL_MS };
  if (mold) {
    state._lavaMold = createMoldState({ ox: -5, oy: 64, oz: -5, axis: "x", front: 1 });
    Object.assign(state._lavaMold, { i: 4, sub: 1, wet: 1, pit: 2 });
    put(cell(-4, -5), "obsidian");
    put(cell(-3, -5), "lava");
  }
  const bot = Object.assign(new EventEmitter(), {
    world, registry, health: 20, food: 20, oxygenLevel: 20, _toolLock: false,
    entities: {}, players: {}, time: { timeOfDay: 6000, age: 1 },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    entity: { position: cell(0.5, 0.5), velocity: new Vec3(0, 0, 0), onGround: true,
      height: 1.8, eyeHeight: 1.62, width: 0.6, effects: {}, isValid: true, yaw: 0, pitch: 0 },
    inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
    blockAt: p => world.getBlock(p.floored()),
    setControlState() {}, clearControlStates() {}, deactivateItem() {},
  });
  const stack = name => bot.inventory.items().find(it => it.name === name);
  function add(name, count = 1, slot = slots.indexOf(null, 9)) {
    if (!count) return;
    if (stack(name) && registry.itemsByName[name].stackSize > 1) return stack(name).count += count;
    const def = registry.itemsByName[name];
    return slots[slot] = { slot, name, count, type: def.id, maxDurability: def.maxDurability, durabilityUsed: 0, metadata: 0 };
  }
  function take(name, count) {
    const it = stack(name);
    if (!it || it.count < count) return false;
    if (!(it.count -= count)) slots[it.slot] = null;
    return true;
  }
  add("iron_chestplate", 1, 6);
  if (legs) add("iron_leggings", 1, 7);
  add("shield", 1, 45);
  const iron = add("iron_pickaxe"), stone = add("stone_pickaxe");
  stone.durabilityUsed = 131 - 95;
  bot.heldItem = iron;
  for (const [name, n] of Object.entries({ bucket, lava_bucket: lava, iron_ingot: ingots, raw_iron: raw,
    cooked_beef: 2, coal: 6, crafting_table: 1, cobblestone: 64, stick: 6, oak_log: 3, flint_and_steel: 1 })) add(name, n);

  const actions = [], goals = [], clicks = [], digs = [], hazards = [], scans = [];
  const e = { bot, state, iron, stone, actions, goals, clicks, digs, hazards, scans, add, put, legacy: 0, casts: 0 };
  bot.findBlocks = ({ matching, maxDistance = 16, count = 1, point = bot.entity.position, useExtraInfo }) => {
    const match = b => typeof matching === "function" ? matching(b) : [matching].flat().includes(b.type);
    const hits = [...placed.values()].filter(p => p.distanceTo(point.floored()) <= maxDistance)
      .filter(p => match(bot.blockAt(p)) && (typeof useExtraInfo !== "function" || useExtraInfo(bot.blockAt(p))))
      .sort((a, b) => a.distanceTo(point) - b.distanceTo(point)).slice(0, count);
    scans.push({ maxDistance, hits: hits.map(key) });
    return hits;
  };
  bot.findBlock = opts => {
    const [p] = bot.findBlocks({ ...opts, count: 1 });
    return p ? bot.blockAt(p) : null;
  };
  const safe = p => {
    const body = [p, p.offset(0, 1, 0)].map(bot.blockAt), floor = bot.blockAt(p.offset(0, -1, 0));
    return floor?.boundingBox === "block" && floor.name !== "magma_block" &&
      body.every(b => b?.boundingBox === "empty" && !/water|lava|fire/.test(b.name) && !b.getProperties().waterlogged);
  };
  // Only the path follower is synthetic. Count nested GoalNear calls, including failed retries.
  bot.pathfinder = {
    movements: { _ours: true, canDig: true }, stop() { this.goal = null; },
    setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      const to = new Vec3(goal.x, goal.y, goal.z), from = bot.entity.position.floored();
      goals.push({ to, canDig: this.movements.canDig });
      if (!safe(to)) hazards.push("unsafe goal " + key(to));
      const steps = Math.max(1, Math.ceil(from.distanceTo(to)));
      const path = Array.from({ length: steps }, (_, i) => from.plus(to.minus(from).scaled((i + 1) / steps)).floored());
      queueMicrotask(() => {
        if (e.noPath?.(to) || !path.every(safe)) return bot.emit("path_update", { status: "noPath" });
        for (const p of path) {
          bot.entity.position = p.offset(0.5, 0, 0.5);
          if (!safe(bot.entity.position.floored())) hazards.push("unsafe entry " + key(p));
        }
        bot.emit("goal_reached", goal);
      });
    },
  };
  bot.equip = async it => { bot.heldItem = it; };
  bot.lookAt = async p => { e.aim = p; };
  bot.activateItem = () => {
    const p = e.aim.floored(), b = bot.blockAt(p);
    clicks.push({ target: key(p), hand: bot.heldItem?.name, lock: bot._toolLock });
    if (!safe(bot.entity.position.floored())) hazards.push("wet click");
    if (bot.heldItem?.name !== "bucket" || b.name !== "water" || Number(b.getProperties().level) !== 0 ||
        e.aim.distanceTo(bot.entity.position.offset(0, 1.62, 0)) > 4.2 || !take("bucket", 1)) return;
    put(p, "air");
    add("water_bucket");
  };
  bot.canDigBlock = b => b.position.distanceTo(bot.entity.position) <= 4.5;
  bot.dig = async b => {
    digs.push([b.name, bot.heldItem?.name]);
    bot.heldItem.durabilityUsed++;
    put(b.position, "air");
    if (b.name === "iron_ore") add("raw_iron");
  };
  e.exec = async (_, a) => {
    actions.push({ ...a, canDig: bot.pathfinder.movements.canDig, lock: bot._toolLock });
    if (a.type === "use_block" && e.throwUse) throw Error("refused interaction");
    if (a.type === "craft") {
      const cost = { bucket: 3, iron_leggings: 7, iron_helmet: 5, iron_boots: 4 }[a.item];
      if (!cost || !take("iron_ingot", cost)) return { ok: false };
      add(a.item);
      return { ok: true };
    }
    if (a.type === "smelt") {
      if (!take(a.input, a.count) || !take(a.fuel, 1)) return { ok: false };
      add(a.output, a.count);
      return { ok: true };
    }
    return executeAction(bot, a, registry);
  };
  e.ctx = () => {
    const snapshot = collectSnapshot(bot, state, { mcData: registry });
    snapshot._onSurface = isOnOpenSurface(bot);
    if (bypass) snapshot._armorSoftBypassUntil = state.memory.armorSoftBypass.until;
    return { bot, state, snapshot, phase: "diamond", mcData: registry, executeAction: e.exec, gotoBudget: { count: 0, max: 2 } };
  };
  return e;
}

function plannerFor(e) {
  const modules = [createOverworldPortalStage(), createNetherExpeditionStage()].map(stage => ({
    ...stage, step: (bot, ctx) => stage.step(bot, { ...ctx, executeAction: e.exec }),
  }));
  const planner = createUtilityPlanner({ modules, detectPhase: () => "diamond",
    progressionStep: async () => { e.legacy++; return { ok: false }; } });
  planner.attach({ bot: e.bot, mcData: registry, state: e.state, generation: 1 });
  return planner;
}

function invariant(e) {
  assert.deepEqual(e.hazards, []);
  assert.equal(e.iron.durabilityUsed, 0);
  assert.equal(e.legacy, 0);
  assert.equal(e.bot.pathfinder.movements.canDig, true);
  assert.ok(e.goals.every(g => g.canDig === false), "path digging enabled");
  for (const a of e.actions) {
    if (a.type === "goto") assert.equal(a.allowWet, false);
    if (["goto", "use_block"].includes(a.type)) assert.equal(a.canDig, false);
    if (a.type === "use_block") assert.equal(a.item, "bucket");
  }
}

async function beat(t, e, run) {
  const ctx = e.ctx(), n = e.goals.length, lock = e.bot._toolLock;
  const out = await settle(t, run(e.bot, ctx));
  assert.equal(e.bot._toolLock, lock);
  assert.ok(ctx.gotoBudget.count <= 2 && e.goals.length - n <= 2, "pathfinder gotos per beat = " + (e.goals.length - n));
  assert.notEqual(out?.reason, "crash", out?.message);
  invariant(e);
  return out;
}

describe("m2b27-qa", () => { before(() => process.on("warning", onWarning)); after(() => process.off("warning", onWarning));
test("[QA-1] #20A dry refill at 40 m, goal budget, lock, 60 s bans and isolation", scenarios(async (check, t, advance) => {
  for (const mode of ["helper", "equipment", "portal"]) await check("1A " + mode, async () => {
    const e = fixture({ mold: mode !== "equipment" });
    const target = cell(40), startMold = structuredClone(e.state._lavaMold);
    e.put(target, "water");
    e.put(cell(9, 3), "water", blocks.water.minStateId + 4);
    e.put(cell(15, 2), "water", blocks.water.minStateId + 8);
    e.put(cell(6, 2), "oak_slab", blocks.oak_slab.minStateId);
    assert.equal(e.bot.blockAt(cell(6, 2)).getProperties().waterlogged, true);
    assert.equal(countExact(e.bot, "iron_ingot"), 0);
    assert.equal(countExact(e.bot, "bucket"), 2);
    assert.equal(countExact(e.bot, "water_bucket"), 0);
    // Keep needsWater asserted inside 24 m to exercise the portal fallback even there.
    const portal = createOverworldPortalStage({ castPortalLavaMold: async () => {
      e.casts++;
      return { ok: true, deferred: true, needsWater: true };
    } });
    const run = { helper: dryScoopWaterForSupply, equipment: equipmentStep, portal: portal.step }[mode];
    let out;
    for (let i = 0; i < 6 && !countExact(e.bot, "water_bucket"); i++) {
      if (mode === "portal") assert.equal(portal.canRun(e.ctx()), true);
      out = await beat(t, e, run);
      assert.doesNotMatch(out?.message || "", /portal supply incomplete/);
      assert.deepEqual(e.state._lavaMold, startMold);
    }
    if (mode === "portal") assert.ok(e.casts > 0);
    assert.ok(e.scans.some(s => s.maxDistance === 64 && s.hits.includes(key(target))));
    assert.deepEqual(e.actions.filter(a => a.type === "use_block").map(key), [key(target)]);
    assert.ok(e.goals.length > 0);
    assert.deepEqual(e.clicks.map(c => [c.target, c.hand]), [[key(target), "bucket"]]);
    assert.equal(e.bot.blockAt(target).name, "air");
    assert.equal(countExact(e.bot, "water_bucket"), 1);
    assert.equal(countExact(e.bot, "bucket"), 1);
    assert.equal(out.reason, "supply-water-bucket");
    assert.deepEqual(e.digs, []);
    if (startMold) assert.equal(e.bot.blockAt(cell(-4, -5)).name, "obsidian");
    assert.equal(e.clicks[0].lock, true, "bucket click must hold _toolLock");
  });

  await check("1B distant noPath", async () => {
    const first = cell(35), second = cell(0, 49), e = fixture();
    e.put(first, "water");
    e.put(second, "water");
    e.noPath = p => p.x > 0;
    const start = Date.now();
    const out = await beat(t, e, equipmentStep);
    assert.equal(e.goals[0].to.x, 12);
    const n = e.goals.length;
    const ban = e.state._portalWaterBans?.[key(first)];
    await beat(t, e, dryScoopWaterForSupply);
    const other = fixture();
    other.put(first, "water");
    await beat(t, other, dryScoopWaterForSupply);
    assert.equal(other.goals[0].to.x, 12);
    advance(59999);
    await beat(t, e, dryScoopWaterForSupply);
    assert.deepEqual({ ttl: ban - start, retried: e.goals.slice(n).some(g => g.to.x === 12 && !g.to.z),
      switched: e.goals.some(g => g.to.z > 0), stuck: /portal supply incomplete/.test(out.message) },
    { ttl: 60000, retried: false, switched: true, stuck: false });
  });

  await check("1B local refusal, independent clocks and finally", async () => {
    for (const locked of [false, true]) {
      const e = fixture(), other = fixture(), p = cell(3);
      e.put(p, "water");
      other.put(p, "water");
      e.bot._toolLock = locked;
      e.throwUse = true;
      const start = Date.now();
      await beat(t, e, dryScoopWaterForSupply);
      assert.equal(e.state._portalWaterBans[key(p)], start + 60000);
      assert.equal((await beat(t, other, dryScoopWaterForSupply)).reason, "supply-water-bucket");
      e.throwUse = false;
      advance(59999);
      await beat(t, e, dryScoopWaterForSupply);
      assert.equal(e.actions.filter(a => a.type === "use_block").length, 1);
      assert.equal(countExact(e.bot, "water_bucket"), 0);
      advance(1);
      assert.equal((await beat(t, e, dryScoopWaterForSupply)).reason, "supply-water-bucket");
      assert.equal(e.state._portalWaterBans[key(p)], undefined);
      assert.equal(e.bot._toolLock, locked);
    }
  });

  await check("1B nested retries", async () => {
    const e = fixture(), p = cell(16);
    e.put(p, "water");
    e.noPath = () => true;
    await beat(t, e, dryScoopWaterForSupply);
    assert.equal(e.state._portalWaterBans[key(p)], Date.now() + 60000);
  });
  for (const hazard of ["fire", "lava", "water"]) await check("1A shore " + hazard, async () => {
    const e = fixture();
    e.put(cell(16), "water");
    e.put(cell(13), hazard, blocks[hazard].minStateId + (hazard === "water" ? 1 : 0));
    await settle(t, dryScoopWaterForSupply(e.bot, e.ctx()));
    invariant(e);
    assert.ok(e.goals.length <= 2);
  });
}));

test("[QA-2] real mold without water, progressive dry scouting and lone lava bucket", scenarios(async (check, t) => {
  for (const mode of ["helper", "planner"]) await check("2A " + mode, async () => {
    const e = fixture(), planner = plannerFor(e);
    const route = [key(e.bot.entity.position.floored())];
    const run = mode === "helper" ? dryScoopWaterForSupply : () => planner.step();
    for (let i = 0; i < 8; i++) {
      const from = e.bot.entity.position.floored(), n = e.actions.length;
      const out = await beat(t, e, run);
      assert.doesNotMatch(out.message, /portal supply incomplete|route cooldown/);
      const hop = e.actions.slice(n).find(a => a.type === "goto");
      assert.ok(hop, out.message);
      assert.equal(Math.hypot(hop.x - from.x, hop.z - from.z), 12);
      route.push(key(e.bot.entity.position.floored()));
      assert.equal(planner._routeCooldowns.size, 0);
      if (mode === "planner") assert.equal(planner.lastModuleId, "overworld.portal");
      assert.equal(e.state._lavaMold?.i, 4);
    }
    assert.equal(e.clicks.length + e.digs.length, 0);
    assert.equal(new Set(route).size, route.length, "repeated dry route " + route.join(" -> "));
  });

  await check("2A all paths refused", async () => {
    const e = fixture(), portal = createOverworldPortalStage();
    e.noPath = () => true;
    const reasons = [];
    for (let i = 0; i < 6 && e.state._lavaMold; i++) reasons.push((await beat(t, e, portal.step)).reason);
    assert.equal(reasons[0], "cast-water-refill");
    assert.ok(reasons.includes("cast-water-refill-deadend"));
    assert.ok(Object.keys(e.state._moldSiteBans).length);
  });

  await check("2A progress breaks the stationary failure streak", async () => {
    const e = fixture(), portal = createOverworldPortalStage();
    e.noPath = () => true;
    for (let i = 0; i < 3; i++) assert.equal((await beat(t, e, portal.step)).reason, "cast-water-refill");
    e.noPath = null;
    const before = e.bot.entity.position;
    await beat(t, e, portal.step);
    assert.equal(before.distanceTo(e.bot.entity.position), 12);
    e.noPath = () => true;
    const out = await beat(t, e, portal.step);
    assert.ok(e.state._lavaMold, "site discarded after only one new refusal: " + out.message);
    assert.equal(e.state._lavaMoldWaterFails, 1);
  });

  for (const ingots of [3, 0]) await check("2B lava only, ingots=" + ingots, async () => {
    const e = fixture({ lava: 1, bucket: 0, ingots });
    e.put(cell(3), "water");
    e.put(cell(-2), "crafting_table");
    const portal = createOverworldPortalStage(), ctx = e.ctx();
    assert.equal(portal.canRun(ctx), true);
    assert.equal(portal.estimate(ctx.snapshot, ctx).goal, "enter_nether");
    assert.equal(await beat(t, e, dryScoopWaterForSupply), null);
    const reasons = [];
    for (let i = 0; i < 6 && e.state._lavaMold && !countExact(e.bot, "bucket"); i++) {
      reasons.push((await beat(t, e, portal.step)).reason);
    }
    assert.equal(countExact(e.bot, "lava_bucket"), 1);
    assert.equal(e.clicks.length, 0);
    assert.equal(e.actions.some(a => a.type === "use_block"), false);
    if (ingots) {
      assert.equal(countExact(e.bot, "bucket"), 1);
      assert.ok(e.state._lavaMold);
    } else {
      assert.ok(reasons.includes("cast-water-refill-deadend"), reasons.join());
      assert.equal(portal.canRun(e.ctx()), false);
      const planner = plannerFor(e), results = [];
      for (let i = 0; i < 4; i++) results.push((await beat(t, e, () => planner.step())).message);
      assert.equal(planner.lastModuleId, "nether.expedition");
      assert.equal(e.clicks.length, 0);
      assert.ok(e.digs.length || e.goals.length || countExact(e.bot, "bucket"), results.join(" | "));
    }
  });
}));

test("[QA-3] zero buckets close ownership despite mold and bypass, restore at 95 uses", scenarios(async (check, t, advance) => {
  assert.equal(ARMOR_SOFT_BYPASS_TTL_MS, 1800000);
  for (const legs of [false, true]) await check("3 ownership, leggings=" + legs, async () => {
    const e = fixture({ bucket: 0, legs, ingots: 3, bypass: true });
    e.put(cell(-2), "crafting_table");
    const ctx = e.ctx(), portal = createOverworldPortalStage(), exp = createNetherExpeditionStage();
    assert.ok(ctx.snapshot.armor.shieldOffhand && ctx.snapshot.inventory.foodPoints >= 16);
    assert.equal(ctx.snapshot.armor.points, legs ? 11 : 6);
    assert.equal(equipmentDeficits(ctx.snapshot).coreReady, legs);
    assert.equal(portal.canRun(ctx), false);
    const estimate = portal.estimate(ctx.snapshot, ctx);
    assert.equal(exp.canRun(ctx), true);
    assert.equal(exp.estimate(ctx.snapshot).goal, "armor_shield_food");
    const planner = plannerFor(e);
    const prep = await beat(t, e, () => planner.step());
    assert.equal(planner.lastModuleId, "nether.expedition");
    assert.equal(planner.lastEstimate.goal, "armor_shield_food");
    assert.equal(prep.reason, "supply-bucket");
    assert.equal(countExact(e.bot, "bucket"), 1);
    assert.equal(planner._routeCooldowns.size, 0);
    const ready = e.ctx();
    assert.equal(portalSupplyDeficits(e.bot, ready.snapshot).stonePickUses, 95);
    assert.equal(portal.canRun(ready), true);
    assert.equal(portal.estimate(ready.snapshot, ready).goal, "enter_nether");
    await beat(t, e, () => planner.step());
    assert.equal(planner.lastModuleId, "overworld.portal");
    assert.equal(planner._routeCooldowns.size, 0);
    assert.equal(e.state._lavaMold?.i, 4);
    assert.equal(estimate.utility, 0, "zero buckets require zero portal utility");
  });

  await check("3 surface, underground and TTL boundaries", async () => {
    const e = fixture({ legs: false, bypass: true, mold: false, bucket: 1 });
    e.add("water_bucket");
    for (const [surface, floor] of [[true, 40], [false, 96]]) for (const uses of [floor - 1, floor]) {
      e.stone.durabilityUsed = 131 - uses;
      const snap = { ...e.ctx().snapshot, _onSurface: surface };
      const supply = portalSupplyDeficits(null, snap);
      assert.equal(supply.stonePickEntryUses, floor);
      assert.equal(supply.ready, uses >= floor);
    }
    advance(1799999);
    assert.equal(equipmentDeficits(e.ctx().snapshot).coreReady, true);
    advance(1);
    assert.equal(equipmentDeficits(e.ctx().snapshot).coreReady, false);
  });
}));

test("[QA-4] first bucket before leggings, real iron progress with <3 ingots", scenarios(async (check, t) => {
  for (const ingots of [7, 3]) await check("4A ingots=" + ingots, async () => {
    const e = fixture({ legs: false, bucket: 0, ingots, mold: false });
    e.put(cell(2), "crafting_table");
    assert.equal(e.ctx().snapshot.armor.points, 6);
    const out = await beat(t, e, equipmentStep);
    assert.deepEqual(e.actions.filter(a => a.type === "craft").map(a => a.item), ["bucket"]);
    assert.equal(out.reason, "supply-bucket");
    assert.equal(countExact(e.bot, "iron_ingot"), ingots - 3);
    assert.equal(countExact(e.bot, "bucket"), 1);
  });

  await check("4B smelt the last two", async () => {
    const e = fixture({ bucket: 0, ingots: 1, raw: 2, mold: false });
    e.put(cell(2), "furnace");
    e.put(cell(-2), "crafting_table");
    assert.equal((await beat(t, e, equipmentStep)).reason, "smelt-iron");
    assert.equal(countExact(e.bot, "iron_ingot"), 3);
    assert.equal((await beat(t, e, equipmentStep)).reason, "supply-bucket");
    assert.equal(countExact(e.bot, "bucket"), 1);
  });

  await check("4B after the eight-beat partial smelt", async () => {
    const e = fixture({ bucket: 0, raw: 2, mold: false });
    e.put(cell(2), "iron_ore");
    e.put(cell(-2), "furnace");
    e.put(cell(0, 2), "crafting_table");
    const reasons = [];
    for (let i = 0; i < 12 && !countExact(e.bot, "bucket"); i++) {
      reasons.push((await beat(t, e, equipmentStep)).reason);
    }
    assert.equal(countExact(e.bot, "bucket"), 1, "ingots=" + countExact(e.bot, "iron_ingot") + " " + reasons.join());
  });

  for (const [legs, raw, visible] of [[false, 2, true], [true, 2, true], [true, 0, true], [true, 2, false], [true, 0, false]]) {
    await check("4B legs=" + legs + " raw=" + raw + " vein=" + visible, async () => {
      const e = fixture({ bucket: 0, raw, legs, mold: false });
      if (visible) {
        e.put(cell(2), "iron_ore");
        assert.ok(findSafeIronOre(e.bot, 32, e.state)?.position.equals(cell(2)), "reachable vein");
      }
      const reasons = [];
      for (let i = 0; i < 3 && !e.digs.length && !e.goals.length; i++) {
        const out = await beat(t, e, equipmentStep);
        reasons.push(out.reason + " " + out.message);
      }
      const progress = countExact(e.bot, "raw_iron") > raw || countExact(e.bot, "iron_ingot") > 0 ||
        e.digs.length > 0 || !e.bot.entity.position.floored().equals(cell(0));
      assert.ok(progress, reasons.join(" | "));
      assert.doesNotMatch(reasons.join(), /portal supply incomplete|iron-deficit-covered/);
      if (visible) {
        assert.deepEqual(e.digs[0], ["iron_ore", "stone_pickaxe"]);
        assert.equal(countExact(e.bot, "raw_iron"), raw + 1);
      }
    });
  }
}));

test("[QA-5] immutable 428c6d5..a118c6c audit, frozen files, coordinates, EOF and listeners", async t => {
  t.after(() => process.off("warning", onWarning));
  const cwd = fileURLToPath(new URL("../../", import.meta.url));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const base = "428c6d5", author = "a118c6c";
  const diff = (flags, ...paths) => git("diff", ...flags, base, author, "--", ...paths);
  const rows = diff(["--numstat"], "agent/src/").trim().split("\n").map(line => line.split("\t"));
  assert.deepEqual(rows, [
    ["76", "33", "agent/src/stages/nether/equipment.js"],
    ["9", "4", "agent/src/stages/overworld/portal.js"],
  ]);
  assert.ok(rows.reduce((sum, [a, d]) => sum + Number(a) - Number(d), 0) <= 50);
  assert.deepEqual(diff(["--name-only"]).trim().split("\n"), rows.map(r => r[2]));
  const economy = "agent/src/stages/nether/economy-turbo.js";
  assert.ok(git("show", author + ":" + economy).split("\n").length - 1 <= 350);
  assert.equal(diff([], economy, "agent/test/", ...[
    "combat-reflex", "clear-run", "stepctl", "fire-utils", "planner/goal-planner",
    "stages/overworld/lava-mold", "stages/overworld/shoreline", "stages/nether/expedition",
  ].map(n => "agent/src/" + n + ".js")), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => "agent/src/" + n + ".js");
  for (const from of ["875ed33", base]) assert.equal(git("diff", from, author, "--", ...frozen), "");
  const added = diff(["-U0"], "agent/src/").split("\n").filter(l => /^\+(?!\+\+)/.test(l)).join("\n");
  assert.doesNotMatch(added, /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/);
  assert.equal(diff(["--check"]), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 550);
  assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+$/m);
  await flush();
  assert.deepEqual(warnings, []);
}); });
