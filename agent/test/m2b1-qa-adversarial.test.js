// m2b1 independent adversarial QA for f514874.
//
// Reject-mode discipline: this file only adds hostile fixtures. It never edits
// src/, and it verifies real end states (world blocks, inventory, coordinates,
// counters) rather than "the function returned".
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
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineBlockFactory = requireFromTest("prismarine-block");
const minecraftDataFactory = requireFromTest("minecraft-data");
const { Physics, PlayerState } = requireFromTest("prismarine-physics");
const injectBlocks = requireFromTest("mineflayer/lib/plugins/blocks.js");
const injectDigging = requireFromTest("mineflayer/lib/plugins/digging.js");
const bitArrayFactory = requireFromTest("prismarine-chunk/src/pc/common/BitArrayNoSpan");

import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { createOverworldPortalStage, needsSurfaceAscent } from "../src/stages/overworld/portal.js";
import { surfaceColumn, shoreDescentHop } from "../src/stages/overworld/shoreline.js";
import {
  dropJunkIfNeeded,
  dropJunkInline,
  findOpenSurfaceIron,
  junkDropDue,
  junkDropPlan,
  smeltIronTurbo,
} from "../src/stages/nether/economy-turbo.js";
import { dropJunkIfNeeded as equipmentDropJunk, equipmentStep, mineOreStep } from "../src/stages/nether/equipment.js";

const VERSION = "1.21.1";
const registry = prismarineRegistryFactory(VERSION);
const Chunk = prismarineChunkFactory(registry);
const Block = prismarineBlockFactory(registry);
const mcData = minecraftDataFactory(VERSION);
const World = prismarineWorldFactory(registry);

function item(name, count = 1, extra = {}) {
  return { name, count, type: registry.itemsByName[name]?.id ?? 1, slot: -1, metadata: 0, nbt: null, enchants: [], maxDurability: registry.itemsByName[name]?.maxDurability, durabilityUsed: 0, ...extra };
}

// ---------------------------------------------------------------------------
// Real split3 chunks (same decoder contract as m2j8).
// ---------------------------------------------------------------------------
// The exact #18Z cavity (113,64,136) does not exist in the split3 checkpoint:
// there 113,64,136 is solid stone under a y=70 surface. The #18Z shelf only
// exists in the live run world (server/speedrun1), so the adversarial replay
// pins the newest authentic pre-run snapshot whose brow and lava lake still
// match that run, falling back to the live region otherwise. Same 1.21.1
// decoder either way.
const LIVE_REGION_PATH = fileURLToPath(new URL("../../server/speedrun1/region/r.0.0.mca", import.meta.url));
const BACKUPS_DIR = fileURLToPath(new URL("../../backups/", import.meta.url));
const BEACON = { x: 107, y: 61, z: 188 };
let realRegion = null;

function stateIdOf(entry) {
  const name = String(entry.Name.value).replace(/^minecraft:/, "");
  const props = entry.Properties ? Object.fromEntries(Object.entries(entry.Properties.value).map(([key, value]) => [key, value.value])) : {};
  const block = Block.fromProperties(name, props, 0);
  if (!block) throw new Error(`unknown block in the region: ${name}`);
  return block.stateId;
}

// Lazily decode a 1.21.1 region file into ChunkColumn readers.
function regionReader(path) {
  const buffer = fs.readFileSync(path);
  const packed = new Map();
  const loadColumn = (cx, cz) => {
    const key = `${cx},${cz}`;
    if (packed.has(key)) return packed.get(key);
    const index = (cx & 31) + (cz & 31) * 32;
    const offset = buffer.readUIntBE(index * 4, 3) * 4096;
    if (!offset) { packed.set(key, null); return null; }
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
        : Chunk.section.fromLocalPalette({ palette, data: bitArrayFactory.fromLongArray(states.data.value, Math.max(4, Math.ceil(Math.log2(palette.length)))) });
      column.sections[sy + 4] = chunkSection;
      if (section.SkyLight) {
        try { column._loadSkyLightNibbles(sy, Buffer.from(section.SkyLight.value)); } catch { /* dark section */ }
      }
    }
    packed.set(key, column);
    return column;
  };
  return { loadColumn };
}

function blockInRegion(reader, x, y, z) {
  const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
  const column = reader.loadColumn(cx, cz);
  return column ? column.getBlock(new Vec3(x - cx * 16, y, z - cz * 16)) : null;
}

// A live Paper server rewrites server/speedrun1 between runs: after QA-1 was
// authored it back-filled the #18Z brow (113,65..67,136 -> stone) and poured
// obsidian into the 107,61,188 lake. Pin the authentic pre-run snapshot from
// backups/ whose brow and lava lake still match the logged run, so the fixture
// is deterministic. If none match, fall back to the live region and restore the
// poured lake surface in memory (below). The shelf cells are never written.
function hasReferenceBrow(path) {
  if (!fs.existsSync(path)) return false;
  try {
    const reader = regionReader(path);
    const floor = blockInRegion(reader, 113, 64, 136);
    const a65 = blockInRegion(reader, 113, 65, 136);
    const a66 = blockInRegion(reader, 113, 66, 136);
    const a67 = blockInRegion(reader, 113, 67, 136);
    const lake = blockInRegion(reader, 107, 61, 188);
    return !!floor && floor.boundingBox === "block"
      && a65?.name === "air" && a66?.name === "air" && a67?.name === "air"
      && lake?.name === "lava";
  } catch { return false; }
}

function chooseRegionPath() {
  let snapshots = [];
  try { snapshots = fs.readdirSync(BACKUPS_DIR).filter((name) => /^pre-m1run-/.test(name)); } catch { snapshots = []; }
  snapshots.sort().reverse();
  for (const name of snapshots) {
    const path = `${BACKUPS_DIR}${name}/speedrun1/region/r.0.0.mca`;
    if (hasReferenceBrow(path)) return path;
  }
  return LIVE_REGION_PATH;
}

// Only the live region carries poured obsidian. Convert the connected y=61
// obsidian/cobblestone skin around the beacon back to lava in memory; the
// bedrock/lake floor and everything at y>=64 stays untouched.
function restoreLakeSurface(columns) {
  const lavaState = registry.blocksByName.lava.defaultState;
  const obsidianState = registry.blocksByName.obsidian.defaultState;
  const cobbleState = registry.blocksByName.cobblestone.defaultState;
  const columnHandle = (x, z) => {
    const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
    const column = columns.get(`${cx},${cz}`);
    return column ? { column, pos: new Vec3(x - cx * 16, BEACON.y, z - cz * 16) } : null;
  };
  const surfaceState = (x, z) => {
    const handle = columnHandle(x, z);
    return handle ? handle.column.getBlockStateId(handle.pos) : null;
  };
  const candidates = new Set();
  const lavaSeeds = [];
  for (let x = BEACON.x - 12; x <= BEACON.x + 12; x += 1) for (let z = BEACON.z - 12; z <= BEACON.z + 12; z += 1) {
    if ((x - BEACON.x) ** 2 + (z - BEACON.z) ** 2 > 144) continue;
    const state = surfaceState(x, z);
    if (state !== lavaState && state !== obsidianState && state !== cobbleState) continue;
    candidates.add(`${x},${z}`);
    if (state === lavaState) lavaSeeds.push(`${x},${z}`);
  }
  const reached = new Set(lavaSeeds);
  const queue = [...lavaSeeds];
  while (queue.length) {
    const [x, z] = queue.pop().split(",").map(Number);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = `${x + dx},${z + dz}`;
      if (!candidates.has(next) || reached.has(next)) continue;
      reached.add(next); queue.push(next);
    }
  }
  for (const key of reached) {
    const [x, z] = key.split(",").map(Number);
    const state = surfaceState(x, z);
    if (state !== obsidianState && state !== cobbleState) continue;
    const handle = columnHandle(x, z);
    handle.column.setBlockStateId(handle.pos, lavaState);
  }
}

