// m2b59-qa independent adversarial suite for pinned author range c930de9..0f55269 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, ok = (b, m) => assert.ok(b, m), kk = (x, y, z) => `${x},${y},${z}`;
const settle = async (n = 4) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
const note = (w, label) => ledger.push({ label, max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: [w.item("iron_pickaxe").used, w.item("iron_pickaxe").durabilityUsed], sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() });
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url), S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
const EXPOSE = (s) => { for (const [a, b] of [["function rayClear(", "export function rayClear("], ["function lavaReachableFrom(", "export function lavaReachableFrom("], ["function liveLavaAroundSite(", "export function liveLavaAroundSite("], ["function hasRayMargin(", "export function hasRayMargin("], ["function standCells(", "export function standCells("], ["function predictedWaterKeys(", "export function predictedWaterKeys("], ["function ensureCastState(", "export function ensureCastState("]]) s = rep(s, a, b); return s; };
async function loadMod(tag, transform = EXPOSE) { const url = new URL(SURL.href + `?qa-m2b59-${tag}`); const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } }); try { return await import(url.href); } finally { hook.deregister(); } }
const E = await loadMod("expose");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass|fire)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), LAVA = B("lava"), COBBLE = B("cobblestone");
const mkItems = ({ wb = 0, bk = 0, lb = 0, fs = 0, cob = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: lb }, { name: "flint_and_steel", count: fs }, { name: "cobblestone", count: cob }];

function mkSim({ blocks, items, start, goto = null, place = null, equipHazard = false }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter(), logs = [], ops = [], gotoLog = [], wet = [], events = [], sneakTrue = [], sleeps = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, state = {}, budget = { count: 0, used: 0, max: 2 };
  const item = (n) => items.find((i) => i.name === n), have = (n) => { const it = item(n); return it && it.count > 0 ? it : null; }, addItem = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; }, takeItem = (n) => { const it = have(n); if (!it) return false; it.count -= 1; return true; };
  Object.assign(bot, {
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true },
    inventory: { items: () => items, slots: [] }, heldItem: null, _sneak: false, _toolLock: false,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = worldAt(x, y, z); return Object.assign(Object.create(b), { position: v(x, y, z) }); },
    lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; if (equipHazard) bot._lavaRescueActive = true; return true; }, placeBlock: async () => true,
  });
  bot.activateItem = async () => {
    ops.push("activate"); const h = bot.heldItem?.name || "", aim = bot._aim; if (!aim) throw new Error("no aim");
    if (h === "water_bucket") {
      if (!place) throw new Error("unexpected water place");
      if (place.face) { const fc = v(...place.face); ok(aim.distanceTo(fc) < 1e-6, `aim miss ${aim} ${fc}`); }
      blocks.set(kk(...place.wc), WATER); for (const c of place.extra || []) blocks.set(kk(...c), WATER);
      takeItem("water_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "water_place", cell: kk(...place.wc), stateCast: state._speedrunCast }); return true;
    }
    if (h === "bucket") {
      const tx = Math.floor(aim.x), ty = Math.floor(aim.y), tz = Math.floor(aim.z), k = kk(tx, ty, tz), cur = worldAt(tx, ty, tz);
      if (cur.name === "water") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("water_bucket"); events.push({ type: "water_scoop", cell: k, stateCast: state._speedrunCast }); return true; }
      if (cur.name === "lava") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("lava_bucket"); events.push({ type: "lava_scoop", cell: k, stateCast: state._speedrunCast }); return true; }
      throw new Error(`bucket at ${cur.name} ${k}`);
    }
    if (h === "lava_bucket") {
      const tgt = aim.rayTarget || { x: Math.floor(aim.x), y: Math.floor(aim.y), z: Math.floor(aim.z) }, k = kk(tgt.x, tgt.y, tgt.z);
      blocks.set(k, OBS); takeItem("lava_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "lava_pour", cell: k, stateCast: state._speedrunCast }); return true;
    }
    throw new Error(`unexpected activate ${h}`);
  };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async (ms) => { sleeps.push(ms); }, executeAction: async (b, cmd) => {
    if (cmd.type !== "goto") return { ok: false, message: `unexpected ${cmd.type}` };
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), r = goto ? goto({ tx, ty, tz, bot, budget }) : { ok: true };
    gotoLog.push(kk(tx, ty, tz)); if (r?.ok === false) return r;
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, sleeps, worldAt, item, count: (n) => item(n)?.count || 0, actBal: () => ops.filter((o) => o === "activate").length === ops.filter((o) => o === "deactivate").length, listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0) };
}
const siteCell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const withCast = (w, site, poolKey, extra = {}) => { w.state._speedrunCast = Object.assign({ poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0 }, extra); return w.state._speedrunCast; };

