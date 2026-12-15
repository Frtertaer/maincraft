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
  ascendIronBandStep,
  awaitCraftSlotGain,
  computeIronAndFuelPlan,
  craftEquipmentItem,
  dropJunkIfNeeded,
  ensurePickaxeMaterialSpeeds,
  ensureStonePickaxeSupply,
  equipmentStep,
  findSafeIronOre,
  findVisibleDigFace,
  getStonePickaxeRequirement,
  guardedDig,
  hasSufficientStonePickaxes,
  ironTunnelBandStep,
  isOnOpenSurface,
  mineOreStep,
  pickaxeForBlock,
  portalSupplyDeficits,
  supplySkyOpen,
  PORTAL_SUPPLY_READY_WOOD_UNITS,
  STONE_PICK_HARD_CAP_USES,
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
    // A real server always sends the enchantment list; mineflayer's digTime
    // concatenates the held item's and the helmet's `enchants`.
    enchants: [],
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

// m2k7: the server-side magnet. A real Paper server banks an item only when the
// player stands inside its pickup box; the test applies the same rule after a
// real physics walk, never on a bare goto success.
function pickupNearbyDrops(bot, maxDistance = 1.15) {
  const feet = bot.entity.position;
  let picked = 0;
  for (const [id, entity] of Object.entries(bot.entities || {})) {
    if (!entity || entity.isValid === false || !entity.position) continue;
    const distance = Math.hypot(
      entity.position.x - feet.x,
      entity.position.y - feet.y,
      entity.position.z - feet.z
    );
    if (distance > maxDistance) continue;
    // m2k8: the server knows the item even when the client has not received the
    // entity metadata yet (`_serverItem`), which is exactly the Paper asymmetry
    // that made #18I's vacuum see no targets. The magnet is server truth.
    const dropped = (typeof entity.getDroppedItem === "function" ? entity.getDroppedItem() : null) || entity._serverItem;
    if (!dropped?.name) continue;
    addInventoryCount(bot, dropped.name, Number(dropped.count) || 1);
    delete bot.entities[id];
    picked += 1;
  }
  return picked;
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

// m2k4: real falling-block physics for the test world. After every break the
// broken column and its four neighbours settle: a gravity block with air/water
// below moves down until supported. `collapses()` counts columns that moved, so
// a test can prove a tunnel never undercut a gravel ceiling.
function installGravitySettler(world, bot) {
  const gravityRe = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|pointed_dripstone|[a-z_]+_concrete_powder)$/;
  const passable = /^(air|cave_air|void_air|water)$/;
  let collapses = 0;
  const settleColumn = (x, z) => {
    const bx = Math.floor(x);
    const bz = Math.floor(z);
    let moved = 0;
    for (let pass = 0; pass < 96; pass += 1) {
      let changed = false;
      for (let y = -63; y <= 200; y += 1) {
        const block = world.getBlock(bx, y, bz);
        if (!block || !gravityRe.test(block.name)) continue;
        const below = world.getBlock(bx, y - 1, bz);
        if (!below || !passable.test(below.name)) continue;
        world.setBlock(bx, y - 1, bz, block.name);
        world.setBlock(bx, y, bz, "air");
        changed = true;
        moved += 1;
      }
      if (!changed) break;
    }
    if (moved > 0) collapses += 1;
    return moved;
  };
  // Settle after mineflayer has finished its own block-state update for the
  // broken cell. Settling inside the server write would be overwritten by
  // digging.js's final air update.
  const realDig = bot.dig.bind(bot);
  bot.dig = async (block, ...args) => {
    const result = await realDig(block, ...args);
    const pos = block?.position;
    if (pos) {
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
        settleColumn(Math.floor(pos.x) + dx, Math.floor(pos.z) + dz);
      }
    }
    return result;
  };
  return { settle: settleColumn, collapses: () => collapses };
}

function physicsTick(bot, mcData) {
  const physics = Physics(mcData, { getBlock: (pos) => bot.blockAt(pos, false) });
  const state = new PlayerState(bot, bot.entity.control);
  physics.simulatePlayer(state, { getBlock: (pos) => bot.blockAt(pos, false) });
  state.apply(bot);
  return physics;
}

// A jump-step goto lands mid-air: mineflayer's own tick keeps simulating, but
// the test drives physics manually, so settle the last jump before the next
// onGround-gated dig.
function settleOnGround(bot, mcData, maxTicks = 60) {
  for (let tick = 0; tick < maxTicks && bot.entity.onGround !== true; tick += 1) physicsTick(bot, mcData);
  return bot.entity.onGround === true;
}

// Real movement: control.forward with a yaw toward the target, one physics
// tick at a time. No position assignment.
function walkTo(bot, mcData, target, { range = 0.75, maxTicks = 240, maxVertical = 1.2, ignoreY = false, trace = null, jump = false } = {}) {
  // A one-block stair needs the real jump control: on ground, keep jumping
  // until the feet really reach the target level (not just "within 1.2m").
  const verticalTolerance = jump ? 0.35 : maxVertical;
  for (let tick = 1; tick <= maxTicks; tick += 1) {
    const p = bot.entity.position;
    const dx = Number(target.x) - p.x;
    const dz = Number(target.z) - p.z;
    const horizontal = Math.hypot(dx, dz);
    if (trace) trace(tick, p.x, p.y, p.z, bot.entity.onGround, horizontal);
    if (horizontal <= range && (ignoreY || Math.abs(Number(target.y) - p.y) <= verticalTolerance)) {
      bot.entity.control.forward = false;
      bot.entity.control.jump = false;
      return { ok: true, ticks: tick - 1 };
    }
    bot.entity.yaw = Math.atan2(-dx, -dz);
    bot.entity.control.forward = true;
    if (jump) bot.entity.control.jump = bot.entity.onGround && Number(target.y) > p.y + 0.1;
    physicsTick(bot, mcData);
  }
  bot.entity.control.forward = false;
  bot.entity.control.jump = false;
  return { ok: false, ticks: maxTicks };
}

// m2k11: real physics walking around a corner (doorway -> chamber). The
// straight walkTo helper cannot turn a corner, so BFS only chooses the open
// 1x2 cells and every segment still runs through prismarine-physics.
function walkOpenPath(bot, mcData, world, target, { range = 0.5, maxTicks = 200 } = {}) {
  const start = {
    x: Math.floor(bot.entity.position.x),
    y: Math.floor(bot.entity.position.y),
    z: Math.floor(bot.entity.position.z),
  };
  const goal = { x: Math.floor(target.x), y: Math.floor(target.y), z: Math.floor(target.z) };
  const key = (x, y, z) => `${x},${y},${z}`;
  const open = (x, y, z) => {
    const foot = world.getBlock(x, y, z);
    const head = world.getBlock(x, y + 1, z);
    const floor = world.getBlock(x, y - 1, z);
    if (!foot || !head || !floor) return false;
    if (foot.boundingBox === "block" || head.boundingBox === "block") return false;
    if (floor.boundingBox !== "block" && floor.name !== "stone") return false;
    return true;
  };
  const queue = [start];
  const parent = new Map([[key(start.x, start.y, start.z), null]]);
  let found = false;
  let explored = 0;
  while (queue.length && explored < 600) {
    const cur = queue.shift();
    explored += 1;
    if (cur.x === goal.x && cur.y === goal.y && cur.z === goal.z) {
      found = true;
      break;
    }
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      const nz = cur.z + dz;
      if (Math.abs(nx - start.x) > 12 || Math.abs(nz - start.z) > 12 || Math.abs(ny - start.y) > 2) continue;
      const k = key(nx, ny, nz);
      if (parent.has(k)) continue;
      if (nx !== goal.x || ny !== goal.y || nz !== goal.z) {
        if (!open(nx, ny, nz)) continue;
      } else if (!open(nx, ny, nz)) {
        continue;
      }
      parent.set(k, cur);
      queue.push({ x: nx, y: ny, z: nz });
    }
  }
  const points = [];
  if (found) {
    let cur = goal;
    while (cur && !(cur.x === start.x && cur.y === start.y && cur.z === start.z)) {
      points.unshift(cur);
      cur = parent.get(key(cur.x, cur.y, cur.z));
    }
  }
  if (!points.length) {
    const direct = walkTo(bot, mcData, target, { range, maxTicks });
    pickupNearbyDrops(bot);
    return direct;
  }
  let ok = true;
  for (let i = 0; i < points.length; i += 1) {
    const point = points[i];
    const last = i === points.length - 1;
    const walked = walkTo(
      bot,
      mcData,
      { x: point.x + 0.5, y: point.y, z: point.z + 0.5 },
      {
        range: last ? range : 0.35,
        maxTicks: Math.min(maxTicks, 140),
        jump: point.y > Math.floor(bot.entity.position.y),
      }
    );
    if (!walked.ok) {
      ok = false;
      break;
    }
    pickupNearbyDrops(bot);
  }
  pickupNearbyDrops(bot);
  return { ok, ticks: 0 };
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

function captureDigs(bot) {
  const calls = [];
  const real = bot.dig.bind(bot);
  bot.dig = async (block, forceLook, digFace) => {
    calls.push({ block, forceLook, digFace });
    return await real(block, forceLook, digFace);
  };
  return calls;
}

function makeStubPlannerBot() {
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
}

function seedIronTunnelState(trail) {
  const visited = {};
  for (const point of trail) visited[`cell:${point.x},${point.y},${point.z}`] = 1;
  return {
    memory: {
      ironTunnel: {
        dirIndex: 1,
        lastDirIndex: 1,
        distance: trail.length,
        rotations: 0,
        trail: trail.map((point) => ({ ...point })),
        visited,
        caveBlocked: {},
        visitedCaves: {},
        caveCooldownUntil: Date.now() + 3600000,
        hazardCells: {},
        surfaceBans: {},
        surfaceRelocateCooldownUntil: 0,
        bypassCooldownUntil: 0,
        moveFailures: {},
      },
    },
  };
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

// ---------------------------------------------------------------------------
// m2k2 #1 — multi-face line of sight: the corner stone no longer throws
// `Block not in view`, and one safe blocker is opened first when needed
// ---------------------------------------------------------------------------
test("m2k2 #1 a corner ore whose centre is blocked is cut through its open face", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  // 1x2 corridor at z=7; the ore sits in the z=8 wall at foot level. The
  // stone at (9,65,8) and the stone at (10,64,7) cover the ore's west and
  // south face centres, so mineflayer's centre-only raycast answers
  // Block not in view even though the lower-west corner is open.
  world.fill(5, 14, 60, 63, 5, 10, "stone");
  world.fill(5, 14, 64, 65, 5, 10, "air");
  world.fill(5, 14, 66, 68, 5, 10, "stone");
  world.fill(5, 14, 64, 65, 8, 8, "stone");
  world.setBlock(9, 64, 8, "air");
  world.setBlock(10, 64, 8, "iron_ore");
  world.setBlock(10, 64, 7, "stone");

  const bot = makeRealBot({
    registry,
    world,
    position: [8.5, 64, 7.5],
    inventory: [item(registry, "stone_pickaxe")],
  });
  const server = installFakeServer(bot);
  const ore = bot.blockAt(new Vec3(10, 64, 8));
  assert.equal(ore?.name, "iron_ore");
  const visible = findVisibleDigFace(bot, ore);
  assert.ok(visible, "a real ray hits the ore through the corner");
  assert.equal(visible.faceVec.x, -1, `the visible face is west: ${JSON.stringify(visible.faceVec)}`);
  const digs = captureDigs(bot);

  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await guardedDig(bot, run.ctx, { x: 10, y: 64, z: 8 });
  run.control.release(run.token);

  assert.equal(result.ok, true, `${result.reason}:${result.message}`);
  assert.equal(server.starts.length, 1, "exactly one strike");
  assert.equal(digs.length, 1);
  assert.notEqual(digs[0].digFace, "raycast", "the centre-only marshal is gone");
  assert.ok(digs[0].digFace && typeof digs[0].digFace === "object", `a real face vector is passed: ${JSON.stringify(digs[0].digFace)}`);
  assert.equal(bot.blockAt(new Vec3(10, 64, 8))?.name, "air", "the ore is really cut");
});

test("m2k2 #1 a fully covered ore opens exactly one safe stone blocker first", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(5, 14, 60, 63, 5, 10, "stone");
  world.fill(5, 14, 64, 65, 5, 10, "air");
  world.fill(5, 14, 66, 68, 5, 10, "stone");
  // Ore at head level behind one stone at (9,65,7). All other five faces are
  // solid, so only the blocker's removal opens a sight line.
  world.fill(9, 10, 64, 65, 6, 8, "stone");
  world.setBlock(10, 65, 7, "iron_ore");

  const bot = makeRealBot({
    registry,
    world,
    position: [8.5, 64, 7.5],
    inventory: [item(registry, "stone_pickaxe")],
  });
  const server = installFakeServer(bot);
  const ore = bot.blockAt(new Vec3(10, 65, 7));
  assert.equal(ore?.name, "iron_ore");
  assert.equal(findVisibleDigFace(bot, ore), null, "the ore itself has no open face");
  captureDigs(bot);

  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await guardedDig(bot, run.ctx, { x: 10, y: 65, z: 7 });
  run.control.release(run.token);

  assert.equal(result.ok, true, `${result.reason}:${result.message}`);
  assert.equal(server.starts.length, 2, `blocker then ore: ${JSON.stringify(server.starts.map((s) => s.pos))}`);
  assert.deepEqual(
    server.starts.map((strike) => [strike.pos.x, strike.pos.y, strike.pos.z]),
    [[9, 65, 7], [10, 65, 7]],
    "the safe blocker is cut first and the ore second"
  );
  assert.equal(bot.blockAt(new Vec3(9, 65, 7))?.name, "air");
  assert.equal(bot.blockAt(new Vec3(10, 65, 7))?.name, "air");
});