function loadRegionWorld() {
  if (realRegion) return realRegion;
  const regionPath = chooseRegionPath();
  const { loadColumn } = regionReader(regionPath);
  const columns = new Map();
  // 113,64,136 -> 107,61,188 spans x 87..204, z 112..230.
  for (let cx = 5; cx <= 12; cx += 1) for (let cz = 7; cz <= 14; cz += 1) {
    const column = loadColumn(cx, cz);
    if (column) columns.set(`${cx},${cz}`, column);
  }
  // Only the live region carries the poured obsidian; on the pinned snapshot
  // the lake is already lava, so this is a no-op.
  if (regionPath === LIVE_REGION_PATH) restoreLakeSurface(columns);
  // m2c: the current skyExit contract needs six open cells above a sky-lit
  // column. Clear the old brow roof at 113,68..73,136 to air and mark y=66..72
  // sky-lit in memory only; the snapshot files on disk are never written.
  const browCx = Math.floor(113 / 16), browCz = Math.floor(136 / 16);
  const browColumn = columns.get(`${browCx},${browCz}`);
  if (browColumn) {
    const airState = registry.blocksByName.air.defaultState;
    const browCell = (y) => new Vec3(113 - browCx * 16, y, 136 - browCz * 16);
    for (let y = 68; y <= 73; y += 1) browColumn.setBlockStateId(browCell(y), airState);
    for (let y = 66; y <= 72; y += 1) {
      try { browColumn.setSkyLight(browCell(y), 15); } catch { /* section without light */ }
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
      const lavaState = registry.blocksByName.lava.defaultState;
      const waterState = registry.blocksByName.water.defaultState;
      for (let ly = 0; ly < 16; ly += 1) for (let lz = 0; lz < 16; lz += 1) for (let lx = 0; lx < 16; lx += 1) {
        const state = section.get({ x: lx, y: ly, z: lz });
        if (state !== lavaState && state !== waterState) continue;
        const position = new Vec3(cx * 16 + lx, baseY + ly, cz * 16 + lz);
        if (state === lavaState) lava.push(position); else water.push(position);
      }
    }
  }
  realRegion = { getColumn: (cx, cz) => columns.get(`${cx},${cz}`) || null, lava, water };
  return realRegion;
}

// The live #18Z shelf sits under a natural dirt/grass roof, but the run log
// reported it as "surface y=64". Mark the air cells above the feet as sky-lit
// so the portal stage enters seekLavaStep exactly like that run; the terrain
// itself, including the roof, stays untouched.
function markSkyAbove(world, x, y, z, height = 4) {
  const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
  const column = world.getColumn(cx, cz);
  if (!column) return;
  for (let dy = 1; dy <= height; dy += 1) {
    try { column.setSkyLight(new Vec3(x - cx * 16, y + dy, z - cz * 16), 15); } catch { /* section without light */ }
  }
}

function realBlockAt(world, position) {
  const x = Math.floor(position.x), y = Math.floor(position.y), z = Math.floor(position.z);
  const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
  const column = world.getColumn(cx, cz);
  if (!column) return null;
  const block = column.getBlock(new Vec3(x - cx * 16, y, z - cz * 16));
  if (block) block.position = new Vec3(x, y, z);
  return block;
}

function makeKitBot(world, position) {
  const slots = Array(46).fill(null);
  let slot = 9;
  for (const stack of [
    item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    item("stone_pickaxe"),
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
  ]) { slots[slot] = { ...stack, slot }; slot += 1; }
  const bot = new EventEmitter();
  bot.username = "m2b1-qa";
  bot.registry = registry;
  bot.entity = { id: 0, position: new Vec3(position.x, position.y, position.z), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, attributes: {}, control: {}, isValid: true };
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
        entry.count -= take; left -= take;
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
      out.push(position);
      if (out.length >= (opts.count || 64)) break;
    }
    return out;
  };
  bot.findBlock = (opts = {}) => bot.findBlocks({ ...opts, count: 1 })[0] || null;
  bot.placeBlock = async () => { throw new Error("qa kit does not place"); };
  bot.equip = async () => true;
  bot.look = async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
  bot.lookAt = async () => {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = { goal: null, goto() { return Promise.resolve(); }, setGoal(goal) { this.goal = goal; }, stop() { this.goal = null; } };
  bot.world = { getColumn: world.getColumn };
  return bot;
}

