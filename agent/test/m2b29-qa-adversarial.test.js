// #20C. Exercise the public scanner and stage, with real 1.21.1 chunk updates.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import registryFactory from "prismarine-registry";
import chunkFactory from "prismarine-chunk";
import worldFactory from "prismarine-world";
import { Vec3 } from "vec3";
import { collectSnapshot } from "../src/planner/snapshot.js";
import { createOverworldPortalStage, farLavaBeacon, lavaScanDiagnostics } from "../src/stages/overworld/portal.js";
import { findAccessibleLavaPools } from "../src/stages/overworld/lava-mold.js";

const registry = registryFactory("1.21.1"), blocks = registry.blocksByName;
const Chunk = chunkFactory(registry), World = worldFactory(registry);
const v = (x, y, z) => new Vec3(x, y, z);
const warnings = [], watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };

// Independent failures must not hide later variants, even with isolation disabled.
function suite(body) {
  return async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const clock = { ms: 0 }, errors = [];
    t.mock.method(performance, "now", () => { clock.observe?.(); return clock.ms; });
    const check = async (label, run, opts) => {
      const a = scene(clock, opts);
      try { await run(a); } catch (e) {
        errors.push(label + " → " + e.message + " " + e.stack.split("\n").find(s => s.includes(import.meta.filename)));
      } finally {
        a.bot.emit("end");
        for (const event of ["blockUpdate", "chunkColumnLoad", "chunkColumnUnload"])
          assert.equal(a.world.listenerCount(event), 0);
      }
    };
    await body(check, ms => t.mock.timers.tick(ms));
    await flush();
    assert.deepEqual(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  };
}

