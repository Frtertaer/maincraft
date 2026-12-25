// m2b62-qa independent adversarial suite for pinned author range e798f97..cd6d90d (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, ok = (b, m) => assert.ok(b, m), kk = (x, y, z) => `${x},${y},${z}`;
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
function note(e) { ledger.push(e); }
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
const EXPOSE = (s) => { for (const nm of ["standSafeAfterWater", "predictedWaterKeys", "placePhaseWater", "reachStand"]) s = s.includes(`async function ${nm}(`) ? rep(s, `async function ${nm}(`, `export async function ${nm}(`) : rep(s, `function ${nm}(`, `export function ${nm}(`); return s; };
async function loadMod(tag, transform = EXPOSE) { const url = new URL(SURL.href + `?qa-m2b62-${tag}`); const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } }); try { return await import(url.href); } finally { hook.deregister(); } }
const E = await loadMod("expose");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, PASSABLE_RE = /^(air|cave_air|void_air|short_grass|tall_grass|fern|large_fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (FLUID_RE.test(name) ? "empty" : (o.solid === false ? "empty" : "block")), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air", { solid: false }), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), WLOG = B("stone", { wl: true });
const SITE = { ox: 0, oy: 60, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, key: "qa-m2b62-s1", needed: 10, blockedKeys: new Set() };
const PH0 = S.SPEEDRUN_MOLD_PLAN.phases[0], WC = { x: 1, y: 64, z: -1 }, REF = { x: 1, y: 64, z: -2 };
const cell = (x, y, z) => ({ x, y, z, key: kk(x, y, z) });
const RIM = { x: 1, y: 65, z: 1, key: "1,65,1", hops: 2 }, SHORE = { x: 3, y: 64, z: 0, key: "3,64,0", hops: 3 }, HIGH = { x: 3, y: 65, z: 1, key: "3,65,1", hops: 2 };

const mkWorld = ({ extra = [], frames = false } = {}) => { const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b); put(REF.x, REF.y, REF.z, OBS); for (const [x, y, z, b] of extra) put(x, y, z, b); if (frames) for (const [u, vv, w] of S.SPEEDRUN_MOLD_PLAN.frame) { if (u === 1 && vv === 0 && w === 0) continue; put(SITE.ox + u, SITE.oy + vv, SITE.oz + w, OBS); } return blocks; };
const mkItems = ({ wb = 1, bk = 1, lb = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: lb }, { name: "flint_and_steel", count: 0 }, { name: "cobblestone", count: 0 }];
function mkBot(blocks, start = [10.5, 64, 0.5], { wb = 1, bk = 1, lb = 0 } = {}) {
  const bot = new EventEmitter(), inv = mkItems({ wb, bk, lb }), ops = [], gotoLog = [], wet = [], controls = {}, sneakTrue = [], looks = [], acts = [];
  const item = (n) => inv.find((i) => i.name === n), add = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; inv.push(it); } it.count += 1; return it; }, take = (n) => { const it = item(n); if (it && it.count > 0) { it.count -= 1; return true; } return false; };
  const at = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  Object.assign(bot, { entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true }, inventory: { items: () => inv, slots: [] }, heldItem: null, _toolLock: false,
    getControlState: (n) => (n === "sneak" ? false : !!controls[n]), setControlState: (n, on) => { controls[n] = !!on; if (n === "sneak" && on) sneakTrue.push(1); },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = at(x, y, z); return Object.assign(Object.create(b), { position: v(x, y, z) }); },
    lookAt: async (pt) => { looks.push(pt); bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; }, placeBlock: async () => false });
  bot.activateItem = async () => { ops.push("activate"); if (bot.heldItem?.name === "water_bucket") { blocks.set(kk(WC.x, WC.y, WC.z), WATER); acts.push("water"); return true; } return true; };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const listeners = () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0), iron = () => [item("iron_pickaxe").used || 0, item("iron_pickaxe").durabilityUsed || 0];
  const count = (n) => item(n)?.count || 0, actBal = () => ops.filter((o) => o === "activate").length === ops.filter((o) => o === "deactivate").length;
  return { bot, blocks, ops, gotoLog, wet, sneakTrue, looks, acts, item, add, take, count, iron, actBal, listeners, at };
}
const budgetOf = (c = 0) => ({ count: c, used: c, max: 2 });
function makeCtx(w, { budget = budgetOf(0), mode = "ok", state = {} } = {}) {
  return { gotoBudget: budget, state, mcData: {}, sleep: async () => {}, log: () => {},
    executeAction: async (_b, cmd) => { if (cmd.type !== "goto") return { ok: false, message: `bad ${cmd.type}` }; const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z); w.gotoLog.push(kk(tx, ty, tz));
      if (typeof mode === "function") return await mode(cmd, w);
      if (mode === "lava") return { ok: false, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" };
      if (mode === "budget") return { ok: false, reason: "goto-budget", message: "speedrun goto budget spent" };
      if (mode === "no_path") return { ok: false, reason: "no_path", message: "no path found" };
      if (mode === "timeout") return { ok: false, reason: "timeout", message: "goto timed out" };
      for (const yy of [ty, ty + 1]) { const q = w.at(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name)) w.wet.push(kk(tx, ty, tz)); }
      w.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; } };
}
function chainBfs(cands) { const map = new Map(); let fx = 10; for (const c of cands) { let prev = null; for (let h = 0; h < c.hops; h += 1) { const key = kk(fx, 64, h); map.set(key, { x: fx, y: 64, z: h, key, hops: h, parent: prev }); prev = key; fx += 1; } map.set(c.key, { x: c.x, y: c.y, z: c.z, key: c.key, hops: c.hops, parent: prev }); fx += 30; } return map; }
function pathBfs(start, target, hops, mid = null) { const map = new Map(), s = { x: start.x, y: start.y, z: start.z, key: kk(start.x, start.y, start.z), hops: 0, parent: null }; map.set(s.key, s); let prev = s.key; for (let h = 1; h < hops; h += 1) { const c = mid && h === 1 ? mid : { x: 100 + h, y: start.y, z: start.z }; const key = kk(c.x, c.y, c.z); map.set(key, { x: c.x, y: c.y, z: c.z, key, hops: h, parent: prev }); prev = key; } if (hops > 0) map.set(kk(target.x, target.y, target.z), { x: target.x, y: target.y, z: target.z, key: kk(target.x, target.y, target.z), hops, parent: prev }); return map; }

