// m2b19 independent adversarial QA for commit fbb3ed9 (scanned-empty disc history + scout oscillation traps).
// Strictly additive: real exports, synthetic prismarine world (1.21.1), no src edits, no real timers.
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
  createOverworldPortalStage,
  farLavaBeacon,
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
const telemetry = { maxGotos: 0, water: 0, ironWear: 0 };

function flatWorld(r = 80, groundY = 63) {
  const aw = new World(null, null);
  const lo = Math.floor(-r / 16), hi = Math.floor(r / 16);
  for (let cx = lo; cx <= hi; cx += 1) {
    for (let cz = lo; cz <= hi; cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      for (let lx = 0; lx < 16; lx += 1) {
        for (let lz = 0; lz < 16; lz += 1) {
          chunk.setBlockStateId({ x: lx, y: groundY, z: lz }, ST("stone"));
          chunk.setSkyLight({ x: lx, y: groundY + 3, z: lz }, 15);
        }
      }
      aw.setLoadedColumn(cx, cz, chunk);
    }
  }
  return aw.sync;
}
function boxWorld(cx0, cx1, cz0, cz1, paint = null) {
  const aw = new World(null, null);
  for (let cx = cx0; cx <= cx1; cx += 1) {
    for (let cz = cz0; cz <= cz1; cz += 1) {
      aw.setLoadedColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
    }
  }
  const world = aw.sync;
  if (paint) paint(world);
  return world;
}
function heavyWorld() {
  const aw = new World(null, null);
  const lava = ST("lava");
  for (let cx = -1; cx <= 1; cx += 1) {
    for (let cz = -1; cz <= 1; cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      for (let y = 31; y <= 303; y += 16) {
        for (let k = 0; k < 16; k += 1) chunk.setBlockStateId({ x: k, y, z: (k * 7) % 16 }, lava);
      }
      aw.setLoadedColumn(cx, cz, chunk);
    }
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
function driveBeacon(bot, state, me) {
  for (let i = 0; i < 12; i += 1) {
    const lb = farLavaBeacon(bot, state, me, null);
    if (lb) return lb;
    if (Number(state._portalLavaScan?.at) > 0) return null;
  }
  return null;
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
  bot.username = "qa19";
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
  };
  bot.blockAt = (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  bot.findBlocks = () => [];
  bot.findBlock = () => null;
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  bot.dig = async () => {
    if (bot.heldItem?.name === "iron_pickaxe") {
      telemetry.ironWear += 1;
      bot.__ironPick.durabilityUsed += 1;
    }
    return false;
  };
  bot.placeBlock = async () => false;
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.setControlState = (name, val) => { controls[name] = !!val; };
  bot.clearControlStates = () => { for (const k of Object.keys(controls)) controls[k] = false; };
  bot.pathfinder = {
    movements: { canDig: true }, goal: null,
    setGoal(g) { this.goal = g; },
    goto() { return Promise.resolve(); },
    stop() { this.goal = null; },
  };
  bot.world = world;
  bot.__ironPick = slots.find((it) => it?.name === "iron_pickaxe");
  return bot;
}
async function runStage(bot, state, executeAction, log = () => {}) {
  const stage = createOverworldPortalStage();
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b19-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    return await stage.step(bot, {
      bot, state, control, token, snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: {}, blocksByName: {} }, log, executeAction,
    });
  } finally {
    tracker.detach();
    control.release(token);
  }
}
const POCKET_PTS = [
  [0.5, 0.5], [6.5, 0.5], [9.5, 5.5], [5.5, 9.5],
  [0.5, 6.5], [-4.5, 3.5], [-2.5, -1.5], [1.5, -4.5],
];
async function runOscillation(world, state, { injectSweep = false, trackDelete = false } = {}) {
  const bot = makeStageBot(world, [0.5, 64, 0.5]);
  const logs = [];
  const beats = [];
  let trapBearing = null, injected = null, t0 = 0, deleted = 0, absent = false;
  for (let beat = 0; beat < 8; beat += 1) {
    const pos = bot.entity.position;
    state._portalLavaScan = { at: Date.now(), pos: { x: pos.x, y: pos.y, z: pos.z } };
    if (beat === 7 && injectSweep) {
      const c = state._portalLavaCourse;
      trapBearing = c.lastScoutBearing;
      injected = { x: 60, y: 64, z: 0, cx: 60, cz: 0, bearing: 6, ring: 2, radius: 72 };
      c.sweepTarget = injected;
      if (trackDelete) {
        state._portalLavaCourse = new Proxy(c, {
          deleteProperty(t, p) {
            if (p === "lastScoutBearing") {
              deleted += 1;
              absent = Reflect.deleteProperty(t, p);
              return absent;
            }
            return Reflect.deleteProperty(t, p);
          },
        });
      }
      t0 = Date.now();
    }
    const gotos = [];
    const exec = async (b, action) => {
      if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
      gotos.push(action);
      if (beat < 7) {
        const p = POCKET_PTS[beat + 1];
        b.entity.position = new Vec3(p[0], 64, p[1]);
      } else {
        const p = b.entity.position;
        const dx = action.x - p.x, dz = action.z - p.z, span = Math.hypot(dx, dz);
        const f = span > 0 ? Math.min(1, 5 / span) : 0;
        b.entity.position = new Vec3(p.x + dx * f, p.y, p.z + dz * f);
      }
      const feet = b.blockAt(new Vec3(b.entity.position.x, b.entity.position.y, b.entity.position.z));
      const head = b.blockAt(new Vec3(b.entity.position.x, b.entity.position.y + 1, b.entity.position.z));
      if (/water|lava/.test(`${feet?.name || ""} ${head?.name || ""}`)) telemetry.water += 1;
      return { ok: true, message: "went" };
    };
    const result = await runStage(bot, state, exec, (l) => logs.push(String(l)));
    telemetry.maxGotos = Math.max(telemetry.maxGotos, gotos.length);
    beats.push({ gotos: gotos.length, result });
  }
  return { bot, logs, beats, trapBearing, injected, t0, deleted, absent };
}

