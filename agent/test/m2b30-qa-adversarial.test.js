// Independent #20D replay. Drive private movement code through the public stage.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import World from "prismarine-world";
import Chunk from "prismarine-chunk";
import Registry from "prismarine-registry";
import { Physics, PlayerState } from "prismarine-physics";
import { Vec3 } from "vec3";
import { executeLavaMoldStep, createMoldState, moldGeometry, moldPortalInsideFrame,
  MOLD_RING_UV, MOLD_INTERIOR_UV } from "../src/stages/overworld/lava-mold.js";
import { ascendToSurface } from "../src/stages/overworld/portal.js";
import { CombatReflex } from "../src/combat-reflex.js";
import { installStepGuards, cancelSteps } from "../src/stepctl.js";
import { createLavaReflex, isOverworldLavaContact, lavaColumnTop, lavaBodyDry,
  pickLavaShore, lavaCorridorFree, lavaWaterAim, shouldBlockShelterInWater } from "../src/clear-run.js";

const registry = Registry("1.21.1"), Column = Chunk(registry), Level = World(registry);
const v = (...a) => new Vec3(...a), point = p => v(p.x, p.y, p.z), key = p => point(p).floored().toArray().join(",");
const warnings = [], watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
const noop = async () => {};
function suite(name, run) {
  test(name, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const failures = [];
    await run(async (label, fn) => {
      try { await fn(); } catch (e) { failures.push(label + " — " + e.message + " " + e.stack.split("\n").find(s => s.includes("m2b30-qa-"))); }
    }, t);
    assert.equal(failures.length, 0, failures.join("\n"));
  });
}

function setup(pos, floor = null, kit = {}) {
  const b = new EventEmitter(), world = new Level(null, null).sync;
  const [cx, cz] = [pos.x, pos.z].map(n => Math.floor(n / 16));
  for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) {
    const c = new Column({ minY: -64, worldHeight: 384 });
    if (floor != null) for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++)
      c.setBlockStateId({ x, y: floor, z }, registry.blocksByName.stone.defaultState);
    world.setColumn(i, j, c, false);
  }
  const put = (p, name) => world.setBlockStateId(point(p).floored(), registry.blocksByName[name]?.defaultState ?? name);
  const cache = new Map();
  world.on("blockUpdate", (_, block) => cache.delete(key(block.position)));
  world.on("chunkColumnUnload", () => cache.clear());
  function blockAt(p) {
    const k = key(p);
    if (!cache.has(k)) cache.set(k, world.getBlock(point(p).floored()));
    return cache.get(k);
  }
  const items = Object.fromEntries(Object.entries({ iron_pickaxe: 1, stone_pickaxe: 1, bucket: 1, water_bucket: 1,
    lava_bucket: 0, cobblestone: 64, flint_and_steel: 1, ...kit }).map(([name, count], i) =>
    [name, { name, count, type: registry.itemsByName[name].id, slot: i + 9, durabilityUsed: 0 }]));
  const keys = new Set(), presses = [], logs = [], goals = [], stops = [], entries = [];
  const ctx = { state: {}, mcData: registry, log: s => logs.push(s), moldSleep: noop, gotoBudget: { count: 0, max: 2 },
    executeAction: async (_, a) => {
      if (a.type === "equip") { await b.equip(items[a.item]); return { ok: true }; }
      assert.equal(a.type, "goto"); goals.push(a); return b.goto(a);
    } };
  Object.assign(b, { world, registry, state: ctx.state, health: 20, food: 20, game: { dimension: "minecraft:overworld" },
    entity: { position: pos, velocity: v(0, 0, 0), eyeHeight: 1.62, height: 1.8, onGround: true },
    blockAt, pathfinder: { setGoal(g) { if (g === null && b.pending) stops.push(b.pending.path.length); } },
    inventory: { items: () => Object.values(items).filter(i => i.count), slots: [] }, equip: async i => { b.heldItem = i; },
    lookAt: async p => { b.dir = point(p).minus(b.eye()).normalize(); }, eye: () => b.entity.position.offset(0, 1.62, 0),
    dig: async block => { if (b.heldItem) b.heldItem.durabilityUsed++; put(block.position, "air"); },
    clearControlStates: () => keys.clear(), setControlState(k, on) { if (on) { keys.add(k); presses.push(k); } else keys.delete(k); },
    walk(p) { b.entity.position = point(p); if (isOverworldLavaContact(b)) entries.push(key(p)); },
    update(path, status = "success") { b.pending = { status, path }; b.emit("path_update", b.pending); b.pending = null; }
  });
  const clean = () => {
    assert.ok(ctx.gotoBudget.count <= 2 && goals.length <= 2);
    assert.deepEqual([entries, items.iron_pickaxe.durabilityUsed, b.listenerCount("path_update"), b.listenerCount("physicsTick")], [[], 0, 0, 0]);
  };
  async function step() {
    ctx.gotoBudget = { count: 0, max: 2 }; goals.length = 0;
    const r = await executeLavaMoldStep(b, ctx, { sleep: noop });
    clean(); return r;
  }
  return { b, ctx, state: ctx.state, put, items, goals, stops, logs, keys, presses, clean, step };
}