async function qa1a(mod) { const blocks = mkWorld(), w = mkBot(blocks), pKeys = mod.predictedWaterKeys(w.bot, SITE, PH0), rimSafe = mod.standSafeAfterWater(RIM, pKeys), shoreSafe = mod.standSafeAfterWater(SHORE, pKeys), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 }, budget = budgetOf(0), ctx = makeCtx(w, { budget }); const r = await mod.placePhaseWater(w.bot, sc, SITE, PH0, ctx, null, chainBfs([RIM, SHORE]), () => {}); const water = blocks.get(kk(WC.x, WC.y, WC.z))?.name; note({ label: "qa1a", max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() }); return { r, w, blocks, sc, budget, pKeys, rimSafe, shoreSafe, water, good: rimSafe === false && shoreSafe === true && r?.ok === true && r?.acted === true && r?.reason === "speedrun-water" && w.gotoLog.length === 1 && w.gotoLog[0] === SHORE.key && water === "water" && budget.count <= 2 && Object.keys(sc.standBans).length === 0 && w.wet.length === 0 && w.sneakTrue.length === 0 && w.actBal() && w.listeners() === 0 && w.iron()[0] === 0 && w.iron()[1] === 0 }; }
async function qa1b(mod) { const blocks = mkWorld(), w = mkBot(blocks), pKeys = mod.predictedWaterKeys(w.bot, SITE, PH0), hSafe = mod.standSafeAfterWater(HIGH, pKeys), sSafe = mod.standSafeAfterWater(SHORE, pKeys), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 }, budget = budgetOf(0), ctx = makeCtx(w, { budget }); const r = await mod.placePhaseWater(w.bot, sc, SITE, PH0, ctx, null, chainBfs([HIGH, SHORE]), () => {}); const water = blocks.get(kk(WC.x, WC.y, WC.z))?.name; note({ label: "qa1b", max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() }); return { r, w, sc, budget, water, hSafe, sSafe, good: hSafe === true && sSafe === true && r?.ok === true && r?.acted === true && r?.reason === "speedrun-water" && w.gotoLog.length === 1 && w.gotoLog[0] === SHORE.key && w.gotoLog[0] !== HIGH.key && water === "water" && budget.count <= 2 && Object.keys(sc.standBans).length === 0 && w.wet.length === 0 && w.sneakTrue.length === 0 && w.actBal() && w.listeners() === 0 && w.iron()[0] === 0 && w.iron()[1] === 0 }; }

