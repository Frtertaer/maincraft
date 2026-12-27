// m2b9 independent adversarial QA for commit c43fd7c (portal.js + clear-run.js).
// Read-only against agent/src; synthetic worlds and real engine exports.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { Vec3 } from "vec3";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { createOverworldPortalStage, farLavaBeacon, handleScoutDefense } from "../src/stages/overworld/portal.js";

const requireFromTest = createRequire(import.meta.url);
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const STAGE_MC = { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName };
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const telemetry = { waterEntries: 0, maxGotosPerBeat: 0, ironWear: 0 };
let q2Course = null;

const AIR_BLOCK = { name: "air", boundingBox: "empty", skyLight: 15 };
const STONE_BLOCK = { name: "stone", boundingBox: "block", skyLight: 0 };
const WATER_BLOCK = { name: "water", boundingBox: "empty", skyLight: 0 };
const KIT = [
  ["iron_pickaxe", 1, { durabilityUsed: 0 }],
  ["stone_pickaxe", 1],
  ["bucket", 1],
  ["water_bucket", 1],
  ["flint_and_steel", 1],
  ["oak_log", 3],
  ["stick", 4],
  ["crafting_table", 1],
  ["cobblestone", 64],
  ["coal", 5],
  ["cooked_beef", 2],
];
const RING_RADII = [18, 36, 54, 72, 96, 120, 144, 160];

function stack(name, count = 1, slot = -1, extra = {}) {
  return { name, count, type: registry.itemsByName[name]?.id ?? 1, slot, metadata: 0, nbt: null, durabilityUsed: 0, ...extra };
}

function makeBot({ x = 0, y = 64, z = 0, groundTop = 63, waterTarget = null, losWall = null, armed = false, entities = {}, world = undefined } = {}) {
  const slots = new Array(46).fill(null);
  let slot = 9;
  for (const [name, count, extra] of KIT) {
    slots[slot] = stack(name, count, slot, extra);
    slot += 1;
  }
  if (armed) {
    slots[slot] = stack("stone_sword", 1, slot);
    slot += 1;
    for (const [i, name] of [[5, "iron_helmet"], [6, "iron_chestplate"], [7, "iron_leggings"], [8, "iron_boots"]]) {
      slots[i] = stack(name, 1, i);
    }
  }
  const bot = new EventEmitter();
  bot.username = "qa9";
  bot.registry = registry;
  bot.entity = { id: 0, position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, attributes: {}, control: {}, isValid: true };
  bot.entities = entities;
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384, viewDistance: 5 };
  bot.health = 20;
  bot.food = 20;
  bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.players = {};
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
  const inWedge = (bx, bz) => {
    if (!waterTarget) return false;
    const p = bot.entity.position;
    const dx = bx + 0.5 - p.x;
    const dz = bz + 0.5 - p.z;
    const r = Math.hypot(dx, dz);
    if (r < 3 || r > 24) return false;
    const tx = waterTarget.x + 0.5 - p.x;
    const tz = waterTarget.z + 0.5 - p.z;
    const tr = Math.hypot(tx, tz);
    if (tr < 1) return false;
    return (dx * tx + dz * tz) / (r * tr) >= Math.cos((70 * Math.PI) / 180);
  };
  bot.blockAt = (pos) => {
    const bx = Math.floor(pos.x), by = Math.floor(pos.y), bz = Math.floor(pos.z);
    if (Math.abs(bx) > 230 || Math.abs(bz) > 230) return null;
    if (losWall && bx === losWall.x && by === losWall.y && bz === losWall.z) return STONE_BLOCK;
    if (by <= groundTop) return STONE_BLOCK;
    if (waterTarget && by === groundTop + 1 && inWedge(bx, bz)) return WATER_BLOCK;
    return AIR_BLOCK;
  };
  bot.findBlocks = () => [];
  bot.findBlock = () => null;
  bot.placeBlock = async () => { throw new Error("no place"); };
  bot.equip = async (item) => { bot.heldItem = item; return true; };
  bot.look = async () => {};
  bot.lookAt = async () => {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = { goal: null, goto() { return Promise.resolve(); }, setGoal(g) { this.goal = g; }, stop() { this.goal = null; }, movements: { canDig: true } };
  if (world) bot.world = world;
  return bot;
}