const site = { ox: 116, oy: 62, oz: 188, axis: "x", front: -1 };
function replay() {
  const e = setup(v(113.8, 64, 186.5)), { put, state } = e, sources = [];
  for (const x of [105, 106]) put(v(x, 61, 186), "gravel");
  for (const x of [107, 108, 109]) for (const z of [186, 187, 188]) {
    const p = v(x, 61, z); sources.push(p); put(p.offset(0, -1, 0), "stone");
    put(p, x === 109 && z === 186 ? registry.blocksByName.lava.minStateId + 2 : "lava");
  }
  put(v(110, 62, 186), "dirt");
  for (const x of [111, 112, 113]) put(v(x, 63, 186), "stone");
  for (let x = 116; x <= 119; x++) {
    put(v(x, 61, 188), "stone");
    for (let y = 62; y <= 66; y++) put(v(x, y, 189), "cobblestone");
    for (let y = 62; y < Math.min(x - 53, 65); y++) put(v(x, y, 186), "cobblestone");
  }
  put(v(117, 62, 188), "obsidian");
  state._lavaMold = { ...createMoldState(site, { sources }), i: 4, pit: 1, wet: 1, scooped: ["109,61,186"] };
  return e;
}
function banned(e, a) {
  const s = key(a), line = e.logs.find(l => l.includes("shoreKey=" + s)) || "";
  assert.match(line, /unsafe-route edge=.+ srcKey=\d+,\d+,\d+ shoreKey=/);
  const pair = "pair:" + line.split("srcKey=")[1].split(" ")[0] + ">" + s;
  for (const k of [pair, "stand:" + s]) assert.ok(e.state._lavaScoopBan[k] > Date.now(), "missing ban " + k);
}
function refused(e, r) {
  assert.deepEqual([r.deferred, r.reason, e.goals.length, e.presses, [...e.keys]], [true, "unsafe-route", 1, [], []]);
  assert.deepEqual(moldGeometry(e.state._lavaMold), site);
  assert.equal(e.state._lavaMold.i, 4);
}

