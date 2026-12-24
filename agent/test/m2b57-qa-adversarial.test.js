// m2b57-qa independent adversarial suite for pinned author range cf44788..4fcbf6b (TEMP_SAME_FAMILY_QA)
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
const EXPOSE = (s) => { for (const [a, b] of [["function rayClear(", "export function rayClear("], ["function ensureCastState(", "export function ensureCastState("]]) s = rep(s, a, b); return rep(s, 'export function speedrunBfsReachable(bot, from, maxNodes = 420) {', 'export function speedrunBfsReachable(bot, from, maxNodes = 420) { if (typeof globalThis.__qaCaps !== "undefined") globalThis.__qaCaps.push(maxNodes);'); };
async function loadMod(tag, transform = EXPOSE) { const url = new URL(SURL.href + `?qa-m2b57-${tag}`); const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } }); try { return await import(url.href); } finally { hook.deregister(); } }
const E = await loadMod("expose");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass|fire)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), LAVA = B("lava"), NETHER = B("nether_portal");
const mkItems = ({ wb = 0, bk = 0, lb = 0, fs = 0, cob = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: lb }, { name: "flint_and_steel", count: fs }, { name: "cobblestone", count: cob }];

function mkSim({ blocks, items, start, goto = null }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter(), logs = [], ops = [], gotoLog = [], wet = [], events = [], sneakTrue = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, state = {}, budget = { count: 0, used: 0, max: 2 };
  const item = (n) => items.find((i) => i.name === n), have = (n) => { const it = item(n); return it && it.count > 0 ? it : null; }, addItem = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; }, takeItem = (n) => { const it = have(n); if (!it) return false; it.count -= 1; return true; };
  Object.assign(bot, {
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true },
    inventory: { items: () => items, slots: [] }, heldItem: null, _sneak: false, _toolLock: false,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = worldAt(x, y, z); return Object.assign(Object.create(b), { position: v(x, y, z) }); },
    lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; }, placeBlock: async () => true,
  });
  bot.activateItem = async () => {
    ops.push("activate"); const h = bot.heldItem?.name || "", aim = bot._aim; if (!aim) throw new Error("no aim");
    if (h === "bucket") {
      const tx = Math.floor(aim.x), ty = Math.floor(aim.y), tz = Math.floor(aim.z), k = kk(tx, ty, tz), cur = worldAt(tx, ty, tz);
      if (cur.name === "water") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("water_bucket"); events.push({ type: "water_scoop", cell: k }); return true; }
      if (cur.name === "lava") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("lava_bucket"); events.push({ type: "lava_scoop", cell: k }); return true; }
      throw new Error(`bucket at ${cur.name} ${k}`);
    }
    throw new Error(`unexpected activate ${h}`);
  };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type !== "goto") return { ok: false, message: `unexpected ${cmd.type}` };
    gotoLog.push(kk(Math.floor(cmd.x), Math.floor(cmd.y), Math.floor(cmd.z)));
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), r = goto ? goto({ tx, ty, tz, bot }) : { ok: true };
    if (r?.ok === false) return r;
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item, count: (n) => item(n)?.count || 0, actBal: () => ops.filter((o) => o === "activate").length === ops.filter((o) => o === "deactivate").length, listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0) };
}
const siteCell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const withCast = (w, site, poolKey, extra = {}) => { w.state._speedrunCast = Object.assign({ poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0 }, extra); return w.state._speedrunCast; };
const mkBot = (pos, blocks) => ({ entity: { position: new Vec3(...pos), eyeHeight: 1.62 }, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(blocks.get(kk(x, y, z)) || AIR), { position: new Vec3(x, y, z) }); }, getControlState: () => false });