suite("[QA-1] standSafeAfterWater y-1 rejection + placePhaseWater shore priority (s.y<=wc.y) and fallback/budget branches", async (check) => {
  await check("(a) rim R (y=wc.y+1) over predicted y-1 overflow is rejected; placePhaseWater picks shore S (y=wc.y, hops 3) and places water", async () => {
    const t = await qa1a(E), pKeys = t.pKeys;
    ok(pKeys.has("1,64,0"), "predicted overflow key 1,64,0 must exist at rim R y-1");
    eq([t.rimSafe, t.shoreSafe], [false, true], "standSafeAfterWater must reject rim y-1 water and keep clean shore");
    ok(t.good, `QA-1a bad: r=${JSON.stringify(t.r)} goto=${JSON.stringify(t.w.gotoLog)} water=${t.water} rimSafe=${t.rimSafe} shoreSafe=${t.shoreSafe}`);
    eq([t.w.gotoLog, t.budget.count, t.w.wet, t.w.iron(), t.w.sneakTrue, t.w.actBal(), t.w.listeners()], [[SHORE.key], 1, [], [0, 0], [], true, 0], "QA-1a invariants");
  });
  await check("(b) both H (y=wc.y+1, hops 2) and S (y=wc.y, hops 3) safe -> shore priority selects S, never H", async () => {
    const t = await qa1b(E);
    ok(t.good, `QA-1b bad: r=${JSON.stringify(t.r)} goto=${JSON.stringify(t.w.gotoLog)} water=${t.water} hSafe=${t.hSafe} sSafe=${t.sSafe}`);
    eq([t.hSafe, t.sSafe, t.w.gotoLog, t.budget.count], [true, true, [SHORE.key], 1], "QA-1b both safe, shore S chosen");
  });
  await check("(c) shore empty -> safe fallback; strict-subset shore budget/lava -> single useAt stop; unreachable shore -> bounded budget", async () => {
    { const blocks = mkWorld(), w = mkBot(blocks), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 }, budget = budgetOf(0), ctx = makeCtx(w, { budget }); const r = await E.placePhaseWater(w.bot, sc, SITE, PH0, ctx, null, chainBfs([HIGH]), () => {});
      eq([r?.ok, r?.acted, r?.reason, w.gotoLog, blocks.get(kk(WC.x, WC.y, WC.z))?.name, budget.count <= 2], [true, true, "speedrun-water", [HIGH.key], "water", true], "shore-empty fallback to safe");
      note({ label: "qa1c-empty", max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() }); }
    { const blocks = mkWorld(), w = mkBot(blocks), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 }, budget = budgetOf(2), ctx = makeCtx(w, { budget }); const r = await E.placePhaseWater(w.bot, sc, SITE, PH0, ctx, null, chainBfs([HIGH, SHORE]), () => {});
      eq([r.acted, r.nostall, r.reason, budget.count, w.gotoLog.length, Object.keys(sc.standBans).length, w.ops.filter((o) => o === "activate").length, w.actBal()], [false, true, "speedrun-budget", 2, 0, 0, 0, true], "shore budget 2/2 immediate stop, no double budget");
      note({ label: "qa1c-budget", max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() }); }
    { const blocks = mkWorld({ extra: [[1, 63, 0, WATER]] }), w = mkBot(blocks, [0.5, 64, 0.5]), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 }, budget = budgetOf(0), ctx = makeCtx(w, { budget, mode: "lava" }); const r = await E.placePhaseWater(w.bot, sc, SITE, PH0, ctx, null, chainBfs([HIGH, SHORE]), () => {});
      eq([r.acted, r.nostall, r.reason, budget.count <= 2, w.gotoLog.length, w.gotoLog.includes(HIGH.key), w.gotoLog.includes(SHORE.key), Object.keys(sc.standBans).length, w.ops.filter((o) => o === "activate").length, w.actBal()], [false, true, "speedrun-lava", true, 1, false, false, 0, 0, true], "shore lava via rim guard immediate stop");
      note({ label: "qa1c-lava", max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() }); }
    { const blocks = mkWorld(), w = mkBot(blocks), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 }, budget = budgetOf(0), ctx = makeCtx(w, { budget, mode: "timeout" }); const r = await E.placePhaseWater(w.bot, sc, SITE, PH0, ctx, null, chainBfs([HIGH, SHORE]), () => {});
      eq([r.acted, r.nostall ?? null, r.message, budget.count <= 2, w.gotoLog, w.gotoLog.includes(HIGH.key), w.ops.filter((o) => o === "activate").length, w.actBal()], [false, null, "speedrun-cast: stand unreachable", true, [SHORE.key], false, 0, true], "shore unreachable bounded budget");
      note({ label: "qa1c-unreach", max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() }); }
  });
});