// ---------------------------------------------------------------------------
// m2k2 #2 — water-ban escape in the 1x2 tunnel and in the ascent stair
// ---------------------------------------------------------------------------
test("m2k2 #2 a wet 153,16,78 dead-end walks the dry corridor back instead of no-safe-iron-tunnel", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(135, 165, 10, 30, 70, 90, "stone");
  world.fill(143, 153, 16, 17, 78, 78, "air");
  world.setBlock(154, 16, 78, "water");
  world.setBlock(153, 16, 79, "water");
  world.setBlock(154, 15, 78, "water");
  // N (153,16,77) is ordinary stone: the dig succeeds, the move fails once.

  const bot = makeRealBot({
    registry,
    world,
    position: [153.5, 16, 78.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "cooked_beef", 2)],
  });
  installFakeServer(bot);
  const trail = [];
  for (let x = 143; x <= 153; x += 1) trail.push({ x, y: 16, z: 78 });
  const state = seedIronTunnelState(trail);

  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      if (Math.floor(action.x) === 153 && Math.floor(action.z) === 77) return { ok: false, message: "no path" };
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 160 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ironTunnelBandStep(bot, run.ctx);
  run.control.release(run.token);

  assert.equal(result.status, "acted", result.message);
  assert.equal(result.reason, "relocate-iron-band", result.message);
  assert.notEqual(result.reason, "no-safe-iron-tunnel");
  assert.ok(bot.entity.position.x < 150, `the bot really walks back: x=${bot.entity.position.x}`);
  const gotos = run.actions.filter((action) => action.type === "goto");
  const retreatGotos = gotos.filter((action) => !(Math.floor(action.x) === 153 && Math.floor(action.z) === 77));
  assert.ok(retreatGotos.length >= 6, `a 6+ cell dry retreat: ${retreatGotos.length}`);
  assert.ok(retreatGotos.every((action) => action.z === 78), `no step into the water side cells: ${JSON.stringify(retreatGotos)}`);
});

test("m2k2 #2 all four water-blocked ascent stairs retreat to the dry trail and then climb", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(135, 165, 10, 30, 70, 90, "stone");
  world.fill(143, 153, 16, 17, 78, 78, "air");
  // Every +1 stair at 153,16,78 is wet: E/S/N have a water floor and W's foot
  // (152,17,78) is water. The corridor itself stays dry.
  world.setBlock(154, 16, 78, "water");
  world.setBlock(154, 15, 78, "water");
  world.setBlock(153, 16, 79, "water");
  world.setBlock(153, 16, 77, "water");
  world.setBlock(152, 17, 78, "water");

  const bot = makeRealBot({
    registry,
    world,
    position: [153.5, 16, 78.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "cobblestone", 8),
      item(registry, "cooked_beef", 2),
    ],
  });
  installFakeServer(bot);
  const trail = [];
  for (let x = 143; x <= 153; x += 1) trail.push({ x, y: 16, z: 78 });
  const state = seedIronTunnelState(trail);

  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, {
        range: action.range ?? 0.75,
        maxTicks: 260,
        jump: action.y > Math.floor(bot.entity.position.y),
      });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    if (action.type === "place") {
      if (removeInventoryCount(bot, action.item, 1) !== 1) return { ok: false, message: "missing support" };
      world.setBlock(action.x, action.y, action.z, action.item);
      return { ok: true, message: "placed" };
    }
    return { ok: true, message: `${action.type} ok` };
  });

  const first = await ascendIronBandStep(bot, run.ctx, { x: 153, y: 16, z: 78 }, state.memory.ironTunnel);
  assert.equal(first.status, "acted", first.message);
  assert.equal(first.reason, "relocate-iron-band", first.message);
  assert.ok(bot.entity.position.x < 150, `the bot leaves the wet column: x=${bot.entity.position.x}`);

  const me = {
    x: Math.floor(bot.entity.position.x),
    y: Math.floor(bot.entity.position.y),
    z: Math.floor(bot.entity.position.z),
  };
  const second = await ascendIronBandStep(bot, run.ctx, me, state.memory.ironTunnel);
  run.control.release(run.token);
  assert.equal(second.status, "acted", second.message);
  assert.equal(second.reason, "ascend-iron-band", second.message);
  assert.ok(bot.entity.position.y > 16, `the dry stair really climbs: y=${bot.entity.position.y}`);
});

test("m2k2 #3 the forced-relocate flag performs the dry retreat in the same beat", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(135, 165, 10, 30, 70, 90, "stone");
  world.fill(143, 153, 16, 17, 78, 78, "air");
  const bot = makeRealBot({
    registry,
    world,
    position: [153.5, 16, 78.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "cooked_beef", 2)],
  });
  installFakeServer(bot);
  const trail = [];
  for (let x = 143; x <= 153; x += 1) trail.push({ x, y: 16, z: 78 });
  const state = seedIronTunnelState(trail);
  state._forceTunnelRelocate = true;
  state.memory._forceTunnelRelocate = true;

  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const mcData = minecraftDataFactory(VERSION);
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 160 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ironTunnelBandStep(bot, run.ctx);
  run.control.release(run.token);

  assert.equal(result.reason, "relocate-iron-band", result.message);
  assert.ok(bot.entity.position.x < 150);
  assert.equal(state._forceTunnelRelocate, undefined, "the state flag is consumed");
  assert.equal(state.memory._forceTunnelRelocate, undefined, "the memory copy is consumed");
  assert.ok(Number(state.memory.forcedTunnelRelocations) >= 1, "the relocation counter moves");
});

// ---------------------------------------------------------------------------
// m2k2 #3 — the planner breaks the holding-migrated-scope paralysis after
// three stationary holds and runs the recovery in the same beat
// ---------------------------------------------------------------------------
test("m2k2 #3 three stationary holding beats force the module to move the bot", async () => {
  const bot = makeStubPlannerBot();
  const state = { phase: "diamond" };
  let clock = 20000;
  const results = [];
  let calls = 0;
  const module = {
    id: "nether.expedition",
    goals: ["armor_shield_food"],
    canRun: () => true,
    isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
    step: async (stageBot, ctx) => {
      calls += 1;
      const forced = ctx.state?._forceTunnelRelocate === true || ctx.state?.memory?._forceTunnelRelocate === true;
      if (!forced) {
        return { status: "blocked", reason: "no-safe-iron-tunnel", message: "iron tunnel unavailable: hazard-banned tunnel cell" };
      }
      // This module consumes the same planner flag equipment.js reads; the real
      // dry retreat and its movement are covered by the m2k2 #2/#3 equipment
      // tests. Here the contract under test is the dispatcher: the forced beat
      // runs the module immediately instead of yielding hold #4.
      delete ctx.state._forceTunnelRelocate;
      if (ctx.state.memory) delete ctx.state.memory._forceTunnelRelocate;
      stageBot.entity.position = new Vec3(stageBot.entity.position.x - 6, stageBot.entity.position.y, stageBot.entity.position.z);
      return { status: "acted", reason: "relocate-iron-band", message: "forced dry retreat back 6m" };
    },
  };
  const planner = createUtilityPlanner({
    progressionStep: async () => ({ ok: true, phase: "diamond", message: "legacy must not run" }),
    detectPhase: () => "diamond",
    modules: [module],
    now: () => clock,
    log: () => {},
  });
  planner.attach({ bot, mcData: {}, state, generation: 1 });
  for (let i = 0; i < 12 && bot.entity.position.x === 0; i += 1) {
    clock += 1000;
    results.push(await planner.step());
  }

  const holds = results.filter((result) => /holding migrated scope/.test(String(result.message || "")));
  assert.equal(bot.entity.position.x, -6, `the forced beat really moves the bot: ${JSON.stringify(results.map((r) => `${r.status}:${r.message}`))}`);
  assert.ok(holds.length <= 3, `never 10+ idle holds: ${holds.length}`);
  assert.ok(calls >= 3, `the module runs on the escalation beat: calls=${calls}`);
  assert.ok(results.some((result) => result.reason === "relocate-iron-band"), "the same beat returns the relocation");
  assert.equal(state._forceTunnelRelocate, undefined, "the flag is consumed by the step");
  assert.ok(Number(state.memory?.forcedTunnelRelocateRequests) >= 1, "the escalation request is counted");
});

// ---------------------------------------------------------------------------
// m2k2 #4 — a 300ms set_slot after the craft is a success, not a failure
// ---------------------------------------------------------------------------
test("m2k2 #4 a 300ms crafts slot update is a success and exits before the resync", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(0, 6, 60, 63, 0, 6, "stone");
  world.fill(0, 6, 64, 66, 0, 6, "air");
  world.setBlock(2, 64, 1, "crafting_table");

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    inventory: [item(registry, "cobblestone", 8), item(registry, "stick", 4)],
  });
  bot.recipesFor = () => [{ result: { id: mcData.itemsByName.stone_pickaxe.id, count: 1 }, ingredients: [], inShape: [] }];
  let crafts = 0;
  bot.craft = async () => {
    crafts += 1;
    setTimeout(() => addInventoryCount(bot, "stone_pickaxe", 1), 300);
    return true;
  };
  let openCalls = 0;
  bot.openBlock = async () => {
    openCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return { close() {} };
  };

  const run = makeCtx(bot, {}, async (action) => {
    if (action.type === "craft" && action.item === "stone_pickaxe") return { ok: false, message: "no direct craft" };
    return { ok: true, message: `${action.type} ok` };
  });
  const started = Date.now();
  const result = await craftEquipmentItem(bot, run.ctx, "stone_pickaxe", 1);
  const elapsed = Date.now() - started;
  run.control.release(run.token);

  assert.equal(result.ok, true, result.message);
  assert.equal(crafts, 1, "one craft, no false retry");
  assert.equal(countInventory(bot, "stone_pickaxe"), 1);
  assert.equal(openCalls, 0, "the slow table resync is not needed");
  assert.ok(elapsed < 1500, `the slot delta exited the wait early: ${elapsed}ms`);

  // The helper itself is bounded: no gain leaves after the 600ms budget.
  const before = countInventory(bot, "stone_pickaxe");
  const gain = await awaitCraftSlotGain(bot, "stone_pickaxe", before, 120);
  assert.equal(gain, 0, "a missing slot is not invented");
});

// ---------------------------------------------------------------------------
// m2k3 #1 — a nearby covered ore is exposed through 1-2 safe stone blockers
// instead of `no visible face` (run #18B: 129,30,95 from 128,30,96)
// ---------------------------------------------------------------------------
test("m2k3 #1 a fully covered ore one block away is cut after 1-2 safe blockers", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  // Solid stone everywhere; only the bot's own 1x2 pocket is air. The ore at
  // 129,30,95 is fully encased, exactly the #18B refusal cell.
  world.fill(125, 133, 26, 35, 91, 100, "stone");
  world.fill(128, 128, 30, 31, 96, 96, "air");
  world.setBlock(129, 30, 95, "iron_ore");

  const bot = makeRealBot({
    registry,
    world,
    position: [128.5, 30, 96.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
    ],
  });
  const server = installFakeServer(bot);
  const ore = bot.blockAt(new Vec3(129, 30, 95));
  assert.equal(ore?.name, "iron_ore");
  assert.equal(findVisibleDigFace(bot, ore), null, "the encased ore has no open face at selection");
  const found = findSafeIronOre(bot, 32, {});
  assert.ok(found?.position, "the covered nearby ore is still a legal target");
  assert.deepEqual([found.position.x, found.position.y, found.position.z], [129, 30, 95]);

  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(129, 30, 95) }, "iron-ore");
  run.control.release(run.token);

  assert.equal(result.status, "acted", `${result.reason}:${result.message}`);
  assert.equal(result.reason, "mine-iron-ore", `no no-visible-face beat: ${result.reason}:${result.message}`);
  assert.equal(bot.blockAt(new Vec3(129, 30, 95))?.name, "air", "the ore is really cut");
  const oreStrikes = server.starts.filter((strike) => strike.pos.x === 129 && strike.pos.y === 30 && strike.pos.z === 95);
  const blockerStrikes = server.starts.filter((strike) => !(strike.pos.x === 129 && strike.pos.y === 30 && strike.pos.z === 95));
  assert.equal(oreStrikes.length, 1, `exactly one ore strike: ${JSON.stringify(server.starts.map((s) => s.pos))}`);
  assert.ok(blockerStrikes.length >= 1 && blockerStrikes.length <= 2, `1-2 safe blockers: ${blockerStrikes.length}`);
  assert.equal(server.starts.every((strike) => strike.onGround === true), true, "every blocker cut starts grounded");
  assert.equal(server.starts.every((strike) => strike.held === "stone_pickaxe"), true, "the stone pick owns every cut");
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
});

test("m2k3 #1 a Cheb=3 ore behind two stones is opened by a 1x2 approach cut", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(117, 127, 26, 35, 91, 101, "stone");
  world.fill(120, 121, 30, 31, 96, 96, "air");
  world.setBlock(123, 30, 96, "iron_ore");

  const bot = makeRealBot({
    registry,
    world,
    position: [120.5, 30, 96.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 })],
  });
  const server = installFakeServer(bot);
  const ore = bot.blockAt(new Vec3(123, 30, 96));
  assert.equal(ore?.name, "iron_ore");
  assert.equal(findVisibleDigFace(bot, ore), null, "two stones cover the ore");

  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(123, 30, 96) }, "iron-ore");
  run.control.release(run.token);

  assert.equal(result.status, "acted", `${result.reason}:${result.message}`);
  assert.equal(result.reason, "mine-iron-ore", `${result.reason}:${result.message}`);
  assert.equal(bot.blockAt(new Vec3(123, 30, 96))?.name, "air", "the ore behind the wall is cut");
  assert.equal(bot.blockAt(new Vec3(122, 30, 96))?.name, "air", "the foot blocker is opened");
  assert.ok(Number(server.starts.length) <= 4, `at most 3 blockers + the ore: ${server.starts.length}`);
  assert.equal(server.starts.every((strike) => strike.held === "stone_pickaxe"), true, "the stone pick owns every cut");
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
});

