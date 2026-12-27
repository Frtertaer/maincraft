import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import {
  ascendToSurface,
  createOverworldPortalStage,
  farLavaBeacon,
  lavaScanDiagnostics,
  nextScoutTarget,
  sweepTargetFor,
} from "../src/stages/overworld/portal.js";

const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const ST = (n) => registry.blocksByName[n].defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = fs.readFileSync(new URL("../src/stages/overworld/portal.js", import.meta.url), "utf8");
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const telemetry = { maxGotosPerBeat: 0, waterEntries: 0, ironWear: 0, digs: 0 };
const circ = (a, b) => { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d); };

function flatWorld({ r = 80, groundY = 63, hill = null } = {}) {
  const aw = new World(null, null);
  const world = aw.sync;
  const lo = Math.floor(-r / 16);
  const hi = Math.floor(r / 16);
  for (let cx = lo; cx <= hi; cx += 1) {
    for (let cz = lo; cz <= hi; cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      for (let lx = 0; lx < 16; lx += 1) {
        for (let lz = 0; lz < 16; lz += 1) {
          const x = cx * 16 + lx;
          const z = cz * 16 + lz;
          const inHill = !!hill && x >= hill.x0 && x <= hill.x1 && z >= hill.z0 && z <= hill.z1;
          const gy = inHill ? hill.y : groundY;
          chunk.setBlockStateId({ x: lx, y: gy, z: lz }, ST("stone"));
          chunk.setSkyLight({ x: lx, y: gy + 3, z: lz }, 15);
        }
      }
      aw.setLoadedColumn(cx, cz, chunk);
    }
  }
  return world;
}

const SCAN_CELLS = [];
for (let cx = -8; cx <= 8; cx += 1) for (let cz = -8; cz <= 8; cz += 1) {
  const d = Math.hypot(cx * 16 + 8, cz * 16 + 8);
  if (d - 12 <= 112) SCAN_CELLS.push([cx, cz, d]);
}
SCAN_CELLS.sort((a, b) => a[2] - b[2]);

function emptyWorld(n) {
  const aw = new World(null, null);
  for (let i = 0; i < Math.min(n, SCAN_CELLS.length); i += 1) {
    const [cx, cz] = SCAN_CELLS[i];
    aw.setLoadedColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  }
  return aw.sync;
}

function lavaWorld(coords, { cx0 = -1, cx1 = 1, cz0 = -1, cz1 = 1 } = {}) {
  const aw = new World(null, null);
  for (let cx = cx0; cx <= cx1; cx += 1) for (let cz = cz0; cz <= cz1; cz += 1) {
    aw.setLoadedColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  }
  const world = aw.sync;
  for (const [x, y, z] of coords) world.setBlockStateId(new Vec3(x, y, z), ST("lava"));
  return world;
}

function heavyWorld() {
  const aw = new World(null, null);
  const lava = ST("lava");
  for (let cx = -1; cx <= 1; cx += 1) for (let cz = -1; cz <= 1; cz += 1) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (let y = 31; y <= 303; y += 16) for (let k = 0; k < 16; k += 1) {
      chunk.setBlockStateId({ x: k, y, z: (k * 7) % 16 }, lava);
    }
    aw.setLoadedColumn(cx, cz, chunk);
  }
  return aw.sync;
}

function scoutBot(world, pos) {
  return {
    entity: { position: new Vec3(...pos) }, world, registry, entities: {},
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    blockAt: (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))),
  };
}

function driveBeacon(bot, state, me, log = null) {
  for (let i = 0; i < 12; i += 1) {
    const lb = farLavaBeacon(bot, state, me, log);
    if (lb) return lb;
    if (Number(state._portalLavaScan?.at) > 0) return null;
  }
  return null;
}

function sweepCourse({ scanEmpty = null, sweepTarget = null, origin = { x: 0, y: 64, z: 0 } } = {}) {
  return {
    origin, anchor: { ...origin },
    sweep: {}, sweepFailed: {}, sweepDeferred: {}, sweepWater: {}, sweepWaterFails: {},
    boomerangs: {}, terrainBlocked: {}, sweepTarget, sweepLock: false, scanEmpty,
  };
}

