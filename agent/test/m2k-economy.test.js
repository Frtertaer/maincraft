// m2k economy contract — honest tests on the real 1.21.1 stack.
//
// Every fixture here uses one mutable prismarine-chunk world, real
// prismarine-registry item/block ids, real prismarine-physics, and mineflayer's
// own blocks/digging plugins. A small in-process "server" turns block_dig
// status 2 into the real blockChange event and (only then) spawns drops, so a
// synchronous pre-dig drop cannot fake a pickup. Movements use physics ticks,
// never a teleport.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const minecraftDataFactory = requireFromTest("minecraft-data");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineBlockFactory = requireFromTest("prismarine-block");
const { Physics, PlayerState } = requireFromTest("prismarine-physics");
const injectBlocks = requireFromTest("mineflayer/lib/plugins/blocks.js");
const injectDigging = requireFromTest("mineflayer/lib/plugins/digging.js");

import {
  computeIronAndFuelPlan,
  ensurePickaxeMaterialSpeeds,
  equipmentStep,
  findSafeIronOre,
  guardedDig,
  mineOreStep,
  pickaxeForBlock,
} from "../src/stages/nether/equipment.js";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";

const VERSION = "1.21.1";

function freshRegistry() {
  return prismarineRegistryFactory(VERSION);
}

// Snapshot the pristine 1.21.1 material tables before any test can patch the
// shared registry, so #4 can prove the 4550ms -> 1150ms delta honestly.
const pristinePickaxeMaterials = (() => {
  const registry = prismarineRegistryFactory(VERSION);
  const copy = (name) => (registry.materials[name] ? { ...registry.materials[name] } : null);
  return {
    incorrect_for_wooden_tool: copy("incorrect_for_wooden_tool"),
    incorrect_for_stone_tool: copy("incorrect_for_stone_tool"),
    incorrect_for_iron_tool: copy("incorrect_for_iron_tool"),
  };
})();

function restoreUnpatchedPickaxeMaterials(registry) {
  for (const [name, pristine] of Object.entries(pristinePickaxeMaterials)) {
    const table = registry.materials[name];
    if (!table || !pristine) continue;
    for (const key of Object.keys(table)) delete table[key];
    Object.assign(table, pristine);
  }
  delete registry._m2kPickaxeMaterialSpeeds;
}

function item(registry, name, count = 1, extra = {}) {
  const type = registry.itemsByName[name]?.id;
  assert.ok(type != null, `real registry has item ${name}`);
  const stackSize = registry.itemsByName[name]?.stackSize ?? 64;
  assert.ok(count <= stackSize, `${name} stack ${count} stays <= ${stackSize}`);
  return {
    name,
    count,
    type,
    slot: -1,
    metadata: 0,
    nbt: null,
    maxDurability: registry.itemsByName[name]?.maxDurability,
    durabilityUsed: 0,
    ...extra,
  };
}

function columnKey(cx, cz) {
  return `${cx},${cz}`;
}

// One mutable world. `mapChunk(cx, cz)` is the same world.setColumn call the
// map_chunk packet handler makes once a column is decoded; a later call can
// replace that column (a late chunk arrival), which is what the lava/null
// neighbour tests need.
function makeChunkWorld(registry) {
  const Chunk = prismarineChunkFactory(registry);
  const World = prismarineWorldFactory(registry);
  const world = new World(null);
  const loaded = new Set();

  function mapChunk(cx, cz) {
    const column = new Chunk({ minY: -64, worldHeight: 384 });
    world.sync.setColumn(cx, cz, column);
    loaded.add(columnKey(cx, cz));
    return column;
  }
  function column(cx, cz) {
    const existing = world.sync.getColumn(cx, cz);
    if (existing) return existing;
    return mapChunk(cx, cz);
  }
  function setBlock(x, y, z, name) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const cx = Math.floor(bx / 16);
    const cz = Math.floor(bz / 16);
    const col = column(cx, cz);
    col.setBlockStateId(new Vec3(bx - cx * 16, by, bz - cz * 16), registry.blocksByName[name].defaultState);
  }
  function getBlock(x, y, z) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const cx = Math.floor(bx / 16);
    const cz = Math.floor(bz / 16);
    const col = world.sync.getColumn(cx, cz);
    if (!col) return null;
    const block = col.getBlock(new Vec3(bx - cx * 16, by, bz - cz * 16));
    if (block) block.position = new Vec3(bx, by, bz);
    return block;
  }
  function fill(x0, x1, y0, y1, z0, z1, name) {
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) setBlock(x, y, z, name);
  }
  return { world, mapChunk, column, setBlock, getBlock, fill, isLoaded: (cx, cz) => loaded.has(columnKey(cx, cz)) };
}

