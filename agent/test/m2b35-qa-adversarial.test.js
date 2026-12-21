// #20I. Expose helpers on a private ESM instance, without replacing their implementations.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import Block from "prismarine-block";
import { Vec3 } from "vec3";

const portal = new URL("../src/stages/overworld/portal.js?m2b35-qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== portal.href) return mod;
  return { ...mod, source: mod.source + `
    export { scoutPathUnsafe, scoutGoto, nearestDryScoutCell, scoutBearingTowards, portalCourse,
      spendGotoBudget, seekLavaStep, SCOUT_PROGRESS_MIN, SCOUT_GOTO_RANGE_FLAT, FAR_LAVA_SCAN_STEP_BUDGET_MS };
  ` };
} });
const P = await import(portal).finally(() => hook.deregister());
const registry = Registry("1.21.1"), B = Block(registry);
const eq = assert.deepEqual, v = (x, y, z) => new Vec3(x, y, z);
const key = p => [p.x, p.y, p.z].join(","), start = v(174.499518, 63, 107.5);
const block = (name, wet = false) => {
  const def = registry.blocksByName[name];
  const b = B.fromStateId(wet ? def.minStateId : def.defaultState, 0);
  b.skyLight = name === "air" ? 15 : 0;
  return b;
};
const air = block("air"), grass = block("grass_block"), stone = block("stone");
const wet = b => b && (/water|lava/.test(b.name) || b.isWaterlogged || b.getProperties?.().waterlogged);
const success = { ok: true };