describe("m2b19-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] persistent scanEmptyHistory: <=24, dedup <24m, pending vs old disc, gates and no starvation", () => {
  const now = Date.now();
  const world = flatWorld(80);
  const bot = scoutBot(world, [0.5, 64, 0.5]);
  const discA = { x: 41, z: 0, radius: 80, at: now };
  const discB = { x: 141, z: 0, radius: 80, at: now };
  const state = {
    _portalLavaCourse: {
      origin: { x: 1, y: 64, z: 1 }, anchor: { x: 1, y: 64, z: 1 },
      heading: 4, lastScoutBearing: 4, ring: 0, slot: 0, visited: {}, failed: {}, scoutDone: {},
    },
  };
  state._portalLavaScanEmpty = discA;
  const t1 = nextScoutTarget(bot, state);
  assert.ok(t1, "1A target with disc #1 exists");
  const c = state._portalLavaCourse;
  assert.equal(c.scanEmptyHistory.length, 1, "1A disc #1 recorded in history");
  assert.equal(c.scanEmpty.x, 41, "1A course.scanEmpty mirrors disc #1");
  assert.equal(t1.bearing, 4, `1A clearance chooses unexplored west vector: ${JSON.stringify(t1)}`);
  assert.equal(t1.ring, 2, "1A outer ring after disc #1 (54m > 39.99m clearance)");
  state._portalLavaScanEmpty = discB;
  const t2 = nextScoutTarget(bot, state);
  assert.equal(c.scanEmptyHistory.length, 2, "1A disc #2 appended without dropping history");
  assert.ok(c.scanEmptyHistory.some((e) => e.x === 41 && e.z === 0), "1A old disc #1 still in history");
  assert.equal(c.scanEmpty.x, 141, "1A course.scanEmpty rewritten to disc #2");
  assert.ok(t2 && t2.bearing === 4 && t2.x < 0, `1A clearance points away: ${JSON.stringify(t2)}`);
  assert.ok(Math.hypot(t2.x - 41, t2.z) > 80, "1A target outside history disc #1");

  bot.entity.position = new Vec3(41, 64, 0);
  const t3 = nextScoutTarget(bot, state);
  assert.ok(t3, "1A bot at old disc centre still receives a target");
  assert.ok(t3.ring >= 4, `1A old disc still raises start ring: ${t3.ring}`);
  assert.ok(Math.hypot(t3.x - 41, t3.z) > 80, `1A old disc still filters inner cells: ${JSON.stringify(t3)}`);

  bot.entity.position = new Vec3(0.5, 64, 0.5);
  const oldPending = { x: 45, y: 64, z: 1, cx: 45, cz: 1, bearing: 0, ring: 0, radius: 28 };
  c.sweepTarget = oldPending;
  const sw = sweepTargetFor(bot, c, { x: 0.5, y: 64, z: 0.5 });
  assert.ok(sw, "1A fresh sweep exists after invalidating pending");
  assert.notEqual(sw, oldPending, "1A pending inside old disc #1 is rejected, not returned");
  assert.equal(sw.ring, 1, `1A sweep skips ring 0 inside old disc: ${JSON.stringify(sw)}`);
  assert.equal(sw.bearing, 4, "1A sweep clearance chooses outer west vector");
  assert.ok(Math.hypot((sw.cx ?? sw.x) - 41, sw.cz ?? sw.z) > 80, "1A fresh sweep control point outside old disc");
  const allCovered = {
    origin: { x: 0, y: 64, z: 0 }, anchor: { x: 0, y: 64, z: 0 },
    sweep: {}, sweepFailed: {}, sweepDeferred: {}, sweepWater: {}, sweepWaterFails: {},
    boomerangs: {}, terrainBlocked: {}, sweepLock: false,
    scanEmpty: { x: 141, z: 0, radius: 80, at: now },
    scanEmptyHistory: [{ x: 0, z: 0, radius: 80, at: now }],
  };
  assert.equal(sweepTargetFor(bot, allCovered, { x: 0.5, y: 64, z: 0.5 }), null, "1B old history disc blocks all sweep rings while scanEmpty is elsewhere");

  const sDedupe = {};
  for (let i = 0; i < 5; i += 1) {
    sDedupe._portalLavaScanEmpty = { x: 200 + i * 5, z: 0, radius: 80, at: now };
    nextScoutTarget(bot, sDedupe);
  }
  assert.equal(sDedupe._portalLavaCourse.scanEmptyHistory.length, 1, "1B 5 close centres (<24m) deduplicated to one disc");
  const sCap = {};
  for (let i = 0; i < 32; i += 1) {
    sCap._portalLavaScanEmpty = { x: 500 + i * 30, z: 0, radius: 80, at: now };
    nextScoutTarget(bot, sCap);
  }
  const hist = sCap._portalLavaCourse.scanEmptyHistory;
  assert.equal(hist.length, 24, `1B hard cap <=24: ${hist.length}`);
  assert.equal(hist[0].x, 740, "1B oldest evicted (i=8 first)");
  assert.equal(hist[hist.length - 1].x, 1430, "1B newest retained (i=31 last)");

  const small = {};
  const smallBot = scoutBot(boxWorld(-3, 3, -3, 3), [0.5, 64, 0.5]);
  assert.equal(driveBeacon(smallBot, small, { x: 0, y: 64, z: 0 }), null);
  assert.equal(small._portalLavaScanEmpty ?? null, null, "1B <48m scan (49 chunks -> radius 32) never records an empty disc");
  assert.ok(Number(small._portalLavaScan?.at) > 0, "1B small scan was complete, refused by radius gate");
  nextScoutTarget(smallBot, small);
  assert.equal(small._portalLavaCourse.scanEmptyHistory.length, 0, "1B refused scan not appended to history");
  const enough = {};
  const enoughBot = scoutBot(boxWorld(-4, 3, -4, 3), [0.5, 64, 0.5]);
  assert.equal(driveBeacon(enoughBot, enough, { x: 0, y: 64, z: 0 }), null);
  assert.equal(enough._portalLavaScanEmpty?.radius, 48, "1B 64 chunks -> radius 48 gate boundary accepted");
  nextScoutTarget(enoughBot, enough);
  assert.equal(enough._portalLavaCourse.scanEmptyHistory.length, 1, "1B accepted scan recorded once");
  const heavy = {};
  const heavyBot = scoutBot(heavyWorld(), [0.5, 64, 0.5]);
  const realPerf = performance.now;
  let fakeClock = 1_000_000;
  performance.now = () => { fakeClock += 10_000; return fakeClock; };
  try {
    assert.equal(driveBeacon(heavyBot, heavy, { x: 0, y: 64, z: 0 }), null);
  } finally {
    performance.now = realPerf;
  }
  assert.equal(heavy._portalLavaScanEmpty ?? null, null, "1B incomplete scan never records a disc");
  assert.equal(heavy._portalLavaScan?.at, 0, "1B incomplete scan stays retryable");
  nextScoutTarget(heavyBot, heavy);
  assert.equal(heavy._portalLavaCourse.scanEmptyHistory.length, 0, "1B incomplete scan not appended");
  const cluster = {};
  const clusterBot = scoutBot(boxWorld(-1, 1, -1, 1, (w) => {
    for (let x = 8; x <= 10; x += 1) for (let z = 8; z <= 10; z += 1) w.setBlockStateId(new Vec3(x, 63, z), ST("lava"));
  }), [8.5, 64, 8.5]);
  assert.equal(driveBeacon(clusterBot, cluster, { x: 9, y: 64, z: 9 }), null);
  assert.equal(cluster._portalLavaScanEmpty ?? null, null, "1B clusters>0 scan never records an empty disc");
  nextScoutTarget(clusterBot, cluster);
  assert.equal(cluster._portalLavaCourse.scanEmptyHistory.length, 0, "1B clusters>0 scan not appended");

  const starBot = scoutBot(flatWorld(128), [0.5, 64, 0.5]);
  const tStar = nextScoutTarget(starBot, { _portalLavaScanEmpty: { x: 0, z: 0, radius: 80, at: now } });
  assert.ok(tStar, "1B no null/starvation when inner rings are fully covered");
  assert.ok(tStar.ring >= 4, `1B auto-advances to outer ring: ring=${tStar.ring}`);
  assert.ok(Math.hypot(tStar.x, tStar.z) > 80, `1B outer target outside covered disc: ${JSON.stringify(tStar)}`);
});

