// m2b39-qa adversarial suite for pinned author range f053a68..00a3c04 (TEMP_SAME_FAMILY_QA)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import Chunk from "prismarine-chunk";
import WorldFactory from "prismarine-world";
import Block from "prismarine-block";
import { Vec3 } from "vec3";

const portalUrl = new URL("../src/stages/overworld/portal.js?m2b39-qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== portalUrl.href) return mod;
  return { ...mod, source: mod.source + `\nexport { seekLavaStep, portalCourse, scoutPathUnsafe, scoutPathCellBad, pocketBanned, hopAreaBanned, scoutHopBanned, dryScoutCell, fanHop, beaconHop, banBeaconEverywhere, beaconProximityBan, beaconKeyBanned, beaconRelaxSince, keepBeaconSince, FAR_LAVA_SCAN_STEP_BUDGET_MS };` };
} });
const P = await import(portalUrl).finally(() => hook.deregister());
const reg = Registry("1.21.1"), ChunkColumn = Chunk(reg), World = WorldFactory(reg), B = Block(reg);
const eq = assert.deepEqual, v = (x, y, z) => new Vec3(x, y, z);
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await flush(); };
const mkCache = new Map();
const mk = (name) => {
  if (!mkCache.has(name)) {
    const b = B.fromStateId(reg.blocksByName[name].defaultState, 0);
    b.skyLight = name === "air" ? 15 : 0;
    mkCache.set(name, b);
  }
  return mkCache.get(name);
};
const WET_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const wetBlock = (b) => !b || WET_RE.test(String(b.name || "").replace(/^minecraft:/, "")) || b.waterlogged === true || b.isWaterlogged === true || b.getProperties?.().waterlogged === true;

function suite(title, run) {
  test(title, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const errors = [], warns = [];
    const watch = (w) => { if (w.name === "MaxListenersExceededWarning") warns.push(w.message); };
    process.on("warning", watch); t.after(() => process.off("warning", watch));
    const check = async (label, probe) => {
      try { await probe(t); }
      catch (e) { errors.push(label + " -> " + e.message + " " + String(e.stack || "").split("\n").find((s) => s.includes(import.meta.filename))); }
    };
    await run(check, t);
    await settle();
    eq(warns, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

function chunkLake(cx, src, me, iron) {
  const world = new World(null, null).sync, col = new ChunkColumn({ minY: -64, worldHeight: 384 });
  const STONE = reg.blocksByName.stone.defaultState, LAVA = reg.blocksByName.lava.defaultState, CAVE = reg.blocksByName.cave_air.defaultState;
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) col.setBlockStateId(v(x, 60, z), STONE);
  for (const [x, z] of src) { col.setBlockStateId(v(x, 61, z), LAVA); col.setBlockStateId(v(x, 62, z), CAVE); col.setBlockStateId(v(x, 63, z), CAVE); }
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 61; y <= 72; y += 1) col.setSkyLight(v(x, y, z), 15);
  world.setColumn(cx, 0, col);
  const bot = new EventEmitter();
  Object.assign(bot, {
    world, registry: reg, entities: {}, players: {}, health: 20, food: 20, heldItem: iron,
    entity: { position: me.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 },
    inventory: { items: () => [iron] }, blockAt: (p) => world.getBlock(p.floored()),
    pathfinder: { movements: { canDig: true }, setGoal() {} }, dig: async () => {}, clearControlStates() {},
  });
  return bot;
}

const scanFull = (bot, me, state) => {
  let out;
  for (let i = 0; i < 120; i += 1) {
    out = P.farSurfaceLavaBeacons(bot, me, { budgetMs: 8, ...(state ? { state } : {}) });
    if (out.complete) break;
  }
  return out;
};

function fallbackBot(lakes, me, iron) {
  const sources = [];
  for (const c of lakes) for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) sources.push({ x: c.x + dx, y: 61, z: c.z + dz });
  const cols = new Set(sources.map((p) => `${p.x},${p.z}`));
  const bot = new EventEmitter();
  Object.assign(bot, {
    world: {}, registry: reg, entities: {}, players: {}, health: 20, food: 20, heldItem: iron,
    entity: { position: me.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 },
    inventory: { items: () => [iron] }, findBlocks: () => sources.map((p) => v(p.x, p.y, p.z)),
    blockAt: (p) => {
      const f = p.floored();
      if (sources.some((s) => s.x === f.x && s.y === f.y && s.z === f.z)) return { name: "lava", boundingBox: "empty", position: v(f.x, f.y, f.z), getProperties: () => ({ level: 0 }) };
      if (f.y === 62 && cols.has(`${f.x},${f.z}`)) return { name: "air", boundingBox: "empty", skyLight: 15, position: v(f.x, f.y, f.z) };
      return { name: "stone", boundingBox: "block", position: v(f.x, f.y, f.z) };
    },
    pathfinder: { movements: { canDig: true }, setGoal() {} }, dig: async () => {}, clearControlStates() {},
  });
  return bot;
}

