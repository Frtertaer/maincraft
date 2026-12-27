// #20B. Drive public stages with real 1.21.1 columns, virtual clocks and recorded actions.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import registryFactory from "prismarine-registry";
import chunkFactory from "prismarine-chunk";
import worldFactory from "prismarine-world";
import { Vec3 } from "vec3";
import { collectSnapshot } from "../src/planner/snapshot.js";
import { UtilityGoalPlanner } from "../src/planner/goal-planner.js";
import { waiting } from "../src/planner/stage.js";
import * as E from "../src/stages/nether/equipment.js";
import { createOverworldPortalStage, farLavaBeacon, lavaScanDiagnostics, nextScoutTarget } from "../src/stages/overworld/portal.js";
import { createMoldState, findAccessibleLavaPools, moldPortalInsideFrame, MOLD_INTERIOR_UV, MOLD_RING_UV } from "../src/stages/overworld/lava-mold.js";

const registry = registryFactory("1.21.1"), blocks = registry.blocksByName;
const World = worldFactory(registry), Chunk = chunkFactory(registry);
const T = 1800000000000, v = (x, y, z) => new Vec3(x, y, z), key = p => [p.x, p.y, p.z].join(",");
const warnings = [], watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };

// Keep testing independent variants on failure, including in the shared-process run.
function suite(body) {
  return async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: T });
    const errors = [];
    async function check(label, run) {
      try { await run(); } catch (e) { errors.push(label + " → " + e.message + " " + e.stack.split("\n").find(s => s.includes(import.meta.filename))); }
    }
    async function settle(p) {
      let done = false;
      p.finally(() => { done = true; }).catch(() => {});
      for (let i = 0; i < 500 && !done; i++) { await flush(); if (!done) t.mock.timers.tick(50); }
      assert.ok(done, "virtual stage exceeded 25 seconds");
      return p;
    }
    await body(check, settle, t);
    await flush();
    assert.deepEqual(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  };
}

function scene() {
  const world = new World(null, null).sync, slots = Array(46).fill(null), placed = new Map();
  const state = { memory: {} }, actions = [], logs = [], digs = [];
  function column(cx, cz, flat = true) {
    const c = new Chunk({ minY: -64, worldHeight: 384 });
    if (flat) for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      c.setBlockStateId(v(x, 63, z), blocks.stone.defaultState);
      c.setSkyLight(v(x, 66, z), 15);
    }
    world.setColumn(cx, cz, c);
    return c;
  }
  function put(p, name, id = blocks[name].defaultState) {
    if (!world.getColumnAt(p)) column(p.x >> 4, p.z >> 4, false);
    world.setBlockStateId(p, id);
    placed.set(key(p), p);
  }
  function add(name, count = 1, slot = slots.indexOf(null, 9)) {
    const def = registry.itemsByName[name];
    return slots[slot] = { name, count, slot, type: def.id, maxDurability: def.maxDurability, durabilityUsed: 0, metadata: 0 };
  }
  const bot = Object.assign(new EventEmitter(), {
    world, registry, players: {}, entities: {}, health: 20, food: 20, oxygenLevel: 20, time: { timeOfDay: 6000 },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    entity: { position: v(0, 64, 0), velocity: v(0, 0, 0), height: 1.8, onGround: true, effects: {}, isValid: true },
    inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
    pathfinder: { movements: { canDig: true }, setGoal() {} },
    blockAt: p => world.getBlock(p.floored()),
    findBlocks: ({ matching, maxDistance = 16, count = 1, point = bot.entity.position }) =>
      [...placed.values()].filter(p => p.distanceTo(point) <= maxDistance).filter(p => {
        const b = bot.blockAt(p);
        return b && (typeof matching === "function" ? matching(b) : [matching].flat().includes(b.type));
      }).sort((a, b) => a.distanceTo(point) - b.distanceTo(point)).slice(0, count),
    findBlock: opts => bot.findBlocks(opts).map(bot.blockAt)[0] || null,
    equip: async it => { bot.heldItem = it; }, lookAt: async () => {}, canDigBlock: () => true,
    dig: async b => { digs.push([key(b.position), bot.heldItem.name]); bot.heldItem.durabilityUsed++; put(b.position, "air"); },
  });
  const a = { bot, state, world, slots, actions, digs, logs, put, column, add };
  a.ctx = () => ({ bot, state, mcData: registry, log: s => logs.push(s), gotoBudget: { count: 0, max: 2 },
    snapshot: { ...collectSnapshot(bot, state, { mcData: registry }), _onSurface: E.isOnOpenSurface(bot) },
    executeAction: async (_, cmd) => {
      actions.push({ ...cmd, canDig: bot.pathfinder.movements.canDig, lock: bot._toolLock });
      if (cmd.type === "equip") bot.heldItem = slots.find(i => i?.name === cmd.item);
      else if (cmd.type === "goto") {
        if (a.walk) return a.walk(cmd);
        bot.entity.position = v(cmd.x, cmd.y, cmd.z).offset(.5, 0, .5);
      } else return a.act?.(cmd) || { ok: false };
      return { ok: true };
    } });
  a.moves = () => actions.filter(c => c.type === "goto");
  return a;
}

