// m2b54-qa independent adversarial suite for pinned author range b428709..d7b8479 (TEMP_SAME_FAMILY_QA)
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
const noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron, o.sneak, o.bal, o.listen], [true, true, 0, [0, 0], 0, true, 0]); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadMod(tag, transform = (s) => s) {
  const url = new URL(SURL.href + `?qa-m2b54-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass|fire)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), LAVA = B("lava"), FIRE = B("fire");
const mkItems = ({ wb = 1, bk = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: 0 }, { name: "flint_and_steel", count: 0 }, { name: "cobblestone", count: 0 }];
const actBal = (w) => w.ops.filter((o) => o === "activate").length === w.ops.filter((o) => o === "deactivate").length;
const ledgerSim = (w) => noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: [w.item("iron_pickaxe").used, w.item("iron_pickaxe").durabilityUsed], sneak: w.sneakTrue.length, bal: actBal(w), listen: w.listeners() });

function mkSim({ blocks, items, start, place = null }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter(), logs = [], ops = [], gotoLog = [], wet = [], events = [], sneakTrue = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, state = {}, budget = { count: 0, used: 0, max: 2 };
  const item = (n) => items.find((i) => i.name === n && i.count > 0), addItem = (n) => { let it = items.find((i) => i.name === n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; }, takeItem = (n) => { const it = item(n); if (!it) return false; it.count -= 1; return true; };
  Object.assign(bot, {
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true },
    inventory: { items: () => items, slots: [] }, heldItem: null, _sneak: false, _toolLock: false,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = worldAt(x, y, z); return Object.assign(Object.create(b), { position: v(x, y, z) }); },
    lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; }, placeBlock: async () => true,
  });
  bot.activateItem = async () => {
    const h = bot.heldItem?.name || "", aim = bot._aim; if (!aim) throw new Error("no aim"); ops.push("activate");
    if (h === "water_bucket") {
      if (!place) throw new Error("unexpected water place");
      const fc = v(...place.face); ok(aim.distanceTo(fc) < 1e-6, `aim miss face ${aim} ${fc}`);
      blocks.set(kk(...place.wc), WATER); for (const c of place.extra || []) blocks.set(kk(...c), WATER);
      takeItem("water_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "water_place", cell: kk(...place.wc), stateCast: state._speedrunCast }); return true;
    }
    if (h === "bucket") {
      const tx = Math.floor(aim.x), ty = Math.floor(aim.y), tz = Math.floor(aim.z), k = kk(tx, ty, tz), cur = worldAt(tx, ty, tz);
      if (cur.name === "water") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("water_bucket"); events.push({ type: "water_scoop", cell: k, stateCast: state._speedrunCast }); return true; }
      if (cur.name === "lava") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("lava_bucket"); events.push({ type: "lava_scoop", cell: k, stateCast: state._speedrunCast }); return true; }
      throw new Error(`bucket at ${cur.name} ${k}`);
    }
    throw new Error(`unexpected activate ${h}`);
  };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type !== "goto") return { ok: false, message: "unexpected " + cmd.type };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item: (n) => items.find((i) => i.name === n), listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0) };
}

const ORIENTS = [{ ux: 1, uz: 0, wx: 0, wz: 1 }, { ux: 0, uz: 1, wx: -1, wz: 0 }, { ux: -1, uz: 0, wx: 0, wz: -1 }, { ux: 0, uz: -1, wx: 1, wz: 0 }];
const siteCell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const siteObj = (o) => Object.assign({ ox: -30, oy: 61, oz: -45, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 61, needed: 10, blockedKeys: new Set() }, o);
const withCast = (w, site, poolKey, extra = {}) => { w.state._speedrunCast = Object.assign({ poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] }, extra); return w.state._speedrunCast; };

function mkPhaseWorld(phaseIdx, oriIdx, fallback = false) {
  const c = phaseIdx === 0 ? 1 : 2, side = c === 1 ? 1 : -1, site = siteObj({ ...ORIENTS[oriIdx], key: `qa-phase-${phaseIdx}-${oriIdx}` }), blocks = new Map(), put = (u, vv, w, b) => { const q = siteCell(site, [u, vv, w]); blocks.set(kk(q.x, q.y, q.z), b); return q; };
  const ph = S.SPEEDRUN_MOLD_PLAN.phases[phaseIdx], pc = new Set(ph.cells.map((a) => a.join(",")));
  for (const uv of S.SPEEDRUN_MOLD_PLAN.frame) if (!pc.has(uv.join(","))) put(uv[0], uv[1], uv[2], OBS);
  put(c, 0, 1, STONE); put(c, 0, 0, STONE); put(c + side, 0, 0, OBS); put(c + side, 0, 1, fallback ? AIR : STONE); put(c + side, 0, 2, LAVA);
  if (!fallback) put(c + side, 0, -1, STONE);
  const ref0 = siteCell(site, [c, 4, -2]); blocks.set(kk(ref0.x, ref0.y, ref0.z), STONE);
  const wc = siteCell(site, ph.water), col = []; for (let vv = 1; vv <= 4; vv += 1) col.push(siteCell(site, [c, vv, 0]));
  const cur = siteCell(site, [c, 1, 1]), s1 = siteCell(site, [c + side, 1, 1]), s3 = siteCell(site, [c + side, 1, -1]);
  const place = { wc: [wc.x, wc.y, wc.z], extra: col.map((q) => [q.x, q.y, q.z]), face: [ref0.x + 0.5 + site.wx * 0.5, ref0.y + 0.5, ref0.z + 0.5 + site.wz * 0.5] };
  const w = mkSim({ blocks, items: mkItems({ wb: 1, bk: 0 }), start: [cur.x + 0.5, cur.y, cur.z + 0.5], place });
  const pool = { key: `${site.key}-pool`, pos: { x: cur.x, y: cur.y, z: cur.z }, sources: [] };
  const sc = withCast(w, site, pool.key, { phaseIdx, cellIdx: 0 });
  return { w, site, pool, sc, c, side, cur, s1, s3, wc, col };
}
async function runPhase(mod, phaseIdx, oriIdx, fallback = false) {
  const x = mkPhaseWorld(phaseIdx, oriIdx, fallback), w = x.w, pre = S.speedrunBfsReachable(w.bot, w.bot.entity.position, 420);
  const hops1 = pre.get(kk(x.s1.x, x.s1.y, x.s1.z))?.hops, hops3 = pre.get(kk(x.s3.x, x.s3.y, x.s3.z))?.hops;
  const r = await mod.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx), p = w.bot.entity.position;
  return { ...x, pre, hops1, hops3, r, budget: w.budget.count, goto: w.gotoLog.slice(), safeAtPos: S.speedrunFootSafe(w.bot, p.x, p.y, p.z), bfsAtPos: S.speedrunBfsReachable(w.bot, w.bot.entity.position, 420).size, safeS1: S.speedrunFootSafe(w.bot, x.s1.x, x.s1.y, x.s1.z), safeCur: S.speedrunFootSafe(w.bot, x.cur.x, x.cur.y, x.cur.z), bfsCur: S.speedrunBfsReachable(w.bot, { x: x.cur.x, y: x.cur.y, z: x.cur.z }, 420).size };
}

suite("[QA-1] proactive predictedWaterKeys/standSafeAfterWater filter in placePhaseWater (phase/axis/sign matrix + fallback)", async (check) => {
  await check("(a) phase0/phase1 x all 4 orientations, negative coords: CUR filtered, S1(h1) chosen over S3(h3), 1 goto, S1 safe + BFS>0 post-waterfall", async () => {
    for (const phaseIdx of [0, 1]) for (let oriIdx = 0; oriIdx < 4; oriIdx += 1) {
      const m = await runPhase(S, phaseIdx, oriIdx), lab = `phase${phaseIdx}/ori${oriIdx}`;
      eq([m.hops1, m.hops3], [1, 3], `${lab} pre-water BFS hops`);
      eq([m.r.ok, m.r.acted, m.r.done, m.r.fallback, m.r.reason], [true, true, false, false, "speedrun-water"], lab);
      eq(m.goto, [{ x: m.s1.x + 0.5, y: m.s1.y, z: m.s1.z + 0.5 }], `${lab} must step to hop-1 S1`);
      eq([m.budget, m.w.item("water_bucket").count, m.w.item("bucket").count], [1, 0, 1], lab);
      ok(m.w.events.some((e) => e.type === "water_place" && e.cell === kk(m.wc.x, m.wc.y, m.wc.z)), `${lab} wc not placed`);
      eq(m.col.map((q) => m.w.worldAt(q.x, q.y, q.z).name), ["water", "water", "water", "water"], `${lab} waterfall column missing`);
      eq([m.w.worldAt(m.wc.x, m.wc.y, m.wc.z).name, m.safeAtPos, m.bfsAtPos > 0, m.safeS1, m.safeCur, m.bfsCur], ["water", true, true, true, false, 0], lab);
      eq([m.w.wet, m.w.sneakTrue.length, actBal(m.w), m.w.bot._toolLock || false, m.w.listeners()], [[], 0, true, false, 0], lab);
      ledgerSim(m.w);
    }
  });
  await check("(b) fallback when safe.length===0: placePhaseWater falls back to stands, places water, acted=true, gotoBudget<=2, no crash", async () => {
    for (const [phaseIdx, oriIdx] of [[0, 0], [1, 2]]) {
      const f = await runPhase(S, phaseIdx, oriIdx, true), lab = `fallback phase${phaseIdx}/ori${oriIdx}`;
      eq([f.r.ok, f.r.acted, f.r.reason], [true, true, "speedrun-water"], lab);
      ok(f.budget <= 2 && f.budget === 0, `${lab} budget ${f.budget}`);
      eq(f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, "water", lab);
      ok(f.w.events.some((e) => e.type === "water_place" && e.cell === kk(f.wc.x, f.wc.y, f.wc.z)), `${lab} water_place missed`);
      eq([f.safeAtPos, f.safeS1], [false, false], `${lab} fixture safe list was not empty`);
      eq([f.w.wet, f.w.sneakTrue.length, actBal(f.w), f.w.bot._toolLock || false, f.w.listeners()], [[], 0, true, false, 0], lab);
      ledgerSim(f.w);
    }
  });
});

function mkStepOffWorld({ banC = true } = {}) {
  const site = siteObj({ ox: 10, oy: 62, oz: 10, key: "qa-stepoff" }), blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = 5; x <= 10; x += 1) for (let z = 5; z <= 9; z += 1) put(x, 61, z, STONE);
  put(10, 61, 10, STONE); put(11, 61, 10, STONE); put(10, 61, 11, STONE);
  put(9, 62, 10, WATER); put(11, 62, 13, LAVA);
  const wc = siteCell(site, [1, 4, -1]); put(wc.x, wc.y, wc.z, WATER);
  const w = mkSim({ blocks, items: mkItems({ wb: 1, bk: 1 }), start: [10.5, 62, 10.5] });
  const pool = { key: "qa-stepoff-pool", pos: { x: 10.5, y: 62, z: 10.5 }, sources: [] };
  const sc = withCast(w, site, pool.key, { banned: banC ? { [kk(10, 62, 11)]: Date.now() + 90000 } : {} });
  return { w, site, pool, sc, wc, A: { x: 10, y: 62, z: 9 }, B: { x: 11, y: 62, z: 10 }, C: { x: 10, y: 62, z: 11 }, D: { x: 11, y: 62, z: 11 } };
}
async function runStepOff1(mod, opts = {}) {
  const x = mkStepOffWorld(opts), w = x.w, pre = S.speedrunBfsReachable(w.bot, w.bot.entity.position, 420);
  const r = await mod.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
  return { ...x, pre, r, budget: w.budget.count, goto: w.gotoLog.slice(), stalls: x.sc.stalls, same: w.state._speedrunCast === x.sc, isNull: w.state._speedrunCast === null, pos: w.bot.entity.position.clone() };
}
function mkStallWorld({ stalls = 0, fire = false } = {}) {
  const site = siteObj({ ox: 10, oy: 62, oz: 10, key: "qa-stall" }), blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  put(10, 61, 10, STONE); put(11, 61, 11, STONE); put(9, 62, 10, fire ? FIRE : LAVA);
  const wc = siteCell(site, [1, 4, -1]); put(wc.x, wc.y, wc.z, WATER);
  const w = mkSim({ blocks, items: mkItems({ wb: 0, bk: 1 }), start: [10.5, 62, 10.5] });
  const pool = { key: "qa-stall-pool", pos: { x: 10.5, y: 62, z: 10.5 }, sources: [] };
  const sc = withCast(w, site, pool.key, { stalls });
  return { w, site, pool, sc, wc, safe: { x: 11, y: 62, z: 11 } };
}
const resetU = (w) => { w.bot.entity.position = v(10.5, 62, 10.5); w.budget.count = 0; w.budget.used = 0; };

suite("[QA-2] reactive nearestSafeStepOff + speedrun-resume-stepoff at bfs=0, stalls cap, liveLava=0, BFS invariant", async (check) => {
  await check("(a) picks lava-reachable B over lexicographically smaller A, ignores banned C & unsafe D; next tick scoops lava", async () => {
    const x = mkStepOffWorld({ banC: true }), w = x.w, sc = x.sc, pre = S.speedrunBfsReachable(w.bot, w.bot.entity.position, 420);
    eq([pre.size, pre.truncated, pre.has(kk(10, 62, 10))], [0, false, false]);
    ok(kk(x.A.x, x.A.y, x.A.z).localeCompare(kk(x.B.x, x.B.y, x.B.z)) < 0, "fixture A key must sort before B");
    ok(Math.abs(x.B.x - 10) + Math.abs(x.B.y - 62) + Math.abs(x.B.z - 10) === 1, "fixture B must be a d=1 neighbor");
    const bA = S.speedrunBfsReachable(w.bot, { x: x.A.x, y: x.A.y, z: x.A.z }, 420), bB = S.speedrunBfsReachable(w.bot, { x: x.B.x, y: x.B.y, z: x.B.z }, 420);
    ok(bA.size > 20 && bB.size < 10, `fixture BFS sizes A=${bA.size} B=${bB.size}`);
    ok(sc.banned[kk(x.C.x, x.C.y, x.C.z)] > Date.now(), "fixture C must be banned in sc.banned");
    eq([S.speedrunFootSafe(w.bot, x.C.x, x.C.y, x.C.z), S.speedrunFootSafe(w.bot, x.D.x, x.D.y, x.D.z)], [true, false], "fixture C safe / D unsafe");
    const r1 = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx), bT = { x: x.B.x + 0.5, y: x.B.y, z: x.B.z + 0.5 };
    eq([r1.ok, r1.acted, r1.done, r1.fallback, r1.reason], [true, true, false, false, "speedrun-resume-stepoff"]);
    eq(w.gotoLog, [bT]);
    eq([w.budget.count, sc.stalls, w.state._speedrunCast === sc, w.wet, w.sneakTrue.length], [1, 1, true, [], 0]);
    ok(w.bot.entity.position.distanceTo(v(bT.x, bT.y, bT.z)) < 1e-9, "bot not at B");
    ok(!w.gotoLog.some((g) => [x.C, x.D, x.A].some((q) => Math.floor(g.x) === q.x && Math.floor(g.y) === q.y && Math.floor(g.z) === q.z)), "went to C/D/A");
    ledgerSim(w);
    w.budget.count = 0; w.budget.used = 0;
    const r2 = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
    eq([r2.ok, r2.acted, r2.reason, w.item("lava_bucket").count, w.item("bucket").count, w.item("water_bucket").count, w.budget.count], [true, true, "speedrun-scoop", 1, 0, 1, 0]);
    eq(w.events.filter((e) => e.type === "lava_scoop").map((e) => e.cell), [kk(11, 62, 13)]);
    ok(w.gotoLog.length === 1 && !w.gotoLog.some((g) => [x.C, x.D, x.A].some((q) => Math.floor(g.x) === q.x && Math.floor(g.y) === q.y && Math.floor(g.z) === q.z)), "tick2 went to C/D/A");
    eq([w.state._speedrunCast === sc, sc.stalls, w.wet, w.sneakTrue.length], [true, 0, [], 0]);
    ledgerSim(w);
  });
  await check("(b) stalls<2 cap: two stepoffs preserve site; 3rd tick does not stepoff, recovers phase water, clears state, no-lava", async () => {
    const x = mkStallWorld(), w = x.w, sc = x.sc, sT = { x: 11.5, y: 62, z: 11.5 };
    const r1 = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
    eq([r1.reason, sc.stalls, w.state._speedrunCast === sc, w.gotoLog, w.budget.count], ["speedrun-resume-stepoff", 1, true, [sT], 1]);
    ledgerSim(w);
    resetU(w);
    const r2 = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
    eq([r2.reason, sc.stalls, w.state._speedrunCast === sc, w.gotoLog.length, w.budget.count, w.gotoLog.at(-1)], ["speedrun-resume-stepoff", 2, true, 2, 1, sT]);
    ledgerSim(w);
    resetU(w);
    const actBefore = w.ops.filter((o) => o === "activate").length;
    const r3 = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
    eq([r3.ok, r3.acted, r3.fallback, r3.reason, sc.stalls, w.state._speedrunCast], [false, false, true, "speedrun-resume-no-lava", 2, null]);
    eq([w.item("water_bucket").count, w.item("bucket").count, w.worldAt(x.wc.x, x.wc.y, x.wc.z).name, w.budget.count, w.gotoLog.length, w.gotoLog.at(-1)], [1, 0, "air", 1, 3, sT]);
    ok(w.events.some((e) => e.type === "water_scoop" && e.cell === kk(x.wc.x, x.wc.y, x.wc.z) && e.stateCast === sc), "scoop event missing or state cleared too early");
    eq([w.ops.filter((o) => o === "activate").length, actBefore + 1, w.wet, w.sneakTrue.length, actBal(w), w.bot._toolLock || false, w.listeners()], [actBefore + 1, actBefore + 1, [], 0, true, false, 0]);
    ledgerSim(w);
  });
  await check("(c) liveLava=0 & bfs=0: tick 1 recovers phase water directly, zero stepoff ticks", async () => {
    const x = mkStallWorld({ fire: true }), w = x.w, sc = x.sc, pre = S.speedrunBfsReachable(w.bot, w.bot.entity.position, 420);
    eq([pre.size, pre.truncated, pre.has(kk(10, 62, 10))], [0, false, false]);
    const r = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
    eq([r.ok, r.acted, r.fallback, r.reason, sc.stalls, w.state._speedrunCast], [false, false, true, "speedrun-resume-no-lava", 0, null]);
    eq([w.item("water_bucket").count, w.item("bucket").count, w.worldAt(x.wc.x, x.wc.y, x.wc.z).name, w.budget.count, w.gotoLog], [1, 0, "air", 1, [{ x: 11.5, y: 62, z: 11.5 }]]);
    ok(w.events.some((e) => e.type === "water_scoop" && e.cell === kk(x.wc.x, x.wc.y, x.wc.z) && e.stateCast === sc), "scoop event missing or state cleared too early");
    eq([w.wet, w.sneakTrue.length, actBal(w), w.bot._toolLock || false, w.listeners()], [[], 0, true, false, 0]);
    ok(w.logs.some((l) => /liveLava=0 bfsSize=0/.test(l)), `missing liveLava=0 log: ${w.logs.join(" | ")}`);
    ledgerSim(w);
  });
  await check("(d) speedrunBfsReachable invariant: unsafe start returns empty,false, never injects curKey", () => {
    const x = mkStallWorld({ fire: true }), bot = x.w.bot;
    eq(S.speedrunFootSafe(bot, 10, 62, 10), false);
    const b = S.speedrunBfsReachable(bot, bot.entity.position, 420), inv = S.speedrunBfsReachable({ entity: null }, null, 5), inv2 = S.speedrunBfsReachable(bot, null, 5);
    eq([b.size, b.truncated, b.has(kk(10, 62, 10))], [0, false, false]);
    eq([inv.size, inv.truncated, inv2.size, inv2.truncated, inv2.has(kk(10, 62, 10))], [0, false, 0, false, false]);
  });
});

suite("[QA-3] recoverWaterBucket at bfs=0/null: safeRoot rebind + isolation safeRoot=null edge", async (check) => {
  await check("(a) bfs=0: rebinds BFS to safeRoot, scoops phase water (water_bucket=1, wc=air), clears state only after recovery", async () => {
    const x = mkStallWorld({ stalls: 2 }), w = x.w, sc = x.sc;
    const r = await S.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx);
    eq([r.ok, r.acted, r.fallback, r.reason, sc.stalls, w.state._speedrunCast], [false, false, true, "speedrun-resume-no-lava", 2, null]);
    eq([w.item("water_bucket").count, w.item("bucket").count, w.worldAt(x.wc.x, x.wc.y, x.wc.z).name], [1, 0, "air"]);
    eq([w.gotoLog, w.budget.count, w.budget.max <= 2], [[{ x: 11.5, y: 62, z: 11.5 }], 1, true]);
    ok(w.events.some((e) => e.type === "water_scoop" && e.cell === kk(x.wc.x, x.wc.y, x.wc.z) && e.stateCast === sc), "state cleared before recovery");
    eq([w.wet, w.sneakTrue.length, actBal(w), w.bot._toolLock || false, w.listeners(), w.ops.filter((o) => o === "ctl:sneak:false").length > 0], [[], 0, true, false, 0, true]);
    ledgerSim(w);
  });
  await check("(b) safeRoot=null isolation: dead-end resume throws no TypeError, injects no unsafe curKey, 0 wet/goto, clean reset", async () => {
    const site = siteObj({ ox: 10, oy: 62, oz: 10, key: "qa-isolated" }), blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
    put(10, 61, 10, STONE); put(9, 62, 10, FIRE);
    const wc = siteCell(site, [1, 4, -1]); put(wc.x, wc.y, wc.z, WATER);
    const w = mkSim({ blocks, items: mkItems({ wb: 0, bk: 1 }), start: [10.5, 62, 10.5] });
    for (let dx = -2; dx <= 2; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -2; dz <= 2; dz += 1) if ((dx || dy || dz) && S.speedrunFootSafe(w.bot, 10 + dx, 62 + dy, 10 + dz)) assert.fail(`isolation violated at ${dx},${dy},${dz}`);
    const pool = { key: "qa-iso-pool", pos: { x: 10.5, y: 62, z: 10.5 }, sources: [] };
    const sc = withCast(w, site, pool.key, { stalls: 2 });
    const r = await S.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
    eq([r.ok, r.acted, r.fallback, r.reason, w.state._speedrunCast === null, w.item("water_bucket").count, w.item("bucket").count, w.worldAt(wc.x, wc.y, wc.z).name], [false, false, true, "speedrun-resume-no-lava", true, 0, 1, "water"]);
    eq([w.budget.count, w.gotoLog, w.wet, w.sneakTrue.length, actBal(w), w.bot._toolLock || false, w.listeners()], [0, [], [], 0, true, false, 0]);
    const b = S.speedrunBfsReachable(w.bot, w.bot.entity.position, 420);
    eq([b.size, b.truncated, b.has(kk(10, 62, 10))], [0, false, false]);
    ledgerSim(w);
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) disable standSafeAfterWater filter -> QA-1a breaks (picks unsafe CUR, 0 goto, post-waterfall bfs=0)", async () => {
    const A = 'const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);';
    const M = await loadMod("neg-a", (s) => rep(s, A, 'const list = stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);'));
    const b = await runPhase(S, 0, 0), m = await runPhase(M, 0, 0);
    eq([b.r.acted, b.r.reason, b.goto, b.budget, b.safeAtPos, b.bfsAtPos > 0, b.safeCur, b.bfsCur], [true, "speedrun-water", [{ x: b.s1.x + 0.5, y: b.s1.y, z: b.s1.z + 0.5 }], 1, true, true, false, 0]);
    eq([m.r.acted, m.r.reason, m.goto, m.budget, m.safeAtPos, m.bfsAtPos, m.safeCur, m.w.events.some((e) => e.type === "water_place")], [true, "speedrun-water", [], 0, false, 0, false, true]);
  });
  await check("(b1) disable speedrun-resume-stepoff branch -> QA-2a wipes site on tick 1 (no-lava, state null, 0 goto)", async () => {
    const A = 'if (missingFrame > 0 && live.length > 0 && bfs.size === 0 && (Number(sc.stalls) || 0) < 2) { const step = nearestSafeStepOff(bot, sc.banned || sc.standBans, live);';
    const M = await loadMod("neg-b1", (s) => rep(s, A, 'if (false) { const step = nearestSafeStepOff(bot, sc.banned || sc.standBans, live);'));
    const b = await runStepOff1(S), m = await runStepOff1(M), bT = { x: b.B.x + 0.5, y: b.B.y, z: b.B.z + 0.5 };
    eq([b.r.reason, b.same, b.isNull, b.stalls, b.budget, b.goto], ["speedrun-resume-stepoff", true, false, 1, 1, [bT]]);
    eq([m.r.reason, m.r.fallback, m.same, m.isNull, m.stalls, m.budget, m.goto], ["speedrun-resume-no-lava", true, false, true, 0, 0, []]);
  });
  await check("(b2) break lavaReachableFrom priority in nearestSafeStepOff -> QA-2a goes to disconnected A without lava instead of B", async () => {
    const A = 'cands.sort((a, b) => (Number(b.reachesLava) - Number(a.reachesLava)) || (Math.abs(a.dy) - Math.abs(b.dy)) || (a.dist - b.dist) || a.key.localeCompare(b.key)); return cands[0] || null;';
    const M = await loadMod("neg-b2", (s) => rep(s, A, 'cands.sort((a, b) => (Math.abs(a.dy) - Math.abs(b.dy)) || (a.dist - b.dist) || a.key.localeCompare(b.key)); return cands[0] || null;'));
    const b = await runStepOff1(S), m = await runStepOff1(M), bT = { x: b.B.x + 0.5, y: b.B.y, z: b.B.z + 0.5 }, aT = { x: b.A.x + 0.5, y: b.A.y, z: b.A.z + 0.5 };
    eq([b.r.reason, b.goto, b.stalls, b.same, b.budget], ["speedrun-resume-stepoff", [bT], 1, true, 1]);
    eq([m.r.reason, m.goto, m.stalls, m.same, m.budget], ["speedrun-resume-stepoff", [aT], 1, true, 1]);
    ok(aT.x !== bT.x || aT.z !== bT.z, "fixture A/B targets must differ");
  });
  await check("(c) disable safeRoot rebind in recoverWaterBucket -> QA-3a breaks (phase water stays, water_bucket=0)", async () => {
    const A = 'const safeRoot = !bfs || bfs.size === 0 ? nearestSafeStepOff(bot, sc?.banned || sc?.standBans, null) : null, workBfs = safeRoot ? speedrunBfsReachable(bot, safeRoot, 420) : bfs;';
    const M = await loadMod("neg-c", (s) => rep(s, A, 'const safeRoot = null, workBfs = bfs;'));
    const run = async (mod) => { const x = mkStallWorld({ stalls: 2 }), w = x.w, sc = x.sc, r = await mod.executeSpeedrunCastStep(w.bot, w.state, x.pool, w.ctx); return { x, w, sc, r, wb: w.item("water_bucket").count, bkt: w.item("bucket").count, wcName: w.worldAt(x.wc.x, x.wc.y, x.wc.z).name, budget: w.budget.count, goto: w.gotoLog.slice(), isNull: w.state._speedrunCast === null, stateCast: w.events.find((e) => e.type === "water_scoop")?.stateCast, scooped: w.events.some((e) => e.type === "water_scoop") }; };
    const b = await run(S), m = await run(M);
    eq([b.r.reason, b.isNull, b.wb, b.bkt, b.wcName, b.budget, b.goto, b.stateCast === b.sc], ["speedrun-resume-no-lava", true, 1, 0, "air", 1, [{ x: 11.5, y: 62, z: 11.5 }], true]);
    eq([m.r.reason, m.isNull, m.wb, m.bkt, m.wcName, m.budget, m.goto, m.scooped], ["speedrun-resume-no-lava", true, 0, 1, "water", 0, [], false]);
  });
});

suite("[QA-5] immutable git audit b428709..d7b8479, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "b428709", author = "d7b8479";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +14/-3 (net +11<=35, 639<=663 lines, 18 exports), 14 added/3 removed lines audited, bfs/MOLD/anchors preserved, 0 diff protected+frozen, no seed coords/4.2", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["14", "3", cast]]);
    ok(14 - 3 === 11 && 14 - 3 <= 35, "net budget");
    const src = git("show", `${author}:${cast}`), baseSrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 663], [639, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18); for (const nm of names) ok(nm in S, `export missing ${nm}`);
    eq([S.SPEEDRUN_REACH, S.EYE_STAND, S.EYE_SNEAK], [4.0, 1.62, 1.27]);
    const bfsText = (s) => { const i = s.indexOf("export function speedrunBfsReachable"), end = "out.truncated = head < queue.length;\n  return out;\n}"; return s.slice(i, s.indexOf(end, i) + end.length); };
    eq(bfsText(src), bfsText(baseSrc), "speedrunBfsReachable changed");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(baseSrc));
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN not frozen");
    for (const tok of ["if (rawSources < 14 || sources.length < 10)", "if (sc.stalls >= 3)", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "phase0SealCell", "out.truncated = head < queue.length;", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "if (invWater >= 1 && i + 1 < picks.length) continue;", "const pts =", "slice(0, 3)"]) ok(src.includes(tok), `anchor missing: ${tok}`);
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [14, 3]);
    ok(removed.some((l) => l.includes("const refs = [[phase.water[0]")), "removed refs line missing");
    ok(removed.some((l) => l.includes("const stands = standCells(bot, bfs, sc, [wc], face")), "removed stands line missing");
    ok(removed.some((l) => l.includes("for (const src of candidates)")), "removed recover loop line missing");
    for (const tok of ["predictedWaterKeys", "standSafeAfterWater", "nearestSafeStepOff", "speedrun-resume-stepoff", "const safeRoot = !bfs || bfs.size === 0"]) ok(added.join("\n").includes(tok), `added lines missing ${tok}`);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|sneak\s*=\s*true|setControlState\("sneak", true\)|\b(?:103|105|107|108|109|110),6[0-5],18[6-9]\b|\b105,65,189\b/);
    eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    assert.ok(ledger.length >= 8, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, 0, [0, 0], 0, true, 0]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"d7b8479"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