test("[QA-2] noteScoutProgress oscillation trap (7 bits, net<20m) vs honest progress", async () => {
  const world = flatWorld(80);
  const state = {};
  const run = await runOscillation(world, state, { injectSweep: true, trackDelete: true });
  for (let i = 0; i < run.beats.length; i += 1) {
    assert.ok(run.beats[i].gotos >= 1 && run.beats[i].gotos <= 2, `2A beat ${i + 1} gotoBudget <= 2: ${run.beats[i].gotos}`);
  }
  assert.equal(run.deleted, 1, "2A noteScoutProgress deletes lastScoutBearing");
  assert.equal(run.absent, true, "2A deleted lastScoutBearing is absent/undefined");
  const c = state._portalLavaCourse;
  const pocket = (c.scoutPockets || []).at(-1);
  assert.ok(pocket, "2A trap pocket recorded");
  assert.equal(pocket.radius, 20, "2A trap pocket radius = 20m");
  assert.equal(pocket.x, 1, "2A pocket anchored at window x");
  assert.equal(pocket.z, 1, "2A pocket anchored at window z");
  assert.ok(Math.abs(pocket.until - (run.t0 + 180000)) <= 5000, `2A pocket ban ~180s: ${pocket.until - run.t0}`);
  const ban = c.failed[`b:${run.trapBearing}`];
  assert.ok(Number(ban) > run.t0 + 170000 && Number(ban) <= Date.now() + 181000, `2A trapped bearing ${run.trapBearing} banned ~180s: ${Number(ban) - run.t0}`);
  const sf = c.sweepFailed?.["2:6"];
  assert.ok(Number(sf) > run.t0 + 170000 && Number(sf) <= Date.now() + 181000, `2A stuck sweepTarget banned ~180s: ${Number(sf) - run.t0}`);
  assert.equal(c.sweepTarget, null, "2A stuck pending sweepTarget cleared");
  assert.ok(run.logs.some((l) => /no net progress over 7 hops/.test(l) && /banned 180s/.test(l)), `2A trap log emitted: ${run.logs.filter((l) => /net progress/.test(l))}`);
  const next = nextScoutTarget(run.bot, state);
  assert.ok(next, "2A next target exists after trap");
  assert.notEqual(next.bearing, run.trapBearing, "2A next target leaves trapped bearing");
  assert.ok(next.ring >= 1, `2A next choice goes to outer ring: ${JSON.stringify(next)}`);
  assert.ok(Math.hypot(next.x - pocket.x, next.z - pocket.z) > 20, `2A next target leaves trap pocket: ${JSON.stringify(next)}`);

  const world2 = flatWorld(80);
  const bot2 = makeStageBot(world2, [0, 64, 0]);
  const state2 = {};
  const logs2 = [];
  for (let beat = 0; beat < 8; beat += 1) {
    const pos = bot2.entity.position;
    state2._portalLavaScan = { at: Date.now(), pos: { x: pos.x, y: pos.y, z: pos.z } };
    const gotos = [];
    const exec = async (b, action) => {
      if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
      gotos.push(action);
      b.entity.position = new Vec3(5 * (beat + 1), 64, 0);
      return { ok: true, message: "went" };
    };
    await runStage(bot2, state2, exec, (l) => logs2.push(String(l)));
    assert.ok(gotos.length >= 1 && gotos.length <= 2, `2B beat ${beat + 1} gotoBudget <= 2: ${gotos.length}`);
  }
  const c2 = state2._portalLavaCourse;
  assert.equal(logs2.some((l) => /no net progress/.test(l)), false, "2B honest progress emits no trap log");
  assert.equal((c2.scoutPockets || []).length, 0, "2B honest progress records no trap pocket");
  assert.equal(c2.scoutWindow.n, 3, `2B window reset at net>=20m and advanced honestly: ${JSON.stringify(c2.scoutWindow)}`);
  assert.equal(c2.scoutWindow.x, 20, "2B window anchor re-based at the >=20m point");
  assert.equal(Object.keys(c2.failed || {}).some((k) => k.startsWith("b:")), false, "2B honest progress creates no trapped-bearing ban");
});