async function qa2bRun(mod) {
  const blocks = mkWorld({ extra: [[5, 63, 1, STONE], [5, 63, 0, STONE], [4, 63, 0, STONE], [4, 63, 1, WATER]], frames: true }), w = mkBot(blocks, [5.5, 64, 1.5], { lb: 1 });
  const state = {}, sc = state._speedrunCast = { poolKey: "qa-pool", site: SITE, siteKey: SITE.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0 }, pool = { key: "qa-pool", pos: { x: 0, y: 60, z: 0 }, sources: [] };
  let mode = "timeout", maxBudget = 0; const lagReasons = [], lagBans = [], lagStalls = [], lagGotos = [], rec = [];
  const ctx = { state, mcData: {}, sleep: async () => {}, log: () => {}, gotoBudget: budgetOf(0), executeAction: async (_b, cmd) => { if (cmd.type !== "goto") return { ok: false, message: "bad" }; const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), key = kk(tx, ty, tz); w.gotoLog.push(key); if (mode === "timeout") return { ok: false, reason: "timeout", message: "goto timed out" }; for (const yy of [ty, ty + 1]) { const q = w.at(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name)) w.wet.push(kk(tx, ty, tz)); } w.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; } };
  for (let t = 1; t <= 14; t += 1) { ctx.gotoBudget = budgetOf(0); const before = w.gotoLog.length, r = await mod.executeSpeedrunCastStep(w.bot, state, pool, ctx); maxBudget = Math.max(maxBudget, ctx.gotoBudget.count); lagReasons.push([r.ok, r.acted, r.reason]); lagBans.push(Object.keys(sc.standBans).length); lagStalls.push(sc.stalls); lagGotos.push(w.gotoLog.length - before); }
  const lagAllWaypoint = lagReasons.every((x) => x[0] === true && x[1] === false && x[2] === "speedrun-waypoint"), lagBans0 = lagBans.every((x) => x === 0), lagStalls0 = lagStalls.every((x) => x === 0), lagGotos1 = lagGotos.every((x) => x === 1), lagSiteBan = Boolean(state._speedrunBannedSites && Object.keys(state._speedrunBannedSites).length), lagCastSame = state._speedrunCast === sc;
  mode = "recover"; let recOk = false;
  for (let t = 15; t <= 24; t += 1) { ctx.gotoBudget = budgetOf(0); const r = await mod.executeSpeedrunCastStep(w.bot, state, pool, ctx); maxBudget = Math.max(maxBudget, ctx.gotoBudget.count); rec.push([r.ok, r.acted, r.reason]); if (r.reason === "speedrun-water" && r.acted === true) { recOk = true; break; } }
  const finalBans = Object.keys(sc.standBans || {}).length, finalStalls = sc.stalls, finalSiteBan = Boolean(state._speedrunBannedSites && Object.keys(state._speedrunBannedSites).length), waterPlaced = blocks.get(kk(WC.x, WC.y, WC.z))?.name === "water", castSame = state._speedrunCast === sc;
  note({ label: "qa2b", max: 2, count: maxBudget, gotosMax: Math.max(...lagGotos, 0), wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() });
  const good = lagAllWaypoint && lagBans0 && lagStalls0 && lagGotos1 && !lagSiteBan && lagCastSame && maxBudget <= 2 && recOk && waterPlaced && finalBans === 0 && finalStalls === 0 && !finalSiteBan && castSame && w.wet.length === 0 && w.iron()[0] === 0 && w.iron()[1] === 0 && w.sneakTrue.length === 0 && w.actBal() && w.listeners() === 0;
  return { good, lagReasons, lagBans, lagStalls, lagGotos, rec, maxBudget, finalBans, finalStalls, finalSiteBan, waterPlaced, lagSiteBan, castSame, w, sc, state };
}
async function reachOne(mod, { water = [], start = [0.5, 64, 0.5], target = cell(6, 64, 0), hops = 6, mid = cell(1, 64, 0), mode = "ok", budgetCount = 0, bfs = undefined } = {}) {
  const blocks = new Map(); for (const [x, y, z, b] of water) blocks.set(kk(x, y, z), b);
  const w = mkBot(blocks, start), budget = { count: budgetCount, used: budgetCount, max: 2 }, ctx = makeCtx(w, { budget, mode, state: {} }), sc = { standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, stalls: 0 };
  const map = bfs !== undefined ? bfs : pathBfs(cell(Math.floor(start[0]), Math.floor(start[1]), Math.floor(start[2])), target, hops, mid);
  const t0 = Date.now(), r = await mod.reachStand(w.bot, sc, target, null, ctx, map), t1 = Date.now();
  note({ label: `reach-${target.key}-${hops}-${budgetCount}`, max: budget.max, count: budget.count, gotosMax: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners() });
  return { w, blocks, sc, budget, r, t0, t1, ctx, map };
}

