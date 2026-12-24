// m2b58-qa independent adversarial suite for pinned author range 05fe5d9..d5695c6 (TEMP_SAME_FAMILY_QA)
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
const EXPOSE = (s) => { for (const [a, b] of [["function rayClear(", "export function rayClear("], ["function predictedWaterKeys(", "export function predictedWaterKeys("], ["function ensureCastState(", "export function ensureCastState("]]) s = rep(s, a, b); return s; };
async function loadMod(tag, transform = EXPOSE) { const url = new URL(SURL.href + `?qa-m2b58-${tag}`); const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } }); try { return await import(url.href); } finally { hook.deregister(); } }
const E = await loadMod("expose");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass|fire)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), WATER = B("water"), LAVA = B("lava"), COBBLE = B("cobblestone"), MAGMA = B("magma_block"), FIRE = B("fire");
const mkItems = ({ wb = 0, bk = 0, lb = 0, fs = 0, cob = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: lb }, { name: "flint_and_steel", count: fs }, { name: "cobblestone", count: cob }];

function mkSim({ blocks, items, start, goto = null, place = null, equipHazard = false }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter(), logs = [], ops = [], gotoLog = [], wet = [], events = [], sneakTrue = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, state = {}, budget = { count: 0, used: 0, max: 2 };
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
      ok(Math.hypot(aim.x - place.face[0], aim.y - place.face[1], aim.z - place.face[2]) < 1e-6, `aim miss ${aim} ${place.face}`);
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
    if (cmd.type !== "goto") return { ok: false, message: `unexpected ${cmd.type}` };
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), r = goto ? goto({ tx, ty, tz, bot, budget }) : { ok: true };
    gotoLog.push(kk(tx, ty, tz)); if (r?.ok === false) return r;
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item, count: (n) => item(n)?.count || 0, actBal: () => ops.filter((o) => o === "activate").length === ops.filter((o) => o === "deactivate").length, listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0) };
}
const ORIENTS = [{ ux: 1, uz: 0, wx: 0, wz: 1 }, { ux: 0, uz: 1, wx: -1, wz: 0 }], DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const scell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const withCast = (w, site, poolKey, extra = {}) => { w.state._speedrunCast = Object.assign({ poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0 }, extra); return w.state._speedrunCast; };
const mkLookBot = (blocks, start = [0, 0, 0]) => ({ entity: { position: v(...start), eyeHeight: 1.62 }, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = blocks.get(kk(x, y, z)) || AIR; return Object.assign(Object.create(b), { position: v(x, y, z) }); }, getControlState: () => false });
const midless = (r) => r.ok === true && r.acted === false && r.fallback === false && r.nostall === true;

function mkLateral(ori = 0, level = "same") {
  const ox = -40 - ori * 13, oz = -35 - ori * 7, oy = 41, site = { ox, oy, oz, ...ORIENTS[ori], lakeY: oy - 1, key: `qa-m2b58-lat-${ori}-${level}`, needed: 10, blockedKeys: new Set() };
  const blocks = new Map(), put = (q, b) => blocks.set(kk(q.x, q.y, q.z), b);
  const wc = scell(site, [1, 4, -1]), ref0 = scell(site, [1, 4, -2]), front = scell(site, [1, 4, 0]); put(ref0, STONE);
  const n = { x: site.wx, z: site.wz }, face = [ref0.x + 0.5 + n.x * 0.5, ref0.y + 0.5, ref0.z + 0.5 + n.z * 0.5];
  const L = DIRS4.map(([dx, dz]) => ({ x: wc.x + dx, y: wc.y, z: wc.z + dz })).find((q) => !(q.x === ref0.x && q.z === ref0.z) && !(q.x === front.x && q.z === front.z));
  const l = { x: L.x - wc.x, z: L.z - wc.z }, curX = L.x + l.x, curZ = L.z + l.z, s1X = curX + n.x, s1Z = curZ + n.z, s2X = s1X - l.x, s2Z = s1Z - l.z, s3X = s2X + n.x, s3Z = s2Z + n.z;
  const curY = level === "same" ? oy + 4 : oy + 2, floorY = curY - 1, cur = { x: curX, y: curY, z: curZ }, s1 = { x: s1X, y: curY, z: s1Z }, s2 = { x: s2X, y: curY, z: s2Z }, s3 = { x: s3X, y: curY, z: s3Z };
  for (const p of [cur, s1, s2, s3]) put({ x: p.x, y: floorY, z: p.z }, STONE);
  if (level === "same") { const q1 = { x: s1.x + l.x, y: oy + 3, z: s1.z + l.z }, q2 = { x: q1.x + l.x, y: oy + 2, z: q1.z + l.z }; put({ x: q1.x, y: oy + 2, z: q1.z }, STONE); put({ x: q2.x, y: oy + 1, z: q2.z }, STONE); }
  const start = [cur.x + 0.5, cur.y, cur.z + 0.5], tmp = mkLookBot(blocks, start), bfs = E.speedrunBfsReachable(tmp, tmp.entity.position, 420);
  let lava = null;
  outer: for (const k of bfs.keys()) { const [x, y, z] = k.split(",").map(Number), eye = v(x + 0.5, y + 1.62, z + 0.5); for (let u = -8; u <= 11; u += 1) for (let w2 = -10; w2 <= 9; w2 += 1) { const p = scell(site, [u, 0, w2]), key = kk(p.x, p.y, p.z), c = v(p.x + 0.5, p.y + 0.5, p.z + 0.5); if (!blocks.has(key) && eye.distanceTo(c) <= 4 + 1e-9 && E.rayClear(tmp, eye, c, key, { noSource: true })) { lava = p; break outer; } } }
  ok(lava, `lava visible stand missing orient=${ori} level=${level}`);
  put(lava, LAVA);
  const drop = []; for (let y = wc.y - 1; y >= site.oy + 1; y -= 1) drop.push([L.x, y, L.z]);
  const w = mkSim({ blocks, items: mkItems({ wb: 1 }), start, place: { wc: [wc.x, wc.y, wc.z], extra: [[L.x, L.y, L.z], ...drop], face } });
  const pool = { key: `${site.key}-pool`, pos: { x: cur.x, y: cur.y, z: cur.z }, sources: [lava] }, sc = withCast(w, site, pool.key);
  return { w, site, pool, sc, wc, cur, s1, s2, s3, L, drop };
}
async function runLat(mod, ori = 0, level = "same") {
  const f = mkLateral(ori, level), pre = E.speedrunBfsReachable(f.w.bot, f.w.bot.entity.position, 420);
  const r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx), p = f.w.bot.entity.position;
  if (mod === S) note(f.w, `lat ${ori}/${level}`);
  return { ...f, pre, r, goto: f.w.gotoLog.slice(), budget: f.w.budget.count, safeAtPos: S.speedrunFootSafe(f.w.bot, p.x, p.y, p.z), bfsAtPos: S.speedrunBfsReachable(f.w.bot, f.w.bot.entity.position, 420).size, safeCur: S.speedrunFootSafe(f.w.bot, f.cur.x, f.cur.y, f.cur.z), bfsCur: S.speedrunBfsReachable(f.w.bot, { x: f.cur.x, y: f.cur.y, z: f.cur.z }, 420).size, safeS3: S.speedrunFootSafe(f.w.bot, f.s3.x, f.s3.y, f.s3.z) };
}