function scene(clock, { cx = 14, cz = 23, y = 58, cave = false, size = 15, surface = false, mixed = false, edge = false } = {}) {
  const world = new World(null, null).sync, state = { memory: {} }, logs = [], points = [];
  const at = (x, z, h = 0) => v(cx * 16 + x, y + h, cz * 16 + z);
  const put = (p, name, level = 0) => world.setBlockStateId(p, blocks[name].defaultState + level);
  function flat(x, z) {
    const col = new Chunk({ minY: -64, worldHeight: 384 });
    for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) {
      col.setBlockStateId(v(i, y, j), blocks.stone.defaultState);
      for (const h of [1, 3, 6]) col.setSkyLight(v(i, y + h, j), 15);
    }
    world.setColumn(x, z, col);
    return col;
  }
  const column = flat(cx, cz);
  function roof(p, sealed) {
    put(p.offset(0, 5, 0), sealed ? "stone" : "air");
    for (const h of [1, 3]) world.setSkyLight(p.offset(0, h, 0), sealed ? 0 : 15);
  }
  function bury(start = 0) {
    for (let x = 0; x < 16; x++) for (let z = start; z < 16; z++) {
      for (let h = 1; h <= 4; h++) column.setBlockStateId(v(x, y + h, z), blocks.cave_air.defaultState);
      roof(at(x, z), true);
    }
  }
  function patch(x, z, n, width) {
    for (let i = 0; i < n; i++) {
      const p = at(x + i % width, z + Math.floor(i / width));
      points.push(p);
      put(p, "lava");
      if (!surface) roof(p, true);
    }
  }
  if (edge) {
    flat(cx - 1, cz);
    patch(0, 6, 15, 3);
    bury();
  } else if (mixed) {
    // Separate by >6 m, with two distinct shorelines in the same column.
    patch(2, 2, 15, 5);
    patch(9, 11, 15, 5);
    bury(8);
  } else {
    if (size === 64) patch(4, 4, size, 8);
    else patch(5, 7, size, 5);
    if (cave) bury();
  }
  let reads = 0, late = 0, start, cut, cost, monitoring = false;
  const bot = Object.assign(new EventEmitter(), {
    world, registry, players: {}, entities: {}, health: 20, food: 20, oxygenLevel: 20, time: { timeOfDay: 6000 },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    entity: { position: at(-64, 8, 1), velocity: v(0, 0, 0), onGround: true, height: 1.8, effects: {}, isValid: true },
    blockAt(p) {
      if (monitoring) {
        if (clock.ms > start + 8) late++;
        if (++reads === cut) clock.ms = start + 8.001;
        if (cost) clock.ms = start + reads * cost;
      }
      return world.getBlock(p.floored());
    },
    findBlocks: ({ matching, point = bot.entity.position, maxDistance = 16, count = 1 }) =>
      points.filter(p => p.distanceTo(point) <= maxDistance).filter(p => {
        const b = bot.blockAt(p);
        return b && (typeof matching === "function" ? matching(b) : [matching].flat().includes(b.type));
      }).slice(0, count),
    findBlock: opts => bot.findBlocks(opts).map(bot.blockAt)[0] || null,
  });
  const a = { bot, world, state, logs, cx, cz, column, points, put, flat, at, roof, bury };
  a.pools = () => findAccessibleLavaPools(bot, { maxDistance: 112, minSources: 1 });
  a.move = dz => { bot.entity.position = bot.entity.position.offset(0, 0, dz); };
  // Only charge real blockAt calls. For a cut before raw point 0, advance
  // the clock on the first timer read after the completed surface pass.
  a.tick = ({ owner = state, atRead, perRead = 0, beforeRaw = false } = {}) => {
    const prev = owner._portalLavaScan, index = logs.length;
    reads = late = 0;
    start = clock.ms;
    cut = atRead;
    cost = perRead;
    monitoring = true;
    let fired = false;
    if (beforeRaw) clock.observe = () => {
      if (owner._portalLavaScan !== prev && owner._portalLavaScan?.at) {
        fired = true;
        clock.ms = start + 8.001;
      }
    };
    let b;
    try { b = farLavaBeacon(bot, owner, bot.entity.position, s => logs.push(s)); }
    finally { monitoring = false; clock.observe = null; }
    if (beforeRaw) assert.ok(fired, "did not reach raw retry");
    assert.equal(b, owner._portalLavaBeacon ?? null, "returned and stored beacons differ");
    const raw = logs.slice(index).filter(s => s.includes("beacon raw chunk="));
    return { b, raw, reads, late, elapsed: clock.ms - start };
  };
  a.scan = (opts = {}, open = 0) => {
    const owner = opts.owner ?? state, prev = owner._portalLavaScan;
    const result = a.tick(opts), d = lavaScanDiagnostics(bot);
    assert.notEqual(owner._portalLavaScan, prev, "fresh shortcut instead of a rescan");
    assert.deepEqual([owner._portalLavaScan.at, d.phase, d.count, d.big], [Date.now(), "done", open, open >= 8 ? 1 : 0]);
    return result;
  };
  return a;
}

function verify(a, n = 15) {
  const { b, raw } = a.scan();
  assert.deepEqual([b?.raw, b?.shoreOnly, b?.accessible, b?.sources.length], [true, true, n, n * 3]);
  assert.match(raw[0], new RegExp("chunk=" + a.cx + "," + a.cz + " raw=" + n + " open=0 verified=" + n + " accessible=" + n + "$"));
  assert.equal(a.world.getBlock(v(b.shore.x, b.shore.y + 2, b.shore.z)).skyLight, 15);
  return b;
}
const rejects = state => Object.values(state._portalLavaRawRejects ?? {});
function pending(a, expected, open = 0) {
  const r = a.scan({ beforeRaw: true }, open);
  assert.equal(r.b, expected);
  assert.deepEqual([r.raw.length, r.late, a.state._portalLavaRawPending, a.state._portalLavaRawCursor?.i], [0, 0, true, 0]);
  assert.deepEqual(rejects(a.state), []);
}
function openCount(a) {
  return a.points.filter(p => {
    const b = a.bot.blockAt(p);
    return b?.name === "lava" && +b.getProperties().level === 0 && /^(air|cave_air)$/.test(a.bot.blockAt(p.offset(0, 1, 0))?.name);
  }).length;
}