function mkCastWorld({ ox = -30, oy = 41, oz = -28, phaseIdx = 1, wb = 0, bk = 0, lb = 0, wcWet = false, cell = null, lava = "reach", lavaCell = [10, -1, 8], startCell = [1, 0, 1], floor = [-2, 6, -5, 4], equipHazard = false } = {}) {
  const site = { ox, oy, oz, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: oy - 1, key: `qa-m2b59-site-${ox}-${oy}-${oz}-${phaseIdx}`, needed: 10, blockedKeys: new Set() };
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = ox + floor[0]; x <= ox + floor[1]; x += 1) for (let z = oz + floor[2]; z <= oz + floor[3]; z += 1) put(x, oy - 1, z, STONE);
  const ph = S.SPEEDRUN_MOLD_PLAN.phases[phaseIdx], wc = siteCell(site, ph.water), target = siteCell(site, ph.cells[0]), refSpec = S.SPEEDRUN_MOLD_PLAN.pourRef[ph.cells[0].join(",")], ref0 = siteCell(site, [ph.water[0], ph.water[1], ph.water[2] - 1]), pourRef = siteCell(site, refSpec[0]);
  put(ref0.x, ref0.y, ref0.z, STONE); put(pourRef.x, pourRef.y, pourRef.z, STONE);
  if (wcWet) put(wc.x, wc.y, wc.z, WATER); if (cell) put(target.x, target.y, target.z, cell);
  const lavaPos = lava ? siteCell(site, lava === "reach" ? [3, 0, 2] : lavaCell) : null; if (lavaPos) put(lavaPos.x, lavaPos.y, lavaPos.z, LAVA);
  const face = [ref0.x + 0.5, ref0.y + 0.5, ref0.z + 1.0], start = [ox + startCell[0] + 0.5, oy, oz + startCell[2] + 0.5];
  const w = mkSim({ blocks, items: mkItems({ wb, bk, lb }), start, equipHazard, place: { wc: [wc.x, wc.y, wc.z], face, extra: [] } });
  const pool = { key: site.key + "-pool", pos: { x: start[0], y: start[1], z: start[2] }, sources: lavaPos ? [{ x: lavaPos.x, y: lavaPos.y, z: lavaPos.z }] : [] }, sc = withCast(w, site, pool.key, { phaseIdx });
  return { w, site, pool, sc, wc, target, lavaPos, ref0, pourRef, face, start };
}
function mkCorridor({ stalls = 0, cap = 3, steps = 0, modeUntil = 0, mode = "compress" } = {}) {
  const ox = 1950, oy = 41, oz = 0, L = 1900, site = { ox, oy, oz, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: oy - 1, key: "qa-m2b59-corridor", needed: 10, blockedKeys: new Set() };
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b); for (let x = 0; x <= L; x += 1) put(x, 39, 0, STONE);
  const lava = siteCell(site, [0, -1, 3]); put(lava.x, lava.y, lava.z, LAVA);
  const descKey = kk(1799, 40, 0), wp3Key = kk(3, 40, 0), wp1Key = kk(1, 40, 0), timeout = () => ({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
  const goto = ({ tx, ty, tz }) => { const k = kk(tx, ty, tz); if (k === descKey) return timeout(); if (k === wp3Key) return mode === "lava" ? { ok: false, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" } : mode === "budget" ? { ok: false, reason: "goto-budget", message: "mocked goto-budget" } : timeout(); if (k === wp1Key) return mode === "fail1" ? timeout() : { ok: true }; return timeout(); };
  const w = mkSim({ blocks, items: mkItems({ wb: 1 }), start: [0.5, 40, 0.5], goto }), pool = { key: "qa-m2b59-corridor-pool", pos: { x: 0, y: 40, z: 0 }, sources: [{ x: lava.x, y: lava.y, z: lava.z }] };
  const sc = withCast(w, site, pool.key, { phaseIdx: 0, stalls, waypointHopCap: cap, waypointSteps: steps, waypointModeUntil: modeUntil });
  return { w, site, pool, sc, descKey, wp3Key, wp1Key, L };
}
async function runCorr(mod, opts = {}, ticks = 2) {
  const f = mkCorridor(opts), out = [];
  for (let t = 1; t <= ticks; t += 1) {
    f.w.budget.count = 0; f.w.budget.used = 0; f.w.gotoLog.length = 0;
    const before = { stalls: f.sc.stalls, cap: f.sc.waypointHopCap, steps: f.sc.waypointSteps };
    const r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx);
    out.push({ r, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, stalls: f.sc.stalls, cap: f.sc.waypointHopCap, steps: f.sc.waypointSteps, modeUntil: f.sc.waypointModeUntil, budget: f.w.budget.count, goto: f.w.gotoLog.slice(), posx: f.w.bot.entity.position.x, before });
    if (!r.ok && r.fallback) break;
  }
  if (mod === S) note(f.w, `QA-3 ${opts.mode || "compress"} s${opts.stalls ?? 0}`);
  return { f, out };
}

suite("[QA-1] lava_bucket gate (:711) + 2-bucket deferredWater (:588-589) + 3 deferredWater=false boundaries", async (check) => {
  await check("(a) lava_bucket=1 + unreachable live lava -> resume skipped, castStageStep pours obsidian, state kept, 0 resume-no-lava", async () => {
    const f = mkCastWorld({ ox: 20, oy: 51, oz: 30, phaseIdx: 0, wb: 1, bk: 0, lb: 1, wcWet: true, lava: "far", startCell: [1, 0, 1] });
    const bfs = S.speedrunBfsReachable(f.w.bot, f.w.bot.entity.position, 420), live = E.liveLavaAroundSite(f.w.bot, f.site), free = live.filter((s) => !f.site.blockedKeys.has(s.key));
    eq([live.length >= 1, E.lavaReachableFrom(f.w.bot, f.sc, free, bfs), bfs.truncated], [true, false, false], "live lava must exist but be unreachable");
    const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "QA-1a");
    eq([r.ok, r.acted, r.done, r.fallback, r.reason], [true, true, false, false, "speedrun-cast"]);
    eq([f.w.worldAt(f.target.x, f.target.y, f.target.z).name, f.w.state._speedrunCast === f.sc, f.w.state._speedrunCast === null, f.w.events.map((e) => e.type), f.w.logs.some((l) => /resume-no-lava/.test(l)), f.w.budget.count <= 2], ["obsidian", true, false, ["lava_pour"], false, true]);
  });
  await check("(b) 2-bucket scoop-before-water phase1: strict lava_scoop -> water_place -> lava_pour, wc air until lava_bucket=1, budget<=2", async () => {
    const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 1, bk: 1, lb: 0, wcWet: false, lava: "reach", startCell: [1, 0, 1] });
    const tick = async (n) => { f.w.budget.count = 0; f.w.budget.used = 0; const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, `QA-1b t${n}`); return { r, ev: f.w.events.map((e) => e.type), wc: f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, wb: f.w.count("water_bucket"), bk: f.w.count("bucket"), lb: f.w.count("lava_bucket"), same: f.w.state._speedrunCast === f.sc, budget: f.w.budget.count }; };
    const t1 = await tick(1);
    eq([t1.r.ok, t1.r.acted, t1.r.reason, t1.ev, t1.wc, t1.wb, t1.bk, t1.lb, t1.same, t1.budget <= 2], [true, true, "speedrun-scoop", ["lava_scoop"], "air", 1, 0, 1, true, true], "tick1 must scoop lava before phase water");
    const t2 = await tick(2);
    eq([t2.r.ok, t2.r.acted, t2.r.reason, t2.ev, t2.wc, t2.wb, t2.bk, t2.lb, t2.same, t2.budget <= 2], [true, true, "speedrun-water", ["lava_scoop", "water_place"], "water", 0, 1, 1, true, true], "tick2 must place water only after lava_bucket=1");
    const t3 = await tick(3);
    eq([t3.r.ok, t3.r.acted, t3.r.reason, t3.ev, t3.wc, t3.wb, t3.bk, t3.lb, t3.same, t3.budget <= 2, f.w.worldAt(f.target.x, f.target.y, f.target.z).name], [true, true, "speedrun-cast", ["lava_scoop", "water_place", "lava_pour"], "water", 0, 2, 0, true, true, "obsidian"], "tick3 must pour obsidian");
  });
  await check("(c) 3 deferredWater=false boundaries: 1-bucket, phaseIdx=0, wet target -> water FIRST (0 lava_scoop before water)", async () => {
    for (const [lab, opts] of [["1-bucket", { phaseIdx: 1, wb: 1, bk: 0, lb: 0, wcWet: false, startCell: [1, 0, 1] }], ["phase0", { phaseIdx: 0, wb: 1, bk: 1, lb: 0, wcWet: false, startCell: [2, 0, 1] }], ["wet-target", { phaseIdx: 1, wb: 1, bk: 1, lb: 0, wcWet: false, cell: WATER, startCell: [1, 0, 1] }]]) {
      const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, lava: "reach", ...opts });
      const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, `QA-1c ${lab}`);
      eq([r.ok, r.acted, r.reason, f.w.events[0]?.type, f.w.events.some((e) => e.type === "lava_scoop"), f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.w.state._speedrunCast === f.sc, f.w.budget.count <= 2], [true, true, "speedrun-water", "water_place", false, "water", true, true], lab);
    }
  });
});