async function stepStage(bot, state, executeAction, logs) {
  const stage = createOverworldPortalStage();
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b9-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    return await stage.step(bot, {
      bot, state, control, token, snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: STAGE_MC,
      log: (line) => logs.push(String(line)),
      executeAction,
    });
  } finally {
    tracker.detach();
    control.release(token);
  }
}

function ringTarget(ring, bearing = 7) {
  const a = bearing * (Math.PI / 4) + (ring % 2) * (Math.PI / 8);
  return { x: Math.round(Math.cos(a) * RING_RADII[ring]), z: Math.round(Math.sin(a) * RING_RADII[ring]) };
}

function seedCourse(state, ring, botY, { tries = null, bearing = 7 } = {}) {
  const backupRing = Math.min(7, ring + 1);
  const now = Date.now();
  const scoutDone = {};
  for (let r = 0; r < 8; r += 1) {
    for (let b = 0; b < 8; b += 1) {
      if (r === ring && b === bearing) continue;
      if (r === backupRing && b === 0) continue;
      scoutDone[`${r}:${b}`] = now;
    }
  }
  const course = {
    origin: { x: 0, y: botY, z: 0 }, anchor: { x: 0, y: botY, z: 0 },
    ring, slot: 0, heading: bearing, stretch: 0, lastScoutBearing: bearing, ringSelections: 0,
    visited: {}, failed: {}, sectors: {}, hops: {}, cover: {}, sweep: {}, sweepFailed: {}, sweepDeferred: {},
    sweepWater: {}, sweepWaterFails: {}, boomerangs: {}, terrainBlocked: {}, terrainFails: {},
    scoutDone, beaconWater: null, sweepTarget: null, sweepLock: false, chunks: {}, flankTries: {},
  };
  if (tries != null) course.flankTries[`${ring}:${bearing}`] = tries;
  state._portalLavaCourse = course;
  return course;
}

function beatExec(bot, { teleport = false, moveStep = 4.5 } = {}) {
  return async (_b, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    const dest = { x: action.x, y: action.y, z: action.z };
    if (bot.blockAt(new Vec3(Math.floor(dest.x), Math.floor(dest.y), Math.floor(dest.z)))?.name === "water") {
      telemetry.waterEntries += 1;
      return { ok: false, message: "water" };
    }
    const p = bot.entity.position;
    let nx = dest.x, nz = dest.z;
    if (!teleport) {
      const dx = dest.x - p.x, dz = dest.z - p.z;
      const len = Math.hypot(dx, dz) || 1;
      const s = Math.min(moveStep, len);
      nx = p.x + (dx / len) * s;
      nz = p.z + (dz / len) * s;
    }
    const next = new Vec3(nx, dest.y, nz);
    if (bot.blockAt(next)?.name === "water" || bot.blockAt(next.offset(0, 1, 0))?.name === "water") {
      telemetry.waterEntries += 1;
      return { ok: false, message: "water" };
    }
    bot.entity.position = next;
    return { ok: true, message: "moved" };
  };
}

