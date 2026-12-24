// m2b55-qa independent adversarial suite for pinned author range b5594f3..cd8881c (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`, ok = (b, m) => assert.ok(b, m);
const settle = async (n = 4) => { for (let i = 0; i < n; i += 1) await flush(); };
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
  const url = new URL(SURL.href + `?qa-m2b55-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass|fire)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), LAVA = B("lava");
const mkItems = ({ wb = 1, bk = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: 0 }, { name: "flint_and_steel", count: 0 }, { name: "cobblestone", count: 0 }];
const actBal = (w) => w.ops.filter((o) => o === "activate").length === w.ops.filter((o) => o === "deactivate").length;
const ledgerSim = (w) => noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: [w.item("iron_pickaxe").used, w.item("iron_pickaxe").durabilityUsed], sneak: w.sneakTrue.length, bal: actBal(w), listen: w.listeners() });

function mkSim({ blocks, items, start, place = null, goto = null }) {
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
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), r = goto ? goto({ tx, ty, tz, bot }) : { ok: true };
    if (r?.ok === false) return r;
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item: (n) => items.find((i) => i.name === n), listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0) };
}

const siteCell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const withCast = (w, site, poolKey, extra = {}) => { w.state._speedrunCast = Object.assign({ poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] }, extra); return w.state._speedrunCast; };
const hopDist = (bot, tx, ty, tz) => { const p = bot.entity.position; return Math.abs(tx - Math.floor(p.x)) + Math.abs(ty - Math.floor(p.y)) + Math.abs(tz - Math.floor(p.z)); };
const mkRule = (maxH, fail) => ({ tx, ty, tz, bot }) => (hopDist(bot, tx, ty, tz) <= maxH ? { ok: true } : fail);
const alwaysFail = (fail) => () => fail;
const T_FAILS = [{ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }, { ok: false, message: "goto timed out" }];
const xOf = (arr) => arr.map((k) => k.split(",")[0]);

function mkLavaWorld({ hops = 11, lavaOff = 3 } = {}) {
  const len = hops + 1, sz = 10, lavaX = hops + lavaOff;
  const site = { ox: lavaX, oy: 0, oz: sz, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: -1, needed: 10, blockedKeys: new Set(), key: "qa-m2b55-lava" };
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  const wc = siteCell(site, [1, 4, -1]); put(wc.x, wc.y, wc.z, WATER);
  const oa = siteCell(site, [0, 1, 0]), ob = siteCell(site, [3, 1, 0]); put(oa.x, oa.y, oa.z, OBS); put(ob.x, ob.y, ob.z, OBS);
  for (let x = 0; x < len; x += 1) put(x, -1, sz, STONE);
  put(lavaX, 0, sz, LAVA);
  return { site, blocks, wc, len, lavaX, sz, standKey: kk(hops, 0, sz), start: [0.5, 0, sz + 0.5] };
}
function mkLavaSetup(mod, rule, { sc: scExtra = {}, world: wOpts = {}, items = null } = {}) {
  const x = mkLavaWorld(wOpts), w = mkSim({ blocks: x.blocks, items: items || mkItems({ wb: 1, bk: 1 }), start: x.start, goto: rule });
  const pool = { key: "qa-m2b55-lava-pool", pos: { x: 0.5, y: 0, z: x.sz + 0.5 }, sources: [{ x: x.lavaX, y: 0, z: x.sz }] };
  const sc = withCast(w, x.site, pool.key, scExtra);
  return { x, w, pool, sc };
}
async function runLava(mod, rule, { ticks = 14, sc: scExtra = {}, world: wOpts = {}, items = null } = {}) {
  const s = mkLavaSetup(mod, rule, { sc: scExtra, world: wOpts, items }), { w, sc, x, pool } = s, log = [];
  for (let t = 0; t < ticks; t += 1) {
    w.budget.count = 0; w.budget.used = 0; const g0 = w.gotoLog.length;
    const r = await mod.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
    log.push({ r, budget: w.budget.count, goto: w.gotoLog.slice(g0).map((g) => kk(Math.floor(g.x), Math.floor(g.y), Math.floor(g.z))), posx: Math.floor(w.bot.entity.position.x), steps: sc.waypointSteps, cap: sc.waypointHopCap, mode: sc.waypointModeUntil, bans: Object.keys(sc.standBans || {}), lb: w.item("lava_bucket").count });
    if (w.item("lava_bucket").count === 1 || r.fallback) break;
  }
  return { ...s, log };
}

function mkWaterWorld() {
  const ox = -400, oy = 70, oz = -350, site = { ox, oy, oz, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: oy - 1, needed: 10, blockedKeys: new Set(), key: "qa-m2b55-water" };
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = ox + 1; x <= ox + 14; x += 1) for (let z = oz - 1; z <= oz + 2; z += 1) put(x, oy, z, STONE);
  const ref0 = siteCell(site, [1, 4, -2]); put(ref0.x, ref0.y, ref0.z, STONE); put(ox + 1, oy, oz + 2, LAVA);
  const wc = siteCell(site, [1, 4, -1]), extra = []; for (let vv = 1; vv <= 4; vv += 1) { const c = siteCell(site, [1, vv, 0]); extra.push([c.x, c.y, c.z]); }
  return { site, blocks, wc, place: { wc: [wc.x, wc.y, wc.z], extra, face: [ox + 1.5, oy + 4.5, oz - 1] }, start: [ox + 14 + 0.5, oy + 1, oz + 1 + 0.5], standKey: kk(ox + 3, oy + 1, oz + 1), standX: ox + 3 };
}
async function runWater(mod, rule) {
  const x = mkWaterWorld(), w = mkSim({ blocks: x.blocks, items: mkItems({ wb: 1, bk: 0 }), start: x.start, place: x.place, goto: rule });
  const pool = { key: "qa-m2b55-water-pool", pos: { x: 0, y: 0, z: 0 }, sources: [] }, sc = withCast(w, x.site, pool.key, { phaseIdx: 0, cellIdx: 0 }), log = [];
  for (let t = 0; t < 8; t += 1) {
    w.budget.count = 0; w.budget.used = 0; const g0 = w.gotoLog.length;
    const r = await mod.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
    log.push({ r, budget: w.budget.count, goto: w.gotoLog.slice(g0).map((g) => kk(Math.floor(g.x), Math.floor(g.y), Math.floor(g.z))), posx: Math.floor(w.bot.entity.position.x), steps: sc.waypointSteps, cap: sc.waypointHopCap, mode: sc.waypointModeUntil, bans: Object.keys(sc.standBans || {}), wcName: w.worldAt(x.wc.x, x.wc.y, x.wc.z).name, wb: w.item("water_bucket").count, bk: w.item("bucket").count });
    if (w.worldAt(x.wc.x, x.wc.y, x.wc.z).name === "water" || r.fallback) break;
  }
  return { x, w, pool, sc, log };
}

function mkDescWorld() {
  const site = { ox: 0, oy: 62, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 61, needed: 10, blockedKeys: new Set(), key: "qa-m2b55-desc" };
  const blocks = new Map(); for (let x = -1950; x <= 0; x += 1) blocks.set(kk(x, 61, 0), STONE); blocks.set(kk(7, 62, 7), LAVA);
  return { site, blocks, start: [-1950 + 0.5, 62, 0.5] };
}
async function runDesc(mod, rule, hopCap = 3, pre = false) {
  const x = mkDescWorld(), w = mkSim({ blocks: x.blocks, items: mkItems({ wb: 1, bk: 0 }), start: x.start, goto: rule });
  const pool = { key: "qa-m2b55-desc-pool", pos: { x: 0, y: 62, z: 0 }, sources: [] }, sc = withCast(w, x.site, pool.key, { stage: "build", waypointHopCap: hopCap });
  const bf = pre ? S.speedrunBfsReachable(w.bot, w.bot.entity.position, 1800) : null;
  const r = await mod.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
  return { x, w, pool, sc, r, same: w.state._speedrunCast === sc, goto: w.gotoLog.map((g) => kk(Math.floor(g.x), Math.floor(g.y), Math.floor(g.z))), posx: w.bot.entity.position.x, budget: w.budget.count, pre: bf ? { size: bf.size, truncated: bf.truncated, desc: bf.has(kk(-151, 62, 0)), beyond: bf.has(kk(-150, 62, 0)) } : null };
}

suite("[QA-1] speedrunBfsReachable parent chain integrity, branching negative-coord graph with cycle, bounds, bfsPath cycles", async (check) => {
  await check("(a) 8x8 dry plaza at negative x,z: root hops0/parent null, every edge parent->node decreases hops by 1 and is a 4-neighbour step, chains converge to start in exactly hops steps, cycle + branching present, >=10 hops", () => {
    const blocks = new Map(); for (let x = -8; x <= -1; x += 1) for (let z = -8; z <= -1; z += 1) blocks.set(kk(x, 0, z), STONE);
    const w = mkSim({ blocks, items: mkItems(), start: [-8, 1, -8] }), bfs = S.speedrunBfsReachable(w.bot, { x: -8, y: 1, z: -8 }, 420), root = kk(-8, 1, -8);
    eq([bfs.size, bfs.truncated], [64, false], "grid BFS size/truncated");
    eq([bfs.get(root).hops, bfs.get(root).parent], [0, null], "root hops/parent");
    let maxHops = 0, cyc = false, branch = false, leaves = 0; const kids = new Map();
    for (const [key, u] of bfs) {
      const [x, y, z] = key.split(",").map(Number); ok(x < 0 && z < 0, `non-negative coord ${key}`); maxHops = Math.max(maxHops, u.hops);
      if (u.hops === 0) continue;
      ok(bfs.has(u.parent), `missing parent ${u.parent} for ${key}`);
      const p = bfs.get(u.parent); eq(p.hops, u.hops - 1, `hops delta ${key}->${u.parent}`);
      ok(Math.abs(p.x - x) + Math.abs(p.z - z) === 1 && Math.abs(p.y - y) <= 1, `step ${key}->${u.parent}`);
      kids.set(u.parent, (kids.get(u.parent) || 0) + 1);
      let k = key, steps = 0, seen = new Set(); while (k !== root) { ok(!seen.has(k), `parent cycle at ${k}`); seen.add(k); const n = bfs.get(k); ok(n, `broken chain at ${k}`); k = n.parent; steps += 1; ok(steps <= bfs.size, `chain runaway ${key}`); }
      eq(steps, u.hops, `chain length ${key}`);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nb = kk(x + dx, y, z + dz); if (!bfs.has(nb)) continue; if (nb !== u.parent && key !== bfs.get(nb).parent) cyc = true; }
    }
    for (const c of kids.values()) if (c > 1) branch = true;
    for (const k of bfs.keys()) if (!kids.has(k)) leaves += 1;
    ok(maxHops >= 10, `maxHops ${maxHops}`); ok(cyc, "no graph cycle (non-tree edge) found"); ok(branch, "no branching found"); ok(leaves >= 2, "no leaves");
  });
  await check("(b) boundary invariants: exact 5-cell region with limit 5 -> size5 truncated false; 10-cell corridor limit 5 -> size5 truncated true; unsafe start -> size0 truncated false", () => {
    const mkCorridor = (n) => { const blocks = new Map(); for (let x = 0; x < n; x += 1) blocks.set(kk(x, 4, 0), STONE); return mkSim({ blocks, items: mkItems(), start: [0, 5, 0] }).bot; };
    const b5 = mkCorridor(5), b10 = mkCorridor(10), empty = mkSim({ blocks: new Map(), items: mkItems(), start: [0, 5, 0] }).bot;
    const r5 = S.speedrunBfsReachable(b5, { x: 0, y: 5, z: 0 }, 5), r10 = S.speedrunBfsReachable(b10, { x: 0, y: 5, z: 0 }, 5), ru = S.speedrunBfsReachable(empty, { x: 0, y: 5, z: 0 }, 5);
    eq([r5.size, r5.truncated, r10.size, r10.truncated, ru.size, ru.truncated], [5, false, 5, true, 0, false]);
  });
  await check("(c) bfsPath (in-memory export): missing key -> null, self/2-cycle/broken parent -> null without hang, valid chain reversed start->target", async () => {
    const M = await loadMod("bfspath", (s) => rep(s, "function bfsPath(bfs, targetKey) {", "export function bfsPath(bfs, targetKey) {"));
    const mk = (k, x, y, z, hops, parent) => [kk(x, y, z), { x, y, z, hops, parent }];
    const okBfs = new Map([mk(0, 0, 0, 0, 0, null), mk(1, 1, 0, 0, 1, kk(0, 0, 0)), mk(2, 1, 0, 1, 2, kk(1, 0, 0))]);
    const self = new Map([["a", { x: 0, y: 0, z: 0, hops: 1, parent: "a" }]]), two = new Map([["a", { x: 0, y: 0, z: 0, hops: 1, parent: "b" }], ["b", { x: 1, y: 0, z: 0, hops: 1, parent: "a" }]]), brk = new Map([["a", { x: 0, y: 0, z: 0, hops: 1, parent: "zz" }]]);
    eq(M.bfsPath(okBfs, "9,9,9"), null); eq(M.bfsPath(null, "a"), null); eq(M.bfsPath(okBfs, kk(2, 0, 0)), null);
    eq([M.bfsPath(okBfs, kk(1, 0, 1)).map((n) => n.key), M.bfsPath(okBfs, kk(1, 0, 1)).map((n) => n.hops)], [[kk(0, 0, 0), kk(1, 0, 0), kk(1, 0, 1)], [0, 1, 2]]);
    eq([M.bfsPath(self, "a"), M.bfsPath(two, "a"), M.bfsPath(brk, "a")], [null, null, null]);
  });
});

suite("[QA-2] multi-hop BFS-parent waypoint fallback via scoopLavaStep and placePhaseWater (_useAt), compression 3->1", async (check) => {
  await check("(a) 11-hop dry corridor to lava[0] and 11-hop corridor to placePhaseWater stand: both timeout variants -> tick1 0 bans, 3-hop wp, tick2 no direct goto + 2 wp, tick3 scoop/place (lava_bucket=1 / water placed), full reset", async () => {
    for (const fail of T_FAILS) {
      const o = await runLava(S, mkRule(3, fail)), [t1, t2, t3] = o.log, now = Date.now();
      eq(o.log.length, 3, "lava tick count"); eq([t1.bans.length, t1.budget, t1.steps, t1.cap, t1.lb], [0, 2, 1, 3, 0], "lava tick1"); ok(t1.mode > now, "lava tick1 mode active");
      ok(xOf(t1.goto).join() === "11,3", `lava tick1 goto direct+3hop ${t1.goto}`);
      eq([t2.bans.length, t2.budget, t2.steps, xOf(t2.goto).join(), t2.posx, t2.goto.includes(kk(11, 0, 10))], [0, 2, 3, "6,9", 9, false], "lava tick2 no direct goto");
      eq([t3.r.ok, t3.r.acted, t3.r.reason, t3.r.fallback, t3.budget, t3.lb, t3.goto, t3.posx], [true, true, "speedrun-scoop", false, 1, 1, [kk(11, 0, 10)], 11], "lava tick3");
      eq([o.sc.waypointModeUntil, o.sc.waypointSteps, o.sc.waypointHopCap, Object.keys(o.sc.standBans).length], [0, 0, 3, 0], "lava final reset");
      eq([o.w.wet, o.w.sneakTrue.length, actBal(o.w), o.w.item("iron_pickaxe").used, o.w.item("iron_pickaxe").durabilityUsed, o.w.listeners()], [[], 0, true, 0, 0, 0], "lava hygiene");
      ok(o.w.events.some((e) => e.type === "lava_scoop" && e.cell === kk(o.x.lavaX, 0, o.x.sz)), "lava_scoop event");
      ledgerSim(o.w);
      const q = await runWater(S, mkRule(3, fail)), [w1, w2, w3] = q.log;
      eq(q.log.length, 3, "water tick count"); eq([w1.bans.length, w1.budget, w1.steps, w1.mode > now, xOf(w1.goto).join()], [0, 2, 1, true, q.x.standX + "," + (q.x.standX + 8)], "water tick1");
      eq([w2.bans.length, w2.budget, w2.steps, xOf(w2.goto).join()], [0, 2, 3, (q.x.standX + 5) + "," + (q.x.standX + 2)], "water tick2");
      eq([w3.r.ok, w3.r.acted, w3.r.reason, w3.budget, w3.wcName, w3.wb, w3.bk, w3.goto], [true, true, "speedrun-water", 1, "water", 0, 1, [q.x.standKey]], "water tick3");
      eq([q.sc.waypointModeUntil, q.sc.waypointSteps, q.sc.waypointHopCap, Object.keys(q.sc.standBans).length], [0, 0, 3, 0], "water final reset");
      ok(q.w.events.some((e) => e.type === "water_place" && e.cell === kk(q.x.wc.x, q.x.wc.y, q.x.wc.z)), "water_place via _useAt");
      eq([q.w.wet, q.w.sneakTrue.length, actBal(q.w), q.w.item("iron_pickaxe").used, q.w.item("iron_pickaxe").durabilityUsed, q.w.listeners()], [[], 0, true, 0, 0, 0], "water hygiene");
      ledgerSim(q.w);
    }
    const s = mkLavaSetup(S, mkRule(3, T_FAILS[0])); s.w.budget.count = 0; s.w.budget.used = 0;
    await S.executeSpeedrunCastStep(s.w.bot, s.w.state, s.pool, s.w.ctx);
    eq([s.sc.waypointSteps, s.sc.waypointHopCap], [1, 3], "post-tick1 waypoint state");
    s.w.budget.count = 2; s.w.budget.used = 2;
    const rb = await S.executeSpeedrunCastStep(s.w.bot, s.w.state, s.pool, s.w.ctx);
    eq([rb.reason, s.sc.waypointSteps], ["speedrun-budget", 1], "speedrun-budget must not reset waypointSteps");
  });
  await check("(b) auto-compress 3->1 with mock allowing only 1-hop neighbours: tick1 no ban + cap 1; 1-hop steps advance; restores cap 3 after shift; MUST reach stand and scoop lava (lava_bucket===1, standBans empty)", async () => {
    const o = await runLava(S, mkRule(1, T_FAILS[0]), { ticks: 20 }), t1 = o.log[0];
    eq([t1.bans.length, t1.cap, t1.budget, t1.steps || 0, t1.lb], [0, 1, 2, 0, 0], "tick1 compressed to 1 without ban");
    eq(xOf(t1.goto).join(), "11,3", "tick1 direct fail then 3-hop wp fail");
    eq(o.log.length >= 3, true, "no progress ticks");
    for (const t of o.log) ok(t.budget <= 2, `budget ${t.budget}`);
    eq([o.log[1].posx, xOf(o.log[1].goto).join()], [1, "1,4"], "tick2 1-hop advance then cap restored 3-hop attempt");
    for (let i = 2; i < o.log.length && o.log[i].lb === 0; i += 1) { const t = o.log[i], first = Math.floor(Number(xOf(t.goto)[0])); ok(first > 0 && t.posx > 0, `1-hop progress tick${i + 1} ${t.posx}`); }
    eq([o.log.at(-1).lb, Object.keys(o.sc.standBans).length, o.sc.waypointModeUntil, o.sc.waypointHopCap], [1, 0, 0, 3], "auto-compress corridor must reach stand and scoop lava without stand ban");
    eq([o.w.wet, o.w.sneakTrue.length, actBal(o.w), o.w.listeners()], [[], 0, true, 0]);
  });
});

suite("[QA-3] 4 honest stand-bans, waypoint cap 24, speedrun-resume-descend fallback", async (check) => {
  await check("(a) no_path and unsafe on 11-hop target: immediate 90s stand-ban, gotos===1 (0 waypoint attempts)", async () => {
    for (const fail of [{ ok: false, reason: "no_path", message: "no path" }, { ok: false, reason: "unsafe-route", message: "unsafe speedrun path" }]) {
      const o = await runLava(S, alwaysFail(fail), { ticks: 3 }), t1 = o.log[0];
      ok(o.sc.standBans[o.x.standKey] > Date.now() + 60000, `${fail.reason} ban not >now+60s`);
      eq([o.log.length, t1.goto, t1.budget, t1.lb], [1, [o.x.standKey], 1, 0], `${fail.reason} goto count`);
    }
  });
  await check("(b) timeout on short target hops<=3: immediate 90s stand-ban, gotos===1", async () => {
    const o = await runLava(S, alwaysFail(T_FAILS[0]), { world: { hops: 2, lavaOff: 3 }, ticks: 3 }), t1 = o.log[0];
    ok(o.sc.standBans[o.x.standKey] > Date.now() + 60000, "short ban"); eq([o.log.length, t1.goto, t1.budget], [1, [o.x.standKey], 1]);
  });
  await check("(c) timeout on every goto incl 1-hop: bounded ticks, honest 90s ban, waypointModeUntil=0, waypointHopCap=3, no infinite loop", async () => {
    const o = await runLava(S, alwaysFail(T_FAILS[0]), { ticks: 6 }), t1 = o.log[0];
    eq([t1.bans.length, t1.cap, t1.budget, xOf(t1.goto).join()], [0, 1, 2, "11,3"], "tick1");
    eq([o.log.length, o.sc.waypointModeUntil, o.sc.waypointHopCap, o.log.at(-1).bans.length, o.log.at(-1).lb], [2, 0, 3, 1, 0], "tick2 banned and reset");
    ok(o.sc.standBans[o.x.standKey] > Date.now() + 60000, "1-hop fail ban"); ok(o.log.reduce((n, t) => n + t.goto.length, 0) <= 3, "goto bound");
  });
  await check("(d) waypoint cap 24: preset waypointSteps=24 -> next hops>3 timeout bans 90s, single direct goto, steps stays 24 (not cleared)", async () => {
    const o = await runLava(S, mkRule(3, T_FAILS[0]), { sc: { waypointSteps: 24 }, ticks: 3 }), t1 = o.log[0];
    ok(o.sc.standBans[o.x.standKey] > Date.now() + 60000, "cap ban"); eq([o.log.length, t1.goto, t1.budget, t1.lb, o.sc.waypointSteps, t1.steps], [1, [o.x.standKey], 1, 0, 24, 24]);
  });
  await check("(e) speedrun-resume-descend: >1850-cell corridor (bfs1800 truncated, liveLava beyond), desc depth>3: 2 gotos (direct timeout + 3-hop BFS-parent wp), moves, preserves state, reason resume-descend; hopCap=1 -> path[1]", async () => {
    const o = await runDesc(S, mkRule(3, T_FAILS[0]), 3, true);
    eq([o.pre.truncated, o.pre.desc, o.pre.beyond, o.pre.size], [true, true, false, 1800], "bfs1800 precondition");
    eq([o.r.ok, o.r.acted, o.r.done, o.r.fallback, o.r.reason, o.same], [true, true, false, false, "speedrun-resume-descend", true], "desc result");
    eq(o.goto, [kk(-151, 62, 0), kk(-1947, 62, 0)], "direct desc + 3-hop parent wp");
    eq([o.budget, Math.floor(o.posx), o.sc.waypointSteps, o.sc.stalls, o.sc.waypointModeUntil > Date.now(), o.sc.waypointHopCap], [2, -1947, 1, 1, true, 3], "desc state");
    eq([o.w.wet, o.w.sneakTrue.length, actBal(o.w), o.w.listeners()], [[], 0, true, 0]); ledgerSim(o.w);
    const o1 = await runDesc(S, mkRule(3, T_FAILS[0]), 1);
    eq(o1.goto, [kk(-151, 62, 0), kk(-1949, 62, 0)], "hopCap1 uses path[1]");
    eq([o1.r.reason, o1.budget, Math.floor(o1.posx), o1.sc.waypointHopCap, o1.sc.waypointSteps], ["speedrun-resume-descend", 2, -1949, 1, 1], "hopCap1 state");
    eq([o1.w.wet, o1.w.sneakTrue.length, actBal(o1.w), o1.w.listeners()], [[], 0, true, 0]); ledgerSim(o1.w);
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) disable reachStand timeout waypoint fallback -> QA-2a breaks (tick1 stand-ban, 0 movement, 0 lava)", async () => {
    const A = "if (!(isTimeoutReason(res) && path && hops > 3 && (sc?.waypointSteps || 0) < 24)) {";
    const M = await loadMod("neg-a", (s) => rep(s, A, "if (true) {")), rule = mkRule(3, T_FAILS[0]);
    const b = await runLava(S, rule, { ticks: 1 }), m = await runLava(M, rule, { ticks: 1 });
    eq([b.log[0].bans.length, b.log[0].posx, b.log[0].goto, b.log[0].budget], [0, 3, [kk(11, 0, 10), kk(3, 0, 10)], 2]);
    eq([m.log[0].bans.length, m.log[0].posx, m.log[0].goto, m.log[0].lb, m.log[0].budget], [1, 0, [kk(11, 0, 10)], 0, 1]);
    ledgerSim(b.w);
  });
  await check("(b) disable auto-compress 3->1 -> QA-2b breaks harder (mutant bans on tick1 at pos0 with 0 lava; baseline compresses and advances by 1-hop)", async () => {
    const A = "if (hopCap > 1) { sc.waypointHopCap = 1; continue; }";
    const M = await loadMod("neg-b", (s) => rep(s, A, "if (false) { sc.waypointHopCap = 1; continue; }")), rule = mkRule(1, T_FAILS[0]);
    const b = await runLava(S, rule, { ticks: 4 }), m = await runLava(M, rule, { ticks: 4 });
    eq([b.log[0].bans.length, b.log[0].cap, b.log[1].posx], [0, 1, 1], "baseline compression enabled");
    eq([m.log.length, m.log[0].bans.length, m.log[0].posx, m.log.at(-1).lb, xOf(m.log[0].goto).join()], [1, 1, 0, 0, "11,3"], "mutant bans tick1");
    ledgerSim(b.w);
  });
  await check("(c) disable speedrun-resume-descend waypoint fallback -> QA-3e breaks (0 displacement, state cleared, resume-no-lava)", async () => {
    const A = "if (dPath && dPath.length - 1 > 3 && gbFree) {";
    const M = await loadMod("neg-c", (s) => rep(s, A, "if (false) {")), rule = mkRule(3, T_FAILS[0]);
    const b = await runDesc(S, rule, 3), m = await runDesc(M, rule, 3);
    eq([b.r.reason, Math.floor(b.posx), b.budget, b.same, b.goto], ["speedrun-resume-descend", -1947, 2, true, [kk(-151, 62, 0), kk(-1947, 62, 0)]]);
    eq([m.r.reason, m.r.fallback, Math.floor(m.posx), m.budget, m.same, m.goto], ["speedrun-resume-no-lava", true, -1950, 1, false, [kk(-151, 62, 0)]]);
    ledgerSim(b.w);
  });
});

suite("[QA-5] immutable git audit b5594f3..cd8881c, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "b5594f3", author = "cd8881c";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +60/-26 (net +34<=35, 673<=674 lines, 18 exports), all 60+26 lines audited, bfs/MOLD/_useAt/anchors preserved, 0 diff protected+frozen, no seed coords/4.2", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["60", "26", cast]]);
    ok(60 - 26 === 34 && 60 - 26 <= 35, "net budget");
    const src = git("show", `${author}:${cast}`), baseSrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 674], [673, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18); for (const nm of names) ok(nm in S, `export missing ${nm}`);
    eq([S.SPEEDRUN_REACH, S.EYE_STAND, S.EYE_SNEAK], [4.0, 1.62, 1.27]);
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(baseSrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN not frozen");
    const L250 = 'const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);';
    const lineOf = (s, tok) => s.split("\n").find((l) => l.includes(tok));
    ok(L250.length > 0 && lineOf(baseSrc, L250) && lineOf(baseSrc, L250) === lineOf(src, L250), "m2b54-qa:250 anchor line changed");
    for (const tok of ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", 'itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site)', "bot._toolLock = hadLock", "sc.stalls >= 3", "(Number(sc.padAttempts) || 0) < 2", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "if (invWater >= 1 && i + 1 < picks.length) continue;", "rayHitsTopFace(bot, eye, border, border.face)", "isWaterSource", "recovered=false", "recovered=true", "clearMoveControls(bot);", "async function clickUseItem(bot, pt, ctx)", "await bot.activateItem(); await pause(ctx, 120);", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "phase0SealCell", "out.truncated = head < queue.length;", "const pts =", "slice(0, 3)", "if (onUpd && offName)", "for (const t of timers) clearTimeout(t); timers.clear();", "maxMs = 1200, stepMs = 120", L250, "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", "const useAt = (b, s, st, it, aim, c, ra) => _useAt(b, s, st, it, aim, c, ra, bfs)", "const useAt = (b, s, st, it, aim, c, ra) => _useAt(", 'if (res.reason !== "speedrun-budget" && res.reason !== "speedrun-waypoint") sc.waypointSteps = 0;', "sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3;", 'if ((sc?.waypointSteps || 0) >= 24) return ban("speedrun-waypoint", "speedrun-cast: waypoint cap reached");', "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"']) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 70)}`);
    ok(src.includes("out.set(keyOf(sx, sy, sz), { x: sx, y: sy, z: sz, hops: 0, parent: null })"), "bfs root parent null");
    ok(src.includes("out.set(k, { x: nx, y: ny, z: nz, hops: d, parent: keyOf(x, y, z) })"), "bfs parent link");
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [60, 26]);
    for (const tok of ["parent: null", "parent: keyOf(x, y, z)", "function bfsPath", "function isTimeoutReason", "function botCellKey", "const _useAt = useAt;", "const useAt = (b, s, st, it, aim, c, ra) => _useAt(", "waypointModeUntil", "waypointHopCap", "waypointSteps", "speedrun-resume-descend", "waypoint cap reached", "isTimeoutReason(moved)", "bfsPath(bfs, keyOf(desc.x, desc.y, desc.z))"]) ok(added.join("\n").includes(tok), `added missing ${tok}`);
    for (const tok of ["const res = await speedrunGoto(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 });", "async function useAt(bot, sc, stands, item, aim, ctx, runAction) {", "const reach = await reachStand(bot, sc, s.cell, runAction, ctx);", "const reach = await reachStand(bot, sc, opt.stand.cell, runAction, ctx);", "const reach = await reachStand(bot, sc, combo.stand, runAction, ctx);", 'const used = await useAt(bot, sc, stands, "lava_bucket", face, ctx, runAction);', "const reach = await reachStand(bot, sc, alt, runAction, ctx);"]) ok(removed.join("\n").includes(tok), `removed missing ${tok}`);
    for (const bad of ["109,66,190", "106,62,186", "109,62,187", "107,65,190", "105,65,190", "109,61,189", "106,63,189", "4.2", "sneak = true", 'setControlState("sneak", true)']) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added.join("\n"), /\b(?:103|105|107|108|109|110),6[0-5],18[6-9]\b/); eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    ok(ledger.length >= 8, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, 0, [0, 0], 0, true, 0]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"cd8881c"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