const dirs = [[0, -1], [1, 0], [0, 1], [-1, 0]];
async function bypass(settle, setup, y = 42, descending = true) {
  const a = scene(), { bot, state, put } = a, reads = new Set();
  const m = state.memory.ironTunnel = { descending, lastDirIndex: 1 }; state._forceTunnelRelocate = true;
  bot.entity.position = v(.5, y, -1.5);
  a.iron = bot.heldItem = a.add("iron_pickaxe");
  a.stone = a.add("stone_pickaxe");
  for (const [x, z] of [[-1, -1], [-1, -2], [-2, -1], [1, -1], [-1, 1]]) a.column(x, z, false);
  for (const [dx, dz] of dirs) for (let i = 1; i <= 28; i++)
    for (let h = -1; h <= 2; h++) put(v(dx * i, y - i + h, dz * i), "stone");
  // A pre-cut two-cell bypass. The starting shaft is impassable.
  for (let z = -2; z <= 0; z++) for (let h = -1; h <= 1; h++) put(v(0, y + h, z), h < 0 ? "stone" : "air");
  put(v(0, y - 5, -2), "bedrock");
  if (y <= 26) for (const [dx, dz] of dirs) for (const h of [-1, 2]) put(v(dx, y + h, dz - 2), "bedrock");
  setup?.(a);
  const read = bot.blockAt;
  bot.blockAt = p => { if (bot.entity.position.z === .5) reads.add(key(p)); return read(p); };
  const out = await settle(E.ironTunnelBandStep(bot, a.ctx()));
  assert.match(out.message, /dry bypass S \+2m/);
  assert.deepEqual(a.moves().map(c => [c.z, c.canDig, c.allowWet]), [[-1, false, false], [0, false, false]]);
  assert.deepEqual(a.digs, []);
  // No lateral probe reads the floor one below a projected foot.
  a.depths = dirs.map(([x, z]) => Array.from({ length: 28 }, (_, i) => i + 1)
    .filter(i => reads.has(key(v(x * i, y - i - 1, z * i)))).at(-1) || 0);
  a.dir = "NESW"[m.dirIndex];
  return a;
}