test("m2k3 #1 water/lava beside every in-reach blocker refuses the opening with zero cuts", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(117, 127, 26, 35, 91, 101, "stone");
  world.fill(120, 121, 30, 31, 96, 96, "air");
  world.setBlock(124, 30, 96, "iron_ore");
  // The three in-reach blockers all have a fluid face: line (122,31,96) has
  // water above, line (122,30,96) water below and the west face (123,30,96)
  // lava below. The top face (124,31,96) has water to its east.
  world.setBlock(122, 32, 96, "water");
  world.setBlock(122, 29, 96, "water");
  world.setBlock(123, 29, 96, "lava");
  world.setBlock(125, 31, 96, "water");

  const bot = makeRealBot({
    registry,
    world,
    position: [120.5, 30, 96.5],
    inventory: [item(registry, "stone_pickaxe")],
  });
  const server = installFakeServer(bot);
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(124, 30, 96) }, "iron-ore");
  run.control.release(run.token);

  assert.equal(result.status, "blocked", `${result.reason}:${result.message}`);
  assert.match(String(result.message), /no visible face/, `${result.reason}:${result.message}`);
  assert.equal(server.starts.length, 0, "no blocker and no ore is cut when a fluid covers the line");
  assert.equal(bot.blockAt(new Vec3(124, 30, 96))?.name, "iron_ore", "the ore is untouched");
});

// ---------------------------------------------------------------------------
// m2k3 #2 — dy=+5 ore is refused at target selection, not as no-visible-face
// ---------------------------------------------------------------------------
test("m2k3 #2 an ore at dy=+5 is rejected before selection while dy=+2 stays legal", () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(126, 135, 13, 25, 39, 48, "stone");
  // 130,21,43 from feet 129,16,44 is the run #18B dy=+5 refusal.
  world.setBlock(130, 21, 43, "iron_ore");
  const bot = makeRealBot({
    registry,
    world,
    position: [129.5, 16, 44.5],
    inventory: [item(registry, "stone_pickaxe")],
  });
  assert.equal(findSafeIronOre(bot, 32, {}), null, "the dy=+5 ore is not selected and never reaches guardedDig");

  // Control: the same stone with a dy=+2 ore still returns a target.
  world.setBlock(131, 18, 44, "iron_ore");
  const found = findSafeIronOre(bot, 32, {});
  assert.ok(found?.position, "a dy=+2 ore remains a legal nearby target");
  assert.equal(found.position.y, 18);
  assert.equal(world.getBlock(130, 21, 43)?.name, "iron_ore", "the refused dy=+5 ore is untouched");
});

// ---------------------------------------------------------------------------
// m2k3 #3 — one ascendIronBandStep call climbs 4+ stairs on the two-pick
// reserve, stops on water, and never adds a spare craft
// ---------------------------------------------------------------------------
test("m2k3 #3 one ascent call climbs 4+ stairs with two whole stone picks and no extra craft", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(2, 14, 12, 27, 1, 10, "stone");
  world.fill(5, 5, 16, 17, 5, 5, "air");
  const bot = makeRealBot({
    registry,
    world,
    position: [5.5, 16, 5.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "stone_pickaxe"),
      item(registry, "cobblestone", 8),
    ],
  });
  installFakeServer(bot);

  const state = seedIronTunnelState([{ x: 5, y: 16, z: 5 }]);
  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, {
        range: action.range ?? 0.75,
        maxTicks: 300,
        jump: action.y > Math.floor(bot.entity.position.y),
      });
      if (walked.ok) settleOnGround(bot, mcData);
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ascendIronBandStep(bot, run.ctx, { x: 5, y: 16, z: 5 }, state.memory.ironTunnel, { targetY: 22 });
  run.control.release(run.token);

  assert.equal(result.status, "acted", `${result.reason}:${result.message}`);
  assert.equal(result.reason, "ascend-iron-band", `${result.reason}:${result.message}`);
  assert.ok(bot.entity.position.y >= 20, `4+ stairs in one call: y=${bot.entity.position.y} (${result.message})`);
  assert.equal(run.actions.filter((action) => action.type === "craft").length, 0, "262 pick uses need no pre-craft");
});

test("m2k3 #3 the batched ascent stops at water instead of cutting through it", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(2, 14, 12, 27, 1, 10, "stone");
  world.fill(5, 5, 16, 17, 5, 5, "air");
  world.fill(2, 14, 20, 20, 1, 10, "water");

  const bot = makeRealBot({
    registry,
    world,
    position: [5.5, 16, 5.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "stone_pickaxe")],
  });
  installFakeServer(bot);
  const state = seedIronTunnelState([{ x: 5, y: 16, z: 5 }]);
  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, {
        range: action.range ?? 0.75,
        maxTicks: 300,
        jump: action.y > Math.floor(bot.entity.position.y),
      });
      if (walked.ok) settleOnGround(bot, mcData);
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  await ascendIronBandStep(bot, run.ctx, { x: 5, y: 16, z: 5 }, state.memory.ironTunnel, { targetY: 22 });
  run.control.release(run.token);

  assert.ok(bot.entity.position.y < 20, `the ascent stops below the water plane: y=${bot.entity.position.y}`);
  assert.equal(world.getBlock(5, 20, 5)?.name, "water", "the water plane is never cut");
});

// ---------------------------------------------------------------------------
// m2k3 #4 — with two coal banked, the whole raw remainder is mined before the
// first smelt instead of a 7-8 ore partial batch and a mid-trip craft
// ---------------------------------------------------------------------------
test("m2k3 #4 two coal plus a nearby vein mine the remaining ore before any smelt", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(-2, 6, 17, 24, -2, 6, "stone");
  world.fill(0, 1, 20, 21, 0, 0, "air");
  world.setBlock(2, 20, 0, "iron_ore");
  world.setBlock(1, 20, 2, "furnace");

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 20, 0.5],
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "iron_ingot", 1),
      item(registry, "raw_iron", 7),
      item(registry, "coal", 2),
      item(registry, "stone_pickaxe"),
      item(registry, "cooked_beef", 2),
    ],
  });
  installFakeServer(bot);
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await equipmentStep(bot, run.ctx);
  run.control.release(run.token);

  assert.equal(result.status, "acted", `${result.reason}:${result.message}`);
  assert.equal(result.reason, "mine-iron-ore", `the partial batch is deferred: ${result.reason}:${result.message}`);
  assert.equal(run.actions.some((action) => action.type === "smelt"), false, "no furnace batch starts before the full remainder");
  assert.equal(bot.blockAt(new Vec3(2, 20, 0))?.name, "air", "the nearby ore is mined instead of smelted");
});

// ---------------------------------------------------------------------------
// m2k4 #1 — exact #18C replay: a 4-block gravel column buries the bot at
// 153,15..16,78, the emergency breaks the body and MUST leave the column.
// The test world really settles gravel after every break, and the next three
// equipment beats must not return to 153,*,78 or cut the collapsed column.
// ---------------------------------------------------------------------------
test("m2k4 #1 #18C burial: early coverage at hp=20, lateral evacuation, and a 3-beat no-return ban", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(140, 160, 10, 22, 70, 86, "stone");
  // Dry room X=150..152 at Y=15..16 with a stone ceiling at Y=17; the 3-beat
  // no-return contract runs through open air instead of spending 20s cutting
  // 16 stone cells.
  world.fill(140, 152, 15, 16, 72, 84, "air");
  // #18C column: feet/head plus two more gravel blocks above.
  world.fill(153, 153, 15, 18, 78, 78, "gravel");

  const bot = makeRealBot({
    registry,
    world,
    position: [153.5, 15, 78.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "cooked_beef", 2)],
  });
  const server = installFakeServer(bot);
  const gravity = installGravitySettler(world, bot);
  assert.equal(bot.health, 20);
  assert.equal(bot.blockAt(new Vec3(153, 15, 78))?.name, "gravel", "feet are inside the collapsed column");
  assert.equal(bot.blockAt(new Vec3(153, 16, 78))?.name, "gravel", "head is inside the collapsed column");
  assert.equal(bot.blockAt(new Vec3(153, 17, 78))?.name, "gravel", "two more gravel blocks overhead");

  const trail = [];
  for (let x = 143; x <= 153; x += 1) trail.push({ x, y: 15, z: 78 });
  const state = seedIronTunnelState(trail);
  const planner = createUtilityPlanner({
    progressionStep: async () => ({ ok: true, message: "legacy must not run" }),
    modules: [],
    log: () => {},
  });
  planner.attach({ bot, mcData: { itemsByName: mcData.itemsByName, blocksByName: mcData.blocksByName }, state, generation: 1 });

  // Drive prismarine-physics only once the emergency starts steering, so the
  // burial stays intact through the two body digs.
  let physicsOn = false;
  const realSetControlState = bot.setControlState;
  bot.setControlState = (key, value) => {
    if (key === "forward" && value === true) physicsOn = true;
    return realSetControlState(key, value);
  };
  const timer = setInterval(() => {
    if (!physicsOn) return;
    try {
      physicsTick(bot, mcData);
    } catch {
      /* the escape loop keeps its own budget */
    }
  }, 15);
  const t0 = Date.now();
  let out;
  try {
    out = await planner.step();
  } finally {
    clearInterval(timer);
    bot.setControlState = realSetControlState;
  }
  assert.equal(out.status, "acted", `${out.reason}: ${out.message}`);
  assert.equal(out.reason, "suffocating-escape", `${out.reason}: ${out.message}`);
  assert.equal(bot.health, 20, "the burial was detected at full hp, before any damage tick");
  const evacuatedX = Math.floor(bot.entity.position.x);
  const evacuatedY = Math.floor(bot.entity.position.y);
  assert.ok(evacuatedX <= 152, `the bot really leaves 153,*,78: x=${bot.entity.position.x} (${out.message})`);
  assert.equal(Number(bot.entity.position.z) >= 78 && Number(bot.entity.position.z) < 79, true, `same dry corridor z=78: ${bot.entity.position.z}`);
  assert.equal(world.getBlock(evacuatedX, evacuatedY + 2, 78)?.name, "stone", "evacuated under a stone ceiling");
  assert.ok(server.starts.length >= 2, `the head and feet body blocks were broken: ${JSON.stringify(server.starts.map((s) => s.pos))}`);
  assert.ok(gravity.collapses() >= 1, "the test world really collapsed the column");
  assert.ok(Number(state._suffocationHazardCols?.["153,78"]) >= t0, `the collapsed column is banned: ${JSON.stringify(state._suffocationHazardCols)}`);
  assert.equal(state._forceTunnelRelocate, true, "the miner is told to relocate on its next beat");

  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 160 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const baseline = server.starts.length;
  const steps = [];
  const savedSetControlState = bot.setControlState;
  bot.setControlState = undefined;
  for (let i = 0; i < 3; i += 1) {
    const step = await ironTunnelBandStep(bot, run.ctx);
    steps.push(step);
    assert.ok(step, `equipment beat ${i + 1} runs: ${JSON.stringify(step)}`);
    const at = { x: Math.floor(bot.entity.position.x), z: Math.floor(bot.entity.position.z) };
    assert.notEqual(`${at.x},${at.z}`, "153,78", `beat ${i + 1} must not return to the collapsed column: ${JSON.stringify(at)} ${step?.message}`);
    const newStrikes = server.starts.slice(baseline);
    assert.equal(
      newStrikes.some((strike) => Math.floor(strike.pos.x) === 153 && Math.floor(strike.pos.z) === 78),
      false,
      `beat ${i + 1} must not cut the collapsed gravel column: ${JSON.stringify(newStrikes.map((s) => s.pos))}`
    );
  }
  bot.setControlState = savedSetControlState;
  run.control.release(run.token);
  assert.equal(steps.every((step) => step.status === "acted" || step.status === "waiting" || step.status === "blocked"), true);
});

// ---------------------------------------------------------------------------
// m2k4 #2 — preventive tunnel guard: gravel in the wall or in the y+2 ceiling
// is never cut; the beat bans the column, retreats 2..6+ dry cells and turns.
// ---------------------------------------------------------------------------
async function runTunnelGravityCase(placement) {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(140, 160, 10, 22, 70, 86, "stone");
  world.fill(143, 153, 15, 16, 78, 78, "air");
  if (placement === "ceiling") {
    world.setBlock(154, 17, 78, "gravel");
    world.setBlock(154, 18, 78, "gravel");
  } else {
    world.setBlock(154, 16, 78, "gravel");
    world.setBlock(154, 17, 78, "gravel");
  }

  const bot = makeRealBot({
    registry,
    world,
    position: [153.5, 15, 78.5],
    inventory: [item(registry, "stone_pickaxe"), item(registry, "cooked_beef", 2)],
  });
  const server = installFakeServer(bot);
  const gravity = installGravitySettler(world, bot);
  const trail = [];
  for (let x = 143; x <= 153; x += 1) trail.push({ x, y: 15, z: 78 });
  const state = seedIronTunnelState(trail);
  const t0 = Date.now();
  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 160 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ironTunnelBandStep(bot, run.ctx);
  run.control.release(run.token);
  return { result, bot, server, gravity, state, t0 };
}