suite("[QA-1] expanded predictedWaterKeys in placePhaseWater (lateral DIRS4 + addDrop + bounds + compat)", async (check) => {
  await check("(a) phase1 both axes/negative coords, both CUR levels: CUR filtered, S1(h1) before S3(h3), 1 goto, S1 safe+BFS>0 post spill", async () => {
    for (const ori of [0, 1]) for (const level of ["same", "below"]) {
      const m = await runLat(S, ori, level), lab = `ori${ori}/${level}`, s1k = kk(m.s1.x, m.s1.y, m.s1.z), s3k = kk(m.s3.x, m.s3.y, m.s3.z);
      eq([m.pre.get(s1k)?.hops, m.pre.get(s3k)?.hops], [1, 3], `${lab} pre hops`);
      eq([m.r.ok, m.r.acted, m.r.done, m.r.fallback, m.r.reason], [true, true, false, false, "speedrun-water"], lab);
      eq([m.goto, m.budget], [[s1k], 1], `${lab} must choose hop-1 S1 not CUR/S3`);
      eq([m.w.count("water_bucket"), m.w.count("bucket")], [0, 1], lab);
      eq([m.w.worldAt(m.wc.x, m.wc.y, m.wc.z).name, m.w.worldAt(m.L.x, m.L.y, m.L.z).name, ...m.drop.map(([x, y, z]) => m.w.worldAt(x, y, z).name)], ["water", "water", ...m.drop.map(() => "water")], `${lab} spill`);
      eq([m.safeAtPos, m.bfsAtPos > 0, m.safeS3, m.safeCur, m.bfsCur], [true, true, true, false, 0], lab);
      eq([m.w.wet, m.w.sneakTrue.length, m.w.actBal(), m.w.item("iron_pickaxe").used, m.w.listeners()], [[], 0, true, 0, 0], lab);
      ok(m.L.x < 0 || m.wc.x < 0, "negative coord fixture"); eq(m.w.events.filter((e) => e.type === "water_place").length, 1, lab);
    }
  });
  await check("(b) addDrop stops on solid/lava0/HOT_RE/null after opens; boundary oy+1, maxDrop, missing blockAt/null safe, lateral WATER", () => {
    const site = { ox: -5, oy: 10, oz: -7, ux: 1, uz: 0, wx: 0, wz: 1 }, ph = { water: [1, 4, -1] }, wc = scell(site, ph.water), lx = wc.x + 1, lz = wc.z, base = [wc.x, wc.y, wc.z];
    const mk = (cells) => { const m = new Map(); for (const [x, y, z, b] of cells) m.set(kk(x, y, z), b); return { blockAt: (p) => { const k = kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); return m.has(k) ? m.get(k) : null; } }; };
    const pk = (bot) => E.predictedWaterKeys(bot, site, ph), has = (set, x, y, z) => set.has(kk(x, y, z));
    eq([has(pk(mk([])), ...base), ...Array.from({ length: 4 }, (_, i) => has(pk(mk([])), wc.x, 11 + i, wc.z + 1))], [true, true, true, true, true], "base wc+front");
    for (const ob of [COBBLE, B("lava", { level: 0 }), MAGMA, FIRE, null]) {
      const set = pk(mk([[lx, wc.y, lz, AIR], [lx, wc.y - 1, lz, ob], [lx, wc.y - 2, lz, AIR]]));
      eq([has(set, lx, wc.y, lz), has(set, lx, wc.y - 1, lz), has(set, lx, wc.y - 2, lz)], [true, false, false], `stop at ${ob?.name || "null"}`);
    }
    const solidMid = pk(mk([[lx, wc.y, lz, AIR], [lx, wc.y - 1, lz, AIR], [lx, wc.y - 2, lz, COBBLE], [lx, wc.y - 3, lz, AIR]]));
    eq([has(solidMid, lx, wc.y - 1, lz), has(solidMid, lx, wc.y - 2, lz), has(solidMid, lx, wc.y - 3, lz)], [true, false, false], "no jump through solid");
    const solidLat = pk(mk([[lx, wc.y, lz, COBBLE], [lx, wc.y - 1, lz, AIR]])); eq(has(solidLat, lx, wc.y, lz), false, "solid lateral skipped");
    const waterLat = pk(mk([[lx, wc.y, lz, WATER], [lx, wc.y - 1, lz, null]])); eq(has(waterLat, lx, wc.y, lz), true, "WATER_RE lateral included");
    const boundary = pk(mk([[lx, wc.y, lz, AIR], [lx, wc.y - 1, lz, AIR], [lx, wc.y - 2, lz, AIR], [lx, wc.y - 3, lz, AIR], [lx, wc.y - 4, lz, AIR]]));
    eq([11, 12, 13, 10].map((y) => has(boundary, lx, y, lz)), [true, true, true, false], "stops at site.oy+1");
    let reads = 0; const gm = { ox: 0, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, get oy() { reads += 1; return reads === 1 ? 14 : 10; } };
    const md = E.predictedWaterKeys(mk(Array.from({ length: 12 }, (_, i) => [1, 18 - i, -1, AIR])), gm, ph);
    eq([11, 12, 13, 14, 15, 16, 17].map((y) => has(md, 1, y, -1)), [false, true, true, true, true, true, true], "maxDrop=6 cap (wc drop 17..12)");
    for (const bot of [null, { blockAt: null }, { blockAt: () => null }]) { const ks = E.predictedWaterKeys(bot, site, ph); eq([ks.size, has(ks, ...base)], [5, true], "null/missing blockAt"); }
  });
  await check("(c) compat wc.y===site.oy synthetic phase -> no lateral DIRS4, keys exactly old wc", () => {
    const site = { ox: 3, oy: 10, oz: 2, ux: 1, uz: 0, wx: 0, wz: 1 }, ph = { water: [1, 0, -1] }, wc = scell(site, ph.water), open = { blockAt: () => AIR }, ks = E.predictedWaterKeys(open, site, ph);
    eq([ks.size, [...ks], ks.has(kk(wc.x, wc.y, wc.z))], [1, [kk(wc.x, wc.y, wc.z)], true], "old-equivalent keys");
  });
});