function seekScene(water, opts = {}) {
  const iron = opts.iron ?? { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
  const start = opts.start ?? v(0, 64, 0), state = opts.state ?? { memory: {} };
  const bot = new EventEmitter(), moves = [], logs = [], entries = [], places = [], unexpected = [], stops = [], ov = new Map();
  const budget = { count: 0, used: 0, max: 2 }, items = [iron];
  if (opts.cobble) items.push({ name: "cobblestone", count: opts.cobble });
  const blockAt = (p) => {
    const f = p.floored();
    if (ov.has(`${f.x},${f.y},${f.z}`)) return ov.get(`${f.x},${f.y},${f.z}`);
    if (f.y === 64) return water(f.x, f.z) ? mk("water") : mk("air");
    if (f.y > 64) return mk("air");
    return f.y === 63 ? mk("grass_block") : mk("stone");
  };
  Object.assign(bot, {
    registry: reg, world: {}, entities: {}, players: {}, health: 20, food: 20, heldItem: iron,
    entity: { position: start.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 },
    inventory: { items: () => items }, blockAt, findBlocks: () => [],
    pathfinder: { movements: { canDig: true }, setGoal(g) { if (g === null && bot.pending) stops.push(bot.pending.length); } },
    clearControlStates() {}, lookAt: async () => {}, equip: async (it) => { bot.heldItem = it; },
    dig: async () => { const t = bot.heldItem; if (t) { t.used += 1; t.durabilityUsed += 1; } },
    placeBlock: async (ref, face) => { places.push([face?.x, face?.y, face?.z]); },
  });
  const ctx = { bot, state, mcData: reg, gotoBudget: budget, log: (s) => logs.push(s),
    executeAction: async (_, cmd) => {
      if (cmd.type === "equip") return { ok: true };
      if (cmd.type !== "goto") { unexpected.push(cmd.type); return { ok: false, message: "unexpected " + cmd.type }; }
      moves.push({ ...cmd, canDig: bot.pathfinder.movements.canDig });
      const from = bot.entity.position.floored(), to = v(Math.floor(cmd.x), Math.floor(cmd.y), Math.floor(cmd.z));
      const path = []; let cur = from.clone();
      while (cur.z !== to.z) { cur = cur.offset(0, 0, Math.sign(to.z - cur.z)); path.push(cur.clone()); }
      while (cur.x !== to.x) { cur = cur.offset(Math.sign(to.x - cur.x), 0, 0); path.push(cur.clone()); }
      bot.pending = path;
      bot.emit("path_update", { status: "success", path });
      const left = bot.pending; bot.pending = null;
      if (!left.length) return { ok: false, message: "unsafe path" };
      for (const p of left) for (const dy of [-1, 0, 1]) {
        if (wetBlock(blockAt(p.offset(0, dy, 0)))) entries.push(`${p.x},${p.y},${p.z}`);
      }
      bot.entity.position = v(cmd.x, cmd.y, cmd.z);
      return { ok: true, message: "arrived" };
    } };
  const course = P.portalCourse(state, bot.entity.position);
  const a = { bot, state, course, ctx, budget, moves, logs, entries, places, unexpected, iron, ov };
  a.set = (x, y, z, val) => ov.set(`${x},${y},${z}`, typeof val === "string" ? mk(val) : val);
  a.seed = (x, z, since = Date.now()) => {
    const key = `${Math.round(x / 8)},${Math.round(z / 8)}`;
    state._portalLavaBeacon = { key, x, y: 64, z, count: 18, at: since, fails: 0, lateralStreak: 0 };
    state._portalLavaBeaconSince = { key, at: since };
    state._portalLavaScan = { at: since, pos: { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z } };
    return state._portalLavaBeacon;
  };
  a.beat = async () => {
    const before = moves.length; budget.count = 0; budget.used = 0;
    const res = await P.seekLavaStep(bot, ctx, { gotoBudget: budget });
    eq(budget.max, 2);
    assert.ok(budget.count <= 2 && budget.used <= 2 && moves.length - before <= 2, "goto budget");
    return res;
  };
  a.check = () => {
    eq([entries, unexpected, iron.used, iron.durabilityUsed], [[], [], 0, 0]);
    assert.ok(moves.every((m) => m.canDig === false));
    eq(bot.listenerCount("path_update"), 0);
    eq([budget.max, budget.count <= 2, budget.used <= 2], [2, true, true]);
  };
  a.clean = () => bot.emit("end");
  return a;
}

suite("[QA-1] M5 shifted lake center across the grid, TTL/held, far lake and bot isolation", async (check, t) => {
  let ms = 0;
  const perf = t.mock.method(performance, "now", () => { const val = ms; ms += 1 / 4096; return val; });
  try {
    const srcA = []; for (let lx = 7; lx <= 15; lx += 1) for (const lz of [2, 3]) srcA.push([lx, lz]);
    const srcB = []; for (const lx of [9, 10, 11]) for (let lz = 0; lz < 6; lz += 1) srcB.push([lx, lz]);
    await check("shifted k1(15,0)->k2(17,0) <=16m: TTL suppresses rescan and relock", () => {
      const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
      const meA = v(90, 64, 0), meB = v(110, 64, 0), state = { memory: {} };
      const botA = chunkLake(7, srcA, meA, iron), botB = chunkLake(8, srcB, meB, iron);
      try {
        P.portalCourse(state, meA);
        const A = scanFull(botA, meA, null), k1 = A.candidates[0];
        eq([A.complete, A.candidates.length], [true, 1]);
        eq([k1.x, k1.z, k1.key, k1.count], [123, 3, "15,0", 18]);
        P.banBeaconEverywhere(state, { ...k1, y: 61 }, { x: meA.x, z: meA.z });
        const B0 = scanFull(botB, meB, null), k2 = B0.candidates[0];
        eq([B0.complete, B0.candidates.length], [true, 1]);
        eq([k2.x, k2.z, k2.key], [138, 3, "17,0"]);
        assert.notEqual(k2.key, k1.key);
        assert.ok(Math.hypot(k2.x - k1.x, k2.z - k1.z) <= 16, "shift <=16m");
        const B = scanFull(botB, meB, state);
        eq([B.complete, B.candidates], [true, []], "surface rescan leaked k2 inside TTL");
        eq(P.beaconProximityBan(state, { x: k2.x, z: k2.z }), true);
        let leaked = null;
        for (let i = 0; i < 24 && !leaked; i += 1) leaked = P.farLavaBeacon(botB, state, meB, null);
        eq(leaked, null, "farLavaBeacon relocked banned shifted lake inside TTL: " + JSON.stringify(leaked && { key: leaked.key, x: leaked.x, y: leaked.y, z: leaked.z, raw: leaked.raw, count: leaked.count }));
        eq([state._portalLavaBeacon, iron.used, iron.durabilityUsed], [null, 0, 0]);
      } finally { botA.emit("end"); botB.emit("end"); }
    });
    await check("TTL expiry: held <4m keeps k2 suppressed; body >=4m allows k2", () => {
      const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
      const meH = v(90, 64, 0), meM = v(110, 64, 0), state = { memory: {} };
      const bot = chunkLake(8, srcB, meH, iron);
      try {
        P.portalCourse(state, meH);
        P.banBeaconEverywhere(state, { key: "15,0", x: 123, y: 61, z: 3 }, { x: meH.x, z: meH.z });
        t.mock.timers.tick(90001);
        let held = null;
        for (let i = 0; i < 24 && !held; i += 1) { bot.entity.position = meH.clone(); held = P.farLavaBeacon(bot, state, meH, null); }
        eq(held, null, "held ban <4m leaked after TTL: " + JSON.stringify(held && { key: held.key, x: held.x, z: held.z, raw: held.raw }));
        let allowed = null;
        bot.entity.position = meM.clone();
        for (let i = 0; i < 24 && !allowed; i += 1) allowed = P.farLavaBeacon(bot, state, meM, null);
        assert.ok(allowed, "k2 was not allowed after body moved >=4m and TTL expired");
        eq(allowed.key, "17,0");
        eq([iron.used, iron.durabilityUsed], [0, 0]);
      } finally { bot.emit("end"); }
    });
    await check("other lake >16m allowed; two bots and _portalLavaBeaconCenters isolated", () => {
      const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
      const me = v(100, 64, 0), lakes = [{ x: 123, z: 0 }, { x: 147, z: 0 }];
      const botA = fallbackBot(lakes, me, iron), botB = fallbackBot(lakes, me, iron);
      const stateA = { memory: {} }, stateB = { memory: {} };
      try {
        P.portalCourse(stateA, me);
        P.banBeaconEverywhere(stateA, { key: "15,0", x: 123, y: 61, z: 0 }, { x: me.x, z: me.z });
        const A = scanFull(botA, me, stateA), B = scanFull(botB, me, stateB);
        eq([A.complete, A.candidates.map((c) => c.key)], [true, ["18,0"]]);
        eq([B.complete, B.candidates.map((c) => c.key)], [true, ["15,0", "18,0"]]);
        eq([stateB._portalLavaBeaconCenters, !!stateA._portalLavaBeaconCenters["15,0"]], [undefined, true]);
        eq([iron.used, iron.durabilityUsed], [0, 0]);
      } finally { botA.emit("end"); botB.emit("end"); }
    });
  } finally { perf.mock.restore(); }
});

suite("[QA-2] M1 stale pre-beacon pocket/hopArea vs fresh, exact hops, water/lava and reset", async (check) => {
  const water = (x, z) => x !== 0 && Math.abs(x) <= 18 && z >= -1 && z <= 32;
  await check("beacon-owned dry flank crosses stale pocket+hopArea and selects dry hop", async () => {
    const a = seekScene(water), now = Date.now();
    try {
      a.seed(0, 32, now);
      a.course.scoutPockets = [{ x: 0, z: 0, radius: 20, until: now - 10000 + 180000 }];
      a.course.hopAreas = [{ x: 0, y: 64, z: 0, radius: 20, until: now - 10000 + 90000 }];
      const res = await a.beat();
      eq(res.status, "acted");
      eq(a.moves.map((m) => [m.x, m.y, m.z]), [[-5, 64, -3]]);
      assert.ok(a.logs.some((l) => /dry flank 120° at 6m/.test(l)), "expected wide dry flank log");
      assert.ok(!a.logs.some((l) => /holding the causeway route|water-locked/i.test(l)), "must not hold");
      eq(a.entries, []);
      a.check();
    } finally { a.clean(); }
  });
  await check("fresh pocket blocks, no-beacon blocks, exact hops and fluids never bypassed", () => {
    const now = Date.now();
    const s = seekScene(water), nowBeacon = s.seed(0, 32, now);
    try {
      const relax = P.beaconRelaxSince(s.state);
      eq(relax, now);
      s.course.scoutPockets = [{ x: 0, z: 0, radius: 20, until: now - 10000 + 180000 }];
      s.course.hopAreas = [{ x: 0, y: 64, z: 0, radius: 20, until: now - 10000 + 90000 }];
      assert.ok(P.dryScoutCell(s.bot, s.course, -5, -3, 64, relax), "stale pocket/hopArea should relax");
      eq(P.dryScoutCell(s.bot, s.course, -5, -3, 64, 0), null, "stale bans still block without beacon");
      s.course.scoutPockets = [{ x: 0, z: 0, radius: 20, until: now + 180000 }];
      s.course.hopAreas = [];
      eq(P.dryScoutCell(s.bot, s.course, -5, -3, 64, relax), null, "fresh post-beacon pocket must block");
      s.course.scoutPockets = [];
      s.course.hops = {};
      for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) s.course.hops[`${-5 + ox},64,${-3 + oz}`] = now + 90000;
      eq(P.dryScoutCell(s.bot, s.course, -5, -3, 64, relax), null, "exact hops must not relax");
      assert.ok(P.scoutHopBanned(s.course, -5, 64, -3, now, now + 999999));
      s.course.hops = {};
      eq(P.dryScoutCell(s.bot, s.course, 5, 5, 64, relax), null, "water cells must not relax");
      for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) s.set(7 + ox, 64, -7 + oz, "lava");
      eq(P.dryScoutCell(s.bot, s.course, 7, -7, 64, relax), null, "lava cells must not relax");
      const noBeacon = seekScene(water), old = { x: 0, z: 0, radius: 20, until: now - 10000 + 180000 };
      noBeacon.course.scoutPockets = [old];
      noBeacon.course.hopAreas = [{ x: 0, y: 64, z: 0, radius: 20, until: now - 10000 + 90000 }];
      eq(P.beaconRelaxSince(noBeacon.state), 0);
      eq(P.dryScoutCell(noBeacon.bot, noBeacon.course, -5, -3, 64, P.beaconRelaxSince(noBeacon.state)), null, "no active beacon must keep old pocket blocking");
      const other = { memory: {} };
      eq([P.beaconRelaxSince(other), P.beaconRelaxSince(s.state)], [0, now], "relax isolated per bot");
      P.banBeaconEverywhere(s.state, nowBeacon, s.bot.entity.position);
      eq([P.beaconRelaxSince(s.state), s.state._portalLavaBeacon, s.state._portalLavaBeaconSince], [0, null, null]);
      noBeacon.clean(); s.clean();
    } catch (e) { s.clean(); throw e; }
  });
});

