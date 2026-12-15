import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineNbt = requireFromTest("prismarine-nbt");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const prismarineBlockFactory = requireFromTest("prismarine-block");
const bitArrayFactory = requireFromTest("prismarine-chunk/src/pc/common/BitArrayNoSpan");

import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import {
  baseSweepPending,
  createOverworldPortalStage,
  farLavaBeacon,
  sweepTargetFor,
} from "../src/stages/overworld/portal.js";
import {
  bridgeStep,
  directRayBlocked,
  flankHop,
  sectorWaterCovered,
  surfaceColumn,
  SHORELINE_WATER_TTL_MS,
} from "../src/stages/overworld/shoreline.js";

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const Block = prismarineBlockFactory(registry);

// ---------------------------------------------------------------------------
// Real split3 chunks: the checkpoint's r.0.0.mca, decoded in memory with the
// real 1.21.1 palette/state ids. No saved extract, no teleport, no hardcoded
// terrain: every stand, shore and water cell below is read from the file.
// ---------------------------------------------------------------------------
const REGION_PATH = fileURLToPath(new URL("../../checkpoints/split3_surface_ready/speedrun1/region/r.0.0.mca", import.meta.url));
const START = { x: 164.5, y: 65, z: 167.5 };
const BEACON = { x: 107, y: 61, z: 188 };
let realRegion = null;

function stateIdOf(entry) {
  const name = String(entry.Name.value).replace(/^minecraft:/, "");
  const props = entry.Properties
    ? Object.fromEntries(Object.entries(entry.Properties.value).map(([key, value]) => [key, value.value]))
    : {};
  const block = Block.fromProperties(name, props, 0);
  if (!block) throw new Error(`unknown block in the region: ${name}`);
  return block.stateId;
}

function loadRegionWorld() {
  if (realRegion) return realRegion;
  const buffer = fs.readFileSync(REGION_PATH);
  const columns = new Map();
  const packed = new Map();
  const loadColumn = (cx, cz) => {
    const key = `${cx},${cz}`;
    if (packed.has(key)) return packed.get(key);
    const index = (cx & 31) + (cz & 31) * 32;
    const offset = buffer.readUIntBE(index * 4, 3) * 4096;
    if (!offset) {
      packed.set(key, null);
      return null;
    }
    const length = buffer.readUInt32BE(offset);
    const compression = buffer[offset + 4];
    const data = buffer.subarray(offset + 5, offset + 4 + length);
    const raw = compression === 1 ? zlib.gunzipSync(data) : compression === 2 ? zlib.inflateSync(data) : data;
    const { value } = prismarineNbt.parseUncompressed(raw, "big");
    const column = new Chunk({ minY: -64, worldHeight: 384 });
    for (const section of value.sections.value.value) {
      const sy = Number(section.Y.value);
      const states = section.block_states?.value;
      if (!states) continue;
      const palette = states.palette.value.value.map(stateIdOf);
      const chunkSection = palette.length === 1
        ? Chunk.section.fromLocalPalette({ palette, data: null })
        : Chunk.section.fromLocalPalette({
          palette,
          data: bitArrayFactory.fromLongArray(states.data.value, Math.max(4, Math.ceil(Math.log2(palette.length)))),
        });
      column.sections[sy + 4] = chunkSection;
      if (section.SkyLight) {
        try {
          column._loadSkyLightNibbles(sy, Buffer.from(section.SkyLight.value));
        } catch {
          /* a section without light data stays dark; the strict sky test decides */
        }
      }
    }
    packed.set(key, column);
    return column;
  };
  for (let cx = Math.floor((START.x - 112) / 16); cx <= Math.floor((START.x + 112) / 16); cx += 1) {
    for (let cz = Math.floor((START.z - 112) / 16); cz <= Math.floor((START.z + 112) / 16); cz += 1) {
      if (loadColumn(cx, cz)) columns.set(`${cx},${cz}`, loadColumn(cx, cz));
    }
  }
  const lava = [];
  const water = [];
  for (const [key, column] of columns) {
    const [cx, cz] = key.split(",").map(Number);
    for (const [sy, section] of column.sections.entries()) {
      if (!section || typeof section.get !== "function") continue;
      const baseY = -64 + sy * 16;
      if (baseY < 30 || baseY > 96) continue;
      const palette = Array.isArray(section.palette) ? section.palette : [];
      const lavaState = registry.blocksByName.lava.defaultState;
      const waterState = registry.blocksByName.water.defaultState;
      if (!palette.includes(lavaState) && !palette.includes(waterState)) continue;
      for (let ly = 0; ly < 16; ly += 1) {
        for (let lz = 0; lz < 16; lz += 1) {
          for (let lx = 0; lx < 16; lx += 1) {
            const state = section.get({ x: lx, y: ly, z: lz });
            if (state !== lavaState && state !== waterState) continue;
            const position = new Vec3(cx * 16 + lx, baseY + ly, cz * 16 + lz);
            if (state === lavaState) lava.push(position);
            else water.push(position);
          }
        }
      }
    }
  }
  realRegion = {
    getColumn: (cx, cz) => columns.get(`${cx},${cz}`) || null,
    lava,
    water,
  };
  return realRegion;
}