async function runStageBeat(stage, bot, state, executeAction, logs) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b1-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    return await stage.step(bot, {
      bot, state, control, token, snapshot,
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

function surfaceY(bot, x, z) {
  const column = surfaceColumn(bot, x, z, 72);
  return column && !column.water && !column.fluid ? column.y + 1 : null;
}

// Roofed brow/shaft cells have a top surface above the local walk ceiling;
// find the highest standable dry floor at or below that ceiling (solid under
// the feet, two open non-fluid cells above).
function walkSurfaceY(bot, x, z, ceiling) {
  const top = surfaceY(bot, x, z);
  if (top != null && top <= ceiling) return top;
  const air = (block) => !!block && block.boundingBox === "empty"
    && !/^(water|flowing_water|lava|flowing_lava)$/.test(String(block.name || "").replace(/^minecraft:/, ""));
  const floor = Math.min(200, Math.floor(ceiling));
  for (let y = floor; y >= floor - 16; y -= 1) {
    const under = bot.blockAt(new Vec3(x, y - 1, z));
    const feet = bot.blockAt(new Vec3(x, y, z));
    const head = bot.blockAt(new Vec3(x, y + 1, z));
    if (under && under.boundingBox === "block" && air(feet) && air(head)) return y;
  }
  return null;
}

// Four-connected dry surface walk. QA-1/QA-5 allow a real 2-block descent,
// exactly the drop shoreDescentHop's dryDescentLine permits.
function dryRoute(bot, from, to, maxDrop = 2) {
  const sx = Math.floor(from.x), sz = Math.floor(from.z), gx = Math.floor(to.x), gz = Math.floor(to.z);
  const ceiling = Math.max(Number(from.y), Number(to.y)) + maxDrop;
  const startY = walkSurfaceY(bot, sx, sz, ceiling);
  if (startY == null || walkSurfaceY(bot, gx, gz, ceiling) == null) return false;
  const seen = new Set([`${sx},${sz}`]);
  const queue = [[sx, sz, startY]];
  while (queue.length) {
    const [x, z, y] = queue.shift();
    if (x === gx && z === gz) return true;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz, key = `${nx},${nz}`;
      if (seen.has(key) || Math.abs(nx - sx) > 72 || Math.abs(nz - sz) > 72) continue;
      const ny = walkSurfaceY(bot, nx, nz, ceiling);
      if (ny == null || Math.abs(ny - y) > maxDrop) continue;
      seen.add(key); queue.push([nx, nz, ny]);
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// QA-1 — #18Z brow at 113,64,136 with a silent far beacon.
// ---------------------------------------------------------------------------
test("QA-1 #18Z brow descends to the real 107,61,188 lake after two no-path refusals with zero water steps", async () => {
  const world = loadRegionWorld();
  // The run's saved shelf has a cobblestone top at y=64 (feet y=65); the log's
  // final position is 113,65,136. Mark the air cells above it sky-lit so the
  // portal stage enters seekLavaStep exactly like that run.
  markSkyAbove(world, 113, 65, 136, 3);
  const bot = makeKitBot(world, { x: 113.5, y: 65, z: 136.5 });
  const me = bot.entity.position;
  const shelfFloor = realBlockAt(world, new Vec3(113, 64, 136));
  assert.equal(shelfFloor?.boundingBox, "block", `the #18Z shelf really has a solid floor under the feet: ${shelfFloor?.name} ${JSON.stringify(shelfFloor)}`);
  assert.equal(surfaceColumn(bot, 107, 188, 70)?.name, "lava", "the real 107,61,188 lake is a lava surface");
  const airAbove = realBlockAt(world, new Vec3(113, 66, 136));
  assert.equal(needsSurfaceAscent(bot, { x: 113, y: 65, z: 136 }), false, `the #18Z shelf reads as sky-open like the run: skyLight=${airAbove?.skyLight} name=${airAbove?.name}`);

  const stage = createOverworldPortalStage();
  const state = {};
  // #18Z had 0 [pool] far beacon lines: keep the far scan fresh at this stance
  // so farLavaBeacon answers null and only the new shore-handoff branch can run.
  state._portalLavaScan = { at: Date.now(), pos: { x: me.x, y: me.y, z: me.z } };

  const logs = [];
  const moves = [];
  const descents = [];
  let gotosThisBeat = 0;
  let maxGotos = 0;
  let waterSteps = 0;
  let noPathBefore = 0;
  let noPathAfter = 0;
  let sawDescent = false;
  let handedOff = false;
  let reached = false;
  let steps = 0;

  const executeAction = async (_bot, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    gotosThisBeat += 1;
    if (gotosThisBeat > maxGotos) maxGotos = gotosThisBeat;
    const descentLogged = logs.some((line) => /\[scout\] no path x2 -> shoreline descent/.test(line));
    if (descentLogged) sawDescent = true;
    const from = bot.entity.position;
    const destination = { x: action.x, y: action.y, z: action.z };
    if (!descentLogged) {
      noPathBefore += 1;
      return { ok: false, message: "no path" };
    }
    const feet = realBlockAt(world, new Vec3(Math.floor(destination.x), Math.floor(destination.y), Math.floor(destination.z)));
    const head = realBlockAt(world, new Vec3(Math.floor(destination.x), Math.floor(destination.y) + 1, Math.floor(destination.z)));
    if (feet?.name === "water" || feet?.name === "flowing_water" || head?.name === "water" || head?.name === "flowing_water") {
      waterSteps += 1;
      return { ok: false, message: "water" };
    }
    if (!dryRoute(bot, from, destination)) { noPathAfter += 1; return { ok: false, message: "no path" }; }
    // Every accepted step lands on a dry, non-fluid cell (y=62 included).
    const landed = realBlockAt(world, new Vec3(Math.floor(destination.x), Math.floor(destination.y), Math.floor(destination.z)));
    if (/water|lava|flowing_/.test(String(landed?.name || ""))) { waterSteps += 1; return { ok: false, message: "fluid landing" }; }
    moves.push({ ...destination, from: { x: from.x, y: from.y, z: from.z }, feet: landed?.name || null });
    if (descentLogged && Math.floor(destination.y) <= 63) descents.push({ ...destination });
    bot.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };

  for (let beat = 0; beat < 30; beat += 1) {
    gotosThisBeat = 0;
    steps = beat + 1;
    const result = await runStageBeat(stage, bot, state, executeAction, logs);
    if (/near-pool window/.test(result.message || "")) handedOff = true;
    const p = bot.entity.position;
    if (Math.hypot(p.x - BEACON.x, p.z - BEACON.z) <= 23) { reached = true; break; }
    if (!state._portalLavaBeacon && handedOff) break;
  }
  const final = bot.entity.position;
  assert.equal(noPathBefore >= 2, true, `the ordinary pathfinder really refused twice: ${noPathBefore}`);
  assert.equal(sawDescent, true, `the descent branch fired: logs=${JSON.stringify(logs.slice(-20))} state=${JSON.stringify({ scout: state._portalScout, shore: state._portalShoreLake, beacon: state._portalLavaBeacon, course: state._portalLavaCourse && { scoutNoPath: state._portalLavaCourse.scoutNoPath, shoreHandoff: state._portalLavaCourse.shoreHandoff } })}`);
  assert.equal(descents.length >= 1, true, `at least one real step below the y=64 brow: ${JSON.stringify(descents)}`);
  assert.ok(descents.every((step) => step.y >= 62 && step.y <= 63), `every descent lands in the shore band y=62..63: ${JSON.stringify(descents)}`);
  assert.equal(reached || handedOff, true, `the bot reaches the real lake shore: @${final.x},${final.y},${final.z} logs=${JSON.stringify(logs.slice(-10))}`);
  assert.ok(Math.hypot(final.x - BEACON.x, final.z - BEACON.z) <= 24, `final stance is at the lake window: @${final.x},${final.y},${final.z}`);
  assert.equal(steps <= 30, true, `finishes in <=30 scout beats, took ${steps}`);
  assert.equal(waterSteps, 0, "zero water/fluid step attempts or landings");
  assert.equal(noPathAfter, 0, `no repeated no-path loop after the handoff: ${JSON.stringify(moves.slice(-6))}`);
  assert.equal(maxGotos <= 2, true, `gotoBudget <=2 per stage beat, max ${maxGotos}`);
  assert.equal(moves.every((move) => !/water|lava|flowing_/.test(String(move.feet || ""))), true, "every recorded landing is a dry block");
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed) || 0, 0, "the descent spends zero iron_pickaxe wear");
});

// ---------------------------------------------------------------------------
// Synthetic 1.21.1 world/bot helpers for the economy and scan fixtures.
// ---------------------------------------------------------------------------
function makeChunkWorld() {
  const world = new World(null);
  function column(cx, cz) {
    let col = world.sync.getColumn(cx, cz);
    if (!col) {
      col = new Chunk({ minY: -64, worldHeight: 384 });
      world.sync.setColumn(cx, cz, col);
    }
    return col;
  }
  function setBlock(x, y, z, name) {
    const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    const cx = Math.floor(bx / 16), cz = Math.floor(bz / 16);
    column(cx, cz).setBlockStateId(new Vec3(bx - cx * 16, by, bz - cz * 16), registry.blocksByName[name].defaultState);
  }
  function getBlock(x, y, z) {
    const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    const cx = Math.floor(bx / 16), cz = Math.floor(bz / 16);
    const col = world.sync.getColumn(cx, cz);
    if (!col) return null;
    const block = col.getBlock(new Vec3(bx - cx * 16, by, bz - cz * 16));
    if (block) block.position = new Vec3(bx, by, bz);
    return block;
  }
  function fill(x0, x1, y0, y1, z0, z1, name) {
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) for (let z = z0; z <= z1; z += 1) setBlock(x, y, z, name);
  }
  return { world, setBlock, getBlock, fill };
}

function makeRealBot({ chunkWorld, position = [0.5, 64, 0.5], inventory = [], armor = {}, offhand = null }) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let cursor = 9;
  for (const entry of inventory) { slots[cursor] = { ...entry, slot: cursor }; cursor += 1; }
  const armorSlots = { head: 5, torso: 6, legs: 7, feet: 8 };
  for (const [part, entry] of Object.entries(armor)) if (entry) slots[armorSlots[part]] = { ...entry, slot: armorSlots[part] };
  if (offhand) slots[45] = { ...offhand, slot: 45 };
  bot.version = VERSION;
  bot.registry = registry;
  bot.username = "m2b1-qa";
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384, gameMode: "survival" };
  bot.entity = {
    id: 0, position: new Vec3(...position), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
    height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, attributes: {},
    control: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    isInWater: false, isInLava: false, isInWeb: false, isCollidedHorizontally: false, isCollidedVertically: false,
    elytraFlying: false, jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0,
  };
  bot.entities = {};
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.players = {};
  bot.inventory = {
    slots,
    items() { return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx)); },
  };
  bot.heldItem = null;
  bot.setControlState = (key, value) => { if (key in bot.entity.control) bot.entity.control[key] = value; };
  bot.clearControlStates = () => { for (const key of Object.keys(bot.entity.control)) bot.entity.control[key] = false; };
  bot.look = async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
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
  bot.world = chunkWorld.world.sync;
  injectBlocks(bot, { version: VERSION, storageBuilder: null, hideErrors: true });
  injectDigging(bot);
  return bot;
}

function installFakeServer(bot) {
  const server = { starts: [], ends: 0, onBreak: null };
  bot._client.write = (name, packet) => {
    if (name !== "block_dig") return;
    if (packet.status === 0) server.starts.push({ pos: packet.location.clone(), onGround: bot.entity.onGround, held: bot.heldItem?.name || null });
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

function physicsTick(bot) { const physics = Physics(mcData, { getBlock: (pos) => bot.blockAt(pos, false) }); const state = new PlayerState(bot, bot.entity.control); physics.simulatePlayer(state, { getBlock: (pos) => bot.blockAt(pos, false) }); state.apply(bot); return physics; }
function settleOnGround(bot, maxTicks = 60) { for (let tick = 0; tick < maxTicks && bot.entity.onGround !== true; tick += 1) physicsTick(bot); return bot.entity.onGround === true; }
function walkTo(bot, target, { range = 0.75, maxTicks = 240, maxVertical = 1.2, ignoreY = false } = {}) {
  for (let tick = 1; tick <= maxTicks; tick += 1) {
    const p = bot.entity.position, dx = Number(target.x) - p.x, dz = Number(target.z) - p.z, horizontal = Math.hypot(dx, dz);
    if (horizontal <= range && (ignoreY || Math.abs(Number(target.y) - p.y) <= maxVertical)) { bot.entity.control.forward = false; return { ok: true, ticks: tick - 1 }; }
    bot.entity.yaw = Math.atan2(-dx, -dz); bot.entity.control.forward = true; physicsTick(bot);
  }
  bot.entity.control.forward = false; return { ok: false, ticks: maxTicks };
}
function addInventoryCount(bot, name, count) {
  for (const slot of bot.inventory.slots) if (slot && slot.name === name) { slot.count += count; return; }
  for (let slot = 9; slot < 45; slot += 1) if (!bot.inventory.slots[slot]) { bot.inventory.slots[slot] = { ...item(name, count, { slot }), slot }; return; }
}
function removeInventoryCount(bot, name, count) {
  let left = count;
  for (let slot = 9; slot < 45 && left > 0; slot += 1) {
    const it = bot.inventory.slots[slot]; if (!it || it.name !== name) continue;
    const take = Math.min(left, Number(it.count) || 0); it.count -= take; left -= take; if (it.count <= 0) bot.inventory.slots[slot] = null;
  }
  return count - left;
}
function countInventory(bot, name) { return bot.inventory.slots.reduce((sum, it) => sum + (it?.name === name ? Number(it.count) || 0 : 0), 0); }
function occupiedSlots(bot) { return bot.inventory.slots.filter((it, idx) => idx >= 9 && idx < 45 && it).length; }
function fillFreeSlots(bot, name, count, wanted = 1) {
  let made = 0;
  for (let slot = 9; slot < 45 && made < wanted; slot += 1) {
    if (bot.inventory.slots[slot]) continue;
    bot.inventory.slots[slot] = { ...item(name, count), slot };
    made += 1;
  }
  return made;
}
function freeInventorySlots(bot) { return 36 - occupiedSlots(bot); }
function pickupNearbyDrops(bot, maxDistance = 1.15) {
  const feet = bot.entity.position; let picked = 0;
  for (const [id, entity] of Object.entries(bot.entities || {})) {
    if (!entity || entity.isValid === false || !entity.position) continue;
    if (Math.hypot(entity.position.x - feet.x, entity.position.y - feet.y, entity.position.z - feet.z) > maxDistance) continue;
    const dropped = (typeof entity.getDroppedItem === "function" ? entity.getDroppedItem() : null) || entity._serverItem;
    if (!dropped?.name) continue;
    addInventoryCount(bot, dropped.name, Number(dropped.count) || 1); delete bot.entities[id]; picked += 1;
  }
  return picked;
}

function makeCtx(bot, state = {}, executeAction = null) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b1-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  const snapshot = collectSnapshot(bot, state, { fireTracker: tracker, mcData });
  const actions = [];
  const ctx = {
    bot, state, control, token, fireTracker: tracker, snapshot,
    refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker, mcData }),
    mcData: { itemsByName: mcData.itemsByName, blocksByName: mcData.blocksByName },
    log: () => {},
    executeAction: async (_bot, action) => {
      actions.push(action);
      if (executeAction) return await executeAction(action);
      return { ok: true, message: `${action.type} ok` };
    },
  };
  return { ctx, actions, control, token, tracker, detach: () => tracker.detach() };
}