suite("[QA-3] M2 supported vegetation floor vs double grass, hazards and support matrix", async (check) => {
  const gridBot = () => {
    const ov = new Map();
    const bot = { entity: { position: v(0, 64, 0) }, blockAt: (p) => {
      const f = p.floored(), k = `${f.x},${f.y},${f.z}`;
      if (ov.has(k)) return ov.get(k);
      if (f.y === 62 || f.y === 63) return mk("grass_block");
      return mk("air");
    } };
    return { bot, set: (x, y, z, b) => ov.set(`${x},${y},${z}`, typeof b === "string" ? mk(b) : b) };
  };
  const goal = [v(1, 64, 0)];
  const wl1 = { name: "grass_block", boundingBox: "block", isWaterlogged: true, getProperties: () => ({}) };
  const wl2 = { name: "stone", boundingBox: "block", getProperties: () => ({ waterlogged: true }) };
  await check("short_grass/fern/dandelion over grass_block/stone pass on start and goal", () => {
    for (const crop of ["short_grass", "fern", "dandelion"]) for (const sup of ["grass_block", "stone"]) {
      const a = gridBot();
      a.set(0, 63, 0, crop); a.set(0, 62, 0, sup); a.set(1, 63, 0, crop); a.set(1, 62, 0, sup);
      eq(P.scoutPathUnsafe(a.bot, goal), null, crop + "/" + sup);
    }
  });
  await check("double tall grass rejected in all pairs", () => {
    for (const c1 of ["short_grass", "tall_grass"]) for (const c2 of ["short_grass", "tall_grass"]) {
      const a = gridBot();
      a.set(0, 63, 0, c1); a.set(0, 62, 0, c2);
      assert.notEqual(P.scoutPathUnsafe(a.bot, goal), null, c1 + "/" + c2);
    }
  });
  await check("vegetation over air/cave_air/water/lava/null/waterlogged/magma/fire rejected on start and goal", () => {
    for (const bad of ["air", "cave_air", "water", "lava", null, wl1, wl2, "magma_block", "fire"]) for (const pos of [0, 1]) {
      const a = gridBot();
      a.set(pos ? 1 : 0, 63, 0, "short_grass");
      a.set(pos ? 1 : 0, 62, 0, bad);
      assert.notEqual(P.scoutPathUnsafe(a.bot, goal), null, "pos=" + pos + " bad=" + String(bad && bad.name || bad));
    }
  });
  await check("hazards on y-1 over solid grass_block y-2 rejected on start and goal", () => {
    const hazards = ["air", "cave_air", "void_air", "water", "lava", null, wl1, wl2, "cactus", "sweet_berry_bush", "campfire", "soul_campfire", "wither_rose", "fire", "magma_block"];
    for (const h of hazards) for (const pos of [0, 1]) {
      const a = gridBot();
      a.set(0, 62, 0, "grass_block"); a.set(1, 62, 0, "grass_block");
      a.set(pos ? 1 : 0, 63, 0, h);
      assert.notEqual(P.scoutPathUnsafe(a.bot, goal), null, "pos=" + pos + " hazard=" + String(h && h.name || h));
    }
  });
  await check("diagonal side lo-1 validated for supported and hazard floor", () => {
    const ok = gridBot();
    for (const [x, z] of [[0, 0], [1, 1], [1, 0], [0, 1]]) { ok.set(x, 63, z, "short_grass"); ok.set(x, 62, z, "grass_block"); }
    eq(P.scoutPathUnsafe(ok.bot, [v(1, 64, 1)]), null);
    const bad = gridBot();
    bad.set(1, 63, 0, "lava");
    const why = P.scoutPathUnsafe(bad.bot, [v(1, 64, 1)]);
    assert.notEqual(why, null);
    assert.match(why, / side 1,0$/);
  });
});