function realBlockAt(world, position) {
  const x = Math.floor(position.x);
  const y = Math.floor(position.y);
  const z = Math.floor(position.z);
  const cx = Math.floor(x / 16);
  const cz = Math.floor(z / 16);
  const column = world.getColumn(cx, cz);
  if (!column) return null;
  const block = column.getBlock(new Vec3(x - cx * 16, y, z - cz * 16));
  if (block) block.position = new Vec3(x, y, z);
  return block;
}

function item(name, count = 1, extra = {}) {
  return { name, count, type: registry.itemsByName[name]?.id ?? 1, slot: -1, metadata: 0, nbt: null, ...extra };
}

function makeKitBot(world, position) {
  const slots = Array(46).fill(null);
  let slot = 9;
  for (const stack of [
    item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    item("stone_pickaxe"),
    item("bucket"),
    item("water_bucket"),
    item("flint_and_steel"),
    item("oak_log", 3),
    item("stick", 4),
    item("crafting_table"),
    item("cobblestone", 64),
    item("coal", 5),
    item("cooked_beef", 2),
  ]) {
    slots[slot] = { ...stack, slot };
    slot += 1;
  }
  const bot = new EventEmitter();
  bot.username = "m2j8";
  bot.entity = { id: 0, position: new Vec3(position.x, position.y, position.z), velocity: new Vec3(0, 0, 0), effects: {}, isValid: true };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20;
  bot.food = 20;
  bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.inventory = {
    slots,
    items() { return slots.filter((entry, index) => entry && ![5, 6, 7, 8, 45].includes(index)); },
    count(name) { return this.items().reduce((sum, entry) => sum + (entry.name === name ? Number(entry.count) || 0 : 0), 0); },
    remove(name, count) {
      let left = count;
      for (let index = 9; index < 45 && left > 0; index += 1) {
        const entry = slots[index];
        if (!entry || entry.name !== name) continue;
        const take = Math.min(left, Number(entry.count) || 0);
        entry.count -= take;
        left -= take;
        if (entry.count <= 0) slots[index] = null;
      }
      return count - left;
    },
  };
  bot.blockAt = (pos) => realBlockAt(world, pos);
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const out = [];
    for (const position of [...world.lava, ...world.water]) {
      if (position.distanceTo(me) > maxDistance) continue;
      const block = bot.blockAt(position);
      if (!block) continue;
      if (opts.matching && !opts.matching(block)) continue;
      if (opts.useExtraInfo && !opts.useExtraInfo(block)) continue;
      out.push(position);
      if (out.length >= (opts.count || 64)) break;
    }
    return out;
  };
  bot.findBlock = (opts = {}) => bot.findBlocks({ ...opts, count: 1 })[0] || null;
  bot.placeBlock = async (reference, face) => {
    const target = new Vec3(
      Math.floor(reference.position.x + face.x),
      Math.floor(reference.position.y + face.y),
      Math.floor(reference.position.z + face.z)
    );
    const held = bot.heldItem?.name || "cobblestone";
    const column = world.getColumn(Math.floor(target.x / 16), Math.floor(target.z / 16));
    if (!column) throw new Error("placement outside the loaded world");
    column.setBlockStateId(
      new Vec3(target.x - Math.floor(target.x / 16) * 16, target.y, target.z - Math.floor(target.z / 16) * 16),
      registry.blocksByName[held].defaultState
    );
    if (!bot.inventory.remove(held, 1)) {
      throw new Error(`no ${held} in the bag`);
    }
  };
  bot.equip = async (stack) => { bot.heldItem = stack; };
  bot.lookAt = async () => {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = { goal: null, goto() { return Promise.resolve(); }, setGoal(goal) { this.goal = goal; }, stop() { this.goal = null; } };
  bot.registry = registry;
  bot.world = { getColumn: world.getColumn };
  return bot;
}