test("[QA-3] Number(null)===0 bias, 8-bearing rotational symmetry and cross-run isolation", async () => {
  const world = flatWorld(80);
  const runSym = (withNull) => {
    const chosen = [];
    for (let h = 0; h < 8; h += 1) {
      const bot = scoutBot(world, [0.5, 64, 0.5]);
      const c = {
        origin: { x: 1, y: 64, z: 1 }, anchor: { x: 1, y: 64, z: 1 },
        heading: h, ring: 0, slot: 0, visited: {}, failed: {}, scoutDone: {},
      };
      if (withNull) c.lastScoutBearing = null;
      const t = nextScoutTarget(bot, { _portalLavaCourse: c });
      assert.ok(t, `3A target for heading ${h}`);
      chosen.push(t.bearing);
    }
    return chosen;
  };
  const undef = runSym(false);
  assert.deepEqual(undef, [0, 1, 2, 3, 4, 5, 6, 7], "3A undefined lastScoutBearing is rotationally equivariant");

  const stateA = {};
  stateA._portalLavaScanEmpty = { x: 141, z: 0, radius: 80, at: Date.now() };
  const worldIso = flatWorld(80);
  const runA = await runOscillation(worldIso, stateA, {});
  const cA = stateA._portalLavaCourse;
  assert.ok((cA.scoutPockets || []).length === 1, "3B run A recorded a trap pocket");
  assert.equal(cA.scanEmptyHistory.length, 1, "3B run A recorded scanEmptyHistory");
  assert.ok(Object.keys(cA.failed || {}).some((k) => k.startsWith("b:")), "3B run A recorded trapped-bearing ban");
  const stateB = {};
  const tB = nextScoutTarget(scoutBot(worldIso, [0.5, 64, 0.5]), stateB);
  assert.ok(tB, "3B clean run B target exists");
  assert.equal(stateB._portalLavaCourse.scanEmptyHistory.length, 0, "3B run B history is empty (no module-level leak)");
  assert.equal((stateB._portalLavaCourse.scoutPockets || []).length, 0, "3B run B has 0 inherited trap pockets");
  assert.equal(Object.keys(stateB._portalLavaCourse.failed || {}).length, 0, "3B run B has 0 inherited bans");
  assert.equal(cA.scanEmptyHistory.length, 1, "3B run A history untouched by run B");
  assert.ok((cA.scoutPockets || []).length >= 1, "3B run A pockets untouched by run B");

  const nul = runSym(true);
  assert.deepEqual(nul, [0, 1, 2, 3, 4, 5, 6, 7], `3A lastScoutBearing=null must not collapse to bearing 0 (Number(null)===0): ${nul}`);
});