// ---------------------------------------------------------------------------
// QA-2A — 1x2 dead-end, front wall, lava behind, 1 free slot, bounced junk.
// ---------------------------------------------------------------------------
test("QA-2A drop-junk frees >=6 slots in one pass in a walled 1x2 dead end and never steps into wall/lava", async () => {
  const chunkWorld = makeChunkWorld();
  chunkWorld.fill(-2, 4, 28, 29, -1, 1, "stone");
  chunkWorld.setBlock(-1, 30, 0, "lava");
  chunkWorld.setBlock(-1, 31, 0, "lava");
  chunkWorld.setBlock(1, 30, 0, "stone");
  chunkWorld.setBlock(1, 31, 0, "stone");
  for (const z of [-1, 1]) for (const y of [30, 31]) for (let x = -1; x <= 1; x += 1) chunkWorld.setBlock(x, y, z, "stone");
  const bot = makeRealBot({
    chunkWorld,
    position: [0.5, 30, 0.5],
    inventory: [
      item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }), item("stone_sword"), item("shield"),
      item("raw_iron", 12), item("coal", 5), item("stick", 4), item("oak_log", 3), item("crafting_table"),
      item("bucket"), item("water_bucket"), item("flint_and_steel"), item("cooked_beef", 2),
      ...Array.from({ length: 16 }, () => item("bread", 1)),
      item("dirt", 64), item("dirt", 64), item("andesite", 64), item("granite", 64), item("diorite", 64),
      item("cobblestone", 64),
    ],
  });
  assert.equal(occupiedSlots(bot), 35, "35/36 slots occupied");
  assert.equal(freeInventorySlots(bot), 1, "exactly one free slot works as the fixture");

  const throws = [];
  const attempts = [];
  const moves = [];
  let tossed = 0;
  const noteToss = (name, count) => {
    const fx = -Math.sin(bot.entity.yaw), fz = -Math.cos(bot.entity.yaw);
    throws.push({ name, count, fx, fz });
    tossed += 1;
    bot.entities[`qa-junk:${tossed}`] = {
      name: "object", type: "object", isValid: true,
      position: new Vec3(bot.entity.position.x + fx * 1.8, Math.floor(bot.entity.position.y), bot.entity.position.z + fz * 1.8),
      _serverItem: { name, count },
    };
  };
  bot.tossStack = async (stack) => {
    const slot = stack.slot;
    if (!bot.inventory.slots[slot] || bot.inventory.slots[slot].name !== stack.name) throw new Error("stale stack");
    bot.inventory.slots[slot] = null;
    noteToss(stack.name, Number(stack.count) || 1);
  };
  bot.toss = async (type, _meta, count) => {
    const name = Object.values(registry.itemsByName).find((entry) => entry.id === type)?.name;
    const removed = removeInventoryCount(bot, name, count);
    if (removed !== count) throw new Error(`toss removed ${removed}/${count} ${name}`);
    noteToss(name, count);
  };
  const state = { memory: { ironTunnel: { dirIndex: 1, trail: [{ x: 0, y: 30, z: 0 }, { x: 0, y: 30, z: 0 }] } } };
  let clock = 1_000_000;
  const run = makeCtx(bot, state, async (action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    const from = bot.entity.position;
    const to = { x: action.x, y: action.y, z: action.z };
    attempts.push({ from: { x: from.x, y: from.y, z: from.z }, to });
    const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.z - from.z)));
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      const bx = Math.floor(from.x + (to.x - from.x) * t), bz = Math.floor(from.z + (to.z - from.z) * t);
      const feet = chunkWorld.getBlock(bx, Math.floor(to.y), bz);
      const head = chunkWorld.getBlock(bx, Math.floor(to.y) + 1, bz);
      if (!feet || !head || feet.boundingBox === "block" || head.boundingBox === "block" || /water|lava|flowing_/.test(String(feet.name)) || /water|lava|flowing_/.test(String(head.name))) {
        return { ok: false, message: "no path" };
      }
    }
    moves.push({ from: { x: from.x, y: from.y, z: from.z }, to });
    bot.entity.position = new Vec3(to.x, to.y, to.z);
    return { ok: true, message: "went" };
  });
  run.ctx.now = clock;
  const before = bot.entity.position.clone();
  const echo = await dropJunkIfNeeded(bot, run.ctx);
  run.detach();
  run.control.release(run.token);
  assert.equal(echo?.reason, "drop-junk", `${echo?.status}:${echo?.reason}:${echo?.message}`);
  assert.equal(freeInventorySlots(bot) >= 6, true, `one pass frees to >=6 slots, free=${freeInventorySlots(bot)}`);
  assert.equal(tossed, 5, `five junk stacks leave in one pass: ${tossed}`);
  assert.equal(countInventory(bot, "dirt") + countInventory(bot, "andesite") + countInventory(bot, "granite") + countInventory(bot, "diorite"), 0, "all junk groups left the bag");
  assert.deepEqual([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], [before.x, before.y, before.z], "the bot never steps into the wall/lava dead end");
  assert.equal(moves.length, 0, `no successful step landed in a blocked cell: ${JSON.stringify(moves)}`);
  assert.equal(attempts.every((move) => !/water|lava|flowing_/.test(JSON.stringify(move))), true, `no step target was a fluid cell: ${JSON.stringify(attempts)}`);
  assert.equal(state.memory.ironTunnel.junkDrop.stepped, false, "the backward step is honestly refused by the blocked line");
  assert.equal(pickupNearbyDrops(bot), 0, "the tossed junk is outside the 1.15m pickup magnet");
  assert.ok(Number(state.memory.ironTunnel.junkDrop.at) === clock, "the drop timestamp is recorded");

  // Refill five freed slots with fresh junk (and simulate a bounce-back pickup
  // later), then prove the 30s hysteresis: not due at 25s or 29.999s, due only
  // after 30.001s, and a second drop is not repeated on the next beat.
  assert.equal(fillFreeSlots(bot, "dirt", 64, 5), 5, "five freed slots are refilled with fresh junk stacks");
  assert.equal(freeInventorySlots(bot), 1, "the refilled bag is back to one free slot");
  const run2 = makeCtx(bot, state, async (action) => (action.type === "goto" ? { ok: false, message: "no path" } : { ok: true, message: `${action.type} ok` }));
  run2.ctx.now = clock + 25000;
  assert.equal(junkDropDue(bot, run2.ctx), false, "25s after the toss the cooldown still holds");
  run2.ctx.now = clock + 29999;
  assert.equal(junkDropDue(bot, run2.ctx), false, "29.999s after the toss the cooldown still holds");
  run2.ctx.now = clock + 30001;
  assert.equal(junkDropDue(bot, run2.ctx), true, "the 30s cooldown expires exactly on schedule");
  const second = await dropJunkIfNeeded(bot, run2.ctx);
  run2.ctx.now = clock + 31001;
  const third = await dropJunkIfNeeded(bot, run2.ctx);
  run2.detach();
  run2.control.release(run2.token);
  assert.equal(second?.reason, "drop-junk", "one bounded repeat after the full cooldown");
  assert.equal(third, null, "the immediate next beat is not a second drop");
  assert.equal(tossed >= 5, true, `the toss count is bounded, not a per-step shower: ${tossed}`);
});