function surfaceY(bot, x, z) {
  const column = surfaceColumn(bot, x, z, 72);
  return column && !column.water && !column.fluid ? column.y + 1 : null;
}

// A four-connected surface walk with one-block steps. The stage's goto may
// curve around a bank, but it can never teleport over water: the route only
// uses dry surface cells.
function dryRoute(bot, from, to) {
  const sx = Math.floor(from.x);
  const sz = Math.floor(from.z);
  const gx = Math.floor(to.x);
  const gz = Math.floor(to.z);
  const startY = surfaceY(bot, sx, sz);
  if (startY == null || surfaceY(bot, gx, gz) == null) return false;
  const seen = new Set([`${sx},${sz}`]);
  const queue = [[sx, sz, startY]];
  while (queue.length) {
    const [x, z, y] = queue.shift();
    if (x === gx && z === gz) return true;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const nz = z + dz;
      const key = `${nx},${nz}`;
      if (seen.has(key)) continue;
      if (Math.abs(nx - sx) > 64 || Math.abs(nz - sz) > 64) continue;
      const ny = surfaceY(bot, nx, nz);
      if (ny == null || Math.abs(ny - y) > 1) continue;
      seen.add(key);
      queue.push([nx, nz, ny]);
    }
  }
  return false;
}

async function runStageBeat(stage, bot, state, executeAction, logs) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2j8-test");
  const tracker = new FireResistanceTracker().attach(bot);
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    return await stage.step(bot, {
      bot,
      state,
      control,
      token,
      snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
      log: (line) => logs.push(line),
      executeAction,
    });
  } finally {
    control.release(token);
    tracker.detach();
  }
}