describe("m2b9-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] farLavaBeacon logs zero complete pass at view-distance=5, throttles incomplete scans 30s, keeps capture", () => {
  function chunkWorld({ radius = 5, lava = [] } = {}) {
    const columns = new Map();
    const emptyColumn = { minY: -64, worldHeight: 384, sections: new Array(24).fill(null) };
    const stone = registry.blocksByName.stone.defaultState;
    const lavaState = registry.blocksByName.lava.defaultState;
    const getColumn = (cx, cz) => {
      if (Math.abs(cx) > radius || Math.abs(cz) > radius) return null;
      const key = `${cx},${cz}`;
      if (!columns.has(key)) columns.set(key, emptyColumn);
      return columns.get(key);
    };
    const lakeColumns = new Map();
    for (const [x, y, z] of lava) {
      const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
      const key = `${cx},${cz}`;
      let column = lakeColumns.get(key);
      if (!column) {
        column = new Chunk({ minY: -64, worldHeight: 384 });
        for (let lx = 0; lx < 16; lx += 1) for (let lz = 0; lz < 16; lz += 1) column.setBlockStateId(new Vec3(lx, 63, lz), stone);
        lakeColumns.set(key, column);
        columns.set(key, column);
      }
      column.setBlockStateId(new Vec3(x & 15, y, z & 15), lavaState);
    }
    return { getColumn };
  }
  // view-distance=5 (11x11 loaded chunks), zero lava: complete pass must log evidence.
  const me = { x: 0, y: 64, z: 0 };
  const zeroBot = new EventEmitter();
  zeroBot.registry = registry;
  zeroBot.world = chunkWorld({ radius: 5 });
  zeroBot.game = { minY: -64, height: 384, viewDistance: 5 };
  zeroBot.blockAt = () => null;
  const zeroState = {};
  const zeroLogs = [];
  for (let i = 0; i < 12 && !zeroLogs.some((l) => /far beacon none/.test(l)); i += 1) {
    farLavaBeacon(zeroBot, zeroState, me, (line) => zeroLogs.push(line));
  }
  const noneLog = zeroLogs.find((l) => /\[pool\] far beacon none/.test(l));
  assert.ok(noneLog, `zero complete pass logs an informative line: ${JSON.stringify(zeroLogs)}`);
  assert.match(noneLog, /complete scan loaded=120 chunks sources=0 clusters=0 at 0,0/, `zero log carries loaded/sources/clusters/location: ${noneLog}`);
  assert.equal(zeroState._portalLavaBeacon ?? null, null, "zero candidates keep no beacon");
  // A real source lake in the loaded window is still captured and preserved.
  const lake = [];
  for (let x = 32; x <= 35; x += 1) for (let z = 0; z <= 2; z += 1) lake.push([x, 63, z]);
  const lakeBot = new EventEmitter();
  lakeBot.registry = registry;
  lakeBot.world = chunkWorld({ radius: 5, lava: lake });
  lakeBot.game = { minY: -64, height: 384, viewDistance: 5 };
  lakeBot.blockAt = () => null;
  const lakeState = {};
  const lakeLogs = [];
  let beacon = null;
  for (let i = 0; i < 12 && !beacon; i += 1) {
    beacon = farLavaBeacon(lakeBot, lakeState, me, (line) => lakeLogs.push(line));
  }
  assert.ok(beacon, `loaded lake captured: ${JSON.stringify(lakeLogs)}`);
  assert.equal(beacon.count, 12, "captured beacon keeps all 12 lake sources");
  assert.ok(beacon.x >= 32 && beacon.x <= 35 && beacon.z >= 0 && beacon.z <= 2, `beacon centre is the lake: ${JSON.stringify(beacon)}`);
  assert.ok(lakeLogs.some((l) => /^\[pool\] far beacon .* n=12 /.test(l)), `capture logged: ${JSON.stringify(lakeLogs)}`);
  const again = farLavaBeacon(lakeBot, lakeState, me, (line) => lakeLogs.push(line));
  assert.equal(again?.key, beacon.key, "active beacon survives the next fresh call");
  // Incomplete scan: fake lava-palette column keeps the cursor busy -> one log / 30s.
  const lavaState = registry.blocksByName.lava.defaultState;
  const fakeSection = { palette: [lavaState], get: () => 0 };
  const fakeColumn = { minY: -64, worldHeight: 384, sections: new Array(24).fill(fakeSection) };
  const slowBot = new EventEmitter();
  slowBot.registry = registry;
  slowBot.world = { getColumn: () => fakeColumn };
  slowBot.game = { minY: -64, height: 384, viewDistance: 5 };
  slowBot.blockAt = () => null;
  const slowState = { _portalLavaBeacon: { key: "9,9", x: 40, y: 63, z: 40, count: 8, sources: undefined } };
  const slowLogs = [];
  farLavaBeacon(slowBot, slowState, me, (line) => slowLogs.push(line));
  farLavaBeacon(slowBot, slowState, me, (line) => slowLogs.push(line));
  const inProgress = slowLogs.filter((l) => /far beacon scan in progress/.test(l));
  assert.equal(inProgress.length, 1, `incomplete scan throttled inside 30s: ${JSON.stringify(slowLogs)}`);
  assert.match(inProgress[0], /phase=\w+ loaded=\d+ sources=\d+ at 0,0/, `in-progress log is informative: ${inProgress[0]}`);
  assert.ok(slowState._portalLavaBeacon, "active beacon survives an incomplete scan");
  slowState._portalLavaScanNoteAt = Date.now() - 31001;
  farLavaBeacon(slowBot, slowState, me, (line) => slowLogs.push(line));
  assert.equal(slowLogs.filter((l) => /far beacon scan in progress/.test(l)).length, 2, "incomplete scan logs again after 30s");
});

