import test from "node:test";
import { prepareDigFixture } from "./hardcore-dig-fixture.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { performance } from "node:perf_hooks";
import { setImmediate } from "node:timers/promises";
import minecraftData from "minecraft-data";
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import makeBlock from "prismarine-block";
import { Physics, PlayerState } from "prismarine-physics";
import { phaseDragon } from "./hardcore-end.js";

const data = minecraftData("1.21.1"), Block = makeBlock(data);
const xyz = (x, y, z) => new Vec3(x, y, z);

// Simulated terrain/controls, real 1.21.1 collision shapes, local physics,
// world raycaster, pathfinder and combat skill. No network or player commands.
function fixture(x = 6, ground = "end_stone") {
  const b = new EventEmitter(), terrain = new Map(), items = [];
  prepareDigFixture(b);
  const controls = { forward: false, back: false, left: false, right: false,
    jump: false, sprint: false, sneak: false };
  const state = { boss: {}, proof: { deaths: 0, killAdvancement: false } };
  const set = (p, name) => terrain.set(p.toString(), { p, name });
  const calls = { scan: 0, place: 0, attacks: 0, digs: [] };
  const blockAt = position => {
    const p = position.floored(), override = terrain.get(p.toString());
    const name = override ? override.name : p.y === 63 ? ground : "air";
    if (!name) return null;
    const block = Block.fromStateId(data.blocksByName[name].defaultState, 0);
    block.position = p;
    return block;
  };
  Object.assign(b, {
    game: { dimension: "the_end", minY: 0 }, health: 20, isAlive: true, registry: data,
    version: "1.21.1", jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
    inventory: { items: () => items, slots: [] }, entities: {},
    entity: { position: xyz(x + 0.5, 64, 0.5), onGround: true, eyeHeight: 1.62, effects: {},
      velocity: xyz(0, -0.0784, 0), yaw: 0, pitch: 0, attributes: {} },
    world: new WorldSync(), blockAt,
    findBlocks({ matching }) {
      calls.scan++;
      return [...terrain.values()].filter(o => data.blocksByName[o.name]?.id === matching).map(o => o.p);
    },
    clearControlStates() { for (const k in controls) controls[k] = false; },
    setControlState(k, v) { controls[k] = v; },
    async lookAt(pos) {
      const d = pos.minus(this.entity.position.offset(0, this.entity.eyeHeight, 0));
      this.aim = pos;
      this.entity.yaw = Math.atan2(-d.x, -d.z);
      this.entity.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    },
    async equip(item) { this.heldItem = item; },
    async waitForTicks() {
      assert.equal(controls.sneak, true);
      this.physics.simulatePlayer(new PlayerState(this, controls), this.world).apply(this);
      assert.equal(this.entity.onGround, true);
    },
    async placeBlock(ref, dir) {
      calls.place++;
      assert.equal(controls.sneak, true);
      assert.equal(controls.forward, false);
      assert.ok(this.aim.equals(ref.position.offset(0.5, 0.5, 0.5).plus(dir.scaled(0.5))));
      set(ref.position.plus(dir), this.heldItem.name);
    },
    async attack() { calls.attacks++; },
    async dig(block) { calls.digs.push(block.position); set(block.position, "air"); },
    tool: { async equipForBlock() { b.heldItem = { type: data.itemsByName.iron_pickaxe.id }; } }
  });
  b.world.getBlock = blockAt;
  b.physics = Physics(data, b.world);
  pathfinder.pathfinder(b);
  return { b, state, set, calls, controls, items, step: () => phaseDragon(b, data, state) };
}

test("missing/invalid dragon does not mean victory, and the exit is forbidden before proof", async () => {
  const { b, set, state, calls, step } = fixture();
  const exit = xyz(2, 64, 0);
  set(exit, "end_portal"); set(exit.offset(0, -1, 0), "bedrock");
  b.entities = { d: { name: "ender_dragon", position: xyz(5, 65, 0), isValid: false } };
  const r = await step();
  assert.match(r.message, /reacquire/);
  assert.notEqual(r.milestone, "CLEAR");
  assert.equal(calls.scan, 0);
  assert.equal(calls.attacks, 0);
  assert.equal(state.proof.killAdvancement, false);
  assert.equal(b.pathfinder.goal.isEnd(exit), false);
  assert.ok(b.pathfinder.movements.exclusionStep(b.blockAt(exit)) >= 100);
});