// ---------------------------------------------------------------------------
// #18F: (164,66,167) -> the real 18-source lake at 107,61,188 across the bay
// whose surface is y=62 and whose direct chord is 37-38 blocks of water.
// ---------------------------------------------------------------------------
test("m2j8 #18F the far beacon finds the real split3 lake in <=6 calls and the water-blocked ray is flanked and bridged dry", async () => {
  const world = loadRegionWorld();
  const bot = makeKitBot(world, START);
  const me = bot.entity.position;
  assert.equal(surfaceColumn(bot, 164, 167, me.y)?.water, false, "the start stance is dry bank");
  const firstWater = surfaceColumn(bot, 160, 168, me.y);
  assert.equal(firstWater?.water, true, `the real bay begins at x=160, y=${firstWater?.y}`);
  assert.equal(firstWater.y, 62, "the real bay surface is the y=62 water layer");

  const ray = directRayBlocked(bot, me, BEACON);
  assert.equal(ray.blocked, true, `the real direct ray hits the bay: ${JSON.stringify(ray)}`);

  const beaconState = {};
  const beaconLogs = [];
  let calls = 0;
  for (; calls < 12; calls += 1) {
    farLavaBeacon(bot, beaconState, me, (line) => beaconLogs.push(line));
    if (beaconState._portalLavaBeacon) break;
  }
  const beacon = beaconState._portalLavaBeacon;
  assert.ok(beacon, `the far scan finds the real lake: ${JSON.stringify(beaconLogs)}`);
  assert.equal(calls + 1 <= 6, true, `the 225-chunk real window is scanned in <=6 beats, took ${calls + 1}`);
  assert.ok(Math.hypot(beacon.x - BEACON.x, beacon.z - BEACON.z) <= 3, `the beacon is the real 107,61,188 lake: ${JSON.stringify(beacon)}`);
  assert.equal(beacon.count >= 10, true, `the real lake keeps its sources: ${beacon.count}`);
  assert.ok(
    beaconLogs.some((line) => /^\[pool\] far beacon .* pos=107,61,188 n=\d+ dist=\d+m/.test(line)),
    `the acquisition is logged with pos/n/dist: ${JSON.stringify(beaconLogs)}`
  );

  const stage = createOverworldPortalStage();
  const state = beaconState;
  const logs = [];
  const gotos = [];
  let gotosThisBeat = 0;
  let maxGotos = 0;
  let waterEntries = 0;
  const executeAction = async (_bot, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    gotosThisBeat += 1;
    if (gotosThisBeat > maxGotos) maxGotos = gotosThisBeat;
    const from = bot.entity.position;
    const destination = { x: action.x, y: action.y, z: action.z };
    if (!dryRoute(bot, from, destination)) return { ok: false, message: "no path" };
    const feet = realBlockAt(world, new Vec3(Math.floor(action.x), Math.floor(action.y), Math.floor(action.z)));
    if (feet?.name === "water" || feet?.name === "flowing_water") {
      waterEntries += 1;
      return { ok: false, message: "water" };
    }
    gotos.push({ ...destination, from: { x: from.x, y: from.y, z: from.z } });
    bot.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };

  let handedOff = false;
  let reached = false;
  for (let beat = 0; beat < 140; beat += 1) {
    gotosThisBeat = 0;
    const result = await runStageBeat(stage, bot, state, executeAction, logs);
    if (/near-pool window/.test(result.message || "")) {
      handedOff = true;
    }
    const position = bot.entity.position;
    if (Math.hypot(position.x - BEACON.x, position.z - BEACON.z) <= 20) {
      reached = true;
      break;
    }
    if (!state._portalLavaBeacon && handedOff) break;
  }
  const final = bot.entity.position;
  assert.equal(reached || handedOff, true, `the bot reaches the real lake shore: @${final.x},${final.y},${final.z} logs=${JSON.stringify(logs.slice(-8))}`);
  assert.ok(Math.hypot(final.x - BEACON.x, final.z - BEACON.z) <= 21, `the final stance is at the near-pool window: @${final.x},${final.y},${final.z}`);
  assert.equal(waterEntries, 0, "the body never steps into a water cell");
  assert.equal(maxGotos <= 2, true, `gotoBudget stays <=2 per stage step, max ${maxGotos}`);
  assert.ok(
    logs.some((line) => /beaconHop=null water-blocked .* -> flank/.test(line)),
    `the water-blocked direct ray logs a flank: ${JSON.stringify(logs.filter((line) => /water-blocked|beacon/.test(line)).slice(0, 6))}`
  );
  assert.equal(
    logs.some((line) => /dry causeway block|dry causeway crossed|water-blocked -> bridge/.test(line)),
    true,
    `the causeway is used for the real bay: ${JSON.stringify(logs.filter((line) => /bridge|causeway/.test(line)).slice(0, 6))}`
  );
  const liveBridge = state._portalLavaCourse?.beaconWater?.bridge;
  assert.equal(
    liveBridge == null || Number(liveBridge.waterY) === 62,
    true,
    `every causeway block sits on the real water surface y=62: ${JSON.stringify(liveBridge)}`
  );
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "the iron pickaxe never takes causeway wear");
  const cobble = bot.inventory.items().find((entry) => entry.name === "cobblestone");
  assert.equal(Number(cobble?.count) < 64, true, `real causeway blocks were consumed: ${JSON.stringify(cobble)}`);
});