const item = (name, count = 1) => ({ name, count, type: 1, slot: -1, metadata: 0, nbt: null, durabilityUsed: 0 });
const KIT = [
  item("stone_pickaxe"), item("iron_pickaxe"), item("cobblestone", 64),
  item("water_bucket"), item("bucket"), item("flint_and_steel"), item("cooked_beef", 4),
];

function makeStageBot(world, pos) {
  const slots = new Array(46).fill(null);
  KIT.forEach((it, i) => { if (i + 9 < 45) slots[i + 9] = { ...it, slot: i + 9 }; });
  const bot = new EventEmitter();
  const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };
  bot.username = "qa15";
  bot.registry = registry;
  bot.entity = {
    id: 0, position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
    height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true,
  };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 }; bot.players = {};
  bot.inventory = {
    slots,
    items() { return slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); },
    count(name) { return this.items().reduce((a, it) => a + (it.name === name ? Number(it.count) || 0 : 0), 0); },
    remove(name, count) {
      let left = count;
      for (let i = 9; i < 45 && left > 0; i += 1) {
        const e = slots[i];
        if (!e || e.name !== name) continue;
        const take = Math.min(left, Number(e.count) || 0);
        e.count -= take; left -= take;
        if (e.count <= 0) slots[i] = null;
      }
      return count - left;
    },
  };
  bot.blockAt = (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  bot.findBlocks = () => [];
  bot.findBlock = () => null;
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  bot.dig = async () => {
    telemetry.digs += 1;
    if (bot.heldItem?.name === "iron_pickaxe" || bot.held === "iron_pickaxe") {
      telemetry.ironWear += 1;
      bot.__ironPick.durabilityUsed += 1;
    }
    return false;
  };
  bot.placeBlock = async () => false;
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.setControlState = (name, val) => { controls[name] = !!val; };
  bot.clearControlStates = () => {
    for (const k of Object.keys(controls)) controls[k] = false;
    bot.__clears = (bot.__clears || 0) + 1;
  };
  bot.pathfinder = {
    movements: { canDig: true }, goal: null,
    setGoal(g) { this.goal = g; bot.__setGoals.push(g); },
    goto() { return Promise.resolve(); },
    stop() { this.goal = null; },
  };
  bot.world = world;
  bot.__controls = controls;
  bot.__setGoals = [];
  bot.__clears = 0;
  bot.__ironPick = slots.find((it) => it?.name === "iron_pickaxe");
  return bot;
}

async function runStage(bot, state, executeAction) {
  const stage = createOverworldPortalStage();
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b15-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    const ctx = {
      bot, state, control, token, snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: {}, blocksByName: {} },
      log: () => {},
      executeAction,
    };
    return await stage.step(bot, ctx);
  } finally {
    tracker.detach();
    control.release(token);
  }
}

