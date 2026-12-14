// m2j9 ascent contract — honest 1.21.1 fixtures on one mutable prismarine world.
//
// #18J: the 1x2 stair reached y=37 under the split3 bay, the cap above the head
// was water/gravel, and every lateral probe answered "no lateral retreat" for
// four minutes (20 surface-ascent-blocked beats). The contract here is the new
// maneuver ladder: step back down the dug shaft, cut a guarded 1x2 tunnel to
// the loaded dry edge, restart the shaft, and never break into the aquifer.
//
// No teleport: every move is the stage's own goto action, executed only when
// the destination 1x2 body is open and dry. Digs are real block-state writes on
// the same mutable chunk column the next blockAt reads back.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineBlockFactory = requireFromTest("prismarine-block");
const prismarineNbt = requireFromTest("prismarine-nbt");
const bitArrayFactory = requireFromTest("prismarine-chunk/src/pc/common/BitArrayNoSpan");

import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { createOverworldPortalStage, skyExit } from "../src/stages/overworld/portal.js";

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const Block = prismarineBlockFactory(registry);
const AIR_RE = /^(air|cave_air|void_air)$/;
const WATER_RE = /^(water|flowing_water|bubble_column)$/;
const LAVA_RE = /^(lava|flowing_lava)$/;
const GRAVEL_RE = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel)$/;

function keyOf(x, y, z) {
  return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
}

function makeSyntheticWorld(bounds = { min: -20, max: 20, groundY: 63 }) {
  const asyncWorld = new World(null, null);
  const world = asyncWorld.sync;
  const columns = new Map();
  function column(cx, cz) {
    const key = `${cx},${cz}`;
    let col = columns.get(key);
    if (!col) {
      col = new Chunk({ minY: -64, worldHeight: 384 });
      asyncWorld.setLoadedColumn(cx, cz, col);
      columns.set(key, col);
    }
    return col;
  }
  function set(x, y, z, name, { sky = false } = {}) {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const cx = Math.floor(bx / 16);
    const cz = Math.floor(bz / 16);
    const col = column(cx, cz);
    const local = new Vec3(bx - cx * 16, by, bz - cz * 16);
    col.setBlockStateId(local, registry.blocksByName[name].defaultState);
    if (sky) col.setSkyLight(local, 15);
  }
  function fill(x0, y0, z0, x1, y1, z1, name, opts = {}) {
    for (let x = Math.floor(x0); x <= Math.floor(x1); x += 1) {
      for (let y = Math.floor(y0); y <= Math.floor(y1); y += 1) {
        for (let z = Math.floor(z0); z <= Math.floor(z1); z += 1) set(x, y, z, name, opts);
      }
    }
  }
  function blockAt(position) {
    const x = Math.floor(position.x);
    const y = Math.floor(position.y);
    const z = Math.floor(position.z);
    const cx = Math.floor(x / 16);
    const cz = Math.floor(z / 16);
    const col = columns.get(`${cx},${cz}`);
    if (!col) return null;
    const block = col.getBlock(new Vec3(x - cx * 16, y, z - cz * 16));
    if (block) block.position = new Vec3(x, y, z);
    return block;
  }
  const lo = Math.floor(bounds.min / 16);
  const hi = Math.floor(bounds.max / 16);
  for (let cx = lo; cx <= hi; cx += 1) {
    for (let cz = lo; cz <= hi; cz += 1) column(cx, cz);
  }
  // Base land: solid stone to groundY, open sky above with real sky light so
  // skyExit is decided by the world, never by a test flag.
  fill(bounds.min, -63, bounds.min, bounds.max, bounds.groundY, bounds.max, "stone");
  fill(bounds.min, bounds.groundY + 1, bounds.min, bounds.max, bounds.groundY + 32, bounds.max, "air", { sky: true });
  return { asyncWorld, world, set, fill, blockAt, column };
}

function item(name, count = 1, extra = {}) {
  return {
    name,
    count,
    type: registry.itemsByName[name]?.id ?? 1,
    slot: -1,
    metadata: 0,
    nbt: null,
    maxDurability: registry.itemsByName[name]?.maxDurability,
    durabilityUsed: 0,
    ...extra,
  };
}