// ---------------------------------------------------------------------------
// ring=0 around the real exit: bearings 3,4,5 project to (144,187), (136,167)
// and (144,147), all inside the y=62 bay. They must leave baseSweepPending
// instead of returning as a 60s defer that drags the scout east again.
// ---------------------------------------------------------------------------
test("m2j8 ring-0 water sectors 3/4/5 are water_blocked and leave baseSweepPending", () => {
  const world = loadRegionWorld();
  const bot = makeKitBot(world, START);
  const me = bot.entity.position;
  const now = Date.now();
  assert.equal(surfaceColumn(bot, 144, 187, me.y)?.water, true, "bearing 3 control point is real water");
  assert.equal(surfaceColumn(bot, 136, 167, me.y)?.water, true, "bearing 4 control point is real water");
  assert.equal(surfaceColumn(bot, 144, 147, me.y)?.water, true, "bearing 5 control point is real water");
  const covered = {};
  for (const bearing of [0, 1, 2, 6, 7]) covered[`0:${bearing}`] = now;
  const course = {
    origin: { x: 164, y: 65, z: 167 },
    anchor: { x: 164, y: 65, z: 167 },
    ring: 0,
    slot: 0,
    heading: 0,
    stretch: 0,
    visited: {},
    failed: {},
    sectors: {},
    sweep: covered,
    sweepFailed: {},
    sweepDeferred: {},
    sweepWater: {},
    sweepWaterFails: {},
    beaconWater: null,
  };
  assert.equal(baseSweepPending(course), true, "the three wet base sectors are pending before the check");
  const logs = [];
  const target = sweepTargetFor(bot, course, me, (line) => logs.push(line));
  assert.equal(target === null || Number(target.ring) >= 1, true, `ring 0 never returns a water sector: ${JSON.stringify(target)}`);
  for (const bearing of [3, 4, 5]) {
    const key = `0:${bearing}`;
    assert.ok(Number(course.sweepWater[key]) > Date.now(), `sector ${key} is water_blocked: ${JSON.stringify(course.sweepWater)}`);
    assert.equal(Number(course.sweepDeferred[key]) || 0, 0, `sector ${key} is not parked on the 60s defer: ${JSON.stringify(course.sweepDeferred)}`);
    assert.equal(Number(course.sweep[key]) || 0, 0, `sector ${key} is not falsely marked covered`);
    assert.ok(Number(course.sweepWater[key]) > Date.now() + SHORELINE_WATER_TTL_MS - 60000, "the waiver carries a real TTL");
  }
  assert.equal(baseSweepPending(course), false, `the water sectors leave baseSweepPending: ${JSON.stringify(course.sweepWater)}`);
  assert.ok(
    logs.some((line) => /sector bearing=[345] ring=0 water_blocked/.test(line)),
    `the waiver is logged: ${JSON.stringify(logs)}`
  );
  const again = sweepTargetFor(bot, course, me, (line) => logs.push(line));
  assert.equal(again === null || Number(again.ring) >= 1, true, `a second evaluation does not boomerang to ring 0: ${JSON.stringify(again)}`);
  assert.equal(baseSweepPending(course), false, "the waiver holds on the next evaluation");
});

// ---------------------------------------------------------------------------
// Isolated causeway: a 20-block channel across the whole loaded strip. The
// flank fan has no dry cell (every ±30..±120 degree stand at 10-18m is water),
// so the only route is the 1-block cobble bridge placed face by face.
// ---------------------------------------------------------------------------
function flatChannelWorld(width = 20) {
  const columns = new Map();
  const column = (cx, cz) => {
    const key = `${cx},${cz}`;
    let col = columns.get(key);
    if (!col) {
      col = new Chunk({ minY: -64, worldHeight: 384 });
      columns.set(key, col);
    }
    return col;
  };
  const setBlock = (x, y, z, name) => {
    const cx = Math.floor(x / 16);
    const cz = Math.floor(z / 16);
    column(cx, cz).setBlockStateId(new Vec3(x - cx * 16, y, z - cz * 16), registry.blocksByName[name].defaultState);
  };
  for (let x = -40; x <= 40; x += 1) {
    for (let z = -10; z <= 34; z += 1) {
      // A 20-block channel across the whole strip. The only dry launch point is
      // a 3-wide spit at z=-1; every 10-18m fan stand from it is water or a
      // backwards bank (refused by the Bug2 along-line test).
      if (z >= 0 && z < width) {
        setBlock(x, 63, z, "water");
      } else if (z === -1 && Math.abs(x) > 1) {
        setBlock(x, 63, z, "water");
      } else {
        setBlock(x, 63, z, "stone");
      }
    }
  }
  return {
    getColumn: (cx, cz) => columns.get(`${cx},${cz}`) || null,
    setBlock,
  };
}