function addInventoryCount(bot, name, count) {
  for (const slot of bot.inventory.slots) {
    if (slot && slot.name === name) {
      slot.count += count;
      return;
    }
  }
  for (let slot = 9; slot < 45; slot += 1) {
    if (!bot.inventory.slots[slot]) {
      bot.inventory.slots[slot] = item(bot.registry, name, count, { slot });
      return;
    }
  }
}

function removeInventoryCount(bot, name, count) {
  let left = count;
  for (let slot = 9; slot < 45 && left > 0; slot += 1) {
    const it = bot.inventory.slots[slot];
    if (!it || it.name !== name) continue;
    const take = Math.min(left, Number(it.count) || 0);
    it.count -= take;
    left -= take;
    if (it.count <= 0) bot.inventory.slots[slot] = null;
  }
  return count - left;
}

function countInventory(bot, name) {
  let total = 0;
  for (const slot of bot.inventory.slots) {
    if (slot?.name === name) total += Number(slot.count) || 0;
  }
  return total;
}

function makeRealBot({ registry, world, position = [0.5, 64, 0.5], inventory = [], armor = {}, offhand = null, dimension = "minecraft:overworld" }) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let cursor = 9;
  for (const entry of inventory) {
    assert.ok(cursor < 45, "inventory fits");
    slots[cursor] = { ...entry, slot: cursor };
    cursor += 1;
  }
  const armorSlots = { head: 5, torso: 6, legs: 7, feet: 8 };
  for (const [part, entry] of Object.entries(armor)) if (entry) slots[armorSlots[part]] = { ...entry, slot: armorSlots[part] };
  if (offhand) slots[45] = { ...offhand, slot: 45 };

  bot.version = VERSION;
  bot.registry = registry;
  bot.username = "m2k-selftest";
  bot.game = { dimension, minY: -64, height: 384, gameMode: "survival" };
  bot.entity = {
    id: 0,
    position: new Vec3(...position),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    height: 1.8,
    width: 0.6,
    eyeHeight: 1.62,
    onGround: true,
    effects: {},
    attributes: {},
    control: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    isInWater: false,
    isInLava: false,
    isInWeb: false,
    isCollidedHorizontally: false,
    isCollidedVertically: false,
    elytraFlying: false,
    jumpTicks: 0,
    jumpQueued: false,
    fireworkRocketDuration: 0,
  };
  bot.entities = {};
  bot.health = 20;
  bot.food = 20;
  bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.players = {};
  bot.inventory = {
    slots,
    items() {
      return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx));
    },
  };
  bot.heldItem = null;
  bot.setControlState = (key, value) => {
    if (key in bot.entity.control) bot.entity.control[key] = value;
  };
  bot.clearControlStates = () => {
    for (const key of Object.keys(bot.entity.control)) bot.entity.control[key] = false;
  };
  bot.look = async (yaw, pitch) => {
    bot.entity.yaw = yaw;
    bot.entity.pitch = pitch;
  };
  bot.lookAt = async (pos) => {
    const dx = Number(pos.x) - bot.entity.position.x;
    const dy = Number(pos.y) - (bot.entity.position.y + bot.entity.eyeHeight);
    const dz = Number(pos.z) - bot.entity.position.z;
    bot.entity.yaw = Math.atan2(-dx, -dz);
    bot.entity.pitch = Math.atan2(-dy, Math.hypot(dx, dz));
  };
  bot.equip = async () => true;
  bot.swingArm = () => {};
  const equipmentDestSlot = { head: 5, torso: 6, legs: 7, feet: 8, "off-hand": 45 };
  bot.getEquipmentDestSlot = (dest) => equipmentDestSlot[dest] ?? 5;
  bot.supportFeature = () => false;
  bot._client = new EventEmitter();
  bot._client.state = "play";
  bot._client.write = () => {};
  bot.world = world.world.sync;
  injectBlocks(bot, { version: VERSION, storageBuilder: null, hideErrors: true });
  injectDigging(bot);
  return bot;
}

// The server half of the dig: status 0 is the swing, status 2 makes the block
// air and emits the blockChange event mineflayer waits for. `onBreak` may spawn
// a drop entity only at that point, never before the cut.
function installFakeServer(bot) {
  const server = { starts: [], ends: 0, onBreak: null };
  const client = bot._client;
  client.write = (name, packet) => {
    if (name !== "block_dig") return;
    if (packet.status === 0) {
      server.starts.push({
        pos: packet.location.clone(),
        onGround: bot.entity.onGround,
        held: bot.heldItem?.name || null,
        at: Date.now(),
      });
    }
    if (packet.status === 2) {
      server.ends += 1;
      const pos = packet.location.clone();
      const oldBlock = bot.blockAt(pos);
      if (oldBlock && oldBlock.name !== "air") {
        bot.world.setBlockStateId(pos, 0);
        const newBlock = bot.blockAt(pos);
        setImmediate(() => bot.emit(`blockUpdate:${pos}`, oldBlock, newBlock));
        if (typeof server.onBreak === "function") server.onBreak(pos, oldBlock);
      }
    }
  };
  return server;
}