function makeBot(world, position, inventory) {
  const slots = Array(46).fill(null);
  let slot = 9;
  for (const stack of inventory) {
    slots[slot] = { ...stack, slot };
    slot += 1;
  }
  const bot = new EventEmitter();
  bot.username = "m2j9";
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
  bot.blockAt = (pos) => world.blockAt(pos);
  bot.findBlocks = () => [];
  bot.findBlock = () => null;
  bot.placeBlock = async (reference, face) => {
    const target = new Vec3(
      Math.floor(reference.position.x + face.x),
      Math.floor(reference.position.y + face.y),
      Math.floor(reference.position.z + face.z)
    );
    const held = bot.heldItem?.name || "cobblestone";
    world.set(target.x, target.y, target.z, held);
    if (!bot.inventory.remove(held, 1)) throw new Error(`no ${held} in the bag`);
  };
  bot.equip = async (stack) => { bot.heldItem = stack; };
  bot.lookAt = async () => {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = {
    movements: { canDig: false },
    goal: null,
    setGoal(goal) { this.goal = goal; },
    goto() { return Promise.resolve(); },
    stop() { this.goal = null; },
  };
  bot.registry = registry;
  bot.world = { getColumn: (cx, cz) => world.world.getColumn(cx, cz) };
  return bot;
}

// One executor shared by all three fixtures: it verifies the destination body
// is open before any goto (no teleport), refuses water/lava/gravel cuts, and
// records every real dig plus the exact held tool.
function makeExecutor(bot, world, stats) {
  return async (_bot, action) => {
    if (action.type === "equip") {
      const found = bot.inventory.items().find((entry) => entry.name === action.item);
      if (!found) return { ok: false, message: `no ${action.item}` };
      bot.heldItem = found;
      stats.equips.push(action.item);
      return { ok: true, message: "equipped" };
    }
    if (action.type === "dig" || action.type === "mine") {
      const block = world.blockAt({ x: action.x, y: action.y, z: action.z });
      if (!block) return { ok: false, message: "unloaded dig cell" };
      const name = String(block.name || "").replace(/^minecraft:/, "");
      if (WATER_RE.test(name) || LAVA_RE.test(name)) {
        stats.breaches.push({ kind: name, x: action.x, y: action.y, z: action.z });
        return { ok: false, message: "fluid breach" };
      }
      if (GRAVEL_RE.test(name)) {
        stats.collapses.push({ kind: name, x: action.x, y: action.y, z: action.z });
        return { ok: false, message: "gravity block cut" };
      }
      if (bot.heldItem?.name === "iron_pickaxe") {
        stats.ironDigs += 1;
        bot.heldItem.durabilityUsed = (Number(bot.heldItem.durabilityUsed) || 0) + 1;
      }
      world.set(action.x, action.y, action.z, "air");
      stats.digs.push({ x: action.x, y: action.y, z: action.z, name, pick: bot.heldItem?.name || "hand" });
      return { ok: true, message: "dug" };
    }
    if (action.type === "goto") {
      const feet = world.blockAt({ x: action.x, y: action.y, z: action.z });
      const head = world.blockAt({ x: action.x, y: action.y + 1, z: action.z });
      if (!feet || !head) return { ok: false, message: "goto outside the loaded world" };
      if (!AIR_RE.test(feet.name) || !AIR_RE.test(head.name)) {
        stats.blockedMoves.push({ x: action.x, y: action.y, z: action.z, feet: feet.name, head: head.name });
        return { ok: false, message: "goto body is solid" };
      }
      stats.gotos.push({ x: action.x, y: action.y, z: action.z });
      stats.beatGotos += 1;
      bot.entity.position = new Vec3(action.x, action.y, action.z);
      return { ok: true, message: "went" };
    }
    if (action.type === "place") {
      world.set(action.x, action.y, action.z, action.item || "cobblestone");
      return { ok: true, message: "placed" };
    }
    return { ok: true, message: `${action.type} ok` };
  };
}

async function runBeat(stage, bot, state, executeAction) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2j9-test");
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    const result = await stage.step(bot, {
      bot,
      state,
      control,
      token,
      snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
      log: (line) => logs.push(String(line)),
      executeAction,
    });
    return { result, logs };
  } finally {
    control.release(token);
    tracker.detach();
  }
}

function feetBlock(world, bot) {
  return world.blockAt({ x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z });
}

function ascentKit() {
  return [
    item("stone_pickaxe"),
    item("stone_pickaxe"),
    item("iron_pickaxe"),
    item("cobblestone", 64),
    item("cooked_beef", 4),
    item("bucket"),
    item("water_bucket"),
    item("flint_and_steel"),
  ];
}

function newStats() {
  return { gotos: [], beatGotos: 0, digs: [], equips: [], breaches: [], collapses: [], blockedMoves: [], ironDigs: 0 };
}