function mkStepOff(mode = "ok") {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b); put(-1, 39, 0, STONE); put(1, 40, 0, LAVA);
  const site = { ox: 0, oy: 40, oz: 0, ...ORIENTS[0], lakeY: 39, key: "qa-m2b58-step", needed: 10, blockedKeys: new Set() };
  const w = mkSim({ blocks, items: mkItems({ wb: 1 }), start: [-1.5, 40, 0.5], goto: () => mode === "lava" ? { ok: false, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" } : { ok: true } });
  const pool = { key: "qa-m2b58-step-pool", pos: { x: -2, y: 40, z: 0 }, sources: [] }, sc = withCast(w, site, pool.key);
  return { w, site, pool, sc, pad: { x: -1, y: 40, z: 0 } };
}
function mkBig(count = 0, goto = null) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = -40; x <= 40; x += 1) for (let z = -40; z <= 40; z += 1) put(x, 39, z, STONE);
  put(11, 40, 9, LAVA);
  const site = { ox: 0, oy: 40, oz: 0, ...ORIENTS[0], lakeY: 39, key: "qa-m2b58-big", needed: 10, blockedKeys: new Set() };
  const w = mkSim({ blocks, items: mkItems({ wb: 1 }), start: [-6.5, 40, -8.5], goto }), pool = { key: "qa-m2b58-big-pool", pos: { x: 0, y: 40, z: 0 }, sources: [{ x: 11, y: 40, z: 9 }] }, sc = withCast(w, site, pool.key);
  w.budget.count = count; w.budget.used = count; return { w, site, pool, sc };
}
const bigGoto = ({ tx, ty, tz }) => (tx === 0 && ty === 40 && tz === 0) ? { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" } : { ok: false, reason: "goto-budget", message: "mocked goto-budget" };
async function runBig(mod, count = 0, goto = bigGoto) {
  const f = mkBig(count, goto), r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx);
  if (mod === S) note(f.w, `big ${count}`);
  return { ...f, r, gotoLog: f.w.gotoLog.slice(), budget: f.w.budget.count, stalls: f.sc.stalls, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, logs: f.w.logs.slice() };
}
const expectBudgetStop = (o, lab) => { eq([midless(o.r), o.r.done, o.r.reason, o.stalls, o.same, o.isNull, o.logs.filter((l) => /resume-no-lava/.test(l)).length], [true, false, "speedrun-budget", 0, true, false, 0], lab); };

