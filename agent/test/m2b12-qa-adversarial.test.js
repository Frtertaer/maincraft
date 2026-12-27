// m2b12 independent adversarial QA for commit 6740569 (portal.js + shoreline.js).
// Read-only against agent/src; synthetic worlds and real engine exports only.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { Vec3 } from "vec3";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { ascendToSurface, createOverworldPortalStage, farLavaBeacon } from "../src/stages/overworld/portal.js";
import { flankHop, shoreDescentHop, waterlineExitHop } from "../src/stages/overworld/shoreline.js";
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const telemetry = { digs: 0, waterEntries: 0 };
const allBots = [];
const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const K = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
const norm = (deg) => ((Number(deg) || 0) % 360 + 360) % 360;
const angDist = (a, b) => Math.abs(((Number(a) - Number(b)) % 360 + 540) % 360 - 180);
function makeWorld(skyLight = 15) {
  const map = new Map();
  const mk = (name, x, y, z) => {
    const air = AIR_RE.test(name);
    const fluid = FLUID_RE.test(name);
    const props = /^(lava|water)$/.test(name) ? { level: 0 } : {};
    return {
      name,
      boundingBox: air || fluid ? "empty" : "block",
      position: new Vec3(x, y, z),
      skyLight: air ? skyLight : 0,
      stateProperties: props,
      getProperties: () => props,
    };
  };
  return {
    set(x, y, z, name) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      map.set(K(x, y, z), name == null ? null : mk(name, x, y, z));
      return this;
    },
    get(x, y, z) {
      x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
      const k = K(x, y, z);
      return map.has(k) ? map.get(k) : mk("air", x, y, z);
    },
  };
}
function floorWorld(y = 62, r = 40, skyLight = 15) {
  const w = makeWorld(skyLight);
  for (let x = -r; x <= r; x += 1) for (let z = -r; z <= r; z += 1) w.set(x, y, z, "stone");
  return w;
}
// Radial staircase: centre column stays clear so a bot standing at y=65/66/67
// sees sky; outward columns step down 65/64/63/62 so dry descent is possible.
function stairWorld(skyLight = 15) {
  const w = makeWorld(skyLight);
  for (let x = -32; x <= 32; x += 1) {
    for (let z = -32; z <= 32; z += 1) {
      if (x === 0 && z === 0) { w.set(0, 62, 0, "stone"); continue; }
      const rr = Math.hypot(x, z);
      const fy = rr <= 3.5 ? 65 : rr <= 6.5 ? 64 : rr <= 9.5 ? 63 : 62;
      w.set(x, fy, z, "stone");
    }
  }
  return w;
}
function item(name, count = 1, extra = {}) {
  return {
    name, count, type: 1, slot: -1, metadata: 0, nbt: null, durabilityUsed: 0,
    maxDurability: /pickaxe$/.test(name) ? (name === "iron_pickaxe" ? 250 : 131) : undefined,
    ...extra,
  };
}
const KIT = [
  item("stone_pickaxe", 1),
  item("iron_pickaxe", 1),
  item("cobblestone", 64),
  item("water_bucket", 1),
  item("bucket", 1),
  item("flint_and_steel", 1),
  item("cooked_beef", 4),
];
function makeBot(world, pos, inventory = KIT, opts = {}) {
  const slots = new Array(46).fill(null);
  inventory.forEach((it, i) => { if (i + 9 < 45) slots[i + 9] = { ...it, slot: i + 9 }; });
  const bot = new EventEmitter();
  const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false };
  const setGoals = [];
  bot.username = "qa12";
  bot.registry = { blocksByName: {}, itemsByName: {} };
  bot.entity = {
    id: 0, position: new Vec3(...pos), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
    height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true,
  };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 }; bot.players = {};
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
  bot.blockAt = (p) => world.get(p.x, p.y, p.z);
  const lava = Array.isArray(opts.lava) ? opts.lava : [];
  bot.findBlocks = (o = {}) => {
    const out = [];
    const max = Number(o.maxDistance ?? 16);
    const me = bot.entity.position;
    for (const [x, y, z] of lava) {
      const b = world.get(x, y, z);
      if (o.matching && !o.matching(b)) continue;
      if (o.useExtraInfo && !o.useExtraInfo(b)) continue;
      if (Math.hypot(x - me.x, y - me.y, z - me.z) > max) continue;
      out.push(new Vec3(x, y, z));
      if (out.length >= (o.count || 64)) break;
    }
    return out;
  };
  bot.findBlock = () => null;
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  bot.dig = async () => false;
  bot.placeBlock = async () => false;
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.setControlState = (name, val) => { controls[name] = !!val; };
  bot.clearControlStates = () => {
    for (const k of Object.keys(controls)) controls[k] = false;
    bot.__clears = (bot.__clears || 0) + 1;
  };
  bot.pathfinder = {
    movements: { canDig: true }, goal: null,
    setGoal(g) { this.goal = g; setGoals.push(g); },
    goto() { return Promise.resolve(); },
    stop() { this.goal = null; },
  };
  bot.world = { raycast: () => null };
  bot.__controls = controls;
  bot.__setGoals = setGoals;
  bot.__gotos = [];
  bot.__activeGotos = 0;
  bot.__maxActiveGotos = 0;
  bot.__move = (action) => {
    const feet = world.get(action.x, action.y, action.z);
    const head = world.get(action.x, action.y + 1, action.z);
    if (FLUID_RE.test(feet?.name || "") || FLUID_RE.test(head?.name || "")) {
      telemetry.waterEntries += 1;
      return false;
    }
    bot.entity.position = new Vec3(action.x, action.y, action.z);
    return true;
  };
  allBots.push(bot);
  return bot;
}
async function runStage(bot, state, executeAction) {
  const stage = createOverworldPortalStage();
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b12-qa");
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    const ctx = {
      bot, state, control, token, snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: {}, blocksByName: {} },
      log: (line) => logs.push(String(line)),
      executeAction,
    };
    const result = await stage.step(bot, ctx);
    return { result, logs };
  } finally {
    tracker.detach();
    control.release(token);
  }
}
function stageAction(bot, opts = {}) {
  return async (_b, action) => {
    if (action.type === "equip") {
      const found = bot.inventory.items().find((it) => it.name === action.item);
      if (found) bot.heldItem = found;
      return { ok: true, message: "equipped" };
    }
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    bot.__gotos.push(action);
    const r = typeof opts.goto === "function" ? opts.goto(action, bot) : { ok: true, message: "went" };
    if (r.ok !== false && opts.move !== false && !bot.__move(action)) {
      return { ok: false, message: "wet goal rejected" };
    }
    return r;
  };
}
const descentDegs = (logs) => logs
  .map((line) => /shoreline descent \d+,\d+,\d+ deg=(-?\d+) step=\d+/.exec(line))
  .filter(Boolean)
  .map((m) => Number(m[1]));