test("[QA-2] flanking ±90° quasi-loop: 4th refusal bans bearing, shifts ring, resets on reached, shoreline branch", async () => {
  // A: genuine 4-beat loop on ring 4 bearing 7; every beat moves ~4.5m sideways.
  {
    const target = ringTarget(4, 7);
    const bot = makeBot({ y: 64, groundTop: 63, waterTarget: target });
    const state = {};
    const course = seedCourse(state, 4, 64);
    const logs = [];
    let beatGotos = 0;
    const exec = async (b, action) => {
      if (action.type !== "goto") return { ok: true, message: "ok" };
      beatGotos += 1;
      return await beatExec(b)(b, action);
    };
    for (let beat = 0; beat < 4; beat += 1) {
      beatGotos = 0;
      const start = logs.length;
      await stepStage(bot, state, exec, logs);
      telemetry.maxGotosPerBeat = Math.max(telemetry.maxGotosPerBeat, beatGotos);
      assert.ok(beatGotos <= 2, `QA-2 beat ${beat}: goto budget <= 2, saw ${beatGotos}`);
      const fresh = logs.slice(start);
      if (beat < 3) {
        assert.ok(fresh.some((l) => /\[scout\] no dry .* flanking (-?90)° .* \(\d\/3\)/.test(l)), `QA-2 beat ${beat}: ±90 flank chosen and counted: ${JSON.stringify(fresh)}`);
        assert.equal(course.flankTries["4:7"], beat + 1, `QA-2 beat ${beat}: flankTries increments to ${beat + 1}: ${JSON.stringify(course.flankTries)}`);
      } else {
        assert.ok(fresh.some((l) => /flank limit 3 on bearing=7 ring=4 — sector banned, ring shifted to 5/.test(l)), `QA-2 4th refusal logs ban+shift: ${JSON.stringify(fresh)}`);
      }
    }
    q2Course = course;
    assert.ok(Number(course.failed["b:7"]) > Date.now() - 1000, `QA-2 bearing 7 banned on 4th refusal: ${JSON.stringify(course.failed)}`);
    assert.ok(Number(course.failed[`t:${target.x},64,${target.z}`]) > 0, `QA-2 target sector banned on 4th refusal: ${JSON.stringify(course.failed)}`);
    assert.equal(course.ring, 5, `QA-2 course.ring shifted 4 -> 5: ${course.ring}`);
    assert.equal(course.flankTries["4:7"], undefined, `QA-2 flank counter cleared after 4th refusal: ${JSON.stringify(course.flankTries)}`);
  }
  // B: reset on reached: 1st flank arrives at goal -> counter disappears.
  {
    const target = ringTarget(4, 7);
    const bot = makeBot({ y: 64, groundTop: 63, waterTarget: target });
    const state = {};
    const course = seedCourse(state, 4, 64);
    const logs = [];
    const res = await stepStage(bot, state, beatExec(bot, { teleport: true }), logs);
    assert.ok(logs.some((l) => /\[scout\] no dry .* flanking (-?90)° .* \(1\/3\)/.test(l)), `QA-2 reached case flanked once: ${JSON.stringify(logs)}`);
    assert.equal(course.flankTries["4:7"], undefined, `QA-2 flankTries reset on reached goal: ${JSON.stringify(course.flankTries)}`);
    assert.match(String(res.message), /lava scout advanced|reconnoitred/, `QA-2 reached returns progress: ${res.message}`);
  }
  // C: ring 5 and ring 7 cap: 4th refusal still bans bearing and never exceeds ring 7.
  for (const ring of [5, 7]) {
    const target = ringTarget(ring, 7);
    const bot = makeBot({ y: 64, groundTop: 63, waterTarget: target });
    const state = {};
    const course = seedCourse(state, ring, 64, { tries: 3 });
    const logs = [];
    await stepStage(bot, state, beatExec(bot, { teleport: true }), logs);
    const expected = Math.min(7, ring + 1);
    assert.ok(logs.some((l) => new RegExp(`flank limit 3 on bearing=7 ring=${ring} — sector banned, ring shifted to ${expected}`).test(l)), `QA-2 ring ${ring}: ${JSON.stringify(logs)}`);
    assert.equal(course.ring, expected, `QA-2 ring ${ring} shifts to ${expected}: ${course.ring}`);
    assert.ok(Number(course.failed["b:7"]) > 0, `QA-2 ring ${ring} bearing 7 banned`);
    assert.equal(course.flankTries[`${ring}:7`], undefined, `QA-2 ring ${ring} counter cleared`);
  }
  // D: shoreline branch on 4th refusal (coastal y=63 brow -> shoreline descent goal).
  {
    const target = ringTarget(4, 7);
    const bot = makeBot({ y: 63, groundTop: 62, waterTarget: target });
    const state = {};
    const course = seedCourse(state, 4, 63, { tries: 3 });
    const logs = [];
    const actions = [];
    const exec = async (b, action) => {
      actions.push({ ...action });
      return await beatExec(b, { moveStep: 4 })(b, action);
    };
    await stepStage(bot, state, exec, logs);
    const shoreLog = logs.find((l) => /flank limit 3 on bearing=7 ring=4 — sector banned, shoreline descent/.test(l));
    assert.ok(shoreLog, `QA-2 shoreline branch chosen: ${JSON.stringify(logs)}`);
    const m = shoreLog.match(/shoreline descent (-?\d+),(\d+),(-?\d+)/);
    assert.ok(m, `shoreline log carries coordinates: ${shoreLog}`);
    const shore = { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
    assert.equal(bot.blockAt(new Vec3(shore.x, shore.y, shore.z))?.name, "air", "shoreline goal is a dry stand");
    assert.ok(actions.some((a) => a.type === "goto" && a.x === shore.x && a.y === shore.y && a.z === shore.z), `goto went to shoreline descent: ${JSON.stringify(actions)}`);
    assert.equal(course.ring, 5, `QA-2 shoreline branch shifts ring 4 -> 5: ${course.ring}`);
    assert.ok(Number(course.failed["b:7"]) > 0, "QA-2 shoreline branch bans bearing 7");
  }
});

test("[QA-3] distant skeleton >8m no-LoS keeps marching; <=8m, LoS and trident/melee still defended", async () => {
  const callDefense = async (bot, target = { x: 0, y: 0, z: 0, ring: 0, bearing: 0 }) => {
    const state = {};
    return await handleScoutDefense(bot, { state }, target);
  };
  const skeleton = (x, z) => ({ id: 7, name: "skeleton", kind: "Hostile mobs", position: new Vec3(x, 64, z), isValid: true });
  // 1. Far skeleton (10m), no LoS: armed bot must NOT hold for melee defense.
  {
    const bot = makeBot({ y: 64, armed: true, losWall: { x: 5, y: 65, z: 0 }, entities: { 7: skeleton(10, 0) } });
    const res = await callDefense(bot);
    assert.doesNotMatch(String(res.message), /holding for melee defense/, `QA-3 far no-LoS continues march: ${res.message}`);
    assert.match(String(res.message), /continuing march past distant skeleton@\d+\.\dm \(no LoS\) — no bearing ban/, `QA-3 passive message: ${res.message}`);
  }
  // 2. Same skeleton with LoS: protection retained.
  {
    const bot = makeBot({ y: 64, armed: true, entities: { 7: skeleton(10, 0) } });
    const res = await callDefense(bot);
    assert.match(String(res.message), /holding for melee defense/, `QA-3 LoS skeleton holds: ${res.message}`);
  }
  // 3. Skeleton at <=8m (5m): protection retained.
  {
    const bot = makeBot({ y: 64, armed: true, entities: { 7: skeleton(5, 0) } });
    const res = await callDefense(bot);
    assert.match(String(res.message), /holding for melee defense/, `QA-3 <=8m skeleton holds: ${res.message}`);
  }
  // 4. Trident drowned at 12m: protection retained.
  {
    const drowned = { id: 8, name: "drowned", kind: "Hostile mobs", position: new Vec3(12, 64, 0), isValid: true, heldItem: { name: "trident" } };
    const bot = makeBot({ y: 64, armed: true, entities: { 8: drowned } });
    const res = await callDefense(bot);
    assert.match(String(res.message), /holding for melee defense/, `QA-3 trident drowned holds: ${res.message}`);
  }
  // 5. Melee attacker at 3m: protection retained.
  {
    const zombie = { id: 9, name: "zombie", kind: "Hostile mobs", position: new Vec3(3, 64, 0), isValid: true };
    const bot = makeBot({ y: 64, armed: true, entities: { 9: zombie } });
    const res = await callDefense(bot);
    assert.match(String(res.message), /holding for melee defense/, `QA-3 melee attacker holds: ${res.message}`);
  }
  // 6. seekLavaStep hot path: armed bot hurt with far unseen skeleton continues the march.
  {
    const bot = makeBot({ y: 64, armed: true, losWall: { x: 5, y: 65, z: 0 }, entities: { 7: skeleton(10, 0) } });
    bot._lastHurtAt = Date.now();
    const state = {};
    seedCourse(state, 0, 64, { bearing: 4 });
    const logs = [];
    const res = await stepStage(bot, state, beatExec(bot, { moveStep: 4.5 }), logs);
    assert.doesNotMatch(String(res.message), /holding for (melee|ranged) defense/, `QA-3 hot seekLavaStep does not hold: ${res.message}`);
    assert.match(String(res.message), /lava scout advanced|reconnoitred|scout covered/, `QA-3 hot seekLavaStep marches: ${res.message}`);
  }
});

test("[QA-4] formatKickReason handles protodef, text/translate/code, Error stack, null/undefined and cycles", () => {
  const src = fs.readFileSync(new URL("../src/clear-run.js", import.meta.url), "utf8");
  const start = src.indexOf("function formatKickReason(");
  const end = src.indexOf("async function connect()", start);
  assert.ok(start >= 0 && end > start, "formatKickReason defined in clear-run.js");
  const formatKickReason = new Function(`${src.slice(start, end)}; return formatKickReason;`)();
  assert.equal(formatKickReason(null), "unknown");
  assert.equal(formatKickReason(undefined), "unknown");
  assert.equal(formatKickReason("Kicked by an operator"), "Kicked by an operator");
  const structured = { text: "Kicked!", translate: "multiplayer.disconnect.kicked", code: "E_KICK", status: 403 };
  const structuredOut = formatKickReason(structured);
  for (const piece of ["text=Kicked!", "translate=multiplayer.disconnect.kicked", "code=E_KICK", "status=403"]) {
    assert.ok(structuredOut.includes(piece), `QA-4 structured reason includes ${piece}: ${structuredOut}`);
  }
  const protodef = { json: { translate: "multiplayer.disconnect.flying", with: [] }, text: "Flying is not enabled", translate: "multiplayer.disconnect.flying", with: [], toString() { return "Flying is not enabled"; } };
  const protoOut = formatKickReason(protodef);
  assert.ok(protoOut.includes("text=Flying is not enabled") && protoOut.includes("translate=multiplayer.disconnect.flying"), `QA-4 protodef object: ${protoOut}`);
  assert.doesNotMatch(protoOut, /\[object Object\]/, "QA-4 protodef is not [object Object]");
  const err = new Error("socket closed");
  err.code = "ECONNRESET";
  const errOut = formatKickReason(err);
  assert.ok(errOut.includes("socket closed") && errOut.includes("code=ECONNRESET") && errOut.includes("|"), `QA-4 Error stack formatting: ${errOut}`);
  assert.ok(errOut.length <= 300, `QA-4 Error output stays bounded: ${errOut.length}`);
  const cycle = { text: "loop kick" };
  cycle.reason = cycle;
  const cycleOut = formatKickReason(cycle);
  assert.equal(typeof cycleOut, "string");
  assert.ok(cycleOut.includes("text=loop kick"), `QA-4 cyclic object with known key: ${cycleOut}`);
  const anonCycle = {};
  anonCycle.self = anonCycle;
  const anonOut = formatKickReason(anonCycle);
  assert.equal(typeof anonOut, "string");
  const nullProtoCycle = Object.create(null);
  nullProtoCycle.self = nullProtoCycle;
  const nullProtoOut = formatKickReason(nullProtoCycle);
  assert.equal(typeof nullProtoOut, "string", `QA-4 null-prototype cyclic object must not throw: ${String(nullProtoOut)}`);
});

test("[QA-5] invariants and hygiene: iron wear 0, gotoBudget<=2, 0 water entries, warnings 0, 0 seed coords", () => {
  assert.ok(q2Course, "QA-2 telemetry available");
  assert.equal(telemetry.waterEntries, 0, `QA-5 zero water entries: ${telemetry.waterEntries}`);
  assert.ok(telemetry.maxGotosPerBeat <= 2, `QA-5 gotoBudget <= 2 per beat: ${telemetry.maxGotosPerBeat}`);
  assert.equal(telemetry.ironWear, 0, "QA-5 iron_pickaxe wear 0");
  // Hygiene on the commit range and immutable source.
  const clean = spawnSync("git", ["diff", "c43fd7c", "HEAD", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout.trim(), "", `QA-5 agent/src worktree diff vs c43fd7c must be 0: ${clean.stdout}`);
  const files = spawnSync("git", ["diff", "--name-only", "f000a30", "c43fd7c", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(files.status, 0);
  assert.deepEqual(files.stdout.trim().split("\n").sort(), ["agent/src/clear-run.js", "agent/src/stages/overworld/portal.js"], "QA-5 only portal + clear-run changed in f000a30..c43fd7c");
  const numstat = spawnSync("git", ["diff", "--numstat", "f000a30", "c43fd7c", "--", "agent/src/stages/overworld/portal.js", "agent/src/clear-run.js", "agent/src/stages/overworld/shoreline.js"], { cwd: REPO_ROOT, encoding: "utf8" });
  const rows = numstat.stdout.trim().split("\n").map((l) => l.split("\t"));
  const stats = Object.fromEntries(rows.map(([a, d, f]) => [f.split("/").pop(), { added: Number(a), deleted: Number(d), net: Number(a) - Number(d) }]));
  assert.ok(stats["portal.js"].net <= 55, `QA-5 portal net <= +55: ${JSON.stringify(stats)}`);
  assert.ok(stats["clear-run.js"].net <= 15, `QA-5 clear-run net <= +15: ${JSON.stringify(stats)}`);
  assert.equal(stats["shoreline.js"], undefined, "QA-5 shoreline.js unchanged (0 lines)");
  const commitFiles = spawnSync("git", ["show", "--name-only", "--format=", "c43fd7c"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(commitFiles.status, 0);
  const srcCommitFiles = commitFiles.stdout.trim().split("\n").filter((f) => f.startsWith("agent/src/")).sort();
  assert.deepEqual(srcCommitFiles, ["agent/src/clear-run.js", "agent/src/stages/overworld/portal.js"], "QA-5 commit c43fd7c touches only portal + clear-run src files (frozen src untouched)");
  const diff = spawnSync("git", ["diff", "f000a30", "c43fd7c", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(diff.status, 0);
  const added = diff.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "QA-5 0 hardcoded seed coordinates in added src lines");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `QA-5 MaxListenersExceededWarning must be 0: ${warnings.join(",")}`);
}); });