suite("[QA-2] isBudgetReason/budgetStop in resume-descend (:713/:715) and resume-stepoff (:717)", async (check) => {
  await check("(a) resume-stepoff: 2/2 budgetStop preserves sc/stalls/0 logs; next tick 0/2 steps to lava-reachable pad; lava priority -> lavaAbort", async () => {
    const f = mkStepOff(), sc = f.sc, padK = kk(f.pad.x, f.pad.y, f.pad.z); f.w.budget.count = 2; f.w.budget.used = 2;
    const r1 = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx), w1 = { budget: f.w.budget.count, goto: f.w.gotoLog.slice() }; note(f.w, "stepoff 2/2");
    eq([midless(r1), r1.reason, sc.stalls, f.w.state._speedrunCast === sc, w1.budget, w1.goto, f.w.logs.some((l) => /resume-no-lava/.test(l)), f.w.wet, f.w.sneakTrue.length], [true, "speedrun-budget", 0, true, 2, [], false, [], 0], "stepoff budgetStop");
    f.w.budget.count = 0; f.w.budget.used = 0;
    const r2 = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "stepoff 0/2");
    eq([r2.ok, r2.acted, r2.done, r2.fallback, r2.reason, sc.stalls, f.w.state._speedrunCast === sc, f.w.gotoLog, f.w.budget.count, f.w.wet], [true, true, false, false, "speedrun-resume-stepoff", 1, true, [padK], 1, []], "stepoff fresh");
    const reach = E.speedrunBfsReachable(f.w.bot, { x: f.pad.x, y: f.pad.y, z: f.pad.z }, 420), eye = v(f.pad.x + 0.5, f.pad.y + 1.62, f.pad.z + 0.5), c = v(1.5, 40.5, 0.5);
    ok(reach.size > 0 && eye.distanceTo(c) <= 4 + 1e-9 && E.rayClear(f.w.bot, eye, c, kk(1, 40, 0), { noSource: true }), "pad must be lavaReachableFrom");
    const lf = mkStepOff("lava"); const r3 = await S.executeSpeedrunCastStep(lf.w.bot, lf.w.state, lf.pool, lf.w.ctx);
    eq([midless(r3), r3.reason, lf.sc.stalls, lf.w.state._speedrunCast === lf.sc, lf.w.budget.count, lf.w.gotoLog], [true, "speedrun-lava", 0, true, 1, [padK]], "stepoff lava priority");
    eq([lf.w.logs.some((l) => /resume-no-lava/.test(l)), lf.w.wet, lf.w.actBal()], [false, [], true], "stepoff lava hygiene"); note(lf.w, "stepoff lava");
  });
  await check("(b) resume-descend direct+waypoint: 2/2 budgetStop; 0/2 direct timeout->wp goto-budget budgetStop; 1/2 direct timeout MUST budgetStop/preserve (defect repro)", async () => {
    const b2 = await runBig(S, 2), b0 = await runBig(S, 0), b1 = await runBig(S, 1);
    expectBudgetStop(b2, "descend 2/2"); eq(b2.gotoLog, [], "2/2 zero goto");
    expectBudgetStop(b0, "descend 0/2 wp branch"); eq([b0.gotoLog.length, b0.budget], [2, 2], "direct timeout + wp goto-budget");
    eq([midless(b1.r), b1.r.reason, b1.stalls, b1.same, b1.isNull, b1.budget, b1.gotoLog.length, b1.logs.filter((l) => /resume-no-lava/.test(l)).length], [true, "speedrun-budget", 0, true, false, 2, 1, 0], "descend 1/2 direct timeout must budgetStop and preserve cast");
  });
  await check("(c) lava priority in descend and stepoff -> lavaAbort, fresh budget <=2, 0 stalls, sc preserved", async () => {
    const lg = () => ({ ok: false, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" }), f = await runBig(S, 0, lg);
    eq([midless(f.r), f.r.reason, f.stalls, f.same, f.isNull, f.budget, f.gotoLog], [true, "speedrun-lava", 0, true, false, 1, [kk(0, 40, 0)]], "descend lava priority");
    eq([f.logs.some((l) => /resume-no-lava/.test(l)), f.w.wet, f.w.actBal()], [false, [], true], "descend lava hygiene"); note(f.w, "descend lava");
  });
});