function git(...args) {
  const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}
describe("m2b12-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] #19M y=63 hop-area ban catches floor(at.y)=65/66 (Δy 2,3), allows y=67 (Δy 4)", async () => {
  const beaconDef = () => ({ key: "beacon:40,0", x: 40, y: 61, z: 0, count: 12, fails: 0 });
  const runCase = async (y, areas, opts = {}) => {
    const world = stairWorld();
    const bot = makeBot(world, [0, y, 0]);
    const state = {
      _portalLavaBeacon: beaconDef(),
      _portalLavaScan: { at: Date.now(), pos: { x: 0, y, z: 0 } },
      _portalLavaCourse: {
        origin: { x: 0, y, z: 0 }, anchor: { x: 0, y, z: 0 },
        scoutNoPath: 2, hopAreas: areas.map((a) => ({ ...a })),
      },
    };
    const run = await runStage(bot, state, stageAction(bot, { goto: opts.goto }));
    return { bot, state, run, hop: bot.__gotos[0] };
  };
  let failFirst = true;
  const first = await runCase(65, [], {
    goto: () => {
      if (failFirst) { failFirst = false; return { ok: false, reason: "no path", message: "no path" }; }
      return { ok: true, message: "went" };
    },
  });
  assert.equal(first.hop?.x, 12, `QA-1 #19M first refused hop cell x=12: ${JSON.stringify(first.hop)}`);
  assert.equal(first.hop?.y, 63, `QA-1 #19M refused hop records hop.y=63: ${JSON.stringify(first.hop)}`);
  assert.equal(first.hop?.z, 0, `QA-1 #19M refused hop cell z=0: ${JSON.stringify(first.hop)}`);
  assert.ok(first.run.logs.some((l) => /no path x2 -> shoreline descent 12,63,0/.test(l)), `QA-1 #19M descent log: ${first.run.logs.join(" | ")}`);
  const realAreas = (first.state._portalLavaCourse.hopAreas || []).filter((a) => a.x === 12 && a.y === 63 && a.z === 0);
  assert.equal(realAreas.length, 1, `QA-1 real hop-area ban recorded at 12,63,0: ${JSON.stringify(first.state._portalLavaCourse.hopAreas)}`);
  assert.ok(Number(realAreas[0].until) > Date.now() + 85000, "QA-1 hop-area ban has a ~90s TTL");
  const base = await runCase(65, []);
  assert.deepEqual([base.hop?.x, base.hop?.y, base.hop?.z], [12, 63, 0], `QA-1 unbanned baseline re-picks 12,63,0: ${JSON.stringify(base.hop)}`);
  assert.ok(base.run.logs.some((l) => /no path x2 -> shoreline descent/.test(l)), "QA-1 baseline uses shoreline descent");
  const y65 = await runCase(65, realAreas);
  assert.ok(y65.hop && y65.hop.y === 63, `QA-1 y=65 must still find a dry descent: ${JSON.stringify(y65.hop)}`);
  assert.ok(Math.max(Math.abs(y65.hop.x - 12), Math.abs(y65.hop.z - 0)) > 5, `QA-1 y=65 Δy=2 must not re-pick inside ban R=5: ${JSON.stringify(y65.hop)}`);
  assert.ok(!(y65.hop.x === base.hop.x && y65.hop.z === base.hop.z), "QA-1 y=65 must not re-pick the banned 12,63,0 cell");
  const y66 = await runCase(66, realAreas);
  assert.ok(y66.hop && y66.hop.y === 63, `QA-1 y=66 must still find a dry descent: ${JSON.stringify(y66.hop)}`);
  assert.ok(Math.max(Math.abs(y66.hop.x - 12), Math.abs(y66.hop.z - 0)) > 5, `QA-1 y=66 Δy=3 must not re-pick inside ban R=5: ${JSON.stringify(y66.hop)}`);
  assert.ok(!(y66.hop.x === base.hop.x && y66.hop.z === base.hop.z), "QA-1 y=66 must not re-pick the banned 12,63,0 cell");
  const y67 = await runCase(67, realAreas);
  assert.deepEqual([y67.hop?.x, y67.hop?.y, y67.hop?.z], [12, 63, 0], `QA-1 y=67 Δy=4 is outside the ban and re-picks 12,63,0: ${JSON.stringify(y67.hop)}`);
});
test("[QA-2] absolute descent rays: bearing + rayBanned 247.5°±20°, 355°/5° wrap, >12m and 90s TTL expiry", async () => {
  const world = floorWorld(62, 40);
  const bot = makeBot(world, [0.5, 65, 0.5]);
  const me = bot.entity.position;
  const beacon = { x: -10, y: 61, z: -24 };
  const base = (Math.atan2(beacon.z - me.z, beacon.x - me.x) * 180) / Math.PI;
  const baseHop = shoreDescentHop(bot, me, beacon);
  assert.ok(baseHop && typeof baseHop.bearing === "number" && Number.isFinite(baseHop.bearing), `QA-2 descent returns numeric bearing: ${JSON.stringify(baseHop)}`);
  assert.equal(baseHop.deg, 0, `QA-2 baseline takes the direct ray: ${JSON.stringify(baseHop)}`);
  assert.ok(angDist(baseHop.bearing, Math.round(norm(base))) <= 1, `QA-2 bearing is absolute (${baseHop.bearing} vs ${Math.round(norm(base))})`);
  const calls = [];
  const wrapBan = (banDeg) => (deg) => {
    calls.push(deg);
    return angDist(deg, banDeg) < 20;
  };
  const alt = shoreDescentHop(bot, me, beacon, { rayBanned: wrapBan(247.5) });
  assert.ok(alt && typeof alt.bearing === "number", `QA-2 banned direct ray falls back to a dry ray: ${JSON.stringify(alt)}`);
  assert.ok(angDist(alt.bearing, 247.5) >= 20, `QA-2 chosen ray outside 247.5±20: bearing=${alt.bearing}`);
  assert.ok(alt.deg !== 0, "QA-2 banned direct ray deg=0 was refused");
  assert.ok(calls.length > 0 && calls.every((d) => Number.isFinite(d)), `QA-2 rayBanned got numeric absolute bearings: ${calls.slice(0, 8)}`);
  assert.ok(calls.some((d) => angDist(d, baseHop.bearing) < 1), `QA-2 direct absolute bearing offered to rayBanned: ${calls.slice(0, 8)}`);
  assert.equal(shoreDescentHop(bot, me, beacon, { rayBanned: () => true }), null, "QA-2 all rays banned returns null");
  const stageCase = async (makeRays) => {
    const w = floorWorld(62, 40);
    const b = makeBot(w, [0.5, 65, 0.5]);
    const bcn = { key: "shore:3,0", x: 30, y: 61, z: 3, count: 10, shoreOnly: true, fails: 0 };
    const m = b.entity.position;
    const baseDeg = (Math.atan2(bcn.z - m.z, bcn.x - m.x) * 180) / Math.PI;
    const straight = Math.round(norm(baseDeg));
    const rays = makeRays(m, straight);
    const st = {
      _portalLavaBeacon: bcn,
      _portalLavaScan: { at: Date.now(), pos: { x: m.x, y: m.y, z: m.z } },
      _portalLavaCourse: {
        origin: { x: 0, y: 65, z: 0 }, anchor: { x: 0, y: 65, z: 0 },
        descentRays: rays,
      },
    };
    const run = await runStage(b, st, stageAction(b));
    return { run, baseDeg, straight, degs: descentDegs(run.logs) };
  };
  const plain = await stageCase(() => []);
  assert.equal(plain.degs[0], 0, `QA-2 control stage uses deg=0 shoreline descent: ${plain.run.logs.join(" | ")}`);
  const wrapped = await stageCase((m) => [{
    x: Math.round(m.x), z: Math.round(m.z), deg: 355, key: "shore:3,0", until: Date.now() + 90000,
  }]);
  assert.ok(wrapped.degs.length >= 1, `QA-2 wrap stage produced a descent: ${wrapped.run.logs.join(" | ")}`);
  assert.ok(angDist(wrapped.straight, 355) < 20, `QA-2 5° straight beam is within 20° of 355°: straight=${wrapped.straight}`);
  assert.ok(wrapped.degs[0] !== 0, `QA-2 wrap: straight ray (≈${wrapped.straight}°) banned by 355° entry: degs=${wrapped.degs}`);
  const chosenBearing = Math.round(norm(wrapped.baseDeg + wrapped.degs[0]));
  assert.ok(angDist(chosenBearing, 355) >= 20, `QA-2 wrap: chosen bearing ${chosenBearing} avoids 355°±20°`);
  const farRay = await stageCase((m, straight) => [{
    x: Math.round(m.x) + 20, z: Math.round(m.z), deg: straight, key: "shore:3,0", until: Date.now() + 90000,
  }]);
  assert.equal(farRay.degs[0], 0, `QA-2 a ban >12m away does not fence the straight beam: degs=${farRay.degs}`);
  const expired = await stageCase((m, straight) => [{
    x: Math.round(m.x), z: Math.round(m.z), deg: straight, key: "shore:3,0", until: Date.now() - 1,
  }]);
  assert.equal(expired.degs[0], 0, `QA-2 an expired (>90s) ray ban is pruned: degs=${expired.degs}`);
});
test("[QA-3] hard 3/3 cap, double ban (R=5 + beacon), cache rejection and clean rotation", async () => {
  const world = floorWorld(62, 40);
  const bot = makeBot(world, [0.5, 65, 0.5]);
  const beacon = { key: "shore:5,0", x: 40, y: 61, z: 0, count: 12, shoreOnly: true, fails: 0 };
  const state = {
    _portalLavaBeacon: beacon,
    _portalLavaScan: { at: Date.now(), pos: { x: 0.5, y: 65, z: 0.5 } },
  };
  let failLeft = 3;
  const logs = [];
  const beats = [];
  for (let beat = 0; beat < 2; beat += 1) {
    const before = bot.__gotos.length;
    const exec = stageAction(bot, {
      goto: () => {
        if (failLeft > 0) { failLeft -= 1; return { ok: false, reason: "no path", message: "no path" }; }
        return { ok: true, message: "went" };
      },
    });
    const run = await runStage(bot, state, exec);
    logs.push(...run.logs);
    beats.push({ run, gotos: bot.__gotos.slice(before) });
  }
  assert.equal(beacon.fails, 0, `QA-3 3rd refusal resets beacon.fails to 0: ${beacon.fails}`);
  const failsSeen = [...logs.join("\n").matchAll(/(\d+)\/3/g)].map((m) => Number(m[1]));
  assert.ok(failsSeen.every((n) => n <= 3), `QA-3 never logs 4/3..16/3: ${JSON.stringify(failsSeen)}`);
  for (const n of [1, 2, 3]) assert.ok(failsSeen.includes(n), `QA-3 logs ${n}/3: ${JSON.stringify(failsSeen)}`);
  assert.ok(logs.some((l) => /3\/3 — banned/.test(l)), `QA-3 third refusal logs banned: ${logs.join(" | ")}`);
  assert.ok(logs.some((l) => /shore point banned after 3 refuses — rotating shore\/frontier/.test(l)), `QA-3 ban clears handoff: ${logs.join(" | ")}`);
  const now = Date.now();
  const shoreUntil = Number(state._portalShoreBans?.["40,0"]);
  const beaconUntil = Number(state._portalLavaBeaconBans?.["shore:5,0"]);
  assert.ok(shoreUntil > now + 80000 && shoreUntil <= now + 92000, `QA-3 _portalShoreBans[40,0] TTL ~90s: ${shoreUntil}`);
  assert.ok(beaconUntil > now + 80000 && beaconUntil <= now + 92000, `QA-3 _portalLavaBeaconBans[shore:5,0] TTL ~90s: ${beaconUntil}`);
  const course = state._portalLavaCourse;
  assert.equal(course.shoreHandoff, null, "QA-3 course.shoreHandoff cleared on ban");
  assert.equal(course.scoutNoPath, 0, "QA-3 course.scoutNoPath cleared on ban");
  assert.equal(state._portalShoreLake, null, "QA-3 _portalShoreLake cleared on ban");
  assert.ok((course.hopAreas || []).some((a) => a.y === 63), `QA-3 refused hops banned at landing y=63: ${JSON.stringify(course.hopAreas)}`);
  assert.equal(state._portalLavaBeacon, null, "QA-3 banned beacon dropped");
  assert.equal(beats[0].gotos.length, 2, `QA-3 beat1 spends 2 gotos: ${beats[0].gotos.length}`);
  assert.ok(beats[1].gotos.length <= 2, `QA-3 beat2 gotoBudget <=2: ${beats[1].gotos.length}`);
  assert.equal(beats[1].run.result.status, "acted", `QA-3 next beat rotates to dry frontier (no waiting): ${JSON.stringify(beats[1].run.result)}`);
  const lastGoto = beats[1].gotos.at(-1);
  assert.ok(lastGoto && Math.hypot(lastGoto.x - 40, lastGoto.z - 0) > 15, `QA-3 rotation target leaves the banned shore: ${JSON.stringify(lastGoto)}`);
  const cacheProbe = async (dx, dz, key, includeKeyBan) => {
    const w = floorWorld(62, 40);
    const b = makeBot(w, [0.5, 65, 0.5]);
    const st = {
      _portalShoreBans: { ...state._portalShoreBans },
      _portalLavaBeaconBans: includeKeyBan ? { ...state._portalLavaBeaconBans } : {},
      _portalShoreLake: { key, x: 40 + dx, y: 61, z: dz, count: 12, shoreOnly: true, until: Date.now() + 60000 },
      _portalLavaBeacon: null,
      _portalLavaScan: { at: Date.now(), pos: { x: 0.5, y: 65, z: 0.5 } },
      _portalLavaCourse: { origin: { x: 1, y: 65, z: 1 }, anchor: { x: 1, y: 65, z: 1 }, scoutNoPath: 2 },
    };
    const run = await runStage(b, st, stageAction(b));
    return { run, goto: b.__gotos.at(-1) };
  };
  const cachedSame = await cacheProbe(0, 0, "shore:5,0", true);
  assert.equal(descentDegs(cachedSame.run.logs).length, 0, `QA-3 shoreLakeWithin80 rejects cached banned lake: ${cachedSame.run.logs.join(" | ")}`);
  assert.notEqual(cachedSame.run.result.status, "waiting", "QA-3 cached ban does not stall in waiting");
  assert.ok(cachedSame.goto && Math.hypot(cachedSame.goto.x - 40, cachedSame.goto.z) > 15, `QA-3 cached ban rotates away: ${JSON.stringify(cachedSame.goto)}`);
  const cachedNear = await cacheProbe(3, 4, "shore:other", false);
  assert.equal(descentDegs(cachedNear.run.logs).length, 0, `QA-3 R=5 neighbour (3,4) shore ban rejected: ${cachedNear.run.logs.join(" | ")}`);
  assert.notEqual(cachedNear.run.result.status, "waiting", "QA-3 neighbour ban does not stall in waiting");
  const cachedFar = await cacheProbe(4, 4, "shore:other", false);
  assert.ok(cachedFar.run.logs.some((l) => /shoreline descent .* toward 44,4/.test(l)), `QA-3 >5m neighbour is not false-banned: ${cachedFar.run.logs.join(" | ")}`);
});
test("[QA-4] scoutGoto finally: setGoal(null) + control reset on superseded/abandoned/throw, serial <=2 gotos", async () => {
  const modes = [
    { name: "goal superseded", outcome: () => ({ ok: false, message: "goal superseded" }), expect: /goal superseded/ },
    { name: "step abandoned", outcome: () => ({ ok: false, message: "step cancelled (watchdog)" }), expect: /step abandoned/ },
    { name: "throw", throwErr: true, expect: /goto boom/ },
  ];
  for (const mode of modes) {
    const world = floorWorld(62, 40);
    const bot = makeBot(world, [0.5, 65, 0.5]);
    const state = { _portalLavaScan: { at: Date.now(), pos: { x: 0.5, y: 65, z: 0.5 } } };
    const gotos = [];
    const nonGoto = (action) => {
      if (action.type === "equip") {
        const found = bot.inventory.items().find((it) => it.name === action.item);
        if (found) bot.heldItem = found;
        return { ok: true, message: "equipped" };
      }
      return { ok: true, message: `${action.type} ok` };
    };
    const enter = (action) => {
      assert.equal(bot.__activeGotos, 0, `${mode.name}: second goto over an active one`);
      assert.equal(bot.pathfinder.goal, null, `${mode.name}: goal cleared before next goto`);
      assert.equal(bot.__controls.forward, false, `${mode.name}: forward reset before next goto`);
      assert.equal(bot.__controls.jump, false, `${mode.name}: jump reset before next goto`);
      assert.equal(bot.__controls.sprint, false, `${mode.name}: sprint reset before next goto`);
      gotos.push(action);
      bot.__activeGotos += 1;
      bot.__maxActiveGotos = Math.max(bot.__maxActiveGotos, bot.__activeGotos);
      bot.setControlState("forward", true);
      bot.setControlState("jump", true);
      bot.setControlState("sprint", true);
      assert.equal(bot.__controls.forward && bot.__controls.jump && bot.__controls.sprint, true, "QA-4 controls were armed before the goto");
      bot.pathfinder.setGoal({ kind: "active", x: action.x, y: action.y, z: action.z });
      assert.notEqual(bot.pathfinder.goal, null, "QA-4 pathfinder goal is live during the goto");
    };
    const exec = mode.throwErr
      ? (_b, action) => {
        if (action.type !== "goto") return Promise.resolve(nonGoto(action));
        enter(action);
        bot.__activeGotos -= 1;
        throw new Error("goto boom");
      }
      : async (_b, action) => {
        if (action.type !== "goto") return nonGoto(action);
        enter(action);
        await Promise.resolve();
        bot.__activeGotos -= 1;
        return mode.outcome();
      };
    let run = null;
    let caught = null;
    try { run = await runStage(bot, state, exec); } catch (err) { caught = err; }
    if (mode.throwErr) {
      assert.ok(caught instanceof Error, `QA-4 throw propagates: ${caught}`);
      assert.match(String(caught?.message), mode.expect, `QA-4 throw message: ${caught?.message}`);
    } else {
      assert.equal(run?.result?.status, "blocked", `QA-4 ${mode.name} ends as a normal blocked beat: ${JSON.stringify(run?.result)}`);
      assert.match(String(run?.result?.message || ""), mode.expect, `QA-4 ${mode.name} result: ${run?.result?.message}`);
    }
    assert.ok(gotos.length >= 1 && gotos.length <= 2, `QA-4 ${mode.name} gotoBudget <=2: ${gotos.length}`);
    assert.equal(bot.__maxActiveGotos, 1, `QA-4 ${mode.name} gotos are serial: max=${bot.__maxActiveGotos}`);
    assert.equal(bot.__controls.forward, false, `QA-4 ${mode.name} finally resets forward`);
    assert.equal(bot.__controls.jump, false, `QA-4 ${mode.name} finally resets jump`);
    assert.equal(bot.__controls.sprint, false, `QA-4 ${mode.name} finally resets sprint`);
    assert.equal(bot.__controls.back, false, "QA-4 back stays false");
    assert.equal(bot.__controls.left, false, "QA-4 left stays false");
    assert.equal(bot.__controls.right, false, "QA-4 right stays false");
    assert.equal(bot.pathfinder.goal, null, `QA-4 ${mode.name} finally clears pathfinder goal`);
    assert.equal(bot.__setGoals.at(-1), null, `QA-4 ${mode.name} setGoal(null) is last: ${JSON.stringify(bot.__setGoals)}`);
    const nullGoals = bot.__setGoals.filter((g) => g === null).length;
    assert.equal(nullGoals, gotos.length, `QA-4 ${mode.name} one setGoal(null) per scoutGoto: ${nullGoals}/${gotos.length}`);
    assert.equal(bot.__clears, gotos.length, `QA-4 ${mode.name} one clearControlStates per scoutGoto: ${bot.__clears}/${gotos.length}`);
  }
});
test("[QA-5] m2b11/m2b9 non-regression, invariants and immutable git audit 21805d6..6740569", async () => {
  const ww = makeWorld(0);
  ww.set(4, 60, 0, "stone");
  const probe = { blockAt: (p) => ww.get(p.x, p.y, p.z) };
  const from = { x: 0.5, y: 61, z: 0.5 };
  let r = waterlineExitHop(probe, from);
  assert.deepEqual([r?.x, r?.y, r?.z, r?.dist], [4, 61, 0, 4], `QA-5 waterlineExitHop dry ring: ${JSON.stringify(r)}`);
  ww.set(1, 60, 0, "stone"); ww.set(1, 61, 0, "water"); ww.set(2, 60, 0, "water");
  r = waterlineExitHop(probe, from);
  assert.deepEqual([r?.x, r?.y, r?.z], [4, 61, 0], `QA-5 waterlineExitHop rejects wet cells: ${JSON.stringify(r)}`);
  assert.equal(waterlineExitHop(probe, { x: 0.5, y: 59, z: 0.5 }), null, "QA-5 waterlineExitHop y<60 refused");
  assert.equal(waterlineExitHop(probe, { x: 0.5, y: 65, z: 0.5 }), null, "QA-5 waterlineExitHop y>64 refused");
  const aw = makeWorld(15);
  aw.set(0, 61, 0, "stone"); aw.set(0, 63, 0, "water"); aw.set(4, 61, 0, "stone");
  const ironA = item("iron_pickaxe", 1);
  const abot = makeBot(aw, [0.5, 62, 0.5], [ironA]);
  const aev = { gotos: [], digs: [], equips: [] };
  const alogs = [];
  const budget = { count: 0, max: 2 };
  const act = async (_b, action) => {
    if (action.type === "equip") { aev.equips.push(action.item || action); return { ok: true, message: "equipped" }; }
    if (action.type === "dig" || action.type === "mine") { aev.digs.push(action); telemetry.digs += 1; return { ok: false, message: "dig refused" }; }
    if (action.type === "goto") { aev.gotos.push(action); return { ok: false, message: "no route" }; }
    return { ok: false, message: `${action.type} refused` };
  };
  const actx = {
    state: {}, control: null, token: null, gotoBudget: budget,
    mcData: { itemsByName: {}, blocksByName: {} }, log: (l) => alogs.push(String(l)), executeAction: act,
  };
  const ares = await ascendToSurface(abot, actx, 8, { gotoBudget: budget });
  assert.equal(ares.ok, false, `QA-5 ascentWaterCeilingEscape blocked: ${JSON.stringify(ares)}`);
  assert.equal(ares.blockedBy, "water", `QA-5 ascentWaterCeilingEscape blockedBy water: ${ares.blockedBy}`);
  assert.equal(ares.maneuversExhausted, true, "QA-5 ascentWaterCeilingEscape maneuvers exhausted");
  assert.equal(aev.gotos.length, 1, `QA-5 water-ceiling escape one goto: ${aev.gotos.length}`);
  assert.equal(budget.count, 1, "QA-5 water-ceiling escape gotoBudget spent once");
  assert.equal(aev.digs.length, 0, "QA-5 water-ceiling escape 0 digs");
  assert.equal(aev.equips.length, 0, "QA-5 water-ceiling escape 0 equips");
  assert.equal(Number(ironA.durabilityUsed), 0, "QA-5 water-ceiling iron_pickaxe wear 0");
  const wbans = actx.state._portalWaterCeilingBans || {};
  assert.ok(Number(wbans["0,0"]) > Date.now() + 55000 && Number(wbans["4,0"]) > Date.now() + 55000, `QA-5 60s water-ceiling bans: ${JSON.stringify(wbans)}`);
  const lw = makeWorld(15);
  const lava = [];
  for (let x = 29; x <= 31; x += 1) for (let z = -1; z <= 1; z += 1) { lw.set(x, 63, z, "lava"); lava.push([x, 63, z]); }
  const lbot = makeBot(lw, [0.5, 64, 0.5], [], { lava });
  const fstate = {};
  const lb = farLavaBeacon(lbot, fstate, { x: 0.5, y: 64, z: 0.5 });
  assert.ok(lb && lb.count >= 8 && Math.abs(lb.x - 30) <= 2 && Math.abs(lb.z) <= 2, `QA-5 farLavaBeacon finds the lake: ${JSON.stringify(lb)}`);
  assert.equal(fstate._portalLavaBeacon, lb, "QA-5 farLavaBeacon stores the active mirror");
  const fstate2 = { _portalLavaBeaconBans: { [lb.key]: Date.now() + 90000 } };
  const lb2 = farLavaBeacon(lbot, fstate2, { x: 0.5, y: 64, z: 0.5 });
  assert.equal(lb2, null, "QA-5 farLavaBeacon does not re-pick a banned mirror");
  const fw = floorWorld(62, 40);
  const fbot = makeBot(fw, [0.5, 65, 0.5]);
  const fl = flankHop(fbot, {}, fbot.entity.position, { key: "b1", x: 30, y: 61, z: 0 }, {
    dryCell: (x, z) => ({ x, y: 63, z }),
  });
  assert.ok(fl && Number.isFinite(fl.deg) && Number.isFinite(fl.y), `QA-5 m2j8 flankHop intact: ${JSON.stringify(fl)}`);
  const portalSrc = fs.readFileSync(new URL("../src/stages/overworld/portal.js", import.meta.url), "utf8");
  assert.match(portalSrc, /const SCOUT_FLANK_SECTOR_LIMIT = 3;/, "QA-5 flank sector limit 3 intact");
  assert.match(portalSrc, /course\.flankTries\[flankKey\] = tries;/, "QA-5 flankTries bookkeeping intact");
  assert.equal(telemetry.waterEntries, 0, `QA-5 0 water entries across all scenarios: ${telemetry.waterEntries}`);
  assert.equal(telemetry.digs, 0, `QA-5 0 digs across all scenarios: ${telemetry.digs}`);
  for (const bot of allBots) {
    const iron = bot.inventory.items().find((it) => it.name === "iron_pickaxe");
    if (iron) assert.equal(Number(iron.durabilityUsed || 0), 0, "QA-5 iron_pickaxe wear === 0");
  }
  const only = git("diff", "--name-only", "21805d6", "6740569", "--", "agent/src/").trim().split("\n").sort();
  assert.deepEqual(only, ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/shoreline.js"], `QA-5 only portal+shoreline changed: ${JSON.stringify(only)}`);
  const numstat = git("diff", "--numstat", "21805d6", "6740569", "--", "agent/src/").trim().split("\n").map((line) => {
    const [a, d, f] = line.split("\t");
    return { file: f.split("/").pop(), added: Number(a), deleted: Number(d), net: Number(a) - Number(d) };
  });
  assert.equal(numstat.length, 2, `QA-5 other src files = 0: ${JSON.stringify(numstat)}`);
  const stats = Object.fromEntries(numstat.map((s) => [s.file, s]));
  assert.ok(stats["portal.js"].net > 0 && stats["portal.js"].net <= 45, `QA-5 portal.js net <= +45: ${JSON.stringify(stats["portal.js"])}`);
  assert.ok(stats["shoreline.js"].net > 0 && stats["shoreline.js"].net <= 35, `QA-5 shoreline.js net <= +35: ${JSON.stringify(stats["shoreline.js"])}`);
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "6740569", "--", ...frozen).trim(), "", "QA-5 frozen 875ed33..6740569 = 0");
  assert.equal(git("diff", "21805d6", "6740569", "--", ...frozen).trim(), "", "QA-5 frozen 21805d6..6740569 = 0");
  const diffSrc = git("diff", "21805d6", "6740569", "--", "agent/src/");
  const added = diffSrc.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  assert.equal(added.filter((line) => /\b-?\d+,-?\d+,-?\d+\b/.test(line)).length, 0, "QA-5 0 hardcoded x,y,z literals in added lines");
  assert.equal(git("diff", "--check", "21805d6", "6740569").trim(), "", "QA-5 author diff --check clean");
  assert.equal(git("diff", "--name-only", "21805d6", "6740569", "--", "agent/test/").trim(), "", "QA-5 author commit untouched agent/test");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `QA-5 MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