suite("[QA-2] reachStand rim-over-water guard: 8-neighbor orth/diag/waterlogged, 1-hop step, 14-tick full lag without bans", async (check) => {
  await check("(a) orth, diagonal and waterlogged y-1 rim all trigger 1-hop path[1] step, waypoint flags, nostall waypoint, 0 bans, budget<=2", async () => {
    for (const [label, water] of [["orth", [[1, 63, 0, WATER]]], ["diag", [[1, 63, 1, WATER]]], ["waterlogged", [[1, 63, 0, WLOG]]]]) {
      const t = await reachOne(E, { water, target: cell(6, 64, 0), hops: 6, mid: cell(1, 64, 0), mode: "ok" });
      eq([t.r.ok, t.r.budget, t.r.reason, t.r.message, t.r.moved], [false, true, "speedrun-waypoint", "speedrun-cast: rim step in progress", true], label);
      eq([t.w.gotoLog, t.w.gotoLog.includes("6,64,0"), Object.keys(t.sc.standBans).length, t.budget.count, t.w.wet], [["1,64,0"], false, 0, 1, []], label + " one-hop step");
      ok(t.sc.waypointModeUntil > t.t0 && t.sc.waypointModeUntil <= t.t1 + 15000 + 100 && t.sc.waypointHopCap === 1, `${label} waypoint flags`);
    }
  });
  await check("(b) 14 consecutive full goto timeouts on water-rim ridge: all nostall waypoint, 0 standBans, 0 stalls, site kept, budget<=2/tick; tick 15+ recovers and pours", async () => {
    const t = await qa2bRun(S);
    ok(t.good, `QA-2b bad: lagReasons=${JSON.stringify(t.lagReasons.slice(0, 3))} lagBans=${t.lagBans.slice(0, 3)} lagStalls=${t.lagStalls.slice(0, 3)} lagGotos=${t.lagGotos.slice(0, 3)} rec=${JSON.stringify(t.rec)} maxBudget=${t.maxBudget} finalBans=${t.finalBans} finalStalls=${t.finalStalls} siteBan=${t.lagSiteBan || t.finalSiteBan} water=${t.waterPlaced}`);
    eq([t.lagReasons.length, t.lagBans.every((x) => x === 0), t.lagStalls.every((x) => x === 0), t.lagGotos.every((x) => x === 1), t.lagSiteBan, t.waterPlaced, t.rec.length >= 1], [14, true, true, true, false, true, true], "QA-2b lag invariants");
  });
});