function physicsTick(bot, mcData) {
  const physics = Physics(mcData, { getBlock: (pos) => bot.blockAt(pos, false) });
  const state = new PlayerState(bot, bot.entity.control);
  physics.simulatePlayer(state, { getBlock: (pos) => bot.blockAt(pos, false) });
  state.apply(bot);
  return physics;
}

// Real movement: control.forward with a yaw toward the target, one physics
// tick at a time. No position assignment.
function walkTo(bot, mcData, target, { range = 0.75, maxTicks = 240, maxVertical = 1.2, ignoreY = false, trace = null } = {}) {
  for (let tick = 1; tick <= maxTicks; tick += 1) {
    const p = bot.entity.position;
    const dx = Number(target.x) - p.x;
    const dz = Number(target.z) - p.z;
    const horizontal = Math.hypot(dx, dz);
    if (trace) trace(tick, p.x, p.y, p.z, bot.entity.onGround, horizontal);
    if (horizontal <= range && (ignoreY || Math.abs(Number(target.y) - p.y) <= maxVertical)) {
      bot.entity.control.forward = false;
      return { ok: true, ticks: tick - 1 };
    }
    bot.entity.yaw = Math.atan2(-dx, -dz);
    bot.entity.control.forward = true;
    physicsTick(bot, mcData);
  }
  bot.entity.control.forward = false;
  return { ok: false, ticks: maxTicks };
}

function makeCtx(bot, state = {}, executeAction = null) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2k-test");
  const tracker = new FireResistanceTracker().attach(bot);
  const mcData = minecraftDataFactory(VERSION);
  const snapshot = collectSnapshot(bot, state, { fireTracker: tracker, mcData });
  const actions = [];
  const ctx = {
    bot,
    state,
    control,
    token,
    fireTracker: tracker,
    snapshot,
    refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker, mcData }),
    mcData: { itemsByName: mcData.itemsByName, blocksByName: mcData.blocksByName },
    log: () => {},
    executeAction: async (_bot, action) => {
      actions.push(action);
      if (executeAction) return await executeAction(action);
      return { ok: true, message: `${action.type} ok` };
    },
  };
  return { ctx, actions, control, token, mcData };
}

function equipAction(bot, action) {
  if (action.type !== "equip") return false;
  const wanted = action.item;
  bot.heldItem = bot.inventory.items().find((it) => it.name === wanted) || null;
  return true;
}