test("exit requires kill proof, visible bedrock-backed portal and exact arrival; no fake credits", async () => {
  const { b, set, state, step } = fixture();
  const exit = xyz(2, 64, 0), below = exit.offset(0, -1, 0);
  set(xyz(4, 64, 1), "end_gateway");
  set(exit, "end_portal");
  state.proof.killAdvancement = true;
  await step();
  assert.ok(!state.end.exit);
  set(below, "bedrock");
  b.pathfinder.setGoal(null);
  set(xyz(3, 65, 0), "obsidian"); set(xyz(3, 64, 0), "obsidian");
  await step();
  assert.ok(!state.end.exit);
  set(xyz(3, 65, 0), "air"); set(xyz(3, 64, 0), "air");
  b.pathfinder.setGoal(null);
  await step();
  assert.ok(b.pathfinder.goal?.isEnd(exit));
  assert.equal(b.pathfinder.goal.isEnd(exit.offset(1, 0, 0)), false);
  // getPathTo only reads the first A* slice. Keep the fixture's search budget,
  // and do not post-process partial paths: that mutates the live search nodes.
  const pf = b.pathfinder, goal = pf.goal, deadline = performance.now() + 5000;
  const cursor = pf.getPathFromTo(pf.movements, b.entity.position, goal, {
    timeout: 1000, optimizePath: false
  });
  let route;
  for (let i = 0; i < 128 && performance.now() < deadline; i++) {
    const { value, done } = cursor.next();
    assert.ok(!done && value?.result, "End A* search ended without a result");
    assert.ok(performance.now() < deadline, "End A* test exceeded its wall budget");
    route = value.result;
    if (route.status !== "partial") break;
    await setImmediate();
  }
  assert.equal(route?.status, "success");
  assert.ok(route.path.length > 0 && goal.isEnd(route.path.at(-1)));
  assert.ok(route.path.every(node => !node.toBreak.length && !node.toPlace.length));
  b.entity.position = exit.offset(0.5, 0, 0.5);
  const r = await step();
  assert.match(r.message, /waiting for credits/);
  assert.equal(b.pathfinder.goal, null);
  assert.equal(r.milestone, undefined);
  assert.equal(state.proof.credits, undefined);
});

test("low health suspends combat, cloud forces escape first, then resumes when healthy", async () => {
  const { b, step, calls } = fixture();
  b.entities.d = { name: "ender_dragon", position: xyz(5, 64, 0) };
  b.health = 12;
  assert.match((await step()).message, /regeneration/);
  assert.equal(calls.attacks, 0);
  b.entities.c = { name: "area_effect_cloud", position: xyz(5.5, 64.1, 0.5) };
  assert.match((await step()).message, /evade/);
  const {x, y, z} = b.pathfinder.goal;
  assert.ok(xyz(x, y, z).distanceTo(b.entities.c.position) > b.entity.position.distanceTo(b.entities.c.position));
  delete b.entities.c;
  b.health = 15;
  assert.match((await step()).message, /regeneration/);
  assert.equal(b.pathfinder.goal, null);
  b.health = 19;
  assert.match((await step()).message, /perched/);
  assert.equal(calls.attacks, 1);
});

test("after the kill, even with no regeneration, a blocked exit is replaced by another verified tile", async () => {
  const { b, set, state, step } = fixture(3);
  const first = xyz(2, 64, 0), second = xyz(2, 64, 1);
  for (const p of [first, second]) {
    set(p, "end_portal"); set(p.offset(0, -1, 0), "bedrock");
  }
  b.health = 9; b.food = 2;
  state.proof.killAdvancement = true;
  await step();
  assert.ok(b.pathfinder.goal.isEnd(first));
  b.pathfinder.setGoal(null);
  await step();
  assert.ok(b.pathfinder.goal.isEnd(second));
  assert.ok(b.pathfinder.movements.exclusionStep(b.blockAt(first)) >= 100);
});