suite("[QA-3] reachStand edge/negative branches: hops===1, !path no_path, lava/budget priority, dry-corridor 90s ban", async (check) => {
  await check("(a) rim ridge with hops===1: guard does not intercept -> direct 1-hop goto, no waypoint loop", async () => {
    const t = await reachOne(E, { water: [[1, 63, 0, WATER]], target: cell(6, 64, 0), hops: 1, mode: "ok" });
    eq([t.r.ok, t.r.reason ?? null, t.w.gotoLog, Object.keys(t.sc.standBans).length, t.budget.count], [true, null, ["6,64,0"], 0, 1], "hops===1 direct");
    const r2 = await E.reachStand(t.w.bot, t.sc, cell(6, 64, 0), null, t.ctx, t.map);
    eq([r2.ok, t.w.gotoLog.length], [true, 1], "second call already at cell, no loop/goto");
  });
  await check("(b) rim ridge with !path: guard does not fire -> honest 90000ms no_path stand ban", async () => {
    const t = await reachOne(E, { water: [[1, 63, 0, WATER]], target: cell(6, 64, 0), hops: 0, bfs: new Map(), mode: "no_path" });
    const ban = t.sc.standBans["6,64,0"];
    eq([t.r.ok, t.r.reason, t.w.gotoLog, t.budget.count], [false, "no_path", ["6,64,0"], 1], "no_path ban");
    ok(ban >= t.t0 + 90000 && ban <= t.t1 + 90000, `no_path ban TTL 90000ms got ${ban - t.t0}`);
  });
  await check("(c) hazards/budget priority on rim: speedrun-lava, isLavaHazardNow and gotoBudget 2/2 return immediately with 0 bans", async () => {
    const lava = await reachOne(E, { water: [[1, 63, 0, WATER]], target: cell(6, 64, 0), hops: 6, mid: cell(1, 64, 0), mode: "lava" });
    eq([lava.r.ok, lava.r.acted, lava.r.fallback, lava.r.nostall, lava.r.reason, lava.w.gotoLog, Object.keys(lava.sc.standBans).length, lava.budget.count], [true, false, false, true, "speedrun-lava", ["1,64,0"], 0, 1], "speedrun-lava priority");
    const haz = await reachOne(E, { water: [[1, 63, 0, WATER]], target: cell(6, 64, 0), hops: 6, mid: cell(1, 64, 0), mode: async (_cmd, w) => { w.bot.entity.isInLava = true; return { ok: true, message: "arrived" }; } });
    eq([haz.r.ok, haz.r.acted, haz.r.nostall, haz.r.reason, haz.w.gotoLog, Object.keys(haz.sc.standBans).length, haz.budget.count], [true, false, true, "speedrun-lava", ["1,64,0"], 0, 1], "isLavaHazardNow priority");
    const bud = await reachOne(E, { water: [[1, 63, 0, WATER]], target: cell(6, 64, 0), hops: 6, mid: cell(1, 64, 0), budgetCount: 2, mode: "ok" });
    eq([bud.r.ok, bud.r.budget, bud.r.reason, bud.r.moved, bud.w.gotoLog, Object.keys(bud.sc.standBans).length, bud.budget.count], [false, true, "goto-budget", false, [], 0, 2], "gotoBudget 2/2 priority");
    ok(bud.r.reason !== "speedrun-waypoint", "budget must not be swallowed as waypoint");
  });
  await check("(d) dry corridor (no water in 8 y-1 neighbors) timeout hops=2 still bans 90s; same hops=2 on water-rim does not ban", async () => {
    const dry = await reachOne(E, { water: [], target: cell(6, 64, 0), hops: 2, mid: cell(1, 64, 0), mode: "timeout" });
    const ban = dry.sc.standBans["6,64,0"];
    eq([dry.r.ok, dry.r.reason, dry.w.gotoLog, dry.budget.count], [false, "timeout", ["6,64,0"], 1], "dry corridor ban");
    ok(ban >= dry.t0 + 90000 && ban <= dry.t1 + 90000, `dry ban TTL 90000ms got ${ban - dry.t0}`);
    const rim = await reachOne(E, { water: [[1, 63, 0, WATER]], target: cell(6, 64, 0), hops: 2, mid: cell(1, 64, 0), mode: "timeout" });
    eq([rim.r.ok, rim.r.budget, rim.r.reason, rim.w.gotoLog, Object.keys(rim.sc.standBans).length, rim.budget.count], [false, true, "speedrun-waypoint", ["1,64,0"], 0, 1], "rim hops=2 contrast no ban");
  });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key fixes", async (check) => {
  await check("(a) reverting standSafeAfterWater [y-1,y,y+1] -> [y,y+1] breaks QA-1a (rim R over y-1 overflow no longer rejected)", async () => {
    const base = await qa1a(E); ok(base.good, `baseline QA-1a must pass: ${JSON.stringify({ r: base.r, rimSafe: base.rimSafe, shoreSafe: base.shoreSafe, goto: base.w.gotoLog })}`);
    const M = await loadMod("neg-80", (s) => EXPOSE(rep(s, "for (const yy of [y - 1, y, y + 1])", "for (const yy of [y, y + 1])")));
    const m = await qa1a(M);
    ok(!m.good, `QA-1a mutant must fail: rimSafe=${m.rimSafe} r=${JSON.stringify(m.r)}`);
    eq([m.rimSafe, base.rimSafe], [true, false], "mutant must lose y-1 rejection");
  });
  await check("(b) disabling shore filter s.y<=wc.y breaks QA-1b (picks high rim H instead of shore S)", async () => {
    const base = await qa1b(E); ok(base.good, `baseline QA-1b must pass: ${JSON.stringify(base.w.gotoLog)}`);
    const M = await loadMod("neg-shore", (s) => EXPOSE(rep(s, "const shore = safe.filter((s) => s.y <= wc.y);", "const shore = safe.slice();"))), m = await qa1b(M);
    ok(!m.good, `QA-1b mutant must fail: goto=${JSON.stringify(m.w.gotoLog)}`);
    eq([base.w.gotoLog[0], m.w.gotoLog[0], m.w.gotoLog[0] === HIGH.key], [SHORE.key, HIGH.key, true], "mutant picks H, baseline S");
  });
  await check("(c) disabling rim-over-water guard in reachStand breaks QA-2b (14-tick lag bans stands / bans site)", async () => {
    const base = await qa2bRun(S); ok(base.good, `baseline QA-2b must pass: lagBans=${base.lagBans.slice(0, 3)} rec=${JSON.stringify(base.rec)}`);
    const M = await loadMod("neg-guard", (s) => EXPOSE(rep(s, "if (path && hops > 1 && rimWater) {", "if (false) {"))), m = await qa2bRun(M);
    ok(!m.good, "QA-2b mutant must fail");
    const evidence = m.lagBans.some((x) => x > 0) || m.lagStalls.some((x) => x > 0) || m.lagSiteBan || m.lagReasons.some((x) => x[2] !== "speedrun-waypoint");
    ok(evidence, `mutant must show bans/stalls/non-waypoint: lagReasons=${JSON.stringify(m.lagReasons.slice(0, 2))} lagBans=${m.lagBans.slice(0, 2)} lagStalls=${m.lagStalls.slice(0, 2)} lagSiteBan=${m.lagSiteBan}`);
  });
});