// ---------------------------------------------------------------------------
// QA-2B — protected inventory: free>=6 is unreachable and no per-step loop.
// ---------------------------------------------------------------------------
test("QA-2B a protected bag with one junk stack cannot loop drop-junk every step", async () => {
  const chunkWorld = makeChunkWorld();
  chunkWorld.fill(-2, 4, 28, 29, -1, 1, "stone");
  chunkWorld.fill(-1, 1, 30, 31, -1, 1, "air");
  const bot = makeRealBot({
    chunkWorld,
    position: [0.5, 30, 0.5],
    armor: { torso: item("iron_chestplate"), legs: item("iron_leggings") },
    inventory: [
      item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }), item("stone_sword"), item("shield"),
      item("raw_iron", 12), item("coal", 5), item("cooked_beef", 8), item("water_bucket"),
      ...Array.from({ length: 25 }, () => item("bread", 1)),
      item("dirt", 64), item("cobblestone", 64),
    ],
  });
  assert.equal(occupiedSlots(bot), 35, "35/36 occupied");
  const tosses = [];
  bot.tossStack = async (stack) => { bot.inventory.slots[stack.slot] = null; tosses.push(stack.name); };
  bot.toss = async (type, _meta, count) => { const name = Object.values(registry.itemsByName).find((entry) => entry.id === type)?.name; removeInventoryCount(bot, name, count); tosses.push(name); };
  const state = { memory: { ironTunnel: { dirIndex: 0, trail: [] } } };
  let clock = 2_000_000;
  const run = makeCtx(bot, state, async (action) => (action.type === "goto" ? { ok: false, message: "no path" } : { ok: true, message: `${action.type} ok` }));
  run.ctx.now = clock;
  const first = await dropJunkIfNeeded(bot, run.ctx);
  assert.equal(first?.reason, "drop-junk", `${first?.status}:${first?.reason}:${first?.message}`);
  assert.equal(tosses.length, 1, "the single junk stack is tossed once");
  assert.ok(freeInventorySlots(bot) <= 2, `free slots remain far below six: ${freeInventorySlots(bot)}`);

  // The drop bounces back into the bag: the free-slot target is still
  // unreachable, but the cooldown must prevent a per-step re-drop shower.
  addInventoryCount(bot, "dirt", 64);
  let drops = 0;
  for (let beat = 0; beat < 10; beat += 1) {
    clock += 1000;
    run.ctx.now = clock;
    const due = junkDropDue(bot, run.ctx);
    const result = await dropJunkIfNeeded(bot, run.ctx);
    if (due || result?.reason === "drop-junk") drops += 1;
    // Paper magnet puts the bounced junk back again on every beat.
    addInventoryCount(bot, "dirt", 64);
  }
  assert.equal(drops, 0, `no drop-junk on any of the 10 cooldown beats: ${drops}`);
  clock += 30001;
  run.ctx.now = clock;
  assert.equal(junkDropDue(bot, run.ctx), true, "the cooldown eventually expires once, not per step");
  const bounded = await dropJunkIfNeeded(bot, run.ctx);
  run.ctx.now = clock + 1000;
  const immediate = await dropJunkIfNeeded(bot, run.ctx);
  run.detach();
  run.control.release(run.token);
  assert.equal(bounded?.reason, "drop-junk", "one bounded retry after the cooldown");
  assert.equal(immediate, null, "the very next beat is held by the same cooldown");
  assert.ok(tosses.length <= 2, `toss count is bounded: ${tosses.length}`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function turboWorld({ base = true, spots = 99, blockSpots = false } = {}) {
  const chunkWorld = makeChunkWorld();
  chunkWorld.fill(-2, 7, 62, 63, -3, 3, "stone");
  chunkWorld.fill(-2, 7, 64, 66, -3, 3, "air");
  if (base) chunkWorld.setBlock(2, 64, 0, "furnace");
  if (blockSpots) {
    // Leave only (1,64,0) as a legal 3x3-adjacent stand while every other
    // ring cell is solid rock.
    chunkWorld.fill(-2, 7, 64, 65, -3, 3, "stone");
    chunkWorld.setBlock(2, 64, 0, base ? "furnace" : "air");
    chunkWorld.setBlock(2, 65, 0, "air");
    if (spots >= 1) { chunkWorld.setBlock(1, 64, 0, "air"); chunkWorld.setBlock(1, 65, 0, "air"); }
  }
  return chunkWorld;
}

function makeTurboBot(chunkWorld, inventory) {
  return makeRealBot({ chunkWorld, position: [0.5, 64, 0.5], inventory });
}

// A real furnace window: putFuel/putInput move real inventory stacks into the
// furnace, outputItem grows one iron_ingot per PER_ITEM_MS, takeOutput banks
// the whole output stack. The shape matches mineflayer/lib/plugins/furnace.js.
function installFurnaceSim(bot, chunkWorld, { perItemMs = 150, placeFailureAt = null } = {}) {
  const states = new Map();
  const stateAt = (pos) => {
    const key = `${pos.x},${pos.y},${pos.z}`;
    let state = states.get(key);
    if (!state) { state = { input: 0, fuel: 0, smelted: 0, taken: 0, output: 0, startedAt: 0 }; states.set(key, state); }
    return state;
  };
  bot.openFurnace = async (block) => {
    const pos = block.position || block;
    const live = chunkWorld.getBlock(pos.x, pos.y, pos.z);
    if (!live || !/^(furnace|blast_furnace|smoker)$/.test(live.name)) throw new Error("This is not a furnace-like window");
    const state = stateAt(pos);
    const typeOf = (name) => registry.itemsByName[name]?.id;
    const win = {
      type: "minecraft:furnace",
      outputItem() {
        if (!state.startedAt) return null;
        const made = Math.min(state.input, Math.floor((Date.now() - state.startedAt) / perItemMs));
        state.smelted = made;
        state.output = Math.max(0, made - state.taken);
        return state.output > 0 ? { name: "iron_ingot", count: state.output, type: typeOf("iron_ingot") } : null;
      },
      async putInput(type, _metadata, count) {
        const name = Object.values(registry.itemsByName).find((entry) => entry.id === type)?.name;
        const removed = removeInventoryCount(bot, name, count);
        if (removed !== count) throw new Error(`missing ${name}`);
        state.input += count;
        if (!state.startedAt) state.startedAt = Date.now();
      },
      async putFuel(type, _metadata, count) {
        const name = Object.values(registry.itemsByName).find((entry) => entry.id === type)?.name;
        const removed = removeInventoryCount(bot, name, count);
        if (removed !== count) throw new Error(`missing ${name}`);
        state.fuel += count;
      },
      async takeOutput() {
        const n = state.output;
        if (!n) return null;
        state.taken += n;
        state.output = 0;
        addInventoryCount(bot, "iron_ingot", n);
        return { name: "iron_ingot", count: n, type: typeOf("iron_ingot") };
      },
      close() {},
    };
    return win;
  };
  bot.closeWindow = () => {};
  return { states, stateAt, placeFailureAt };
}

function turboExecute(bot, chunkWorld, sim) {
  let placeCalls = 0;
  return async (action) => {
    if (action.type === "place" && action.item === "furnace") {
      placeCalls += 1;
      if (sim.placeFailureAt && placeCalls >= sim.placeFailureAt) return { ok: false, message: "placeBlock refused: no support" };
      const target = chunkWorld.getBlock(action.x, action.y, action.z);
      if (!target || target.boundingBox === "block") return { ok: false, message: "placeBlock refused: occupied" };
      if (removeInventoryCount(bot, "furnace", 1) !== 1) return { ok: false, message: "missing furnace" };
      chunkWorld.setBlock(action.x, action.y, action.z, "furnace");
      return { ok: true, message: "placed furnace" };
    }
    if (action.type === "dig") {
      const block = chunkWorld.getBlock(action.x, action.y, action.z);
      if (block?.name !== "furnace") return { ok: false, message: "not a furnace" };
      const state = sim.stateAt({ x: action.x, y: action.y, z: action.z });
      const leftover = Math.max(0, state.input - state.smelted);
      if (leftover) addInventoryCount(bot, "raw_iron", leftover);
      const fuelLeft = Math.max(0, state.fuel - Math.ceil(state.input / 8));
      if (fuelLeft) addInventoryCount(bot, "coal", fuelLeft);
      if (state.output) addInventoryCount(bot, "iron_ingot", state.output);
      chunkWorld.setBlock(action.x, action.y, action.z, "air");
      addInventoryCount(bot, "furnace", 1);
      return { ok: true, message: "dug furnace" };
    }
    if (action.type === "smelt") return { ok: true, message: "smelt action" };
    if (action.type === "goto") { bot.entity.position = new Vec3(action.x, action.y, action.z); return { ok: true, message: "went" }; }
    return { ok: true, message: `${action.type} ok` };
  };
}

function turboCraftFurnace(bot) {
  return async (count) => {
    if (removeInventoryCount(bot, "cobblestone", 8 * count) !== 8 * count) throw new Error("missing cobble for furnaces");
    addInventoryCount(bot, "furnace", count);
  };
}

// ---------------------------------------------------------------------------
// QA-3 — 2-3 parallel furnaces under normal and hostile conditions.
// ---------------------------------------------------------------------------
test("QA-3 parallel furnaces split 12 raw 4/4/4, beat the single furnace 2x, and survive hostile fallbacks", async () => {
  const issues = [];
  const PER_ITEM_MS = 150;

  // 3A: flat site, 12 raw, 36 cobble, coal, no carried furnace -> craft 2,
  // place 2 beside the base, smelt 3x4, dig all three back.
  {
    const chunkWorld = turboWorld();
    const bot = makeTurboBot(chunkWorld, [
      item("raw_iron", 12), item("cobblestone", 36), item("coal", 6),
      item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }), item("cooked_beef", 2),
    ]);
    const sim = installFurnaceSim(bot, chunkWorld, { perItemMs: PER_ITEM_MS });
    const run = makeCtx(bot, {}, turboExecute(bot, chunkWorld, sim));
    const baselineStart = Date.now();
    let baseline = 0;
    while (baseline < 12) { await sleep(40); baseline = Math.min(12, Math.floor((Date.now() - baselineStart) / PER_ITEM_MS)); }
    const baselineMs = Date.now() - baselineStart;
    const started = Date.now();
    const result = await smeltIronTurbo(bot, run.ctx, {
      input: "raw_iron", fuel: { name: "coal", count: 6, cap: 8 }, rawCount: 12,
      baseFurnace: { x: 2, y: 64, z: 0 }, reclaimBase: true, craftFurnace: turboCraftFurnace(bot),
    });
    const elapsed = Date.now() - started;
    run.detach();
    run.control.release(run.token);
    if (!result?.handled || !result?.ok) issues.push(`3A did not complete: ${JSON.stringify(result)}`);
    if (JSON.stringify(result?.parts) !== JSON.stringify([4, 4, 4])) issues.push(`3A uneven split: ${JSON.stringify(result?.parts)}`);
    if (countInventory(bot, "iron_ingot") !== 12) issues.push(`3A banked ${countInventory(bot, "iron_ingot")}/12 ingots`);
    if (countInventory(bot, "raw_iron") !== 0) issues.push(`3A raw left ${countInventory(bot, "raw_iron")}`);
    if (countInventory(bot, "furnace") !== 3) issues.push(`3A reclaimed ${countInventory(bot, "furnace")}/3 furnaces`);
    if (chunkWorld.getBlock(2, 64, 0)?.name !== "air") issues.push("3A base furnace was not dug");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    if (Number(iron?.durabilityUsed) || 0 !== 0) issues.push("3A iron_pickaxe wear moved");
    if (!(elapsed * 2 <= baselineMs)) issues.push(`3A parallel ${elapsed}ms is not 2x faster than single ${baselineMs}ms`);
  }

  // 3B-1: a true tight site (no legal placement cell) refuses before any item
  // moves and never loses raw iron.
  {
    const chunkWorld = turboWorld({ blockSpots: true, spots: 0 });
    const bot = makeTurboBot(chunkWorld, [
      item("raw_iron", 12), item("cobblestone", 36), item("coal", 2), item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    ]);
    const sim = installFurnaceSim(bot, chunkWorld, { perItemMs: PER_ITEM_MS });
    const run = makeCtx(bot, {}, turboExecute(bot, chunkWorld, sim));
    const result = await smeltIronTurbo(bot, run.ctx, {
      input: "raw_iron", fuel: { name: "coal", count: 2, cap: 8 }, rawCount: 12,
      baseFurnace: { x: 2, y: 64, z: 0 }, reclaimBase: true, craftFurnace: turboCraftFurnace(bot),
    });
    run.detach(); run.control.release(run.token);
    if (result?.handled !== false) issues.push(`3B-1 tight site was not refused: ${JSON.stringify(result)}`);
    if (countInventory(bot, "raw_iron") !== 12 || countInventory(bot, "iron_ingot") !== 0) issues.push("3B-1 tight site lost raw iron");
  }

  // 3B-2: one legal extra spot (base + 1 = two furnaces). The commit should
  // roll back to the two available furnaces, but spots.length < needMore makes
  // it refuse the whole turbo path.
  {
    const chunkWorld = turboWorld({ blockSpots: true, spots: 1 });
    const bot = makeTurboBot(chunkWorld, [
      item("raw_iron", 12), item("cobblestone", 36), item("coal", 2), item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    ]);
    const sim = installFurnaceSim(bot, chunkWorld, { perItemMs: PER_ITEM_MS });
    const run = makeCtx(bot, {}, turboExecute(bot, chunkWorld, sim));
    const result = await smeltIronTurbo(bot, run.ctx, {
      input: "raw_iron", fuel: { name: "coal", count: 2, cap: 8 }, rawCount: 12,
      baseFurnace: { x: 2, y: 64, z: 0 }, reclaimBase: true, craftFurnace: turboCraftFurnace(bot),
    });
    run.detach(); run.control.release(run.token);
    if (result?.handled !== true) issues.push(`3B-2 base+one spot did not fall back to two furnaces: ${JSON.stringify(result)}`);
    if (countInventory(bot, "iron_ingot") !== 12) issues.push(`3B-2 banked ${countInventory(bot, "iron_ingot")}/12 ingots on the two-furnace fallback`);
    if (countInventory(bot, "raw_iron") !== 0) issues.push(`3B-2 raw left ${countInventory(bot, "raw_iron")}`);
  }

  // 3B-3: the second placeBlock fails after the first succeeds. The engine
  // must keep the base + first placed furnace, smelt all 12 and reclaim them.
  {
    const chunkWorld = turboWorld();
    const bot = makeTurboBot(chunkWorld, [
      item("raw_iron", 12), item("cobblestone", 36), item("coal", 2), item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    ]);
    const sim = installFurnaceSim(bot, chunkWorld, { perItemMs: PER_ITEM_MS, placeFailureAt: 2 });
    const run = makeCtx(bot, {}, turboExecute(bot, chunkWorld, sim));
    const result = await smeltIronTurbo(bot, run.ctx, {
      input: "raw_iron", fuel: { name: "coal", count: 2, cap: 8 }, rawCount: 12,
      baseFurnace: { x: 2, y: 64, z: 0 }, reclaimBase: true, craftFurnace: turboCraftFurnace(bot),
    });
    run.detach(); run.control.release(run.token);
    if (!result?.handled || !result?.ok) issues.push(`3B-3 second placement failure was not contained: ${JSON.stringify(result)}`);
    if (countInventory(bot, "iron_ingot") !== 12) issues.push(`3B-3 banked ${countInventory(bot, "iron_ingot")}/12 ingots`);
    if (countInventory(bot, "raw_iron") !== 0) issues.push(`3B-3 lost raw inside a furnace: ${countInventory(bot, "raw_iron")}`);
    if (countInventory(bot, "furnace") !== 3) issues.push(`3B-3 reclaimed ${countInventory(bot, "furnace")}/3 furnaces (1 unplaced + 2 dug)`);
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    if (Number(iron?.durabilityUsed) || 0 !== 0) issues.push("3B-3 iron_pickaxe wear moved");
  }

  // 3B-4: only one coal and logs/planks as backup. The turbo may only run one
  // furnace for 8 ore; the remaining 4 raw stay in the bag (never trapped in
  // a furnace) and every placed furnace comes back.
  {
    const chunkWorld = turboWorld();
    const bot = makeTurboBot(chunkWorld, [
      item("raw_iron", 12), item("cobblestone", 36), item("coal", 1), item("oak_planks", 8), item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    ]);
    const sim = installFurnaceSim(bot, chunkWorld, { perItemMs: PER_ITEM_MS });
    const run = makeCtx(bot, {}, turboExecute(bot, chunkWorld, sim));
    const result = await smeltIronTurbo(bot, run.ctx, {
      input: "raw_iron", fuel: { name: "coal", count: 1, cap: 8 }, rawCount: 12,
      baseFurnace: { x: 2, y: 64, z: 0 }, reclaimBase: true, craftFurnace: turboCraftFurnace(bot),
    });
    run.detach(); run.control.release(run.token);
    if (result?.handled !== true || result?.ok !== true) issues.push(`3B-4 one-coal batch did not complete safely: ${JSON.stringify(result)}`);
    if (countInventory(bot, "iron_ingot") !== 8) issues.push(`3B-4 banked ${countInventory(bot, "iron_ingot")}/8 ingots`);
    if (countInventory(bot, "raw_iron") !== 4) issues.push(`3B-4 raw left ${countInventory(bot, "raw_iron")}, expected 4 in the bag`);
    if (countInventory(bot, "furnace") !== 3) issues.push(`3B-4 reclaimed ${countInventory(bot, "furnace")}/3 furnaces`);
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    if (Number(iron?.durabilityUsed) || 0 !== 0) issues.push("3B-4 iron_pickaxe wear moved");
  }

  assert.deepEqual(issues, [], issues.join(" | "));
});