describe("m2b29-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
test("[QA-1] 14,23 survives empty scans and cuts, including changed revisions under an overhang", suite(async (check, advance) => {
  for (const n of [12, 15]) await check("empty pass " + n, a => {
    const b = verify(a, n);
    a.bot.entity.position = a.at(5 - 111, 8, 1);
    assert.ok(a.points.filter(p => p.distanceTo(a.bot.entity.position) <= 112).length < 8);
    const empty = a.scan();
    assert.deepEqual([empty.b?.key, empty.raw.length, openCount(a)], [b.key, 0, n]);
  }, { size: n });
  for (const omit of [null, "raw", "shoreOnly"]) await check("cut without " + omit, a => {
    const b = verify(a);
    if (omit) delete b[omit];
    advance(20000);
    pending(a, b);
    assert.equal(a.tick().b, b);
    a.move(12);
    pending(a, b);
  });
  for (const n of [15, 10]) await check("untrusted " + n, a => {
    const b = verify(a);
    a.put(a.at(0, 0), "dirt");
    for (const p of a.points.slice(n)) a.put(p, "stone");
    assert.equal(openCount(a), n);
    assert.equal(a.pools()[0].accessible, n);
    const fresh = a.tick();
    assert.equal(fresh.b, b);
    assert.ok(fresh.reads >= 20 && !fresh.raw.length);
    advance(20000);
    pending(a, b);
  });
}));

test("[QA-2] no zombie on ban, source loss, unload, buried shore or vanished surface mirror", suite(async (check, advance) => {
  const changes = ["shore", "pool", "stone", "air", "flow", "cap", "null", "unload", "roof"];
  for (const when of ["after cut", "rescan", "cut"]) for (const mode of changes) {
    await check(when + " " + mode, a => {
      const b = verify(a);
      advance(20000);
      if (when === "after cut") pending(a, b);
      // Even if the target unloads or shrinks below ten, force the raw loop
      // to run. This other chunk has ten fully capped, unusable sources.
      if (when === "cut") {
        a.flat(a.cx - 1, a.cz);
        for (let x = -13; x <= -4; x++) {
          a.put(a.at(x, 8), "lava");
          a.put(a.at(x, 8, 1), "stone");
        }
      }
      if (mode === "shore") a.state._portalShoreBans = { [b.shore.x + "," + b.shore.z]: Date.now() + 60000 };
      else if (mode === "pool") a.state._portalPoolBans = { [b.key]: Date.now() + 60000 };
      else if (mode === "unload") {
        a.world.unloadColumn(a.cx, a.cz);
        assert.ok(!a.world.getColumn(a.cx, a.cz));
      } else if (mode === "roof") {
        a.bury();
        assert.equal(openCount(a), 15);
        assert.equal(a.pools()[0].accessible, 15);
      } else {
        const lost = a.points.slice(9);
        if (mode === "null") {
          const read = a.bot.blockAt;
          a.bot.blockAt = p => lost.some(q => q.equals(p)) ? null : read(p);
          a.world.emit("chunkColumnLoad", a.at(0, 0));
        } else for (const p of lost) {
          if (mode === "cap") a.put(p.offset(0, 1, 0), "stone");
          else if (mode === "flow") a.put(p, "lava", 4);
          else a.put(p, mode);
        }
        assert.equal(openCount(a), 9);
      }
      const r = when === "after cut" ? a.tick() : a.scan({ beforeRaw: when === "cut" });
      if (when === "cut") assert.deepEqual([a.state._portalLavaRawPending, r.late], [true, 0]);
      assert.ok(r.b === null, mode + " retained beacon " + r.b?.key);
      assert.equal(a.state._portalLavaBeacon, null);
    });
  }
  for (const wait of [0, 20000]) await check("non-raw " + wait, a => {
    const b = a.scan({}, 15).b;
    assert.ok(b?.count === 15 && !b.raw && !b.shoreOnly);
    for (const p of a.points) a.put(p, "air");
    advance(wait);
    assert.equal(a.tick().b, null);
    assert.equal(a.state._portalLavaBeacon, null);
  }, { surface: true });
}));

test("[QA-3] 17,8 buried cave, per-state roof cache, genuine rescans, revision and 300 s expiry", suite(async (check, advance) => {
  const cave = { cx: 17, cz: 8, cave: true };
  function rejected(a, owner, n) {
    const { b, raw, reads } = a.scan({ owner });
    assert.equal(b, null);
    assert.equal(owner._portalLavaBeacon, null);
    assert.equal(raw.length, 1);
    assert.match(raw[0], new RegExp("chunk=17,8 raw=" + n + " open=0 verified=" + n + " accessible=([1-9][0-9]+)$"));
    assert.ok(reads > n * 2, "shore assessment never ran");
    assert.deepEqual(rejects(owner), [{ rev: 0, until: Date.now() + 300000 }]);
  }
  function skipped(a, owner, until) {
    const { b, raw, reads } = a.scan({ owner });
    assert.deepEqual([b, raw.length, reads, lavaScanDiagnostics(a.bot).touched], [null, 0, 0, 1]);
    assert.deepEqual(rejects(owner), [{ rev: 0, until }]);
  }
  await check("64 real sources, TTL and isolation", a => {
    const A = a.state, B = {}, until = Date.now() + 300000;
    rejected(a, A, 64);
    a.move(12);
    skipped(a, A, until);
    advance(20000);
    skipped(a, A, until);
    rejected(a, B, 64);
    assert.notEqual(A._portalLavaRawRejects, B._portalLavaRawRejects);
    advance(279999);
    skipped(a, A, until);
    advance(1);
    a.move(-12);
    rejected(a, A, 64);
    skipped(a, B, until + 20000);
    assert.equal(a.world.listenerCount("blockUpdate"), 1);
  }, { ...cave, size: 64, y: 57 });
  await check("expose only the shore", a => {
    const shore = a.pools()[0].shore;
    for (const p of [...a.points, v(shore.x, shore.y - 1, shore.z)]) {
      for (let h = 1; h <= 4; h++) {
        const b = a.world.getBlock(p.offset(0, h, 0));
        assert.deepEqual([b.name, b.skyLight], ["cave_air", 0]);
      }
      assert.equal(a.world.getBlock(p.offset(0, 5, 0)).name, "stone");
    }
    rejected(a, a.state, 15);
    a.roof(v(shore.x, shore.y - 1, shore.z), false);
    advance(20000);
    const b = verify(a);
    assert.ok(b.chunkRevs[0][1] > 0);
    assert.deepEqual(rejects(a.state), []);
  }, cave);
}));

async function dryApproach(a, refuse, advance) {
  const { bot, state, world, logs } = a, slots = Array(46).fill(null), moves = [], unsafe = [];
  const start = bot.entity.position;
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) a.flat((start.x >> 4) + x, (start.z >> 4) + z);
  for (const [name, z] of [["water", 4], ["lava", -4]]) {
    const p = start.offset(9, -1, z);
    a.put(p, name);
    a.points.push(p);
  }
  function add(name, count = 1, slot = slots.indexOf(null, 9)) {
    const item = registry.itemsByName[name];
    return slots[slot] = { name, count, slot, type: item.id, maxDurability: item.maxDurability, durabilityUsed: 0, metadata: 0 };
  }
  bot.inventory = { slots, items: () => slots.slice(9, 45).filter(Boolean) };
  bot.pathfinder = { movements: { canDig: true }, setGoal() {} };
  bot.equip = async item => { bot.heldItem = item; };
  bot.heldItem = add("stone_pickaxe");
  add("iron_chestplate", 1, 6); add("iron_leggings", 1, 7); add("shield", 1, 45);
  for (const [name, n] of Object.entries({ iron_pickaxe: 1, bucket: 1, water_bucket: 1, flint_and_steel: 1,
    coal: 5, cobblestone: 64, oak_log: 3, stick: 6, crafting_table: 1, cooked_beef: 3 })) add(name, n);
  const b = a.scan({}, 1).b;
  assert.ok(b?.raw && b.shoreOnly);
  advance(20000);
  pending(a, b, 1);
  state._portalLavaCourse = { origin: start, heading: 0 };
  const ctx = { bot, state, mcData: registry, log: s => logs.push(s), snapshot: collectSnapshot(bot, state, { mcData: registry }),
    executeAction: async (_, cmd) => {
      if (cmd.type === "equip") bot.heldItem = slots.find(i => i?.name === cmd.item);
      if (cmd.type !== "goto") return { ok: cmd.type === "equip" };
      moves.push({ ...cmd, canDig: bot.pathfinder.movements.canDig });
      if (refuse && moves.length === 1) return { ok: false, reason: "pathfinder_timeout", message: "timeout" };
      const from = bot.entity.position, to = v(cmd.x, cmd.y, cmd.z), steps = Math.ceil(2 * from.distanceTo(to));
      for (let i = 0; i <= steps; i++) {
        const p = from.plus(to.minus(from).scaled(i / steps)).rounded();
        const names = [-1, 0, 1].map(h => world.getBlock(p.offset(0, h, 0))?.name);
        if (names.join() !== "stone,air,air") unsafe.push({ p, names });
      }
      bot.entity.position = to;
      return { ok: true };
    } };
  const result = await createOverworldPortalStage().step(bot, ctx);
  assert.match(logs.join("\n"), /far beacon .* hop goto=/);
  assert.ok(moves.length >= 1 && moves.length <= 2 && moves.every(m => !m.canDig), result.message);
  assert.deepEqual(unsafe, []);
  assert.ok(bot.entity.position.distanceTo(start) > 0, result.message);
}