// ---------------------------------------------------------------------------
// #1 — one iron/fuel arithmetic, ready craft first, two legal smelt batches
// ---------------------------------------------------------------------------
test("m2k #1 the iron plan is one arithmetic: 0/1/2 coal batches, 7-ore start, ready craft first", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(-4, 12, 55, 63, -4, 14, "stone");
  world.fill(-4, 12, 64, 68, -4, 14, "air");
  // (9,20,6) is not in this 64-range world; the plan is what this test owns.

  const twoPieces = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    armor: { torso: item(registry, "iron_chestplate") },
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "iron_ingot", 4),
      item(registry, "raw_iron", 4),
      item(registry, "coal", 2),
      item(registry, "stone_pickaxe"),
      item(registry, "bucket"),
      item(registry, "cooked_beef", 2),
    ],
  });
  const plan = computeIronAndFuelPlan(twoPieces);
  assert.deepEqual(plan.missingPieces.map((p) => p.name), ["iron_leggings"]);
  assert.equal(plan.ingotsNeeded, 7, "legs only (chest worn, shield worn)");
  assert.equal(plan.rawNeeded, 3);
  assert.equal(plan.ironNeed, 0, "4 raw + 4 ingots already close the 7-ingot gap");
  assert.equal(plan.coalsNeeded, 1);
  assert.equal(plan.coalNeed, 0, "the two banked coal cover the one remaining batch");
  assert.equal(plan.minStart, 3);

  const short = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "iron_ingot", 1),
      item(registry, "raw_iron", 4),
      item(registry, "coal", 2),
      item(registry, "stone_pickaxe"),
      item(registry, "cooked_beef", 2),
    ],
  });
  const shortPlan = computeIronAndFuelPlan(short);
  assert.equal(shortPlan.rawNeeded, 14, "1 ingot leaves 14 ore for the 15-ingot kit");
  assert.equal(shortPlan.ironNeed, 10);
  assert.equal(shortPlan.coalsNeeded, 2);
  assert.equal(shortPlan.minStart, 7, "a 4-ore load may not start a 14-ore deficit");
  assert.ok(4 < shortPlan.minStart, "4 < 7: the forbidden partial batch");

  // A ready armor craft must precede coal/iron/smelt. 8 ingots + both pieces
  // missing used to walk to coal first (run #17 24:02).
  const crafted = [];
  const ready = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    offhand: item(registry, "shield"),
    inventory: [item(registry, "iron_ingot", 8), item(registry, "cooked_beef", 2)],
  });
  const readyRun = makeCtx(ready, {}, async (action) => {
    if (action.type === "craft" && action.item === "iron_chestplate") {
      const spent = removeInventoryCount(ready, "iron_ingot", 8);
      assert.equal(spent, 8);
      addInventoryCount(ready, "iron_chestplate", 1);
      crafted.push("iron_chestplate");
      return { ok: true, message: "crafted chestplate" };
    }
    if (action.type === "equip") {
      const chest = ready.inventory.items().find((it) => it.name === "iron_chestplate");
      if (chest) {
        removeInventoryCount(ready, "iron_chestplate", 1);
        ready.inventory.slots[6] = { ...chest, count: 1, slot: 6 };
      }
      return { ok: true, message: "equipped" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const readyResult = await equipmentStep(ready, readyRun.ctx);
  readyRun.control.release(readyRun.token);
  assert.equal(readyResult.reason, "craft-armor");
  assert.deepEqual(crafted, ["iron_chestplate"], "the ready piece is crafted before any coal/iron hunt");
  assert.equal(readyRun.actions[0]?.type, "craft", `first action is the craft: ${JSON.stringify(readyRun.actions)}`);
  assert.equal(readyRun.actions.some((a) => a.type === "mine" || a.type === "goto"), false, "no supply hunt before the craft");

  // ironNeed === 0 forbids mining the ore even when a vein is handed in.
  const gated = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    armor: { torso: item(registry, "iron_chestplate") },
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "iron_ingot", 4),
      item(registry, "raw_iron", 4),
      item(registry, "coal", 2),
      item(registry, "stone_pickaxe"),
      item(registry, "cooked_beef", 2),
    ],
  });
  const server = installFakeServer(gated);
  const gatedRun = makeCtx(gated, {});
  const gatedResult = await mineOreStep(
    gated,
    gatedRun.ctx,
    { name: "iron_ore", position: new Vec3(2, 64, 2) },
    "iron-ore"
  );
  gatedRun.control.release(gatedRun.token);
  assert.equal(gatedResult.reason, "iron-deficit-covered");
  assert.equal(server.starts.length, 0, "no iron_ore strike starts while ironNeed === 0");
});

// ---------------------------------------------------------------------------
// #2 — stable onGround before the direct dig (real prismarine-physics)
// ---------------------------------------------------------------------------
test("m2k #2 a goal_reached mid-fall never starts bot.dig; the strike waits for the landing", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  // Ledge at z=10 (top y=20), one-block drop to the z=9 floor (top y=19).
  world.fill(5, 11, 0, 19, 10, 12, "stone");
  world.fill(5, 11, 0, 18, 2, 9, "stone");
  world.fill(5, 11, 20, 23, 2, 12, "air");

  const bot = makeRealBot({
    registry,
    world,
    position: [8.5, 20, 10.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "iron_pickaxe")],
  });
  bot.entity.onGround = true;
  const server = installFakeServer(bot);

  // GoalNear(8,19,9,0.75) in mineflayer; the test uses the same first-tick
  // inside-radius rule, which lands inside the one-block fall (y=19.922).
  const walk = walkTo(bot, mcData, { x: 8, y: 19, z: 9 }, { range: 0.6, maxTicks: 12, ignoreY: true });
  assert.equal(walk.ok, true, "the goal radius is reached");
  assert.equal(bot.entity.onGround, false, `goal reached mid-fall at y=${bot.entity.position.y}`);
  assert.ok(bot.entity.position.y < 20 && bot.entity.position.y > 19, `falling through y=${bot.entity.position.y}`);

  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const timer = setInterval(() => physicsTick(bot, mcData), 50);
  let result;
  try {
    result = await guardedDig(bot, run.ctx, { x: 8, y: 18, z: 8 });
  } finally {
    clearInterval(timer);
    run.control.release(run.token);
  }
  assert.equal(result.ok, true, `${result.reason}:${result.message}`);
  assert.equal(server.starts.length, 1, "exactly one strike after landing");
  assert.equal(server.starts[0].onGround, true, "the strike starts on the ground, never in the air");
  assert.equal(server.starts[0].held, "stone_pickaxe");
});