const PINT = [[1, 1, 0], [1, 2, 0], [1, 3, 0], [2, 1, 0], [2, 2, 0], [2, 3, 0]];
const q1Site = () => ({ ox: -20, oy: 41, oz: -18, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 40, key: "qa-m2b57-q1" });
const q1Blocks = (site) => { const b = new Map(); for (const uv of PINT) { const c = siteCell(site, uv); b.set(kk(c.x, c.y, c.z), NETHER); } return b; };
const driftSc = (from, site) => ({ poolKey: from, site, siteKey: site.key, stage: "light", stalls: 1, standBans: { "1,2,3": Date.now() + 60000 }, phaseIdx: 1, cellIdx: 2, phaseWater: true, lightTries: 3, waypointModeUntil: Date.now() + 20000, waypointSteps: 4, waypointHopCap: 1 });
async function q1Exec(mod, from, to, { site = q1Site(), botPos = [-19.5, 41, -17.5], blocks = null } = {}) {
  const bl = blocks || q1Blocks(site), w = mkSim({ blocks: bl, items: mkItems({ wb: 1 }), start: botPos }), sc = driftSc(from, site), bans = sc.standBans, mode = sc.waypointModeUntil;
  w.state._speedrunCast = sc;
  const r = await mod.executeSpeedrunCastStep(w.bot, w.state, { key: to, pos: { x: 0, y: 0, z: 0 }, sources: [] }, w.ctx);
  note(w, `q1 ${from}->${to}`);
  return { w, sc, site, r, same: w.state._speedrunCast === sc, bans, mode };
}
function q2aFixture(banA = false) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = -5; x <= 0; x += 1) put(x, 40, 0, STONE);
  for (let z = 1; z <= 4; z += 1) put(-1, 40, z, STONE);
  const src = [];
  for (let z = -2; z <= 2; z += 1) { put(3, 42, z, LAVA); src.push({ x: 3, y: 42, z }); }
  put(2, 42, -3, LAVA); src.push({ x: 2, y: 42, z: -3 });
  put(-1, 41, 7, LAVA); src.push({ x: -1, y: 41, z: 7 });
  const site = { ox: -2, oy: 42, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 41, key: "qa-m2b57-2a", blockedKeys: new Set() }, wc = siteCell(site, [1, 4, -1]);
  put(wc.x, wc.y, wc.z, WATER);
  const w = mkSim({ blocks, items: mkItems({ bk: 1 }), start: [-4.5, 41, 0.5], goto: ({ tx, ty, tz }) => (tx === 0 && ty === 41 && tz === 0 ? { ok: false, reason: "no_path", message: "no path" } : { ok: true }) });
  const pool = { key: "qa-m2b57-2a-pool", pos: { x: 0, y: 41, z: 0 }, sources: src };
  const sc = withCast(w, site, pool.key, { phaseWater: true, standBans: banA ? { [kk(0, 41, 0)]: Date.now() + 60000 } : {} });
  return { w, pool, sc };
}
async function q2aRun(mod, banA = false) { const f = q2aFixture(banA), r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, `q2a banA=${banA}`); return { ...f, r, lb: f.w.count("lava_bucket"), goto: f.w.gotoLog.slice() }; }
function q2cFixture() {
  const Y = 41, L = 700, blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = 0; x <= L; x += 1) put(x, Y - 1, 0, STONE);
  const lava = { x: 500, y: Y, z: 3 }; put(lava.x, lava.y, lava.z, LAVA);
  const site = { ox: 501, oy: Y, oz: 3, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: Y, key: "qa-m2b57-2c", blockedKeys: new Set() }, wc = siteCell(site, [1, 4, -1]);
  put(wc.x, wc.y, wc.z, WATER);
  const w = mkSim({ blocks, items: mkItems({ bk: 1 }), start: [0.5, Y, 0.5] });
  const pool = { key: "qa-m2b57-2c-pool", pos: { x: 0, y: Y, z: 0 }, sources: [lava] };
  return { w, pool, sc: withCast(w, site, pool.key, { phaseWater: true }), site };
}
function q3aFixture() {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = -40; x <= -10; x += 1) for (let z = -30; z <= 0; z += 1) put(x, 40, z, STONE);
  const lt = { x: -15, y: 40, z: -10 }; put(lt.x, lt.y, lt.z, LAVA);
  const site = { ox: -25, oy: 41, oz: -18, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 40, key: "qa-m2b57-3a", blockedKeys: new Set() }, wc = siteCell(site, [1, 4, -1]);
  put(wc.x, wc.y, wc.z, WATER);
  const start = [-28.5, 41, -21.5], tmp = mkBot(start, blocks), all = E.speedrunBfsReachable(tmp, tmp.entity.position, 2000), srcC = new Vec3(lt.x + 0.5, lt.y + 0.5, lt.z + 0.5), vis = [];
  for (const k of all.keys()) { const [x, y, z] = k.split(",").map(Number), eye = new Vec3(x + 0.5, y + 1.62, z + 0.5); if (eye.distanceTo(srcC) <= 4 + 1e-9 && E.rayClear(tmp, eye, srcC, kk(lt.x, lt.y, lt.z), { noSource: true })) vis.push(k); }
  const gs = { descCell: null, phase: "descend" };
  const w = mkSim({ blocks, items: mkItems({ bk: 1 }), start, goto: ({ tx, ty, tz }) => { const k = kk(tx, ty, tz); return gs.phase === "descend" && gs.descCell && k === gs.descCell ? { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" } : { ok: true }; } });
  const pool = { key: "qa-m2b57-3a-pool", pos: { x: site.ox, y: site.oy, z: site.oz }, sources: [lt] }, bans = {};
  for (const k of vis) bans[k] = Date.now() + 60000;
  const sc = withCast(w, site, pool.key, { phaseWater: true, standBans: bans });
  return { w, pool, sc, gs, vis, site };
}
const bfsPathOf = (bfs, key) => { if (!bfs.has(key)) return null; const out = [], seen = new Set(); let k = key; while (k !== null && k !== undefined) { if (seen.has(k) || !bfs.has(k)) return null; seen.add(k); const n = bfs.get(k); out.push(k); if (n.hops === 0) return out.reverse(); k = n.parent; } return null; };
function descOf(bot, site, sc) {
  const bfs = E.speedrunBfsReachable(bot, bot.entity.position, 1800), p = bot.entity.position, cur = kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), cy = Math.floor(p.y), now = Date.now();
  let desc = null, best = Infinity;
  for (const k of bfs.keys()) { if (Number(sc.standBans?.[k]) > now || k === cur) continue; const [x, y, z] = k.split(",").map(Number); if (y > cy) continue; const s = Math.abs(y - (site.oy + 1)) * 4 + Math.hypot(x - site.ox, z - site.oz); if (s < best) { best = s; desc = k; } }
  const path = desc ? bfsPathOf(bfs, desc) : null;
  return { desc, wp: path ? path[Math.min(3, path.length - 1)] : null };
}
const seenStands = (bot, map, srcs) => { let n = 0; for (const k of map.keys()) { const [x, y, z] = k.split(",").map(Number), eye = new Vec3(x + 0.5, y + 1.62, z + 0.5); if (srcs.some((s) => { const c = new Vec3(s.x + 0.5, s.y + 0.5, s.z + 0.5); return eye.distanceTo(c) <= 4 + 1e-9 && E.rayClear(bot, eye, c, kk(s.x, s.y, s.z), { noSource: true }); })) n += 1; } return n; };
function q3bWorld({ snake = 520, near = [[104, 100]] } = {}) {
  const PL = S.SPEEDRUN_MOLD_PLAN, site = { ox: 100, oy: 41, oz: 100, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 40, key: "100,41,100,x" }, blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (const uv of PL.frame) { const c = siteCell(site, uv); put(c.x, c.y, c.z, OBS); }
  for (const uv of PL.mold) { const c = siteCell(site, uv); put(c.x, c.y, c.z, STONE); }
  for (let u = 0; u <= 4; u += 1) for (const w of [1, 2]) put(site.ox + u, site.oy, site.oz + w, STONE);
  for (let k = 0; k < snake; k += 1) for (const [x, z] of [[site.ox + 4 + k, site.oz + 3 + k], [site.ox + 5 + k, site.oz + 3 + k]]) put(x, 41, z, STONE);
  const srcs = [], add = (x, y, z) => { put(x, y, z, LAVA); srcs.push({ x, y, z }); };
  add(103, 40, 99); for (const [x, z] of near) add(x, 40, z);
  for (const [x, z] of [[583, 584], [581, 582], [586, 582], [584, 580], [582, 584], [585, 584], [583, 580], [581, 584], [584, 584], [580, 583], [586, 581], [582, 581]]) add(x, 40, z);
  const start = [site.ox + 3.5, 42, site.oz + 2.5], bot = mkBot(start, blocks), pool = { key: "qa-m2b57-3b-pool", pos: { x: start[0], y: 41, z: start[2] }, sources: srcs };
  return { site, bot, pool, srcs, start };
}

suite("[QA-1] ensureCastState same-lake sc retention (negative coords/boundary/siteNear) vs honest reset", async (check) => {
  await check("(a) active sc survives drift -14,-23->-13,-24, 10,20->12,18, -14,62,-23->-13,62,-24, and unparsable near+live-lava; same object, fields kept, poolKey updated, no replan", async () => {
    for (const [from, to] of [["-14,-23", "-13,-24"], ["10,20", "12,18"], ["-14,62,-23", "-13,62,-24"]]) {
      const o = await q1Exec(S, from, to), sc = o.sc;
      eq([o.r.ok, o.r.done, o.r.fallback, o.same, sc.poolKey, sc.site === o.site, sc.stalls, sc.phaseIdx, sc.cellIdx, sc.phaseWater, sc.lightTries, sc.waypointSteps, sc.waypointHopCap, sc.waypointModeUntil === o.mode, sc.standBans === o.bans, o.w.gotoLog.length, o.w.ops.filter((x) => x === "activate").length], [true, true, false, true, to, true, 1, 1, 2, true, 3, 4, 1, true, true, 0, 0], `${from}->${to}`);
    }
    const site = q1Site(), bl = q1Blocks(site), lp = siteCell(site, [0, -1, 0]); bl.set(kk(lp.x, lp.y, lp.z), LAVA);
    const o = await q1Exec(S, "lake-a", "lake-b", { site, botPos: [site.ox + 2.5, 41, site.oz + 2.5], blocks: bl });
    eq([o.same, o.sc.poolKey, o.sc.site === o.site, o.r.done, o.sc.stalls], [true, "lake-b", true, true, 1], "siteNear retain");
  });
  await check("(b) far drift 10,20->50,50, |dx|=3 10,20->13,20 and unparsable far (bot >20m) -> new sc, old site not sticky; execute fallback", async () => {
    for (const [from, to] of [["10,20", "50,50"], ["10,20", "13,20"], ["lake-a", "lake-b"]]) {
      const site = { ox: 40, oy: 41, oz: 40, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 40, key: "qa-old" }, w = mkSim({ blocks: new Map(), items: mkItems({ wb: 1 }), start: [0.5, 41, 0.5] });
      ok(Math.hypot(site.ox, site.oz) > 20, "bot must be >20m from old site");
      const sc = { poolKey: from, site, siteKey: site.key, stalls: 2, standBans: { a: 1 }, phaseIdx: 1, cellIdx: 2, waypointSteps: 3 }; w.state._speedrunCast = sc;
      const out = E.ensureCastState(w.state, to, w.bot); note(w, `q1b ${to}`);
      eq([out !== sc, out.poolKey, out.site === null, out.stalls, out.waypointSteps, w.state._speedrunCast === out], [true, to, true, 0, undefined, true], to);
    }
    const site = { ox: 40, oy: 41, oz: 40, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 40, key: "qa-old" }, w = mkSim({ blocks: new Map(), items: mkItems({ wb: 1 }), start: [0.5, 41, 0.5] });
    w.state._speedrunCast = { poolKey: "10,20", site, siteKey: site.key, stage: "light", stalls: 2, standBans: {}, phaseIdx: 0, cellIdx: 0 };
    const r = await S.executeSpeedrunCastStep(w.bot, w.state, { key: "50,50", pos: { x: 0, y: 0, z: 0 }, sources: [] }, w.ctx); note(w, "q1b exec");
    eq([r.reason, r.fallback, w.state._speedrunCast === null, w.gotoLog.length, w.ops.filter((x) => x === "activate").length], ["speedrun-no-site", true, true, 0, 0], "far drift execute");
  });
  await check("(c) sc.site === null with poolKey change -> new fresh sc for new poolKey", async () => {
    const w = mkSim({ blocks: new Map(), items: mkItems({ wb: 1 }), start: [0.5, 41, 0.5] }), sc = { poolKey: "1,2", site: null, siteKey: null, stalls: 2, standBans: {}, stage: "site", waypointSteps: 3 };
    w.state._speedrunCast = sc; const out = E.ensureCastState(w.state, "3,4", w.bot); note(w, "q1c");
    eq([out !== sc, out.poolKey, out.site, out.stalls, out.waypointSteps, w.state._speedrunCast === out], [true, "3,4", null, 0, undefined, true], "null site drift");
  });
});

suite("[QA-2] scoopLavaStep triedStands cap 6, banned-stand skip, truncated BFS widening to 1800", async (check) => {
  await check("(a) stand A sees 6 sources (first 6 combos) and refuses no_path -> tried exactly once, next unique stand B scooped (lava_bucket=1), A has 90s ban, gotoBudget<=2", async () => {
    const o = await q2aRun(S), now = Date.now(), A = kk(0, 41, 0), B = kk(-1, 41, 4);
    eq([o.r.ok, o.r.acted, o.r.reason, o.r.fallback, o.lb, o.goto, o.w.budget.count, o.w.wet.length, o.w.events], [true, true, "speedrun-scoop", false, 1, [A, B], 2, 0, [{ type: "lava_scoop", cell: kk(-1, 41, 7) }]], "A refused once then B scooped");
    ok(o.sc.standBans[A] > now + 60000, "stand A must carry 90s ban");
    eq([o.goto.filter((k) => k === A).length, o.sc.standBans[B] ?? 0], [1, 0], "A single attempt, B unbanned");
  });
  await check("(b) stand pre-banned in sc.standBans is skipped with 0 goto; B scooped in 1 goto", async () => {
    const o = await q2aRun(S, true);
    eq([o.r.reason, o.lb, o.goto, o.w.budget.count], ["speedrun-scoop", 1, [kk(-1, 41, 4)], 1], "banned A skipped");
  });
  await check("(c) 700-cell dry corridor: bfs(420) truncated with no stands; scoopLavaStep widens to 1800, reaches depth-500 stand and scoops in gotoBudget<=2", async () => {
    const f = q2cFixture(), b420 = S.speedrunBfsReachable(f.w.bot, f.w.bot.entity.position, 420), b1800 = S.speedrunBfsReachable(f.w.bot, f.w.bot.entity.position, 1800);
    eq([b420.size, b420.truncated, b1800.truncated], [420, true, false], "corridor BFS preconditions");
    const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "q2c");
    const reached = f.w.gotoLog[0], rx = Number(reached.split(",")[0]);
    eq([r.ok, r.acted, r.reason, f.w.count("lava_bucket"), f.w.gotoLog.length, f.w.budget.count <= 2, f.w.wet.length], [true, true, "speedrun-scoop", 1, 1, true, 0], "wide BFS scoop");
    ok(rx >= 498 && !b420.has(reached) && b1800.has(reached), `stand ${reached} must live only in wide BFS`);
  });
});

suite("[QA-3] stalls>=3 gate + speedrun-resume-descend anti-loop + planSpeedrunSite widening 420/900/1800", async (check) => {
  await check("(a) truncated BFS, all scoop stands banned: tick1 stalls=1 + resume-descend (m2b55 3-hop wp fallback, budget 2), tick2 stalls=2, tick3 stalls=3 -> banned site after 3 stalls + phase water recovered", async () => {
    const o = q3aFixture(), S1 = o.sc, site = o.site, t = [];
    for (let i = 1; i <= 3; i += 1) {
      const d = i <= 2 ? descOf(o.w.bot, site, S1) : { desc: null, wp: null };
      o.w.budget.count = 0; o.w.budget.used = 0; const g0 = o.w.gotoLog.length, now0 = Date.now();
      o.gs.phase = i <= 2 ? "descend" : "escalate"; o.gs.descCell = d.desc;
      const r = await S.executeSpeedrunCastStep(o.w.bot, o.w.state, o.pool, o.w.ctx); note(o.w, `q3a t${i}`);
      t.push({ r, d, g: o.w.gotoLog.slice(g0), budget: o.w.budget.count, same: o.w.state._speedrunCast === S1, stalls: S1.stalls, ban: o.w.state._speedrunBannedSites?.[site.key] || 0, wb: o.w.count("water_bucket"), bk: o.w.count("bucket"), steps: S1.waypointSteps, cap: S1.waypointHopCap, mode: S1.waypointModeUntil, now0, logs: o.w.logs.slice() });
    }
    const [a1, a2, a3] = t, cur = o.w.state._speedrunCast;
    ok(cur === null, "state._speedrunCast must be cleared after escalate");
    eq([a1.r.ok, a1.r.acted, a1.r.reason, a1.r.fallback, a1.stalls, a1.same, a1.ban, a1.budget, a1.g, a1.steps, a1.cap, a1.mode > a1.now0, a1.wb, a1.logs.some((l) => /banned site/.test(l))], [true, true, "speedrun-resume-descend", false, 1, true, 0, 2, [a1.d.desc, a1.d.wp], 1, 3, true, 0, false], "tick1 descend preserved stalls");
    ok(a1.d.desc && a1.d.wp && a1.d.desc !== a1.d.wp, "tick1 direct timeout then 3-hop wp");
    eq([a2.r.ok, a2.r.acted, a2.r.reason, a2.stalls, a2.same, a2.ban, a2.budget, a2.g, a2.steps, a2.cap, a2.mode > a2.now0, a2.wb], [true, true, "speedrun-resume-descend", 2, true, 0, 2, [a2.d.desc, a2.d.wp], 2, 3, true, 0], "tick2 descend preserved stalls");
    eq([a3.stalls, a3.same, a3.wb, a3.bk, a3.r.fallback, a3.r.reason, a3.budget <= 2, a3.ban > a3.now0 + 60000, a3.logs.includes("banned site qa-m2b57-3a after 3 stalls")], [3, false, 1, 0, true, "speedrun-escalate", true, true, true], "tick3 honest ban + water recovery");
  });
  await check("(b) planSpeedrunSite widening 420->900->1800 only when !opts.bfsMap && truncated && stands<4; 1 pass on non-truncated / >=4 stands / opts.bfsMap", async () => {
    const big = q3bWorld(), b420 = S.speedrunBfsReachable(big.bot, big.bot.entity.position, 420), b1800 = S.speedrunBfsReachable(big.bot, big.bot.entity.position, 1800);
    eq([b420.truncated, b1800.truncated], [true, false], "big world truncation preconditions");
    eq([seenStands(big.bot, b420, big.pool.sources) < 4, seenStands(big.bot, b1800, big.pool.sources) >= 6], [true, true], "stands only appear beyond 900");
    globalThis.__qaCaps = []; const res = E.planSpeedrunSite(big.bot, {}, big.pool); const caps1 = globalThis.__qaCaps.slice();
    eq([caps1, res?.key, res?.oy, res?.scoopStands.length >= 4], [[420, 900, 1800], "100,41,100,x", 41, true], "widened plan");
    const four = q3bWorld({ near: [[98, 101], [104, 100], [105, 100]] }); globalThis.__qaCaps = [];
    const rf = E.planSpeedrunSite(four.bot, {}, four.pool); eq([globalThis.__qaCaps.slice(), rf?.scoopStands.length >= 4], [[420], true], ">=4 stands stops at 420");
    const small = q3bWorld({ snake: 0 }), sb = S.speedrunBfsReachable(small.bot, small.bot.entity.position, 420); globalThis.__qaCaps = [];
    const rs = E.planSpeedrunSite(small.bot, {}, small.pool); eq([sb.truncated, globalThis.__qaCaps.slice(), rs?.key, rs?.scoopStands.length], [false, [420], "100,41,100,x", 2], "non-truncated 1 BFS");
    const bmap = new Map(); for (const k of ["100,42,101", "103,42,101", "104,42,101", "100,42,102", "101,42,102", "102,42,102", "103,42,102", "104,42,102"]) bmap.set(k, { x: 0, y: 0, z: 0, hops: 1, parent: null });
    globalThis.__qaCaps = []; const rm = E.planSpeedrunSite(big.bot, {}, big.pool, { bfsMap: bmap }); eq([globalThis.__qaCaps.slice(), rm?.key, rm?.scoopStands.length], [[], "100,41,100,x", 2], "opts.bfsMap zero BFS");
    delete globalThis.__qaCaps;
  });
});

suite("[QA-4] negative controls by in-memory mutation for all 3 branches (no disk writes)", async (check) => {
  await check("(a) disable same-lake retention in ensureCastState -> QA-1a drift (-14,-23->-13,-24) resets sc (same=false)", async () => {
    const A = 'if (near || siteNear) sc.poolKey = poolKey; else sc = null; } else sc = null;', M = await loadMod("neg-a", (s) => rep(s, A, 'if (false) sc.poolKey = poolKey; else sc = null; } else sc = null;'));
    const b = await q1Exec(S, "-14,-23", "-13,-24"), m = await q1Exec(M, "-14,-23", "-13,-24");
    eq([b.same, m.same], [true, false], "mutant must drop active sc on drift");
  });
  await check("(b) restore combos.slice(0,6) AND disable planSpeedrunSite widening in memory -> QA-2a and QA-3b break", async () => {
    const A1 = 'const sweep = async (list, map, cap) => { for (const combo of list) { if (cap && triedStands.size >= cap) break; if (triedStands.has(combo.stand.key) || Number(sc.standBans?.[combo.stand.key]) > Date.now()) continue;';
    const M1 = await loadMod("neg-b1", (s) => rep(s, A1, 'const sweep = async (list, map, cap) => { for (const combo of (cap ? list.slice(0, cap) : list)) { if (false) break; if (false) continue;'));
    const b1 = await q2aRun(S), m1 = await q2aRun(M1);
    eq([b1.lb, b1.r.reason], [1, "speedrun-scoop"], "baseline scoops B");
    ok(m1.lb === 0 && m1.r.reason !== "speedrun-scoop", `slice(0,6) mutant must miss B (lb=${m1.lb} reason=${m1.r.reason})`);
    const A2 = 'if (!opts.bfsMap) for (const cap of [900, 1800]) { if (!map?.truncated || (best && best.scoopStands.length >= 4)) break; map = speedrunBfsReachable(bot, me, cap); best = run(map) || best; }';
    const M2 = await loadMod("neg-b2", (s) => rep(s, A2, "")), w = q3bWorld(), b2 = S.planSpeedrunSite(w.bot, {}, w.pool), m2 = M2.planSpeedrunSite(w.bot, {}, w.pool);
    ok((b2?.scoopStands.length || 0) >= 4, "baseline plan must widen to >=4 stands");
    ok(!m2 || m2.scoopStands.length < 4, `widening mutant must return <4 stands or null (got ${m2?.scoopStands?.length})`);
  });
  await check("(c) restore immediate escalate on all scoop stands refused (bypass stalls<3) -> QA-3a tick1 breaks (stalls!=1, banned on 1st tick)", async () => {
    const A = 'if (defer) return { acted: false, reason: "speedrun-cast: all scoop stands refused", message: "speedrun-cast: all scoop stands refused" };', M = await loadMod("neg-c", (s) => rep(s, A, 'if (defer) return { escalate: true, message: "speedrun-cast: all scoop stands refused" };'));
    const tick1 = async (mod) => { const o = q3aFixture(), d = descOf(o.w.bot, o.site, o.sc); o.w.budget.count = 0; o.w.budget.used = 0; o.gs.phase = "descend"; o.gs.descCell = d.desc; const r = await mod.executeSpeedrunCastStep(o.w.bot, o.w.state, o.pool, o.w.ctx); note(o.w, "neg-c"); return { r, stalls: o.sc.stalls, same: o.w.state._speedrunCast === o.sc, ban: o.w.state._speedrunBannedSites?.[o.site.key] || 0, logs: o.w.logs }; };
    const ok1 = (o) => o.r.reason === "speedrun-resume-descend" && o.stalls === 1 && o.same === true && !o.ban && !o.logs.some((l) => /banned site/.test(l));
    const b = await tick1(S); ok(ok1(b), "baseline tick1 must defer (stalls=1, site kept)");
    const m = await tick1(M); ok(!ok1(m), `immediate-escalate mutant must break QA-3a tick1 (stalls=${m.stalls} ban=${!!m.ban} same=${m.same})`);
  });
});

suite("[QA-5] immutable git audit cf44788..4fcbf6b, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "cf44788", author = "4fcbf6b";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +50/-35 (net +15<=32, 723<=740), 18 exports, MOLD/reachStand/m2b45..56 anchors, 0 diff protected/frozen, no seed coords/4.2/sneak", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["50", "35", cast]]);
    ok(50 - 35 === 15 && 50 - 35 <= 32, "net budget");
    const src = git("show", `${author}:${cast}`), bsrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 740], [723, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18);
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(bsrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN not frozen");
    const reach = (s) => { const i = s.indexOf("async function reachStand("), j = s.indexOf("async function useAt(", i); return s.slice(i, j); };
    eq(reach(src), reach(bsrc), "reachStand changed (90s stand bans must stay identical)");
    ok(reach(src).includes("Date.now() + 90000"), "90s ban TTL missing");
    for (const tok of [
      "const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "(Number(sc.padAttempts) || 0) < 2", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "rayHitsTopFace(bot, eye, border, border.face)", "out.truncated = head < queue.length;", "const pts =", "slice(0, 3)", "if (onUpd && offName)", "for (const t of timers) clearTimeout(t); timers.clear();", "maxMs = 1200, stepMs = 120", "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", 'if (res.reason !== "speedrun-budget" && res.reason !== "speedrun-waypoint") sc.waypointSteps = 0;', 'if ((sc?.waypointSteps || 0) >= 24) return ban("speedrun-waypoint", "speedrun-cast: waypoint cap reached");', "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"', "phase0SealCell", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", 'if (sc.stalls >= 3) return await escalateSpeedrun',
      'const lavaAbort = () => ({ ok: true, acted: false, fallback: false, nostall: true, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" });', "function isLavaHazardNow(bot) {", "function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {", "function hasRayMargin(bot, stand, ref, target, aimPt) {", 'if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };', 'if (!rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH)) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };', 'if (held === "lava_bucket") {', 'const list = rRef && rTgt && rItem === "lava_bucket" ? out.filter((s) => s.margin === 1) : out;', 'if (reach.reason === "speedrun-lava") return reach;', 'if (act.reason === "speedrun-lava") return act; if (act.reason === "ray-blocked") continue;',
    ]) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 70)}`);
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [50, 35]);
    for (const tok of ["ensureCastState(state, poolKey, bot)", "sc.poolKey = poolKey", "Math.abs(ib[0] - ia[0]) <= 2", "triedStands = new Set()", "const sweep = async (list, map, cap)", "wideBfs = speedrunBfsReachable(bot, bot.entity.position, 1800)", 'if (defer) return { acted: false, reason: "speedrun-cast: all scoop stands refused"', "for (const cap of [900, 1800])", "best = run(map) || best;", 'if (res?.reason === "speedrun-cast: all scoop stands refused")', "sc.waypointHopCap === 1 ? 1 : Math.min(3, dPath.length - 1)"]) ok(added.join("\n").includes(tok), `added missing ${tok}`);
    for (const tok of ["combos.slice(0, 6)", "function ensureCastState(state, poolKey) {", 'if (!chosen) return { escalate: true, message: "speedrun-cast: all scoop stands refused" };', "const bfsMap = opts.bfsMap || speedrunBfsReachable(bot, me, 420)", 'if (!combos.length) return { escalate: true, message: "speedrun-cast: no reachable scoop stand" };']) ok(removed.join("\n").includes(tok), `removed missing ${tok}`);
    for (const bad of ["4.2", "sneak = true", "105,65,191", "106,62,186", "109,61,189", "107,65,190", "107,62,189", "106,63,189", "14,23", "13,24", "106,62,187", "106,63,187", "106,64,187", "109,65,189", "108,65,189", "108,65,190", "105,61,190"]) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/clear-run.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants (gotoBudget<=2, 0 wet, iron untouched, 0 sneak, act balance, 0 listeners), 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    ok(ledger.length >= 10, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, 0, [0, 0], 0, true, 0], e.label);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"4fcbf6b"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
