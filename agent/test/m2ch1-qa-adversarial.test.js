// Offline checks use the working tree. Only QA-5 audits historical blobs.
import test, { before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import mineflayer from "mineflayer";
import { RunHarness } from "../src/runharness.js";
import { UtilityGoalPlanner, createUtilityPlanner } from "../src/planner/goal-planner.js";

const warnings = [], onWarn = w => warnings.push(w.message);

const root = new URL("../../", import.meta.url), src = "agent/src/";
const clear = src + "clear-run.js", harness = src + "runharness.js", planner = src + "planner/goal-planner.js";
const read = file => fs.readFileSync(new URL(file, root), "utf8");
const eq = assert.deepStrictEqual, ok = assert.ok, noop = () => {};
const legit = { LEGIT_RUN: "1", CLEAR_PLANNER: "utility" };
let serial = 0;
async function load(file, source) {
  const url = new URL(file + "?m2ch1=" + ++serial, root).href;
  const hook = registerHooks({ load(id, ctx, next) {
    return id === url ? { format: "module", source, shortCircuit: true } : next(id, ctx);
  } });
  try { return await import(url); } finally { hook.deregister(); }
}

async function temporary(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m2ch1-qa-"));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Report all broken contracts, including those hidden by an earlier startup error.
function suite(name, run) {
  test(name, async t => {
    const errors = [], saved = {};
    for (const key of ["LEGIT_RUN", "CLEAR_PLANNER", "RUN_NO_CHECKPOINT", "MC_SERVER_START", "RUN_SAMPLE_MS", "MC_CONSOLE_FIFO"]) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    const check = async (label, fn) => {
      try { await fn(); } catch (e) { errors.push(label + " → " + e.message); }
    };
    try { await run(check, t); } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

function botFor(dimension = "overworld") {
  return {
    health: 20, food: 20, oxygenLevel: 20, game: { dimension }, entities: {},
    entity: { position: new Vec3(0, 64, 0), effects: {}, onGround: true },
    inventory: { items: () => [], slots: Array(46).fill(null) }, blockAt: () => null, quit: noop,
  };
}
function brokenModule(id, method, hit = noop) {
  return { id, isDone: () => false, canRun: () => true, step: noop,
    [method]() { hit(); throw new Error("QA fault " + id + " " + method); } };
}
function typoProbe(api) {
  assert.throws(() => api.resolvePlannerMode({ CLEAR_PLANNER: "util" }), /CLEAR_PLANNER|util/i, "util accepted");
}

// Run main with inert I/O and a one-step clock. The second fixture enters the
// identical loop immediately after harness startup, independent of ledger boot.
async function offlineMain(loopOnly) {
  let code = read(clear).replace(/async function main\(\)\s*\{/, 'export async function offline(q) {' +
    'const {fs, process, console, mineflayer, net, child_process, deadline, loadConfig, seedStrategyFromLog, log, createUtilityPlanner, RunHarness,' +
    'detectPhase, readRisk, rescuePocket, spawnUnstick, act, resetPhaseFloor, sleep, setTimeout, clearTimeout} = q;')
    .replace(/async function connect\(\)\s*\{/, '$& if (bot && q.disconnect) throw new Error("offline");' +
      ' bot = q.bot; combat = q.combat; mcData = {}; connectionDead = q.disconnect;' +
      ' utilityPlanner?.attach({bot, mcData, state, combat}); return;');
  if (loopOnly) code = code.replace(/(harness\.start\(\);)[\s\S]*?(?=try\s*\{\s*while\s*\(!harness\.stopReason\))/, "$1\n");
  return (await load(clear, code)).offline;
}

async function exercise(main, { flag = "1", fault = null, id, stick = false, disconnect = false } = {}) {
  const trace = { logs: [], reports: [], seeds: 0, ticks: 0, hits: 0, calls: 0, spawns: 0 };
  const nether = id === "nether.expedition", bot = botFor(nether ? "the_nether" : "overworld");
  const phase = nether ? "blaze" : fault ? "portal" : "iron";
  const modules = fault ? [brokenModule(id, fault, () => trace.hits++)] : [];
  const q = {
    bot, combat: { stop: noop, setMode: noop, getStats: noop }, act: noop, resetPhaseFloor: noop,
    fs: { mkdirSync: noop, writeFileSync: noop, readFileSync: () => "{}", existsSync: () => true },
    console: { log: noop }, disconnect, deadline: () => new Promise(noop),
    net: { connect: () => ({ setTimeout: noop, destroy: noop, once(event, fn) { if (event === "error") fn(); } }) },
    child_process: { spawn() { trace.spawns++; throw new Error("blocked offline"); } },
    process: { env: { ...legit, LEGIT_RUN: flag }, exit: code => { trace.exit = code; } },
    seedStrategyFromLog: () => { trace.seeds++; return { deaths: [] }; },
    loadConfig: () => ({ agent: {}, minecraft: {}, api: { keySource: "unavailable" } }),
    sleep: async () => {}, setTimeout: noop, clearTimeout: noop, readRisk: () => null,
    log: line => trace.logs.push(line), detectPhase: () => phase, rescuePocket: async () => ({}), spawnUnstick: async () => {},
    createUtilityPlanner: opts => createUtilityPlanner({ ...opts, modules, progressionStep: async () => {
      trace.calls++; return { ok: true, phase, message: "one fallback" };
    } }),
    RunHarness: class {
      constructor({ meta }) { trace.meta = meta; }
      attach({ state }) { this.state = state; }
      start() {}
      disconnect() { trace.disconnected = true; }
      tick() { if (stick) this.state.boss.allowStickTp = true; return ++trace.ticks > 1; }
      event() {}
      finalizeReason() { return "TIMEBOX"; }
      writeReport(_, ctx) { trace.reports.push(ctx); return {}; }
    },
  };
  try { await main(q); } catch (e) { trace.error = e; }
  return trace;
}

async function checkRunner(check, t) {
  const effects = [];
  const spies = [[fs, "mkdirSync"], [fs, "writeFileSync"], [fs, "appendFileSync"], [mineflayer, "createBot"]].map(([obj, key]) =>
    t.mock.method(obj, key, () => { effects.push(key); throw new Error("unexpected " + key); }));
  let api;
  try { api = await import("../src/clear-run.js?m2ch1-pure"); await flush(); }
  finally { for (const spy of spies) spy.mock.restore(); }
  eq(effects, [], "impure import");
  const { resolvePlannerMode: mode, assertLegitRunConfig: config } = api;
  await check("typo", () => typoProbe(api));
  for (const LEGIT_RUN of [undefined, "0", "1"]) {
    const env = { LEGIT_RUN };
    await check("utility " + LEGIT_RUN, () => eq(mode({ ...env, CLEAR_PLANNER: "utility" }), "utility"));
    for (const raw of [undefined, "", "legacy", "util", "1", "true", "utlity", "UTILITY", " utility ", " "]) {
      const arg = { ...env, CLEAR_PLANNER: raw };
      const label = "legit=" + LEGIT_RUN + " planner=" + JSON.stringify(raw);
      const devLegacy = LEGIT_RUN !== "1" && [undefined, "", "legacy"].includes(raw);
      await check(label, () => devLegacy ? eq(mode(arg), "legacy") : assert.throws(() => mode(arg)));
      if (LEGIT_RUN === "1") await check("config " + label, () => assert.throws(() => config(arg)));
    }
    if (LEGIT_RUN !== "1") await check("dev", () => config({ ...env, RUN_NO_CHECKPOINT: "1" }));
  }
  await check("valid config", () => config(legit, { boss: { allowStickTp: false } }));
  for (const value of ["/tmp/evil.sh", " \t ", ""]) await check("MC_SERVER_START=" + JSON.stringify(value),
    () => assert.throws(() => config({ ...legit, MC_SERVER_START: value })));
  await check("checkpoint", () => assert.throws(() => config({ ...legit, RUN_NO_CHECKPOINT: "1" })));
  await check("startup stick", () => assert.throws(() => config(legit, { boss: { allowStickTp: true } })));
  const code = read(clear) + "\nexport { detectHeadSha as sha };";
  const sha = (await load(clear, code)).sha();
  assert.match(sha, /^[0-9a-f]{7,39}$/);
  await check("no .git", () => temporary(async dir => {
    const location = pathToFileURL(path.join(dir, clear)).href;
    eq((await load(clear, code.replaceAll("import.meta.url", JSON.stringify(location)))).sha(), "unknown");
  }));
  const boot = await offlineMain(false), loop = await offlineMain(true);
  const started = await exercise(boot);
  await check("no seed", () => eq(started.seeds, 0));
  await check("legit boot to loop", () => { if (started.error) throw started.error; ok(started.ticks > 0); });
  await check("header", () => {
    const header = started.logs.find(s => s.includes("CLEAR_RUN start"));
    for (const field of ["head=" + sha, "planner_mode=utility", "legit_run=1"]) ok(header?.split(/\s+/).includes(field), field);
  });
  for (const flag of ["1", "0"]) {
    const trace = await exercise(flag === "1" ? loop : boot, { flag });
    await check("reports " + flag, () => {
      if (trace.error) throw trace.error;
      const meta = { headSha: sha, plannerMode: "utility", legitRun: flag === "1" };
      eq(trace.calls, 1); eq(trace.reports.length, 2);
      for (const [key, value] of Object.entries(meta)) eq(trace.meta[key], value, key);
      for (const ctx of trace.reports) for (const [key, value] of Object.entries({ ...meta, legacyFallbacks: 1 })) eq(ctx[key], value, key);
    });
    for (const id of ["overworld.portal", "nether.expedition"]) for (const fault of ["canRun", "estimate"])
      await check("strict LEGIT_RUN=" + flag + " " + id + " " + fault, async () => {
        const r = await exercise(loop, { flag, id, fault });
        eq(r.hits, 1, r.error?.message);
        const crash = r.logs.find(line => line.includes("STEP_CRASH"));
        ok(r.error?.message.includes("QA fault") && r.ticks === 1,
          "ticks=" + r.ticks + " " + (crash || r.error || "did not propagate planner failure"));
      });
  }
  await check("runtime stick", async () => {
    const r = await exercise(loop, { stick: true });
    assert.match(r.error?.message || "", /allowStickTp/i); eq(r.calls, 0);
  });
  await check("default server launcher disabled", async () => {
    const r = await exercise(loop, { disconnect: true });
    if (r.error) throw r.error;
    eq([r.disconnected, r.spawns], [true, 0]);
  });
}

async function consoleChecks(h, via, check) {
  const calls = [], writes = [], previous = Object.getOwnPropertyDescriptor(globalThis, "__mcConsole");
  const saved = { openSync: fs.openSync, writeSync: fs.writeSync, closeSync: fs.closeSync };
  const writer = line => calls.push(line);
  try {
    process.env.MC_CONSOLE_FIFO = path.join(os.tmpdir(), "m2ch1-mock-fifo");
    Object.assign(fs, { openSync: () => 55, writeSync: (_, data) => writes.push(String(data)), closeSync: noop });
    for (const route of ["callback", "global", "fifo"]) {
      h.state = route === "callback" ? { serverConsole: writer } : {};
      globalThis.__mcConsole = route === "global" ? writer : undefined;
      const label = via + "/" + route + " ";
      const delivered = cmd => route === "fifo" ? [[], [cmd + "\n"]] : [[cmd], []];
      const send = cmd => {
        calls.length = writes.length = 0;
        try { return { result: h._consoleCmd(cmd) }; } catch (error) { return { error }; }
      };
      for (const cmd of ["save-off", "save-all flush", "save-on"]) for (const raw of [cmd, "  " + cmd + " "])
        await check(label + raw, () => {
          eq(send(raw), { result: true }); eq([calls, writes], delivered(cmd));
        });
      for (const cmd of ["give Bot diamond", "tp Bot 0 64 0", "save-off\ntp Bot 0 64 0",
        "save-off\r\ngive Bot diamond", "save-all", "save-all flush; tp Bot 0 64 0", "save-all flush; say x",
        "SAVE-OFF", "", null, undefined]) await check(label + JSON.stringify(cmd), () => {
        const { error } = send(cmd);
        eq([calls, writes], [[], []]); ok(error instanceof Error, "accepted forbidden input");
      });
      // A non-string may be rejected or normalized once. Never send a different command.
      await check(label + "unstable coercion", () => {
        let n = 0;
        const { error } = send({ toString: () => ++n === 1 ? "save-off" : "give Bot diamond" });
        eq([calls, writes], error ? [[], []] : delivered("save-off"), "unchecked payload " + [...calls, ...writes].join(""));
      });
    }
  } finally {
    Object.assign(fs, saved);
    if (previous) Object.defineProperty(globalThis, "__mcConsole", previous); else delete globalThis.__mcConsole;
  }
}

function driftProbe(Harness, now = 100000) {
  const h = new Harness({ t0: now });
  h._lastT = now - 1200;
  const clock = Date.now;
  try { Date.now = () => now; h._sample(); } finally { Date.now = clock; }
  eq(h.totalDriftMs, 700, "drift not accumulated");
}

function report(h, dir, expected) {
  h.reportsDir = dir;
  const { runPath } = h.writeReport("TIMEBOX");
  const md = fs.readFileSync(runPath, "utf8");
  const fields = Object.fromEntries([...md.matchAll(/^\| (\w+) \| ([^|\n]+) \|$/gm)].map(([, k, v]) => [k, v]));
  for (const key of ["total_drift_ms", "max_drift_ms", "lag_spike_ms", "sim_ticks", "expected_ticks",
    "effective_tps", "time_dilation", "legacy_fallbacks", "legit_run"]) {
    ok(fields[key]?.trim() && Number.isFinite(Number(fields[key])), "non-finite or missing " + key);
  }
  for (const [k, v] of Object.entries(expected)) eq(fields[k], String(v), k);
  const bad = md.split("\n").filter(s => /NaN|Infinity/.test(s));
  eq(bad, [], "nonfinite report: " + bad.join(" "));
}

async function checkHarness(check) {
  for (const via of ["meta", "env"]) {
    if (via === "env") process.env.LEGIT_RUN = "1";
    const make = () => via === "env" ? new RunHarness({}) : new RunHarness({ meta: { legitRun: true } });
    await consoleChecks(make(), via, check);
    process.env.RUN_NO_CHECKPOINT = "1";
    await check(via + " checkpoints", () => assert.throws(make, /RUN_NO_CHECKPOINT/));
    delete process.env.RUN_NO_CHECKPOINT;
    delete process.env.LEGIT_RUN;
  }
  process.env.RUN_NO_CHECKPOINT = "1";
  for (const flag of [undefined, "0"]) {
    if (flag) process.env.LEGIT_RUN = flag;
    await check("dev " + flag, () => eq(new RunHarness({}).noCheckpoint, true));
  }
  delete process.env.RUN_NO_CHECKPOINT;
  delete process.env.LEGIT_RUN;
  await check("positive drift", () => driftProbe(RunHarness));
  await temporary(async dir => {
    const clock = Date.now;
    let now = 100000;
    try {
      Date.now = () => now;
      const meta = { headSha: "abc1234", plannerMode: "utility", legitRun: true, legacyFallbacks: 7 };
      const h = new RunHarness({ meta });
      h.bot = botFor(); h._lastT = now;
      eq(h.sampleMs, 500);
      const sample = (dt, timeOfDay, dimension, totals) => {
        now += dt;
        h.bot.game.dimension = dimension;
        h.bot.time = timeOfDay == null ? undefined : { timeOfDay };
        h._sample();
        eq([h.totalDriftMs, h.maxDriftMs, h.lagSpikeMs, h.simTicks], totals, "at " + timeOfDay);
      };
      const ow = "overworld", nether = "the_nether";
      for (const args of [
        [300, 23990, ow, [0, 0, 0, 0]], [500, 10, ow, [0, 0, 0, 20]],
        [1200, 1000, ow, [700, 700, 0, 1010]], [6500, 200, ow, [6700, 6000, 6000, 1010]],
        [300, 5000, nether, [6700, 6000, 6000, 1010]], [500, 5020, nether, [6700, 6000, 6000, 1030]],
        [500, null, nether, [6700, 6000, 6000, 1030]], [200, 5200, nether, [6700, 6000, 6000, 1030]],
      ]) await check("sample " + args[1], () => sample(...args));
      await check("10s report", () => report(h, dir, {
        head_sha: meta.headSha, planner_mode: "utility", legit_run: 1, legacy_fallbacks: 7,
        total_drift_ms: 6700, max_drift_ms: 6000, lag_spike_ms: 6000,
        sim_ticks: 1030, expected_ticks: 200, effective_tps: 103, time_dilation: 5.15,
      }));
      for (const dt of [0, 500]) await check("no time/meta wall=" + dt, () => {
        const old = new RunHarness();
        old.bot = botFor(); old._lastT = now; now += dt;
        old._sample();
        report(old, dir, { head_sha: "—", planner_mode: "—", legit_run: 0, legacy_fallbacks: 0,
          sim_ticks: 0, effective_tps: 0, expected_ticks: dt / 50 });
      });
    } finally { Date.now = clock; }
  });
}

function moduleProbe(Planner) {
  const p = new Planner({ strictUtility: true });
  const mod = brokenModule("overworld.portal", "canRun");
  assert.throws(() => p._moduleRunnable(mod, { phase: "portal" }), /QA fault/, "canRun swallowed");
}

async function checkPlanner(check) {
  const unmigrated = ["wood", "stone", "iron", "diamond", "stronghold", "end", "dragon"];
  const migrated = ["blaze", "nether", "portal", "overworld.portal"];
  const legacy = (p, phase) => p._legacyStep(botFor(), {}, { phase }, noop);
  await check("canRun", () => moduleProbe(UtilityGoalPlanner));
  for (const flag of ["strictUtility", "legitRun"]) {
    const strict = { [flag]: true };
    for (const phase of unmigrated) await check(flag + " allowed " + phase, async () => {
      const logs = [], states = [];
      const p = new UtilityGoalPlanner({ ...strict, log: s => logs.push(s),
        legacyAdapter: { step: async (bot, mc, state) => { states.push(state.phase); return { ok: true }; } } });
      eq(p.legacy_fallbacks, 0);
      for (const n of [1, 2]) {
        eq(await legacy(p, phase), { ok: true });
        eq([p.legacy_fallbacks, states.length, states.at(-1), logs.length], [n, n, phase, n]);
        assert.match(logs.at(-1), new RegExp("^\\[planner\\] legacy_fallback count=" + n + " phase=" + phase + " reason=\\S+"));
      }
    });
    for (const phase of [...unmigrated, ...migrated]) await check(flag + " no adapter " + phase, async () => {
      const p = new UtilityGoalPlanner(strict);
      await assert.rejects(legacy(p, phase), /legacy|adapter/i); eq(p.legacy_fallbacks, 0);
    });
    for (const phase of migrated) await check(flag + " forbidden " + phase, async () => {
      let calls = 0;
      const p = new UtilityGoalPlanner({ ...strict, legacyAdapter: { step: () => { calls++; } } });
      p.lastModuleId = "overworld.portal"; p.lastEstimate = { goal: "enter_nether" };
      try { await assert.rejects(legacy(p, phase), /legacy|migrated/i); }
      finally { eq([calls, p.legacy_fallbacks], [0, 0]); }
    });
    for (const [id, phase, dim] of [["nether.expedition", "blaze", "the_nether"], ["overworld.portal", "portal", "overworld"]])
      for (const method of ["canRun", "estimate"]) await check(flag + " " + id + " " + method, async () => {
        let called = 0;
        const p = new UtilityGoalPlanner({ ...strict, modules: [brokenModule(id, method, () => called++)] });
        await assert.rejects(p.step(botFor(dim), {}, { phase }), err => err.message.includes("QA fault " + id + " " + method));
        eq([called, p.legacy_fallbacks], [1, 0]);
      });
  }
  await check("dev", async () => {
    const opts = { legitRun: false, strictUtility: false };
    const p = new UtilityGoalPlanner(opts);
    eq((await legacy(p, "blaze")).message, "no legacy adapter");
    for (const id of ["overworld.portal", "nether.expedition"]) {
      eq(p._moduleRunnable(brokenModule(id, "canRun"), { phase: "blaze" }), false);
      eq(p._estimate(brokenModule(id, "estimate"), { snapshot: {} }).utility, 0);
    }
    const dev = new UtilityGoalPlanner({ ...opts, legacyAdapter: { step: async () => "dev" } });
    eq(await legacy(dev, "blaze"), "dev");
  });
}

async function checkMutants(check, t) {
  await check("mode", async () => {
    typoProbe(await import("../src/clear-run.js"));
    const mutant = await load(clear, read(clear) + '\nconst original = resolvePlannerMode;' +
      '\nresolvePlannerMode = env => env.CLEAR_PLANNER === "util" ? "legacy" : original(env);');
    assert.throws(() => typoProbe(mutant), /util accepted/);
    t.diagnostic("clear-run: util accepted mutant killed");
  });
  await check("drift", async () => {
    driftProbe(RunHarness);
    const mutant = await load(harness, read(harness) + '\nconst sample = RunHarness.prototype._sample;' +
      '\nRunHarness.prototype._sample = function () { sample.call(this); this.totalDriftMs = 0; };');
    assert.throws(() => driftProbe(mutant.RunHarness), /drift not accumulated/);
    t.diagnostic("runharness: drift reset mutant killed");
  });
  await check("planner", async () => {
    moduleProbe(UtilityGoalPlanner);
    const mutant = await load(planner, read(planner) + '\nUtilityGoalPlanner.prototype._strictModuleErrors = () => false;');
    assert.throws(() => moduleProbe(mutant.UtilityGoalPlanner), /canRun swallowed/);
    t.diagnostic("goal-planner: swallowed canRun mutant killed");
  });
}

async function audit() {
  const base = "d33a4ab", end = "15394e0";
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const blob = (rev, file) => git("cat-file", "blob", rev + ":" + file);
  const stats = git("diff", "--numstat", base, end, "--", src).trim().split("\n").map(row => row.split("\t"));
  eq(stats, [["43", "6", clear], ["32", "2", planner], ["60", "3", harness]]);
  stats.forEach(([a, d], i) => ok(+a - +d <= [45, 45, 70][i]));
  eq(git("diff", "--name-only", base, end).trim().split("\n"), [clear, planner, harness]);
  const frozen = ["progression", "selftest", "actions", "insurance"].map(n => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, end, "--", ...frozen), "");
  const ow = src + "stages/overworld/", nether = src + "stages/nether/";
  const portal = ow + "portal.js", cast = ow + "speedrun-cast.js", econ = nether + "economy-turbo.js";
  eq(git("diff", base, end, "--", "agent/test/", portal, cast, econ, ow + "lava-mold.js", ow + "shoreline.js",
    nether + "equipment.js", nether + "expedition.js", nether + "travel.js", src + "combat-reflex.js",
    src + "nether-safety.js", src + "stepctl.js", src + "fire-utils.js"), "");
  const body = blob(end, portal);
  for (const name of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe",
    "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"])
    assert.match(body, new RegExp("\\bfunction\\s+" + name + "\\b"));
  eq([base, end].map(r => blob(r, econ).trimEnd().split("\n").length), [350, 350]);
  const code = blob(end, cast);
  eq(code, blob(base, cast));
  assert.match(code.split("\n")[699], /^export async function coolStarterPadStep\(/);
  eq(code.match(/^import .*$/gm), ['import { Vec3 } from "vec3";']);
  const api = await load(cast, code), plan = api.SPEEDRUN_MOLD_PLAN;
  eq(Object.keys(api).length, 18);
  const deepFrozen = o => !o || typeof o !== "object" || Object.isFrozen(o) && Object.values(o).every(deepFrozen);
  ok(plan.frame.length && plan.phases.length && deepFrozen(plan));
  eq(plan, (await load(cast, blob(base, cast))).SPEEDRUN_MOLD_PLAN);
  const lines = git("diff", "-U0", base, end, "--", src).split("\n");
  const added = lines.filter(s => /^\+(?!\+)/.test(s));
  eq([added.length, lines.filter(s => /^-(?!-)/.test(s)).length], [135, 11]);
  assert.doesNotMatch(added.join("\n"), /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d|\bnew\s+Vec3\s*\(/i);
  const self = fs.readFileSync(new URL(import.meta.url), "utf8");
  ok(self.split("\n").length - 1 <= 550); assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(|\b(?:listenerCount|getMaxListeners)\s*\(/);
  await flush(); eq(warnings, []);
}

// Keep the warning listener active for these five tests only, even with isolation=none.
describe("m2-clean-harness-1", () => {
  before(() => process.on("warning", onWarn));
  after(() => process.off("warning", onWarn));
  suite("[QA-1] import, config, SHA, clean boot, runtime guards and planner errors through main", checkRunner);
  suite("[QA-2] console sinks, checkpoint gates, drift, ticks and Markdown reports", checkHarness);
  suite("[QA-3] fallback phases, adapter absence, strict module failures and dev compatibility", checkPlanner);
  suite("[QA-4] three live passing probes must fail under their own in-memory mutations", checkMutants);
  test("[QA-5] fixed Git ranges, protected files, seed scan, source hygiene and warnings", audit);
});
