// #20G. Real Prismarine block states and lava columns, deterministic movement and time.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import World from "prismarine-world";
import Chunk from "prismarine-chunk";
import Block from "prismarine-block";
import { Vec3 } from "vec3";

// Expose private entry points only on this module instance. No replacements or disk writes.
const url = new URL("../src/stages/overworld/portal.js?m2b33", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const r = next(id, context);
  return id === url.href ? { ...r, source: r.source + "\nexport { seekLavaStep, shoreLakeWithin80, scoutGoto, FAR_LAVA_SCAN_STEP_BUDGET_MS };" } : r;
} });
const P = await import(url).finally(() => hook.deregister());
const registry = Registry("1.21.1"), Level = World(registry), Column = Chunk(registry), B = Block(registry);
const v = (x, y, z) => new Vec3(x, y, z), vec = p => v(p.x, p.y, p.z), start = v(0, 64, 8);
const eq = assert.deepEqual, warnings = [], watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
const wet = b => b?.waterlogged || b?.getProperties?.().waterlogged || /water|lava|bubble_column/.test(b?.name);
const success = { ok: true }, refused = { ok: false, message: "no path" };

function suite(name, run) {
  test(name, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const clock = { ms: 0 }, errors = [];
    // Do not retain a stack trace for every clock read in the raw scan.
    const prev = Object.getOwnPropertyDescriptor(performance, "now");
    Object.defineProperty(performance, "now", { configurable: true, value() {
      if (!clock.metered) clock.ms += 1 / 8192;
      return clock.ms + (clock.afterRead ? .000001 : 0);
    } });
    t.after(() => prev ? Object.defineProperty(performance, "now", prev) : delete performance.now);
    eq(P.FAR_LAVA_SCAN_STEP_BUDGET_MS, 8);
    async function check(label, fn) {
      const scenes = [], make = () => { const a = scene(t, clock); scenes.push(a); return a; };
      try { await fn(make(), make); }
      catch (e) { errors.push(label + " → " + e.message + " " + e.stack.split("\n").find(s => s.includes(import.meta.filename))); }
      finally { for (const a of scenes) { a.bot.emit("end"); a.clean(); } }
    }
    await run(check, n => t.mock.timers.tick(n));
    await flush();
    eq(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

function scene(t, clock) {
  const world = new Level(null, null).sync, slots = Array(46).fill(null), cells = new Map(), sources = [];
  const c = { origin: start.clone(), heading: 0 }, state = { memory: {}, _portalLavaCourse: c };
  const bot = new EventEmitter(), moves = [], logs = [], digs = [], entries = [], places = [], stops = [];
  const a = { bot, world, c, state, moves, logs, digs, places, stops, sources, clock, scans: 0 };
  function add(name, count = 1) {
    const def = registry.itemsByName[name], slot = slots.indexOf(null, 9);
    return slots[slot] = { name, count, slot, type: def.id, maxDurability: def.maxDurability, durabilityUsed: 0, used: 0 };
  }
  const iron = a.iron = add("iron_pickaxe"), stone = a.stone = add("stone_pickaxe");
  a.cobble = add("cobblestone", 64);
  function block(p, name, logged = false) {
    if (!name) return null;
    const def = registry.blocksByName[name], b = B.fromStateId(logged ? def.minStateId : def.defaultState, 0);
    b.position = p; b.skyLight = name === "air" ? 15 : 0;
    if (logged) eq(b.getProperties().waterlogged, true);
    return b;
  }
  const key = p => (p.x * 1024 + p.z) * 512 + p.y;
  a.put = (p, ...args) => { const b = block(p, ...args); cells.set(key(p), b); return b; };
  const air = block(start, "air");
  const cache = new Map();
  for (const event of ["blockUpdate", "chunkColumnUnload", "chunkColumnLoad"]) world.on(event, () => cache.clear());
  function read(pos) {
    if (pos.y >= 73) return air;
    const p = Number.isInteger(pos.x) && Number.isInteger(pos.y) && Number.isInteger(pos.z) ? pos : pos.floored();
    if (cells.has(key(p))) return cells.get(key(p));
    if (a.columns?.has(p.x >> 4) && (p.z >> 4) === 0) {
      if (!cache.has(key(p))) cache.set(key(p), world.getBlock(p));
      return cache.get(key(p));
    }
    const name = a.terrain?.(p) ?? (p.y <= 63 ? "stone" : "air");
    if (name === "air") return air;
    return a.put(p, name);
  }
  Object.assign(bot, { world, registry, health: 20, food: 20, entities: {}, players: {}, heldItem: iron,
    time: { timeOfDay: 6000 }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    entity: { position: start.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    blockAt: read, inventory: { slots, items: () => slots.filter(Boolean) },
    findBlocks({ matching, maxDistance, count }) {
      if (maxDistance === 80) a.scans++;
      return sources.filter(p => p.distanceTo(bot.entity.position) <= maxDistance && read(p) && matching(read(p))).slice(0, count);
    },
    pathfinder: { movements: { canDig: true }, setGoal(g) { if (g === null && a.pending) stops.push(a.pending.path.length); } },
    clearControlStates() {}, lookAt: async () => {}, equip: async it => { bot.heldItem = it; },
    dig: async b => {
      const tool = bot.heldItem;
      digs.push(tool?.name);
      if (tool) { tool.used++; tool.durabilityUsed++; }
      a.put(b.position, "air").skyLight = 0;
      if (a.losePick) { slots[stone.slot] = null; bot.heldItem = iron; }
    },
    placeBlock: async (ref, face) => {
      const p = ref.position.plus(face);
      places.push([p.x, p.y, p.z, read(p)?.name, bot.heldItem.name]);
      a.put(p, bot.heldItem.name); bot.heldItem.count--;
    }
  });
  const ctx = a.ctx = { bot, state, mcData: registry, log: s => { logs.push(s); a.onLog?.(s); },
    executeAction: async (_, cmd) => {
      if (cmd.type === "equip") { await bot.equip(slots.find(i => i?.name === cmd.item)); return success; }
      if (cmd.type === "dig" || cmd.type === "mine") { await bot.dig(read(vec(cmd))); return success; }
      if (cmd.type !== "goto") return refused;
      moves.push({ ...cmd, canDig: bot.pathfinder.movements.canDig, bearing: state._portalScout?.bearing,
        banned: { ...c.failed }, listeners: bot.listenerCount("path_update") });
      if (a.go) return a.go(cmd);
      const from = bot.entity.position.floored(), to = vec(cmd).floored(), delta = to.minus(from);
      const n = Math.max(1, Math.abs(delta.x), Math.abs(delta.z)), path = [];
      for (let i = 1; i <= n; i++) path.push(from.plus(delta.scaled(i / n)).rounded());
      bot.emit("path_update", { status: "success", path });
      if (!path.length) return refused;
      for (const p of path) {
        const [floor, feet, head] = [-1, 0, 1].map(y => read(p.offset(0, y, 0)));
        if ([floor, feet, head].some(wet)) entries.push(p);
        if (floor?.boundingBox !== "block" || [feet, head].some(b => !b || b.boundingBox === "block")) return refused;
        bot.entity.position = p;
      }
      bot.entity.position = vec(cmd);
      return success;
    } };
  a.clean = () => {
    eq([entries, iron.durabilityUsed, iron.used, bot.listenerCount("path_update")], [[], 0, 0, 0]);
    assert.ok(moves.every(m => m.canDig === false));
    assert.ok(moves.length - (a.before || 0) + (a.used || 0) <= 2);
  };
  a.beat = async (used = 0, action = () => P.seekLavaStep(bot, ctx, { gotoBudget: ctx.gotoBudget })) => {
    a.before = moves.length; a.used = used;
    ctx.gotoBudget = { count: used, max: 2 };
    const t0 = clock.ms, promise = action();
    let done = false;
    promise.then(() => done = true, () => done = true);
    for (let i = 0; i < 300 && !done; i++) { await flush(); if (!done) t.mock.timers.tick(50); }
    assert.ok(done, "virtual timeout");
    try { return await promise; } finally {
      a.clean();
      assert.ok(ctx.gotoBudget.count <= 2 && clock.ms - t0 <= 8);
    }
  };
  a.lock = () => { c.scoutPockets = [{ ...start, radius: 20, until: Date.now() + 180000 }]; };
  a.shore = () => P.shoreLakeWithin80(bot, state, bot.entity.position);
  a.far = () => {
    const before = clock.ms, b = P.farLavaBeacon(bot, state, bot.entity.position, ctx.log);
    assert.ok(clock.ms - before <= 8, "scan took " + (clock.ms - before) + " ms");
    return b;
  };
  return a;
}

function stair(a) {
  a.world.getBlock = a.bot.blockAt; // Raycast the same mutable stair that dig() reads.
  a.terrain = p => p.y <= 70 ? "stone" : "air";
  for (let h = 0; h <= 2; h++) a.put(start.offset(0, h, 0), "air").skyLight = h === 2 ? 15 : 0;
  Object.assign(a.state, { _portalAscentDir: 0, _portalAscentColumn: start.clone(),
    _portalAscentMemory: { planIndex: 2, ladderTop: start.clone(), ladderDir: 0 } });
}

describe("m2b33-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
suite("[QA-1] six loaded cells beyond first light and a stone-only ascent", async check => {
  for (const canopy of [false, true]) await check("dry canopy=" + canopy, a => {
    const seen = [], read = a.bot.blockAt;
    if (canopy) a.put(start.offset(0, 3, 0), "oak_leaves");
    a.bot.blockAt = p => { seen.push(p.y); return read(p); };
    eq(P.skyExit(a.bot, start), true);
    eq(seen.slice(-6), [67, 68, 69, 70, 71, 72]);
  });
  for (let i = 1; i <= 6; i++) await check("roof +" + i, a => {
    if (i > 1) a.put(start.offset(0, 3, 0), "oak_leaves");
    a.put(start.offset(0, i + 2, 0), "dirt");
    eq(P.skyExit(a.bot, start), false);
  });
  for (const name of ["water", "lava", null, "oak_slab", "oak_leaves", "direct flag"]) await check(String(name), a => {
    a.put(start.offset(0, 3, 0), "oak_leaves");
    const p = start.offset(0, 8, 0);
    if (name === "direct flag") a.put(p, "oak_leaves").waterlogged = true;
    else a.put(p, name, name?.startsWith("oak"));
    eq(P.skyExit(a.bot, start), false);
  });
  await check("wet canopy before first full light", a => {
    a.put(start.offset(0, 2, 0), "oak_leaves", true);
    eq(P.skyExit(a.bot, start), false);
  });
  await check("scouting below waterlogged leaves", async a => {
    stair(a);
    for (let h = 3; h <= 8; h++) a.put(start.offset(0, h, 0), h === 8 ? "oak_leaves" : "air", h === 8);
    await a.beat();
    eq([a.state._portalScout?.phase, a.state._portalAscentDir, a.moves[0]?.y], [undefined, 0, 65]);
  });
  await check("false 15 below stone", async a => {
    stair(a);
    eq(P.skyExit(a.bot, start), false);
    for (let i = 0; i < 4 && !P.skyExit(a.bot, a.bot.entity.position); i++) {
      const r = await a.beat();
      eq([r.reason, a.state._portalScout, a.state._portalAscentDir], ["surface-for-lava-cast", undefined, 0]);
    }
    assert.ok(a.digs.length && a.digs.every(n => n === "stone_pickaxe"));
    assert.ok(a.moves.length === 4 && a.moves.every((m, i) => m.x === i + 1.5 && m.y === 65 + i && m.z === 8.5));
    eq(P.skyExit(a.bot, a.bot.entity.position), true);
  });
});

// Each lake occupies one 8 m key. A buried lake has a reachable shore but no open sky.
function lake(a, cx = 3, mode = "open") {
  const col = new Column({ minY: -64, worldHeight: 384 }), points = [];
  (a.columns ??= new Set()).add(cx);
  for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
    const p = v(x, 63, z), lava = x >= 6 && x <= 10 && z >= 7 && z <= 9;
    col.setBlockStateId(p, registry.blocksByName[lava ? "lava" : "stone"].defaultState);
    if (lava) points.push(p.offset(cx * 16, 0, 0));
    if (mode === "buried" || (mode === "raw" && lava)) col.setBlockStateId(p.offset(0, 5, 0), registry.blocksByName.stone.defaultState);
    else for (const h of [1, 3]) col.setSkyLight(p.offset(0, h, 0), 15);
  }
  a.sources.push(...points);
  a.world.setColumn(cx, 0, col);
  return points;
}
function trapped(a, local = true) {
  lake(a, 3, local ? "buried" : "open");
  a.lock(); a.go = () => refused;
  const b = local ? a.shore() : a.far();
  assert.ok(b);
  if (local) { a.c.shoreHandoff = b.key; a.c.scoutNoPath = 2; }
  return b;
}
function chargeColumns(a, cost) {
  const get = a.world.getColumn.bind(a.world);
  a.clock.metered = true;
  a.world.getColumn = (...args) => { if (!a.columns?.has(args[0]) || args[1] !== 0) a.clock.ms += cost; return get(...args); };
  return () => { a.world.getColumn = get; a.clock.metered = false; };
}

suite("[QA-2] 24 empty beats, both waits, TTL, true displacement and per-bot progress", async (check, tick) => {
  for (const local of [true, false]) await check(local ? "shore" : "far", async (a, make) => {
    const b = trapped(a, local), { c, state: s } = a, other = make(), k = b.key.replace(/^shore:/, "");
    const peer = trapped(other, local);
    let atBan, longest = 0, streak = 0;
    a.onLog = line => {
      if (/banned after 3 empty/.test(line)) atBan = [c.beaconWater, s._portalShoreLake, s._portalLavaBeacon, c.shoreHandoff, c.scoutNoPath];
    };
    for (let i = 0; i < 24; i++) {
      a.bot.entity.position = start.offset((i % 3) * .25, 0, 0);
      if (local) { s._portalShoreLake = null; c.scoutNoPath = 2; }
      else { s._portalLavaBeacon = null; s._portalLavaScan = null; }
      const r = await a.beat();
      streak = r.expectedWait ? streak + 1 : 0; longest = Math.max(longest, streak);
      if (i < 2) {
        eq([r.expectedWait, c.beaconEmpty[b.key].n, a.moves.length], [true, i + 1, 0]);
        eq(other.c.beaconEmpty, undefined);
      } else if (i === 2) {
        eq(atBan, [null, null, null, null, 0]);
        const end = Date.now() + 90000;
        eq([s._portalLavaBeaconBans[k], s._portalLavaBeaconBans["shore:" + k], s._portalShoreBans[b.x + "," + b.z]], [end, end, end]);
        assert.ok(a.moves.length && s._portalScout.phase === "failed");
        eq((await other.beat()).expectedWait, true);
        eq([peer.key, other.c.beaconEmpty[b.key].n, other.state._portalLavaBeaconBans], [b.key, 1, undefined]);
        assert.notEqual(c.beaconEmpty, other.c.beaconEmpty);
      }
      if (i >= 2) {
        assert.ok(c.beaconEmpty[b.key]?.held && !r.expectedWait, "returned on beat " + (i + 1));
        eq([s._portalLavaBeacon, s._portalShoreLake], [null, null]);
      }
      tick(5500);
    }
    eq(longest, 2);
    eq(c.beaconEmpty[b.key].n, 3, "held key selected and banned again without moving 4 m");
    a.bot.entity.position = start.offset(4, 0, 0);
    s._portalLavaScan = null;
    eq((local ? a.shore() : a.far())?.key, b.key);
    eq(c.beaconEmpty[b.key], undefined);
  });
  for (const dx of [3.75, -4]) await check("fractional anchor dx=" + dx, async a => {
    a.bot.entity.position = start.offset(.375, 0, 0);
    const b = trapped(a);
    for (let i = 0; i < 3; i++) await a.beat();
    eq(a.c.beaconEmpty[b.key]?.held, true);
    tick(90001);
    a.bot.entity.position = a.bot.entity.position.offset(dx, 0, 0);
    eq(a.shore()?.key, Math.abs(dx) >= 4 ? b.key : undefined);
  });
  await check("same lake changes from shore to surface", async a => {
    const b = trapped(a);
    for (let i = 0; i < 2; i++) eq((await a.beat()).expectedWait, true);
    lake(a); a.state._portalLavaScan = null;
    eq(a.far()?.key, b.key.slice(6));
    eq((await a.beat()).expectedWait === true, false);
    assert.ok(a.state._portalLavaBeaconBans[b.key] > Date.now());
  });
  for (const refresh of [false, true]) await check("3 refusals, refresh=" + refresh, async a => {
    const b = trapped(a);
    a.c.scoutPockets = [];
    await a.beat();
    eq([a.moves.length, b.fails], [2, 2]);
    if (refresh) tick(60001);
    await a.beat(1);
    eq([a.moves.length, a.logs.filter(l => l.includes("far beacon " + b.key + " hop=")).length], [3, 3]);
    const bans = a.state._portalLavaBeaconBans, end = Date.now() + 90000;
    eq([bans?.[b.key], bans?.[b.key.slice(6)]], [end, end]);
  });
  await check("combat, then real progress", async a => {
    const b = trapped(a, false);
    await a.beat();
    a.bot._lastHurtAt = Date.now();
    eq((await a.beat()).reason, "seek-lava-pool-defense");
    eq(a.c.beaconEmpty[b.key].n, 1);
    tick(6000); a.c.scoutPockets = []; a.go = null;
    await a.beat();
    assert.ok(a.bot.entity.position.x >= 2);
    eq(a.c.beaconEmpty[b.key], undefined);
  });
  await check("incomplete surface scan with active beacon", async a => {
    const b = trapped(a, false);
    tick(20000);
    const stop = chargeColumns(a, 1), begin = a.clock.ms;
    try { await a.beat(); } finally { stop(); }
    eq(a.clock.ms - begin, 8);
    eq(a.state._portalLavaScan.at, 0);
    eq(a.c.beaconEmpty[b.key]?.n ?? 0, 0);
  });
});

suite("[QA-3] pre-sort filters, live revisions, unloaded columns and 8 ms cuts", async (check, tick) => {
  for (const local of [true, false]) for (const mode of ["key", "alias", "point", "pool", "hold"]) {
    await check((local ? "shore " : "surface ") + mode, a => {
      lake(a, 1); lake(a);
      const s = a.state, choose = local ? a.shore : a.far, b = choose(), until = Date.now() + 90000;
      eq(b?.key, local ? "shore:3,1" : "3,1");
      if (mode === "hold") a.c.beaconEmpty = { [local ? "3,1" : "shore:3,1"]: { ...start, n: 3, held: true } };
      else if (mode === "pool") s._portalPoolBans = { "3,1": until };
      else if (mode === "point") s._portalShoreBans = { [b.x + "," + b.z]: until };
      else s._portalLavaBeaconBans = { [mode === "key" ? "3,1" : "shore:3,1"]: until };
      tick(20000);
      const sort = Array.prototype.sort, batches = [];
      Array.prototype.sort = function (...args) {
        if (this[0]?.key && Number.isFinite(this[0].x) && this[0].count) batches.push(this.map(t => t.key));
        return sort.apply(this, args);
      };
      let out;
      try { out = choose(); } finally { Array.prototype.sort = sort; }
      const second = local ? "shore:7,1" : "7,1";
      eq([out?.key, a.scans, batches], [second, local ? 2 : 0, [[second]]]);
    });
  }
  for (const local of [true, false]) for (const unload of [true, false]) await check("local=" + local + " unload=" + unload, a => {
    const points = lake(a, 1);
    lake(a);
    const choose = local ? a.shore : a.far;
    if (local) assert.ok(a.far()); // Install real blockUpdate and chunkColumnUnload listeners.
    const b = choose();
    eq(b?.key, local ? "shore:3,1" : "3,1");
    if (unload) a.world.unloadColumn(1, 0);
    else for (const p of points) a.world.setBlockStateId(p, registry.blocksByName.stone.defaultState);
    eq(a.bot.blockAt(points[0])?.name, unload ? undefined : "stone");
    eq(choose()?.key, local ? "shore:7,1" : "7,1");
  });
  for (const mode of ["raw", "open"]) await check("post-TTL via " + mode, a => {
    lake(a, 3, mode);
    const b = a.far();
    eq([b?.key, !!b?.raw], ["7,1", mode === "raw"]);
    a.state._portalLavaBeaconBans = { [b.key]: Date.now() + 90000 };
    a.c.beaconEmpty = { [b.key]: { ...start, n: 3, held: true } };
    tick(90001);
    const out = a.far();
    eq([out?.key, a.state._portalLavaBeacon?.key], [undefined, undefined]);
  });
  for (const change of ["unload", "revision", "ban"]) await check("resume " + change, a => {
    const points = lake(a, 3, "raw"), s = a.state, read = a.bot.blockAt;
    let reads = 0;
    a.clock.metered = true; // Charge the twelfth read the rest of the slice, then observe expiry.
    a.bot.blockAt = p => { if (++reads === 12) { a.clock.ms += 8; a.clock.afterRead = true; } return read(p); };
    try { eq(a.far(), null); } finally { a.clock.metered = false; a.clock.afterRead = false; a.bot.blockAt = read; }
    eq([s._portalLavaRawPending, reads], [true, 12]);
    if (change === "ban") s._portalLavaBeaconBans = { "shore:7,1": Date.now() + 90000 };
    else if (change === "unload") a.world.unloadColumn(3, 0);
    else for (const p of points) a.world.setBlockStateId(p, registry.blocksByName.stone.defaultState);
    eq(a.far(), null);
    eq(s._portalLavaBeacon, null);
  });
  await check("last slice has only 1 ms left", a => {
    lake(a);
    const stop = chargeColumns(a, .5);
    try { eq(a.far(), null); } finally { stop(); }
    eq(a.state._portalLavaScan.at, 0);
    eq(a.far()?.key, "7,1");
  });
});

suite("[QA-4] Bug2 retries the opposite bank, bridges 1/20/28 and refuses 29", async check => {
  await check("locked left", async a => {
    a.terrain = p => p.y > 63 ? "air" : p.z >= 11 && p.y === 63 ? "water" : "stone";
    lake(a, 3, "buried");
    const b = a.shore();
    a.c.shoreHandoff = b.key;
    a.c.beaconWater = { key: b.key, locked: true, side: 1 };
    eq((await a.beat()).expectedWait, true);
    eq([a.moves.length, a.c.beaconWater.stuck], [0, 1]);
    await a.beat();
    eq([a.moves.length, a.c.beaconWater.side, a.state._portalLavaBeaconBans], [1, -1, undefined]);
    assert.ok(a.bot.entity.position.z < start.z && a.places.length === 0);
    eq(a.c.beaconEmpty[b.key], undefined);
  });
  for (const [width, count] of [[1, 32], [20, 32], [28, 64], [29, 64], [20, 31]]) await check(width + "/" + count, async a => {
    a.terrain = p => p.y > 63 ? "air" : p.y === 63 && p.x >= 1 && p.x <= width ? "water" : "stone";
    a.cobble.count = count;
    lake(a); a.lock();
    const b = a.far();
    a.c.shoreHandoff = b.key;
    a.c.beaconEmpty = { [b.key]: { ...start, n: 2, held: false } };
    if (width > 28 || count < 32) {
      await a.beat();
      eq([a.moves.length, a.places.length, a.cobble.count], [0, 0, count]);
      assert.match(a.logs.join("\n"), width > 28 ? /no-narrow-strip/ : /cobble-short/);
      return;
    }
    for (let i = 0; i < width && a.places.length < width; i++) {
      const n = a.places.length;
      await a.beat();
      assert.ok(a.places.length > n);
      eq([a.bot.entity.position.x, a.moves.length, a.c.beaconEmpty[b.key]], [a.places.length, a.places.length, undefined]);
    }
    eq(a.places, Array.from({ length: width }, (_, i) => [i + 1, 63, 8, "water", "cobblestone"]));
    eq([a.cobble.count, a.state._portalLavaBeaconBans], [count - width, undefined]);
  });
});

function audit() {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const base = "08bb804", author = "cf4de55", src = "agent/src/", turbo = src + "stages/nether/economy-turbo.js";
  const diff = (flags, ...paths) => git("diff", ...flags, base, author, "--", ...paths);
  const expected = "95\t42\t" + src + "stages/overworld/portal.js\n";
  eq(diff(["--numstat"], src), expected);
  eq(diff(["--numstat"]), expected);
  const [plus, minus] = expected.split("\t").map(Number);
  eq(plus - minus, 53); assert.ok(plus - minus <= 60);
  eq(diff([], "agent/test/", turbo, src + "stages/nether/equipment.js", src + "stages/overworld/shoreline.js",
    src + "stages/overworld/lava-mold.js"), "");
  for (const rev of [base, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "");
  const rows = diff(["-U0"], src).split("\n"), added = rows.filter(l => /^\+(?!\+\+)/.test(l));
  eq([added.length, rows.filter(l => /^-(?!--)/.test(l)).length], [95, 42]);
  eq(added.filter(l => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
  eq(diff(["--check"]), "");
  const self = readFileSync(import.meta.filename, "utf8");
  assert.ok(self.split("\n").length - 1 <= 550 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
  assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
}

suite("[QA-5] outer target, shared budget, synchronous path rejection, missing pick and immutable diff", async check => {
  await check("pinned audit", audit);
  for (const spent of [0, 1]) await check("R20 with " + spent + " spent", async a => {
    const b = trapped(a, false);
    for (let i = 0; i < 2; i++) eq((await a.beat()).expectedWait, true);
    const target = P.nextScoutTarget(a.bot, structuredClone(a.state));
    assert.ok(start.distanceTo(target) > 20);
    const bad = [start.offset(1, 0, 1)];
    a.go = () => {
      if (a.moves.length === spent + 1) {
        a.put(start.offset(0, -1, 1), "water");
        a.pending = { status: "partial", path: bad };
        a.bot.emit("path_update", a.pending);
        a.pending = null;
      }
      return refused;
    };
    await a.beat(0, async () => {
      const gotoBudget = a.ctx.gotoBudget;
      if (spent) {
        gotoBudget.count++;
        await P.scoutGoto(a.bot, a.ctx, start.offset(1, 0, 0));
      }
      return P.seekLavaStep(a.bot, a.ctx, { gotoBudget });
    });
    eq([a.moves.length, a.ctx.gotoBudget.count, bad.length, a.stops, a.state._portalScoutDepth], [2, 2, 0, [0], 0]);
    assert.ok(a.state._portalLavaBeaconBans[b.key] > Date.now());
    const first = a.moves[spent];
    eq(first.bearing, target.bearing);
    assert.ok(vec(first).distanceTo(target) < start.distanceTo(target) && start.distanceTo(first) <= 20);
    if (spent) await a.beat();
    const next = a.moves[spent + 1];
    assert.ok(next.banned["b:" + first.bearing] > Date.now() && next.bearing !== first.bearing);
    assert.ok(a.moves.every(m => m.listeners === 1));
  });
  for (const [dx, dz] of [[0, 0], [1, 1], [1, 0], [0, 1]]) for (const y of [-1, 0, 1]) {
    for (const name of ["water", "lava", null, "oak_slab"]) {
      await check([dx, y, dz, name ?? "null"].join("/"), a => rejectPath(a, () => {
        a.put(start.offset(dx, y, dz), name, name === "oak_slab");
        return [start.offset(1, 0, 1)];
      }, y === 0 ? "success" : "partial"));
    }
  }
  for (const kind of ["toBreak", "toPlace", "jump", "flag", "second diagonal", "two replans"]) {
    await check(kind, a => rejectPath(a, () => {
      const p = start.offset(1, 0, 0);
      if (kind === "jump") return [start.offset(2, 0, 0)];
      if (kind.startsWith("to")) p[kind] = [p.clone()];
      if (kind === "flag") a.put(p.offset(0, -1, 0), "stone").waterlogged = true;
      if (kind === "second diagonal") {
        a.put(start.offset(2, 1, 0), "water");
        return [p, start.offset(2, 0, 1)];
      }
      if (kind === "two replans") a.put(p.offset(0, -1, 0), "lava");
      return [p];
    }, "partial", kind === "two replans" ? 2 : 1));
  }
  for (const mode of ["timeout", "exception", "refused"]) await check(mode, async a => {
    a.go = () => mode === "timeout" ? new Promise(() => {}) : refused;
    if (mode === "exception") Object.assign(a.ctx, { token: {}, control: { exec() { throw Error("aborted"); } } });
    const run = () => a.beat(0, () => P.scoutGoto(a.bot, a.ctx, { ...start, timeoutMs: 1000 }));
    if (mode === "exception") await assert.rejects(run, /aborted/);
    else if (mode === "timeout") eq((await run()).reason, "pathfinder_timeout");
    else eq(await run(), refused);
    eq(a.bot.listenerCount("path_update"), 0);
  });
  await check("last stone pick disappears mid-stair", async a => {
    stair(a); a.losePick = true;
    await a.beat();
    eq(a.digs, ["stone_pickaxe"]);
    assert.ok(!a.bot.inventory.items().includes(a.stone));
  });
});

async function rejectPath(a, build, status, repeat = 1) {
  const lengths = [];
  a.go = () => {
    const prefix = [start.offset(-1, 0, 0)];
    a.bot.emit("path_update", { status: "partial", path: prefix });
    lengths.push(prefix.length);
    for (let i = 0; i < repeat; i++) {
      a.pending = { path: build(), status };
      a.bot.emit("path_update", a.pending);
      lengths.push(a.pending.path.length);
      a.pending = null;
    }
    return success;
  };
  const r = await a.beat(0, () => P.scoutGoto(a.bot, a.ctx, start.offset(2, 0, 1)));
  eq([lengths, a.stops, r.reason, a.moves[0].listeners], [[1, ...Array(repeat).fill(0)], Array(repeat).fill(0), "unsafe-route", 1]);
} });