test("out of reach dragon leads to a grounded reposition; stale goal is not reused", async () => {
  const { b, step, state } = fixture();
  b.entities.d = { name: "ender_dragon", position: xyz(38, 90, 0) };
  assert.match((await step()).message, /reposition/);
  const first = state.end.job.target;
  assert.equal(first.y, 64);
  assert.equal(b.pathfinder.movements.canDig, false);
  assert.equal(b.pathfinder.movements.allowParkour, false);
  assert.equal(b.pathfinder.movements.countScaffoldingItems(), 0);
  b.pathfinder.setGoal(null);
  await step();
  assert.ok(!state.end.job.target.equals(first));
});

test("platform edge: no unloaded, falling or missing scaffolding; no blind steps", async () => {
  const { b, set, items, calls, step } = fixture(100, "air");
  set(xyz(100, 63, 0), "obsidian");
  items.push({ name: "sand", count: 64 });
  assert.equal((await step()).ok, false);
  set(xyz(99, 63, 0), null);
  items.push({ name: "cobblestone", count: 64 });
  assert.equal((await step()).ok, false);
  assert.equal(b.pathfinder.goal, null);
  assert.equal(calls.place, 0);
});

test("sneak to the side face, confirm one real block, then walk only on it", async () => {
  const { b, set, items, calls, controls, step } = fixture(100, "air");
  set(xyz(100, 63, 0), "obsidian");
  items.push({ name: "cobblestone", count: 64 });
  assert.match((await step()).message, /confirmed bridge block/);
  assert.equal(calls.place, 1);
  assert.equal(controls.forward, false);
  assert.equal(controls.sneak, false);
  assert.equal(b.pathfinder.goal, null);
  assert.equal(b.entity.position.floored().x, 100);
  await step();
  assert.ok(b.pathfinder.goal.isEnd(xyz(99, 64, 0)));
});

test("placement rejection retreats without advancing into the void", async () => {
  const { b, set, items, controls, step } = fixture(100, "air");
  set(xyz(100, 63, 0), "obsidian");
  items.push({ name: "dirt", count: 64 });
  b.placeBlock = async () => {};
  assert.equal((await step()).ok, false);
  assert.equal(controls.forward, false);
  assert.equal(b.entity.position.floored().x, 100);
  assert.equal(b.pathfinder.goal, null);
});

test("a bridge built from end stone is not mistaken for the main island", async () => {
  const { b, set, items, calls, step } = fixture(-100, "air");
  set(xyz(-100, 63, 0), "obsidian");
  items.push({ name: "end_stone", count: 8 });
  assert.match((await step()).message, /confirmed bridge block/);
  await step();
  assert.ok(b.pathfinder.goal.isEnd(xyz(-99, 64, 0)));
  b.entity.position = xyz(-98.5, 64, 0.5);
  assert.match((await step()).message, /confirmed bridge block/);
  assert.equal(calls.place, 2);
  assert.equal(b.blockAt(xyz(-98, 63, 0)).name, "end_stone");
});

test("buried spawn cuts only exposed end stone for stairs, preserving floor and step", async () => {
  const { b, set, calls, step } = fixture(100, "air");
  set(xyz(100, 63, 0), "obsidian");
  for (const y of [64, 65, 66]) set(xyz(99, y, 0), "end_stone");
  await step(); await step(); await step();
  assert.deepEqual(calls.digs.map(p => p.y), [65, 66]);
  assert.equal(b.blockAt(xyz(99, 64, 0)).name, "end_stone");
  assert.ok(b.pathfinder.goal.isEnd(xyz(99, 65, 0)));
});

test("invalid trial, death and other dimensions cannot enter the controller", async () => {
  const { b, state, step } = fixture();
  b.game.dimension = "overworld"; assert.equal((await step()).ok, false);
  b.game.dimension = "the_end"; b.health = 0; assert.equal((await step()).ok, false);
  b.health = 20; state.proof.deaths = 1; assert.equal((await step()).ok, false);
  state.proof.deaths = 0; state.proof.invalid = "test"; assert.equal((await step()).ok, false);
  assert.equal(state.end, undefined);
});