test("m2j8 a continuous 20-block river is crossed by a dry face-placed cobble causeway with zero water steps", async () => {
  const world = flatChannelWorld(20);
  const bot = makeKitBot(world, { x: 0.5, y: 64, z: -0.5 });
  const course = {};
  const beacon = { x: 0, y: 64, z: 32, key: "test,river" };
  const dryCell = (x, z, hint) => {
    const y = surfaceY(bot, x, z);
    if (y == null) return null;
    if (Math.abs(y - 64) > 3) return null;
    return { x, y, z };
  };
  assert.equal(flankHop(bot, course, bot.entity.position, beacon, { dryCell }), null, "the fan has no dry stand across the channel");
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2j8-bridge");
  const ctx = { control, token };
  const steps = [];
  const waterEntries = [];
  let done = false;
  try {
    for (let step = 0; step < 30; step += 1) {
      const placed = await bridgeStep(bot, ctx, course, bot.entity.position, beacon, { minCobble: 32, maxWidth: 28 });
      assert.ok(placed, `bridge step ${step + 1} returns a verdict`);
      if (placed.done) {
        done = true;
        break;
      }
      assert.equal(placed.ok, true, `bridge step ${step + 1} places a block: ${JSON.stringify(placed)}`);
      assert.equal(placed.face.y, 0, "the placement uses a horizontal side face");
      assert.equal(Math.abs(placed.face.x) + Math.abs(placed.face.z), 1, "the side face is one axis step");
      const reference = realBlockAt(world, new Vec3(placed.reference.x, placed.reference.y, placed.reference.z));
      assert.equal(reference?.boundingBox, "block", `the reference face is a solid support block: ${JSON.stringify(placed.reference)}`);
      const under = realBlockAt(world, new Vec3(placed.hop.x, placed.hop.y - 1, placed.hop.z));
      assert.equal(under?.boundingBox, "block", "the block under the next cell is confirmed solid before the step");
      const feet = realBlockAt(world, new Vec3(placed.hop.x, placed.hop.y, placed.hop.z));
      assert.notEqual(feet?.name, "water", "the next cell is dry");
      steps.push(placed);
      bot.entity.position = new Vec3(placed.hop.x + 0.5, placed.hop.y, placed.hop.z + 0.5);
      const landed = realBlockAt(world, new Vec3(placed.hop.x, placed.hop.y, placed.hop.z));
      if (landed?.name === "water") waterEntries.push(placed.hop);
    }
  } finally {
    control.release(token);
  }
  assert.equal(done, true, `the causeway reaches the far bank after ${steps.length} blocks`);
  assert.equal(steps.length >= 18, true, `the full 20-block channel is bridged, placed ${steps.length}`);
  assert.equal(waterEntries.length, 0, "no step lands in water");
  const final = bot.entity.position;
  assert.ok(final.z >= 19, `the bot stands on the far bank side: @${final.x},${final.y},${final.z}`);
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "the bridge spends zero iron_pickaxe durability");
  const cobble = bot.inventory.items().find((entry) => entry.name === "cobblestone");
  assert.equal(Number(cobble?.count), 64 - steps.length, "each causeway block consumes exactly one cobblestone");
});