suite("[QA-4] M3+M4 wide dry flank/step6, bridge width cap and bounded water-lock wait", async (check) => {
  const water = (x, z) => z >= -1 && z <= 32 && Math.abs(x) <= 18 && !(x === 0 && z <= 0);
  await check("wide dry flank at 120°/step6 taken immediately without holding", async () => {
    const a = seekScene(water, { iron: { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 } });
    try {
      a.seed(0, 36);
      const res = await a.beat();
      eq(res.status, "acted");
      eq(a.moves.map((m) => [m.x, m.y, m.z]), [[-5, 64, -3]]);
      assert.ok(a.logs.some((l) => /dry flank 120° at 6m/.test(l)), "expected step-6 flank log");
      assert.ok(!a.logs.some((l) => /holding the causeway route|water-locked/i.test(l)), "no standing hold");
      assert.ok(!a.entries.length && !a.places.length);
      a.check();
    } finally { a.clean(); }
  });
  await check("wide water >28m: bridge branch refuses no-narrow-strip, zero blocks, dry step kept", async () => {
    const a = seekScene(water, { cobble: 64 });
    try {
      a.seed(0, 36);
      const res = await a.beat();
      eq(res.status, "acted");
      eq(a.moves.map((m) => [m.x, m.y, m.z]), [[-5, 64, -3]]);
      assert.ok(a.logs.some((l) => /no-narrow-strip/.test(l)), "expected no-narrow-strip");
      eq(a.places, []);
      eq(a.entries, []);
      assert.ok(!a.logs.some((l) => /holding the causeway route|water-locked/i.test(l)));
      a.check();
    } finally { a.clean(); }
  });
  await check("water enclosure: no dry flank escalates ban after 2 waits, never loops", async () => {
    const enclosed = (x, z) => !((x === 0 && z === 0) || (Math.abs(x) <= 1 && z >= -14 && z <= -1));
    const a = seekScene(enclosed);
    try {
      const beacon = a.seed(0, 36);
      const waits = [];
      for (let i = 0; i < 3; i += 1) waits.push(await a.beat());
      eq(waits.slice(0, 2).map((r) => [r.status, r.expectedWait]), [["waiting", true], ["waiting", true]]);
      assert.notEqual(waits[2].status, "waiting");
      assert.ok(!waits[2].expectedWait);
      assert.ok(Date.now() < a.state._portalLavaBeaconBans[beacon.key]);
      eq([a.state._portalLavaBeacon, P.beaconRelaxSince(a.state)], [null, 0]);
      eq([beacon.key, a.moves.length <= 2], ["0,5", true]);
      a.check();
    } finally { a.clean(); }
  });
});