describe("m2b15-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] circular angular closeness 0<->7, no cross-center sweep, rotational symmetry", () => {
  const world = flatWorld({ r: 80 });
  const bot = scoutBot(world, [0.5, 64, 0.5]);
  const markBearing = (c, b) => {
    for (let r = 0; r < 8; r += 1) c.scoutDone[`${r}:${b}`] = Date.now();
  };
  const course = (base, fenced = false) => {
    const c = {
      origin: { x: 0, y: 64, z: 0 }, anchor: { x: 0, y: 64, z: 0 },
      heading: base, lastScoutBearing: base, ring: 0, slot: 0,
      visited: {}, failed: {}, scoutDone: {},
    };
    if (fenced) c.hopAreas = [{ x: 0, y: 64, z: 0, radius: 40, until: Date.now() + 60000 }];
    return c;
  };
  for (const base of [0, 7]) {
    const c = course(base);
    markBearing(c, base);
    const t = nextScoutTarget(bot, { _portalLavaCourse: c });
    assert.ok(t, `base ${base} target exists`);
    assert.equal(circ(t.bearing, base), 1, `base ${base} picks angularly adjacent sector, not opposite: ${t.bearing}`);
    assert.ok(t.bearing === (base + 1) % 8 || t.bearing === (base + 7) % 8, `base ${base} adjacent: ${t.bearing}`);
  }
  for (const [base, near, far] of [[0, 2, 4], [7, 5, 3]]) {
    const c = course(base, true);
    for (let b = 0; b < 8; b += 1) if (b !== near && b !== far) markBearing(c, b);
    c.chunks = {};
    const angle = near * (Math.PI / 4);
    for (const d of [9, 18, 36, 54]) {
      c.chunks[`${Math.floor(0.5 + Math.cos(angle) * d) >> 4},${Math.floor(0.5 + Math.sin(angle) * d) >> 4}`] = "scanned";
    }
    const t = nextScoutTarget(bot, { _portalLavaCourse: c });
    assert.ok(t, `round-1 target exists for base ${base}`);
    assert.equal(t.bearing, near, `round-1 chooses circ 2 bearing ${near}, not opposite ${far}: got ${t.bearing}`);
    const a = t.bearing * (Math.PI / 4);
    assert.equal(t.ring, 0, "round-1 stays on the inner ring");
    assert.equal(t.x, Math.round(Math.cos(a) * 18), `bearing ${t.bearing} direction x`);
    assert.equal(t.z, Math.round(Math.sin(a) * 18), `bearing ${t.bearing} direction z`);
  }
  const chosen = [];
  for (let base = 0; base < 8; base += 1) {
    const c = course(base);
    markBearing(c, base);
    const t = nextScoutTarget(bot, { _portalLavaCourse: c });
    assert.ok(t, `rotational target exists for start ${base}`);
    assert.equal(circ(t.bearing, base), 1, `start ${base} chooses adjacent bearing: ${t.bearing}`);
    assert.equal(t.ring, 0, `start ${base} inner ring`);
    const a = t.bearing * (Math.PI / 4);
    assert.equal(t.x, Math.round(Math.cos(a) * 18), `start ${base} bearing ${t.bearing} x`);
    assert.equal(t.z, Math.round(Math.sin(a) * 18), `start ${base} bearing ${t.bearing} z`);
    chosen.push(t.bearing);
  }
  assert.ok(new Set(chosen).size >= 6, `rotational spread, no fixed seed bearing: ${chosen}`);

  const hill = flatWorld({ r: 80, hill: { x0: 30, x1: 50, z0: 30, z1: 50, y: 81 } });
  const sweepBot = scoutBot(hill, [56.5, 64, 0.5]);
  const hillCourse = () => {
    const c = sweepCourse();
    for (let b = 0; b < 8; b += 1) c.sweep[`0:${b}`] = Date.now();
    for (const b of [2, 3, 5, 6, 7]) c.sweepFailed[`1:${b}`] = Date.now() + 60000;
    return c;
  };
  const hc = hillCourse();
  const sw = sweepTargetFor(sweepBot, hc, { x: 56.5, y: 64, z: 0.5 });
  assert.ok(sw, "hill sweep target exists");
  assert.equal(sw.ring, 1, "sweep ring 1");
  assert.equal(sw.bearing, 1, `adjacent hilly sector beats opposite flat: ${JSON.stringify(sw)}`);
  assert.equal(sw.y, 82, "adjacent hill stand y=82");
  const hcFlat = hillCourse();
  hcFlat.sweepFailed["1:1"] = Date.now() + 60000;
  const swOpposite = sweepTargetFor(sweepBot, hcFlat, { x: 56.5, y: 64, z: 0.5 });
  assert.ok(swOpposite, "opposite flat sector is available");
  assert.equal(swOpposite.bearing, 4, `opposite flat sector selectable when adjacent absent: ${JSON.stringify(swOpposite)}`);
  assert.equal(swOpposite.y, 64, "opposite flat terrain y=64 is flatter than hill y=82");
});