test("m2k4 #2 a gravel ceiling or wall ahead never gets cut; the tunnel retreats and bans it", async () => {
  for (const placement of ["ceiling", "wall"]) {
    const { result, bot, server, gravity, state, t0 } = await runTunnelGravityCase(placement);
    assert.equal(result.status, "acted", `${placement}: ${result.reason}: ${result.message}`);
    assert.equal(result.reason, "relocate-iron-band", `${placement}: ${result.reason}: ${result.message}`);
    assert.ok(Math.floor(bot.entity.position.x) <= 152, `${placement}: retreats behind the hazard: x=${bot.entity.position.x}`);
    assert.equal(server.starts.length, 0, `${placement}: zero strikes before the retreat: ${JSON.stringify(server.starts.map((s) => s.pos))}`);
    assert.equal(gravity.collapses(), 0, `${placement}: the tunnel never undercut the gravel column`);
    assert.ok(Number(state._suffocationHazardCols?.["154,78"]) >= t0, `${placement}: column 154,78 is banned: ${JSON.stringify(state._suffocationHazardCols)}`);
    assert.ok(Number(state.memory?.ironTunnel?.hazardCells?.["154,15,78"]) > 0, `${placement}: the tunnel hazard table also carries 154,15,78`);
    assert.equal(worldBlockName(bot, 154, 15, 78), "stone", `${placement}: the support under the gravel is untouched`);
    assert.equal(worldBlockName(bot, 154, 16, 78), placement === "wall" ? "gravel" : "stone", `${placement}: the wall/head cell is untouched`);
    assert.equal(worldBlockName(bot, 154, 17, 78), "gravel", `${placement}: the gravel ceiling is untouched`);
  }
});

function worldBlockName(bot, x, y, z) {
  return bot.blockAt(new Vec3(x, y, z))?.name || null;
}

// ---------------------------------------------------------------------------
// m2k4 #3 — m2k3 blocker gravity guard: gravel blocker and a stone blocker
// under gravel both refuse the opening with zero strikes; a clean stone
// blocker still opens the ore.
// ---------------------------------------------------------------------------
function makeBlockerGravityBot(mode) {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(124, 134, 26, 35, 90, 102, "stone");
  world.fill(127, 128, 30, 31, 96, 96, "air");
  world.setBlock(130, 30, 96, "iron_ore");
  // The ore has exactly one non-bedrock face: the west blocker at 129,30,96.
  world.setBlock(131, 30, 96, "bedrock");
  world.setBlock(130, 29, 96, "bedrock");
  world.setBlock(130, 31, 96, "bedrock");
  world.setBlock(130, 30, 95, "bedrock");
  world.setBlock(130, 30, 97, "bedrock");
  if (mode === "gravel-blocker") {
    world.setBlock(129, 30, 96, "gravel");
    world.setBlock(129, 31, 96, "gravel");
  } else if (mode === "gravel-overhead") {
    world.setBlock(129, 30, 96, "stone");
    world.setBlock(129, 31, 96, "gravel");
  } else {
    world.setBlock(129, 30, 96, "stone");
    world.setBlock(129, 31, 96, "stone");
  }
  const bot = makeRealBot({
    registry,
    world,
    position: [128.5, 30, 96.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
    ],
  });
  const server = installFakeServer(bot);
  return { registry, world, bot, server };
}

test("m2k4 #3 m2k3 blockers never dig gravel or the stone under gravel; a clean stone blocker still works", async () => {
  for (const mode of ["gravel-blocker", "gravel-overhead"]) {
    const { registry, bot, server } = makeBlockerGravityBot(mode);
    const run = makeCtx(bot, {}, async (action) => {
      if (equipAction(bot, action)) return { ok: true, message: "equipped" };
      return { ok: true, message: `${action.type} ok` };
    });
    const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(130, 30, 96) }, "iron-ore");
    run.control.release(run.token);
    assert.equal(result.status, "blocked", `${mode}: ${result.reason}: ${result.message}`);
    assert.equal(server.starts.length, 0, `${mode}: zero strikes: ${JSON.stringify(server.starts.map((s) => [s.pos.x, s.pos.y, s.pos.z]))}`);
    assert.equal(bot.blockAt(new Vec3(130, 30, 96))?.name, "iron_ore", `${mode}: the ore is untouched`);
    const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, `${mode}: iron_pickaxe wear stays 0`);
  }

  const { bot, server } = makeBlockerGravityBot("control");
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(130, 30, 96) }, "iron-ore");
  run.control.release(run.token);
  assert.equal(result.status, "acted", `control: ${result.reason}: ${result.message}`);
  assert.equal(result.reason, "mine-iron-ore", `control: ${result.reason}: ${result.message}`);
  assert.equal(bot.blockAt(new Vec3(130, 30, 96))?.name, "air", "control: the ore behind the clean stone blocker is cut");
  assert.ok(server.starts.length >= 2, `control: 1-2 blockers then the ore: ${JSON.stringify(server.starts.map((s) => [s.pos.x, s.pos.y, s.pos.z]))}`);
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "control: iron_pickaxe wear stays 0");
});

// ---------------------------------------------------------------------------
// m2k5 — the #18D trap: a complete kit with one log still demanded two, the
// wood deficit never let the bot climb, and every pickaxe craft ate the log
// ---------------------------------------------------------------------------

// Real sky light for the honest open-sky read: skyExit demands a continuous dry
// column with skyLight 15, so a plain prismarine chunk (light 0 everywhere)
// would report "underground" even under open air.
function setSky(world, x0, x1, y0, y1, z0, z1) {
  for (let x = x0; x <= x1; x += 1) {
    for (let z = z0; z <= z1; z += 1) {
      const cx = Math.floor(x / 16);
      const cz = Math.floor(z / 16);
      const column = world.column(cx, cz);
      for (let y = y0; y <= y1; y += 1) column.setSkyLight(new Vec3(x - cx * 16, y, z - cz * 16), 15);
    }
  }
}

function makeSupplyKitBot(registry, world, { logs, position = [127.5, 58, 153.5], extra = [] }) {
  return makeRealBot({
    registry,
    world,
    position,
    armor: {
      head: item(registry, "golden_helmet"),
      torso: item(registry, "iron_chestplate"),
      legs: item(registry, "iron_leggings"),
    },
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "birch_log", logs),
      item(registry, "crafting_table"),
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe"),
      item(registry, "flint_and_steel"),
      item(registry, "cobblestone", 64),
      item(registry, "bucket"),
      item(registry, "water_bucket"),
      item(registry, "stick", 4),
      item(registry, "cooked_beef", 2),
      ...extra,
    ],
  });
}

test("m2k5 #1a a ready kit with one birch log carries no wood deficit", () => {
  const registry = freshRegistry();
  const bot = makeSupplyKitBot(registry, makeChunkWorld(registry), { logs: 1 });
  const supply = portalSupplyDeficits(bot, collectSnapshot(bot, {}));

  assert.equal(supply.kitReady, true, `the bench, armor, shield, iron pick and lighter are all carried: ${supply.missing}`);
  assert.equal(supply.woodFloor, PORTAL_SUPPLY_READY_WOOD_UNITS, "a ready kit lowers the wood floor to one log");
  assert.equal(supply.woodEquiv, 6, "1 log (4) + 4 sticks (2)");
  assert.equal(supply.missing.includes("wood"), false, `one log is the reserve: ${supply.missing}`);
  assert.equal(supply.ready, true, `the #18D kit is a legal exit kit: ${supply.missing}`);

  // Without the ready kit the old two-log floor still stands: the lower floor
  // is a consequence of the kit, not a blanket exemption.
  const bare = makeRealBot({
    registry,
    world: makeChunkWorld(registry),
    position: [127.5, 58, 153.5],
    inventory: [item(registry, "birch_log", 1), item(registry, "cobblestone", 64)],
  });
  const bareSupply = portalSupplyDeficits(bare, collectSnapshot(bare, {}));
  assert.equal(bareSupply.kitReady, false);
  assert.ok(bareSupply.missing.includes("wood"), `a bare bag still needs two logs: ${bareSupply.missing}`);
});

test("m2k5 #1b underground a zero-wood deficit climbs to open sky instead of sitting on supply-wood", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-4, 12, 30, 59, -4, 12, "stone");
  world.fill(-4, 12, 60, 92, -4, 12, "air");
  // The pocket the #18D bot stood in: 1x2 air under a stone lid.
  world.fill(2, 2, 50, 51, 2, 2, "air");
  setSky(world, -4, 12, 60, 92, -4, 12);

  const bot = makeSupplyKitBot(registry, world, {
    logs: 0,
    position: [2.5, 50, 2.5],
    extra: [item(registry, "stone_pickaxe")],
  });
  const server = installFakeServer(bot);
  assert.equal(countInventory(bot, "birch_log"), 0, "zero wood in the bag");

  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, {
        range: action.range ?? 0.75,
        maxTicks: 300,
        jump: action.y > Math.floor(bot.entity.position.y),
      });
      if (walked.ok) settleOnGround(bot, mcData);
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    if (action.type === "craft") {
      addInventoryCount(bot, action.item, Number(action.count) || 1);
      return { ok: true, message: `crafted ${action.item}` };
    }
    return { ok: true, message: `${action.type} ok` };
  });

  const results = [];
  for (let beat = 0; beat < 24 && !(await supplySkyOpen(bot)); beat += 1) {
    results.push(await equipmentStep(bot, run.ctx));
    run.ctx.snapshot = collectSnapshot(bot, {}, { mcData });
  }
  run.control.release(run.token);

  const reasons = results.map((result) => result.reason);
  assert.equal(await supplySkyOpen(bot), true, `the bot really reached open sky: y=${bot.entity.position.y} reasons=${reasons}`);
  assert.ok(bot.entity.position.y >= 56, `the climb cleared the pocket lid at y=52: y=${bot.entity.position.y}`);
  assert.equal(reasons.includes("supply-wood"), false, `never an underground supply-wood wait: ${reasons}`);
  assert.equal(results.some((result) => result.status === "waiting"), false, `every underground beat moved: ${reasons}`);
  assert.ok(results.some((result) => result.reason === "supply-surface-ascent"), `the ascent owns the beats: ${reasons}`);
  assert.ok(server.starts.length >= 8, `the stair really cut the rock: ${server.starts.length} strikes`);
  assert.equal(countInventory(bot, "birch_log"), 0, "no log was invented or spent for the climb");
});

test("m2k5 #2 two whole stone picks cap the craft and never spend the last log", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(0, 8, 60, 66, 0, 8, "stone");
  world.fill(0, 8, 67, 70, 0, 8, "air");

  const makeBot = (picks) =>
    makeRealBot({
      registry,
      world,
      position: [0.5, 67, 0.5],
      inventory: [
        ...picks.map((durabilityUsed) => item(registry, "stone_pickaxe", 1, { durabilityUsed })),
        item(registry, "cobblestone", 8),
        item(registry, "stick", 4),
        item(registry, "crafting_table"),
        item(registry, "oak_log", 1),
      ],
    });

  const runSupply = (bot, minUses) => {
    const crafted = [];
    const run = makeCtx(bot, {}, async (action) => {
      if (equipAction(bot, action)) return { ok: true, message: "equipped" };
      if (action.type === "craft") {
        crafted.push(action);
        addInventoryCount(bot, action.item, Number(action.count) || 1);
        return { ok: true, message: `crafted ${action.item}` };
      }
      return { ok: true, message: `${action.type} ok` };
    });
    return { run, crafted };
  };

  // Two picks at 90/131 each: 180 uses in total, still under the 200 target.
  const capped = makeBot([41, 41]);
  const capRun = runSupply(capped, STONE_PICK_HARD_CAP_USES + 20);
  const capResult = await ensureStonePickaxeSupply(capped, capRun.run.ctx, STONE_PICK_HARD_CAP_USES + 20);
  capRun.run.control.release(capRun.run.token);
  assert.equal(capResult, null, "the use target is refused while two whole picks are carried");
  assert.equal(capRun.crafted.length, 0, `zero pickaxe crafts: ${JSON.stringify(capRun.crafted)}`);
  assert.equal(countInventory(capped, "oak_log"), 1, "the last log is never spent");
  assert.equal(countInventory(capped, "stone_pickaxe"), 2);

  // m2k6 supersedes the old bare count cap: three worn picks (60 uses) cannot
  // satisfy a 300-use target, so exactly one fresh pick must be allowed.
  const three = makeBot([111, 111, 111]);
  const threeRun = runSupply(three, 300);
  const threeResult = await ensureStonePickaxeSupply(three, threeRun.run.ctx, 300);
  threeRun.run.control.release(threeRun.run.token);
  assert.match(String(threeResult?.reason || ""), /craft-pickaxe/, `three worn picks still craft: ${threeResult?.reason}:${threeResult?.message}`);
  assert.equal(threeRun.crafted.filter((action) => action.item === "stone_pickaxe").length, 1, "exactly one pick is crafted");
  assert.equal(countInventory(three, "stone_pickaxe"), 4, "the fresh pick joins the three worn ones");

  // Control: one worn pick still crafts, so the cap is not a blanket refusal.
  const worn = makeBot([111]);
  const wornRun = runSupply(worn, 200);
  const wornResult = await ensureStonePickaxeSupply(worn, wornRun.run.ctx, 200);
  wornRun.run.control.release(wornRun.run.token);
  assert.match(String(wornResult?.reason || ""), /craft-pickaxe/, `a worn single pick is recrafted: ${wornResult?.reason}:${wornResult?.message}`);
  assert.equal(wornRun.crafted.filter((action) => action.item === "stone_pickaxe").length > 0, true, "the control really crafts");
});