suite("[QA-5] immutable f053a68..00a3c04 audit, hygiene and spot invariants", async (check, t) => {
  await check("pinned range, 33 removals, 55 additions, protected guards, frozen files", () => {
    const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
    const base = "f053a68", author = "00a3c04", src = "agent/src/", portal = src + "stages/overworld/portal.js", turbo = src + "stages/nether/economy-turbo.js";
    const stats = git("diff", "--numstat", base, author, "--", src);
    eq(stats, "55\t33\t" + portal + "\n");
    const [plus, minus] = stats.split("\t").map(Number);
    eq([plus, minus, plus - minus <= 38], [55, 33, true]);
    eq([plus - minus, 22], [22, 22]);
    eq(git("diff", "--numstat", base, author, "--", src, ":(exclude)" + portal), "");
    eq(git("diff", "--numstat", base, author, "--", "agent/test/"), "");
    eq(git("diff", "--check", base, author), "");
    for (const rev of [base, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => src + n + ".js");
    for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "");
    const rows = git("diff", "-U0", base, author, "--", portal).split("\n");
    const added = rows.filter((l) => /^\+(?!\+\+)/.test(l)), removed = rows.filter((l) => /^-(?!--)/.test(l));
    eq([added.length, removed.length], [55, 33]);
    const names = ["withoutPathDigging", "withoutScoutDiagonals", "skyExit", "nearestDryScoutCell", "pitTrapped", "findDryPitRim", "pitEscapeStep", "columnSkyOpen", "darkSkySection"];
    for (const name of names) eq([added.filter((l) => new RegExp("\\b" + name + "\\b").test(l)), removed.filter((l) => new RegExp("\\b" + name + "\\b").test(l))], [[], []], name);
    eq(removed.filter((l) => /maxWidth|safeSurfaceScoutCell|shoreUnderSky|dryLowlandAllowed|scoutThreatBanned/.test(l)), []);
    eq(added.filter((l) => /maxWidth/.test(l)), []);
    const selfPortal = readFileSync(new URL("../src/stages/overworld/portal.js", import.meta.url), "utf8");
    const selfShore = readFileSync(new URL("../src/stages/overworld/shoreline.js", import.meta.url), "utf8");
    assert.ok(selfPortal.includes("maxWidth: 28"));
    assert.ok(selfShore.includes("SHORELINE_BRIDGE_MAX_WIDTH = 28"));
    const remNulls = removed.filter((l) => l.includes("state._portalLavaBeacon = null"));
    const addNulls = added.filter((l) => l.includes("state._portalLavaBeacon = null"));
    eq([remNulls.length, addNulls.length], [11, 11]);
    assert.ok(addNulls.every((l) => l.includes("state._portalLavaBeaconSince = null")));
    for (const sig of ["function pocketBanned", "function hopAreaBanned", "function scoutHopBanned", "function dryScoutCell", "function fanHop", "function beaconHop", "const scoutPathCellBad"]) {
      eq([removed.filter((l) => l.includes(sig)).length, added.filter((l) => l.includes(sig)).length], [1, 1], sig);
    }
    for (const tok of ["_portalLavaBeacon = null", "dryScoutCell(bot, course", "pocketBanned(course", "scoutHopBanned(course", "hopAreaBanned(course", "FLUID_RE", "isBlockWaterlogged", "poolBanNear", "shorePointBanned", "beaconKeyBanned"]) {
      assert.ok(added.filter((l) => l.includes(tok)).length >= removed.filter((l) => l.includes(tok)).length, tok);
    }
    eq([added.filter((l) => l.includes("staleBefore")).length > 0, removed.filter((l) => l.includes("staleBefore")).length], [true, 0]);
    for (const tok of ["BEACON_WIDE_DEG", "BEACON_WIDE_STEPS = RECOVERY_STEPS.concat([6])", "beaconProximityBan", "_portalLavaBeaconCenters", "_portalLavaBeaconSince", "keepBeaconSince", "beaconRelaxSince", "hazard"]) {
      assert.ok(added.some((l) => l.includes(tok)), tok);
    }
    assert.ok(removed.some((l) => /fanHop\(bot, course, at, beacon, RECOVERY_FLANK_DEG, RECOVERY_STEPS\)/.test(l)));
    assert.ok(removed.some((l) => /beaconHop\(bot, course, at, beacon\)/.test(l)));
    assert.ok(removed.some((l) => /goal = \{ \.\.\.lateral, beaconSweep: true \}/.test(l)));
    eq(added.filter((l) => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
  });
  await check("hygiene: <=500 lines, clean EOF, no timer call, no floating revision", () => {
    const self = readFileSync(import.meta.filename, "utf8"), lines = self.split("\n").length - 1;
    assert.ok(lines <= 500, "lines=" + lines);
    assert.ok(/\S\n$/.test(self) && !/\n\n$/.test(self), "clean EOF");
    assert.ok(!/[ \t]+$/m.test(self), "trailing whitespace");
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.ok(!self.includes(["H", "E", "A", "D"].join("")), "no floating revision");
    assert.ok(self.includes('"f053a68"') && self.includes('"00a3c04"'));
    assert.ok(!/["'`]diff["'`]\s*,\s*["'`]f053a68["'`]\s*[,)]/.test(self), "no one-arg base diff");
  });
  await check("spot invariants: far-scan <=8ms, gotoBudget<=2, 0 wet entries, iron deltas 0", async () => {
    eq(P.FAR_LAVA_SCAN_STEP_BUDGET_MS, 8);
    let ms = 0;
    const perf = t.mock.method(performance, "now", () => { const val = ms; ms += 1 / 4096; return val; });
    try {
      const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 };
      const bot = fallbackBot([{ x: 123, z: 0 }], v(100, 64, 0), iron);
      const t0 = ms;
      const found = scanFull(bot, v(100, 64, 0), { memory: {} });
      assert.ok(found.complete && found.candidates.length >= 1);
      assert.ok(ms - t0 <= 8 + 1e-9, "far scan ms=" + (ms - t0));
      bot.emit("end");
      const a = seekScene((x, z) => x !== 0 && Math.abs(x) <= 18 && z >= -1 && z <= 32);
      a.seed(0, 32);
      const res = await a.beat();
      eq(res.status, "acted");
      a.check();
      a.clean();
      eq([a.entries, a.iron.used, a.iron.durabilityUsed, a.budget.count <= 2], [[], 0, 0, true]);
    } finally { perf.mock.restore(); }
  });
});