test("[QA-4] no false roof memo on timeout, unload or ban, bounded raw work and dry approach", suite(async (check, advance) => {
  await check("cut before first point", a => {
    pending(a, null);
    const r = a.tick();
    assert.deepEqual([r.b?.accessible, r.raw.length, rejects(a.state)], [15, 1, []]);
  });
  for (const mixed of [false, true]) await check("resume after prefix, mixed=" + mixed, a => {
    const n = mixed ? 15 : 6;
    const r = a.scan({ atRead: 2 * n });
    assert.deepEqual([r.b, r.late, r.reads, a.state._portalLavaRawPending, rejects(a.state)], [null, 0, n * 2, true, []]);
    const next = a.tick(), memo = rejects(a.state);
    advance(20000);
    const retry = a.scan();
    assert.deepEqual([next.b?.accessible, memo, retry.b?.accessible], [15, [], 15]);
  }, { mixed });
  await check("temporarily unloaded during pending retry", a => {
    pending(a, null);
    a.world.unloadColumn(a.cx, a.cz);
    assert.ok(!a.world.getColumn(a.cx, a.cz));
    assert.deepEqual([a.tick().b, rejects(a.state)], [null, []]);
    a.world.setColumn(a.cx, a.cz, a.column);
    const next = a.tick(), memo = rejects(a.state);
    advance(20000);
    const retry = a.scan();
    assert.deepEqual([next.b?.accessible, memo, retry.b?.accessible], [15, [], 15]);
  });
  await check("only the open shore unloads", a => {
    const west = a.world.getColumn(a.cx - 1, a.cz);
    const control = a.scan({ owner: {} }).b;
    assert.ok(control?.accessible === 15 && (control.shore.x >> 4) === a.cx - 1);
    pending(a, null);
    a.world.unloadColumn(a.cx - 1, a.cz);
    assert.ok(!a.world.getColumn(a.cx - 1, a.cz));
    assert.equal(a.world.getColumn(a.cx, a.cz), a.column);
    const missing = a.tick(), memo = rejects(a.state);
    assert.equal(missing.b, null);
    a.world.setColumn(a.cx - 1, a.cz, west);
    a.move(12);
    const retry = a.scan(), independent = a.scan({ owner: {} });
    assert.equal(independent.b?.accessible, 15, "restored shore must be usable");
    assert.deepEqual([memo, retry.b?.key], [[], control.key]);
  }, { edge: true });
  for (const mixed of [false, true]) await check("shore ban expires, mixed=" + mixed, a => {
    const control = a.scan({ owner: {} }).b;
    assert.ok(control?.shoreOnly && control.accessible === 15 && control.z < a.at(0, 8).z);
    const shore = mixed ? a.at(4, 3) : a.at(7, 8);
    assert.ok(Math.hypot(shore.x - control.x, shore.z - control.z) <= 5);
    a.state._portalShoreBans = { [shore.x + "," + shore.z]: Date.now() + 60000 };
    const blocked = a.scan();
    assert.deepEqual([blocked.b, blocked.raw.length], [null, 1]);
    const memo = rejects(a.state);
    advance(60000);
    const retry = a.scan();
    assert.deepEqual([memo, retry.b?.key, retry.b?.accessible], [[], control.key, 15]);
  }, { mixed });
  // 10 µs per live block read. The first 30 reads validate the sources.
  // Expiry inside the much larger shore search must defer any verdict.
  for (const cave of [false, true]) await check("8ms inside shore search, cave=" + cave, a => {
    const r = a.scan({ perRead: 0.01 });
    const first = [r.b?.key ?? null, r.late, rejects(a.state), a.state._portalLavaRawPending];
    const retry = a.tick();
    assert.ok(r.reads >= 30);
    assert.deepEqual(first, [null, 0, [], true], "elapsed " + r.elapsed.toFixed(2) + "ms, late reads " + r.late);
    assert.equal(retry.b?.accessible ?? null, cave ? null : 15);
    assert.equal(rejects(a.state).length, cave ? 1 : 0);
  }, { cave });
  for (const refuse of [false, true]) await check("dry hop, first refused=" + refuse, a => dryApproach(a, refuse, advance), { y: 63 });
}));