const BASE_ANCHORS = ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "bot._toolLock = hadLock", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "phase0SealCell", "out.truncated = head < queue.length;", "const pts =", "slice(0, 3)", "if (onUpd && offName)", "maxMs = 1200, stepMs = 120", "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"', "function isLavaHazardNow(bot) {", "function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {", "function hasRayMargin(bot, stand, ref, target, aimPt) {", 'if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };', 'if (held === "lava_bucket") {', 'const list = rRef && rTgt && rItem === "lava_bucket" ? out.filter((s) => s.margin === 1) : out;', 'if (act.reason === "speedrun-lava") return act; if (act.reason === "ray-blocked") continue;', "if (near || siteNear) sc.poolKey = poolKey; else sc = null; } else sc = null;", "Math.abs(ib[0] - ia[0]) <= 2", "Date.now() + 90000", "if (!opts.bfsMap) for (const cap of [900, 1800]) { if (!map?.truncated || (best && best.scoopStands.length >= 4)) break; map = speedrunBfsReachable(bot, me, cap); best = run(map) || best; }", "function predictedWaterKeys(bot, site, ph) {", "const waterOpen = (b) => Boolean(b) && (dryPassable(b) || WATER_RE.test(bname(b)));", "if (wc.y >= site.oy + 1 && waterOpen(blockAt(bot, nx, wc.y, nz)))", "addDrop(wc.x, wc.y - 1, wc.z);", "for (const [dx, dz] of DIRS4) { const nx = wc.x + dx", "pKeys = predictedWaterKeys(bot, site, phase);", 'const isBudgetReason = (r) => Boolean(r?.budget || r?.reason === "goto-budget" || r?.reason === "no-goto" || r?.reason === "speedrun-budget");', 'const budgetStop = (r) => ({ ok: true, acted: false, done: false, fallback: false, nostall: true, reason: "speedrun-budget", message: r?.message || "speedrun goto budget spent" });', 'if (res?.reason === "speedrun-cast: all scoop stands refused" && gbSpent) return budgetStop(null);', 'if (res?.nostall || isBudgetReason(res)) return res.reason === "speedrun-lava" ? lavaAbort() : budgetStop(res);', "clearMoveControls(bot);", "async function clickUseItem(bot, pt, ctx)", "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }", "if (invWater >= 1 && i + 1 < picks.length) continue;", "recovered=false", "recovered=true", 'const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);', "if (missingFrame > 0 && live.length > 0 && bfs.size === 0 && (Number(sc.stalls) || 0) < 2) { const step = nearestSafeStepOff(bot, sc.banned || sc.standBans, live);", "const curLocal = sc.cellIdx < phase.cells.length ? phase.cells[sc.cellIdx] : null, local = (sc.phaseIdx === 0 ? phase0SealCell(bot, site, phase) : null) || curLocal;", "sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3;"];
const NEW_ANCHORS = ["for (const yy of [y - 1, y, y + 1])", "const safe = stands.filter((s) => standSafeAfterWater(s, pKeys));", "const shore = safe.filter((s) => s.y <= wc.y);", "const list = shore.length ? shore : (safe.length ? safe : stands);", "if (shore.length && shore.length < safe.length) stands = list;", "const cx = Math.floor(me.x), cy = Math.floor(me.y), cz = Math.floor(me.z);", "let rimWater = false; if (path && hops > 1) for (let dx = -1; dx <= 1 && !rimWater; dx += 1)", "if (!dx && !dz) continue;", "if (b && (b.waterlogged || WATER_RE.test(bname(b)))) rimWater = true;", "if (path && hops > 1 && rimWater) { let moved = false;", "new Vec3(path[1].x + 0.5, path[1].y, path[1].z + 0.5)", "if (sc) { sc.waypointModeUntil = Date.now() + 15000; sc.waypointHopCap = 1; }", 'if (r?.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort();', 'if (isBudgetReason(r)) return { ok: false, budget: true, moved: Boolean(moved), reason: r.reason || "speedrun-budget"', 'reason: "speedrun-waypoint", message: "speedrun-cast: rim step in progress"', "sc.standBans[key] = Date.now() + 90000;", "const wpReady = !!(wpActive && path && wpSteps < 24 && hops > 1 && (hops > 3 || wpHop === 1));"];