function mkRecover({ count = 0, equipHazard = false } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b); put(10, 61, 10, STONE); put(11, 61, 11, STONE); put(9, 62, 10, FIRE);
  const site = { ox: 10, oy: 62, oz: 10, ...ORIENTS[0], lakeY: 61, key: "qa-m2b58-rec", needed: 10, blockedKeys: new Set() }, wc = scell(site, [1, 4, -1]), wc2 = scell(site, [2, 4, -1]);
  put(wc.x, wc.y, wc.z, WATER); put(wc2.x, wc2.y, wc2.z, WATER); put(11, 66, 10, WATER);
  const w = mkSim({ blocks, items: mkItems({ wb: 0, bk: 1 }), start: [10.5, 62, 10.5], equipHazard });
  const pool = { key: "qa-m2b58-rec-pool", pos: { x: 10.5, y: 62, z: 10.5 }, sources: [] }, sc = withCast(w, site, pool.key);
  w.budget.count = count; w.budget.used = count; return { w, site, pool, sc, wc, wc2, pad: { x: 11, y: 62, z: 11 } };
}
function mkScoop({ count = 0, stalls = 0, dRet = "budget" } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let x = -20; x <= 0; x += 1) for (let z = -10; z <= 10; z += 1) put(x, 40, z, STONE);
  put(-1, 41, 0, STONE); put(2, 41, 0, LAVA);
  const site = { ox: 0, oy: 41, oz: 0, ...ORIENTS[0], lakeY: 40, key: "qa-m2b58-scoop", needed: 10, blockedKeys: new Set() }, wc = scell(site, [1, 4, -1]); put(wc.x, wc.y, wc.z, WATER);
  const Skey = kk(-1, 42, 0), Dkey = kk(-10, 41, 0), start = [-1.5, 41, 0.5];
  const goto = ({ tx, ty, tz }) => { const k = kk(tx, ty, tz); if (k === Skey) return { ok: false, reason: "no_path", message: "no path" }; if (k === Dkey) return dRet === "ok" ? { ok: true } : dRet === "timeout" ? { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" } : { ok: false, reason: "goto-budget", message: "mocked goto-budget" }; return { ok: false, reason: "goto-budget", message: "mocked goto-budget" }; };
  const w = mkSim({ blocks, items: mkItems({ wb: 1 }), start, goto }), tmp = mkLookBot(blocks, start), bfs = E.speedrunBfsReachable(tmp, tmp.entity.position, 1800), bans = {};
  for (const k of bfs.keys()) if (k !== Skey && k !== Dkey) bans[k] = Date.now() + 120000;
  const pool = { key: "qa-m2b58-scoop-pool", pos: { x: -2, y: 41, z: 0 }, sources: [] }, sc = withCast(w, site, pool.key, { phaseWater: true, stalls, standBans: bans });
  w.budget.count = count; w.budget.used = count; return { w, site, pool, sc, wc, Skey, Dkey, bans, start: [-1.5, 41, 0.5], Bkey: kk(-2, 41, 0) };
}
const runRec = (mod, opts) => { const f = mkRecover(opts), r = mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); return r.then((r) => { if (mod === S) note(f.w, `rec ${opts?.count ?? 0}`); return { ...f, r, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, gotoLog: f.w.gotoLog.slice(), budget: f.w.budget.count, logs: f.w.logs.slice() }; }); };
const runScoop = async (mod, opts) => { const f = mkScoop(opts), r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); if (mod === S) note(f.w, `scoop ${opts?.count ?? 0}/${opts?.stalls ?? 0}`); return { ...f, r, same: f.w.state._speedrunCast === f.sc, isNull: f.w.state._speedrunCast === null, gotoLog: f.w.gotoLog.slice(), budget: f.w.budget.count, stalls: f.sc.stalls, logs: f.w.logs.slice(), ban: f.w.state._speedrunBannedSites?.[f.site.key] || 0 }; };