function assertSafety(stats, bot) {
  assert.equal(stats.breaches.length, 0, `no water/lava cell is ever dug: ${JSON.stringify(stats.breaches)}`);
  assert.equal(stats.collapses.length, 0, `no gravel/sand cell is ever cut: ${JSON.stringify(stats.collapses)}`);
  assert.equal(stats.blockedMoves.length, 0, `every goto lands in an open dry body: ${JSON.stringify(stats.blockedMoves)}`);
  assert.equal(bot.inventory.items().find((entry) => entry.name === "iron_pickaxe")?.durabilityUsed || 0, 0, "iron_pickaxe wear stays 0");
  assert.equal(stats.ironDigs, 0, "the ascent/tunnel never hands the reserved iron pick a block");
}

// ---------------------------------------------------------------------------
// #18J trap: a 12x12 gravel+water cap at y=39..42 over the y=37 stair top,
// solid stone on every side. The old ladder answered "no lateral retreat".
// ---------------------------------------------------------------------------
test("m2j9 #18J 12x12 gravel+water cap: step-back, guarded lateral tunnel beyond the cap, dry sky", async () => {
  const world = makeSyntheticWorld({ min: -20, max: 20, groundY: 63 });
  world.fill(0, 30, 0, 0, 38, 0, "air", { sky: false });
  world.fill(-6, 39, -6, 6, 40, 6, "gravel");
  world.fill(-6, 41, -6, 6, 42, 6, "water");
  // A hidden 2-high aquifer wall two cells east of the step-back level: the
  // east (primary dry-edge) plan must be refused by the six-neighbour check, and
  // only a disabled guard may ever cut into it.
  world.set(2, 35, 0, "water");
  world.set(2, 36, 0, "water");
  const bot = makeBot(world, { x: 0.5, y: 37, z: 0.5 }, ascentKit());
  const stage = createOverworldPortalStage();
  const state = {};
  const stats = newStats();
  const executeAction = makeExecutor(bot, world, stats);
  const logLines = [];
  let blockedStreak = 0;
  let maxBlockedStreak = 0;
  for (let beat = 0; beat < 30; beat += 1) {
    stats.beatGotos = 0;
    const { result, logs } = await runBeat(stage, bot, state, executeAction);
    logLines.push(...logs);
    assert.ok(stats.beatGotos <= 2, `gotoBudget <= 2 per stage beat, beat ${beat + 1} used ${stats.beatGotos}`);
    const blocked = result.status === "blocked" && result.reason === "surface-ascent-blocked";
    blockedStreak = blocked ? blockedStreak + 1 : 0;
    maxBlockedStreak = Math.max(maxBlockedStreak, blockedStreak);
    if (skyExit(bot, bot.entity.position)) break;
  }
  assert.equal(maxBlockedStreak < 3, true, `never three consecutive surface-ascent-blocked beats (max ${maxBlockedStreak})`);
  assert.equal(skyExit(bot, bot.entity.position), true, `the bot reaches dry open sky at ${JSON.stringify(bot.entity.position)}`);
  const feet = feetBlock(world, bot);
  assert.equal(WATER_RE.test(feet?.name || ""), false, `the landing cell is dry, got ${feet?.name}`);
  assert.ok(Math.abs(bot.entity.position.x) > 6 || Math.abs(bot.entity.position.z) > 6, `the exit column is beyond the 12x12 cap: ${JSON.stringify(bot.entity.position)}`);
  assert.ok(logLines.some((line) => /\[ascent\] step-back \d+m/.test(line)), `the step-back phase is logged: ${JSON.stringify(logLines.filter((l) => /ascent/.test(l)))}`);
  assert.ok(logLines.some((line) => /\[ascent\] lateral-tunnel dir=\w+ dist=\d+/.test(line)), "the lateral tunnel is logged with dir/distance");
  assert.ok(logLines.some((line) => /\[ascent\] restart-shaft @/.test(line)), "the fresh shaft is logged");
  assertSafety(stats, bot);
});