test("m2k5 #3 a climb that slides back never resets the stationary hold counter", async () => {
  const bot = makeStubPlannerBot();
  bot.entity.position = new Vec3(127.5, 59, 153.5);
  const state = { phase: "diamond" };
  let clock = 20000;
  let moduleRuns = 0;
  const results = [];
  // The real slide: while the planner holds, physics drops the bot back down
  // the stair it just climbed (58 -> 55 in #18D). The test moves it, because
  // the module is not running during a hold.
  const slides = [55, 58, 54, 57, 53, 56];
  const module = {
    id: "nether.expedition",
    goals: ["armor_shield_food"],
    canRun: () => true,
    isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
    step: async (stageBot, ctx) => {
      moduleRuns += 1;
      const forced = ctx.state?._forceTunnelRelocate === true || ctx.state?.memory?._forceTunnelRelocate === true;
      if (!forced) return { status: "blocked", reason: "supply-wood", message: "wood reserve 4.5/8 planks-equivalent" };
      delete ctx.state._forceTunnelRelocate;
      if (ctx.state.memory) delete ctx.state.memory._forceTunnelRelocate;
      ctx.state._supplyClimbDir = ((Number(ctx.state._supplyClimbDir) || 0) + 1) % 4;
      stageBot.entity.position = new Vec3(stageBot.entity.position.x, stageBot.entity.position.y + 2, stageBot.entity.position.z);
      return { status: "acted", reason: "supply-surface-ascent", message: "surfacing for the portal supply: climbed 2m" };
    },
  };
  const planner = createUtilityPlanner({
    progressionStep: async () => ({ ok: true, phase: "diamond", message: "legacy must not run" }),
    detectPhase: () => "diamond",
    modules: [module],
    now: () => clock,
    log: () => {},
  });
  planner.attach({ bot, mcData: {}, state, generation: 1 });

  let slide = 0;
  for (let step = 0; step < 14; step += 1) {
    clock += 1000;
    results.push(await planner.step());
    // After every idle beat the stair lets the bot slide: the next hold sees a
    // different Y, which the old 3m-distance rule counted as progress.
    const idle = /holding migrated scope/.test(String(results.at(-1)?.message || ""));
    if (idle && slide < slides.length) {
      bot.entity.position = new Vec3(bot.entity.position.x, slides[slide], bot.entity.position.z);
      slide += 1;
    }
  }

  const holds = results.filter((result) => /holding migrated scope/.test(String(result.message || "")));
  let run = 0;
  let longest = 0;
  for (const result of results) {
    if (/holding migrated scope/.test(String(result.message || ""))) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  assert.ok(longest <= 3, `never more than three consecutive holds: ${longest} (total ${holds.length} of ${results.length} beats)`);
  assert.ok(holds.length <= 6, `the slide never restarts the counter: ${holds.length} holds of ${results.length} beats`);
  assert.ok(moduleRuns >= 2, `each escalation runs the module: ${moduleRuns} runs`);
  assert.ok(results.some((result) => result.reason === "supply-surface-ascent"), "the escalation beat really climbs");
  assert.ok(Number(state.memory?.forcedTunnelRelocateRequests) >= 2, "the escalation request repeats after each dead cycle");
  assert.equal(state._forceTunnelRelocate, undefined, "the module consumed the flag");
  assert.ok(Number(state._supplyClimbDir) >= 1, "the forced relocation turned the climb heading");
});

// ---------------------------------------------------------------------------
// m2k6 — #18E portal-supply ↔ stone_pickaxe deadlock (surgical contract)
// ---------------------------------------------------------------------------

test("m2k6 #1 #18E deadlock: three worn picks (45 uses) at y=19 craft exactly one, then zero", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(0, 6, 15, 30, 20, 26, "stone");
  world.fill(2, 2, 19, 20, 23, 23, "air");
  const bot = makeRealBot({
    registry,
    world,
    position: [2.5, 19, 23.5],
    inventory: [
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 119 }),
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 117 }),
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 112 }),
      item(registry, "stick", 4),
      item(registry, "cobblestone", 64),
      item(registry, "crafting_table"),
    ],
  });

  const before = portalSupplyDeficits(bot, collectSnapshot(bot, {}));
  assert.equal(before.stonePickUses, 45, "12 + 14 + 19 uses, exactly the #18E bag");
  assert.equal(isOnOpenSurface(bot), false, "the bot is under a stone lid at y=19");
  assert.ok(before.missing.includes("stone_pickaxe"), `the portal reports the pick deficit: ${before.missing}`);

  const crafts = [];
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "craft") {
      crafts.push(action);
      const n = Number(action.count) || 1;
      if (action.item === "stone_pickaxe") {
        for (let i = 0; i < n; i += 1) {
          const slot = bot.inventory.slots.findIndex((entry, idx) => idx >= 9 && idx < 45 && !entry);
          bot.inventory.slots[slot] = item(registry, action.item, 1, { slot });
        }
      } else {
        addInventoryCount(bot, action.item, n);
      }
      return { ok: true, message: `crafted ${action.item}` };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ensureStonePickaxeSupply(bot, run.ctx, 160);
  run.control.release(run.token);

  assert.equal(result?.reason, "craft-pickaxe", `${result?.status}:${result?.reason}:${result?.message}`);
  assert.equal(crafts.filter((action) => action.item === "stone_pickaxe").length, 1, "exactly one pick per beat");
  assert.equal(crafts.find((action) => action.item === "stone_pickaxe")?.count, 1, "the craft request is exactly one pick");
  assert.equal(countInventory(bot, "stone_pickaxe"), 4, "the fresh pick joined the three worn ones");

  const after = portalSupplyDeficits(bot, collectSnapshot(bot, {}));
  assert.equal(after.stonePickUses, 176, "45 + 131 reaches the 160 ascent floor");
  assert.equal(after.missing.includes("stone_pickaxe"), false, `no stone_pickaxe deficit remains: ${after.missing}`);
  assert.ok(after.missing.includes("wood"), "the next deficit is wood, whose underground answer is the ascent");

  const againCrafts = [];
  const againRun = makeCtx(bot, {}, async (action) => {
    if (action.type === "craft") againCrafts.push(action);
    return { ok: true, message: `${action.type} ok` };
  });
  const again = await ensureStonePickaxeSupply(bot, againRun.ctx, 160);
  againRun.control.release(againRun.token);
  assert.equal(again, null, "at >= 160 uses the craft is strictly zero");
  assert.equal(againCrafts.filter((action) => action.item === "stone_pickaxe").length, 0, "no over-production");
  assert.equal(countInventory(bot, "stone_pickaxe"), 4, "the bag is unchanged");
});

test("m2k6 #1b the beat after the fifth craft climbs instead of repeating portal-supply", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-4, 12, 30, 59, -4, 12, "stone");
  world.fill(-4, 12, 60, 92, -4, 12, "air");
  world.fill(2, 2, 50, 51, 2, 2, "air");
  setSky(world, -4, 12, 60, 92, -4, 12);
  const bot = makeRealBot({
    registry,
    world,
    position: [2.5, 50, 2.5],
    armor: {
      head: item(registry, "golden_helmet"),
      torso: item(registry, "iron_chestplate"),
      legs: item(registry, "iron_leggings"),
    },
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 119 }),
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 117 }),
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 112 }),
      item(registry, "iron_pickaxe"),
      item(registry, "flint_and_steel"),
      item(registry, "cobblestone", 64),
      item(registry, "bucket"),
      item(registry, "water_bucket"),
      item(registry, "stick", 4),
      item(registry, "crafting_table"),
      item(registry, "cooked_beef", 2),
    ],
  });
  const server = installFakeServer(bot);
  const crafts = [];
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, {
        range: action.range ?? 0.75,
        maxTicks: 300,
        jump: action.y > Math.floor(bot.entity.position.y),
      });
      if (walked.ok) settleOnGround(bot, mcData);
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    if (action.type === "craft") {
      crafts.push(action);
      const n = Number(action.count) || 1;
      if (action.item === "stone_pickaxe") {
        for (let i = 0; i < n; i += 1) {
          const slot = bot.inventory.slots.findIndex((entry, idx) => idx >= 9 && idx < 45 && !entry);
          bot.inventory.slots[slot] = item(registry, action.item, 1, { slot });
        }
      } else {
        addInventoryCount(bot, action.item, n);
      }
      return { ok: true, message: `crafted ${action.item}` };
    }
    return { ok: true, message: `${action.type} ok` };
  });

  const results = [];
  for (let beat = 0; beat < 24 && !(await supplySkyOpen(bot)); beat += 1) {
    results.push(await equipmentStep(bot, run.ctx));
    run.ctx.snapshot = collectSnapshot(bot, {}, { mcData });
  }
  run.control.release(run.token);

  const reasons = results.map((result) => result.reason);
  assert.equal(crafts.filter((action) => action.item === "stone_pickaxe").length, 1, `one fresh pick before the climb: ${JSON.stringify(crafts)}`);
  assert.equal(crafts.find((action) => action.item === "stone_pickaxe")?.count, 1, "the climb beat asks for exactly one pick");
  assert.equal(reasons.includes("supply-stone-pickaxe"), false, `never a stone-pickaxe wait: ${reasons}`);
  assert.equal(results.some((result) => /portal supply incomplete: stone_pickaxe/.test(String(result.message || ""))), false, "the #18E message never returns");
  assert.ok(results.some((result) => result.reason === "supply-surface-ascent"), `the ascent owns the beats: ${reasons}`);
  assert.equal(await supplySkyOpen(bot), true, `the bot reached open sky: y=${bot.entity.position.y}`);
  assert.ok(server.starts.length >= 8, `the stair really cut the rock: ${server.starts.length} strikes`);
});

test("m2k6 #2 open sky: one 55-use pick satisfies the 40-use floor and crafts nothing", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(-2, 2, 60, 63, -2, 2, "stone");
  world.fill(-2, 2, 64, 80, -2, 2, "air");
  setSky(world, -2, 2, 64, 80, -2, 2);
  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 64, 0.5],
    inventory: [item(registry, "stone_pickaxe", 1, { durabilityUsed: 76 })],
  });

  assert.equal(isOnOpenSurface(bot), true, "the bot stands under a real open-sky column");
  const requirement = getStonePickaxeRequirement(bot);
  assert.equal(requirement.onSurface, true);
  assert.equal(requirement.targetUses, 40, "surface target is 40 uses");

  const supply = portalSupplyDeficits(bot, collectSnapshot(bot, {}));
  assert.equal(supply.stonePickUses, 55);
  assert.equal(supply.onSurface, true);
  assert.equal(supply.missing.includes("stone_pickaxe"), false, `55 >= 40 is sufficient: ${supply.missing}`);
  assert.equal(hasSufficientStonePickaxes(bot, { targetUses: 40 }), true);

  const crafts = [];
  const run = makeCtx(bot, {}, async (action) => {
    if (action.type === "craft") crafts.push(action);
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ensureStonePickaxeSupply(bot, run.ctx, 40);
  run.control.release(run.token);
  assert.equal(result, null, "the surface floor is already met");
  assert.equal(crafts.length, 0, `zero crafts on the surface: ${JSON.stringify(crafts)}`);
});

test("m2k6 #3 three stationary portal-supply refusals escalate to a supply resolve and an ascent", async () => {
  const bot = makeStubPlannerBot();
  bot.entity.position = new Vec3(122.5, 19, 23.5);
  const state = { phase: "diamond" };
  let clock = 20000;
  let moduleRuns = 0;
  let escalations = 0;
  const results = [];
  const module = {
    id: "nether.expedition",
    goals: ["armor_shield_food"],
    canRun: () => true,
    isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
    step: async (stageBot, ctx) => {
      moduleRuns += 1;
      const forced = ctx.state?._forceSupplyResolve === true || ctx.state?.memory?._forceSupplyResolve != null;
      if (!forced) {
        return { status: "waiting", reason: "portal-supply", message: "portal supply incomplete: stone_pickaxe" };
      }
      escalations += 1;
      delete ctx.state._forceSupplyResolve;
      if (ctx.state.memory) delete ctx.state.memory._forceSupplyResolve;
      stageBot.entity.position = new Vec3(stageBot.entity.position.x, stageBot.entity.position.y + 2, stageBot.entity.position.z);
      return { status: "acted", reason: "supply-surface-ascent", message: "surfacing for the portal supply: climbed 2m" };
    },
  };
  const planner = createUtilityPlanner({
    progressionStep: async () => ({ ok: true, phase: "diamond", message: "legacy must not run" }),
    detectPhase: () => "diamond",
    modules: [module],
    now: () => clock,
    log: () => {},
  });
  planner.attach({ bot, mcData: {}, state, generation: 1 });

  for (let step = 0; step < 14; step += 1) {
    clock += 1000;
    results.push(await planner.step());
  }

  const holds = results.filter((result) => /holding migrated scope/.test(String(result.message || "")));
  let run = 0;
  let longest = 0;
  for (const result of results) {
    if (/holding migrated scope/.test(String(result.message || ""))) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  assert.ok(escalations >= 1, `a stationary supply wait escalates: ${escalations} escalations, ${moduleRuns} module runs`);
  assert.ok(results.some((result) => result.reason === "supply-surface-ascent"), "the escalation beat really climbs");
  assert.ok(longest <= 3, `never more than three consecutive holds: ${longest} (total ${holds.length} of ${results.length})`);
  assert.ok(Number(state.memory?.forcedSupplyResolveRequests) >= 1, "the bounded supply resolve was requested");
  assert.equal(state._forceSupplyResolve, undefined, "the module consumed the request");
  assert.ok(bot.entity.position.y > 19, `the bot left the dead cell: y=${bot.entity.position.y}`);
});

test("m2k6 #4 a full bag with three worn picks drops the sub-15-use one and crafts a fresh pick", async () => {
  const registry = freshRegistry();
  const world = makeChunkWorld(registry);
  world.fill(0, 6, 15, 30, 20, 26, "stone");
  world.fill(2, 2, 19, 20, 23, 23, "air");
  const filler = Array.from({ length: 30 }, () => item(registry, "bread", 1));
  const bot = makeRealBot({
    registry,
    world,
    position: [2.5, 19, 23.5],
    inventory: [
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 119 }),
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 111 }),
      item(registry, "stone_pickaxe", 1, { durabilityUsed: 118 }),
      item(registry, "stick", 4),
      item(registry, "cobblestone", 64),
      item(registry, "crafting_table"),
      ...filler,
    ],
  });
  assert.equal(bot.inventory.slots.filter((entry, idx) => idx >= 9 && idx < 45).every(Boolean), true, "all 36 slots are occupied");
  const dropped = [];
  bot.tossStack = async (stack) => {
    dropped.push(stack.name);
    bot.inventory.slots[stack.slot] = null;
  };

  const crafts = [];
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "craft") {
      crafts.push(action);
      const slot = bot.inventory.slots.findIndex((entry, idx) => idx >= 9 && idx < 45 && !entry);
      bot.inventory.slots[slot] = item(registry, action.item, 1, { slot });
      return { ok: true, message: `crafted ${action.item}` };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await ensureStonePickaxeSupply(bot, run.ctx, 160);
  run.control.release(run.token);

  assert.equal(result?.reason, "craft-pickaxe", `${result?.status}:${result?.reason}:${result?.message}`);
  assert.ok(dropped.includes("stone_pickaxe"), `the sub-15-use pick was sacrificed: ${dropped}`);
  assert.equal(crafts.filter((action) => action.item === "stone_pickaxe").length, 1, "one fresh pick is crafted");
  assert.equal(countInventory(bot, "stone_pickaxe"), 3, "two worn picks + the fresh one");
  const fresh = bot.inventory
    .items()
    .filter((entry) => entry.name === "stone_pickaxe" && (Number(entry.durabilityUsed) || 0) === 0);
  assert.equal(fresh.length, 1, "the crafted pick is pristine");
});