suite("[QA-2] phase-1 early water return + drainWaits (:712-713) + hadPhaseWater isolation (:721-723)", async (check) => {
  await check("(a) early return + exact 2-tick drainWaits + isLavaHazardNow guard + 2->1->0 no loop", async () => {
    const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 2, lb: 0, wcWet: true, lava: "far", startCell: [1, 0, 1] });
    Object.assign(f.sc, { stalls: 2, phaseWater: true, waypointModeUntil: Date.now() + 5000, waypointSteps: 5, waypointHopCap: 1, drainWaits: 0 });
    const n0 = f.w.sleeps.length, r1 = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "QA-2a t1");
    eq([r1.ok, r1.acted, r1.done, r1.fallback, r1.reason, f.w.state._speedrunCast === f.sc, f.w.sleeps.slice(n0).includes(400)], [true, true, false, false, "speedrun-water", true, false], "tick1 early return");
    eq([f.w.count("water_bucket"), f.w.count("bucket"), f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.sc.phaseWater, f.sc.stalls, f.sc.waypointModeUntil, f.sc.waypointSteps, f.sc.waypointHopCap, f.sc.drainWaits], [1, 1, "air", false, 0, 0, 0, 3, 2], "tick1 state resets");
    f.w.bot._lavaRescueActive = true; const nH = f.w.sleeps.length, rH = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); f.w.bot._lavaRescueActive = false; note(f.w, "QA-2a hazard");
    eq([rH.ok, rH.acted, rH.nostall, rH.reason, f.w.state._speedrunCast === f.sc, f.sc.drainWaits, f.w.sleeps.length - nH], [true, false, true, "speedrun-lava", true, 2, 0], "isLavaHazardNow aborts before drain");
    for (const [t, exp] of [[2, 1], [3, 0]]) { const s0 = f.w.sleeps.length; f.w.budget.count = 0; f.w.budget.used = 0; const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, `QA-2a t${t}`); eq([r.ok, r.acted, r.done, r.fallback, r.nostall, r.reason, f.sc.drainWaits, f.w.sleeps.slice(s0), f.w.state._speedrunCast === f.sc, f.w.budget.count], [true, false, false, false, true, "speedrun-wait", exp, [400], true, 0], `drain tick ${t}`); }
    f.w.budget.count = 0; f.w.budget.used = 0; const r4 = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "QA-2a t4");
    eq([r4.reason !== "speedrun-wait", r4.fallback, r4.reason, f.sc.drainWaits, f.w.state._speedrunCast === null], [true, true, "speedrun-resume-no-lava", 0, true], "tick4 no infinite speedrun-wait");
  });
  await check("(b) rec.nostall on early return: budgetStop 2/2 and speedrun-lava keep state, phaseWater true, drainWaits != 2", async () => {
    const fB = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 2, lb: 0, wcWet: true, lava: "far", startCell: [5, 0, 3] });
    fB.w.budget.count = 2; fB.w.budget.used = 2; Object.assign(fB.sc, { stalls: 2, phaseWater: true, waypointModeUntil: Date.now() + 5000, waypointSteps: 3, waypointHopCap: 1, drainWaits: 0 });
    const rb = await S.executeSpeedrunCastStep(fB.w.bot, fB.w.state, fB.pool, fB.w.ctx); note(fB.w, "QA-2b budget");
    eq([rb.ok, rb.acted, rb.nostall, rb.reason, fB.w.state._speedrunCast === fB.sc, fB.sc.phaseWater, fB.sc.drainWaits, fB.sc.stalls, fB.sc.waypointSteps, fB.sc.waypointHopCap, fB.w.gotoLog.length, fB.w.budget.count], [true, false, true, "speedrun-budget", true, true, 0, 2, 3, 1, 0, 2], "budgetStop nostall");
    const fL = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 2, lb: 0, wcWet: true, lava: "far", startCell: [1, 0, 1], equipHazard: true });
    Object.assign(fL.sc, { stalls: 2, phaseWater: true, drainWaits: 0, waypointSteps: 3, waypointHopCap: 1 });
    const rl = await S.executeSpeedrunCastStep(fL.w.bot, fL.w.state, fL.pool, fL.w.ctx); note(fL.w, "QA-2b lava");
    eq([rl.ok, rl.acted, rl.nostall, rl.reason, fL.w.state._speedrunCast === fL.sc, fL.sc.phaseWater, fL.sc.drainWaits, fL.sc.stalls, fL.w.events.length, fL.w.actBal(), fL.w.ops.filter((o) => o.startsWith("activate")).length], [true, false, true, "speedrun-lava", true, true, 0, 2, 0, true, 0], "lavaAbort nostall");
  });
  await check("(c) failed recovery (wc still wet, !rec.acted) -> NOT speedrun-water, honest resume-no-lava (no loop)", async () => {
    const f = mkCastWorld({ ox: 100, oy: 41, oz: 100, phaseIdx: 1, wb: 0, bk: 2, lb: 0, wcWet: true, lava: "far", lavaCell: [-5, -1, -8], floor: [8, 12, 5, 9], startCell: [10, 0, 7] });
    Object.assign(f.sc, { phaseWater: true, drainWaits: 0 });
    const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "QA-2c");
    eq([r.reason === "speedrun-water", r.reason, r.fallback, f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.w.state._speedrunCast === null, f.sc.drainWaits !== 2, f.w.sleeps.some((m) => m === 400), f.w.events.length], [false, "speedrun-resume-no-lava", true, "water", true, true, false, 0], "failed recovery advances honestly");
  });
  await check("(d1) hadPhaseWater isolation: bfs=0 / liveLava=0 / phaseIdx=0 -> state._speedrunCast=null, resume-no-lava", async () => {
    for (const [lab, opts] of [["bfs0", { ox: 100, oy: 41, oz: 100, floor: [0, 0, 0, 0], startCell: [20, 0, 20], wb: 1, bk: 1, wcWet: true, lava: "far" }], ["live0", { ox: -30, oy: 41, oz: -28, wb: 1, bk: 1, wcWet: true, lava: null, startCell: [1, 0, 1] }], ["phaseIdx0", { ox: -30, oy: 41, oz: -28, phaseIdx: 0, wb: 1, bk: 1, wcWet: true, lava: "far", startCell: [1, 0, 1] }]]) {
      const f = mkCastWorld({ phaseIdx: 1, ...opts }), bfs = S.speedrunBfsReachable(f.w.bot, f.w.bot.entity.position, 420), live = E.liveLavaAroundSite(f.w.bot, f.site);
      ok(lab === "bfs0" ? bfs.size === 0 : bfs.size > 0, `${lab} bfs precondition`);
      ok(lab === "live0" ? live.length === 0 : live.length >= 1, `${lab} liveLava precondition`);
      const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, `QA-2d ${lab}`);
      eq([r.reason, r.fallback, f.w.state._speedrunCast === null, f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.sc.drainWaits !== 2], ["speedrun-resume-no-lava", true, true, "water", true], lab);
    }
  });
  await check("(d2) bfs>0 + liveLava>0 + phaseIdx=1 + bucket=1 (:722 recovers wc->air) -> MUST preserve sc, phaseWater=false, drainWaits=2, acted speedrun-water", async () => {
    const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 1, lb: 0, wcWet: true, lava: "far", startCell: [1, 0, 1] });
    Object.assign(f.sc, { phaseWater: true, drainWaits: 0 });
    const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "QA-2d positive");
    eq([r.ok, r.acted, r.done, r.fallback, r.reason], [true, true, false, false, "speedrun-water"], "must return acted speedrun-water");
    eq([f.w.state._speedrunCast === f.sc, f.w.state._speedrunCast === null, f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.sc.phaseWater, f.sc.drainWaits, f.w.count("water_bucket"), f.w.count("bucket")], [true, false, "air", false, 2, 1, 0], "must preserve cast + drainWaits=2");
  });
  await check("(e) REPRO aeb43c7 alias: wc->air with wb=0, bucket=1 after scoop confirmation timeout -> must NOT preserve as speedrun-water (clean water_bucket>=1 falls to resume-no-lava)", async () => {
    const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 1, lb: 0, wcWet: true, lava: "far", startCell: [1, 0, 1] });
    Object.assign(f.sc, { phaseWater: true, drainWaits: 0 });
    f.w.bot.activateItem = async () => { const c = f.wc; f.w.ops.push("activate"); if (f.w.worldAt(c.x, c.y, c.z).name === "water") f.w.blocks.set(kk(c.x, c.y, c.z), AIR); return true; };
    const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx);
    eq([f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.w.count("water_bucket"), f.w.count("bucket"), f.w.bot._speedrunBucketAlias], ["air", 0, 1, true], "repro precondition: wc air, wb=0, bucket=1, alias stuck true");
    eq([r.ok, r.acted, r.reason, f.w.state._speedrunCast === null, f.sc.drainWaits, f.sc.phaseWater], [false, false, "speedrun-resume-no-lava", true, 0, true], "recovered water_bucket>=1 contract: wb=0 must NOT preserve site as speedrun-water");
  });
});