test("[QA-2] empty scanned disc gate >=48m, ring/disc filtering, hostile scan edges", () => {
  const center = { x: 0, y: 64, z: 0 };
  const scanCase = (n) => {
    const b = scoutBot(emptyWorld(n), [0.5, 64, 0.5]);
    const st = {};
    const beacon = driveBeacon(b, st, center);
    return { beacon, st, diag: lavaScanDiagnostics(b) };
  };
  const c120 = scanCase(120);
  assert.equal(c120.beacon, null, "empty 120-chunk scan has no beacon");
  assert.ok(c120.st._portalLavaScanEmpty, "120 touched chunks record an empty disc");
  assert.equal(c120.st._portalLavaScanEmpty.radius, 64, "120 chunks => radius 64m");
  assert.equal(c120.st._portalLavaScanEmpty.x, 0, "disc tied to real scan centre x");
  assert.equal(c120.st._portalLavaScanEmpty.z, 0, "disc tied to real scan centre z");
  const c187 = scanCase(187);
  assert.equal(c187.beacon, null, "empty ~187-chunk scan has no beacon");
  assert.ok(c187.st._portalLavaScanEmpty, "~187 touched chunks record an empty disc");
  assert.equal(c187.st._portalLavaScanEmpty.radius, 80, "~187 chunks => radius 80m");
  const c64 = scanCase(64);
  assert.equal(c64.st._portalLavaScanEmpty?.radius, 48, "64 chunks => radius 48m gate boundary accepted");
  const c40 = scanCase(40);
  assert.equal(c40.beacon, null, "small scan has no beacon");
  assert.equal(c40.st._portalLavaScanEmpty ?? null, null, "40 chunks => radius 32m <48 is not recorded");
  assert.ok(Number(c40.st._portalLavaScan?.at) > 0, "small scan completed yet the radius gate refused it");

  const big = flatWorld({ r: 128 });
  const b0 = scoutBot(big, [0.5, 64, 0.5]);
  const t64 = nextScoutTarget(b0, { _portalLavaScanEmpty: { ...c120.st._portalLavaScanEmpty } });
  assert.ok(t64 && t64.ring >= 3, `radius 64 skips rings <=64: ${JSON.stringify(t64)}`);
  assert.ok(Math.hypot(t64.x, t64.z) > 64, `radius 64 target outside disc: ${JSON.stringify(t64)}`);
  const t80 = nextScoutTarget(b0, { _portalLavaScanEmpty: { ...c187.st._portalLavaScanEmpty } });
  assert.ok(t80 && t80.ring >= 4, `radius 80 skips 28/56/72 rings, target on outer ring: ${JSON.stringify(t80)}`);
  assert.ok(Math.hypot(t80.x, t80.z) > 80, `radius 80 target outside disc: ${JSON.stringify(t80)}`);

  const sw64 = sweepTargetFor(b0, sweepCourse({ scanEmpty: { at: Date.now(), x: 0, z: 0, radius: 64 } }), { x: 0.5, y: 64, z: 0.5 });
  assert.ok(sw64, "sweep with radius 64 selects an outer sector");
  assert.equal(sw64.ring, 2, `radius 64 skips 28/56 rings: ${JSON.stringify(sw64)}`);
  assert.ok(Math.hypot(sw64.cx ?? sw64.x, sw64.cz ?? sw64.z) > 64, "sweep control point outside disc");
  const sw80 = sweepTargetFor(b0, sweepCourse({ scanEmpty: { at: Date.now(), x: 0, z: 0, radius: 80 } }), { x: 0.5, y: 64, z: 0.5 });
  assert.equal(sw80, null, "radius 80 covers 28/56/72: no control point inside disc is offered");

  const bShift = scoutBot(big, [40.5, 64, 0.5]);
  const shiftCourse = {
    origin: { x: 40, y: 64, z: 0 }, anchor: { x: 40, y: 64, z: 0 },
    heading: 4, lastScoutBearing: 4, ring: 0, slot: 0, visited: {}, failed: {}, scoutDone: {},
  };
  const tShift = nextScoutTarget(bShift, { _portalLavaScanEmpty: { at: Date.now(), x: 0, z: 0, radius: 64 }, _portalLavaCourse: shiftCourse });
  assert.ok(tShift, "shifted anchor yields a target");
  assert.ok(tShift.ring >= 1, `ring0 inside disc is skipped: ${JSON.stringify(tShift)}`);
  assert.ok(Math.hypot(tShift.x, tShift.z) > 64, `in-disc ring points filtered: ${JSON.stringify(tShift)}`);

  const bFar = scoutBot(big, [100.5, 64, 0.5]);
  const tFar = nextScoutTarget(bFar, { _portalLavaScanEmpty: { at: Date.now(), x: 0, z: 0, radius: 64 } });
  assert.ok(tFar && tFar.ring === 0, `far bot gets a fresh local ring0 target: ${JSON.stringify(tFar)}`);
  assert.ok(Math.hypot(tFar.x, tFar.z) > 64, "fresh target is outside the old-center disc");
  assert.ok(Math.hypot(tFar.x - 100.5, tFar.z - 0.5) <= 25, "far target anchored around moved bot");

  {
    const b = scoutBot(heavyWorld(), [0.5, 64, 0.5]);
    const st = {};
    const r = farLavaBeacon(b, st, center);
    const diag = lavaScanDiagnostics(b);
    assert.equal(r, null, "incomplete heavy scan has no beacon");
    assert.notEqual(diag?.phase, "done", `heavy scan must stay incomplete: ${diag?.phase}`);
    assert.equal(st._portalLavaScan?.at, 0, "incomplete scan stays retryable at=0");
    assert.equal(st._portalLavaScanEmpty ?? null, null, "incomplete scan never records an empty disc");
  }
  {
    const coords = [];
    for (let x = 8; x <= 10; x += 1) for (let z = 8; z <= 10; z += 1) coords.push([x, 63, z]);
    const b = scoutBot(lavaWorld(coords), [8.5, 64, 8.5]);
    const st = {};
    const logs = [];
    const r = driveBeacon(b, st, { x: 9, y: 64, z: 9 }, (l) => logs.push(String(l)));
    assert.equal(r, null, "cluster inside 20m arrive window yields no beacon");
    assert.ok(Number(st._portalLavaScan?.at) > 0, "cluster scan completed");
    assert.equal(st._portalLavaScanEmpty ?? null, null, "clusters>0 never records an empty disc");
    assert.ok(Number(lavaScanDiagnostics(b)?.big) >= 1, "scan really saw clusters > 0");
    assert.ok(logs.some((l) => /far beacon suppressed/.test(l)), `suppressed log: ${logs.join(" | ")}`);
  }

  const pendingCourse = sweepCourse({ scanEmpty: { at: Date.now(), x: 0, z: 0, radius: 64 } });
  pendingCourse.sweepTarget = { x: 20, y: 64, z: 20, cx: 20, cz: 20, bearing: 1, ring: 0, radius: 28 };
  const pending = sweepTargetFor(b0, pendingCourse, { x: 0.5, y: 64, z: 0.5 });
  const insideDisc = !!pending && Math.hypot(pending.cx ?? pending.x, pending.cz ?? pending.z) <= 64;
  assert.equal(insideDisc, false, `pending sweep control point inside empty disc must not be returned: ${JSON.stringify(pending)}`);
});