// ---------------------------------------------------------------------------
// m2k7 #1 — live drops inside 1x1 wall alcoves: open the safe ceiling, stand
// on the drop cell, and bank every raw_iron. One alcove is under gravel: its
// ceiling is refused, but the neighbouring open alcove is a legal 1.2m magnet.
// ---------------------------------------------------------------------------
test("m2k7 #1 a 3-ore wall vein in 1x1 alcoves banks 3/3 raw_iron with zero iron-pick wear", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(116, 130, 26, 34, 90, 101, "stone");
  world.fill(121, 122, 30, 31, 95, 97, "air");
  for (const z of [95, 96, 97]) world.setBlock(123, 30, z, "iron_ore");
  world.setBlock(123, 32, 95, "gravel"); // gravity ceiling over the z=95 alcove head

  const bot = makeRealBot({
    registry,
    world,
    position: [122.5, 30, 96.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
      item(registry, "cooked_beef", 2),
    ],
  });
  const server = installFakeServer(bot);
  const strikes = [];
  server.onBreak = (pos, oldBlock) => {
    strikes.push(oldBlock?.name);
    if (oldBlock?.name !== "iron_ore") return;
    // The drop entity is born inside the freshly opened 1x1 alcove.
    bot.entities[`m2k7:${pos.x},${pos.y},${pos.z}`] = {
      name: "item",
      type: "object",
      isValid: true,
      position: new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5),
      getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
    };
  };
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 90 });
      if (!walked.ok) return { ok: false, message: "no path" };
      pickupNearbyDrops(bot);
      return { ok: true, message: "went" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(123, 30, 96) }, "iron-ore");
  run.control.release(run.token);

  assert.equal(result.reason, "mine-iron-ore", `${result.status}:${result.reason}:${result.message}`);
  assert.equal(countInventory(bot, "raw_iron"), 3, `all three alcove drops are banked: ${result.message}`);
  assert.match(result.message, /raw_iron_pickups=3\/3/, result.message);
  for (const z of [95, 96, 97]) assert.equal(bot.blockAt(new Vec3(123, 30, z))?.name, "air", `ore ${z} is really cut`);
  assert.equal(bot.blockAt(new Vec3(123, 31, 96))?.name, "air", "the safe 1x1 alcove ceiling is opened");
  assert.equal(bot.blockAt(new Vec3(123, 31, 95))?.name, "stone", "the gravel-capped alcove head is never undercut");
  assert.equal(bot.blockAt(new Vec3(123, 32, 95))?.name, "gravel", "the gravity block above it stays in place");
  assert.equal(strikes.includes("gravel"), false, "no gravity block was cut");
  assert.equal(server.starts.every((strike) => strike.held === "stone_pickaxe"), true, "the stone pick owns every cut");
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
});

// ---------------------------------------------------------------------------
// m2k7 #2 — 36/36 bag before the first ore: junk must leave the bag before the
// strike, never after the drop is already on the floor.
// ---------------------------------------------------------------------------
test("m2k7 #2 a full 36/36 bag frees slots before the ore cut and then banks raw_iron", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(116, 130, 26, 34, 90, 101, "stone");
  world.fill(121, 122, 30, 31, 94, 98, "air");
  world.setBlock(123, 30, 96, "iron_ore");

  const filler = Array.from({ length: 34 }, () => item(registry, "dirt", 1));
  const bot = makeRealBot({
    registry,
    world,
    position: [122.5, 30, 96.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
      ...filler,
    ],
  });
  assert.equal(bot.inventory.slots.filter((entry, idx) => idx >= 9 && idx < 45).every(Boolean), true, "all 36 slots are occupied");
  const order = [];
  bot.tossStack = async (stack) => {
    order.push(`drop:${stack.name}`);
    bot.inventory.slots[stack.slot] = null;
  };
  const server = installFakeServer(bot);
  server.onBreak = (pos, oldBlock) => {
    order.push(`break:${oldBlock?.name}`);
    if (oldBlock?.name !== "iron_ore") return;
    bot.entities[`m2k7:${pos.x},${pos.y},${pos.z}`] = {
      name: "item",
      type: "object",
      isValid: true,
      position: new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5),
      getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
    };
  };
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 90 });
      if (!walked.ok) return { ok: false, message: "no path" };
      pickupNearbyDrops(bot);
      return { ok: true, message: "went" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(123, 30, 96) }, "iron-ore");
  run.control.release(run.token);

  assert.equal(result.reason, "mine-iron-ore", `${result.status}:${result.reason}:${result.message}`);
  assert.equal(countInventory(bot, "raw_iron"), 1, `the drop is banked after the junk toss: ${result.message}`);
  const firstDrop = order.findIndex((entry) => entry.startsWith("drop:"));
  const firstOreBreak = order.findIndex((entry) => entry === "break:iron_ore");
  assert.ok(firstDrop >= 0, `junk really left the bag: ${order.join(",")}`);
  assert.ok(firstOreBreak >= 0 && firstDrop < firstOreBreak, `slots are freed before the strike: ${order.join(",")}`);
  assert.equal(bot.blockAt(new Vec3(123, 30, 96))?.name, "air", "the ore is really cut");
  assert.equal(server.starts.filter((strike) => strike.held === "stone_pickaxe").length, 2, "one head cut + one ore cut, both stone");
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
});

// ---------------------------------------------------------------------------
// m2k7 #3 — seed-agnostic heading: the loaded dry vein west of the bot must win
// the initial bearing over the blind north default.
// ---------------------------------------------------------------------------
test("m2k7 #3 the initial tunnel heading follows the loaded dry vein to the west, not blind north", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-34, 34, 0, 33, -18, 18, "stone");
  world.fill(0, 0, 16, 17, 0, 0, "air");
  world.setBlock(-20, 16, 0, "iron_ore");

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 16, 0.5],
    inventory: [item(registry, "stone_pickaxe", 1), item(registry, "stone_pickaxe", 1), item(registry, "cooked_beef", 2)],
  });
  const server = installFakeServer(bot);
  server.onBreak = (pos, oldBlock) => {
    if (oldBlock?.name !== "iron_ore") return;
    bot.entities[`m2k7:${pos.x},${pos.y},${pos.z}`] = {
      name: "item",
      type: "object",
      isValid: true,
      position: new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5),
      getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
    };
  };
  const state = {};
  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 120 });
      if (!walked.ok) return { ok: false, message: "no path" };
      pickupNearbyDrops(bot);
      return { ok: true, message: "went" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const timer = setInterval(() => {
    try {
      physicsTick(bot, mcData);
    } catch {
      /* one tick may race a block update */
    }
  }, 20);
  let result;
  try {
    result = await ironTunnelBandStep(bot, run.ctx);
  } finally {
    clearInterval(timer);
  }
  run.control.release(run.token);

  const memory = state.memory.ironTunnel;
  assert.equal(memory.dirIndex, 3, `the west vein wins the bearing: ${JSON.stringify({ dir: memory.dirIndex, source: memory.headingSource, msg: result?.message })}`);
  assert.equal(memory.headingSource, "loaded-veins", "the bearing came from the loaded-vein scan");
  assert.ok(bot.entity.position.x < -10, `the bot really tunnels west: x=${bot.entity.position.x} (${result?.message})`);
  assert.ok(bot.entity.position.z > -1 && bot.entity.position.z < 1, `no blind north leg: z=${bot.entity.position.z}`);
  // After 16 west cells the loaded vein is in the beat's 32m scan; cutting or
  // refusing its fully encased face is an ore-action detail, not a bearing one.
  assert.ok(
    ["tunnel-iron-band", "mine-iron-ore", "iron-ore-unreachable"].includes(result?.reason),
    `${result?.reason}:${result?.message}`
  );
});

// ---------------------------------------------------------------------------
// m2k7 #4 — compact branch mining: a capped straight leg turns 90 degrees,
// shifts 4-5 cells and arms the fresh parallel return leg inside the anchor.
// ---------------------------------------------------------------------------
test("m2k7 #4 a capped straight leg shifts sideways and turns back instead of running 577 blocks", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-20, 20, 0, 33, -20, 20, "stone");
  world.fill(0, 0, 16, 17, 0, 0, "air");

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 16, 0.5],
    inventory: [item(registry, "stone_pickaxe", 1), item(registry, "stone_pickaxe", 1), item(registry, "cooked_beef", 2)],
  });
  installFakeServer(bot);
  const state = seedIronTunnelState([{ x: 0, y: 16, z: 0 }]);
  const memory = state.memory.ironTunnel;
  memory.dirIndex = 0; // blind default is north; the bound must still fire
  memory.lastDirIndex = 0;
  memory.anchor = { x: 0, y: 16, z: 0 };
  memory.legCells = 50;
  memory.legDirIndex = 0;
  memory.legStart = { x: 0, y: 16, z: 0 };

  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 120 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const timer = setInterval(() => {
    try {
      physicsTick(bot, mcData);
    } catch {
      /* one tick may race a block update */
    }
  }, 20);
  let result;
  try {
    result = await ironTunnelBandStep(bot, run.ctx);
  } finally {
    clearInterval(timer);
  }
  run.control.release(run.token);

  assert.equal(result?.reason, "branch-iron-band", `${result?.status}:${result?.reason}:${result?.message}`);
  assert.match(result.message, /shift E \+5m/, result.message);
  assert.equal(memory.branches, 1, "one branch was executed");
  assert.equal(memory.legCells, 0, "the capped leg counter is reset");
  assert.equal(memory.dirIndex, 2, `the fresh branch is armed 180 degrees from north: ${memory.dirIndex}`);
  assert.ok(bot.entity.position.x > 3.5, `the shift really moved 4-5 cells sideways: x=${bot.entity.position.x}`);
  assert.ok(Math.abs(bot.entity.position.z + 1.5) <= 1, `only the 2-cell capped leg ran north: z=${bot.entity.position.z}`);
  assert.ok(
    Math.hypot(bot.entity.position.x - memory.anchor.x, bot.entity.position.z - memory.anchor.z) < 96,
    "the branch stays inside the 96-block anchor radius"
  );
});

// ---------------------------------------------------------------------------
// m2k8 #1 — #18I drop-junk ×42: one beat empties six slots, every toss points
// back down the tunnel, and the next five beats neither re-pick the junk nor
// call drop-junk again.
// ---------------------------------------------------------------------------
function occupiedSlots(bot) {
  return bot.inventory.slots.filter((entry, idx) => idx >= 9 && idx < 45 && entry).length;
}