suite("[QA-3] resume-descend 3->1 compression (:716,:718) and anti-loop branches", async (check) => {
  await check("(a) 1800-truncated corridor: tick1 direct+dPath[3] timeout compresses to 1-hop; tick2 (stalls=2 && cap=1) 1-hop advances and restores cap=3", async () => {
    for (const s0 of [0, 1]) {
      const { f, out } = await runCorr(S, { stalls: s0, mode: "compress" }, 2), [t1, t2] = out;
      eq([t1.r.ok, t1.r.acted, t1.r.done, t1.r.fallback, t1.r.reason, t1.r.message, t1.same, t1.isNull, t1.cap, t1.steps, t1.stalls, t1.modeUntil > Date.now() - 1, t1.budget, t1.goto, t1.posx], [true, true, false, false, "speedrun-resume-descend", "speedrun-cast: compressing descend to 1-hop", true, false, 1, 1, s0 + 1, true, 2, [f.descKey, f.wp3Key], 0.5], `tick1 s0=${s0}`);
      eq([t2.before.stalls, t2.before.cap, t2.r.ok, t2.r.acted, t2.r.reason, t2.same, t2.isNull, t2.cap, t2.steps, t2.stalls, t2.modeUntil > Date.now() - 1, t2.budget <= 2, t2.goto, t2.posx], [s0 + 1, 1, true, true, "speedrun-resume-descend", true, false, 3, 2, s0 + 2, true, true, [f.descKey, f.wp1Key], 1.5], `tick2 s0=${s0}`);
    }
    const f = mkCorridor({ stalls: 2, cap: 1, steps: 1, modeUntil: Date.now() + 15000 }), r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "QA-3a stalls2 cap1");
    eq([r.ok, r.acted, r.reason, f.w.gotoLog, f.sc.waypointHopCap, f.w.state._speedrunCast === f.sc], [true, true, "speedrun-resume-descend", [f.descKey, f.wp1Key], 3, true], "explicit stalls=2 && cap=1 entry");
  });
  await check("(b) anti-loop: 1-hop timeout resets modeUntil=0 cap=3 and stops in 2 ticks; waypointSteps=24 refuses compression and falls through to :721", async () => {
    const f1 = mkCorridor({ mode: "fail1" }), out = [];
    for (let t = 1; t <= 2; t += 1) { f1.w.budget.count = 0; f1.w.budget.used = 0; f1.w.gotoLog.length = 0; const r = await S.executeSpeedrunCastStep(f1.w.bot, f1.w.state, f1.pool, f1.w.ctx); out.push({ r, same: f1.w.state._speedrunCast === f1.sc, isNull: f1.w.state._speedrunCast === null, cap: f1.sc.waypointHopCap, modeUntil: f1.sc.waypointModeUntil, steps: f1.sc.waypointSteps, budget: f1.w.budget.count, goto: f1.w.gotoLog.slice() }); if (!r.ok && r.fallback) break; }
    const [a, b] = out; eq([out.length, a.r.reason, a.cap, a.same], [2, "speedrun-resume-descend", 1, true], "fail1 tick1 compress");
    eq([b.r.reason, b.r.fallback, b.same, b.isNull, b.cap, b.modeUntil, b.steps, b.goto, b.budget], ["speedrun-resume-no-lava", true, false, true, 3, 0, 1, [f1.descKey, f1.wp1Key], 2], "fail1 tick2 honest reset");
    const f2 = mkCorridor({ steps: 24, cap: 2, modeUntil: Date.now() + 5000 }), r2 = await S.executeSpeedrunCastStep(f2.w.bot, f2.w.state, f2.pool, f2.w.ctx); note(f2.w, "QA-3b steps24");
    eq([r2.reason, r2.fallback, f2.w.state._speedrunCast === null, f2.sc.waypointHopCap, f2.sc.waypointModeUntil, f2.sc.waypointSteps, f2.w.gotoLog, f2.w.budget.count], ["speedrun-resume-no-lava", true, true, 3, 0, 24, [f2.descKey, f2.wp3Key], 2], "steps=24 must not compress"); note(f1.w, "QA-3b fail1");
  });
  await check("(c) speedrun-lava / budget on dPath[3] -> immediate abort, NO compression, NO stalls++, site preserved", async () => {
    for (const [mode, want] of [["lava", "speedrun-lava"], ["budget", "speedrun-budget"]]) {
      const f = mkCorridor({ stalls: 1, mode }), r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, `QA-3c ${mode}`);
      eq([r.ok, r.acted, r.fallback, r.nostall, r.reason, f.sc.waypointHopCap, f.sc.stalls, f.sc.waypointSteps, f.sc.waypointModeUntil, f.w.state._speedrunCast === f.sc, f.w.gotoLog, f.w.budget.count], [true, false, false, true, want, 3, 1, 0, 0, true, [f.descKey, f.wp3Key], 2], mode);
    }
  });
});