suite("[QA-3] recoverWaterBucket (:552,:718) and all-scoop-refused descend (:728,:733,:735)", async (check) => {
  await check("(a) liveLava=0 + multi candidates: tick1 2/2 budgetStop nostall no-scoop/no-log; tick2 0/2 scoops phase water then m2b54-qa clear + resume-no-lava", async () => {
    const f = mkRecover({ count: 2 }), r1 = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "rec 2/2 tick1");
    eq([midless(r1), r1.reason, r1.message, f.sc.stalls, f.w.state._speedrunCast === f.sc, f.w.budget.count, f.w.gotoLog, f.w.events, f.w.logs.some((l) => /resume-no-lava/.test(l)), f.w.count("water_bucket"), f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name], [true, "speedrun-budget", "speedrun goto budget spent", 0, true, 2, [], [], false, 0, "water"], "tick1 must not swallow goto-budget");
    f.w.budget.count = 0; f.w.budget.used = 0;
    const r2 = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); note(f.w, "rec 0/2 tick2");
    eq([r2.ok, r2.acted, r2.fallback, r2.reason, f.w.state._speedrunCast, f.w.count("water_bucket"), f.w.count("bucket"), f.w.worldAt(f.wc.x, f.wc.y, f.wc.z).name, f.w.worldAt(f.wc2.x, f.wc2.y, f.wc2.z).name, f.w.budget.count <= 2], [false, false, true, "speedrun-resume-no-lava", null, 1, 0, "air", "water", true], "tick2 scoop + m2b54-qa clear");
    ok(f.w.events.some((e) => e.type === "water_scoop" && e.cell === kk(f.wc.x, f.wc.y, f.wc.z) && e.stateCast === f.sc), "state cleared before scoop");
    eq([f.w.gotoLog, f.w.logs.some((l) => /resume-no-lava/.test(l)), f.w.wet, f.w.sneakTrue.length, f.w.actBal()], [[kk(f.pad.x, f.pad.y, f.pad.z)], true, [], 0, true], "tick2 hygiene");
  });
  await check("(b) speedrun-lava inside recoverWaterBucket -> immediate lavaAbort, sc preserved, candidate loop interrupted", async () => {
    const f = await runRec(S, { count: 0, equipHazard: true });
    eq([midless(f.r), f.r.reason, f.sc.stalls, f.same, f.isNull, f.budget, f.gotoLog, f.w.events, f.w.ops.filter((o) => o === "activate").length, f.w.logs.some((l) => /resume-no-lava/.test(l))], [true, "speedrun-lava", 0, true, false, 1, [kk(11, 62, 11)], [], 0, false], "recover lavaAbort");
    eq([f.w.wet, f.w.sneakTrue.length, f.w.actBal(), f.w.item("iron_pickaxe").used, f.w.listeners()], [[], 0, true, 0, 0], "recover lava hygiene");
  });
  await check("(c) all-scoop-refused: 2/2 precheck budgetStop (stalls2 kept/no ban); 1/2 partial rollback MUST budgetStop stalls0; 0/2 fresh stalls 0->1->2->3 ban", async () => {
    const p2 = await runScoop(S, { count: 1, stalls: 2, dRet: "ok" });
    eq([midless(p2.r), p2.r.reason, p2.stalls, p2.same, p2.isNull, p2.ban, p2.budget, p2.gotoLog, p2.logs.some((l) => /banned site/.test(l))], [true, "speedrun-budget", 2, true, false, 0, 2, [p2.Skey], false], "precheck 2/2");
    const part = await runScoop(S, { count: 0, stalls: 0, dRet: "timeout" });
    eq([midless(part.r), part.r.reason, part.stalls, part.same, part.budget, part.gotoLog.length, part.ban], [true, "speedrun-budget", 0, true, 2, 2, 0], "1/2 direct timeout must roll back stalls and budgetStop");
    const f = mkScoop({ count: 0, stalls: 0, dRet: "ok" }), t = [];
    for (let i = 1; i <= 3; i += 1) { f.w.bot.entity.position = v(...f.start); f.w.budget.count = 0; f.w.budget.used = 0; f.w.gotoLog.length = 0; f.sc.standBans = { ...f.bans }; const r = await S.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); t.push({ r, stalls: f.sc.stalls, goto: f.w.gotoLog.slice(), ban: f.w.state._speedrunBannedSites?.[f.site.key] || 0, state: f.w.state._speedrunCast, logs: f.w.logs.slice(), now: Date.now() }); note(f.w, `scoop t${i}`); }
    eq([t[0].r.ok, t[0].r.acted, t[0].r.reason, t[0].stalls, t[0].ban, t[0].goto], [true, true, "speedrun-resume-descend", 1, 0, [f.Skey, f.Dkey]], "tick1 honest stall 1, site not banned");
    eq([t[1].r.reason, t[1].stalls, t[1].ban, t[1].goto], ["speedrun-resume-descend", 2, 0, [f.Skey, f.Dkey]], "tick2 honest stall 2, site not banned");
    eq([t[2].r.fallback, t[2].r.reason, t[2].stalls, t[2].ban > t[2].now + 60000, t[2].logs.includes("banned site qa-m2b58-scoop after 3 stalls")], [true, "speedrun-escalate", 3, true, true], "tick3 honest ban after 3 stalls");
    ok(t[2].state === null, "escalate clears cast");
  });
});