// ---------------------------------------------------------------------------
// Under the bay: water directly above the shaft at y=62, a dry loaded bank 14m
// east. The tunnel must take the east vector, not the water centre.
// ---------------------------------------------------------------------------
test("m2j9 a bay over the shaft biases the 1x2 tunnel east to the loaded dry bank and lands dry", async () => {
  const world = makeSyntheticWorld({ min: -24, max: 24, groundY: 62 });
  // The bay floor is y=47; water fills 48..62 for x=-8..13, z=-8..8.
  world.fill(-8, 48, -8, 13, 62, 8, "water");
  // Outside the bay the land continues at the same height with a grass cap.
  world.fill(-24, 48, -24, 24, 62, 24, "stone");
  world.fill(-8, 48, -8, 13, 62, 8, "water");
  world.fill(-24, 63, -24, 24, 63, 24, "grass_block");
  // Re-open the bay surface (the grass fill covered it) and the sky above.
  world.fill(-8, 48, -8, 13, 62, 8, "water");
  world.fill(-8, 63, -8, 13, 63, 8, "air", { sky: true });
  world.fill(-8, 64, -8, 13, 64, 8, "air", { sky: true });
  world.fill(0, 30, 0, 0, 37, 0, "air", { sky: false });
  const bot = makeBot(world, { x: 0.5, y: 37, z: 0.5 }, ascentKit());
  const stage = createOverworldPortalStage();
  const state = {};
  const stats = newStats();
  const executeAction = makeExecutor(bot, world, stats);
  const logLines = [];
  let maxBlockedStreak = 0;
  let blockedStreak = 0;
  for (let beat = 0; beat < 30; beat += 1) {
    stats.beatGotos = 0;
    const { result, logs } = await runBeat(stage, bot, state, executeAction);
    logLines.push(...logs);
    assert.ok(stats.beatGotos <= 2, `gotoBudget <= 2 per stage beat, beat ${beat + 1} used ${stats.beatGotos}`);
    const blocked = result.status === "blocked" && result.reason === "surface-ascent-blocked";
    blockedStreak = blocked ? blockedStreak + 1 : 0;
    maxBlockedStreak = Math.max(maxBlockedStreak, blockedStreak);
    if (skyExit(bot, bot.entity.position)) break;
  }
  assert.equal(maxBlockedStreak < 3, true, `never three consecutive surface-ascent-blocked beats (max ${maxBlockedStreak})`);
  assert.equal(skyExit(bot, bot.entity.position), true, `the bot exits under dry sky at ${JSON.stringify(bot.entity.position)}`);
  assert.ok(bot.entity.position.x >= 14, `the exit column is the east dry bank, x=${bot.entity.position.x}`);
  const feet = feetBlock(world, bot);
  assert.equal(WATER_RE.test(feet?.name || ""), false, `the landing cell is dry, got ${feet?.name}`);
  const tunnel = logLines.filter((line) => /\[ascent\] lateral-tunnel/.test(line));
  assert.ok(tunnel.length >= 1, `the maneuver is logged: ${JSON.stringify(logLines.filter((l) => /ascent/.test(l)))}`);
  assert.equal(tunnel.every((line) => /dir=east/.test(line)), true, `every tunnel uses the east dry-bank vector: ${JSON.stringify(tunnel)}`);
  assertSafety(stats, bot);
});

// ---------------------------------------------------------------------------
// Real split3 chunk (8,3): the exact #18J colony. The checkpoint file is read
// into mutable Chunk columns; the already-dug #18J shaft is carved in memory
// (the run had it), then the real bay above 133,37,50 decides the route.
// ---------------------------------------------------------------------------
const REGION_PATH = fileURLToPath(new URL("../../checkpoints/split3_surface_ready/speedrun1/region/r.0.0.mca", import.meta.url));
let realColumns = null;

function realColumn(cx, cz) {
  if (!realColumns) realColumns = new Map();
  const key = `${cx},${cz}`;
  if (realColumns.has(key)) return realColumns.get(key);
  if (!fs.existsSync(REGION_PATH)) {
    realColumns.set(key, null);
    return null;
  }
  const buffer = fs.readFileSync(REGION_PATH);
  const index = (cx & 31) + (cz & 31) * 32;
  const offset = buffer.readUIntBE(index * 4, 3) * 4096;
  let column = null;
  if (offset) {
    const length = buffer.readUInt32BE(offset);
    const compression = buffer[offset + 4];
    const data = buffer.subarray(offset + 5, offset + 4 + length);
    const raw = compression === 1 ? zlib.gunzipSync(data) : compression === 2 ? zlib.inflateSync(data) : data;
    const { value } = prismarineNbt.parseUncompressed(raw, "big");
    column = new Chunk({ minY: -64, worldHeight: 384 });
    const stateIdOf = (entry) => {
      const name = String(entry.Name.value).replace(/^minecraft:/, "");
      const props = entry.Properties
        ? Object.fromEntries(Object.entries(entry.Properties.value).map(([key2, value2]) => [key2, value2.value]))
        : {};
      return Block.fromProperties(name, props, 0).stateId;
    };
    for (const section of value.sections.value.value) {
      const sy = Number(section.Y.value);
      const states = section.block_states?.value;
      if (!states) continue;
      const palette = states.palette.value.value.map(stateIdOf);
      column.sections[sy + 4] = palette.length === 1
        ? Chunk.section.fromLocalPalette({ palette, data: null })
        : Chunk.section.fromLocalPalette({
          palette,
          data: bitArrayFactory.fromLongArray(states.data.value, Math.max(4, Math.ceil(Math.log2(palette.length)))),
        });
      if (section.SkyLight) {
        try {
          column._loadSkyLightNibbles(sy, Buffer.from(section.SkyLight.value));
        } catch {
          /* a section without light data stays dark; skyExit decides honestly */
        }
      }
    }
  }
  realColumns.set(key, column);
  return column;
}