async function run1a(mod) {
  const f = mkCastWorld({ ox: 20, oy: 51, oz: 30, phaseIdx: 0, wb: 1, bk: 0, lb: 1, wcWet: true, lava: "far", startCell: [1, 0, 1] }), r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx);
  return { r, reason: r.reason, acted: r.acted, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, target: f.w.worldAt(f.target.x, f.target.y, f.target.z).name, events: f.w.events.map((e) => e.type), logs: f.w.logs.slice(), budget: f.w.budget.count, w: f.w };
}
const good1a = (o) => o.reason === "speedrun-cast" && o.acted === true && o.target === "obsidian" && o.same === true && o.events.includes("lava_pour") && !o.logs.some((l) => /resume-no-lava/.test(l));
async function run1b(mod) {
  const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 1, bk: 1, lb: 0, wcWet: false, lava: "reach", startCell: [1, 0, 1] }), r = [];
  for (let t = 1; t <= 3; t += 1) r.push(await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx));
  return { r, events: f.w.events.map((e) => e.type), target: f.w.worldAt(f.target.x, f.target.y, f.target.z).name, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, w: f.w };
}
const good1b = (o) => o.r[0]?.reason === "speedrun-scoop" && o.r[1]?.reason === "speedrun-water" && o.r[2]?.reason === "speedrun-cast" && o.events.join() === "lava_scoop,water_place,lava_pour" && o.target === "obsidian" && o.same === true && !o.isNull;
async function run2a(mod) {
  const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 2, lb: 0, wcWet: true, lava: "far", startCell: [1, 0, 1] });
  Object.assign(f.sc, { stalls: 2, phaseWater: true, waypointModeUntil: Date.now() + 5000, waypointSteps: 5, waypointHopCap: 1, drainWaits: 0 });
  const r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx);
  return { r, reason: r.reason, acted: r.acted, fallback: r.fallback, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, wb: f.w.count("water_bucket"), bk: f.w.count("bucket"), wc: f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, drain: f.sc.drainWaits, phaseWater: f.sc.phaseWater, stalls: f.sc.stalls, cap: f.sc.waypointHopCap, steps: f.sc.waypointSteps, modeUntil: f.sc.waypointModeUntil };
}
const good2a = (o) => o.reason === "speedrun-water" && o.acted === true && o.same === true && !o.isNull && o.wb === 1 && o.bk === 1 && o.wc === "air" && o.drain === 2 && o.phaseWater === false && o.stalls === 0 && o.cap === 3 && o.steps === 0 && o.modeUntil === 0;
async function run2d1(mod) {
  const f = mkCastWorld({ ox: -30, oy: 41, oz: -28, phaseIdx: 1, wb: 0, bk: 1, lb: 0, wcWet: true, lava: "far", startCell: [1, 0, 1] });
  Object.assign(f.sc, { phaseWater: true, drainWaits: 0 });
  const r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx);
  return { r, reason: r.reason, acted: r.acted, fallback: r.fallback, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, wc: f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, phaseWater: f.sc.phaseWater, drain: f.sc.drainWaits };
}
const good2d = (o) => o.reason === "speedrun-water" && o.acted === true && o.same === true && !o.isNull && o.wc === "air" && o.phaseWater === false && o.drain === 2;