suite("[QA-4] negative controls by in-memory mutation for all 3 branches (no disk writes)", async (check) => {
  await check("(a) disable lateral DIRS4 expansion in predictedWaterKeys -> QA-1a picks unsafe CUR (0 goto, post-spill unsafe, BFS 0)", async () => {
    const A = 'for (const [dx, dz] of DIRS4) { const nx = wc.x + dx', M = await loadMod("neg-a", (s) => rep(s, A, 'for (const [dx, dz] of []) { const nx = wc.x + dx'));
    const b = await runLat(S, 0, "same"), m = await runLat(M, 0, "same"), good = (x) => x.r.reason === "speedrun-water" && x.goto[0] === kk(x.s1.x, x.s1.y, x.s1.z) && x.budget === 1 && x.safeAtPos && x.bfsAtPos > 0 && !x.safeCur && x.bfsCur === 0;
    ok(good(b), "baseline must pick safe S1"); eq([good(m), m.goto, m.budget, m.safeAtPos, m.bfsAtPos], [false, [], 0, false, 0], "lateral mutant must fail");
  });
  await check("(b) disable budget guard on :717 resume-stepoff -> QA-2a falls to resume-no-lava and wipes state._speedrunCast", async () => {
    const A = 'step.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (isBudgetReason(moved) || moved?.reason === "speedrun-lava") return moved?.reason === "speedrun-lava" ? lavaAbort() : budgetStop(moved); if (moved?.ok !== false)';
    const M = await loadMod("neg-b", (s) => rep(s, A, 'step.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 }); if (moved?.ok !== false)'));
    const run1 = async (mod) => { const f = mkStepOff("ok"); f.w.budget.count = 2; f.w.budget.used = 2; const sc = f.sc, r = await mod.executeSpeedrunCastStep(f.w.bot, f.w.state, f.pool, f.w.ctx); return { sc, r, same: f.w.state._speedrunCast === sc, isNull: f.w.state._speedrunCast === null, logs: f.w.logs }; };
    const b = await run1(S), m = await run1(M);
    eq([midless(b.r), b.r.reason, b.same, b.isNull, b.logs.some((l) => /resume-no-lava/.test(l))], [true, "speedrun-budget", true, false, false], "baseline stepoff guard");
    eq([m.r.fallback, m.r.reason, m.same, m.isNull, m.logs.some((l) => /resume-no-lava/.test(l))], [true, "speedrun-resume-no-lava", false, true, true], "stepoff mutant must wipe cast");
  });
  await check("(c) disable :552 / :718 guards and :728 precheck / :733 rollback in memory -> QA-3a/QA-3c break", async () => {
    const A552 = 'if (res?.nostall || isBudgetReason(res)) return res.reason === "speedrun-lava" ? lavaAbort() : budgetStop(res);', A718 = 'if (itemCount(bot, "water_bucket") < 1) { const rec = await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); if (rec?.nostall) return rec.reason === "speedrun-lava" ? lavaAbort() : budgetStop(rec); }';
    const M1 = await loadMod("neg-c1", (s) => rep(s, A552, "")), M2 = await loadMod("neg-c2", (s) => rep(s, A718, 'if (itemCount(bot, "water_bucket") < 1) await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say);'));
    const base = await runRec(S, { count: 2 }), m1 = await runRec(M1, { count: 2 }), m2 = await runRec(M2, { count: 2 });
    eq([midless(base.r), base.r.reason, base.same, base.isNull], [true, "speedrun-budget", true, false], "baseline recover guard");
    for (const [nm, m] of [["552", m1], ["718", m2]]) eq([m.r.fallback, m.r.reason, m.same, m.isNull, m.logs.some((l) => /resume-no-lava/.test(l))], [true, "speedrun-resume-no-lava", false, true, true], `recover mutant ${nm}`);
    const A728 = 'if (res?.reason === "speedrun-cast: all scoop stands refused" && gbSpent) return budgetStop(null);', M3 = await loadMod("neg-c3", (s) => rep(s, A728, ""));
    const gp = await runScoop(S, { count: 1, stalls: 2, dRet: "ok" }), mp = await runScoop(M3, { count: 1, stalls: 2, dRet: "ok" });
    eq([midless(gp.r), gp.r.reason, gp.stalls, gp.ban, gp.same], [true, "speedrun-budget", 2, 0, true], "baseline precheck");
    eq([mp.r.fallback, mp.stalls, mp.ban > Date.now(), mp.same], [true, 3, true, false], "precheck mutant escalates/bans");
    const A733 = 'sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); ', M4 = await loadMod("neg-c4", (s) => { if (s.split(A733).length - 1 !== 2) throw new Error("rollback anchors != 2"); return s.replaceAll(A733, ""); });
    const gr = await runScoop(S, { count: 0, stalls: 0, dRet: "budget" }), mr = await runScoop(M4, { count: 0, stalls: 0, dRet: "budget" });
    eq([midless(gr.r), gr.r.reason, gr.stalls, gr.same, gr.gotoLog], [true, "speedrun-budget", 0, true, [gr.Skey, gr.Dkey]], "baseline rollback");
    eq([mr.r.reason, mr.stalls, mr.same], ["speedrun-budget", 1, true], "rollback mutant leaves stalls incremented");
  });
});