test("[QA-4] m2b15/m2b12/m2b13 non-regression and safety invariants", async () => {
  assert.match(SRC, /const SCOUT_STEP_MIN = 14;/, "compact hop min step 14 intact");
  assert.match(SRC, /const SCOUT_STEP_MAX = 18;/, "compact hop max step 18 intact");
  assert.match(SRC, /const SCOUT_COMPACT_STEPS = \[10, 9, 8\];/, "compact 10/9/8 steps intact");
  assert.match(SRC, /const SCOUT_COMPACT_TIMEOUT_MS = 3000;/, "compact timeout 3000ms intact");
  assert.match(SRC, /const SCOUT_TIMEOUT_MS = 4500/, "long timeout 4500ms intact");
  assert.match(SRC, /if \(course\.hopCleanStreak >= 2\) \{ course\.hopTimeoutStreak = 0; course\.hopCleanStreak = 0; \}/, "2 clean hops restore long stride");
  assert.match(SRC, /moldLakeAnchorKey\(pool\.sources\)/, "lavaPoolNear moldLakeAnchorKey intact");

  const compatBot = scoutBot(flatWorld(96), [0.5, 64, 0.5]);
  const compatState = { _portalLavaScanEmpty: { x: 0, z: 0, radius: 64, at: Date.now() } };
  const tCompat = nextScoutTarget(compatBot, compatState);
  assert.ok(tCompat && tCompat.ring >= 3, `4A legacy course.scanEmpty gates inner rings: ${JSON.stringify(tCompat)}`);
  assert.equal(compatState._portalLavaCourse.scanEmpty.radius, 64, "4A course.scanEmpty compatible mirror");
  const legacySweep = {
    origin: { x: 0, y: 64, z: 0 }, anchor: { x: 0, y: 64, z: 0 },
    sweep: {}, sweepFailed: {}, sweepDeferred: {}, sweepWater: {}, sweepWaterFails: {},
    boomerangs: {}, terrainBlocked: {}, sweepLock: false,
    scanEmpty: { x: 0, z: 0, radius: 64, at: Date.now() },
  };
  const swCompat = sweepTargetFor(compatBot, legacySweep, { x: 0.5, y: 64, z: 0.5 });
  assert.ok(swCompat && swCompat.ring === 2, `4A legacy scanEmpty alone drives sweep: ${JSON.stringify(swCompat)}`);

  const world = flatWorld(48);
  const bot = makeStageBot(world, [0.5, 64, 0.5]);
  const done0 = {};
  for (let b = 0; b < 8; b += 1) done0[`0:${b}`] = Date.now();
  const mkCourse = (extra = {}) => ({
    origin: { x: 0, y: 64, z: 0 }, anchor: { x: 0, y: 64, z: 0 },
    heading: 0, lastScoutBearing: 0, ring: 0, slot: 0,
    visited: {}, failed: {}, scoutDone: { ...done0 }, ...extra,
  });
  const state = { _portalLavaCourse: mkCourse({ hopTimeoutStreak: 2, hopCleanStreak: 0 }) };
  const beat = async ({ timeout = false, move = 0 } = {}) => {
    bot.entity.position = new Vec3(0.5, 64, 0.5);
    state._portalLavaScan = { at: Date.now(), pos: { x: 0.5, y: 64, z: 0.5 } };
    const gotos = [];
    const exec = async (_b, action) => {
      if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
      gotos.push(action);
      const p = bot.entity.position;
      const dx = action.x - p.x, dz = action.z - p.z, span = Math.hypot(dx, dz);
      const f = span > 0 ? Math.min(1, move / span) : 0;
      bot.entity.position = new Vec3(p.x + dx * f, p.y, p.z + dz * f);
      return timeout ? { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" } : { ok: true, message: "went" };
    };
    const result = await runStage(bot, state, exec);
    telemetry.maxGotos = Math.max(telemetry.maxGotos, gotos.length);
    assert.ok(gotos.length >= 1 && gotos.length <= 2, `4B gotoBudget <= 2: ${gotos.length}`);
    assert.equal(bot.pathfinder.goal, null, "4B pathfinder goal cleared");
    return { gotos, result, c: state._portalLavaCourse };
  };
  const p0 = await beat({ move: 5 });
  assert.equal(p0.gotos[0].timeoutMs, 3000, "4B compact hop timeout 3000ms");
  const span0 = Math.hypot(p0.gotos[0].x - 0.5, p0.gotos[0].z - 0.5);
  assert.ok(span0 >= 7 && span0 <= 12, `4B compact 10/9/8m hop span: ${span0}`);
  assert.equal(p0.c.hopTimeoutStreak, 2, "4B compact threshold retained after 1 clean");
  assert.equal(p0.c.hopCleanStreak, 1, "4B clean streak 1");
  const p1 = await beat({ move: 5 });
  assert.equal(p1.gotos[0].timeoutMs, 3000, "4B second clean hop still compact");
  assert.equal(p1.c.hopTimeoutStreak, 0, "4B 2 clean hops restore long stride");
  assert.equal(p1.c.hopCleanStreak, 0, "4B clean streak cleared on restore");
  const p2 = await beat({ move: 5 });
  assert.equal(p2.gotos[0].timeoutMs, 4500, "4B long stride timeout 4500ms restored");
  const longSpan = Math.hypot(p2.gotos[0].x - 0.5, p2.gotos[0].z - 0.5);
  assert.ok(longSpan >= 14 && longSpan <= 19, `4B long 14-18m hop restored: ${longSpan}`);

  state._portalLavaCourse = mkCourse({ hopTimeoutStreak: 2, hopCleanStreak: 0 });
  await beat({ move: 5 });
  const wall = await beat({ timeout: true, move: 0 });
  assert.ok(wall.gotos.every((g) => g.timeoutMs === 3000), "4C wall attempts stay compact 3000ms");
  assert.equal(wall.c.hopTimeoutStreak, 2, "4C moved<3 holds compact threshold");
  assert.equal(wall.c.hopCleanStreak, 0, "4C moved<3 resets hopCleanStreak");
  assert.ok(Object.keys(wall.c.terrainBlocked || {}).some((k) => k.startsWith("s:1:")), "4C wall sector blocked");
  assert.ok(Object.keys(wall.c.failed || {}).some((k) => k.startsWith("b:")), "4C wall bearing banned");

  const lakeWorld = boxWorld(-1, 2, -1, 1, (w) => {
    for (let x = 29; x <= 31; x += 1) for (let z = -1; z <= 1; z += 1) w.setBlockStateId(new Vec3(x, 63, z), ST("lava"));
  });
  const lakeBot = scoutBot(lakeWorld, [0.5, 64, 0.5]);
  const lakeState = {};
  const lb = driveBeacon(lakeBot, lakeState, { x: 0, y: 64, z: 0 });
  assert.ok(lb, "4D farLavaBeacon captures the lake");
  assert.equal(lb.count, 9, "4D lake source count 9");
  assert.ok(Math.abs(lb.x - 30) <= 1 && Math.abs(lb.z) <= 1, `4D lake centroid near 30,0: ${JSON.stringify(lb)}`);
  assert.equal(lakeState._portalLavaBeacon, lb, "4D active lake mirror stored");
  assert.equal(lakeState._portalLavaScanEmpty ?? null, null, "4D beacon capture clears empty disc");

  assert.ok(telemetry.maxGotos > 0 && telemetry.maxGotos <= 2, `4E gotoBudget <= 2: ${telemetry.maxGotos}`);
  assert.equal(telemetry.water, 0, `4E 0 water entries: ${telemetry.water}`);
  assert.equal(telemetry.ironWear, 0, `4E iron_pickaxe wear === 0: ${telemetry.ironWear}`);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, "4E MaxListenersExceededWarning = 0");
});