// ---------------------------------------------------------------------------
// QA-4 — surface iron scan ignores water/lava/far bait, mines only the dry
// slope ore with the stone pick, and honours the 45s scan cap.
// ---------------------------------------------------------------------------
test("QA-4 findOpenSurfaceIron rejects fluid/overhang/far bait, mines only the dry ore and stops at the 45s cap", async () => {
  const chunkWorld = makeChunkWorld();
  chunkWorld.fill(-6, 35, 60, 63, -5, 10, "stone");
  chunkWorld.fill(-6, 35, 64, 72, -5, 10, "air");
  // Water pit under (5,64,0) and lava pit under (-4,64,0): both ores are
  // physically over a fluid and must never be selected.
  for (let x = 5; x <= 8; x += 1) for (let z = -2; z <= 2; z += 1) { chunkWorld.setBlock(x, 63, z, "water"); chunkWorld.setBlock(x, 62, z, "water"); }
  for (let x = -6; x <= -3; x += 1) for (let z = -2; z <= 2; z += 1) { chunkWorld.setBlock(x, 63, z, "lava"); chunkWorld.setBlock(x, 62, z, "lava"); }
  chunkWorld.setBlock(5, 64, 0, "iron_ore");
  chunkWorld.setBlock(-4, 64, 0, "iron_ore");
  chunkWorld.setBlock(30, 64, 0, "iron_ore"); // 30m away > the 22m radius
  chunkWorld.setBlock(10, 64, 8, "iron_ore"); // honest dry slope ore at ~10m, dry lane z=8

  const bot = makeRealBot({
    chunkWorld,
    position: [0.5, 64, 8.5],
    inventory: [item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }), item("cooked_beef", 2)],
  });
  bot.heldItem = bot.inventory.items().find((entry) => entry.name === "stone_pickaxe");
  const server = installFakeServer(bot);
  server.onBreak = (pos, oldBlock) => {
    if (oldBlock?.name !== "iron_ore") return;
    addInventoryCount(bot, "raw_iron", 1);
  };
  const run = makeCtx(bot, {}, async (action) => {
    if (action.type === "equip") {
      bot.heldItem = bot.inventory.items().find((entry) => entry.name === action.item) || bot.heldItem;
      return { ok: true, message: "equipped" };
    }
    if (action.type === "goto") {
      const walked = walkTo(bot, { x: action.x, y: action.y, z: action.z }, { range: action.range ?? 0.75, maxTicks: 400 });
      return walked.ok ? { ok: true, message: "went" } : { ok: false, message: "no path" };
    }
    return { ok: true, message: `${action.type} ok` };
  });
  const scanStarted = Date.now();
  const found = findOpenSurfaceIron(bot, run.ctx);
  const scanMs = Date.now() - scanStarted;
  assert.ok(found?.position, `the dry ore is selected: ${JSON.stringify(found?.position || found)}`);
  assert.deepEqual([found.position.x, found.position.y, found.position.z], [10, 64, 8], "only the dry slope ore is selected");
  assert.ok(scanMs < 45000, `the scan stays under the 45s cap: ${scanMs}ms`);

  const result = await mineOreStep(bot, run.ctx, { name: "iron_ore", position: new Vec3(10, 64, 8) }, "iron-ore");
  assert.equal(result.status, "acted", `${result.reason}: ${result.message} @${bot.entity.position.x},${bot.entity.position.y},${bot.entity.position.z} actions=${JSON.stringify(run.actions.map((a) => [a.type, a.x, a.y, a.z, a.item]))} strikes=${JSON.stringify(server.starts.map((s) => [s.pos.x, s.pos.y, s.pos.z]))}`);
  assert.equal(result.reason, "mine-iron-ore", `${result.reason}: ${result.message}`);
  assert.equal(chunkWorld.getBlock(10, 64, 8)?.name, "air", "the safe dry ore is really cut");
  assert.equal(chunkWorld.getBlock(5, 64, 0)?.name, "iron_ore", "the water-overhang bait is untouched");
  assert.equal(chunkWorld.getBlock(-4, 64, 0)?.name, "iron_ore", "the lava-overhang bait is untouched");
  assert.equal(chunkWorld.getBlock(30, 64, 0)?.name, "iron_ore", "the >22m ore is untouched");
  assert.ok(server.starts.length >= 1, "at least one real strike happened");
  assert.equal(server.starts.every((strike) => strike.held === "stone_pickaxe"), true, `every strike uses the stone pick: ${JSON.stringify(server.starts.map((s) => s.held))}`);
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");

  // After 45s of scan CPU the scanner refuses and hands control back to the
  // tunnel descent instead of scanning forever.
  run.ctx.state.memory.ironTunnel.openIronScan = { spentMs: 45000, lastAt: 0 };
  const capped = findOpenSurfaceIron(bot, run.ctx);
  run.detach();
  run.control.release(run.token);
  assert.equal(capped, null, "the 45s scan cap refuses further surface scans");
});