test("[QA-5] pinned dd9952d..4348833, frozen paths, coordinates, EOF and listeners", async () => {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const base = "dd9952d", author = "4348833", src = "agent/src/";
  const diff = (opts, ...paths) => git("diff", ...opts, base, author, "--", ...paths);
  const rows = diff(["--numstat"], src).trim().split("\n").map(line => line.split("\t"));
  assert.deepEqual(rows, [["18", "4", src + "stages/overworld/portal.js"]]);
  const net = Number(rows[0][0]) - Number(rows[0][1]);
  assert.ok(net === 14 && net <= 45);
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) assert.equal(git("diff", rev, author, "--", ...frozen), "");
  const economy = src + "stages/nether/economy-turbo.js";
  const lines = git("show", author + ":" + economy).split("\n").length - 1;
  assert.ok(lines === 349 && lines <= 350);
  const protectedPaths = ["stages/nether/equipment", "stages/overworld/lava-mold", "combat-reflex", "clear-run",
    "stages/overworld/shoreline", "planner/goal-planner", "stages/nether/expedition", "stepctl", "fire-utils"];
  assert.equal(diff([], "agent/test/", economy, ...protectedPaths.map(p => src + p + ".js")), "");
  const added = diff(["-U0"], src).split("\n").filter(l => /^\+(?!\+\+)/.test(l));
  assert.equal(added.length, 18);
  assert.deepEqual(added.filter(l => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
  assert.equal(diff(["--check"]), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 550 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
  assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
  await flush();
  assert.deepEqual(warnings, []);
}); });