suite("[QA-5] immutable git audit e798f97..cd6d90d, anchors, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "e798f97", author = "cd6d90d";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +7/-2 (net +5<=25, 781<=801), Vec3-only, 18 exports, MOLD + all m2b45..61 anchors incl m2b54-qa:250, 0 diff untouched/frozen/tests, no seed/4.2/sneak", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["7", "2", cast]], "only speedrun-cast +7/-2");
    ok(7 - 2 === 5 && 5 <= 25, "net +5 <= +25");
    const src = git("show", `${author}:${cast}`), bsrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 801], [781, true], "wc 781 <= 801");
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`], "Vec3-only import");
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort(), "18 exports"); ok(names.length === 18, "18 exports count");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); }; eq(planLit(src), planLit(bsrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]], "MOLD shape");
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN frozen");
    const slice = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); return i >= 0 && j > i ? s.slice(i, j) : ""; };
    eq(slice(src, "async function useAt(", "const _useAt = useAt;"), slice(bsrc, "async function useAt(", "const _useAt = useAt;"), "useAt changed");
    eq(slice(src, "function predictedWaterKeys(", "function standSafeAfterWater("), slice(bsrc, "function predictedWaterKeys(", "function standSafeAfterWater("), "predictedWaterKeys changed");
    for (const tok of [...BASE_ANCHORS, ...NEW_ANCHORS]) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 80)}`);
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [7, 2], "hunk +7/-2 audited");
    for (const tok of ["for (const yy of [y - 1, y, y + 1])", "const cx = Math.floor(me.x), cy = Math.floor(me.y), cz = Math.floor(me.z);", "let rimWater = false; if (path && hops > 1)", "if (b && (b.waterlogged || WATER_RE.test(bname(b)))) rimWater = true;", "if (path && hops > 1 && rimWater)", "new Vec3(path[1].x + 0.5, path[1].y, path[1].z + 0.5)", 'reason: "speedrun-waypoint", message: "speedrun-cast: rim step in progress"', "const shore = safe.filter((s) => s.y <= wc.y);", "if (shore.length && shore.length < safe.length) stands = list;", 'let stands = standCells(bot, bfs, sc, [wc], face, { rayIgnore: keyOf(refCell.x, refCell.y, refCell.z), faceNormal: d }); if (!stands.length) continue;', 'const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);']) ok(added.join("\n").includes(tok), `added missing ${tok.slice(0, 80)}`);
    for (const tok of ["for (const yy of [y, y + 1]) if (waterKeys.has", 'if (!stands.length) continue; const safe = stands.filter((s) => standSafeAfterWater(s, pKeys))']) ok(removed.join("\n").includes(tok), `removed missing ${tok.slice(0, 80)}`);
    for (const bad of ["4.2", "sneak = true", "waitForTicks", "108,66,189", "109,66,189", "109,66,190", "107,65,190", "108,65,190", "105,65,189", "105,65,188", "106,63,189", "109,61,189", "13,23", "14,23"]) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added.join("\n"), /\b\d+\s*,\s*\d+\s*,\s*\d+\b/);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/clear-run.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", `untouched ${f}`);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only", async () => {
    ok(ledger.length >= 10, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.gotosMax <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, true, 0, [0, 0], 0, true, 0], `${e.label} max=${e.max} count=${e.count} gotos=${e.gotosMax} wet=${e.wet} iron=${e.iron} sneak=${e.sneak} bal=${e.bal} listen=${e.listen}`);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"cd6d90d"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