// ---------------------------------------------------------------------------
// #18P reproduction: the scout stalled around (169,67,163), 67m / 4 chunks from
// the real 107,61,188 lake, and logged NOT ONE `[pool] far beacon` line. The
// root cause (Step 0) is that the 225-chunk far scan never completed inside a
// moving scout's slice window, so `if (!pick) return null` fired silently every
// beat and the ring sweep/boomerang owned the movement. This test starts from
// that exact stance on the real split3 chunks: the scan must capture the lake
// in <=6 calls, an active beacon must never be pre-empted by a boomerang, and
// the body must cross to the west shore in <=25 dry hops with zero water steps.
// ---------------------------------------------------------------------------
const START_18P = { x: 169.5, y: 67, z: 163.5 };
test("m2j10 #18P from (169,67,163) the far beacon captures 107,61,188 in <=6 calls and owns the crossing over any boomerang", async () => {
  const world = loadRegionWorld();
  const bot = makeKitBot(world, START_18P);
  const me = bot.entity.position;
  assert.equal(surfaceColumn(bot, 169, 163, me.y)?.water, false, "the #18P stance is dry bank");
  const startDist = Math.hypot(me.x - BEACON.x, me.z - BEACON.z);
  assert.ok(startDist <= 68, `the #18P stance is ~67m from the lake: ${startDist.toFixed(1)}m`);

  const beaconState = {};
  const beaconLogs = [];
  let calls = 0;
  for (; calls < 12; calls += 1) {
    farLavaBeacon(bot, beaconState, me, (line) => beaconLogs.push(line));
    if (beaconState._portalLavaBeacon) break;
  }
  const beacon = beaconState._portalLavaBeacon;
  assert.ok(beacon, `the far scan finds the #18P lake: ${JSON.stringify(beaconLogs)}`);
  assert.equal(calls + 1 <= 6, true, `the beacon is captured in <=6 calls, took ${calls + 1}`);
  assert.ok(Math.hypot(beacon.x - BEACON.x, beacon.z - BEACON.z) <= 3, `the beacon is the real 107,61,188 lake: ${JSON.stringify(beacon)}`);
  assert.ok(
    beaconLogs.some((line) => /^\[pool\] far beacon .* pos=107,61,188 n=\d+ dist=\d+m/.test(line)),
    `the acquisition is logged: ${JSON.stringify(beaconLogs)}`
  );

  // The #18P course still has every base sector pending: unvisited internal and
  // water sectors that can trigger a boomerang. The active beacon must outrank
  // that sweep and drive the crossing.
  const state = beaconState;
  state._portalLavaCourse = {
    origin: { x: 169, y: 67, z: 163 },
    anchor: { x: 169, y: 67, z: 163 },
    ring: 0, slot: 0, heading: 0, stretch: 0,
    visited: {}, failed: {}, sectors: {}, hops: {}, cover: {},
    sweep: {}, sweepFailed: {}, sweepDeferred: {}, sweepWater: {}, sweepWaterFails: {}, boomerangs: {},
    beaconWater: null, sweepTarget: null, sweepLock: false,
  };
  const stage = createOverworldPortalStage();
  const logs = [];
  let gotosThisBeat = 0;
  let maxGotos = 0;
  const hops = [];
  let waterEntries = 0;
  const executeAction = async (_bot, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    gotosThisBeat += 1;
    if (gotosThisBeat > maxGotos) maxGotos = gotosThisBeat;
    const from = bot.entity.position;
    const destination = { x: action.x, y: action.y, z: action.z };
    if (!dryRoute(bot, from, destination)) return { ok: false, message: "no path" };
    const feet = realBlockAt(world, new Vec3(Math.floor(action.x), Math.floor(action.y), Math.floor(action.z)));
    if (feet?.name === "water" || feet?.name === "flowing_water") {
      waterEntries += 1;
      return { ok: false, message: "water" };
    }
    hops.push({ ...destination, from: { x: from.x, y: from.y, z: from.z } });
    bot.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };

  let handedOff = false;
  let reached = false;
  for (let beat = 0; beat < 80; beat += 1) {
    gotosThisBeat = 0;
    const result = await runStageBeat(stage, bot, state, executeAction, logs);
    if (/near-pool window/.test(result.message || "")) handedOff = true;
    const position = bot.entity.position;
    if (Math.hypot(position.x - BEACON.x, position.z - BEACON.z) <= 25) {
      reached = true;
      break;
    }
    if (!state._portalLavaBeacon && handedOff) break;
  }
  const final = bot.entity.position;
  assert.equal(reached || handedOff, true, `the bot reaches the real lake's west bank: @${final.x},${final.y},${final.z} logs=${JSON.stringify(logs.slice(-8))}`);
  assert.ok(Math.hypot(final.x - BEACON.x, final.z - BEACON.z) <= 26, `the final stance is on the lake's west bank: @${final.x},${final.y},${final.z}`);
  assert.equal(hops.length <= 25, true, `the crossing takes <=25 dry hops, took ${hops.length}`);
  assert.equal(
    logs.some((line) => /\[scout\] boomerang/.test(line)),
    false,
    `an active beacon is never pre-empted by a boomerang: ${JSON.stringify(logs.filter((line) => /boomerang/.test(line)).slice(0, 6))}`
  );
  assert.equal(waterEntries, 0, "the body never steps into a water cell");
  assert.equal(maxGotos <= 2, true, `gotoBudget stays <=2 per stage step, max ${maxGotos}`);
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "the crossing spends zero iron_pickaxe durability");
});