// ---------------------------------------------------------------------------
// #3 — null is not air; a late-loaded lava face cancels the strike
// ---------------------------------------------------------------------------
test("m2k #3 an unloaded neighbour rejects the ore and a lava neighbour cancels the strike", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const buildCorridor = (loadEast) => {
    const world = makeChunkWorld(registry);
    // Chunk 0 only: the ore at x=15 touches the east border.
    world.fill(8, 15, 60, 63, 5, 9, "stone");
    world.fill(8, 15, 64, 65, 5, 9, "air");
    world.fill(8, 15, 66, 66, 5, 9, "stone");
    world.setBlock(15, 64, 7, "iron_ore");
    if (loadEast) {
      // The east column starts loaded and harmless (the map_chunk that later
      // delivers lava replaces this block during the approach).
      world.mapChunk(1, 0);
      world.fill(16, 18, 60, 63, 5, 9, "stone");
      world.fill(16, 18, 64, 65, 5, 9, "air");
      world.fill(16, 18, 66, 66, 5, 9, "stone");
    }
    return world;
  };

  // (a) neighbour column absent: blockAt(16,64,7) is null, and null must never
  // be treated as an open face.
  {
    const world = buildCorridor(false);
    assert.equal(world.isLoaded(1, 0), false);
    const bot = makeRealBot({
      registry,
      world,
      position: [10.5, 64, 7.5],
      inventory: [item(registry, "stone_pickaxe")],
    });
    installFakeServer(bot);
    const run = makeCtx(bot, {});
    const found = findSafeIronOre(bot, 32, run.ctx.state);
    run.control.release(run.token);
    assert.equal(found, null, "an ore beside an unloaded chunk is not selectable");
    assert.equal(bot.blockAt(new Vec3(16, 64, 7)), null, "the neighbour really is null");
  }

  // (b) the ore is selected while the neighbour is air; the map_chunk arrives
  // with lava during the canDig=false approach. The six-face re-read before
  // bot.dig must cancel with zero block_dig packets.
  {
    const world = buildCorridor(true);
    const bot = makeRealBot({
      registry,
      world,
      position: [10.5, 64, 7.5],
      inventory: [item(registry, "stone_pickaxe")],
    });
    const server = installFakeServer(bot);
    const run = makeCtx(bot, {}, async (action) => {
      if (equipAction(bot, action)) return { ok: true, message: "equipped" };
      if (action.type === "goto") {
        const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 1, maxTicks: 200 });
        // Late map_chunk: the east column now carries a lava source where air
        // used to be. This is the face that was unknowable at selection time.
        world.setBlock(16, 64, 7, "lava");
        return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
      }
      return { ok: true, message: `${action.type} ok` };
    });
    const selected = findSafeIronOre(bot, 32, run.ctx.state);
    assert.ok(selected?.position, "the ore is selectable while the east face is air");
    const result = await guardedDig(bot, run.ctx, { x: 15, y: 64, z: 7 });
    run.control.release(run.token);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "neighbor-lava", `${result.reason}:${result.message}`);
    assert.equal(server.starts.length, 0, "no block_dig start packet is sent");
    assert.equal(bot.blockAt(new Vec3(15, 64, 7))?.name, "iron_ore", "the ore is untouched");
  }
});

// ---------------------------------------------------------------------------
// #4 — 1.21.1 pickaxe material speeds (4550ms -> 1150ms) without node_modules
// ---------------------------------------------------------------------------
test("m2k #4 stone_pickaxe cuts iron_ore at 1150ms, wooden cannot harvest, iron pick stays pristine", async () => {
  const registry = freshRegistry();
  restoreUnpatchedPickaxeMaterials(registry);
  const mcData = minecraftDataFactory(VERSION);
  const Block = prismarineBlockFactory(registry);
  const ironOre = Block.fromStateId(mcData.blocksByName.iron_ore.defaultState, 0);
  const deepslateOre = Block.fromStateId(mcData.blocksByName.deepslate_iron_ore.defaultState, 0);
  const digTime = (block, pick) => block.digTime(mcData.itemsByName[pick].id, false, false, false, [], {});
  assert.equal(digTime(ironOre, "stone_pickaxe"), 4550, "the unfixed 1.21.1 data pays 4550ms");
  assert.equal(ensurePickaxeMaterialSpeeds({ registry }), true, "first call patches the shared registry");
  assert.equal(ensurePickaxeMaterialSpeeds({ registry }), false, "the patch is idempotent");
  assert.equal(digTime(ironOre, "stone_pickaxe"), 1150, "vanilla stone-pick speed on iron_ore");
  assert.equal(digTime(deepslateOre, "stone_pickaxe"), 1700, "deepslate iron is accelerated the same way");
  assert.equal(ironOre.canHarvest(mcData.itemsByName.wooden_pickaxe.id), undefined, "wooden pick can never harvest iron_ore");
  assert.notEqual(ironOre.canHarvest(mcData.itemsByName.wooden_pickaxe.id), true);
  assert.equal(ironOre.canHarvest(mcData.itemsByName.stone_pickaxe.id), true);

  const stonePick = item(registry, "stone_pickaxe");
  const ironPick = item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 });
  const chosen = pickaxeForBlock([ironPick, stonePick], "iron_ore");
  assert.equal(chosen?.name, "stone_pickaxe", "ore is never handed to the iron pick");

  const world = makeChunkWorld(registry);
  world.fill(6, 10, 55, 63, 6, 10, "stone");
  world.fill(6, 10, 64, 66, 6, 10, "air");
  world.setBlock(8, 64, 8, "iron_ore");
  const bot = makeRealBot({
    registry,
    world,
    position: [8.5, 64, 9.5],
    inventory: [stonePick, ironPick],
  });
  bot.heldItem = stonePick;
  const server = installFakeServer(bot);
  ensurePickaxeMaterialSpeeds(bot);
  const target = bot.blockAt(new Vec3(8, 64, 8));
  assert.equal(bot.digTime(target), 1150, "the real bot dig time is the vanilla 1150ms");
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await guardedDig(bot, run.ctx, { x: 8, y: 64, z: 8 });
  run.control.release(run.token);
  assert.equal(result.ok, true, `${result.reason}:${result.message}`);
  assert.equal(server.starts.length, 1);
  assert.equal(server.starts[0].held, "stone_pickaxe", "the strike is on the stone pick");
  assert.equal(Number(ironPick.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
});