test("[QA-3] compact hop automaton, clean reset and wall-failure preservation", async () => {
  const world = flatWorld({ r: 48 });
  const bot = makeStageBot(world, [0.5, 64, 0.5]);
  const done0 = {};
  for (let b = 0; b < 8; b += 1) done0[`0:${b}`] = Date.now();
  const mkCourse = (extra = {}) => ({
    origin: { x: 0, y: 64, z: 0 }, anchor: { x: 0, y: 64, z: 0 },
    heading: 0, lastScoutBearing: 0, ring: 0, slot: 0,
    visited: {}, failed: {}, scoutDone: { ...done0 }, ...extra,
  });
  const state = { _portalLavaCourse: mkCourse() };
  const runBeat = async ({ timeout = false, move = 0, clearTerrainTimeout = false } = {}) => {
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    state._portalLavaScan = { at: Date.now(), pos: { x: 0.5, y: 64, z: 0.5 } };
    if (clearTerrainTimeout) state._portalLavaCourse.terrainTimeoutAt = 0;
    const gotos = [];
    const before = bot.__clears;
    const exec = async (_b, action) => {
      if (action.type === "dig") {
        telemetry.digs += 1;
        return { ok: true, message: "dug" };
      }
      if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
      gotos.push(action);
      const p = bot.entity.position;
      const dx = action.x - p.x, dz = action.z - p.z;
      const span = Math.hypot(dx, dz);
      const f = span > 0 ? Math.min(1, move / span) : 0;
      const nx = p.x + dx * f, nz = p.z + dz * f;
      const feet = bot.blockAt(new Vec3(nx, p.y, nz));
      const head = bot.blockAt(new Vec3(nx, p.y + 1, nz));
      if (/water|lava/.test(`${feet?.name || ""} ${head?.name || ""}`)) telemetry.waterEntries += 1;
      else bot.entity.position = new Vec3(nx, p.y, nz);
      bot.setControlState("forward", true);
      bot.setControlState("jump", true);
      return timeout
        ? { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }
        : { ok: true, message: "went" };
    };
    const result = await runStage(bot, state, exec);
    telemetry.maxGotosPerBeat = Math.max(telemetry.maxGotosPerBeat, gotos.length);
    assert.ok(gotos.length >= 1 && gotos.length <= 2, `gotoBudget <= 2 per beat: ${gotos.length}`);
    assert.equal(bot.pathfinder.goal, null, "scoutGoto finally clears pathfinder goal");
    assert.equal(bot.__setGoals.at(-1), null, "scoutGoto finally calls setGoal(null)");
    assert.equal(bot.__controls.forward, false, "finally resets forward");
    assert.equal(bot.__controls.jump, false, "finally resets jump");
    assert.equal(bot.__clears - before, gotos.length, "one clearControlStates per scoutGoto");
    const c = state._portalLavaCourse;
    return {
      result, action: gotos.at(-1), gotos,
      course: {
        hopTimeoutStreak: c.hopTimeoutStreak, hopCleanStreak: c.hopCleanStreak,
        terrainBlocked: c.terrainBlocked, failed: c.failed, terrainFails: c.terrainFails,
      },
    };
  };
  const seq = [
    { timeout: true, move: 5 }, { timeout: true, move: 5 },
    { timeout: false, move: 5 }, { timeout: true, move: 5 },
    { timeout: false, move: 5 }, { timeout: false, move: 5 },
    { timeout: false, move: 5, clearTerrainTimeout: true },
  ];
  const beats = [];
  for (const o of seq) beats.push(await runBeat(o));
  assert.equal(beats[0].action.timeoutMs, 4500, "1st moving timeout keeps 4500ms long stride");
  const long0 = Math.hypot(beats[0].action.x - 0.5, beats[0].action.z - 0.5);
  assert.ok(long0 >= 14 && long0 <= 19, `1st long hop 14-18m: ${long0}`);
  assert.equal(beats[0].course.hopTimeoutStreak, 1, "1st moving timeout => streak 1");
  assert.equal(beats[0].course.hopCleanStreak, 0, "no clean streak yet");
  assert.equal(beats[1].action.timeoutMs, 4500, "2nd timeout still non-compact 4500ms");
  assert.equal(beats[1].course.hopTimeoutStreak, 2, "2 consecutive moving timeouts enter compact mode");
  assert.equal(beats[2].action.timeoutMs, 3000, "next dry hop uses compact 3000ms");
  const compactSpan = Math.hypot(beats[2].action.x - 0.5, beats[2].action.z - 0.5);
  assert.ok(compactSpan >= 7 && compactSpan <= 12, `compact 10/9/8m step: ${compactSpan}`);
  assert.equal(beats[2].course.hopTimeoutStreak, 2, "1 clean ok keeps compact threshold");
  assert.equal(beats[2].course.hopCleanStreak, 1, "1 clean ok counts clean=1");
  assert.equal(beats[3].action.timeoutMs, 3000, "compact active on intermediate timeout");
  assert.equal(beats[3].course.hopTimeoutStreak, 3, "moving timeout keeps compact active");
  assert.equal(beats[3].course.hopCleanStreak, 0, "intermediate moving timeout resets hopCleanStreak");
  assert.equal(beats[4].action.timeoutMs, 3000, "compact persists after 1 clean ok");
  assert.equal(beats[4].course.hopCleanStreak, 1, "clean streak 1 of 2");
  assert.equal(beats[5].action.timeoutMs, 3000, "2nd clean ok still runs compact then resets");
  assert.equal(beats[5].course.hopTimeoutStreak, 0, "2 consecutive clean ok restore long stride");
  assert.equal(beats[5].course.hopCleanStreak, 0, "clean streak cleared on restore");
  assert.equal(beats[6].action.timeoutMs, 4500, "long stride timeout 4500ms restored");
  const long1 = Math.hypot(beats[6].action.x - 0.5, beats[6].action.z - 0.5);
  assert.ok(long1 >= 14 && long1 <= 19, `long 14-18m hop restored: ${long1}`);

  state._portalLavaCourse = mkCourse({ hopTimeoutStreak: 2, hopCleanStreak: 0 });
  const wallBeats = [];
  for (let i = 0; i < 2; i += 1) wallBeats.push(await runBeat({ timeout: true, move: 0 }));
  for (const b of wallBeats) {
    assert.ok(b.gotos.every((g) => g.timeoutMs === 3000), "compact timeout governs wall attempts");
  }
  assert.equal(wallBeats[0].result.status, "blocked", `2 wall timeouts end blocked: ${JSON.stringify(wallBeats[0].result)}`);
  const wc = wallBeats[0].course;
  assert.equal(wc.hopTimeoutStreak, 2, "wall timeouts with moved<3 do not reset compact entry");
  assert.ok(Object.keys(wc.terrainBlocked || {}).some((k) => k.startsWith("s:1:")), `terrain fail cap blocks sector: ${JSON.stringify(wc.terrainBlocked)}`);
  assert.ok(Object.keys(wc.failed || {}).some((k) => k.startsWith("b:")), `bearing banned after terrain cap: ${JSON.stringify(wc.failed)}`);
  assert.ok(Object.values(wc.terrainFails || {}).every((v) => v < 2), "terrainFails cap consumed on block");

  state._portalLavaCourse = mkCourse({ hopTimeoutStreak: 2, hopCleanStreak: 0 });
  const clean1 = await runBeat({ timeout: false, move: 5 });
  assert.equal(clean1.action.timeoutMs, 3000, "compact active before clean hop");
  assert.equal(clean1.course.hopCleanStreak, 1, "1 clean ok increments hopCleanStreak");
  const wallBetween = await runBeat({ timeout: true, move: 0 });
  assert.equal(wallBetween.course.hopCleanStreak, 0, "intermediate pathfinder_timeout with moved<3 must reset hopCleanStreak so 2 clean ok hops after it cannot be non-consecutive");
});