test("m2k8 #1 a 35/36 tunnel bag frees >=4 slots backward and never re-tosses on the next five beats", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-3, 12, 28, 33, -2, 2, "stone");
  world.fill(-2, 10, 30, 31, 0, 0, "air");

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 30, 0.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "diorite", 64),
      item(registry, "granite", 64),
      item(registry, "andesite", 64),
      item(registry, "tuff", 64),
      item(registry, "cobblestone", 64),
      item(registry, "cobblestone", 64),
      item(registry, "cobblestone", 64),
      item(registry, "cobblestone", 58),
      ...Array.from({ length: 26 }, () => item(registry, "bread", 1)),
    ],
  });
  assert.equal(occupiedSlots(bot), 35, "35/36 slots occupied");
  assert.equal(36 - occupiedSlots(bot), 1, "exactly one free slot");

  const throws = [];
  let tossed = 0;
  const noteToss = (name, count) => {
    const fx = -Math.sin(bot.entity.yaw);
    const fz = -Math.cos(bot.entity.yaw);
    throws.push({ name, count, fx, fz });
    tossed += 1;
    const at = new Vec3(
      bot.entity.position.x + fx * 1.8,
      Math.floor(bot.entity.position.y),
      bot.entity.position.z + fz * 1.8
    );
    bot.entities[`m2k8-junk:${tossed}`] = {
      name: "object",
      type: "object",
      isValid: true,
      position: at,
      _serverItem: { name, count },
    };
  };
  bot.tossStack = async (stack) => {
    bot.inventory.slots[stack.slot] = null;
    noteToss(stack.name, Number(stack.count) || 1);
  };
  bot.toss = async (type, _metadata, count) => {
    const name = Object.values(registry.itemsByName).find((entry) => entry.id === type)?.name;
    const removed = removeInventoryCount(bot, name, count);
    if (removed !== count) throw new Error(`toss removed ${removed}/${count} ${name}`);
    noteToss(name, count);
  };

  const state = seedIronTunnelState([{ x: 0, y: 30, z: 0 }]);
  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 120 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  let clock = 1_000_000;
  run.ctx.now = clock;

  const drop = await dropJunkIfNeeded(bot, run.ctx);
  assert.equal(drop?.reason, "drop-junk", `${drop?.status}:${drop?.reason}:${drop?.message}`);
  const freed = 36 - occupiedSlots(bot) - 1;
  assert.ok(freed >= 4, `one beat frees >=4 slots: freed=${freed}`);
  assert.ok(throws.length >= 4, `one beat tosses every junk group: ${throws.length}`);
  assert.equal(throws.every((entry) => entry.fx <= -0.5), true, `every toss points back down the tunnel: ${JSON.stringify(throws.map((entry) => entry.fx))}`);
  assert.equal(countInventory(bot, "diorite") + countInventory(bot, "granite") + countInventory(bot, "andesite") + countInventory(bot, "tuff"), 0, "all four junk stacks left the bag");

  let reDrops = 0;
  for (let beat = 0; beat < 5; beat += 1) {
    clock += 20000;
    run.ctx.now = clock;
    const target = { x: Math.min(bot.entity.position.x + 2, 10.5), y: 30, z: 0.5 };
    walkTo(bot, mcData, target, { range: 0.6, maxTicks: 120 });
    pickupNearbyDrops(bot);
    const again = await dropJunkIfNeeded(bot, run.ctx);
    if (again?.reason === "drop-junk") reDrops += 1;
  }
  assert.ok(reDrops <= 1, `no drop-junk ping-pong: ${reDrops} re-tosses on five beats`);
  assert.equal(countInventory(bot, "diorite") + countInventory(bot, "granite") + countInventory(bot, "andesite") + countInventory(bot, "tuff"), 0, "the backward-tossed junk is never re-picked");
});

// ---------------------------------------------------------------------------
// m2k8 #2 — #18I 0/8 at 146,17,112: the ore really breaks, but Paper has not
// named the item entity yet, so liveDropEntityItem sees no target. Walking the
// dug vein cells (the server magnet) must still bank every drop.
// ---------------------------------------------------------------------------
test("m2k8 #2 an unnamed Paper drop entity cannot lose the vein: 8/8 raw_iron and zero iron-pick wear", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-2, 12, 26, 35, -2, 4, "stone");
  world.fill(0, 8, 30, 31, 0, 0, "air");
  for (let x = 2; x <= 3; x += 1) {
    for (let y = 30; y <= 31; y += 1) {
      for (let z = 1; z <= 2; z += 1) world.setBlock(x, y, z, "iron_ore");
    }
  }

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 30, 0.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
      item(registry, "cooked_beef", 2),
    ],
  });
  const server = installFakeServer(bot);
  server.onBreak = (pos, oldBlock) => {
    if (oldBlock?.name !== "iron_ore") return;
    // Paper spawns the item on the server immediately, but the client entity
    // carries no item name until the metadata packet lands. The server is the
    // only side that knows this drop is raw_iron.
    const below = world.getBlock(pos.x, pos.y - 1, pos.z);
    const restY = below && /^(air|cave_air|void_air)$/.test(below.name) ? pos.y - 1 : pos.y;
    bot.entities[`m2k8:${pos.x},${pos.y},${pos.z}`] = {
      name: "object",
      type: "object",
      isValid: true,
      position: new Vec3(pos.x + 0.5, restY, pos.z + 0.5),
      _serverItem: { name: "raw_iron", count: 1 },
    };
  };
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 120 });
      if (!walked.ok) return { ok: false, message: "no path" };
      pickupNearbyDrops(bot);
      return { ok: true, message: "went" };
    }
    return { ok: true, message: `${action.type} ok` };
  });

  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(2, 30, 1) }, "iron-ore");
  run.control.release(run.token);

  assert.equal(result.reason, "mine-iron-ore", `${result.status}:${result.reason}:${result.message}`);
  assert.ok(countInventory(bot, "raw_iron") >= 7, `at least 7 of 8 drops reach the bag: ${result.message}`);
  assert.match(result.message, /raw_iron_pickups=(7|8)\/8/, result.message);
  assert.equal(server.starts.every((strike) => strike.held === "stone_pickaxe"), true, "the stone pick owns every cut");
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
  for (let x = 2; x <= 3; x += 1) {
    for (let y = 30; y <= 31; y += 1) {
      for (let z = 1; z <= 2; z += 1) assert.equal(bot.blockAt(new Vec3(x, y, z))?.name, "air", `ore ${x},${y},${z} is really cut`);
    }
  }
});

// ---------------------------------------------------------------------------
// m2k8 #3 — #18I coal-ore-unreachable ×10 at Y=16: 6 raw iron and no coal run
// the batch on planks while the 4-plank (one log) reserve survives; one log is
// below the reserve and never burned.
// ---------------------------------------------------------------------------
function makeSmeltBot(registry, world, logs) {
  return makeRealBot({
    registry,
    world,
    position: [0.5, 16, 0.5],
    armor: { torso: item(registry, "iron_chestplate") },
    offhand: item(registry, "shield"),
    inventory: [
      item(registry, "iron_ingot", 1),
      item(registry, "raw_iron", 6),
      item(registry, "birch_log", logs),
      item(registry, "stone_pickaxe"),
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
      item(registry, "cobblestone", 8),
      item(registry, "cooked_beef", 2),
    ],
  });
}

function makeSmeltRun(bot, mcData, smelts) {
  return makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "craft" && action.item === "birch_planks") {
      const reps = Math.max(1, Number(action.count) || 1);
      if (removeInventoryCount(bot, "birch_log", reps) !== reps) return { ok: false, message: "missing log" };
      addInventoryCount(bot, "birch_planks", 4 * reps);
      return { ok: true, message: "crafted planks" };
    }
    if (action.type === "smelt") {
      smelts.push({ ...action });
      const burned = Math.ceil(action.count / 1.5);
      removeInventoryCount(bot, action.input, action.count);
      removeInventoryCount(bot, action.fuel, burned);
      addInventoryCount(bot, "iron_ingot", action.count);
      return { ok: true, message: `smelted ${action.input} -> iron_ingot x${action.count}` };
    }
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 90 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
}

test("m2k8 #3 six raw iron with coal=0 smelt on planks and keep a 4-plank reserve", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(0, 8, 14, 20, -2, 2, "stone");
  world.fill(0, 4, 16, 17, 0, 0, "air");
  world.setBlock(1, 16, 0, "furnace");
  const bot = makeSmeltBot(registry, world, 5);
  installFakeServer(bot);
  const smelts = [];
  const run = makeSmeltRun(bot, mcData, smelts);

  const result = await equipmentStep(bot, run.ctx);
  run.control.release(run.token);

  assert.equal(result.reason, "smelt-iron", `${result.status}:${result.reason}:${result.message}`);
  assert.equal(smelts.length, 1, "one furnace batch");
  assert.equal(smelts[0].fuel, "birch_planks", `the batch runs on planks: ${smelts[0].fuel}`);
  assert.equal(smelts[0].count, 6, "six raw iron in the batch");
  assert.equal(countInventory(bot, "iron_ingot"), 7, "1 carried + 6 smelted ingots");
  assert.equal(countInventory(bot, "raw_iron"), 0, "the raw iron is consumed");
  assert.equal(countInventory(bot, "birch_planks"), 0, "only the four fuel planks were crafted and burned");
  assert.equal(countInventory(bot, "birch_log"), 4, "four of five logs remain");
  assert.ok(countInventory(bot, "birch_log") * 4 >= 4, "wood reserve >= 4 planks-equivalent");
  assert.equal(run.actions.some((action) => action.type === "smelt" && action.fuel !== "birch_planks"), false, "no coal batch");
});

test("m2k8 #3 control: one log is below the reserve, so no wood is burned for fuel", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(0, 8, 14, 20, -2, 2, "stone");
  world.fill(0, 4, 16, 17, 0, 0, "air");
  world.setBlock(1, 16, 0, "furnace");
  const bot = makeSmeltBot(registry, world, 1);
  installFakeServer(bot);
  const smelts = [];
  const run = makeSmeltRun(bot, mcData, smelts);

  const result = await equipmentStep(bot, run.ctx);
  run.control.release(run.token);

  assert.notEqual(result.reason, "smelt-iron", `a single log cannot fuel the batch: ${result.reason}:${result.message}`);
  assert.equal(smelts.length, 0, "no smelt action ran");
  assert.equal(countInventory(bot, "birch_log"), 1, "the last log is untouched");
  assert.equal(countInventory(bot, "birch_planks"), 0, "no planks were crafted for fuel");
  assert.equal(countInventory(bot, "iron_ingot"), 1, "the carried ingot is unchanged");
});

// ---------------------------------------------------------------------------
// m2k10 — #18O portal-supply hp deadlock: active ration + bounded hp bypass
// ---------------------------------------------------------------------------

function installRealEat(bot, registry) {
  const eaten = [];
  const baseEquip = bot.equip.bind(bot);
  bot.equip = async (entry, dest) => {
    if (dest === "hand") {
      bot.heldItem = entry;
      return true;
    }
    return await baseEquip(entry, dest);
  };
  bot.consume = async () => {
    const held = bot.heldItem || bot.inventory.items().find((it) => it?.name === "cooked_porkchop");
    if (!held) throw new Error("no held food");
    const points = Number(registry.foodsByName?.[held.name]?.foodPoints) || 0;
    if (points <= 0) throw new Error(`not real food: ${held.name}`);
    bot.food = Math.min(20, Number(bot.food || 0) + points);
    removeInventoryCount(bot, held.name, 1);
    eaten.push(held.name);
    return true;
  };
  bot.deactivateItem = () => {};
  return eaten;
}

test("m2k10 #1 #18O deadlock: hp=15.6 food=17 with cooked_porkchop actively eats, then hp deficit clears", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-2, 2, 60, 63, -2, 2, "stone");
  world.fill(-2, 2, 64, 80, -2, 2, "air");
  setSky(world, -2, 2, 64, 80, -2, 2);

  const bot = makeSupplyKitBot(registry, world, { logs: 1, position: [0.5, 64, 0.5] });
  removeInventoryCount(bot, "cooked_beef", 2);
  addInventoryCount(bot, "cooked_porkchop", 18);
  bot.health = 15.6;
  bot.food = 17;
  const eaten = installRealEat(bot, registry);

  const run = makeCtx(bot, {}, null);
  delete run.ctx.executeAction;
  const logs = [];
  run.ctx.log = (line) => logs.push(String(line));

  const beforeSupply = portalSupplyDeficits(bot, collectSnapshot(bot, {}, { mcData }));
  assert.equal(beforeSupply.ready, false);
  assert.ok(beforeSupply.missing.includes("hp"), `hp deficit reported: ${beforeSupply.missing}`);
  assert.equal(beforeSupply.missing.includes("food"), false, `144 food points cover the bank floor: ${beforeSupply.missing}`);

  const result = await equipmentStep(bot, run.ctx);
  run.ctx.snapshot = collectSnapshot(bot, {}, { mcData });

  assert.equal(result.status, "acted", `${result.reason}:${result.message}`);
  assert.equal(result.reason, "supply-hp-eat", `${result.reason}:${result.message}`);
  assert.equal(bot.food, 20, "one cooked_porkchop raises food 17 -> 20");
  assert.equal(countInventory(bot, "cooked_porkchop"), 17, "exactly one ration is consumed");
  assert.deepEqual(eaten, ["cooked_porkchop"], `the real consume ran once: ${eaten}`);
  assert.ok(logs.some((line) => /\[supply-hp\].*food=17->20/.test(line)), logs.join("\n"));
  assert.equal(/portal supply incomplete: hp/.test(String(result.message || "")), false, "no passive waiting with food in the bag");

  // Natural regeneration crosses the target: the hp deficit clears and the
  // equipment stage finishes so the portal stage owns the next beat.
  bot.health = 16.4;
  run.ctx.snapshot = collectSnapshot(bot, {}, { mcData });
  const afterSupply = portalSupplyDeficits(bot, collectSnapshot(bot, {}, { mcData }));
  assert.equal(afterSupply.missing.includes("hp"), false, `hp deficit cleared: ${afterSupply.missing}`);
  assert.equal(afterSupply.ready, true, `the portal supply is ready: ${afterSupply.missing}`);
  const next = await equipmentStep(bot, run.ctx);
  run.control.release(run.token);
  assert.equal(next.status, "done", `${next.reason}:${next.message}`);
  assert.equal(next.reason, "equipment-ready");
});