// ---------------------------------------------------------------------------
// #5 — 32 banned cells never hide the 33rd; sealed distant veins don't
// interrupt the tunnel; drop-junk does not reset the failure streak
// ---------------------------------------------------------------------------
test("m2k #5 32 blacklisted ores do not hide the 33rd available block", () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(-20, 20, 60, 63, -20, 24, "stone");
  world.fill(-20, 20, 64, 67, -20, 24, "air");
  const banned = [];
  for (let i = 0; i < 32; i += 1) {
    const x = -6 + (i % 8);
    const z = 1 + Math.floor(i / 8);
    world.setBlock(x, 64, z, "iron_ore");
    banned.push({ x, y: 64, z });
  }
  const available = { x: 0, y: 64, z: 10 };
  world.setBlock(available.x, available.y, available.z, "iron_ore");
  const bot = makeRealBot({ registry, world, position: [0.5, 64, 0.5], inventory: [item(registry, "stone_pickaxe")] });
  const state = { memory: { unreachableIronOres: {} } };
  const until = Date.now() + 300000;
  for (const cell of banned) state.memory.unreachableIronOres[`${cell.x},${cell.y},${cell.z}`] = until;
  const found = findSafeIronOre(bot, 32, state);
  assert.ok(found?.position, "an available ore beyond the 32 banned coords is still returned");
  assert.equal(found.position.x, available.x);
  assert.equal(found.position.y, available.y);
  assert.equal(found.position.z, available.z);
});

test("m2k #5 a sealed far vein cannot interrupt the tunnel (no @123,18,75->71->67 carousel)", () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(112, 127, 10, 25, 64, 79, "stone");
  for (const [x, z] of [[123, 74], [123, 70], [123, 66]]) world.setBlock(x, 18, z, "iron_ore");
  const bot = makeRealBot({ registry, world, position: [123.5, 18, 79.5], inventory: [item(registry, "stone_pickaxe")] });
  const state = {};
  for (let beat = 0; beat < 3; beat += 1) {
    assert.equal(findSafeIronOre(bot, 32, state), null, `beat ${beat}: a sealed vein with no dry stand is not a tunnel interrupt`);
  }
});

test("m2k #5 drop-junk never resets the equipment failure streak; a real gain does", async () => {
  const buildPlanner = (bot, state) => {
    let clock = 10000;
    const results = [
      { status: "blocked", reason: "iron-ore-unreachable", message: "iron-ore dig failed: no route" },
      { status: "acted", reason: "drop-junk", message: "dropped tunnel junk granitex1" },
      { status: "blocked", reason: "iron-ore-unreachable", message: "iron-ore dig failed: no route" },
    ];
    const module = {
      id: "nether.expedition",
      goals: ["armor_shield_food"],
      canRun: () => true,
      isDone: () => false,
      estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
      step: async () => results.shift() || { status: "blocked", reason: "iron-ore-unreachable", message: "iron-ore dig failed: no route" },
    };
    const planner = createUtilityPlanner({
      progressionStep: async () => ({ ok: true, phase: "diamond", message: "legacy" }),
      detectPhase: () => "diamond",
      modules: [module],
      now: () => clock,
      log: () => {},
    });
    planner.attach({ bot, mcData: {}, state, generation: 1 });
    const tick = async () => {
      clock += 1;
      return await planner.step();
    };
    return { planner, tick, state };
  };

  const makePlannerBot = () => {
    const bot = new EventEmitter();
    bot.entity = { position: new Vec3(0, 64, 0), velocity: new Vec3(0, 0, 0), effects: {}, isValid: true };
    bot.entities = {};
    bot.game = { dimension: "minecraft:overworld" };
    bot.health = 20;
    bot.food = 20;
    bot.oxygenLevel = 20;
    bot.time = { timeOfDay: 6000, age: 1 };
    bot.inventory = { slots: Array(46).fill(null), items() { return this.slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); } };
    bot.blockAt = () => null;
    bot.findBlock = () => null;
    return bot;
  };

  const junkBot = makePlannerBot();
  const junk = buildPlanner(junkBot, { phase: "diamond" });
  await junk.tick();
  await junk.tick();
  await junk.tick();
  assert.ok(junk.state.memory?.routeStrategyHint, "unreachable -> drop-junk -> unreachable still arms the cooldown");

  const gainBot = makePlannerBot();
  const gain = buildPlanner(gainBot, { phase: "diamond" });
  await gain.tick();
  // A real economic gain before the toss is the one thing allowed to reset.
  gainBot.inventory.slots[9] = item(freshRegistry(), "raw_iron", 1, { slot: 9 });
  await gain.tick();
  await gain.tick();
  assert.equal(gain.state.memory?.routeStrategyHint, undefined, "raw_iron gain resets the streak; the next blocked is strike one");
});