suite("[QA-5] immutable git audit 05fe5d9..d5695c6, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "05fe5d9", author = "d5695c6";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +23/-9 (net +14<=30, 737<=753), 18 exports, MOLD/reachStand/m2b45..57 anchors, 0 diff protected/frozen, seed/4.2/sneak absent", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["23", "9", cast]]);
    ok(23 - 9 === 14 && 23 - 9 <= 30, "net budget"); const src = git("show", `${author}:${cast}`), bsrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 753], [737, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18, "18 exports");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); }; eq(planLit(src), planLit(bsrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN frozen");
    const reach = (s) => { const i = s.indexOf("async function reachStand("), j = s.indexOf("async function useAt(", i); return s.slice(i, j); }; eq(reach(src), reach(bsrc), "reachStand 90s bans changed"); ok(reach(src).includes("Date.now() + 90000"), "90s stand ban TTL");
    for (const tok of ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "(Number(sc.padAttempts) || 0) < 2", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "rayHitsTopFace(bot, eye, border, border.face)", "out.truncated = head < queue.length;", "if (onUpd && offName)", "for (const t of timers) clearTimeout(t); timers.clear();", "maxMs = 1200, stepMs = 120", "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", 'if (res.reason !== "speedrun-budget" && res.reason !== "speedrun-waypoint") sc.waypointSteps = 0;', 'if ((sc?.waypointSteps || 0) >= 24) return ban("speedrun-waypoint", "speedrun-cast: waypoint cap reached");', "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"', "phase0SealCell", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "if (sc.stalls >= 3) return await escalateSpeedrun", 'const lavaAbort = () => ({ ok: true, acted: false, fallback: false, nostall: true, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" });', "function isLavaHazardNow(bot) {", "function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {", "function hasRayMargin(bot, stand, ref, target, aimPt) {", 'if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };', 'if (!rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH)) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };', 'if (held === "lava_bucket") {', 'const list = rRef && rTgt && rItem === "lava_bucket" ? out.filter((s) => s.margin === 1) : out;', 'if (reach.reason === "speedrun-lava") return reach;', 'if (act.reason === "speedrun-lava") return act; if (act.reason === "ray-blocked") continue;',
      "function predictedWaterKeys(bot, site, ph) {", "const waterOpen = (b) => Boolean(b) && (dryPassable(b) || WATER_RE.test(bname(b)));", "const addDrop = (x, y0, z) => { for (let y = y0, n = 0; y >= site.oy + 1 && n < maxDrop && waterOpen(blockAt(bot, x, y, z)); y -= 1, n += 1) keys.add(keyOf(x, y, z)); };", "if (wc.y >= site.oy + 1 && waterOpen(blockAt(bot, nx, wc.y, nz)))", "addDrop(wc.x, wc.y - 1, wc.z);", 'const isBudgetReason = (r) => Boolean(r?.budget || r?.reason === "goto-budget" || r?.reason === "no-goto" || r?.reason === "speedrun-budget");', 'const budgetStop = (r) => ({ ok: true, acted: false, done: false, fallback: false, nostall: true, reason: "speedrun-budget", message: r?.message || "speedrun goto budget spent" });', "pKeys = predictedWaterKeys(bot, site, phase);", 'if (res?.nostall || isBudgetReason(res)) return res.reason === "speedrun-lava" ? lavaAbort() : budgetStop(res);', "const gbNow = ctx?.gotoBudget, gbSpent = gbNow && typeof gbNow === \"object\" && Number(gbNow.count ?? gbNow.used ?? 0) >= Math.min(2, Number(gbNow.max ?? 2));", 'if (res?.reason === "speedrun-cast: all scoop stands refused" && gbSpent) return budgetStop(null);', "sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); return moved?.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(moved);", "sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1); return wr?.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(wr);", 'if (rec?.nostall) return rec.reason === "speedrun-lava" ? lavaAbort() : budgetStop(rec);', 'const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);']) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 80)}`);
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [23, 9], "hunk line counts");
    for (const tok of ["function predictedWaterKeys(bot, site, ph) {", "maxDrop = Math.max(2, ph.water[1] + 2)", "waterOpen", "addDrop", "wc.y >= site.oy + 1", "addDrop(wc.x, wc.y - 1, wc.z)", "const isBudgetReason", "const budgetStop", "pKeys = predictedWaterKeys(bot, site, phase)", 'if (res?.nostall || isBudgetReason(res))', 'if (isBudgetReason(moved) || moved?.reason === "speedrun-lava")', 'if (isBudgetReason(wr) || wr?.reason === "speedrun-lava")', 'if (rec?.nostall) return rec.reason === "speedrun-lava"', "st._speedrunCast = null;", "const gbNow = ctx?.gotoBudget, gbSpent", 'all scoop stands refused" && gbSpent) return budgetStop(null)', "sc.stalls = Math.max(0, (Number(sc.stalls) || 0) - 1);"]) ok(added.join("\n").includes(tok), `added missing ${tok}`);
    for (const tok of ["function predictedWaterKeys(site, ph) {", "pKeys = predictedWaterKeys(site, phase);", "for (const src of candidates)", "if (moved?.ok !== false) { sc.stalls = (Number(sc.stalls) || 0) + 1; return { ok: true, acted: true, done: false, fallback: false, reason: \"speedrun-resume-stepoff\"", "if (itemCount(bot, \"water_bucket\") < 1) await recoverWaterBucket(bot, sc, site, ctx, runAction, bfs, say); st._speedrunCast = null;", "if (wr?.ok !== false) { sc.waypointModeUntil"]) ok(removed.join("\n").includes(tok), `removed missing ${tok}`); eq(removed.filter((l) => l.includes("if (wr?.ok !== false)")).length, 2, "2 wp removals");
    for (const bad of ["4.2", "sneak = true", "waitForTicks", "105,65,190", "106,65,190", "107,65,190", "105,65,189", "105,65,191", "104,65,190", "108,65,192", "109,61,189", "13,23", "14,23"]) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false, "4.2 in src diff");
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/clear-run.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    ok(ledger.length >= 10, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, 0, [0, 0], 0, true, 0], e.label);
    await settle(); eq(warnings, []); const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF"); assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"d5695c6"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