describe("m2b28-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
test("[QA-1] post-bypass ladder, live hazards, aquifers and reserved pick", suite(async (check, settle) => {
  for (const west of [null, "gold_ore", "diamond_ore"]) await check("20B west " + west, async () => {
    const a = await bypass(settle, a => {
      a.put(v(0, 37, -5), "water"); a.put(v(1, 44, 0), "gravel");
      if (west) a.put(v(-8, 34, 0), west);
      else { const read = a.bot.blockAt; a.bot.blockAt = p => key(p) === "-8,34,0" ? null : read(p); }
    });
    assert.equal(a.dir, "S");
    assert.deepEqual(a.depths, [4, 1, 26, west ? 8 : 7]);
    a.put(v(0, 44, 1), "water");
    const result = await settle(E.digTunnelTarget(a.bot, a.ctx(), v(0, 41, 1), { from: v(0, 42, 0), vertical: -1 }));
    assert.deepEqual([result.reason, a.digs, a.iron.durabilityUsed], ["water", [], 0]);
  });
  for (const [y, down, n] of [[48, true, 26], [42, true, 26], [26, true, 10], [16, true, 0], [15, true, 0], [21, false, 0]])
    await check("tie/cap " + y, async () => {
      const a = await bypass(settle, null, y, down);
      assert.deepEqual([a.dir, ...a.depths], y === 26 ? ["E", 1, n, n, n] : [n ? "N" : "W", n, n, n, n]);
    });
  for (const kind of ["lava", "flowing_water", "oak_slab", "sand", "gravel", "gold_ore", "diamond_ore", "zone", "legacy", "expired"])
    await check(kind, async () => {
      const a = await bypass(settle, a => {
        const p = v(0, 36, -6);
        if (["zone", "legacy", "expired"].includes(kind)) {
          const owner = kind === "legacy" ? a.state.memory : a.state.memory.ironTunnel;
          // A ban arrives during the final move, before the ranking starts.
          a.walk = c => {
            a.bot.entity.position = v(.5, 42, c.z + .5);
            if (!c.z) owner._aquiferEscalate = { center: p.offset(0, 0, -16), radius: 16, escapeY: 46, escalatedAt: T - 1,
              until: T + (kind === "expired" ? 0 : 300000), oldCells: { [key(p)]: 1 } };
            return { ok: true };
          };
        } else if (kind === "flowing_water") {
          a.put(p, "water", blocks.water.minStateId + 4);
          const read = a.bot.blockAt;
          a.bot.blockAt = q => key(q) === key(p) ? { ...read(q), name: kind } : read(q);
        } else if (kind === "oak_slab") {
          a.put(p, kind, blocks[kind].minStateId);
          assert.equal(a.bot.blockAt(p).getProperties().waterlogged, true);
        } else a.put(/sand|gravel/.test(kind) ? p.offset(0, 3, 0) : p, kind);
      });
      assert.equal(a.dir, kind === "expired" ? "N" : "E");
      if (kind !== "expired") assert.ok(a.depths[0] <= 6);
    });
  for (const name of ["stone", "diamond_ore", "gold_ore"]) for (const broken of [false, true])
    await check(name + " broken=" + broken, async () => {
      const a = await bypass(settle);
      if (broken) a.stone.durabilityUsed = 131;
      const p = v(1, 43, 0);
      a.put(p, name);
      const r = await settle(E.digTunnelTarget(a.bot, a.ctx(), v(1, 41, 0), { vertical: -1, from: v(0, 42, 0) }));
      assert.equal(a.iron.durabilityUsed, 0);
      assert.ok(a.digs.every(([, tool]) => tool === "stone_pickaxe"));
      if (broken || name !== "stone") assert.deepEqual([r.ok, a.digs], [false, []]);
      else assert.ok(a.digs.length > 0);
    });
}));

function lake(a, cx = 4, n = 15, width = 5, z = 7) {
  const c = a.world.getColumn(cx, 0) || a.column(cx, 0);
  return Array.from({ length: n }, (_, i) => {
    const p = v(cx * 16 + 5 + i % width, 63, z + Math.floor(i / width));
    a.put(p, "lava"); a.put(p.offset(0, 5, 0), "stone");
    c.setSkyLight(v(p.x & 15, 66, p.z), 0);
    return p;
  });
}
function beacon(a, state = a.state, pos = a.bot.entity.position) {
  return farLavaBeacon(a.bot, state, pos, s => a.logs.push(s));
}
const rawLogs = a => a.logs.filter(s => s.includes("beacon raw chunk="));
function pools(a) { return findAccessibleLavaPools(a.bot, { maxDistance: 112, minSources: 1 }); }

test("[QA-2] capped raw sources, live shore, revisions, isolation and hard 8 ms budget", suite(async (check, settle, t) => {
  let ms = 0, expire = null;
  t.mock.method(performance, "now", () => ms + (expire?._portalLavaScan?.at ? 9 : 0));
  // Observe the actual per-bot scan at allocation. Forward every write unchanged and restore synchronously.
  function scan(a, defer = false) {
    const set = WeakMap.prototype.set;
    const spy = t.mock.method(WeakMap.prototype, "set", function (k, value) {
      if (k === a.bot && value?.rawByChunk) a.scan = value;
      return set.call(this, k, value);
    });
    let b;
    try {
      if (defer) expire = a.state;
      for (let i = 0; i < 12 && !a.state._portalLavaScan?.at; i++) b = beacon(a);
    } finally { spy.mock.restore(); expire = null; }
    const d = lavaScanDiagnostics(a.bot);
    assert.deepEqual([d.phase, d.count, d.big], ["done", 0, 0]);
    if (defer) assert.deepEqual([b, a.state._portalLavaRawPending, rawLogs(a).length], [null, true, 0]);
    return b;
  }
  for (const n of [10, 15]) await check("covered " + n, () => {
    const a = scene(), ps = lake(a, 4, n);
    for (let i = 1; i <= 8; i++) {
      const p = v(68 + i, 63, 2);
      a.put(p, "lava", blocks.lava.minStateId + i);
      assert.ok(a.bot.blockAt(p).metadata > 0 && +a.bot.blockAt(p).getProperties().level > 0);
    }
    const b = scan(a);
    assert.deepEqual([b?.raw, b?.shoreOnly, b?.accessible], [true, true, n]);
    assert.match(rawLogs(a)[0], new RegExp("chunk=4,0 raw=" + n + " open=0 verified=" + n + " accessible=" + n + "$"));
    assert.deepEqual(new Set(b.sources.join(",").match(/(?:-?\d+,){2}-?\d+/g)), new Set(ps.map(key)));
    a.bot.emit("end");
    assert.equal(a.world.listenerCount("blockUpdate"), 0);
  });
  for (let n = 1; n <= 9; n++) await check("accessible " + n, () => {
    const a = scene(); lake(a, 4, n, 3);
    if (n === 9) for (const p of lake(a, 4, 5, 5, 11))
      for (const h of [1, 2, 3]) a.put(p.offset(0, h, 0), "stone");
    if (n === 9) for (let x = 68; x <= 74; x++) for (let y = 64; y <= 66; y++) a.put(v(x, y, 10), "stone");
    const best = pools(a)[0];
    assert.deepEqual([best.count, best.accessible], [n === 9 ? 14 : n, n]);
    assert.equal(scan(a), null);
  });
  for (const z of [10, 11]) await check("9 + five capped sources z=" + z, () => {
    const a = scene(); lake(a, 4, 9, 3);
    // At z=11 the stone floor also seals all four lateral faces of the group.
    for (const p of lake(a, 4, 5, 5, z))
      for (const h of [-1, 1, 2, 3]) a.put(p.offset(0, h, 0), "stone");
    const best = pools(a)[0], b = scan(a);
    assert.deepEqual([best.count, best.accessible, b?.accessible ?? null], [14, 9, null]);
  });
  await check("separate groups", () => {
    const a = scene(); lake(a, 4, 5, 5, 2); lake(a, 4, 5, 5, 13);
    assert.equal(scan(a), null);
  });
  await check("deadline during sky walk must not duplicate a raw point", () => {
    const a = scene(), ps = lake(a), c = a.world.getColumn(4, 0), light = c.getSkyLight.bind(c);
    for (const p of ps) c.setSkyLight(v(p.x & 15, 64, p.z), 7);
    let visits = 0;
    c.getSkyLight = p => { if (p.y === 64 && ++visits === 13) ms += 9; return light(p); };
    const b = scan(a);
    assert.ok(visits >= 13 && b?.accessible === 15);
    assert.equal([...a.scan.rawByChunk.values()][0].length / 4, ps.length);
  });
  await check("79 sources, distant 64 first", () => {
    const a = scene(), c = a.column(4, 0), far = [];
    c.setSkyLight(v(0, 47, 0), 15);
    for (let i = 0; i < 64; i++) {
      const p = v(72 + i % 8, 40, 1 + (i >> 3));
      far.push(p); a.put(p, "lava"); a.put(p.offset(0, 1, 0), "stone");
    }
    const near = lake(a), b = scan(a), raw = [...a.scan.rawByChunk.values()][0];
    const dist = p => p.distanceSquared(a.bot.entity.position), sort = (x, y) => x - y;
    assert.deepEqual(raw.filter((_, i) => i % 4 === 3).sort(sort), [...far, ...near].map(dist).sort(sort).slice(0, 64));
    assert.match(rawLogs(a)[0], /raw=64 open=0 verified=64 /);
    assert.ok(b?.shoreOnly && b.accessible >= 10 && b.y === 63 && b.sources.length <= 192);
    a.world.unloadColumn(4, 0);
    assert.equal(beacon(a), null);
    assert.equal(a.scan.rawByChunk.size, 0, "reset");
  });
  for (const mode of ["stone", "air", "flow", "unload", "revision", "cave", "pool", "shore", "beacon", "shore:key"])
    await check("pending " + mode, () => {
      const a = scene(), ps = lake(a);
      scan(a, true);
      const ban = { pool: "_portalPoolBans", shore: "_portalShoreBans", beacon: "_portalLavaBeaconBans", "shore:key": "_portalLavaBeaconBans" }[mode];
      if (ban) a.state[ban] = { [mode === "shore" ? "71,8" : mode === "shore:key" ? "shore:9,1" : "9,1"]: T + 60000 };
      else if (mode === "unload") a.world.unloadColumn(4, 0);
      else if (mode === "revision") a.world.emit("chunkColumnLoad", v(64, 0, 0));
      else if (mode === "cave") {
        for (let x = 64; x < 80; x++) for (let z = 0; z < 16; z++) a.put(v(x, 66, z), "stone");
      } else for (const p of ps) mode === "flow" ? a.put(p, "lava", blocks.lava.minStateId + 1) : a.put(p, mode);
      assert.equal(beacon(a)?.key ?? null, null);
      if (mode === "unload") assert.equal(a.scan.rawByChunk.size, 0, "unloaded raw data retained");
    });
  for (const replacement of ["stone", "air", null, "flow"]) await check("live blockAt " + replacement, () => {
    const a = scene(), ps = new Set(lake(a).map(key)), read = a.bot.blockAt;
    scan(a, true);
    // Chunk section still contains the original ids. Only the live block API reports the change.
    a.bot.blockAt = p => !ps.has(key(p)) ? read(p) : replacement === null ? null :
      replacement === "flow" ? { name: "lava", metadata: 4, getProperties: () => ({ level: 4 }) } : { name: replacement };
    assert.equal(beacon(a)?.key ?? null, null);
  });
  await check("active shore ban", () => {
    const a = scene(); lake(a); const b = scan(a);
    a.state._portalShoreBans = { [b.x + "," + b.z]: T + 60000 };
    assert.equal(beacon(a)?.key ?? null, null);
  });
  await check("active beacon loses six sources on revision", () => {
    const a = scene(), ps = lake(a, 4, 15, 3), c = a.world.getColumn(4, 0);
    assert.equal(scan(a).accessible, 15);
    for (const p of ps.slice(9)) a.put(p, "stone");
    for (const p of ps.slice(0, 9)) {
      a.put(p.offset(0, 5, 0), "air");
      c.setSkyLight(v(p.x & 15, 64, p.z), 15);
    }
    assert.equal(pools(a)[0].accessible, 9);
    assert.equal(beacon(a)?.accessible ?? null, null);
  });
  await check("two states overlapping on one bot", () => {
    const a = scene(), other = {};
    lake(a); scan(a, true);
    lake(a, -5);
    assert.ok(beacon(a, other, v(-36, 64, 0))?.x < 0);
    assert.equal(beacon(a)?.key, "9,1");
  });
  await check("independent worlds", () => {
    const a = scene(), b = scene();
    lake(a); scan(a, true);
    assert.equal(scan(b), null);
    assert.notEqual(a.scan.rawByChunk, b.scan.rawByChunk);
    assert.equal(beacon(a)?.accessible, 15);
  });
  await check("budget exhausted inside first pool", () => {
    const a = scene(), read = a.bot.blockAt;
    for (const cx of [2, 3, 4, 5]) lake(a, cx, 10);
    a.state._portalPoolBans = { "5,1": T + 60000, "9,1": T + 60000, "11,1": T + 60000 };
    scan(a, true);
    let calls = 0;
    a.bot.blockAt = p => { if (++calls === 64) ms += 9; return read(p); };
    const b = beacon(a);
    assert.ok(calls >= 64);
    assert.ok(rawLogs(a).length <= 1, "chunks processed in one expired tick: " + rawLogs(a).length);
    assert.deepEqual([b, a.state._portalLavaRawPending], [null, true]);
  });
}));

function kit(legs = true, radius = 0) {
  const a = scene();
  for (let x = -radius; x <= radius; x++) for (let z = -radius; z <= radius; z++) a.column(x, z);
  a.add("iron_chestplate", 1, 6); a.add("shield", 1, 45);
  if (legs) a.add("iron_leggings", 1, 7);
  a.stone = a.bot.heldItem = a.add("stone_pickaxe");
  for (const [n, k] of Object.entries({ iron_pickaxe: 1, bucket: 1, water_bucket: 1, flint_and_steel: 1, coal: 5,
    cobblestone: 64, oak_log: 3, stick: 6, crafting_table: 1, cooked_beef: 3 })) a.add(n, k);
  a.remove = (...names) => { for (const it of a.slots) if (names.includes(it?.name)) a.slots[it.slot] = null; };
  a.dry = p => a.bot.blockAt(p.offset(0, -1, 0))?.name === "stone" &&
    [0, 1].every(h => a.bot.blockAt(p.offset(0, h, 0))?.name === "air");
  return a;
}
const portal = createOverworldPortalStage();
test("[QA-3] b5/7 TTL, sector and pocket bans, first timeout dry fan and shore diagnostics", suite(async (check, settle, t) => {
  let ms = 0;
  t.mock.method(performance, "now", () => ms);
  const a = kit(true, 1), origin = a.bot.entity.position;
  function fallback(blocked, sector = false, pocket = false, only = false) {
    const c = a.state._portalLavaCourse = { origin, ring: 7, heading: 5, terrainBlocked: {}, failed: {} };
    if (blocked) c.terrainBlocked["s:7:5"] = T + 180000;
    if (only) for (const b of [4, 6]) c.terrainBlocked["s:7:" + b] = T + 180000;
    if (sector) for (const d of [18, 16, 14, 12]) c.failed["s:" + d + ":5:7"] = T + 180000;
    if (pocket) c.scoutPockets = [{ x: -11, z: -11, radius: 5, until: T + 180000 }];
    return nextScoutTarget(a.bot, a.state);
  }
  await check("backup", () => {
    assert.equal(fallback(false).bearing, 5);
    for (const b of [fallback(true), fallback(false, true), fallback(false, false, true)])
      assert.ok([4, 6].includes(b?.bearing) && b.ring === 7 && b.radius <= 18);
    assert.equal(fallback(true, false, false, true), null);
  });
  await check("last sector remains banned", () => assert.equal(fallback(false, true, false, true)?.bearing ?? null, null));
  await check("TTL", () => {
    t.mock.timers.tick(179999); assert.notEqual(fallback(true).bearing, 5);
    t.mock.timers.tick(1); assert.equal(fallback(true).bearing, 5);
  });
  for (const mode of ["flat", "pocket", "banned", "water", "lava", "fire", "pit", "no sides", "progress", "hurt", "beacon"])
    await check(mode, async () => {
      const a = kit(true, 1), c = a.state._portalLavaCourse = { origin, heading: 0 }, unsafe = [];
      if (mode === "beacon") lake(a);
      a.walk = cmd => {
        ms += 17;
        const to = v(cmd.x, cmd.y, cmd.z);
        if (!a.dry(to)) unsafe.push(key(to));
        if (a.moves().length === 1 && mode !== "beacon") {
          if (mode === "progress") a.bot.entity.position = v(4, 64, 0);
          if (mode === "pocket") c.scoutPockets = [{ x: 10, z: 6, radius: 3, until: Date.now() + 60000 }];
          if (!["flat", "pocket", "progress", "hurt"].includes(mode)) {
            for (let x = -14; x <= 14; x++) for (let z = -14; z <= 14; z++) {
              if (Math.hypot(x, z) < 5) continue;
              if (mode === "banned" || mode === "no sides" || !z) {
                if (mode !== "no sides" || z) c.hops[key(v(x, 64, z))] = Date.now() + 60000;
              } else a.put(v(x, mode === "pit" ? 63 : 64, z), mode === "pit" ? "air" : mode);
            }
          }
          return { ok: false, reason: "pathfinder_timeout", message: "timeout" };
        }
        const start = a.bot.entity.position, steps = Math.ceil(start.distanceTo(to));
        for (let i = 1; i <= steps; i++) {
          const p = start.plus(to.minus(start).scaled(i / steps)).rounded();
          if (!a.dry(p)) unsafe.push(key(p));
        }
        if (mode === "hurt") { a.bot.health = 7; a.bot.entities.archer = { name: "skeleton", position: to.offset(4, 0, 0) }; }
        a.bot.entity.position = to;
        return { ok: true };
      };
      const out = await settle(portal.step(a.bot, a.ctx()));
      if (mode === "progress") { assert.equal(a.moves().length, 1); await settle(portal.step(a.bot, a.ctx())); }
      const [first, second] = a.moves();
      assert.ok(first && a.moves().length <= 2 && a.moves().every(g => g.canDig === false), out.message);
      assert.deepEqual(unsafe, []);
      if (mode === "beacon") return assert.match(a.logs.join("\n"), /far beacon .* hop goto=17ms/);
      assert.deepEqual([first.x, first.z], [18, 0]);
      if (!["flat", "pocket", "progress", "hurt"].includes(mode)) return assert.equal(second && key(second), undefined);
      assert.ok(second && Math.abs(second.z) >= 3, JSON.stringify(second));
      if (mode === "hurt") assert.equal(out.reason, "seek-lava-pool-defense");
      if (mode === "pocket") assert.ok(Math.hypot(second.x - 10, second.z - 6) > 3, key(second));
    });
}));

test("[QA-4] armor, smelting, portal admission, handoff cooldown and preserved mold", suite(async (check, settle, t) => {
  const equip = a => settle(E.equipmentStep(a.bot, a.ctx()));
  for (const [beats, sec] of [[19, 209], [20, 1], [2, 210]]) await check("armor " + beats + "/" + sec, async () => {
    const a = kit(false), now = Date.now();
    a.add("iron_boots");
    a.state._armorBailoutTiming = { beats: beats - 1, since: now - sec * 1000 };
    const r = await equip(a), trigger = beats === 20 || sec === 210;
    assert.equal(r.reason === "armor-soft-bailout", trigger);
    assert.equal(a.state._armorBailoutTiming.beats, beats);
    assert.equal(a.state.memory.armorSoftBypass?.until, trigger ? now + 1800000 : undefined);
    if (!trigger) return;
    const ready = () => E.equipmentDeficits(a.ctx().snapshot, a).coreReady;
    t.mock.timers.tick(1799999); assert.ok(ready());
    t.mock.timers.tick(1); assert.ok(!ready());
  });
  for (const missing of ["iron_chestplate", "shield", "iron_pickaxe", "bucket", "cooked_beef", "nether"])
    await check("missing " + missing, async () => {
      const a = kit(false);
      if (missing === "nether") a.bot.game.dimension = "minecraft:the_nether";
      else a.remove(missing, missing === "bucket" ? "water_bucket" : missing);
      a.add("iron_boots");
      a.state._armorBailoutTiming = { beats: 19, since: Date.now() - 210000 };
      assert.notEqual((await equip(a)).reason, "armor-soft-bailout");
      assert.equal(a.state.memory.armorSoftBypass, undefined);
      a.state.memory.armorSoftBypass = { until: Date.now() + 1800000 };
      assert.ok(E.equipmentDeficits(a.ctx().snapshot, a).missing.includes("armor"));
    });
  for (const [beat, sec] of [[7, 44], [8, 1], [2, 45]]) await check("smelt " + beat + "/" + sec, async () => {
    const a = kit(false);
    a.remove("stone_pickaxe", "iron_pickaxe", "stick", "cobblestone", "oak_log"); a.bot.heldItem = null;
    a.add("iron_ingot"); a.add("raw_iron", 5); a.put(v(2, 64, 0), "furnace");
    a.state._ironBankWait = { raw: 5, start: 6, beats: beat - 1, since: Date.now() - sec * 1000 };
    a.act = c => ({ ok: c.type === "smelt" });
    await equip(a);
    assert.equal(a.state._ironBankWait.beats, beat);
    assert.deepEqual(a.actions.filter(c => c.type === "smelt").map(c => c.count), beat === 8 || sec === 45 ? [5] : []);
  });
  for (const surface of [true, false]) await check("surface=" + surface, () => {
    const a = kit(), floor = surface ? 40 : 96;
    if (!surface) a.put(v(0, 66, 0), "stone");
    assert.equal(E.getStonePickaxeRequirement(a.bot).targetUses, surface ? 40 : 160);
    for (const n of [39, 40, 95, 96]) {
      a.stone.durabilityUsed = 131 - n;
      const ctx = a.ctx();
      for (const live of [null, a.bot]) assert.equal(E.portalSupplyDeficits(live, ctx.snapshot).ready, n >= floor);
      assert.equal(portal.canRun(ctx), n >= floor);
    }
  });
  await check("no live alternative", () => {
    const a = kit(), planner = new UtilityGoalPlanner(), stage = { id: "nether.expedition" };
    const r = waiting("handoff", { reason: "enter-nether-next" }), k = planner._routeKey(stage, r);
    planner._noteResult(stage, r, Date.now(), { ...a, alternativeCount: 1, hasLiveAlt: false });
    assert.ok(planner._routeCooldowns.get(k) > Date.now());
  });
  const mold = () => Object.assign(createMoldState({ ox: 4, oy: 64, oz: 4, axis: "x", front: 1 }), { i: 4, sub: 1 });
  await check("zero buckets", async () => {
    const a = kit(); a.remove("water_bucket", "bucket"); a.state._lavaMold = mold();
    a.put(v(2, 64, 0), "crafting_table"); a.add("iron_ingot", 3);
    const ctx = a.ctx();
    assert.equal(portal.canRun(ctx), false);
    assert.equal(portal.estimate(ctx.snapshot, ctx).goal, "armor_shield_food");
    a.act = c => {
      if (c.type !== "craft" || c.item !== "bucket") return { ok: false };
      a.remove("iron_ingot"); a.add("bucket"); return { ok: true };
    };
    assert.equal((await equip(a)).reason, "supply-bucket");
    assert.equal(portal.canRun(a.ctx()), true);
  });
  await check("refill and 60 s ban", async () => {
    const a = kit(true, 1), p = v(2, 64, 0), start = Date.now(), saved = mold(), clicks = [];
    a.remove("water_bucket"); a.put(p, "water"); a.state._lavaMold = structuredClone(saved);
    a.walk = () => ({ ok: false });
    a.act = c => {
      if (c.type !== "use_block") return { ok: false };
      clicks.push([key(c), a.dry(a.bot.entity.position), a.bot._toolLock, Date.now() - start]);
      if (clicks.length === 1) return { ok: false };
      a.remove("bucket"); a.add("water_bucket"); a.put(p, "air"); return { ok: true };
    };
    const stage = createOverworldPortalStage({ castPortalLavaMold: async () => ({ ok: true, needsWater: true }) });
    const refill = () => settle(stage.step(a.bot, a.ctx()));
    await refill(); assert.equal(a.state._portalWaterBans[key(p)], start + 60000);
    t.mock.timers.tick(59999); await refill(); assert.equal(clicks.length, 1);
    a.state._lavaMoldWaterFails = 3;
    t.mock.timers.tick(1); assert.equal((await refill()).reason, "supply-water-bucket");
    assert.deepEqual(clicks, [[key(p), true, true, 0], [key(p), true, true, 60000]]);
    assert.equal(a.state._lavaMoldWaterFails, 0);
    assert.deepEqual(a.state._lavaMold, saved);
  });
  await check("PORTAL_LIT inside frame only", () => {
    const a = kit(), m = mold(), cell = ([x, y]) => v(m.ox + x, m.oy + y, m.oz);
    for (const uv of MOLD_RING_UV) a.put(cell(uv), "obsidian");
    a.put(v(10, 65, 4), "nether_portal");
    for (const uv of MOLD_INTERIOR_UV) {
      assert.ok(!moldPortalInsideFrame(a.bot, m)); a.put(cell(uv), "nether_portal");
    }
    assert.ok(moldPortalInsideFrame(a.bot, m));
  });
}));

test("[QA-5] immutable 26ef339..a5f3cf8, frozen files, coordinates and hygiene", async () => {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const base = "26ef339", author = "a5f3cf8", src = "agent/src/";
  const diff = (flags, ...paths) => git("diff", ...flags, base, author, "--", ...paths);
  const rows = diff(["--numstat"], src).trim().split("\n").map(line => line.split("\t"));
  assert.deepEqual(rows, [["20", "1", src + "stages/nether/equipment.js"], ["38", "4", src + "stages/overworld/portal.js"]]);
  const [e, p] = rows.map(([plus, minus]) => Number(plus) - Number(minus));
  assert.deepEqual([e, p, e + p], [19, 34, 53]);
  assert.ok(e <= 20 && p <= 40 && e + p <= 55);
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const from of ["875ed33", base]) assert.equal(git("diff", from, author, "--", ...frozen), "");
  const economy = src + "stages/nether/economy-turbo.js";
  assert.ok(git("show", author + ":" + economy).split("\n").length - 1 <= 350);
  assert.equal(diff([], "agent/test/", economy, ...["combat-reflex", "clear-run", "stepctl", "fire-utils", "planner/goal-planner",
    "stages/nether/expedition", "stages/overworld/shoreline", "stages/overworld/lava-mold"].map(n => src + n + ".js")), "");
  const added = diff(["-U0"], src).split("\n").filter(l => /^\+(?!\+\+)/.test(l));
  assert.deepEqual(added.filter(l => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
  assert.equal(diff(["--check"]), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 550 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
  assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
  await flush();
  assert.deepEqual(warnings, []);
}); });