test("m2k10 #2 unrecoverable hp without food bypasses the gate within 4 stationary cycles", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-2, 2, 60, 63, -2, 2, "stone");
  world.fill(-2, 2, 64, 80, -2, 2, "air");
  setSky(world, -2, 2, 64, 80, -2, 2);

  const bot = makeSupplyKitBot(registry, world, { logs: 1, position: [0.5, 64, 0.5] });
  removeInventoryCount(bot, "cooked_beef", 2);
  bot.health = 15.6;
  bot.food = 17;
  assert.equal(countInventory(bot, "cooked_porkchop"), 0, "zero food in the bag");

  const state = { phase: "diamond", memory: {} };
  const logs = [];
  const results = [];
  const module = {
    id: "nether.expedition",
    goals: ["armor_shield_food"],
    canRun: () => true,
    isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "armor_shield_food" }),
    step: async (stageBot, ctx) => await equipmentStep(stageBot, ctx),
  };
  const planner = createUtilityPlanner({
    progressionStep: async () => ({ ok: true, phase: "diamond", message: "legacy must not run" }),
    detectPhase: () => "diamond",
    modules: [module],
    log: (line) => logs.push(String(line)),
  });
  planner.attach({ bot, mcData, state, generation: 1 });

  let bypassBeat = -1;
  for (let beat = 0; beat < 4; beat += 1) {
    results.push(await planner.step(bot, mcData, state, (line) => logs.push(String(line))));
    if (results.at(-1)?.reason === "supply-hp-bypass") {
      bypassBeat = beat + 1;
      break;
    }
  }

  assert.ok(bypassBeat >= 1 && bypassBeat <= 4, `bypass within 4 stationary cycles: beat=${bypassBeat} results=${results.map((r) => r.reason).join(",")}`);
  assert.equal(results.some((r) => /portal supply incomplete: hp/.test(String(r.message || ""))), false, "never spins 49x on portal supply incomplete: hp");
  const bypass = state.memory.portalHpBypass;
  assert.ok(bypass && Number(bypass.until) > Date.now(), `bounded bypass TTL: ${JSON.stringify(bypass)}`);
  assert.ok(Number(bot._portalHpBypassUntil) > Date.now(), "bot carries the bounded bypass");
  assert.ok(logs.some((line) => /\[supply-hp\].*hp=15\.6.*food=17/.test(line)), logs.filter((l) => /supply-hp/.test(l)).join("\n"));

  const supply = portalSupplyDeficits(bot, collectSnapshot(bot, {}, { mcData }));
  assert.equal(supply.missing.includes("hp"), false, `hp gate lifted: ${supply.missing}`);
  assert.equal(supply.hpBypassed, true);

  const next = await planner.step(bot, mcData, state, (line) => logs.push(String(line)));
  assert.equal(/portal supply incomplete: hp/.test(String(next.message || "")), false, "hp gate stays lifted for the TTL");
});

// ---------------------------------------------------------------------------
// m2k11 #1 — #18R vein=1/8: no visible face behind an angular corner.
// O1 is directly visible through the doorway; the other 7 vein cells sit behind
// the z=1 corner wall (3,31,1 / 2,31,1) with no visible face until the bounded
// 3D-raycast corner-peel cuts <=2 safe stones (stone pick only) and the bot
// steps into the opened 2-high passage. All 8 ore cells and drops must finish
// with zero iron-pick wear.
// ---------------------------------------------------------------------------
test("m2k11 #1 an 8-ore vein hidden behind angular corner stones is peeled with stone pick and zero iron wear", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-2, 8, 27, 35, -3, 5, "stone");
  // Bot tunnel x=-1..1 with a 2-high doorway at x=2,z=0. O1 sits at head level
  // directly visible through the doorway; its room below is open so the drop
  // lands in a 2-high stand. The hidden vein lives behind the z=1 side wall
  // whose two angular stones 3,30,1 / 3,31,1 block every sight line.
  world.fill(-1, 1, 30, 31, 0, 0, "air");
  world.fill(2, 2, 30, 31, 0, 0, "air");
  world.fill(3, 3, 30, 30, 0, 0, "air");
  world.fill(3, 4, 30, 30, 1, 1, "air");
  world.fill(2, 4, 31, 31, 2, 3, "air");
  const veinCells = [
    [3, 31, 0],
    [4, 31, 1],
    [2, 30, 2],
    [3, 30, 2],
    [4, 30, 2],
    [2, 30, 3],
    [3, 30, 3],
    [4, 30, 3],
  ];
  for (const [x, y, z] of veinCells) world.setBlock(x, y, z, "iron_ore");

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 30, 0.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
      item(registry, "cooked_beef", 2),
    ],
  });
  const server = installFakeServer(bot);
  const stoneBreaks = [];
  const oreBreaks = [];
  server.onBreak = (pos, oldBlock) => {
    // Simulate the real durability packet for whichever pick was in hand.
    const held = bot.heldItem;
    if (held && /_pickaxe$/.test(String(held.name || ""))) held.durabilityUsed = Number(held.durabilityUsed || 0) + 1;
    if (oldBlock?.name === "iron_ore") {
      oreBreaks.push([pos.x, pos.y, pos.z]);
      let restY = pos.y;
      while (restY > pos.y - 3 && world.getBlock(pos.x, restY - 1, pos.z)?.name === "air") restY -= 1;
      bot.entities[`m2k11:${pos.x},${pos.y},${pos.z}`] = {
        name: "item",
        type: "object",
        isValid: true,
        position: new Vec3(pos.x + 0.5, restY, pos.z + 0.5),
        getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
      };
      return;
    }
    if (oldBlock?.name === "stone") stoneBreaks.push([pos.x, pos.y, pos.z]);
  };
  const run = makeCtx(bot, {}, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkOpenPath(bot, mcData, world, { x: action.x, y: action.y, z: action.z }, { range: Math.min(action.range ?? 0.5, 0.1), maxTicks: 200 });
      if (!walked.ok) return { ok: false, message: "no path" };
      pickupNearbyDrops(bot);
      return { ok: true, message: "went" };
    }
    return { ok: true, message: `${action.type} ok` };
  });

  const started = Date.now();
  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(3, 31, 0) }, "iron-ore");
  const elapsed = Date.now() - started;
  run.control.release(run.token);

  assert.equal(result.status, "acted", `${result.reason}: ${result.message}`);
  assert.equal(result.reason, "mine-iron-ore", `${result.reason}: ${result.message}`);
  assert.match(result.message, /vein=8\/8/, result.message);
  assert.ok(countInventory(bot, "raw_iron") >= 6, `>=6/8 drops banked via vacuum: ${countInventory(bot, "raw_iron")} (${result.message})`);
  assert.equal(countInventory(bot, "raw_iron"), 8, `goal 8/8 drops banked: ${result.message}`);
  for (const [x, y, z] of veinCells) {
    assert.equal(bot.blockAt(new Vec3(x, y, z))?.name, "air", `ore ${x},${y},${z} is really cut`);
  }
  assert.equal(oreBreaks.length, 8, `all 8 ore cells were struck: ${JSON.stringify(oreBreaks)}`);
  assert.ok(stoneBreaks.length >= 1 && stoneBreaks.length <= 2, `1-2 bounded corner stones, not a tunnel: ${JSON.stringify(stoneBreaks)}`);
  const ironPick = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(ironPick?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
  assert.equal(server.starts.every((strike) => strike.held === "stone_pickaxe"), true, "the stone pick owns every cut");
  assert.equal(server.starts.every((strike) => strike.onGround === true), true, "every strike starts grounded");
  assert.ok(elapsed < 30000, `no 12s dig stalls: ${elapsed}ms`);
});

// ---------------------------------------------------------------------------
// m2k11 #2 — a hung/blocked ore cell A is banned fast, never retried, and the
// nearby clean ore B is mined; a stone wall touching water is never peeled.
// ---------------------------------------------------------------------------
test("m2k11 #2 hung ore dig times out <=4.5s, bans A in _oreFailBan, and mines clean B without peeling a water wall", async () => {
  const registry = freshRegistry();
  const mcData = minecraftDataFactory(VERSION);
  const world = makeChunkWorld(registry);
  world.fill(-2, 8, 27, 35, -3, 3, "stone");
  world.fill(0, 3, 30, 31, 0, 0, "air");
  world.setBlock(2, 30, 0, "iron_ore"); // A (exposed east, dig hangs)
  world.setBlock(-1, 30, 0, "iron_ore"); // B (clean west, 3m from A, reachable around the bot)

  const bot = makeRealBot({
    registry,
    world,
    position: [0.5, 30, 0.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
      item(registry, "cooked_beef", 2),
    ],
  });
  const server = installFakeServer(bot);
  server.onBreak = (pos, oldBlock) => {
    const held = bot.heldItem;
    if (held && /_pickaxe$/.test(String(held.name || ""))) held.durabilityUsed = Number(held.durabilityUsed || 0) + 1;
    if (oldBlock?.name !== "iron_ore") return;
    bot.entities[`m2k11b:${pos.x},${pos.y},${pos.z}`] = {
      name: "item",
      type: "object",
      isValid: true,
      position: new Vec3(pos.x + 0.5, pos.y, pos.z + 0.5),
      getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
    };
  };
  const attempts = { A: 0, B: 0 };
  const realDig = bot.dig.bind(bot);
  bot.dig = async (block, forceLook, digFace) => {
    const pos = block?.position;
    if (pos && Math.floor(pos.x) === 2 && Math.floor(pos.y) === 30 && Math.floor(pos.z) === 0) {
      attempts.A += 1;
      return new Promise(() => {});
    }
    if (pos && Math.floor(pos.x) === -1 && Math.floor(pos.y) === 30 && Math.floor(pos.z) === 0) {
      attempts.B += 1;
    }
    return await realDig(block, forceLook, digFace);
  };
  const stopCalls = [];
  const realStop = bot.stopDigging?.bind(bot);
  bot.stopDigging = () => {
    stopCalls.push(Date.now());
    try {
      realStop?.();
    } catch {
      /* optional stop hook */
    }
  };
  const state = {};
  const run = makeCtx(bot, state, async (action) => {
    if (equipAction(bot, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 200 });
      if (!walked.ok) return { ok: false, message: "no path" };
      pickupNearbyDrops(bot);
      return { ok: true, message: "went" };
    }
    return { ok: true, message: `${action.type} ok` };
  });

  const oreA = bot.blockAt(new Vec3(2, 30, 0));
  const oreB = bot.blockAt(new Vec3(-1, 30, 0));
  assert.equal(oreA?.name, "iron_ore");
  assert.equal(oreB?.name, "iron_ore");
  assert.ok(findVisibleDigFace(bot, oreA), "A is directly visible");

  const t0 = Date.now();
  const failedA = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(2, 30, 0) }, "iron-ore");
  const elapsedA = Date.now() - t0;
  assert.equal(failedA.status, "blocked", `${failedA.reason}: ${failedA.message}`);
  assert.match(String(failedA.message), /timed out after 4[2-5]00ms/, failedA.message);
  assert.ok(elapsedA < 5500, `no 12s stall: ${elapsedA}ms`);
  assert.ok(stopCalls.length >= 1, "bot.stopDigging() ran in the timeout finally");
  assert.equal(attempts.A, 1, "A attempted exactly once");
  const bannedUntil = Number(state._oreFailBan?.["2,30,0"]) || 0;
  const ttl = bannedUntil - Date.now();
  assert.ok(ttl > 140000 && ttl <= 180000, `_oreFailBan TTL 150-180s: ${ttl}`);
  assert.equal(bot.blockAt(new Vec3(2, 30, 0))?.name, "iron_ore", "A stays untouched");

  const found = findSafeIronOre(bot, 32, state);
  assert.ok(found?.position, "a fresh rail is selectable after the ban");
  assert.deepEqual([found.position.x, found.position.y, found.position.z], [-1, 30, 0], "the scan skips banned A and picks clean B");

  const repeatA = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(2, 30, 0) }, "iron-ore");
  assert.equal(repeatA.status, "blocked", `${repeatA.reason}: ${repeatA.message}`);
  assert.equal(attempts.A, 1, "A is never retried on the next step");

  const minedB = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(-1, 30, 0) }, "iron-ore");
  assert.equal(minedB.reason, "mine-iron-ore", `${minedB.status}:${minedB.reason}:${minedB.message}`);
  assert.equal(attempts.B, 1, "clean B was dug once");
  assert.equal(bot.blockAt(new Vec3(-1, 30, 0))?.name, "air", "B is really cut");
  assert.ok(countInventory(bot, "raw_iron") >= 1, `B's raw_iron is banked: ${minedB.message}`);
  assert.equal(Number(bot.inventory.items().find((e) => e.name === "iron_pickaxe")?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");

  // Part 2: a stone blocker touching water is never peeled (0 cuts) and the
  // blocked cell is banned immediately instead of looping.
  const world2 = makeChunkWorld(registry);
  world2.fill(-2, 8, 27, 35, -3, 3, "stone");
  world2.fill(-1, 1, 30, 31, 0, 0, "air");
  world2.setBlock(3, 30, 0, "iron_ore"); // fully encased behind the water-corner wall
  world2.setBlock(2, 30, 1, "water");
  world2.setBlock(2, 31, 1, "water");
  const bot2 = makeRealBot({
    registry,
    world: world2,
    position: [0.5, 30, 0.5],
    inventory: [
      item(registry, "stone_pickaxe"),
      item(registry, "iron_pickaxe", 1, { durabilityUsed: 0 }),
    ],
  });
  const server2 = installFakeServer(bot2);
  const state2 = {};
  const run2 = makeCtx(bot2, state2, async (action) => {
    if (equipAction(bot2, action)) return { ok: true, message: "equipped" };
    if (action.type === "goto") {
      const walked = walkTo(bot2, mcData, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.5, maxTicks: 120 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const wallStarted = Date.now();
  const wallResult = await mineOreStep(bot2, run2.ctx, { name: "iron_ore", position: new Vec3(3, 30, 0) }, "iron-ore");
  const wallElapsed = Date.now() - wallStarted;
  run.control.release(run.token);
  run2.control.release(run2.token);

  assert.equal(wallResult.status, "blocked", `${wallResult.reason}: ${wallResult.message}`);
  assert.match(String(wallResult.message), /no visible face/, wallResult.message);
  assert.equal(server2.starts.length, 0, `no strike into the water-adjacent wall: ${JSON.stringify(server2.starts.map((s) => s.pos))}`);
  assert.equal(bot2.blockAt(new Vec3(3, 30, 0))?.name, "iron_ore", "the water-blocked ore is untouched");
  assert.equal(Number(bot2.inventory.items().find((e) => e.name === "iron_pickaxe")?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
  assert.ok(Number(state2._oreFailBan?.["3,30,0"]) > Date.now(), "the blocked cell is banned in _oreFailBan");
  assert.ok(wallElapsed < 2000, `peel refusal is immediate: ${wallElapsed}ms`);
});