// Keep testing independent cases after a failure, including postconditions on every bot.
function suite(title, run) {
  test(title, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const errors = [], warnings = [];
    const watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
    process.on("warning", watch);
    t.after(() => process.off("warning", watch));
    async function check(label, probe) {
      const scenes = [];
      function make(...args) {
        const a = scene(...args);
        scenes.push(a);
        return a;
      }
      const record = e => errors.push(label + " → " + e.message + " " + e.stack.split("\n").find(s => s.includes(import.meta.filename)));
      try { await probe(make); } catch (e) { record(e); }
      for (const a of scenes) {
        try { await a.verify(); } catch (e) { record(e); }
        a.bot.emit("end");
      }
    }
    await run(check, t);
    await flush();
    eq(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

function scene(at, height) {
  const bot = new EventEmitter(), world = new EventEmitter(), state = { memory: {} };
  const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 503, durabilityUsed: 1 };
  const entries = [], moves = [], stops = [], lengths = [], unexpected = [], overrides = new Map();
  const budget = { count: 0, max: 2 };
  const a = { bot, state, moves, stops, lengths, budget, overrides };
  const useTool = () => { iron.used++; iron.durabilityUsed++; };
  world.getColumn = () => null;
  Object.assign(bot, {
    registry, world, entities: {}, players: {}, health: 20, food: 20, heldItem: iron,
    entity: { position: at.clone(), onGround: true, height: 1.8, effects: {}, velocity: v(0, 0, 0) },
    inventory: { items: () => [iron] }, time: { timeOfDay: 6000 }, findBlocks: () => [],
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    dig: useTool, activateItem: useTool, clearControlStates() {},
    blockAt(p) {
      if (overrides.size && overrides.has(key(p))) return overrides.get(key(p));
      const y = height(p.x, p.z);
      return y == null ? null : p.y < y ? grass : air;
    },
    pathfinder: { movements: { canDig: true }, setGoal(goal) {
      stops.push([goal, a.pending?.length, bot.listenerCount("path_update")]);
    } },
  });
  a.course = P.portalCourse(state, at);
  a.local = () => P.nearestDryScoutCell(bot, bot.entity.position, a.course);
  a.enter = p => {
    if ([-1, 0, 1].some(dy => wet(bot.blockAt(p.floored().offset(0, dy, 0))))) entries.push(key(p));
    bot.entity.position = p;
  };
  a.emit = (path, status = "success") => {
    a.pending = path;
    bot.emit("path_update", { status, path });
    lengths.push(path.length);
    a.pending = null;
    for (const p of path) a.enter(p);
  };
  const ctx = a.ctx = { bot, state, mcData: registry, gotoBudget: budget, log() {},
    async executeAction(_, cmd) {
      if (cmd.type !== "goto") {
        if (/dig|mine|use/.test(cmd.type)) useTool();
        unexpected.push(cmd.type);
        return { ok: false };
      }
      moves.push({ ...cmd, dig: bot.pathfinder.movements.canDig, listeners: bot.listenerCount("path_update") });
      return a.go ? a.go(cmd) : success;
    } };
  a.goto = target => {
    eq(P.spendGotoBudget(budget), true);
    return P.scoutGoto(bot, ctx, target);
  };
  a.seek = maxAttempts => P.seekLavaStep(bot, ctx, { gotoBudget: budget, maxAttempts });
  a.verify = async () => {
    eq(bot.listenerCount("path_update"), 0);
    await flush(); // The stop signal can win the race before withoutPathDigging finishes.
    eq([entries, iron.durabilityUsed - 1, iron.used - 503, unexpected], [[], 0, 0, []]);
    assert.ok(budget.count <= 2 && budget.count === moves.length);
    assert.ok(moves.every(m => m.dig === false && m.listeners === 1));
    eq([bot.listenerCount("path_update"), bot.pathfinder.movements.canDig], [0, true]);
  };
  return a;
}

function edge(make, dy, diagonal = false, from = start) {
  const prev = from.floored(), node = prev.offset(-1, dy, diagonal ? 1 : 0);
  const a = make(from, (x, z) => {
    if (x === prev.x && z === prev.z) return prev.y;
    if (x === node.x && z === node.z) return node.y;
    return Math.min(prev.y, node.y);
  });
  return Object.assign(a, { prev, node });
}

async function route(a, reason = null) {
  const why = P.scoutPathUnsafe(a.bot, [a.node]);
  const initial = a.bot.entity.position.clone();
  a.go = () => { a.emit([a.node]); return success; };
  const result = await a.goto(a.node);
  eq(a.moves.length, 1);
  if (reason) {
    assert.match(why, reason);
    eq([result.ok, result.reason, result.unsafeEdge], [false, "unsafe-route", why]);
    eq(a.stops, [[null, 0, 1], [null, undefined, 0]]);
    eq(a.lengths, [0]);
    eq(a.bot.entity.position, initial);
  } else {
    eq([why, result, a.lengths, a.bot.entity.position], [null, success, [1], a.node]);
    eq(a.stops, [[null, undefined, 0]]);
  }
}

suite("[QA-1] #20I dry west step and exact reverse", async check => {
  for (const dy of [1, -1]) await check("dy=" + dy, async make => {
    const west = v(173, 64, 107);
    const a = dy === 1 ? edge(make, 1) : make(west, x => x === west.x ? 64 : 63);
    a.node = dy === 1 ? west : start.floored();
    a.overrides.set(key(start.floored().offset(0, -1, 0)), block("gravel"));
    eq(a.bot.blockAt(west.offset(0, -1, 0)).name, "grass_block");
    eq(a.bot.blockAt(start.floored().offset(0, 2, 0)).name, "air");
    await route(a);
  });
  await check("both transitions in one plan", async make => {
    const a = edge(make, 1), path = [a.node, a.prev];
    eq(P.scoutPathUnsafe(a.bot, path), null);
    a.go = () => { a.emit(path); return success; };
    eq(await a.goto(a.prev), success);
    eq([a.lengths, a.bot.entity.position], [[2], a.prev]);
  });
});

function hazards(floor) {
  // A solid dry floor is required. Remove support there and add a wall everywhere else.
  const cases = [floor ? air : stone, block("water"), block("lava"), null];
  for (const name of ["oak_slab", "oak_stairs", "oak_leaves", "hanging_roots"]) {
    const b = block(name, true);
    eq(b.getProperties().waterlogged, true);
    const cell = { name, boundingBox: b.boundingBox };
    cases.push({ ...cell, isWaterlogged: true }, { ...cell, getProperties: () => b.getProperties() });
  }
  return cases;
}
async function poison(check, dy, point, floor, reason, diagonal = false) {
  for (const b of hazards(floor)) {
    const flag = b?.isWaterlogged ? "flag" : "state";
    await check([dy, key(point), b?.name ?? "null", flag].join("/"), async make => {
      const a = edge(make, dy, diagonal);
      a.overrides.set(key(point), b);
      await route(a, reason);
    });
  }
}

suite("[QA-2] start, destination and extra clearance on each vertical transition", async check => {
  for (const dy of [1, -1, 0]) {
    const prev = start.floored(), node = prev.offset(-1, dy, 0);
    for (const h of [-1, 0, 1]) {
      await poison(check, dy, prev.offset(0, h, 0), h === -1, / start$/);
      await poison(check, dy, node.offset(0, h, 0), h === -1, / body$/);
    }
    if (dy) await poison(check, dy, (dy > 0 ? prev : node).offset(0, 2, 0), false, / headroom$/);
  }
});

suite("[QA-3] dry diagonals and both swept side columns", async check => {
  for (const dy of [0, 1, -1]) {
    await check("dry dy=" + dy, make => route(edge(make, dy, true)));
    const p = start.floored(), lo = p.y + Math.min(0, dy), hi = p.y + Math.max(0, dy);
    for (const [x, z] of [[p.x - 1, p.z], [p.x, p.z + 1]]) {
      for (let y = lo - 1; y <= hi + 1; y++) {
        await poison(check, dy, v(x, y, z), y < lo, new RegExp(" side " + x + "," + z + "$"), true);
      }
    }
  }
});

suite("[QA-4] leaps, forbidden actions and two synchronous replans before cleanup", async (check, t) => {
  for (const delta of [[1, 2, 0], [1, -2, 0], [2, 0, 0], [-2, 0, 0], [0, 0, -2], [0, 0, 2]]) {
    await check(delta.join("/"), make => {
      const a = edge(make, delta[1]);
      a.node = a.prev.offset(...delta);
      return route(a, / leap$/);
    });
  }
  for (const flag of ["parkour", "toBreak", "toPlace"]) await check(flag, make => {
    const a = edge(make, 1);
    a.node[flag] = flag === "parkour" ? true : [a.node.clone()];
    return route(a, flag === "parkour" ? / parkour$/ : / modify$/);
  });
  await check("partial then success", async make => {
    const a = edge(make, 1);
    a.overrides.set(key(a.prev.offset(0, 2, 0)), block("water"));
    const safe = a.prev.offset(0, 0, -1), last = safe.offset(1, 0, 0);
    a.overrides.set(key(last.offset(0, -1, 0)), block("lava"));
    a.go = () => { a.emit([a.node], "partial"); a.emit([safe, last]); return success; };
    const result = await a.goto(last);
    eq([result.ok, result.reason, a.lengths], [false, "unsafe-route", [0, 0]]);
    assert.match(result.unsafeEdge, /headroom/);
    eq(a.stops, [[null, 0, 1], [null, 0, 1], [null, undefined, 0]]);
    eq(a.bot.entity.position, start);
  });
  await check("timeout", async make => {
    const a = edge(make, 0);
    let finish;
    a.go = () => new Promise(resolve => { finish = resolve; });
    const pending = a.goto(a.node);
    await flush();
    t.mock.timers.tick(5000);
    eq((await pending).reason, "pathfinder_timeout");
    eq(a.bot.listenerCount("path_update"), 0);
    finish(success);
    await flush();
  });
});

function audit() {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const base = "01bc26e", author = "d9b77be", src = "agent/src/";
  const file = src + "stages/overworld/portal.js", turbo = src + "stages/nether/economy-turbo.js";
  const diff = (opts, ...paths) => git("diff", ...opts, base, author, "--", ...paths);
  const stats = diff(["--numstat"], src);
  eq(stats, "26\t12\t" + file + "\n");
  eq(diff(["--numstat"]), stats);
  const [plus, minus] = stats.split("\t").map(Number);
  eq(plus - minus, 14);
  assert.ok(plus - minus <= 28);
  eq(diff([], "agent/test/", turbo, src + "stages/nether/equipment.js", src + "stages/overworld/shoreline.js",
    src + "stages/overworld/lava-mold.js", src + "planner/goal-planner.js", src + "combat-reflex.js", src + "clear-run.js"), "");
  for (const rev of [base, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "");
  const rows = diff(["-U0"], file).split("\n"), added = rows.filter(line => /^\+(?!\+\+)/.test(line));
  eq([added.length, rows.filter(line => /^-(?!--)/.test(line)).length], [26, 12]);
  eq(added.filter(line => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(line)), []);
  eq(diff(["--check"]), "");
  const source = git("show", author + ":" + file);
  const uses = source.split("\n").filter(line => /\bnearestDryScoutCell\b/.test(line)).map(s => s.trim());
  eq(uses, ["function nearestDryScoutCell(bot, me, course = null, radius = 14) {",
    "if (!target) target = nearestDryScoutCell(bot, at, course);"]);
  const self = readFileSync(import.meta.filename, "utf8");
  assert.ok(self.split("\n").length - 1 <= 500 && /\S\n$/.test(self) && !/[ \t]+$/m.test(self));
  assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
}

// Only the centre of a 3x3 patch has all eight loaded neighbours. No distant ring is loaded.
function patches(make, at, ...centres) {
  return make(at, (x, z) => centres.some(p => Math.abs(x - p.x) <= 1 && Math.abs(z - p.z) <= 1) ? 63 : null);
}
function fallback(a) {
  eq(P.nextScoutTarget(a.bot, a.state), null);
  return a.local();
}
function target(a, p, bearing) {
  const me = a.bot.entity.position, d = Math.hypot(me.x - p.x, me.z - p.z);
  const cell = fallback(a);
  assert.ok(d >= 6.5 && d <= 14);
  eq(P.scoutBearingTowards(me, p), bearing);
  eq([key(cell), cell.local, cell.bearing, cell.step, cell.radius, cell.ringRadius],
    [key(p), true, bearing, Math.round(d), d, d]);
}

// Loaded strip with exactly two fresh local stands, east 7 and west 8.
function lane(make, rise = 0) {
  const a = make(v(0, 63, 0), (x, z) => x >= -9 && x <= 8 && Math.abs(z) <= 1 ? 63 + (x >= 2 ? rise : 0) : null);
  a.state._portalScoutStuck = 1;
  a.course.visited["-7,63,0"] = Date.now();
  a.course.scoutNoPath = 1;
  a.course.terrainFails["s:0:0"] = 1;
  target(a, v(7, 63 + rise, 0), 0);
  return a;
}
async function progress(a, dx, dy, ok) {
  const c = a.course, s = a.state, goal = key(v(7, 63 + dy, 0)), accepted = ok === true && dx >= 4;
  a.go = () => {
    if (dx) {
      const path = Array.from({ length: Math.floor(dx) }, (_, i) => v(i + 1, 63 + (i >= 1 ? dy : 0), 0));
      a.emit(path);
      if (path.length) a.enter(v(dx, 63 + dy, 0));
    }
    return { ok, message: ok ? "arrived" : "no path" };
  };
  const result = await a.seek(1);
  eq(a.moves.map(key), [goal]);
  eq(a.bot.entity.position, v(dx, 63 + dy, 0));
  eq(Object.keys(c.scoutDone), []);
  eq(c.visited["-7,63,0"], Date.now());
  eq([result.status, s._portalScout.phase, !!c.visited[goal]],
    accepted ? ["acted", "reached", true] : ["blocked", "failed", false]);
  if (accepted) {
    eq([s._portalScoutStuck, c.scoutNoPath, c.terrainFails["s:0:0"]], [0, 0, 0]);
  } else {
    assert.ok(s._portalScoutStuck >= 1 && c.terrainBlocked["s:0:0"] > Date.now());
    assert.ok(c.failed["t:" + goal] > Date.now() && c.hops[goal] > Date.now());
    const next = a.local();
    assert.ok(next && key(next) !== goal);
    assert.ok(c.scoutNoPath >= 1, "failed local move cleared scoutNoPath: 1 -> " + c.scoutNoPath);
  }
}

suite("[QA-5] pinned audit, actual XZ, bans, local outcomes, shared budget and far scan", async (check, t) => {
  await check("author diff", audit);
  await check("#20I rounded d=2 and rounded sqrt(45)", make => {
    eq([P.SCOUT_PROGRESS_MIN, P.SCOUT_GOTO_RANGE_FLAT], [4, 2.5]);
    const near = v(172, 63, 108), deceptivelyFar = v(180, 63, 105);
    eq(fallback(patches(make, start.rounded(), near)), null);
    eq(fallback(patches(make, start, near, deceptivelyFar)), null);
    const west = v(167, 63, 108);
    target(patches(make, start, near, deceptivelyFar, west), west, 4);
    const diagonal = v(5, 63, -5);
    target(patches(make, v(0, 63, 0), diagonal), diagonal, 7);
  });
  for (const [x, d] of [[-6, 6.499999], [-6, 6.5], [14, 14], [14, 14.001]]) {
    await check("distance " + d, make => {
      const p = v(x, 63, 0), me = v(x - Math.sign(x) * d, 63, 0);
      const a = patches(make, me, p);
      if (d < 6.5 || d > 14) eq(a.local(), null);
      else eq([key(a.local()), a.local().radius], [key(p), d]);
    });
  }
  const primary = v(-6, 63, 0), alt = v(-7, 63, 0), until = Date.now() + 90000;
  const bans = {
    visited(c) { c.visited[key(primary)] = Date.now(); },
    failed(c) { c.failed["t:" + key(primary)] = until; },
    hop(c) { c.hops[key(primary)] = until; },
    area(c) { c.hopAreas.push({ x: -4, y: 63, z: 0, radius: 2, until }); },
    pocket(c) { c.scoutPockets = [{ x: -5, z: 0, radius: 1, until }]; },
    threat(c) { c.threats = { far: { x: 13, z: 0, until } }; },
  };
  for (const [name, ban] of Object.entries(bans)) await check(name, async make => {
    const a = make(v(.5, 63, 0), (x, z) => x >= -8 && x <= 7 && Math.abs(z) <= 1 ? 63 : null);
    target(a, primary, 4);
    ban(a.course);
    target(a, alt, 4);
    eq((await a.seek(1)).status, "blocked");
    eq(a.moves.map(key), [key(alt)]);
    eq(Object.keys(a.course.scoutDone), []);
  });
  for (const name of ["water", "lava"]) await check("wet east, dry west: " + name, async make => {
    const a = lane(make);
    a.overrides.set("7,63,0", block(name));
    target(a, v(-8, 63, 0), 4);
    a.go = cmd => {
      a.emit(Array.from({ length: Math.abs(cmd.x) }, (_, i) => v(Math.sign(cmd.x) * (i + 1), 63, 0)));
      return success;
    };
    eq((await a.seek(1)).status, "acted");
    eq(a.moves.map(m => m.x), [-8]);
    eq([a.state._portalScout.phase, a.course.visited["-8,63,0"]], ["reached", Date.now()]);
    eq(Object.keys(a.course.scoutDone), []);
  });
  for (const [dx, dy, ok] of [[0, 0, true], [3.9, 0, true], [3.9, 1, true], [4, 0, false],
    [5, 0, false], [4, 0, 1], [4, 0, true], [5, 1, true]]) {
    await check("dx=" + dx + " dy=" + dy + " ok=" + ok, make => progress(lane(make, dy), dx, dy, ok));
  }
  await check("independent concurrent bots", async make => {
    const a = lane(make), b = lane(make);
    await Promise.all([progress(a, 0, 0, true), progress(b, 4, 0, true)]);
    for (const prop of ["failed", "visited", "hops", "scoutDone"]) assert.notEqual(a.course[prop], b.course[prop]);
    eq([a.state._portalScout.phase, b.state._portalScout.phase], ["failed", "reached"]);
    eq([a.course.visited["7,63,0"], b.course.failed["t:7,63,0"]], [undefined, undefined]);
  });
  for (const attempts of [1, 2, 5]) await check("maxAttempts=" + attempts, async make => {
    const a = lane(make);
    eq((await a.seek(attempts)).status, "blocked");
    eq(a.moves.map(m => m.x), attempts === 1 ? [7] : [7, -8]);
    assert.ok(a.state._portalScoutStuck >= 1 && a.course.scoutNoPath >= 1);
    eq(Object.keys(a.course.scoutDone), []);
    for (const m of a.moves) assert.ok(a.course.failed["t:" + key(m)] > Date.now());
  });
  for (const limit of [1, 2]) await check("one goto spent, retry next beat, maxAttempts=" + limit, async make => {
    const a = lane(make);
    await a.goto(v(1, 63, 0));
    eq((await a.seek(limit)).status, "blocked");
    eq(a.moves.map(m => m.x), [1, 7]);
    eq(Object.keys(a.course.scoutDone), []);
    assert.ok(a.state._portalScoutStuck >= 1 && a.course.scoutNoPath >= 1);
    const ttl = Math.max(0, (a.course.hops["-8,63,0"] || 0) - Date.now());
    const phase = a.state._portalScout.phase;
    await a.verify();
    t.mock.timers.tick(1000);
    a.moves.length = 0;
    a.budget.count = a.budget.used = 0;
    eq((await a.seek(1)).status, "blocked");
    eq(a.moves.map(m => m.x), [-8], "unattempted alternative lost: hop TTL=" + ttl + " ms, phase=" + phase);
    eq(ttl, 0);
  });
  let ms = 0;
  t.mock.method(performance, "now", () => ms);
  for (const attempts of [1, 2]) await check("far scan, attempts=" + attempts, async make => {
    eq(P.FAR_LAVA_SCAN_STEP_BUDGET_MS, 8);
    const a = lane(make), slices = [];
    a.bot.world.getColumn = () => { ms += 0.5; return null; };
    const before = ms;
    a.go = () => { slices.push(ms - before); return success; };
    eq((await a.seek(attempts)).status, "blocked");
    eq(a.state._portalLavaScan.at, 0);
    eq(P.lavaScanDiagnostics(a.bot).phase, "columns");
    eq(slices.length, attempts);
    eq(slices[0], 8);
    assert.ok(ms - before <= 8, "far scan ms in one beat at each goto: " + slices.join(", "));
  });
});