// ---------------------------------------------------------------------------
// #18P outer-ring boomerang trap: the scout kept re-selecting outer-ring bay
// sectors nine times. On the real split3 chunks ring-1 bearing 2 (164,223) is
// open water and ring-1 bearing 3 (124,207) is a dry bay edge the heading keeps
// re-entering. m2j10 closes a water-covered outer sector and any sector that
// already boomeranged more than once, instead of looping forever.
// ---------------------------------------------------------------------------
test("m2j10 outer-ring water sector and an over-limit boomerang sector are water_blocked instead of re-selected", () => {
  const world = loadRegionWorld();
  const bot = makeKitBot(world, { x: 164.5, y: 65, z: 167.5 });
  const me = bot.entity.position;
  const hint = me.y;

  const waterEdge = sectorWaterCovered(bot, 164, 223, hint);
  assert.equal(waterEdge.centerWater, true, "ring-1 b2 control point is real water");
  assert.equal(waterEdge.covered, true, "ring-1 b2 is a fully water-covered outer sector");
  assert.equal(surfaceColumn(bot, 124, 207, hint)?.water, false, "ring-1 b3 is a dry bay-edge sector");

  const now = Date.now();
  const sweep = {};
  for (let b = 0; b < 8; b += 1) sweep[`0:${b}`] = now;
  for (let b = 0; b < 8; b += 1) if (b !== 2 && b !== 3) sweep[`1:${b}`] = now;
  for (let b = 0; b < 8; b += 1) sweep[`2:${b}`] = now;
  const course = {
    origin: { x: 164, y: 65, z: 167 },
    anchor: { x: 164, y: 65, z: 167 },
    ring: 2, slot: 0, heading: 0, stretch: 0,
    visited: {}, failed: {}, sectors: {},
    sweep,
    sweepFailed: {},
    sweepDeferred: {},
    sweepWater: {},
    sweepWaterFails: {},
    // Ring-1 b3 already boomeranged twice (limit is one retry).
    boomerangs: { "1:3": 2 },
    beaconWater: null,
    sweepTarget: null,
    sweepLock: false,
  };
  const logs = [];
  const target = sweepTargetFor(bot, course, me, (line) => logs.push(line));
  assert.equal(
    target === null || !((target.ring === 1 && target.bearing === 2) || (target.ring === 1 && target.bearing === 3)),
    true,
    `the sweep never returns a water/boomerang outer sector: ${JSON.stringify(target)}`
  );
  assert.ok(Number(course.sweepWater["1:2"]) > Date.now(), `ring-1 b2 (water) is closed: ${JSON.stringify(course.sweepWater)}`);
  assert.ok(Number(course.sweepWater["1:3"]) > Date.now(), `ring-1 b3 is closed after its boomerang retries: ${JSON.stringify(course.sweepWater)}`);
  assert.ok(Number(course.sweepWater["1:3"]) > Date.now() + SHORELINE_WATER_TTL_MS - 60000, "the waiver carries a real TTL");
  assert.ok(logs.some((line) => /sector bearing=2 ring=1 water_blocked \(control point is water\)/.test(line)), `the outer water sector is logged: ${JSON.stringify(logs)}`);
  assert.ok(logs.some((line) => /sector bearing=3 ring=1 water_blocked \(2 boomerangs\)/.test(line)), `the boomerang limit is logged: ${JSON.stringify(logs)}`);

  let reselected = 0;
  for (let i = 0; i < 12; i += 1) {
    const again = sweepTargetFor(bot, course, me, (line) => logs.push(line));
    if (again && ((again.ring === 1 && again.bearing === 2) || (again.ring === 1 && again.bearing === 3))) reselected += 1;
  }
  assert.equal(reselected, 0, "no closed outer sector returns after the waiver (bounded boomerangs)");
});