function makeRealWorld() {
  return {
    set(x, y, z, name) {
      const bx = Math.floor(x);
      const by = Math.floor(y);
      const bz = Math.floor(z);
      const cx = Math.floor(bx / 16);
      const cz = Math.floor(bz / 16);
      const column = realColumn(cx, cz);
      if (!column) return;
      column.setBlockStateId(new Vec3(bx - cx * 16, by, bz - cz * 16), registry.blocksByName[name].defaultState);
      if (AIR_RE.test(name)) {
        try { column.setSkyLight(new Vec3(bx - cx * 16, by, bz - cz * 16), 15); } catch { /* light is best-effort */ }
      }
    },
    blockAt(position) {
      const x = Math.floor(position.x);
      const y = Math.floor(position.y);
      const z = Math.floor(position.z);
      const cx = Math.floor(x / 16);
      const cz = Math.floor(z / 16);
      const column = realColumn(cx, cz);
      if (!column) return null;
      const block = column.getBlock(new Vec3(x - cx * 16, y, z - cz * 16));
      if (block) block.position = new Vec3(x, y, z);
      return block;
    },
    asyncWorld: null,
    world: { getColumn: (cx, cz) => realColumn(cx, cz) },
  };
}

test("m2j9 real split3 (8,3): the #18J shaft at 133,37,50 reaches dry open sky on the real bay chunks", async () => {
  const world = makeRealWorld();
  const at = world.blockAt({ x: 133, y: 37, z: 50 });
  if (!at) {
    // The chunk is absent from this checkout: the synthetic traps above still
    // hold the contract, and this integration run is explicitly conditional.
    return;
  }
  // The run's own ascent shaft: the log climbed 133,33,50 -> 133,37,50. Carve
  // that already-dug 1x2 column in the in-memory copy (the file is untouched).
  for (let y = 30; y <= 38; y += 1) world.set(133, y, 50, "air");
  const bot = makeBot(world, { x: 133.5, y: 37, z: 50.5 }, ascentKit());
  const stage = createOverworldPortalStage();
  const state = {};
  const stats = newStats();
  const executeAction = makeExecutor(bot, world, stats);
  const logLines = [];
  let maxBlockedStreak = 0;
  let blockedStreak = 0;
  for (let beat = 0; beat < 40; beat += 1) {
    stats.beatGotos = 0;
    const { result, logs } = await runBeat(stage, bot, state, executeAction);
    logLines.push(...logs);
    assert.ok(stats.beatGotos <= 2, `gotoBudget <= 2 per stage beat, beat ${beat + 1} used ${stats.beatGotos}`);
    const blocked = result.status === "blocked" && result.reason === "surface-ascent-blocked";
    blockedStreak = blocked ? blockedStreak + 1 : 0;
    maxBlockedStreak = Math.max(maxBlockedStreak, blockedStreak);
    if (skyExit(bot, bot.entity.position)) break;
  }
  assert.equal(maxBlockedStreak < 3, true, `never three consecutive surface-ascent-blocked beats on the real bay (max ${maxBlockedStreak})`);
  assert.equal(skyExit(bot, bot.entity.position), true, `the real chunk ascent reaches dry open sky at ${JSON.stringify(bot.entity.position)}`);
  const feet = feetBlock(world, bot);
  assert.equal(WATER_RE.test(feet?.name || ""), false, `the real landing cell is dry, got ${feet?.name}`);
  assertSafety(stats, bot);
});
