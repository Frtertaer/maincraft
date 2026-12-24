// m2b53-qa independent adversarial suite for pinned author range c0c2ad9..f3e9223 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`, ok = (b, m) => assert.ok(b, m);
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
const noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron, o.sneak, o.bal], [true, true, 0, [0, 0], 0, true]); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadMod(tag, transform) {
  const url = new URL(SURL.href + `?qa-m2b53-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}

const FLUID = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, EMPTY_NAME = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|nether_portal)$/;
function B(name, o = {}) {
  const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (EMPTY_NAME.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID.test(name) ? { level: lvl } : undefined, _properties: FLUID.test(name) ? { level: String(lvl) } : {} };
  b.getProperties = () => ({ ...b._properties });
  return b;
}
const AIR = B("air"), CAVE = B("cave_air"), STONE = B("stone"), LAVA = B("lava"), WATER = B("water"), FLOW = B("water", { level: 1 });
const withPos = (b, x, y, z) => Object.assign(Object.create(b), { position: new Vec3(x, y, z) });
const buCount = (bot) => (typeof bot.listenerCount === "function" ? bot.listenerCount("blockUpdate") : 0);
const ironDelta = (w) => { const it = w.item("iron_pickaxe"); return [it.used, it.durabilityUsed]; };
const actBal = (w) => w.ops.filter((o) => o === "activate").length === w.ops.filter((o) => o === "deactivate").length;
const ledgerSim = (w) => noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w), sneak: w.sneaksTrue.length, bal: actBal(w) });

const spyTimers = async (fn) => { const st = globalThis["setTimeout"], ct = globalThis["clearTimeout"], ids = new Set(); let created = 0, cleared = 0; const keep = st(() => {}, 30000); globalThis["setTimeout"] = (f, ms, ...a) => { const t = st(f, ms, ...a); ids.add(t); created += 1; return t; }; globalThis["clearTimeout"] = (t) => { if (ids.delete(t)) cleared += 1; return ct(t); }; try { return { r: await fn(), created, cleared, left: ids.size }; } finally { globalThis["setTimeout"] = st; globalThis["clearTimeout"] = ct; ct(keep); } };

function mkSim({ blocks, start, items, plain = false, hook = null }) {
  const events = [], logs = [], ops = [], sneaks = [], sneaksTrue = [], gotoLog = [], wet = [], waterClicks = [], scoops = [];
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, item = (n) => items.find((i) => i.name === n);
  let simNow = 0, rejectSleep = 0, sleepRejectCount = 0; const sched = [], at = (t, fn) => sched.push({ t, fn });
  const flushDue = () => { let moved = true; while (moved) { moved = false; for (const e of [...sched]) if (e.t <= simNow) { sched.splice(sched.indexOf(e), 1); moved = true; e.fn(); } } };
  const sleep = async (ms) => { flushDue(); simNow += ms; await Promise.resolve(); };
  const bot = plain ? { _bu: [], on(ev, fn) { if (ev === "blockUpdate") this._bu.push(fn); }, removeListener(ev, fn) { if (ev === "blockUpdate") this._bu = this._bu.filter((f) => f !== fn); }, listenerCount() { return this._bu.length; } } : new EventEmitter();
  const consume = () => { const wb = item("water_bucket"); if (wb && wb.count > 0) wb.count -= 1; let bk = item("bucket"); if (!bk) { bk = { name: "bucket", count: 0 }; items.push(bk); } bk.count += 1; if (bot.heldItem?.name === "water_bucket") bot.heldItem = bk; };
  const emitBlock = (tx, ty, tz, oldB, newB) => { blocks.set(kk(tx, ty, tz), newB); const o = withPos(oldB, tx, ty, tz), n = withPos(newB, tx, ty, tz); if (plain) { for (const fn of [...bot._bu]) fn(o, n); } else bot.emit("blockUpdate", o, n); };
  Object.assign(bot, {
    entity: { position: v(...start), eyeHeight: 1.62, onGround: true },
    inventory: { items: () => items, slots: [] }, heldItem: null, _toolLock: false, _sneak: false,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : false),
    setControlState: (n, on) => { ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; sneaks.push(!!on); if (on) sneaksTrue.push(1); } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(worldAt(x, y, z), x, y, z); },
    lookAt: async (pt) => { bot._aim = pt; },
    equip: async (it) => { bot.heldItem = it; return true; },
  });
  bot.activateItem = async () => {
    const h = bot.heldItem?.name || "", aim = bot._aim; if (!aim) throw new Error("no aim");
    const tx = Math.floor(aim.x), ty = Math.floor(aim.y), tz = Math.floor(aim.z), k = kk(tx, ty, tz); ops.push("activate");
    if (h === "water_bucket") {
      waterClicks.push({ t: simNow, cell: k });
      const res = hook ? await hook({ tx, ty, tz, k, blocks, emitBlock, consume, at, item, items, worldAt, setReject: (n) => { rejectSleep = n; }, sim: () => simNow }) : null;
      if (res === false) events.push({ type: "place_miss", cell: k });
      else if (res === "custom") events.push({ type: "place_custom", cell: k });
      else { blocks.set(k, WATER); consume(); events.push({ type: "water_place", cell: k }); }
    } else if (h === "bucket") {
      const cur = worldAt(tx, ty, tz); scoops.push({ t: simNow, cell: k });
      if (cur.name === "water") { blocks.set(k, AIR); const bk = item("bucket"); bk.count -= 1; let wb = item("water_bucket"); if (!wb) { wb = { name: "water_bucket", count: 0 }; items.push(wb); } wb.count += 1; bot.heldItem = wb; events.push({ type: "water_scoop", cell: k }); }
      else throw new Error(`bucket at ${cur.name} ${k}`);
    } else throw new Error(`unexpected activate ${h}`);
    return true;
  };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const budget = { count: 0, used: 0, max: 2 }, state = {};
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async (ms) => { if (rejectSleep > 0) { rejectSleep -= 1; sleepRejectCount += 1; throw new Error("sleep reject"); } return sleep(ms); }, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: "unexpected " + cmd.type };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), bad = (q) => q.waterlogged || FLUID.test(q.name) || /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(q.name);
    if ([ty, ty + 1].some((yy) => bad(worldAt(tx, yy, tz)))) wet.push(kk(tx, ty, tz));
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, blocks, items, item, state, ctx, budget, events, gotoLog, wet, logs, ops, sneaks, sneaksTrue, waterClicks, scoops, worldAt, now: () => simNow, sleepRejects: () => sleepRejectCount };
}
function lakeSim({ borderXs = [2], wb = 1, plain = false, hook = null } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b), sources = [];
  for (let x = 0; x <= 4; x += 1) for (let z = 0; z <= 2; z += 1) { put(x, 60, z, LAVA); sources.push({ x, y: 60, z }); }
  for (const bx of borderXs) { put(bx, 61, 3, STONE); put(bx, 62, 3, CAVE); }
  for (let x = -1; x <= 6; x += 1) put(x, 60, 4, STONE);
  const items = [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: 0 }];
  const pool = { key: "qa-m2b53-lake", pos: { x: 2.5, y: 60, z: 4.5 }, sources };
  return { ...mkSim({ blocks, start: [2.5, 61, 4.5], items, plain, hook }), pool };
}
const runCool = (w) => S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
const mkRejectHook = () => { let once = false; return ({ at, sim, setReject }) => { if (!once) { once = true; at(sim() + 120, () => setReject(2)); } return false; }; };

const hook1a = () => { let fired = false; return ({ tx, ty, tz, emitBlock, consume, at }) => { if (fired) return false; fired = true; at(1400, () => emitBlock(tx, ty, tz, CAVE, FLOW)); at(1800, () => { consume(); emitBlock(tx, ty, tz, FLOW, WATER); }); return "custom"; }; };
const hook1b = () => ({ tx, ty, tz, emitBlock, consume, at }) => { at(2000, () => consume()); at(2800, () => emitBlock(tx, ty, tz, CAVE, WATER)); return "custom"; };
const hook3a = () => { let n = 0; return ({ tx, ty, tz, blocks, consume }) => { n += 1; if (n === 1) return false; blocks.set(kk(tx, ty, tz), WATER); consume(); return "custom"; }; };
const run1a = async (mod) => { const w = lakeSim({ borderXs: [2], hook: hook1a() }); const r = await mod.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s)); return { w, r, clicks: w.waterClicks.length, misses: w.logs.filter((l) => /cool miss/.test(l)).length, wb: w.item("water_bucket").count, cooled: !!r?.cooled }; };
const run1b = async (mod) => { const w = lakeSim({ borderXs: [2], hook: hook1b() }); const r = await mod.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s)); return { w, r, clicks: w.waterClicks.length, wb: w.item("water_bucket").count, cooled: !!r?.cooled }; };
const run3a = async (mod) => { const w = lakeSim({ borderXs: [2], hook: hook3a() }); const r = await mod.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s)); return { w, r, clicks: w.waterClicks.length, misses: w.logs.filter((l) => /cool miss/.test(l)).length, wb: w.item("water_bucket").count, cooled: !!r?.cooled }; };

suite("[QA-1] lake-bench #9 >1200ms confirmation / CONSUMED-PENDING (picks.length===1)", async (check) => {
  await check("(a) flowing water[1]@1400ms ignored; set_slot+water[0]@1800ms => 1 click, 0 cool miss, recovered", async () => {
    const w = lakeSim({ borderXs: [2], hook: hook1a() });
    const t = await spyTimers(() => runCool(w)), r = t.r;
    eq([r?.ok, r?.cooled, r?.acted], [true, true, true]);
    eq([w.waterClicks.length, w.waterClicks[0]?.cell], [1, "2,62,3"]);
    eq(w.logs.filter((l) => /cool miss/.test(l)).length, 0, `unexpected cool miss: ${w.logs.join(" | ")}`);
    ok(w.logs.some((l) => /recovered=true/.test(l)), `no recovered log: ${w.logs.join(" | ")}`);
    eq([w.item("water_bucket").count, w.item("bucket").count, w.scoops.length, w.events.filter((e) => e.type === "water_scoop").length], [1, 0, 1, 1]);
    eq([buCount(w.bot), t.created >= 2, t.created, t.cleared, t.left], [0, true, 2, 2, 0]);
    eq([w.gotoLog.length, w.budget.count, w.bot._sneak, w.bot._toolLock || false, w.ops.filter((o) => o.startsWith("ctl:sneak:")).every((o) => o === "ctl:sneak:false")], [0, 0, false, false, true]);
    ledgerSim(w);
  });
  await check("(b) CONSUMED-PENDING: set_slot@2000ms, block_change water[0]@2800ms in grace => 1 click, cooled, recovered", async () => {
    const w = lakeSim({ borderXs: [2], hook: hook1b() });
    const t = await spyTimers(() => runCool(w)), r = t.r;
    eq([r?.ok, r?.cooled, r?.acted], [true, true, true]);
    eq([w.waterClicks.length, w.waterClicks[0]?.cell], [1, "2,62,3"]);
    ok(w.logs.some((l) => /recovered=true/.test(l)), `no recovered log: ${w.logs.join(" | ")}`);
    eq([w.item("water_bucket").count, w.item("bucket").count, w.scoops.length], [1, 0, 1]);
    eq([buCount(w.bot), t.created >= 3, t.created, t.cleared, t.left], [0, true, 3, 3, 0]);
    eq([w.gotoLog.length, w.budget.count, w.bot._sneak, w.sneaksTrue.length], [0, 0, false, 0]);
    ledgerSim(w);
  });
});

suite("[QA-2] pause(240) grace + hostile preWater===2 (two buckets) matrix", async (check) => {
  await check("(a) NOT-CONSUMED to 2400ms, set_slot+water[0]@2520ms inside pause(240) => 1 click, spread/scoop/drain ok", async () => {
    const w = lakeSim({ borderXs: [2], hook: ({ tx, ty, tz, emitBlock, consume, at }) => { at(2520, () => { consume(); emitBlock(tx, ty, tz, CAVE, WATER); }); return "custom"; } });
    const t = await spyTimers(() => runCool(w)), r = t.r;
    eq([r?.ok, r?.cooled, r?.acted], [true, true, true]);
    eq([w.waterClicks.length, w.waterClicks[0]?.cell], [1, "2,62,3"]);
    ok(w.logs.some((l) => /cool miss .*invWater=1/.test(l)), `pause branch not exercised: ${w.logs.join(" | ")}`);
    ok(w.logs.some((l) => /recovered=true/.test(l)), `no recovered log: ${w.logs.join(" | ")}`);
    eq([w.item("water_bucket").count, w.item("bucket").count, w.scoops.length, w.events.filter((e) => e.type === "water_scoop").map((e) => e.cell), buCount(w.bot)], [1, 0, 1, ["2,62,3"], 0]);
    eq([t.created >= 2, t.created, t.cleared, t.left, w.budget.count, w.wet], [true, 2, 2, 0, 0, []]);
    ledgerSim(w);
  });
  await check("(b) NOT-CONSUMED to 2400ms, set_slot@2520ms, water[0]@3100ms in next 1200ms grace => 1 click, cooled", async () => {
    const w = lakeSim({ borderXs: [2], hook: ({ tx, ty, tz, emitBlock, consume, at }) => { at(2520, () => consume()); at(3100, () => emitBlock(tx, ty, tz, CAVE, WATER)); return "custom"; } });
    const t = await spyTimers(() => runCool(w)), r = t.r;
    eq([r?.ok, r?.cooled, r?.acted], [true, true, true]);
    eq([w.waterClicks.length, w.waterClicks[0]?.cell], [1, "2,62,3"]);
    ok(w.logs.some((l) => /cool miss .*invWater=1/.test(l)), `pause branch not exercised: ${w.logs.join(" | ")}`);
    eq([w.item("water_bucket").count, w.scoops.length, buCount(w.bot), t.created >= 3, t.created, t.cleared, t.left], [1, 1, 0, true, 3, 3, 0]);
    eq([w.budget.count, w.wet, w.sneaksTrue.length], [0, [], 0]);
    ledgerSim(w);
  });
  await check("(c1) HOSTILE preWater=2, picks=1: click consumes 1 (2->1), no landing => CONSUMED-PENDING, 0 retry, 2nd bucket intact", async () => {
    const w = lakeSim({ borderXs: [2], wb: 2, hook: ({ consume }) => { consume(); return "custom"; } });
    const r = await runCool(w);
    eq([r?.ok || false, /speedrun-cast: cool water did not land/.test(r?.message || "")], [false, true]);
    eq([w.waterClicks.length, w.item("water_bucket").count], [1, 1], `preWater=2 must not retry: clicks=${w.waterClicks.length} wb=${w.item("water_bucket").count}`);
    ledgerSim(w);
  });
  await check("(c2) HOSTILE preWater=2, picks=2: consumed 2->1 must not cross to 2nd border or spend 2nd bucket", async () => {
    const w = lakeSim({ borderXs: [1, 2], wb: 2, hook: ({ consume }) => { consume(); return "custom"; } });
    const r = await runCool(w);
    eq([r?.ok || false, /speedrun-cast: cool water did not land/.test(r?.message || "")], [false, true]);
    eq([w.waterClicks.length, w.waterClicks.map((c) => c.cell), w.item("water_bucket").count], [1, ["2,62,3"], 1], `preWater=2 crossed border/retried: clicks=${JSON.stringify(w.waterClicks)} wb=${w.item("water_bucket").count}`);
    ledgerSim(w);
  });
});

suite("[QA-3] single-pick NOT-CONSUMED retry, cap<=2, multi-pick, 0 leaks under throw/reject", async (check) => {
  await check("(a) picks=1: 1st click place_miss(invWater=1), 2nd same border lands => exactly 2 clicks, 1 miss log", async () => {
    const w = lakeSim({ borderXs: [2], hook: hook3a() });
    const t = await spyTimers(() => runCool(w)), r = t.r;
    eq([r?.ok, r?.cooled, r?.acted], [true, true, true]);
    eq([w.waterClicks.length, w.waterClicks.map((c) => c.cell), w.events.filter((e) => e.type === "place_miss").map((e) => e.cell)], [2, ["2,62,3", "2,62,3"], ["2,62,3"]]);
    eq(w.logs.filter((l) => /cool miss .*actual=cave_air\[0\] invWater=1/.test(l)).length, 1, `miss logs: ${w.logs.join(" | ")}`);
    eq([w.item("water_bucket").count, w.scoops.length, buCount(w.bot), t.created >= 2, t.created, t.cleared, t.left], [1, 1, 0, true, 2, 2, 0]);
    eq([w.budget.count, w.wet, w.sneaksTrue.length], [0, [], 0]);
    ledgerSim(w);
  });
  await check("(b) picks=1 all-miss: strictly 2 clicks (not 3), 2 miss logs, fail, water_bucket=1", async () => {
    const w = lakeSim({ borderXs: [2], hook: () => false });
    const t = await spyTimers(() => runCool(w)), r = t.r;
    eq([r?.ok || false, /speedrun-cast: cool water did not land/.test(r?.message || "")], [false, true]);
    eq([w.waterClicks.length, w.waterClicks.map((c) => c.cell)], [2, ["2,62,3", "2,62,3"]]);
    eq([w.logs.filter((l) => /cool miss .*invWater=1/.test(l)).length, w.item("water_bucket").count, w.item("bucket").count], [2, 1, 0]);
    eq([buCount(w.bot), t.created >= 4, t.created, t.cleared, t.left, w.budget.count, w.wet], [0, true, 4, 4, 0, 0, []]);
    ledgerSim(w);
  });
  await check("(c) 3 candidate borders all-miss: picks[0],picks[1] clicked, 3rd border untouched, strictly 2 clicks", async () => {
    const w = lakeSim({ borderXs: [1, 2, 3], hook: () => false });
    const r = await runCool(w);
    eq([r?.ok || false, /speedrun-cast: cool water did not land/.test(r?.message || "")], [false, true]);
    eq([w.waterClicks.length, w.waterClicks.map((c) => c.cell)], [2, ["2,62,3", "1,62,3"]]);
    ok(!w.waterClicks.some((c) => c.cell === "3,62,3"), "3rd border was touched");
    eq([w.item("water_bucket").count, w.logs.filter((l) => /cool miss/.test(l)).length], [1, 2]);
    ledgerSim(w);
  });
  await check("(d) 0 listener/timer leaks on EventEmitter(.off) and plain(.on/.removeListener) for activate throw & sleep reject", async () => {
    for (const mode of ["ee", "plain"]) {
      const we = lakeSim({ borderXs: [2], plain: mode === "plain" });
      we.bot.activateItem = async () => { we.ops.push("activate"); throw new Error("activate reject"); };
      const te = await spyTimers(() => runCool(we));
      eq([te.r?.ok || false, buCount(we.bot), te.created, te.cleared, te.left, actBal(we), we.bot._sneak, we.bot._toolLock || false, we.sneaksTrue.length, we.ops.filter((o) => o === "activate").length], [false, 0, 0, 0, 0, true, false, false, 0, 1], `${mode} activate throw`);
      const ws = lakeSim({ borderXs: [2], plain: mode === "plain", hook: mkRejectHook() });
      const ts = await spyTimers(() => runCool(ws));
      ok(ts.created >= 2 && ts.created === ts.cleared && ts.left === 0, `${mode} sleep reject timers c=${ts.created} x=${ts.cleared} l=${ts.left}`);
      eq([ws.bot.listenerCount ? buCount(ws.bot) : 0, actBal(ws), ws.bot._sneak, ws.bot._toolLock || false, ws.sneaksTrue.length, ws.sleepRejects() >= 1], [0, true, false, false, 0, true], `${mode} sleep reject`);
      ledgerSim(ws);
    }
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) disable 2nd 1200ms window => QA-1a (1800ms delayed, 1 click, 0 miss) breaks", async () => {
    const M = await loadMod("neg-a", (s) => rep(s, "if (invWater >= preWater && invWater >= 1) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))", "if (invWater >= preWater && invWater >= 1) { if (false)"));
    const b = await run1a(S), m = await run1a(M);
    eq([b.clicks, b.misses, b.cooled], [1, 0, true]);
    eq([m.clicks, m.misses, m.cooled], [2, 1, true], `mutant A metrics suspect: ${JSON.stringify({ c: m.clicks, mi: m.misses, co: m.cooled })}`);
  });
  await check("(b) disable CONSUMED-PENDING grace wait => QA-1b (set_slot@2000, water@2800, 1 click) breaks", async () => {
    const M = await loadMod("neg-b", (s) => rep(s, "if (pending) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))", "if (pending) { if (false)"));
    const b = await run1b(S), m = await run1b(M);
    eq([b.clicks, b.cooled, b.wb], [1, true, 1]);
    eq([m.clicks, m.cooled, m.wb], [1, false, 0]);
    assert.ok(/speedrun-cast: cool water did not land/.test(m.r?.message || ""), `mutant B msg ${m.r?.message}`);
  });
  await check("(c) disable single-pick retry (picks.length===1) => QA-3a (miss then success, 2 clicks) breaks", async () => {
    const M = await loadMod("neg-c", (s) => rep(s, "if (picks.length === 1 && invWater >= 1 && i + 1 < 2) continue;", "if (false) continue;"));
    const b = await run3a(S), m = await run3a(M);
    eq([b.clicks, b.misses, b.cooled, b.wb], [2, 1, true, 1]);
    eq([m.clicks, m.cooled, m.wb], [1, false, 1]);
    assert.ok(/speedrun-cast: cool water did not land/.test(m.r?.message || ""), `mutant C msg ${m.r?.message}`);
  });
});

suite("[QA-5] immutable git audit c0c2ad9..f3e9223, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "c0c2ad9", author = "f3e9223";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +10/-4 (net+6<=25, 626<=645 lines, 18 exports), +10/-4 :569-582 audited, defaults/anchors preserved, 0 diff untouched/frozen", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["10", "4", cast]]);
    ok(10 - 4 === 6 && 10 - 4 <= 25, "net budget");
    const src = git("show", `${author}:${cast}`), n = lines(src); eq([n, n <= 645], [626, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18); for (const nm of names) ok(nm in S, `export missing ${nm}`);
    eq([S.SPEEDRUN_REACH, S.EYE_STAND, S.EYE_SNEAK], [4.0, 1.62, 1.27]);
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(git("show", `${base}:${cast}`)));
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN not frozen");
    const wws = (s) => s.slice(s.indexOf("async function waitWaterSource"), s.indexOf("function standCells"));
    ok(wws(src).includes("maxMs = 1200, stepMs = 120"), "waitWaterSource defaults changed"); eq(wws(src), wws(git("show", `${base}:${cast}`)), "waitWaterSource body changed");
    ok(src.includes("if (onUpd && offName)") && src.includes("for (const t of timers) clearTimeout(t); timers.clear();"), "waitWaterSource finally cleanup missing");
    for (const tok of ["if (rawSources < 14 || sources.length < 10)", "if (sc.stalls >= 3)", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "phase0SealCell", "out.truncated = head < queue.length;", "const pts =", "slice(0, 3)"]) ok(src.includes(tok), `anchor missing: ${tok}`);
    const region = src.split("\n").slice(568, 582).join("\n");
    for (const tok of ["for (let i = 0; i < 2 && !pick", "const preWater = itemCount(bot, \"water_bucket\")", "let invWater = itemCount(bot, \"water_bucket\"), pending = false;", "if (invWater >= preWater && invWater >= 1)", "if (pending)", "await pause(ctx, 240)", "if (picks.length === 1 && invWater >= 1 && i + 1 < 2) continue;"]) ok(region.includes(tok), `:569-582 region missing ${tok}`);
    const dFile = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dFile.filter((l) => /^\+(?!\+)/.test(l)), removed = dFile.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [10, 4]);
    ok(removed.some((l) => l.includes("for (let i = 0; i < picks.length && !pick")) && removed.some((l) => l.includes("invWater >= 1 && i + 1 < picks.length) continue; if (!isWaterSource")), "removed lines not the expected 4-line preflight/retry block");
    const econ = "agent/src/stages/nether/economy-turbo.js";
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|sneak\s*=\s*true|setControlState\("sneak", true\)|\b(?:103|105|107|108|109|110),6[0-5],18[6-9]\b|\b105,65,189\b/);
    eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    assert.ok(ledger.length >= 9, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal], [true, true, 0, [0, 0], 0, true]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"f3e9223"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