test("[QA-4] m2b9/11/12/13 invariants, farLavaBeacon capture and safety telemetry", () => {
  assert.ok(telemetry.maxGotosPerBeat > 0 && telemetry.maxGotosPerBeat <= 2, `gotoBudget <= 2 per beat: ${telemetry.maxGotosPerBeat}`);
  assert.equal(telemetry.waterEntries, 0, `0 water entries: ${telemetry.waterEntries}`);
  assert.equal(telemetry.ironWear, 0, `iron_pickaxe wear === 0: ${telemetry.ironWear}`);
  assert.equal(telemetry.digs, 0, `no digs on dry flat route: ${telemetry.digs}`);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, "MaxListenersExceededWarning = 0");
  for (const [name, fn] of Object.entries({ ascendToSurface, createOverworldPortalStage, farLavaBeacon, nextScoutTarget, sweepTargetFor, lavaScanDiagnostics })) {
    assert.equal(typeof fn, "function", `${name} export intact`);
  }
  assert.match(SRC, /const SCOUT_FLANK_SECTOR_LIMIT = 3;/, "flankTries cap 3 intact");
  assert.match(SRC, /course\.flankTries\[flankKey\] = tries;/, "flankTries bookkeeping intact");
  assert.match(SRC, /async function ascentWaterCeilingEscape\(bot, ctx, feet, guard, within, budget\)/, "ascentWaterCeilingEscape intact");
  assert.match(SRC, /Math\.abs\(Number\(y\) - Number\(area\.y\)\) > 3/, "hopAreaBanned |dy|<=3 intact");
  assert.match(SRC, /course\.descentRays\.push\(/, "descentRays intact");
  assert.match(SRC, /const FAR_LAVA_FAIL_LIMIT = 3;/, "3/3 beacon cap intact");
  assert.match(SRC, /moldLakeAnchorKey\(pool\.sources\)/, "lavaPoolNear lake anchor key intact");
  const gotoDef = SRC.slice(SRC.indexOf("async function scoutGoto"), SRC.indexOf("function noteScoutReached"));
  assert.match(gotoDef, /finally\s*\{[\s\S]*setGoal\?\.\(null\)[\s\S]*clearControlStates\?\.\(\)/, "scoutGoto finally cleanup intact");

  const coords = [];
  for (let x = 29; x <= 31; x += 1) for (let z = -1; z <= 1; z += 1) coords.push([x, 63, z]);
  const world = lavaWorld(coords, { cx0: -1, cx1: 2, cz0: -1, cz1: 2 });
  const bot = scoutBot(world, [0.5, 64, 0.5]);
  const state = {};
  const lb = driveBeacon(bot, state, { x: 0, y: 64, z: 0 });
  assert.ok(lb, "farLavaBeacon captures the lake");
  assert.equal(lb.count, 9, `lake source count 9: ${JSON.stringify(lb)}`);
  assert.ok(Math.abs(lb.x - 30) <= 1 && Math.abs(lb.z) <= 1, `lake centroid near 30,0: ${JSON.stringify(lb)}`);
  assert.equal(state._portalLavaBeacon, lb, "active lake mirror stored");
  assert.equal(state._portalLavaScanEmpty, null, "beacon capture clears any empty scan disc");
});

test("[QA-5] immutable git audit 07576f0..497c70f, frozen/portal/test invariants, hygiene", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const srcNames = git("diff", "--name-only", "07576f0", "497c70f", "--", "agent/src/").trim().split("\n").filter(Boolean);
  assert.deepEqual(srcNames, ["agent/src/stages/overworld/portal.js"], "07576f0..497c70f touches only portal.js");
  const num = git("diff", "--numstat", "07576f0", "497c70f", "--", "agent/src/stages/overworld/portal.js").trim().split("\t").map(Number);
  assert.ok(num[0] > 0 && num[0] - num[1] <= 45, `portal.js net <= +45: +${num[0]}/-${num[1]} net=${num[0] - num[1]}`);
  assert.equal(git("diff", "--numstat", "07576f0", "497c70f", "--", "agent/src/").trim().split("\n").filter(Boolean).length, 1, "all other agent/src files = 0");
  assert.equal(git("diff", "--name-only", "07576f0", "497c70f", "--", "agent/test/").trim(), "", "agent/test/ unchanged in 07576f0..497c70f");
  const commitFiles = git("show", "--name-only", "--format=", "497c70f").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/stages/overworld/portal.js"], "497c70f commit touches only portal.js");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "497c70f", "--", ...frozen).trim(), "", "frozen 875ed33..497c70f = 0");
  assert.equal(git("diff", "07576f0", "497c70f", "--", ...frozen).trim(), "", "frozen 07576f0..497c70f = 0");
  const added = git("diff", "07576f0", "497c70f", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added coordinate literals");
  assert.equal(git("diff", "--check", "07576f0", "497c70f").trim(), "", "git diff --check clean in immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  assert.equal(/git\(\s*"diff"\s*,\s*"497c70f"\s*\)/.test(self), false, "no one-arg floating git diff in test");
  const HEAD_TOKEN = "HE" + "AD";
  assert.equal(self.includes(`"${HEAD_TOKEN}"`), false, "no floating HEAD reference in test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