test("[QA-5] immutable git audit a241aab..fbb3ed9 and hygiene", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "a241aab", "fbb3ed9", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  const byPath = Object.fromEntries(rows.map(([a, d, p]) => [p, { add: Number(a), del: Number(d) }]));
  assert.deepEqual(Object.keys(byPath), ["agent/src/stages/overworld/portal.js"], "a241aab..fbb3ed9 touches only portal.js in agent/src");
  const portal = byPath["agent/src/stages/overworld/portal.js"];
  assert.ok(portal.add > 0 && portal.add - portal.del <= 55, `portal.js net <= +55: +${portal.add}/-${portal.del}`);
  assert.equal(rows.length, 1, "all other agent/src files = 0 diff in immutable range");
  assert.equal(git("diff", "--name-only", "a241aab", "fbb3ed9", "--", "agent/test/").trim(), "", "agent/test unchanged in a241aab..fbb3ed9");
  const commitFiles = git("show", "--name-only", "--format=", "fbb3ed9").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/stages/overworld/portal.js"], "fbb3ed9 commit touches only portal.js");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "fbb3ed9", "--", ...frozen).trim(), "", "frozen 875ed33..fbb3ed9 = 0");
  assert.equal(git("diff", "a241aab", "fbb3ed9", "--", ...frozen).trim(), "", "frozen a241aab..fbb3ed9 = 0");
  const added = git("diff", "a241aab", "fbb3ed9", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(added.filter((l) => /\b(?:x|y|z)\s*[:=]\s*-?\d/.test(l)).length, 0, "0 added seed coordinate literals");
  assert.equal(git("diff", "--check", "a241aab", "fbb3ed9").trim(), "", "git diff --check clean in immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  assert.equal(/git\(\s*"diff"\s*,\s*"fbb3ed9"\s*\)/.test(self), false, "no one-arg floating git diff in test");
  const HEAD_TOKEN = "HE" + "AD";
  assert.equal(self.includes(`"${HEAD_TOKEN}"`), false, "no floating HEAD reference in test");
  assert.equal(/setTimeout\s*\(/.test(self), false, "no real setTimeout in test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