describe("m2b30-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
suite("[QA-1] #20D, replans, diagonal sides, edits and unknown cells before movement", async check => {
  const path = () => [v(112, 64, 186), v(111, 64, 186), v(110, 63, 186), v(106, 62, 186)];
  await check("106 -> 105", async () => {
    const e = replay();
    for (const x of [106, 105]) {
      const bad = path(); if (x === 105) bad.push(v(105, 62, 186));
      e.b.goto = a => { e.b.update(bad, x === 106 ? "partial" : "success"); return { ok: true }; };
      const r = await e.step();
      assert.deepEqual(point(e.goals[0]), v(x + 0.5, 62, 186.5));
      assert.deepEqual([bad.length, e.stops.splice(0)], [0, [0]]);
      assert.match(r.unsafeEdge, /110,63,186->106,62,186/);
      refused(e, r); banned(e, e.goals[0]);
    }
  });
  for (const kind of ["replan", "parkour", "dz", "dy", "bridge", "toPlace", "toBreak", "left", "right", "start",
    "null", "lava", "fire", "magma_block", "water"]) await check(kind, async () => {
    const e = replay(), { b, put } = e, p = v(112, 64, 186), bad = [p], prefix = [p.clone()];
    b.pathfinder.movements = { allowParkour: !["bridge", "toPlace"].includes(kind) };
    b.goto = () => {
      if (kind === "replan") { b.update(prefix, "partial"); b.walk(p.offset(0.5, 0, 0.5)); bad[0] = v(110, 63, 186); }
      else if (kind === "parkour") { put(p.offset(0, -1, 0), "air"); bad[0] = v(111, 64, 186); }
      else if (kind === "dz") { bad[0] = v(113, 64, 188); put(bad[0].offset(0, -1, 0), "stone"); }
      else if (kind === "dy") { bad[0] = v(112, 61, 186); put(v(112, 63, 186), "air"); put(v(112, 60, 186), "stone"); }
      else if (kind === "bridge") {
        bad.push(v(111, 64, 186), v(110, 63, 186));
        for (const x of [109,108,107]) bad.push(Object.assign(v(x, 63, 186), { toPlace: [v(x, 62, 186)] }));
        bad.push(v(106, 62, 186));
      } else if (kind.startsWith("to")) p[kind] = [p.offset(0, -1, 0)];
      else if (["left", "right"].includes(kind)) {
        bad[0] = p.offset(0, 0, 1); put(bad[0].offset(0, -1, 0), "stone");
        put(v(113, 63, 187), kind === "right" ? "lava" : "stone");
        if (kind === "left") put(p.offset(0, -1, 0), "air");
      } else if (kind === "null") { bad.push(v(111, 64, 186)); b.world.unloadColumn(6, 11); }
      else if (kind === "start") put(v(113, 65, 186), "fire");
      else put(p.offset(0, kind === "fire" ? 1 : kind === "water" ? 0 : -1, 0), kind);
      b.update(bad, kind === "water" ? "partial" : "success");
      return { ok: true };
    };
    const r = await e.step();
    assert.deepEqual([prefix.length, bad.length, e.stops], [1, 0, [0]]);
    if (kind === "replan") assert.match(r.unsafeEdge, /^112,64,186->110/);
    refused(e, r); banned(e, e.goals[0]);
  });
  for (const kind of ["evac", "recovery", "exception"]) await check(kind, async () => {
    const e = setup(v(8.5, 64, 8.5), 63), { b, state } = e;
    state._lavaMold = createMoldState(site, {});
    if (kind === "evac") b.health = 14; else e.put(v(8, 63, 8), "air");
    b.goto = () => { if (kind === "exception") throw Error("cancel"); b.update([v(9, 64, 8)]); return { ok: true }; };
    if (kind === "evac") e.put(v(8, 63, 8), "lava");
    const r = await e.step();
    assert.ok(e.goals.length > 0 && state._lavaMold);
    if (kind !== "exception") assert.deepEqual([r.reason, e.stops], ["unsafe-route", [0]]);
  });
});

function stair(diag = false) {
  const e = setup(v(15.85, 64, diag ? 9.85 : 10.5), 63);
  e.state._lavaMold = { ...createMoldState({ ox: 16, oy: 64, oz: 8, axis: "x", front: 1 }, {}), i: 1 };
  for (let x = 16; x < 20; x++) {
    for (let y = 64; y < 67; y++) e.put(v(x, y, 7), "cobblestone");
    e.put(v(x, 64, 10), "cobblestone");
  }
  e.b.goto = () => ({ ok: false, message: "pathfinder timeout" });
  return e;
}

suite("[QA-2] remote timeout, work bans, velocity before/during/after pulse and dry stairs", async (check, t) => {
  for (const [x, stop] of [[113.8, 113.8], [119.5, 113.8], [119.5, 110.5]]) await check("flat > 7, x=" + x + " to " + stop, async () => {
    const e = replay();
    if (x === 119.5) e.b.entity.position = v(x, 65, 186.5);
    e.b.goto = () => {
      e.b.walk(v(stop, stop > 111 ? 64 : 63, 186.5));
      return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
    };
    const r = await e.step();
    refused(e, r);
    assert.ok(x - e.goals[0].x > 7);
    banned(e, e.goals[0]);
  });
  for (const phase of ["prep", "wall"]) await check("no retry " + phase, async () => {
    const e = setup(v(2.5, 64, 8.5), 63), { b, state } = e;
    const origin = { ox: 8, oy: 64, oz: 8, front: 1, axis: "x" };
    state._lavaMold = { ...createMoldState(origin, {}), i: phase === "prep" ? 0 : 1 };
    if (phase === "prep") e.put(v(9, 64, 8), "dirt");
    b.goto = () => { b.update([Object.assign(v(3, 64, 8), { toPlace: [v(3, 63, 8)] })]); return { ok: false }; };
    const r = await e.step();
    assert.deepEqual(moldGeometry(state._lavaMold), origin);
    assert.ok(state._lavaScoopBan["workstand:" + key(e.goals[0])] > Date.now());
    assert.match(e.logs[0], /unsafe-route edge=.+ srcKey=- shoreKey=-/);
    assert.deepEqual([e.goals.length, e.presses, r.deferred, r.reason], [1, [], true, "unsafe-route"]);
  });
  for (const kind of ["tick lava", "tick unload", "pre", "look", "post", "landing", "dry", "diag void", "diag lava"])
    await check(kind, async () => {
      const diag = kind.startsWith("diag"), e = stair(diag), { b, put, keys, state } = e;
      const p = v(16, 64, 10), dest = p.offset(0.5, 1, 0.5), frozen = [];
      if (diag) b.goto = () => {
        put(kind === "diag void" ? v(15, 63, 10) : v(16, 64, 9), kind === "diag void" ? "air" : "lava");
        return { ok: true }; // GoalNear succeeded short of the stance. Force the local check.
      };
      b.entity.velocity = v(0.23, 0, diag ? 0.23 : 0);
      if (kind === "pre") { b.entity.velocity = v(0, 0, -0.55); put(v(15, 63, 9), "air"); }
      if (kind === "look") b.lookAt = async () => { await Promise.resolve(); put(p, "lava"); };
      let pulses = 0;
      e.ctx.moldSleep = async () => {
        pulses++;
        if (kind === "dry") { b.walk(dest); return; }
        if (kind === "landing" && pulses === 1) b.walk(dest);
        if (kind === "tick unload") b.world.unloadColumn(1, 0); else put(p, "lava");
        if (kind.startsWith("tick")) {
          frozen.push([...keys].sort(), b.listenerCount("physicsTick"));
          b.emit("physicsTick"); frozen.push([...keys]);
        }
      };
      const r = await e.step();
      const allowed = diag || ["pre", "look"].includes(kind) ? 0 : 1;
      assert.deepEqual([...keys], []);
      if (kind.startsWith("tick")) assert.deepEqual(frozen, [["forward", "jump"], 1, []]);
      assert.deepEqual([pulses, e.presses.filter(k => k === "forward").length, e.goals.map(point)], [allowed, allowed, [dest]]);
      if (kind === "dry") { assert.ok(r.ok && b.entity.position.equals(dest)); return; }
      assert.deepEqual([r.deferred, r.reason, state._lavaScoopBan["workstand:" + key(dest)] > Date.now()], [true, "unsafe-route", true]);
    });
  await check("m2b7", async () => {
    const e = setup(v(2.5, 20, 0.5)), { b, put, state, ctx } = e;
    for (let x = -4; x <= 5; x++) for (let z = -3; z <= 3; z++) for (let y = 18; y <= 25; y++) put(v(x, y, z), "stone");
    const trail = [0, 1, 2].map(x => v(x, 20, 0));
    for (const p of [...trail, v(-1, 21, 0)]) for (const dy of [0, 1]) put(p.offset(0, dy, 0), "air");
    put(v(0, 22, 0), "air"); put(v(-1, 23, 0), "air");
    Object.assign(state, { memory: { ironTunnel: { trail } }, _portalAscentDir: 2, _portalAscentColumn: v(-5, 20, 0),
      _portalAscentMemory: { planIndex: 0, plan: "trail" } });
    const switches = [];
    b.goto = a => { if (a.y > 20) switches.push(state._portalAscentMemory.trailAbandoned); b.walk(a); return { ok: true }; };
    let done = false;
    const climb = ascendToSurface(b, ctx, 8, { gotoBudget: ctx.gotoBudget }).finally(() => { done = true; });
    for (let i = 0; i < 80 && !done; i++) { await flush(); t.mock.timers.tick(100); }
    assert.ok(done); await climb;
    // portal.js resets trailAbandoned on confirmed rise. Observe it when the stair move is issued.
    e.clean(); assert.deepEqual(switches, [true]); assert.equal(state._portalAscentMemory.plan, "stair");
    assert.deepEqual(b.entity.position, v(-0.5, 21, 0.5));
    assert.ok(e.goals.some(a => a.type === "goto" && a.y >= 21));
  });
});

const clear = readFileSync(new URL("../src/clear-run.js", import.meta.url), "utf8");
const contact = () => v(108.5, 61.6, 186.5), shore = v(106, 62, 186);
function pit(water) {
  const e = setup(contact(), null, { water_bucket: Number(water), cooked_beef: 1 });
  const { b, put } = e;
  b.entity.onGround = false;
  for (const x of [107, 108, 109]) { put(v(x, 60, 186), "stone"); put(v(x, 61, 186), "lava"); }
  put(shore.offset(0, -1, 0), "gravel");
  return e;
}

suite("[QA-3] first tick, guard ownership, aim, inventory proof and late clicks", async (check, t) => {
  await check("harness and import", async () => {
    assert.match(clear, /const isMainModule = .*import\.meta\.url.*\nif \(isMainModule\) \{\s*main\(\)\.catch/);
    const guard = clear.slice(clear.indexOf("if (harness.tick())"), clear.indexOf("if (!bot.entity) {", clear.indexOf("if (harness.tick())")));
    const loop = new (noop.constructor)("bot", "harness", "sleep", "planner", "for (let i=0;i<2;i++) {" + guard + "planner(); }");
    let ticks = 0, plans = 0;
    await loop({ _lavaRescueActive: true }, { tick: () => ++ticks === 2 }, noop, () => plans++);
    assert.deepEqual([ticks, plans], [2, 0]);
    const { b, put } = pit(false);
    assert.equal(shouldBlockShelterInWater(b), false);
    put(v(108, 63, 186), "water"); assert.equal(shouldBlockShelterInWater(b), true);
  });
  for (const dim of ["the_nether", "minecraft:the_nether", "nether"]) await check(dim, async () => {
    const e = pit(true), { b } = e; b.game.dimension = dim; b.entity.isInLava = true;
    let attempts = 0; b.equip = b.activateItem = () => attempts++;
    const api = createLavaReflex({ bot: b }).attach();
    b.emit("physicsTick"); await flush(); api.dispose();
    assert.deepEqual([api.isContact(), api.isActive(), attempts, b._stepGen], [false, false, 0, undefined]); e.clean();
  });
  for (const kind of ["normal", "equip swap", "look swap", "equip timeout", "look timeout", "death", "respawn", "kicked", "end",
    "look error", "exception", "only water", "only bucket", "dropped", "old bucket", "changed face", "dimension"]) await check(kind, async () => {
    const e = pit(true), { b, put, items, keys } = e, face = v(109, 62, 186), target = v(108, 62, 186);
    put(face, "stone");
    const aim = lavaWaterAim(b, b.entity.position);
    assert.deepEqual([aim.target, point(aim.faceCell)], [target, face]);
    const lock = kind === "normal", gate = Promise.withResolvers(), clicks = [], waits = [];
    let now = 10000, goal = {}, stopped = 0, equips = 0, looks = 0, hit;
    Object.assign(b, { _toolLock: lock, _lavaRescueActive: false, _lavaHoldUntil: 4321, _stepGen: 7,
      _eating: true, _shieldUseActive: true, usingHeldItem: true, heldItem: items.cooked_beef });
    b.inventory.slots[45] = { name: "shield", count: 1 };
    b.pathfinder.setGoal = g => { goal = g; };
    b.stopDigging = () => stopped++;
    keys.add("forward"); keys.add("sprint");
    const equip = b.equip, look = b.lookAt;
    b.equip = async i => { equips++; await equip(i); if (kind.startsWith("equip")) await gate.promise; };
    b.lookAt = async p => {
      if (++looks === 1) { await gate.promise; if (kind === "look error") throw Error("aim lost"); }
      await look(p);
    };
    b.activateItem = () => {
      clicks.push([now, b.heldItem.name]);
      hit = b.dir && b.world.raycast(b.eye(), b.dir, 4.5);
      if (!hit || !hit.position.equals(face) || hit.face !== 4) return;
      if (kind !== "only bucket") { put(target, "water"); put(target.offset(0, -1, 0), "obsidian"); }
      if (kind === "only water") return;
      if (kind === "old bucket") { b.heldItem = items.bucket; return; }
      items.water_bucket.count--; b.heldItem = null;
      if (kind !== "dropped") { items.bucket.count++; b.heldItem = items.bucket; }
    };
    const combat = new CombatReflex({ bot: b }); combat.setMode("hold"); combat._blocking = true;
    installStepGuards(b);
    const sleep = async ms => {
      waits.push(ms); now += ms;
      if (ms === 120) { b.walk(shore.offset(0.5, 0, 0.5)); b.entity.onGround = true; }
    };
    const api = createLavaReflex({ bot: b, combat, now: () => now, sleep,
      log: () => { if (kind === "exception") throw Error("forced exception"); } });
    // Match the connection handlers in clear-run.js, including explicit disposal on kick.
    for (const ev of ["kicked", "end"]) b.once(ev, () => { b._connDead = true; if (ev === "kicked") api.dispose(); cancelSteps(b); });
    api.attach().attach(); b.emit("physicsTick");
    assert.deepEqual([b._stepGen, goal, stopped, keys.size, b._lavaRescueActive, b._toolLock, combat.mode,
      b._shieldUseActive, api.isActive()], [8, null, 1, 0, true, true, "off", false, true]);
    const active = api.run(); await flush();
    if (kind !== "exception") {
      for (const y of [62.1, 61.6, 62, 61.6]) {
        b.entity.position.y = y; b.emit("physicsTick"); assert.equal(api.run(), active);
        assert.ok(api.isContact() && b._toolLock && b._lavaRescueActive && combat.mode === "off");
      }
      assert.deepEqual([b._stepGen, equips, looks, clicks.length], [8, 1, kind.startsWith("equip") ? 0 : 1, 0]);
      if (kind.endsWith("swap")) b.heldItem = items.cooked_beef;
      if (kind.endsWith("timeout")) { now += 600; t.mock.timers.tick(600); await flush(); }
      if (kind === "changed face") put(face, "air");
      if (kind === "dimension") b.game.dimension = "the_nether";
      if (["kicked", "end"].includes(kind)) b.emit(kind);
      if (["death", "respawn"].includes(kind)) { b.health = 0; b.emit("death"); }
      if (kind === "respawn") { b.health = 20; b.emit("respawn"); api.attach(); }
    }
    gate.resolve(); const r = await active; await flush();
    api.dispose().dispose(); e.clean();
    for (const ev of ["end", "death", "kicked"]) assert.equal(b.listenerCount(ev), ev === "death" || kind === ev ? 0 : 1);
    assert.deepEqual([api.isActive(), b._toolLock, combat.mode, b._lavaHoldUntil, b._lavaRescueActive, keys.size],
      [false, lock, "hold", 4321, false, 0]);
    const clicked = ["normal", "only water", "only bucket", "dropped", "old bucket"].includes(kind);
    assert.deepEqual(clicks, clicked ? [[10000, "water_bucket"]] : []);
    if (kind === "normal") {
      assert.deepEqual([b.blockAt(target).name, items.water_bucket.count, items.bucket.count, r.poured], ["water", 0, 2, true]);
      assert.ok(hit.position.equals(face) && waits.includes(900) && r.ok && r.out);
    } else { assert.notEqual(r.poured, true); if (kind === "exception") assert.equal(r.reason, "forced exception"); }
  });
});

suite("[QA-4] two-block shore, dry landing, recheck after look and sealed pit", async check => {
  for (const kind of ["swim", "y=62", "failed pour", "land during look", "closed", "blocked feet", "blocked head", "wet feet", "wet head"])
    await check(kind, async () => {
      const e = pit(kind === "failed pour"), { b, keys, put, presses } = e, p = b.entity.position;
      const low = v(108, 62, 185), closed = /closed|blocked/.test(kind), wet = kind.startsWith("wet");
      if (kind === "y=62") p.y = 62;
      put(low.offset(0, -1, 0), "stone"); put(low.offset(0, 1, 0), "grass_block"); b._lavaT = low;
      if (kind === "closed") put(shore.offset(0, 1, 0), "stone");
      if (kind.startsWith("blocked")) put(v(107, kind.endsWith("head") ? 63 : 62, 186), "stone");
      if (wet) put(shore.offset(0, kind.endsWith("head") ? 1 : 0, 0), "water");
      if (kind === "failed pour") put(v(109, 62, 186), "stone");
      assert.equal(lavaColumnTop(b, p).top, 61);
      assert.equal(lavaBodyDry(b, p, ...low.toArray()), false);
      assert.equal(lavaCorridorFree(b, p, 108, 186, 106, 186, 62), !closed);
      const pick = pickLavaShore(b, p, 61);
      const dry = lavaBodyDry(b, p, ...shore.toArray());
      let now = 0, clicks = 0, tick = 0, landings = 0;
      const physics = Physics(registry, b.world), swims = [], sneaks = [], aims = [];
      Object.assign(b, { version: "1.21.1", jumpTicks: 0, jumpQueued: false, fireworkRocketDuration: 0 });
      Object.assign(b.entity, { effects: {}, yaw: 0, pitch: 0, isInLava: true });
      b.activateItem = () => clicks++;
      b.lookAt = async target => {
        if (b._lavaT === low) return;
        aims.push(b._lavaT);
        const d = target.minus(b.entity.position); b.entity.yaw = Math.atan2(-d.x, -d.z);
        if (kind === "land during look") { b.entity.isInLava = false; b.walk(shore.offset(0.5, 0, 0.5)); b.entity.onGround = true; }
      };
      const sleep = async ms => {
        if (ms === 900) sneaks.push([[...keys], b._lavaDryUntil - now, b.entity.onGround, key(b.entity.position)]);
        if (ms === 120) swims.push([...keys].sort());
        if (ms !== 900) {
          for (; tick + 50 <= now + ms; tick += 50) {
            const input = Object.fromEntries(["forward", "back", "left", "right", "jump", "sprint", "sneak"].map(k => [k, keys.has(k)]));
            physics.simulatePlayer(new PlayerState(b, input), b.world).apply(b); b.emit("physicsTick");
            assert.ok(b.entity.position.toArray().every(Number.isFinite));
            if (b.entity.onGround && key(b.entity.position) === key(shore)) landings++;
          }
        }
        now += ms;
      };
      const api = createLavaReflex({ bot: b, now: () => now, sleep }).attach();
      b.emit("physicsTick"); assert.ok(api.isActive());
      const r = await api.run(); api.dispose(); e.clean();
      assert.equal(clicks, Number(kind === "failed pour"));
      assert.deepEqual([keys.size, presses.includes("sprint"), r.poured], [0, false, false]);
      if (wet) assert.deepEqual([dry, pick, r.ok, r.out], [false, null, false, false]);
      assert.deepEqual(pick, closed || wet ? null : shore);
      if (closed || wet) {
        assert.deepEqual([r.ok, r.out, b._lavaT, aims, sneaks, presses.includes("forward")], [false, false, null, [], [], false]);
        return;
      }
      assert.ok(aims.length && aims.every(a => a?.equals(shore)));
      if (kind === "land during look") assert.deepEqual(presses, ["sneak"]);
      else { assert.ok(swims.length > 0); for (const keys of swims) assert.deepEqual(keys, ["forward", "jump"]); }
      assert.deepEqual([r.ok, r.out, b._lavaT], [true, true, null], JSON.stringify({ landings, r, sneaks }));
      assert.deepEqual(sneaks, [[["sneak"], 900, true, key(shore)]]);
    });
});

const faces = [[0,-1,0], [0,1,0], [0,0,-1], [0,0,1], [-1,0,0], [1,0,0]].map(a => v(...a));
function dryRoute(b, goal) {
  const start = b.entity.position.floored(), end = point(goal).floored();
  const queue = [[start, []]], seen = new Set([key(start)]);
  const air = p => b.blockAt(p)?.name === "air";
  for (const [at, path] of queue) {
    if (at.equals(end)) return path;
    for (const d of faces.slice(2)) for (const dy of [0, 1, -1]) {
      const n = at.plus(d).offset(0, dy, 0), k = key(n);
      if (seen.has(k) || n.distanceTo(end) > 14 || b.blockAt(n.offset(0, -1, 0))?.boundingBox !== "block") continue;
      if (!air(n) || !air(n.offset(0, 1, 0)) || (dy && !air((dy > 0 ? at : n).offset(0, 2, 0)))) continue;
      seen.add(k); queue.push([n, path.concat(n)]);
    }
  }
  return null;
}

async function cast(bucket, miss) {
  const e = setup(v(8.5, 64, 10.5), 63, { bucket }), { b, items, state, put } = e;
  const sources = [], aux = [], errors = [], took = new Set(), pool = { sources, key: "8,12", pos: v(10, 63, 12), count: 10 };
  for (let x = 8; x <= 12; x++) for (const z of [12, 13]) { sources.push(v(x, 63, z)); put(sources.at(-1), "lava"); }
  const origin = { ox: 8, oy: 64, oz: 8, axis: "x", front: 1 };
  const cell = ([u, y]) => v(origin.ox + u, origin.oy + y, origin.oz);
  state._lavaMold = createMoldState(origin, pool);
  const channel = new Set([...MOLD_RING_UV, ...MOLD_INTERIOR_UV].map(uv => key(cell(uv))));
  assert.equal(channel.size, 16);
  let routes = 0, water = 0, denied = 0, waterMiss = 0, maxLoad = 0;
  b.goto = a => {
    const path = dryRoute(b, a), n = path?.length;
    if (!n) { errors.push("no dry walk " + key(b.entity.position) + " to " + key(a)); return { ok: false }; }
    b.update(path); routes++;
    if (path.length !== n) { errors.push("dry path cancelled"); return { ok: false }; }
    for (const p of path) b.walk(p.offset(0.5, 0, 0.5));
    return { ok: true };
  };
  b.placeBlock = async (ref, face) => {
    const p = ref.position.plus(face);
    if (channel.has(key(p))) aux.push(key(p));
    if (b.heldItem?.name !== "cobblestone" || b.blockAt(p).name !== "air" ||
        b.eye().distanceTo(p.offset(0.5, 0.5, 0.5).minus(face.scaled(0.5))) > 4.5) { errors.push("bad placement " + key(p)); return; }
    put(p, "cobblestone"); items.cobblestone.count--;
  };
  const swap = name => { b.heldItem.count--; b.heldItem = items[name]; b.heldItem.count++; };
  b.activateItem = () => {
    const name = b.heldItem.name;
    if (name === "bucket") {
      const hit = b.world.raycast(b.eye(), b.dir, 4.5, block => ["water", "lava"].includes(block.name) || block.boundingBox === "block");
      if (!hit || !["water", "lava"].includes(hit.name)) return;
      if (hit.name === "lava") {
        if (miss && took.size === 1 && items.lava_bucket.count === 1) { denied++; return; }
        took.add(key(hit.position));
      } else {
        if (miss && !waterMiss) { waterMiss++; return; }
        water++;
      }
      put(hit.position, "air"); swap(hit.name + "_bucket"); return;
    }
    const hit = b.world.raycast(b.eye(), b.dir, 4.5);
    if (!hit) return;
    const p = hit.position.plus(faces[hit.face]);
    if (b.blockAt(p).name !== "air") return;
    if (name === "flint_and_steel") {
      if (hit.name !== "obsidian" || hit.face !== 1 || !MOLD_INTERIOR_UV.some(uv => cell(uv).equals(p))) return;
      if (!MOLD_RING_UV.every(uv => b.blockAt(cell(uv)).name === "obsidian") ||
          !MOLD_INTERIOR_UV.every(uv => b.blockAt(cell(uv)).name === "air")) { errors.push("premature ignition"); return; }
      for (const uv of MOLD_INTERIOR_UV) put(cell(uv), registry.blocksByName.nether_portal.minStateId);
    } else {
      const fluid = name.split("_")[0]; put(p, fluid); swap("bucket");
      if (fluid === "water") for (const d of faces) if (b.blockAt(p.plus(d)).name === "lava") put(p.plus(d), "obsidian");
    }
  };
  let r;
  for (let i = 0; i < 250 && !r?.lit; i++) {
    r = await e.step();
    assert.deepEqual([errors, aux], [[], []]);
    assert.ok(r.ok && !r.declined, JSON.stringify(r));
    assert.deepEqual(moldGeometry(r.mold || state._lavaMold), origin);
    assert.equal(items.water_bucket.count + items.bucket.count + items.lava_bucket.count, bucket + 1);
    maxLoad = Math.max(maxLoad, items.lava_bucket.count);
    if (denied && took.size === 1) assert.deepEqual([r.pit, state._lavaMold.scooped.length], [1, 1]);
  }
  assert.ok(routes > 0 && r.lit && moldPortalInsideFrame(b, r.mold), JSON.stringify(r));
  assert.deepEqual([r.pit, r.wet, took.size, water, items.water_bucket.count, items.bucket.count], [10, 10, 10, 10, 1, bucket]);
  assert.deepEqual(new Set(r.scooped), took);
  assert.deepEqual([maxLoad, waterMiss, denied > 0], [bucket, Number(miss), miss]);
  for (const uv of MOLD_RING_UV) assert.equal(b.blockAt(cell(uv)).name, "obsidian");
  for (const uv of MOLD_INTERIOR_UV) assert.equal(b.blockAt(cell(uv)).name, "nether_portal");
}

suite("[QA-5] full dry casts, lost second scoop, recovery, immutable audit and hygiene", async check => {
  for (const [n, miss] of [[1, false], [2, false], [2, true]]) await check("buckets=" + n + " miss=" + miss, () => cast(n, miss));
  await check("3573c1b..36adf12", () => {
    const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
    const base = "3573c1b", author = "36adf12", src = "agent/src/", turbo = src + "stages/nether/economy-turbo.js";
    const diff = (opts, ...paths) => git("diff", ...opts, base, author, "--", ...paths);
    const rows = diff(["--numstat"], src).trim().split("\n").map(line => line.split("\t"));
    assert.deepEqual(rows, [["132", "102", src + "clear-run.js"], ["96", "68", src + "stages/overworld/lava-mold.js"]]);
    const [c, m] = rows.map(([add, del]) => Number(add) - Number(del));
    assert.ok(c <= 30 && m <= 35 && c + m === 58 && c + m <= 60);
    assert.equal(diff([], "agent/test/", turbo), "");
    assert.ok(git("show", author + ":" + turbo).split("\n").length - 1 <= 350);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
    for (const from of ["875ed33", base]) assert.equal(git("diff", from, author, "--", ...frozen), "");
    const added = diff(["-U0"], src).split("\n").filter(l => /^\+(?!\+\+)/.test(l));
    assert.equal(added.length, 228);
    assert.deepEqual(added.filter(l => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
    assert.equal(diff(["--check"], src), "");
  });
  await check("EOF and listeners", async () => {
    const self = readFileSync(new URL(import.meta.url), "utf8");
    assert.ok(self.split("\n").length - 1 <= 550 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    await flush(); assert.deepEqual(warnings, []);
  });
}); });