// ---------------------------------------------------------------------------
// #6 — pre-dig delta + delayed inventory slot; per-cluster misses
// ---------------------------------------------------------------------------
test("m2k #6 a 500ms slot update is counted as a pickup and 200ms coal spawns are not misses", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(4, 12, 55, 63, 0, 14, "stone");
  world.fill(4, 12, 64, 65, 0, 14, "air");
  world.setBlock(8, 64, 8, "coal_ore");
  world.setBlock(8, 64, 2, "coal_ore");
  const bot = makeRealBot({
    registry,
    world,
    position: [8.5, 64, 10.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "cooked_beef", 2)],
  });
  const server = installFakeServer(bot);
  server.onBreak = (pos) => {
    // Paper spawns the drop a tick or more after the block breaks.
    setTimeout(() => {
      bot.entities.coalDrop = {
        name: "item",
        isValid: true,
        position: new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5),
        getDroppedItem: () => ({ name: "coal", count: 1 }),
      };
    }, 200);
  };
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 60 });
      if (walked.ok) {
        // The server delivers the slot update 500ms after the walk lands.
        setTimeout(() => {
          addInventoryCount(bot, "coal", 1);
          delete bot.entities.coalDrop;
        }, 500);
      }
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const first = await mineOreStep(bot, run.ctx, { position: new Vec3(8, 64, 8) }, "coal-ore");
  assert.equal(first.reason, "mine-coal-ore", `first coal beat: ${first.message}`);
  assert.match(first.message, /drops=1\(1\)/, `the 500ms slot update is counted: ${first.message}`);
  assert.equal(countInventory(bot, "coal"), 1);

  // Early auto-pickup: the bag already moved by the time the drop entity
  // would be needed. The pre-dig baseline still credits it.
  server.onBreak = () => {
    setTimeout(() => addInventoryCount(bot, "coal", 1), 200);
  };
  const beforeCoal = countInventory(bot, "coal");
  const second = await mineOreStep(bot, run.ctx, { position: new Vec3(8, 64, 2) }, "coal-ore");
  assert.equal(second.reason, "mine-coal-ore", `second coal beat: ${second.message}`);
  assert.match(second.message, /drops=1\(0\)/, `the early auto-pickup is counted: ${second.message}`);
  assert.equal(countInventory(bot, "coal"), beforeCoal + 1);
  run.control.release(run.token);
  assert.equal(Object.keys(run.ctx.state._oreDropMisses || {}).length, 0, "no no-drop strike was filed");
});

test("m2k #6 a no-drop strike is per cluster and never transfers to another vein", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(0, 12, 55, 63, 0, 14, "stone");
  world.fill(0, 12, 64, 65, 0, 14, "air");
  world.setBlock(8, 64, 8, "coal_ore");
  world.setBlock(8, 64, 2, "coal_ore");
  const bot = makeRealBot({ registry, world, position: [8.5, 64, 10.5], inventory: [item(registry, "stone_pickaxe")] });
  installFakeServer(bot); // onBreak stays null: the cut really banks nothing
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 60 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const first = await mineOreStep(bot, run.ctx, { position: new Vec3(8, 64, 8) }, "coal-ore");
  assert.equal(first.status, "acted", "the first dry cut is still progress on its own cluster");
  const keysAfterFirst = Object.keys(run.ctx.state._oreDropMisses || {});
  assert.equal(keysAfterFirst.length, 1, `one cluster key: ${keysAfterFirst}`);
  assert.match(keysAfterFirst[0], /^coal-ore@/, "the key is bound to the cluster, not the label");
  const second = await mineOreStep(bot, run.ctx, { position: new Vec3(8, 64, 2) }, "coal-ore");
  run.control.release(run.token);
  assert.equal(second.status, "acted", "a different cluster starts at strike one");
  const keysAfterSecond = Object.keys(run.ctx.state._oreDropMisses || {});
  assert.equal(keysAfterSecond.length, 2, `two distinct cluster keys: ${keysAfterSecond}`);
  assert.equal(keysAfterSecond.every((key) => Number(run.ctx.state._oreDropMisses[key]) === 1), true);
});