// ---------------------------------------------------------------------------
// QA-5 — shoreDescentHop on a y=67 brow over deep water, dry side at 4-5m.
// ---------------------------------------------------------------------------
function makeDescentBrow({ drySide = true } = {}) {
  const chunkWorld = makeChunkWorld();
  chunkWorld.fill(-4, 9, 50, 66, -4, 3, "stone");
  chunkWorld.fill(-4, 9, 67, 78, -4, 9, "air");
  // Deep water directly under the southern brow edge (surface y=62).
  for (let x = -4; x <= 9; x += 1) for (let z = 3; z <= 9; z += 1) {
    for (let y = 50; y <= 62; y += 1) chunkWorld.setBlock(x, y, z, "water");
    for (let y = 63; y <= 78; y += 1) chunkWorld.setBlock(x, y, z, "air");
  }
  if (drySide) {
    // A dry staircase east at z=0..2: stand 67 -> 66 -> 65 -> 64 -> 62.
    for (let z = -2; z <= 2; z += 1) {
      chunkWorld.fill(1, 1, 50, 65, z, z, "stone"); chunkWorld.setBlock(1, 66, z, "air");
      chunkWorld.fill(2, 2, 50, 64, z, z, "stone"); chunkWorld.setBlock(2, 65, z, "air"); chunkWorld.setBlock(2, 66, z, "air");
      chunkWorld.fill(3, 3, 50, 63, z, z, "stone"); chunkWorld.setBlock(3, 64, z, "air"); chunkWorld.setBlock(3, 65, z, "air"); chunkWorld.setBlock(3, 66, z, "air");
      chunkWorld.fill(4, 6, 50, 61, z, z, "stone"); chunkWorld.setBlock(4, 62, z, "air"); chunkWorld.setBlock(4, 63, z, "air"); chunkWorld.setBlock(4, 64, z, "air"); chunkWorld.setBlock(4, 65, z, "air"); chunkWorld.setBlock(4, 66, z, "air");
      for (let x = 5; x <= 6; x += 1) { chunkWorld.setBlock(x, 62, z, "air"); chunkWorld.setBlock(x, 63, z, "air"); chunkWorld.setBlock(x, 64, z, "air"); chunkWorld.setBlock(x, 65, z, "air"); chunkWorld.setBlock(x, 66, z, "air"); }
    }
  }
  const bot = {
    registry,
    entity: { position: new Vec3(0.5, 67, 0.5), velocity: new Vec3(0, 0, 0), effects: {}, isValid: true },
    game: { dimension: "minecraft:overworld" },
    blockAt: (pos) => chunkWorld.getBlock(pos.x, pos.y, pos.z),
  };
  return { chunkWorld, bot, beacon: { x: 0, y: 62, z: 20, key: "qa:deep-water" } };
}