suite("[QA-4] negative controls by in-memory mutation for all 3 branches (no disk writes)", async (check) => {
  await check("(a) disable :711 lava_bucket gate AND separately :588 deferredWater -> QA-1a and QA-1b fail", async () => {
    const A711 = 'if (missingFrame > 0 && !lavaReachableFrom(bot, sc, free, bfs) && itemCount(bot, "lava_bucket") < 1) {';
    const Mgate = await loadMod("neg-gate", (s) => rep(s, A711, 'if (missingFrame > 0 && !lavaReachableFrom(bot, sc, free, bfs)) {')), base1a = await run1a(S), mut1a = await run1a(Mgate);
    ok(good1a(base1a), "baseline QA-1a must pour"); eq([good1a(mut1a), mut1a.reason, mut1a.isNull, mut1a.target], [false, "speedrun-resume-no-lava", true, "air"], "gate mutant must fall to resume-no-lava");
    const A588 = 'const waterDry = !isWaterLike(blockAt(bot, wc.x, wc.y, wc.z)), deferredWater = sc.phaseIdx > 0 && waterDry && itemCount(bot, "water_bucket") >= 1 && itemCount(bot, "bucket") >= 1 && itemCount(bot, "lava_bucket") < 1 && AIR_RE.test(n);';
    const Mdef = await loadMod("neg-def", (s) => rep(s, A588, 'const waterDry = !isWaterLike(blockAt(bot, wc.x, wc.y, wc.z)), deferredWater = false;')), base1b = await run1b(S), mut1b = await run1b(Mdef);
    ok(good1b(base1b), "baseline QA-1b must scoop lava before water"); eq([good1b(mut1b), mut1b.events[0], mut1b.events.indexOf("lava_scoop") > 0], [false, "water_place", true], "deferredWater mutant must place water before lava_scoop");
  });
  await check("(b) disable early return :712-713 AND hadPhaseWater keep :721-723 -> QA-2a breaks, QA-2d fails preservation", async () => {
    const A713 = 'itemCount(bot, "water_bucket") < 1 && itemCount(bot, "bucket") >= 2) { const wcP = siteCell(site, P.phases[sc.phaseIdx].water);';
    const A723 = '&& itemCount(bot, "bucket") >= 1) { sc.phaseWater = false; sc.stalls = 0; sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; sc.drainWaits = 2; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-water", message: "speedrun-cast: recovered phase water to retry lava" }; }';
    const M = await loadMod("neg-early", (s) => { s = rep(s, A713, 'itemCount(bot, "water_bucket") < 1 && false) { const wcP = siteCell(site, P.phases[sc.phaseIdx].water);'); return rep(s, A723, '&& false) { sc.phaseWater = false; sc.stalls = 0; sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3; sc.drainWaits = 2; return { ok: true, acted: true, done: false, fallback: false, reason: "speedrun-water", message: "speedrun-cast: recovered phase water to retry lava" }; }'); });
    const b2a = await run2a(S), m2a = await run2a(M), b2d = await run2d1(S), m2d = await run2d1(M);
    ok(good2a(b2a), "baseline QA-2a must preserve"); ok(!good2a(m2a) && m2a.isNull && m2a.reason === "speedrun-resume-no-lava" && m2a.drain !== 2, "early-return mutant must wipe cast");
    ok(good2d(b2d), "baseline QA-2d preserves cast after aeb43c7 fix"); ok(!good2d(m2d) && m2d.isNull && m2d.reason === "speedrun-resume-no-lava" && m2d.drain !== 2, "hadPhaseWater mutant also fails QA-2d");
  });
  await check("(c) disable 3->1 compression (:718) -> QA-3a tick1 drops to resume-no-lava, never compresses cap=1", async () => {
    const A = 'if (wpHop > 1 && (sc.waypointSteps || 0) < 24) {', M = await loadMod("neg-comp", (s) => rep(s, A, "if (false) {"));
    const b = await runCorr(S, { stalls: 0, mode: "compress" }, 1), m = await runCorr(M, { stalls: 0, mode: "compress" }, 1), t1b = b.out[0], t1m = m.out[0], good = (t) => t.r.reason === "speedrun-resume-descend" && t.r.acted === true && t.same === true && t.cap === 1 && t.steps === 1 && t.stalls === 1;
    ok(good(t1b), "baseline must compress 3->1"); eq([good(t1m), t1m.r.reason, t1m.isNull, t1m.cap], [false, "speedrun-resume-no-lava", true, 3], "compression mutant must fall through");
  });
});

