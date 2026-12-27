// Cycle B. Only QA-5 reads Git. All movements use the working tree's executeAction.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";

const root = new URL("../../", import.meta.url), travel = "agent/src/stages/nether/travel.js";
const read = path => readFileSync(new URL(path, root), "utf8");
const eq = assert.deepStrictEqual, ok = assert.ok, ledger = [], warnings = [];
const warn = w => warnings.push(w.message);
if (process.listenerCount("warning") < process.getMaxListeners()) process.on("warning", warn);
after(() => { process.off("warning", warn); eq(warnings, []); });

let serial = 0;
async function load(path, source, observe = false) {
  const url = new URL(path + "?m2s1b=" + ++serial, root).href;
  const actions = new URL("agent/src/actions.js", root).href;
  // Record exactly what crosses the action boundary. The original implementation
  // installs the control lock, owns the phase and handles goal loss via its poll.
  const spy = 'import { executeAction as real } from "' + actions + '";\n' +
    'export * from "' + actions + '";\n' +
    'export const executeAction = (bot, a, data) => bot.observe(a, () => real(bot, a, data));';
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      const r = next(id, ctx);
      if (observe && ctx.parentURL === url && r.url === actions) return { ...r, url: actions + "?m2s1bSpy" };
      return r;
    },
    load(id, ctx, next) {
      if (id === url) return { format: "module", source, shortCircuit: true };
      if (id === actions + "?m2s1bSpy") return { format: "module", source: spy, shortCircuit: true };
      return next(id, ctx);
    },
  });
  try { return await import(url); } finally { hooks.deregister(); }
}
const scout = async (source = read(travel)) => (await load(travel, source, true)).scoutStep;
const live = await scout();
async function matrix(cases) {
  const errors = [];
  for (const [name, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errors.push(name + " → " + e.message); }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

const X = -82, Y = 71, Z = 112;
const leads = [0.8, 1.2, 2], sectors = [0, 1, 2, 3, 4, 5, 6, 7];
const outer = [[2, 0], [1, 1], [0, 2], [-1, 1], [-2, 0], [-1, -1], [0, -2], [1, -1]];
const ledge = [0, 1, 5, 6, 7]; // south, southwest and west remain open
const hot = ["lava", "flowing_lava", "fire", "soul_fire", "magma_block"];
const danger = new Set([...hot, "nether_portal"]);
const sector = (x, z) => (Math.round(Math.atan2(z, x) * 4 / Math.PI) + 8) % 8;
const columns = (p, ux, uz) => leads.map(d => [Math.floor(p.x + d * ux), Math.floor(p.z + d * uz)]);
function heading(p, x, z) {
  const n = Math.hypot(x - p.x, z - p.z);
  return [(x - p.x) / n, (z - p.z) / n];
}
function scene({ cliffs = [], dimension = "the_nether", prev, look, mode, slot = 0,
  spent = 0, max = 2, terrain, xOffset = 0.5, zOffset = 0.5 } = {}) {
  const bot = new EventEmitter(), p = new Vec3(X + xOffset, Y, Z + zOffset);
  const ctx = { state: { course: { slot, ring: 0 } }, gotoBudget: { count: spent, max } };
  const iron = { name: "iron_pickaxe", slot: 9, count: 1, maxDurability: 250, used: 3, durabilityUsed: 17 };
  const calls = [], ticks = [], events = [], controls = { sneak: prev === true }, writes = [], locks = [], hazards = [];
  const holes = new Set(cliffs.map(i => outer[i].join(",")));
  let lock = prev, samples, nulls = 0, thrown = 0, superseded = false;
  function blockAt(point) {
    const position = point.floored(), x = position.x - X, y = position.y - Y, z = position.z - Z;
    if (samples && y === -1) samples.push([position.x, position.z]);
    const cell = terrain?.(x, y, z);
    if (cell === null) { nulls++; return null; }
    const name = cell ?? (y === -1 && !holes.has([x, z].join(",")) ? "netherrack" : "air");
    return { position, name, boundingBox: /^(netherrack|stone|magma_block)$/.test(name) ? "block" : "empty" };
  }
  function inspect(point) {
    for (const dy of [-1, 0, 1]) {
      const b = blockAt(point.offset(0, dy, 0));
      if (danger.has(b?.name)) hazards.push([b.name, b.position]);
    }
  }
  Object.assign(bot, {
    entity: { position: p, velocity: new Vec3(0, 0, 0), yaw: 0, onGround: true, eyeHeight: 1.62 },
    game: { dimension }, health: 20, food: 20, entities: {}, heldItem: iron, inventory: { items: () => [iron] },
    blockAt, findBlock: () => null, async dig() { iron.used++; iron.durabilityUsed++; },
    setControlState(k, v) { controls[k] = v; },
    clearControlStates() { for (const k of Object.keys(controls)) bot.setControlState(k, false); },
    async lookAt(point) {
      events.push({ kind: "look", point });
      if (look === "throw") throw new Error("look failed");
      // Deliberately leave local yaw unchanged, as with delayed server feedback.
    },
    async observe(a, real) {
      const call = { ...a, lock, canDig: bot.pathfinder.movements.canDig };
      calls.push(call); events.push({ kind: a.type });
      const result = await real();
      call.result = result;
      return result;
    },
    pathfinder: { movements: { canDig: true }, goal: null, setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      const tick = { goal, lock, yaw: bot.entity.yaw, canDig: this.movements.canDig };
      ticks.push(tick);
      queueMicrotask(() => {
        for (const k of ["sprint", "jump"]) bot.setControlState(k, true);
        samples = [];
        bot.emit("physicsTick");
        tick.scan = samples; samples = null;
        Object.assign(tick, { after: this.goal, lockAfter: lock, ...controls });
        inspect(bot.entity.position);
        if (this.goal !== goal || mode === "timeout") return;
        if (mode === "supersede" && !superseded) { superseded = true; this.setGoal(null); return; }
        if (mode === "no path") { bot.emit("path_update", { status: "noPath", path: [] }); return; }
        bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
        inspect(bot.entity.position);
        bot.emit("goal_reached", goal);
      });
    } },
  });
  // Observe requests before the installed lock can convert a forbidden release to true.
  let send = bot.setControlState;
  Object.defineProperty(bot, "setControlState", {
    get: () => send,
    set(fn) { send = (k, v) => { writes.push([k, v]); return fn.call(bot, k, v); }; },
  });
  Object.defineProperty(bot, "_cliffSneakLock", { get: () => lock, set(v) { locks.push(v); lock = v; } });
  if (look === "missing") delete bot.lookAt;
  // Real executeAction reads currentWindow before its internal catch.
  if (mode === "throw") Object.defineProperty(bot, "currentWindow", { get() { thrown++; throw new Error("window lost"); } });
  return { bot, ctx, calls, ticks, events, controls, writes, locks, hazards, iron, p, prev, mode,
    get nulls() { return nulls; }, get thrown() { return thrown; } };
}
function invariant(row) {
  ok(row.start + row.calls <= row.cap && row.start + row.gotos <= row.cap && row.count <= row.cap,
    "goto cap exceeded " + JSON.stringify(row));
  eq([row.hazards, row.used, row.damage], [[], 0, 0], "hazard entry or iron wear");
}
async function run(opts = {}, step = live, f = scene(opts)) {
  const { bot, ctx, calls, ticks, iron } = f;
  for (const log of [calls, ticks, f.events, f.locks, f.writes]) log.length = 0;
  const start = ctx.gotoBudget.count, cap = Math.min(2, ctx.gotoBudget.max);
  const used = iron.used, damage = iron.durabilityUsed;
  try {
    f.result = await step(bot, ctx, { key: "course", label: "gold", forcedRelocate: opts.forced,
      timeoutMs: opts.mode === "timeout" ? 1000 : 6500 });
  } finally {
    const row = { start, cap, calls: calls.length, gotos: ticks.length, count: ctx.gotoBudget.count,
      hazards: f.hazards, used: iron.used - used, damage: iron.durabilityUsed - damage };
    ledger.push(row); invariant(row);
    eq(bot.pathfinder.movements.canDig, true, "canDig restored");
    for (const a of calls) eq([a.type, a.allowWet, a.canDig], ["goto", false, false]);
    for (const t of ticks) eq(t.canDig, false, "canDig during goto");
    if (opts.mode !== "throw") eq(calls.length, ticks.length, "each action reached setGoal");
  }
  return f;
}
function survived(f, index = 0) {
  const t = f.ticks[index];
  ok(t, "missing goto");
  if (t.after !== t.goal) {
    eq(t.after, null);
    assert.match(f.calls[index].result.message, /goal superseded/);
    assert.fail("physicsTick cleared goal → goal superseded");
  }
  return t;
}
function unlocked(f) {
  ok(!f.locks.includes(true) && !f.bot._cliffSneakLock, "unexpected cliff lock");
  for (const t of f.ticks) eq([t.sprint, t.jump, t.sneak], [true, true, false], "controls restricted");
}
function aim(f, slot) {
  const t = survived(f), { point } = f.events[0];
  eq(f.events.map(e => e.kind), ["look", "goto"]);
  const dx = -Math.sin(t.yaw), dz = -Math.cos(t.yaw), [ux, uz] = heading(f.p, point.x, point.z);
  ok(Math.hypot(dx - ux, dz - uz) < 1e-10, "yaw sign or magnitude");
  eq(sector(dx, dz), slot);
  eq(t.scan, columns(f.p, ux, uz), "actual netherCliffAhead sample columns");
  eq(t.scan, columns(f.p, ...heading(f.p, t.goal.x + 0.5, t.goal.z + 0.5)), "scan diverged from goal block center");
  return t;
}
async function edge(step, look) {
  const f = await run({ cliffs: ledge, look }, step);
  const t = survived(f);
  eq([f.ticks.length, f.result.status], [1, "acted"]);
  const k = sector(t.goal.x - X, t.goal.z - Z);
  ok([2, 3, 4].includes(k), "unsafe sector " + k);
  if (!look) aim(f, k);
  unlocked(f);
}
async function rotate(forced) {
  const opts = { cliffs: ledge, mode: "no path", forced }, f = scene(opts), picks = [];
  for (let i = 0; i < 8; i++) {
    f.ctx.gotoBudget = { count: 0, max: 2 };
    await run(opts, live, f);
    const { goal } = survived(f);
    eq([f.result.status, f.ticks.length], ["blocked", 1]); unlocked(f);
    const k = sector(goal.x - X, goal.z - Z);
    ok(!ledge.includes(k), "turned into cliff");
    picks.push(k);
  }
  ok(new Set(picks).size > 1, "stuck on one safe sector: " + picks);
}
test("[QA-1] eight headings, real cliff scan, unloaded chunk, heat, ledge and relocation", async () => {
  const cases = {
    ledge: () => edge(live), missingLook: () => edge(live, "missing"), throwLook: () => edge(live, "throw"),
    rotation: () => rotate(false), forcedRelocate: () => rotate(true),
    async unloadedChunk() {
      const f = await run({ terrain: (x, y, z) => x >= 2 && x < 18 && z >= 0 && z < 16 ? null : undefined });
      const t = survived(f);
      ok(f.nulls > 0 && f.ticks.length === 1 && f.result.status === "acted");
      ok(t.scan.length === 3 && t.scan.every(([x, z]) => x < X + 2 || z < Z), "null ray selected");
      unlocked(f);
    },
    async cellBoundary() {
      aim(await run({ zOffset: 0.91 }), 0);
    },
    async cliffAtBoundary() {
      const f = await run({ zOffset: 0.91, cliffs: [0] });
      const { goal } = survived(f);
      const ray = columns(f.p, ...heading(f.p, goal.x + 0.5, goal.z + 0.5));
      ok(!ray.some(([x, z]) => x === X + 2 && z === Z), "actual goal ray crosses the cliff");
      unlocked(f);
    },
    async portal() {
      const f = await run({ terrain: (x, y, z) => x >= 15 && Math.abs(z) <= 4 && y === 0 ? "nether_portal" : undefined });
      const t = survived(f);
      ok(sector(t.goal.x - X, t.goal.z - Z) !== 0 && f.result.status === "acted");
    },
  };
  for (const xOffset of [0.1, 0.9]) cases["short lip " + xOffset] = async () => {
    const f = await run({ xOffset, terrain: (x, y, z) => x === 1 && z === 0 ? "air" : undefined });
    const t = survived(f);
    ok(!t.scan.some(([x, z]) => x === X + 1 && z === Z), "short cliff with safe far floor");
    eq([f.ticks.length, f.result.status], [1, "acted"]); unlocked(f);
  };
  for (const slot of sectors) cases["slot " + slot] = async () => {
    const f = await run({ slot });
    const { goal } = aim(f, slot);
    eq(sector(goal.x - X, goal.z - Z), slot);
    eq(f.result.status, "acted"); unlocked(f);
  };
  for (const name of hot) for (const dy of [-1, 0, 1]) cases[name + " y" + dy] = async () => {
    const f = await run({ terrain(x, y, z) {
      if (x === 2 && z === 0) return y === dy ? name : y === -2 ? "netherrack" : undefined;
    } });
    const t = survived(f);
    eq(f.result.status, "acted"); unlocked(f);
    ok(!t.scan.some(([x, z]) => x === X + 2 && z === Z), "unsafe hot column accepted");
  };
  await matrix(cases);
});

function restored(f) {
  const releases = f.writes.filter(([k, v]) => k === "sneak" && v === false).length;
  if (f.prev === undefined) ok(!f.bot._cliffSneakLock, "lock leaked");
  else eq(f.bot._cliffSneakLock, f.prev, "previous lock not restored");
  eq(f.controls.sneak, f.prev === true, "wrong final sneak");
  if (f.prev === true) eq(releases, 0, "foreign sneak cleared");
  else ok(releases > 0, "sneak never released");
}
function locked(f, i) {
  const t = survived(f, i);
  eq([t.lock, t.lockAfter, t.sneak, t.sprint, t.jump], [true, true, true, false, false]);
  ok(f.calls[i].timeoutMs > 0 && f.calls[i].timeoutMs <= 3000, "locked step too long");
}
async function spire(step) {
  const f = await run({ cliffs: sectors }, step);
  locked(f, 0);
  eq([f.result.status, f.ticks.length], ["acted", 1]);
  restored(f);
}
async function ordinary(opts, reason) {
  const f = await run(opts);
  survived(f); unlocked(f);
  eq([f.ticks.length, f.result.status], [1, reason ? "blocked" : "acted"]);
  if (reason) assert.match(f.result.message, reason);
}
test("[QA-2] bounded lock on spire and supersession only, free controls elsewhere", () => matrix({
  spire: () => spire(live),
  async retry() {
    const f = await run({ mode: "supersede" });
    survived(f);
    eq([f.ticks.length, !!f.ticks[0].lock, f.calls[0].result.message, f.result.status], [2, false, "goal superseded", "acted"]);
    locked(f, 1); restored(f);
  },
  noPath: () => ordinary({ mode: "no path" }, /no path/),
  timeout: () => ordinary({ mode: "timeout" }, /timeout/),
  open: () => ordinary({}),
  overworld: () => ordinary({ dimension: "overworld", cliffs: sectors }),
  overworldLoss: () => ordinary({ dimension: "overworld", cliffs: sectors, mode: "supersede" }, /goal superseded/),
}));

async function cleanup(step, prev, mode, look) {
  const f = await run({ cliffs: sectors, prev, mode, look }, step);
  eq([f.calls.length, f.calls[0]?.lock], [1, true]);
  if (mode === "throw") {
    eq([f.thrown, f.result.status], [1, "blocked"]); assert.match(f.result.message, /window lost/);
  } else { locked(f, 0); eq(f.result.status, "acted"); }
  restored(f);
}
test("[QA-3] exact budget debits and lock ownership across success and exceptions", async () => {
  const cases = {};
  for (const spent of [0, 1, 2]) for (const retry of [false, true]) {
    cases[(retry ? "retry " : "spire ") + spent + "/2"] = async () => {
      const f = await run(retry ? { spent, mode: "supersede" } : { spent, cliffs: sectors });
      const n = (retry ? [2, 1, 0] : [1, 1, 0])[spent];
      eq(f.ticks.length, n, "wrong number of gotos");
      eq(f.result.status, n && (!retry || n === 2) ? "acted" : "blocked");
      if (n && (!retry || n === 2)) { locked(f, n - 1); restored(f); }
      eq(f.ctx.gotoBudget.count, spent + n, n + " goto(s) did not debit count correctly");
    };
  }
  cases.maxOne = async () => {
    const f = await run({ mode: "supersede", max: 1 });
    eq([f.ticks.length, f.ctx.gotoBudget.count], [1, 1]);
  };
  cases.shared = async () => {
    const opts = { mode: "supersede" }, f = await run(opts), first = f.ticks.length;
    await run(opts, live, f);
    eq([first, f.ticks.length], [2, 0], "third goto on the same budget");
  };
  for (const prev of [undefined, false, true]) for (const mode of ["success", "throw"]) {
    for (const look of ["ok", "throw", "missing"]) cases[[prev, mode, look].join("/")] = () => cleanup(live, prev, mode, look);
  }
  await matrix(cases);
});

test("[QA-4] each live baseline passes before its in-memory regression fails", async () => {
  const source = read(travel);
  const loss = /physicsTick cleared goal → goal superseded/;
  for (const [probe, mutate, reason] of [
    [step => edge(step), s => s.replace(/await bot\.lookAt\([^;]+;/, "void 0;")
      .replace(/bot\.entity\.yaw\s*=[^;]+;/, "void 0;"), loss],
    [spire, s => s.replace(/bot\._cliffSneakLock\s*=\s*true;/, "void 0;"), loss],
    [step => cleanup(step, false), s => s.replace(/bot\._cliffSneakLock\s*=\s*prevLock;/, "void 0;")
      .replace(/bot\.setControlState\?\.\("sneak", false\);/, "void 0;"), /previous lock not restored|wrong final sneak|sneak never released/],
  ]) {
    await probe(live);
    const mutant = await scout(mutate(source));
    await assert.rejects(probe(mutant), reason);
  }
});

test("[QA-5] pinned scope, protected files and functions, frozen plan, ledger and hygiene", async () => {
  const base = "e48a217", end = "4a686fe", src = "agent/src/";
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const blob = (rev, path) => git("show", rev + ":" + path);
  const ow = src + "stages/overworld/", nether = src + "stages/nether/";
  const portal = ow + "portal.js", cast = ow + "speedrun-cast.js", econ = nether + "economy-turbo.js";
  const stat = git("diff", "--numstat", base, end, "--", src).trim().split("\t");
  eq(stat, ["41", "6", travel]);
  ok(+stat[0] - +stat[1] <= 35);
  eq(git("diff", "--name-only", base, end), travel + "\n");
  const protectedPaths = [src + "combat-reflex.js", nether + "equipment.js", nether + "expedition.js", portal,
    cast, ow + "lava-mold.js", ow + "shoreline.js", econ, src + "clear-run.js", src + "planner/goal-planner.js",
    src + "stepctl.js", src + "fire-utils.js", "agent/test/"];
  eq(git("diff", base, end, "--", ...protectedPaths), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, end, "--", ...frozen), "");
  const names = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe",
    "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
  const funcs = async rev => (await load(portal, blob(rev, portal) + "\nexport const audited = {" + names.join(",") + "};")).audited;
  const before = await funcs(base), after = await funcs(end);
  for (const n of names) { eq(typeof after[n], "function"); eq(String(before[n]), String(after[n]), n); }
  const code = blob(end, cast), api = await load(cast, code);
  eq(code, blob(base, cast));
  assert.match(code.split("\n")[699], /^export async function coolStarterPadStep\(/);
  eq(Object.keys(api).length, 18);
  eq(code.match(/^import .*$/gm), ['import { Vec3 } from "vec3";']);
  const plan = api.SPEEDRUN_MOLD_PLAN;
  function deepFrozen(o) { return !o || typeof o !== "object" || Object.isFrozen(o) && Object.values(o).every(deepFrozen); }
  ok(plan.frame.length && plan.phases.length && deepFrozen(plan));
  eq(plan, (await load(cast, blob(base, cast))).SPEEDRUN_MOLD_PLAN);
  eq([base, end].map(r => blob(r, econ).trimEnd().split("\n").length), [350, 350]);
  const diff = git("diff", "-U0", base, end, "--", src).split("\n");
  const added = diff.filter(l => /^\+(?!\+)/.test(l)).map(l => l.slice(1));
  eq([added.length, diff.filter(l => /^-(?!-)/.test(l)).length], [41, 6]);
  const delta = added.join("\n");
  assert.doesNotMatch(delta, /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/i);
  for (const seed of ["23.73,44,8.63", "24,43,8", "23,6", "25,8", "38,9", "34,46,-4", "19,41,10",
    "23,43,9", "28,35,-12", "27,47,-17", "14.31,39.95,11.59"]) ok(!delta.replace(/\s+/g, "").includes(seed), seed);
  const self = readFileSync(new URL(import.meta.url), "utf8");
  ok(self.split("\n").length - 1 <= 550);
  assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
  eq(warnings, []);
  ok(ledger.length > 0);
  ledger.forEach(invariant);
});