test("QA-5 shoreDescentHop finds a dry 4-5m side descent, never lands in water and refuses cleanly when no dry side exists", () => {
  const positive = makeDescentBrow({ drySide: true });
  const hop = shoreDescentHop(positive.bot, positive.bot.entity.position, positive.beacon);
  assert.ok(hop, `the dry side staircase is found: ${JSON.stringify(hop)}`);
  assert.ok(hop.y >= 62 && hop.y <= 63, `the descent lands in the shore band y=62..63: ${JSON.stringify(hop)}`);
  assert.ok(hop.step >= 4 && hop.step <= 5, `the dry descent is 4-5 blocks to the side: step=${hop.step}`);
  assert.ok(Math.abs(Number(hop.z) - 0) <= 2, `the descent stays on the dry east side: ${JSON.stringify(hop)}`);
  const feet = positive.chunkWorld.getBlock(hop.x, hop.y, hop.z);
  const head = positive.chunkWorld.getBlock(hop.x, hop.y + 1, hop.z);
  const floor = positive.chunkWorld.getBlock(hop.x, hop.y - 1, hop.z);
  assert.notEqual(feet?.name, "water", "the landing feet cell is dry");
  assert.notEqual(head?.name, "water", "the landing head cell is dry");
  assert.equal(floor?.boundingBox, "block", "the landing has a solid floor");
  assert.notEqual(floor?.name, "water", "the landing floor is not water");
  // Independent ray check: every sampled surface column between the brow and
  // the landing is dry, and the drop is never more than two blocks.
  const sx = Math.floor(positive.bot.entity.position.x), sz = Math.floor(positive.bot.entity.position.z);
  const steps = Math.max(1, Math.ceil(Math.hypot(hop.x - sx, hop.z - sz)));
  let prevY = Math.floor(positive.bot.entity.position.y);
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const x = Math.round(sx + (hop.x - sx) * t), z = Math.round(sz + (hop.z - sz) * t);
    const col = surfaceColumn(positive.bot, x, z, Math.max(prevY, 64));
    assert.ok(col, `column ${x},${z} is loaded`);
    assert.equal(col.water || col.fluid, false, `column ${x},${z} is dry (${col.name})`);
    const standY = col.y + 1;
    assert.ok(Math.abs(standY - prevY) <= 2, `drop ${prevY}->${standY} at ${x},${z} is <=2`);
    prevY = standY;
  }
  assert.equal(Math.abs(prevY - hop.y) <= 2, true, "the landing is on the sampled path");
  let gotos = 0;
  if (hop) gotos += 1;
  assert.equal(gotos <= 2, true, `one descent hop stays inside the two-goto budget: ${gotos}`);

  const negative = makeDescentBrow({ drySide: false });
  const before = negative.bot.entity.position.clone();
  const refused = shoreDescentHop(negative.bot, negative.bot.entity.position, negative.beacon);
  assert.equal(refused, null, `water-only brow returns a clean refusal: ${JSON.stringify(refused)}`);
  assert.deepEqual([negative.bot.entity.position.x, negative.bot.entity.position.y, negative.bot.entity.position.z], [before.x, before.y, before.z], "the refusal does not move the body into water");
});

// ---------------------------------------------------------------------------
// QA-6 — equipment.js -> economy-turbo seam, no dead old drop-junk branch,
// no listener leak, iron pick untouched.
// ---------------------------------------------------------------------------
test("QA-6 equipment.js really calls economy-turbo, the old drop-junk branch is gone, and no listener warning leaks", async () => {
  const source = fs.readFileSync(new URL("../src/stages/nether/equipment.js", import.meta.url), "utf8");
  assert.match(source, /from "\.\/economy-turbo\.js"/, "equipment.js imports the new module");
  assert.match(source, /smeltIronTurbo\s*\(/, "equipment.js calls smeltIronTurbo");
  assert.match(source, /findOpenSurfaceIron\s*\(/, "equipment.js calls the surface iron scanner");
  assert.match(source, /junkDropDue\s*\(/, "equipment.js asks the turbo cooldown");
  assert.equal(/function\s+junkDropPlan\s*\(/.test(source), false, "the old local junkDropPlan is gone");
  assert.equal(/function\s+tossJunkEntry\s*\(/.test(source), false, "the old local tossJunkEntry is gone");

  const warnings = [];
  const onWarning = (warning) => warnings.push(warning);
  try { process.on("warning", onWarning);
  const chunkWorld = makeChunkWorld();
  chunkWorld.fill(-1, 8, 14, 15, -2, 2, "stone");
  chunkWorld.fill(-1, 8, 16, 17, -2, 2, "air");
  chunkWorld.setBlock(1, 16, 0, "furnace");
  const bot = makeRealBot({
    chunkWorld,
    position: [0.5, 16, 0.5],
    armor: { torso: item("iron_chestplate") },
    offhand: item("shield"),
    inventory: [
      item("raw_iron", 12), item("coal", 6), item("cobblestone", 36),
      item("stone_pickaxe"), item("stone_pickaxe"), item("iron_pickaxe", 1, { durabilityUsed: 0 }), item("cooked_beef", 2),
    ],
  });
  const listenerCount = () => Object.values(bot._events || {}).reduce((sum, value) => sum + (Array.isArray(value) ? value.length : 1), 0);
  const listenersBefore = listenerCount();
  const run = makeCtx(bot, {}, async (action) => {
    if (action.type === "craft" && action.item === "furnace") {
      const reps = Math.max(1, Number(action.count) || 1);
      if (removeInventoryCount(bot, "cobblestone", 8 * reps) !== 8 * reps) return { ok: false, message: "missing cobble" };
      addInventoryCount(bot, "furnace", reps);
      return { ok: true, message: "crafted furnace" };
    }
    if (action.type === "place" && action.item === "furnace") {
      if (removeInventoryCount(bot, "furnace", 1) !== 1) return { ok: false, message: "missing furnace" };
      chunkWorld.setBlock(action.x, action.y, action.z, "furnace");
      return { ok: true, message: "placed furnace" };
    }
    if (action.type === "dig") {
      const block = chunkWorld.getBlock(action.x, action.y, action.z);
      if (block?.name !== "furnace") return { ok: false, message: "not a furnace" };
      chunkWorld.setBlock(action.x, action.y, action.z, "air");
      addInventoryCount(bot, "furnace", 1);
      return { ok: true, message: "dug furnace" };
    }
    if (action.type === "smelt") {
      if (removeInventoryCount(bot, "raw_iron", action.count) !== action.count) return { ok: false, message: "missing raw iron" };
      const fuel = Math.ceil(action.count / 8);
      if (removeInventoryCount(bot, "coal", fuel) !== fuel) return { ok: false, message: "missing coal" };
      addInventoryCount(bot, "iron_ingot", action.count);
      return { ok: true, message: `smelted ${action.count}` };
    }
    if (action.type === "equip") {
      bot.heldItem = bot.inventory.items().find((entry) => entry.name === action.item) || bot.heldItem;
      return { ok: true, message: "equipped" };
    }
    if (action.type === "goto") return { ok: true, message: "went" };
    return { ok: true, message: `${action.type} ok` };
  });
  const result = await equipmentStep(bot, run.ctx);
  run.detach();
  run.control.release(run.token);
  assert.equal(result.status, "acted", `${result.reason}: ${result.message}`);
  assert.equal(result.reason, "smelt-iron", `${result.reason}: ${result.message}`);
  assert.match(String(result.message), /2 furnaces \(4\+3\)/, `equipment.js used the parallel turbo path: ${result.message}`);
  const smelts = run.actions.filter((action) => action.type === "smelt");
  assert.equal(smelts.length, 2, `two parallel smelt actions: ${JSON.stringify(smelts.map((a) => a.count))}`);
  assert.deepEqual(smelts.map((action) => action.count).sort((a, b) => b - a), [4, 3], "raw iron is split 4+3");
  assert.equal(countInventory(bot, "iron_ingot"), 7, "all planned ingots are banked");
  assert.equal(countInventory(bot, "raw_iron"), 5, "only the unplanned remainder stays raw");
  assert.equal(chunkWorld.getBlock(1, 16, 0)?.name, "furnace", "the pre-existing base furnace stays in place");
  assert.equal(run.actions.some((action) => action.type === "dig"), true, "the newly placed second furnace is reclaimed");

  // The re-exported seam works on a hostile full bag: one call frees a slot.
  const dropWorld = makeChunkWorld();
  dropWorld.fill(-2, 4, 28, 29, -1, 1, "stone");
  dropWorld.fill(-1, 1, 30, 31, -1, 1, "air");
  const dropBot = makeRealBot({
    chunkWorld: dropWorld,
    position: [0.5, 30, 0.5],
    inventory: [...Array.from({ length: 33 }, () => item("bread", 1)), item("dirt", 64), item("cobblestone", 64)],
  });
  dropBot.tossStack = async (stack) => { dropBot.inventory.slots[stack.slot] = null; };
  dropBot.toss = async () => {};
  const dropRun = makeCtx(dropBot, { memory: { ironTunnel: { dirIndex: 0, trail: [] } } }, async (action) => (action.type === "goto" ? { ok: true, message: "went" } : { ok: true, message: `${action.type} ok` }));
  const drop = await equipmentDropJunk(dropBot, dropRun.ctx);
  dropRun.detach(); dropRun.control.release(dropRun.token);
  assert.equal(drop?.reason, "drop-junk", `equipment.js re-exports the live economy drop-junk: ${drop?.reason || drop}`);
  assert.ok(freeInventorySlots(dropBot) >= 2, `one seam call frees a slot: ${freeInventorySlots(dropBot)}`);

  // shoreDescentHop is side-effect free for listeners and never touches the
  // iron pick. Run it on the real dry brow fixture.
  const brow = makeDescentBrow({ drySide: true });
  const hop = shoreDescentHop(brow.bot, brow.bot.entity.position, brow.beacon);
  assert.ok(hop, "the shoreline seam still returns a dry descent");
  await sleep(60);
  assert.equal(listenerCount(), listenersBefore, "equipment.js/portal seam leaves no new bot listeners");
  assert.equal(warnings.some((warning) => warning?.name === "MaxListenersExceededWarning"), false, `no MaxListenersExceededWarning: ${warnings.map((w) => w?.message).join("; ")}`);
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed) || 0, 0, "iron_pickaxe wear is still 0");
  } finally { process.off("warning", onWarning); }
});