suite("[QA-5] immutable git audit c930de9..0f55269, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "c930de9", author = "0f55269";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +9/-4 (net +5<=30, 742<=767), 18 exports, MOLD/reachStand/anchors, 0 diff protected/frozen, no seed coords/4.2/sneak", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["9", "4", cast]]);
    ok(9 - 4 === 5 && 9 - 4 <= 30, "net budget"); const src = git("show", `${author}:${cast}`), bsrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 767], [742, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18, "18 exports"); for (const nm of names) ok(nm in S, `export missing ${nm}`);
    eq([S.SPEEDRUN_REACH, S.EYE_STAND, S.EYE_SNEAK], [4.0, 1.62, 1.27]);
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); }; eq(planLit(src), planLit(bsrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]); ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN frozen");
    const reach = (s) => { const i = s.indexOf("async function reachStand("), j = s.indexOf("async function useAt(", i); return s.slice(i, j); }; eq(reach(src), reach(bsrc), "reachStand changed"); ok(reach(src).includes("Date.now() + 90000"), "90s stand ban TTL");
    for (const tok of [
      "const SPEEDRUN_REACH = 4.0", "EYE_STAND = 1.62, EYE_SNEAK = 1.27", "SPEEDRUN_MOLD_PLAN", "const P = {", "phase0SealCell", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "out.truncated = head < queue.length;",
      "waitWaterSource(bot, tgt, ctx, 1200, 120)", "if (invWater >= 1 && i + 1 < picks.length) continue;", "const pts =", "slice(0, 3)", "if (onUpd && offName)", "for (const t of timers) clearTimeout(t); timers.clear();", "maxMs = 1200, stepMs = 120",
      "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", "const useAt = (b, s, st, it, aim, c, ra) => _useAt(b, s, st, it, aim, c, ra, bfs)",
      "if (rawSources < 14 || sources.length < 10)", "if (sc.stalls >= 3) return await escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, res);", "Math.min(2, Number(budget.max ?? 2))", "(Number(sc.padAttempts) || 0) < 2", "recovered=false", "recovered=true", "isWaterSource",
      "{ get: () => value, set() {}, configurable: true, enumerable: desc ? desc.enumerable : true }", "[speedrun] fallback reason=speedrun-kit missing=water_bucket",
      "if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { spread = await waitCoolSpread(bot, tgt, beforeObs, ctx); pick = cand; target = tgt; break; }", "if (!spread) spread = await waitCoolSpread(bot, target, beforeObs, ctx);", "const dr = await waitWaterDrain(bot, target, ctx);",
      "const curLocal = sc.cellIdx < phase.cells.length ? phase.cells[sc.cellIdx] : null, local = (sc.phaseIdx === 0 ? phase0SealCell(bot, site, phase) : null) || curLocal;",
      "for (const cap of [900, 1800]) { bfs = speedrunBfsReachable(bot, bot.entity.position, cap); if (lavaReachableFrom(bot, sc, free, bfs) || !bfs.truncated) break; }", "(Number(b.current) - Number(a.current)) || (a.hops - b.hops) || (Math.abs(a.y - cury) - Math.abs(b.y - cury)) || (a.d - b.d) || a.cell.key.localeCompare(b.cell.key)",
      "if (invWater >= preWater && invWater >= 1) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))", "if (pending) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))", "if (picks.length === 1 && invWater >= 1 && i + 1 < 2) continue;",
      "const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, \"water_bucket\", face, ctx, runAction);",
      "if (missingFrame > 0 && live.length > 0 && bfs.size === 0 && (Number(sc.stalls) || 0) < 2) { const step = nearestSafeStepOff(bot, sc.banned || sc.standBans, live);",
      "cands.sort((a, b) => (Number(b.reachesLava) - Number(a.reachesLava)) || (Math.abs(a.dy) - Math.abs(b.dy)) || (a.dist - b.dist) || a.key.localeCompare(b.key)); return cands[0] || null;",
      "const safeRoot = !bfs || bfs.size === 0 ? nearestSafeStepOff(bot, sc?.banned || sc?.standBans, null) : null, workBfs = safeRoot ? speedrunBfsReachable(bot, safeRoot, 420) : bfs;", "const refs = [[phase.water[0]", "const stands = standCells(bot, bfs, sc, [wc], face",
      "if (!(isTimeoutReason(res) && path && hops > 3 && (sc?.waypointSteps || 0) < 24)) {", "if (hopCap > 1) { sc.waypointHopCap = 1; continue; }", "if (dPath && dPath.length - 1 > 3 && gbFree) {",
      "sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3;", "if (res.reason !== \"speedrun-budget\" && res.reason !== \"speedrun-waypoint\") sc.waypointSteps = 0;", "if ((sc?.waypointSteps || 0) >= 24) return ban(\"speedrun-waypoint\", \"speedrun-cast: waypoint cap reached\");",
      "message: \"speedrun-cast: no state or position\" };\n  if (isLavaHazardNow(bot)) return lavaAbort();", "const list = rRef && rTgt && rItem === \"lava_bucket\" ? out.filter((s) => s.margin === 1) : out;",
      "const lavaAbort = () => ({ ok: true, acted: false, fallback: false, nostall: true, reason: \"speedrun-lava\", message: \"speedrun-cast: aborted (in lava / rescue active)\" });", "function isLavaHazardNow(bot) {",
      "function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {", "function hasRayMargin(bot, stand, ref, target, aimPt) {",
      "if (lookErr) return { ok: false, reason: \"look-failed\", message: \"speedrun-cast: look failed\" };", "if (!rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH)) return { ok: false, reason: \"ray-blocked\", message: \"speedrun-cast: ray blocked\" };",
      "if (held === \"lava_bucket\") {", "if (reach.reason === \"speedrun-lava\") return reach;", "if (act.reason === \"speedrun-lava\") return act; if (act.reason === \"ray-blocked\") continue;",
      "if (near || siteNear) sc.poolKey = poolKey; else sc = null; } else sc = null;", "Math.abs(ib[0] - ia[0]) <= 2", "Date.now() + 90000",
      "const sweep = async (list, map, cap) => { for (const combo of list) { if (cap && triedStands.size >= cap) break; if (triedStands.has(combo.stand.key) || Number(sc.standBans?.[combo.stand.key]) > Date.now()) continue;",
      "if (!opts.bfsMap) for (const cap of [900, 1800]) { if (!map?.truncated || (best && best.scoopStands.length >= 4)) break; map = speedrunBfsReachable(bot, me, cap); best = run(map) || best; }",
      "if (defer) return { acted: false, reason: \"speedrun-cast: all scoop stands refused\", message: \"speedrun-cast: all scoop stands refused\" };",
      "function predictedWaterKeys(bot, site, ph) {", "const waterOpen = (b) => Boolean(b) && (dryPassable(b) || WATER_RE.test(bname(b)));", "if (wc.y >= site.oy + 1 && waterOpen(blockAt(bot, nx, wc.y, nz)))", "addDrop(wc.x, wc.y - 1, wc.z);", "for (const [dx, dz] of DIRS4) { const nx = wc.x + dx",
      "pKeys = predictedWaterKeys(bot, site, phase);", "const isBudgetReason = (r) => Boolean(r?.budget || r?.reason === \"goto-budget\" || r?.reason === \"no-goto\" || r?.reason === \"speedrun-budget\");",
      "const budgetStop = (r) => ({ ok: true, acted: false, done: false, fallback: false, nostall: true, reason: \"speedrun-budget\", message: r?.message || \"speedrun goto budget spent\" });",
      "const gbNow = ctx?.gotoBudget, gbSpent = gbNow && typeof gbNow === \"object\" && Number(gbNow.count ?? gbNow.used ?? 0) >= Math.min(2, Number(gbNow.max ?? 2));",
      "if (res?.reason === \"speedrun-cast: all scoop stands refused\" && gbSpent) return budgetStop(null);", "sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); return moved?.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(moved);",
      "sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); return wr?.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(wr);", "if (rec?.nostall) return rec.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(rec);",
      "if (res?.nostall || isBudgetReason(res)) return res.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(res);", "if (itemCount(bot, \"water_bucket\") < 1) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); if (rec?.nostall) return rec.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(rec); }",
      "step.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(moved) || moved?.reason === \"speedrun-lava\") return moved?.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(moved); if (moved?.ok !== false)",
      "bot._toolLock = hadLock", "clearMoveControls(bot);", "async function clickUseItem(bot, pt, ctx)", "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }",
    ]) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 80)}`);
    const A733 = 'sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); ';
    eq([src.split(A733).length - 1, src.split("if (dPath && dPath.length - 1 > 3 && gbFree) {").length - 1], [2, 2], "A733 / m2b55 anchor counts");
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [9, 4], "hunk line counts");
    for (const tok of [
      'const waterDry = !isWaterLike(blockAt(bot, wc.x, wc.y, wc.z)), deferredWater = sc.phaseIdx > 0 && waterDry && itemCount(bot, "water_bucket") >= 1 && itemCount(bot, "bucket") >= 1 && itemCount(bot, "lava_bucket") < 1 && AIR_RE.test(n);',
      "if (waterDry && !deferredWater) { const placed = await placePhaseWater", '&& itemCount(bot, "lava_bucket") < 1) {',
      'if (bfs.size > 0 && live.length > 0 && (sc.drainWaits || 0) > 0 && itemCount(bot, "water_bucket") >= 1) { sc.drainWaits -= 1; await ctx?.sleep?.(400); return',
      'reason: "speedrun-wait", message: "speedrun-cast: waiting for recovered phase water to drain"',
      'if (bfs.size > 0 && live.length > 0 && sc.phaseIdx > 0 && sc.phaseIdx < P.phases.length && itemCount(bot, "water_bucket") < 1 && itemCount(bot, "bucket") >= 2)',
      "if (rec?.nostall) return rec.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(rec); if (rec?.acted || !WATER_RE.test",
      'message: "speedrun-cast: recovered phase water to unblock lava ring"', "if (desc && (sc.stalls < 2 || sc.waypointHopCap === 1))",
      'const wpHop = sc.waypointHopCap === 1 ? 1 : Math.min(3, dPath.length - 1), wp = dPath[wpHop]', "sc.waypointHopCap = sc.waypointHopCap === 1 && sc.waypointModeUntil > Date.now() ? 3",
      'if (wpHop > 1 && (sc.waypointSteps || 0) < 24) { sc.waypointHopCap = 1;', 'message: "speedrun-cast: compressing descend to 1-hop"', "sc.waypointModeUntil = 0; sc.waypointHopCap = 3; } else if (dPath",
      'const wcP = sc.phaseIdx > 0 && sc.phaseIdx < P.phases.length ? siteCell(site, P.phases[sc.phaseIdx].water) : null, hadPhaseWater = Boolean(wcP && bfs.size > 0 && live.length > 0',
      "if (hadPhaseWater && wcP && !WATER_RE.test(bname(blockAt(bot, wcP.x, wcP.y, wcP.z))) && live.length > 0 && itemCount(bot, \"bucket\") >= 1)", 'message: "speedrun-cast: recovered phase water to retry lava"',
    ]) ok(added.join("\n").includes(tok), `added missing ${tok.slice(0, 80)}`);
    for (const tok of ["if (!isWaterLike(blockAt(bot, wc.x, wc.y, wc.z))) { const placed = await placePhaseWater", "if (missingFrame > 0 && !lavaReachableFrom(bot, sc, free, bfs)) {", "if (desc && sc.stalls < 2) {", "if (dPath && dPath.length - 1 > 3 && gbFree) { const wp = dPath[sc.waypointHopCap === 1 ? 1 : Math.min(3, dPath.length - 1)], wr ="]) ok(removed.join("\n").includes(tok), `removed missing ${tok.slice(0, 80)}`);
    for (const bad of ["4.2", "sneak = true", 'setControlState("sneak", true)', "waitForTicks", "109,66,190", "107,65,190", "107,66,191", "109,63,188", "106,62,186", "104,61,184", "109,61,189", "106,63,189", "13,23"]) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added.join("\n"), /\b(?:103|105|106|107|108|109|110),6[0-5],18[6-9]\b|\b(?:104|105|106|109),6[0-5],18[4-9]\b/); eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/clear-run.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    ok(ledger.length >= 10, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, 0, [0, 0], 0, true, 0], e.label);
    await settle(); eq(warnings, []); const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF"); assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"0f55269"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