// ---------------------------------------------------------------------------
// #7 — auto chain log -> planks -> sticks -> table -> stone_pickaxe
// ---------------------------------------------------------------------------
test("m2k #7 log=4, planks=0, sticks=0, table=0 crafts a stone pickaxe in one chain", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-4, 6, 60, 63, -4, 6, "stone");
  world.fill(-4, 6, 64, 66, -4, 6, "air");
  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "birch_log", 4),
      item(registry, "cobblestone", 12),
      item(registry, "cooked_beef", 2),
    ],
  });
  const placed = [];
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "craft" && action.item === "birch_planks") {
      const reps = Math.max(1, Number(action.count) || 1);
      if (removeInventoryCount(bot, "birch_log", reps) !== reps) return { ok: false, message: "missing log" };
      addInventoryCount(bot, "birch_planks", 4 * reps);
      return { ok: true, message: "crafted planks" };
    }
    if (action.type === "craft" && action.item === "stick") {
      const reps = Math.max(1, Number(action.count) || 1);
      if (removeInventoryCount(bot, "birch_planks", 2 * reps) !== 2 * reps) return { ok: false, message: "missing planks" };
      addInventoryCount(bot, "stick", 4 * reps);
      return { ok: true, message: "crafted sticks" };
    }
    if (action.type === "craft" && action.item === "crafting_table") {
      if (removeInventoryCount(bot, "birch_planks", 4) !== 4) return { ok: false, message: "missing planks for table" };
      addInventoryCount(bot, "crafting_table", 1);
      return { ok: true, message: "crafted table" };
    }
    if (action.type === "place" && action.item === "crafting_table") {
      if (removeInventoryCount(bot, "crafting_table", 1) !== 1) return { ok: false, message: "missing table" };
      world.setBlock(action.x, action.y, action.z, "crafting_table");
      placed.push([action.x, action.y, action.z]);
      return { ok: true, message: "placed table" };
    }
    if (action.type === "craft" && action.item === "stone_pickaxe") {
      const tableNear = placed.some(([x, y, z]) => Math.hypot(x + 0.5 - bot.entity.position.x, y - bot.entity.position.y, z + 0.5 - bot.entity.position.z) <= 6);
      if (!tableNear) return { ok: false, message: "no recipe for stone_pickaxe (need crafting_table in world for 3x3)" };
      if (removeInventoryCount(bot, "cobblestone", 3) !== 3) return { ok: false, message: "missing cobble" };
      if (removeInventoryCount(bot, "stick", 2) !== 2) return { ok: false, message: "missing sticks" };
      addInventoryCount(bot, "stone_pickaxe", 1);
      return { ok: true, message: "crafted stone_pickaxe" };
    }
    if (action.type === "dig") {
      if (bot.blockAt(new Vec3(action.x, action.y, action.z))?.name === "crafting_table") {
        world.setBlock(action.x, action.y, action.z, "air");
        addInventoryCount(bot, "crafting_table", 1);
      }
      return { ok: true, message: "dug" };
    }
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 1, maxTicks: 80 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await equipmentStep(bot, run.ctx);
  run.control.release(run.token);
  assert.equal(result.status, "acted", `${result.reason}:${result.message}`);
  assert.equal(result.reason, "craft-pickaxe", `${result.reason}:${result.message}`);
  assert.equal(countInventory(bot, "stone_pickaxe"), 1, "the pickaxe really entered the bag");
  assert.equal(countInventory(bot, "birch_log"), 2, "two logs carried the planks + table, two left");
  assert.equal(countInventory(bot, "crafting_table"), 1, "the self-placed table is reclaimed");
  assert.equal(countInventory(bot, "cobblestone"), 9);
  const steps = run.actions.map((action) => `${action.type}:${action.item || ""}`);
  assert.ok(steps.some((s) => s === "craft:birch_planks"), `planks step: ${steps}`);
  assert.ok(steps.some((s) => s === "craft:stick"), `sticks step: ${steps}`);
  assert.ok(steps.some((s) => s === "craft:crafting_table"), `table step: ${steps}`);
  assert.ok(steps.some((s) => s === "craft:stone_pickaxe"), `pickaxe step: ${steps}`);
});
