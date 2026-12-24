// m2b56-qa independent adversarial suite for pinned author range 5b4d29b..520bd3a (TEMP_SAME_FAMILY_QA)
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
const EXPOSE = (s) => { for (const [a, b] of [
  ["function isLavaHazardNow(bot) {", "export function isLavaHazardNow(bot) {"],
  ["function rayHitsRefFace(", "export function rayHitsRefFace("],
  ["function hasRayMargin(", "export function hasRayMargin("],
  ["function standCells(", "export function standCells("],
  ["async function clickUseItem(bot, pt, ctx) {", "export async function clickUseItem(bot, pt, ctx) {"],
  ["async function useAt(bot, sc, stands, item, aim, ctx, runAction, bfs, opts = {}) {", "export async function useAt(bot, sc, stands, item, aim, ctx, runAction, bfs, opts = {}) {"],
]) s = rep(s, a, b); return s; };
async function loadMod(tag, transform = EXPOSE) { const url = new URL(SURL.href + `?qa-m2b56-${tag}`); const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } }); try { return await import(url.href); } finally { hook.deregister(); } }
const E = await loadMod("expose");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass|fire)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), LAVA = B("lava");
const mkItems = ({ wb = 0, bk = 0, lb = 0, fs = 0, cob = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: lb }, { name: "flint_and_steel", count: fs }, { name: "cobblestone", count: cob }];

function mkSim({ blocks, items, start, goto = null, sleep = null }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter(), logs = [], ops = [], gotoLog = [], wet = [], events = [], sneakTrue = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }, state = {}, budget = { count: 0, used: 0, max: 2 };
  const item = (n) => items.find((i) => i.name === n && i.count > 0), addItem = (n) => { let it = items.find((i) => i.name === n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; }, takeItem = (n) => { const it = item(n); if (!it) return false; it.count -= 1; return true; };
  Object.assign(bot, {
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true },
    inventory: { items: () => items, slots: [] }, heldItem: null, _sneak: false, _toolLock: false,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = worldAt(x, y, z); return b ? Object.assign(Object.create(b), { position: v(x, y, z) }) : null; },
    lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; }, placeBlock: async () => true,
  });
  bot.activateItem = async () => { ops.push("activate"); throw new Error("unexpected activate"); };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: sleep || (async () => {}), executeAction: async (b, cmd) => {
    if (cmd.type !== "goto") return { ok: false, message: "unexpected " + cmd.type };
    gotoLog.push(kk(Math.floor(cmd.x), Math.floor(cmd.y), Math.floor(cmd.z)));
    if (goto) { const r = goto({ tx: Math.floor(cmd.x), ty: Math.floor(cmd.y), tz: Math.floor(cmd.z), bot }); if (r?.ok === false) return r; }
    for (const yy of [Math.floor(cmd.y), Math.floor(cmd.y) + 1]) { const q = worldAt(Math.floor(cmd.x), yy, Math.floor(cmd.z)); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(Math.floor(cmd.x), Math.floor(cmd.y), Math.floor(cmd.z))); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item: (n) => items.find((i) => i.name === n), addItem, takeItem, actBal: () => ops.filter((o) => o === "activate").length === ops.filter((o) => o === "deactivate").length, listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0) };
}
const setAct = (w, fn = () => true) => { w.bot.activateItem = async () => { w.ops.push("activate"); return fn(); }; w.bot.deactivateItem = () => { w.ops.push("deactivate"); }; };
const fakeBfs = (cells) => { const m = new Map(); for (const [k, hops, parent] of cells) { const [x, y, z] = k.split(",").map(Number); m.set(k, { x, y, z, hops, parent }); } return m; };
const mkSc = (extra = {}) => Object.assign({ poolKey: "qa-m2b56-pool", site: null, siteKey: null, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1, lightTries: 0, waypointSteps: 0 }, extra);
const siteCell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const OFF9 = [[0, 0], [0.28, 0], [-0.28, 0], [0, 0.28], [0, -0.28], [0.28, 0.28], [0.28, -0.28], [-0.28, 0.28], [-0.28, -0.28]];
const PFRAME = [[1, 0, 0], [2, 0, 0], [0, 1, 0], [0, 2, 0], [0, 3, 0], [3, 1, 0], [3, 2, 0], [3, 3, 0], [1, 4, 0], [2, 4, 0]];
const mkLightWorld = (site, stand) => { const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b); for (const uv of PFRAME) { const c = siteCell(site, uv); put(c.x, c.y, c.z, OBS); } put(stand.x, stand.y - 1, stand.z, STONE); return blocks; };
const mkLakeWorld = (extraFloor) => { const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b); for (let x = 0; x <= 3; x += 1) for (let z = 0; z <= 3; z += 1) put(x, 0, z, LAVA); for (const [x, y, z] of [[-1, 0, 0], [0, 0, -1], ...extraFloor]) put(x, y, z, STONE); return blocks; };
const lavaPool = (key) => { const sources = []; for (let x = 0; x <= 3; x += 1) for (let z = 0; z <= 3; z += 1) sources.push({ x, y: 0, z }); return { key, pos: { x: 1.5, y: 0, z: 1.5 }, sources }; };

suite("[QA-1] isLavaHazardNow 4 triggers, early speedrun-lava abort, cool/pad propagation and obsidian negative check", async (check) => {
  await check("(a) 4 entry triggers -> exact lavaAbort, 0 activate/goto, state object + stalls + waypointSteps preserved", async () => {
    const cases = [["isInLava", (w) => { w.bot.entity.isInLava = true; }], ["rescue", (w) => { w.bot._lavaRescueActive = true; }], ["feetLava", (w) => { w.blocks.set(kk(312, 24, -473), LAVA); }], ["headLava", (w) => { w.blocks.set(kk(312, 25, -473), LAVA); }], ["belowLava", (w) => { w.blocks.set(kk(312, 23, -473), LAVA); }]];
    for (const [label, prep] of cases) {
      const w = mkSim({ blocks: new Map(), items: mkItems({ wb: 1 }), start: [312.5, 24, -472.5] }), sc = mkSc({ poolKey: `qa-m2b56-entry-${label}`, stalls: 2, waypointSteps: 5 }); prep(w); w.state._speedrunCast = sc;
      const pool = { key: sc.poolKey, pos: { x: 312.5, y: 24, z: -472.5 }, sources: [] }, res = await S.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
      eq([res.ok, res.acted, res.fallback, res.nostall, res.reason], [true, false, false, true, "speedrun-lava"], label);
      ok(/aborted \(in lava \/ rescue active\)/.test(res.message), `${label} message`);
      eq([w.ops.filter((o) => o === "activate").length, w.ops.filter((o) => o === "deactivate").length, w.gotoLog.length, w.state._speedrunCast === sc, sc.stalls, sc.waypointSteps], [0, 0, 0, true, 2, 5], `${label} state`);
      note(w, `QA-1a ${label}`);
    }
  });
  await check("(b) coolStarterPadStep at entry with isInLava/_lavaRescueActive -> nostall speedrun-lava, fallback false, 0 activate, water_bucket kept", async () => {
    for (const label of ["isInLava", "rescue"]) {
      const w = mkSim({ blocks: new Map(), items: mkItems({ wb: 1 }), start: [318.5, 24, -471.5] }), sc = mkSc({ poolKey: `qa-m2b56-cool-${label}`, stalls: 4, waypointSteps: 7 }); if (label === "isInLava") w.bot.entity.isInLava = true; else w.bot._lavaRescueActive = true; w.state._speedrunCast = sc;
      const res = await S.coolStarterPadStep(w.bot, w.state, { key: sc.poolKey, pos: { x: 0, y: 0, z: 0 }, sources: [] }, w.ctx);
      eq([res.ok, res.acted, res.fallback, res.nostall, res.reason], [true, false, false, true, "speedrun-lava"], label);
      eq([w.ops.filter((o) => o === "activate").length, w.ops.filter((o) => o === "deactivate").length, w.item("water_bucket").count, w.state._speedrunCast === sc, sc.stalls, sc.waypointSteps], [0, 0, 1, true, 4, 7], `${label} cool`);
      note(w, `QA-1b ${label}`);
    }
  });
  await check("(c) mid-poll abort during clickUseItem sleep (rescue + isInLava) -> deactivate in finally, state preserved", async () => {
    const site = { ox: 612, oy: 41, oz: -733, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 40, needed: 10, blockedKeys: new Set(), key: "qa-m2b56-light" }, stand = { x: 613, y: 42, z: -732 };
    for (const label of ["rescue", "isInLava"]) {
      const blocks = mkLightWorld(site, stand), w = mkSim({ blocks, items: mkItems({ wb: 1, fs: 1 }), start: [stand.x + 0.5, stand.y, stand.z + 0.5] }); let armed = false;
      w.ctx.sleep = async () => { if (armed) { armed = false; if (label === "isInLava") w.bot.entity.isInLava = true; else w.bot._lavaRescueActive = true; } };
      setAct(w, () => { armed = true; return true; });
      const pool = { key: site.key + "-pool", pos: { x: 612.5, y: 41, z: -733 }, sources: [] }, sc = mkSc({ poolKey: pool.key, site, siteKey: site.key, stage: "light", stalls: 1, waypointSteps: 2 }); w.state._speedrunCast = sc;
      const res = await S.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
      eq([res.ok, res.acted, res.fallback, res.nostall, res.reason], [true, false, false, true, "speedrun-lava"], `midpoll ${label}`);
      eq([w.ops.filter((o) => o === "activate").length, w.ops.filter((o) => o === "deactivate").length, w.actBal(), w.state._speedrunCast === sc, sc.stalls, sc.waypointSteps, w.gotoLog.length, w.budget.count], [1, 1, true, true, 1, 2, 0, 0], `midpoll ${label} hygiene`);
      note(w, `QA-1c ${label}`);
    }
  });
  await check("(d) obsidian platform above/next to lava -> isLavaHazardNow false, no false speedrun-lava abort", async () => {
    const blocks = new Map([[kk(500, 39, -700), OBS], [kk(500, 38, -700), LAVA], [kk(501, 39, -700), LAVA]]), w = mkSim({ blocks, items: mkItems({}), start: [500.5, 40, -699.5] });
    eq(E.isLavaHazardNow(w.bot), false, "obsidian must not trigger lava hazard");
    const res = await S.executeSpeedrunCastStep(w.bot, w.state, { key: "qa-m2b56-obs", pos: { x: 0, y: 0, z: 0 }, sources: [] }, w.ctx);
    eq([res.reason, res.fallback, w.ops.filter((o) => o === "activate").length, w.gotoLog.length], ["speedrun-lake", true, 0, 0], "obsidian negative path");
    note(w, "QA-1d");
  });
  await check("(e) pad-cooling recovery scoop lava hazard must propagate speedrun-lava and preserve state (hostile)", async () => {
    const blocks = mkLakeWorld([]), w = mkSim({ blocks, items: mkItems({ wb: 1 }), start: [-0.5, 1, 0.5] }); let armed = false;
    w.ctx.sleep = async () => { if (armed) { armed = false; w.bot._lavaRescueActive = true; } };
    setAct(w, () => { const h = w.bot.heldItem?.name || ""; if (h === "water_bucket") { const t = w.bot._aim?.rayTarget; blocks.set(kk(t.x, t.y, t.z), WATER); w.takeItem("water_bucket"); w.bot.heldItem = w.addItem("bucket"); w.events.push({ type: "water_place", cell: kk(t.x, t.y, t.z) }); return true; } if (h === "bucket") { const p = w.bot._aim, k = kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); ok(w.worldAt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)).name === "water", "scoop water check"); blocks.set(k, AIR); w.takeItem("bucket"); w.bot.heldItem = w.addItem("water_bucket"); w.events.push({ type: "water_scoop", cell: k }); armed = true; return true; } throw new Error("unexpected " + h); });
    const pool = lavaPool("qa-m2b56-pad1"), res = await S.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
    eq(w.events.map((e) => e.type), ["water_place", "water_scoop"], "must reach pad recovery scoop");
    eq([res.ok, res.acted, res.fallback, res.nostall, res.reason], [true, false, false, true, "speedrun-lava"], "pad scoop lava abort");
    ok(w.state._speedrunCast !== null && w.state._speedrunCast !== undefined, "state._speedrunCast must not be cleared on lava abort");
    eq([w.actBal(), w.bot._lavaRescueActive, w.budget.count], [true, true, 0], "pad scoop hygiene");
    note(w, "QA-1e");
  });
  await check("(f) pad-cooling non-lava nostall (goto-budget) must not be mislabeled as speedrun-lava (hostile)", async () => {
    const blocks = mkLakeWorld([[-1, 0, 1]]), w = mkSim({ blocks, items: mkItems({ wb: 1 }), start: [-0.5, 1, 1.5], goto: () => ({ ok: false, reason: "goto-budget", message: "speedrun goto budget spent" }) });
    const pool = lavaPool("qa-m2b56-pad2"), res = await S.executeSpeedrunCastStep(w.bot, w.state, pool, w.ctx);
    eq([w.bot._lavaRescueActive === true, w.bot.entity.isInLava === true], [false, false], "no lava hazard present");
    ok(res.reason !== "speedrun-lava", `non-lava nostall mislabeled as ${res.reason}`);
    eq(res.fallback, false, "must not fallback");
    note(w, "QA-1f");
  });
});

suite("[QA-2] clickUseItem real-eye 3D DDA, lookAim refusals, useAt ray-blocked continue, lava_bucket target guard", async (check) => {
  const cleanGeo = () => { const ref = { x: 10, y: 10, z: 10 }, target = { x: 11, y: 10, z: 10 }, aim = new Vec3(11, 10.5, 10.5); aim.rayRef = ref; aim.rayTarget = target; aim.rayItem = "lava_bucket"; const blocks = new Map([[kk(10, 10, 10), STONE]]); return { ref, target, aim, blocks }; };
  await check("(a) lookAim throw/false/{ok:false} -> look-failed, 0 activate, 0 deactivate", async () => {
    for (const [label, fn] of [["throw", () => { throw new Error("look boom"); }], ["false", async () => false], ["okfalse", async () => ({ ok: false })]]) {
      const g = cleanGeo(), w = mkSim({ blocks: g.blocks, items: mkItems({ lb: 1 }), start: [13.5, 10, 10.5] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); w.bot.look = fn;
      const res = await E.clickUseItem(w.bot, g.aim, w.ctx);
      eq([res.ok, res.reason, acts, w.ops.filter((o) => o === "activate").length, w.ops.filter((o) => o === "deactivate").length, w.item("lava_bucket").count], [false, "look-failed", 0, 0, 0, 1], label);
      note(w, `QA-2a ${label}`);
    }
  });
  await check("(b) ceiling pocket real eye (stand.x+0.2) -> ray-blocked; other-face & dist>4 refuse; useAt exits ray-blocked to clean stand", async () => {
    const pocket = { ref: { x: -2, y: 3, z: -2 }, target: { x: -1, y: 3, z: -2 }, aim: new Vec3(-1, 3.5, -1.5) }, blocksP = new Map([[kk(-2, 3, -2), STONE], [kk(-1, 2, 0), STONE]]);
    let actsP = 0; { const aim = new Vec3(pocket.aim.x, pocket.aim.y, pocket.aim.z); aim.rayRef = pocket.ref; aim.rayTarget = pocket.target; aim.rayItem = "lava_bucket"; const w = mkSim({ blocks: blocksP, items: mkItems({ lb: 1 }), start: [0.2, 0, 0.5] }); setAct(w, () => { actsP += 1; return true; }); const res = await E.clickUseItem(w.bot, aim, w.ctx); eq([res.ok, res.reason, actsP, w.ops.filter((o) => o === "deactivate").length], [false, "ray-blocked", 0, 0], "pocket click"); note(w, "QA-2b pocket"); }
    { const g = cleanGeo(), w = mkSim({ blocks: g.blocks, items: mkItems({ lb: 1 }), start: [10.5, 11, 10.5] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); const res = await E.clickUseItem(w.bot, g.aim, w.ctx); const bot = { blockAt: (p) => g.blocks.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR }; eq([res.ok, res.reason, acts, E.rayHitsRefFace(bot, new Vec3(10.5, 12.62, 10.5), g.ref, { x: 10, y: 11, z: 10 }, g.aim, 4.0, -Infinity)], [false, "ray-blocked", 0, true], "other-face"); note(w, "QA-2b otherface"); }
    { const refR = { x: -2, y: 0, z: -4 }, targetT = { x: -3, y: 0, z: -4 }, aim = new Vec3(-2, 0.5, -3.5); aim.rayRef = refR; aim.rayTarget = targetT; aim.rayItem = "lava_bucket"; const blocks = new Map([[kk(-2, 0, -4), STONE]]); const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [-3.8, 1, -0.5] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); const res = await E.clickUseItem(w.bot, aim, w.ctx); const bot = { blockAt: (p) => blocks.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR }, re = new Vec3(-3.8, 2.62, -0.5); eq([res.ok, res.reason, acts, E.rayHitsRefFace(bot, re, refR, targetT, aim, 4.0, -Infinity), E.rayHitsRefFace(bot, re, refR, targetT, aim, 4.3, -Infinity), Math.hypot(aim.x - re.x, aim.y - re.y, aim.z - re.z) > 4.0], [false, "ray-blocked", 0, false, true, true], "dist>4"); note(w, "QA-2b dist"); }
    { const ref = { x: -2, y: 0, z: -4 }, target = { x: -3, y: 0, z: -4 }, aim = new Vec3(-2, 0.5, -3.5), pCell = { x: -4, y: 1, z: -1 }, clean = { x: -5, y: 0, z: -4 }, blocks = new Map([[kk(-2, 0, -4), STONE]]); aim.rayRef = ref; aim.rayTarget = target; aim.rayItem = "lava_bucket"; const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [-3.8, 1, -0.5] }); let lookCalls = 0, posAtAct = [], lk = w.bot.lookAt; w.bot.lookAt = async (pt) => { lookCalls += 1; return lk(pt); }; setAct(w, () => { posAtAct.push(kk(Math.floor(w.bot.entity.position.x), Math.floor(w.bot.entity.position.y), Math.floor(w.bot.entity.position.z))); blocks.set(kk(target.x, target.y, target.z), OBS); return true; }); const stands = [{ cell: { ...pCell, key: kk(pCell.x, pCell.y, pCell.z) } }, { cell: { ...clean, key: kk(clean.x, clean.y, clean.z) } }], bfs = fakeBfs([[kk(pCell.x, pCell.y, pCell.z), 0, null], [kk(clean.x, clean.y, clean.z), 1, kk(pCell.x, pCell.y, pCell.z)]]); const res = await E.useAt(w.bot, mkSc(), stands, "lava_bucket", aim, w.ctx, null, bfs, {}); eq([res.ok, res.stand.key, lookCalls, w.gotoLog, w.budget.count, posAtAct, w.worldAt(target.x, target.y, target.z).name, w.actBal()], [true, kk(clean.x, clean.y, clean.z), 2, [kk(clean.x, clean.y, clean.z)], 1, [kk(clean.x, clean.y, clean.z)], "obsidian", true], "useAt continue"); note(w, "QA-2b continue"); }
  });
  await check("(c) lava_bucket target guard: air/water[1]/water[8] allowed (obsidian poured); water[0]/lava[0]/solid/null refused, bucket kept", async () => {
    for (const [label, tb, allowed, reasonWant] of [["air", AIR, true, null], ["water1", B("water", { level: 1 }), true, null], ["water8", B("water", { level: 8 }), true, null], ["water0", B("water", { level: 0 }), false, "target-blocked"], ["lava0", B("lava", { level: 0 }), false, "target-blocked"], ["cobble", B("cobblestone"), false, null], ["null", null, false, "target-blocked"]]) {
      const g = cleanGeo(), blocks = new Map(g.blocks); if (tb) blocks.set(kk(11, 10, 10), tb);
      const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [13.5, 10, 10.5] }); if (tb === null) { const ob = w.bot.blockAt; w.bot.blockAt = (p) => (Math.floor(p.x) === 11 && Math.floor(p.y) === 10 && Math.floor(p.z) === 10 ? null : ob(p)); }
      setAct(w, () => { if (allowed) { blocks.set(kk(11, 10, 10), OBS); w.item("lava_bucket").count -= 1; } return true; });
      const res = await E.clickUseItem(w.bot, g.aim, w.ctx), acts = w.ops.filter((o) => o === "activate").length, deacts = w.ops.filter((o) => o === "deactivate").length;
      if (allowed) eq([res.ok, acts, deacts, w.worldAt(11, 10, 10).name, w.actBal()], [true, 1, 1, "obsidian", true], label);
      else { eq([res.ok, acts, deacts, w.item("lava_bucket").count], [false, 0, 0, 1], label); if (reasonWant) eq(res.reason, reasonWant, `${label} reason`); }
      note(w, `QA-2c ${label}`);
    }
  });
});

suite("[QA-3] 9-point hasRayMargin pocket, water ordering, downward ledge/minY audit", async (check) => {
  const g3 = () => { const Bx = 700, By = 40, Bz = -800, cur = { x: Bx, y: By, z: Bz }, clean = { x: 699, y: 39, z: -803 }, ref = { x: Bx - 2, y: By + 3, z: Bz - 2 }, target = { x: Bx - 1, y: By + 3, z: Bz - 2 }, aim = new Vec3(Bx - 1, By + 3.5, Bz - 1.5), blocks = new Map([[kk(ref.x, ref.y, ref.z), STONE], [kk(Bx - 1, By + 2, Bz), STONE]]); return { Bx, By, Bz, cur, clean, ref, target, aim, blocks }; };
  await check("(a) ceiling pocket CUR margin 0 vs CLEAN margin 1: lava picks CLEAN (0 clicks in pocket), CUR-only refusal, water bucket puts CLEAN before CUR", async () => {
    const x = g3(), w = mkSim({ blocks: x.blocks, items: mkItems({ lb: 1 }), start: [x.Bx + 0.5, x.By, x.Bz + 0.5] });
    const bot = { entity: { position: new Vec3(x.Bx + 0.5, x.By, x.Bz + 0.5), eyeHeight: 1.62 }, getControlState: () => false, blockAt: (p) => { const a = Math.floor(p.x), b = Math.floor(p.y), c = Math.floor(p.z), bl = x.blocks.get(kk(a, b, c)) || AIR; return Object.assign(Object.create(bl), { position: new Vec3(a, b, c) }); } };
    eq([E.hasRayMargin(bot, x.cur, x.ref, x.target, x.aim), E.hasRayMargin(bot, x.clean, x.ref, x.target, x.aim)], [false, true], "margin scores");
    const face = (item) => { const f = new Vec3(x.aim.x, x.aim.y, x.aim.z); f.rayRef = x.ref; f.rayTarget = x.target; f.rayItem = item; return f; };
    const bfs = fakeBfs([[kk(x.cur.x, x.cur.y, x.cur.z), 0, null], [kk(x.clean.x, x.clean.y, x.clean.z), 1, kk(x.cur.x, x.cur.y, x.cur.z)]]);
    const lc = E.standCells(bot, bfs, { standBans: {} }, [x.target], face("lava_bucket"), { rayIgnore: kk(x.ref.x, x.ref.y, x.ref.z), faceNormal: new Vec3(1, 0, 0) }), wc = E.standCells(bot, bfs, { standBans: {} }, [x.target], face("water_bucket"), { rayIgnore: kk(x.ref.x, x.ref.y, x.ref.z), faceNormal: new Vec3(1, 0, 0) });
    eq([lc.map((s) => [s.cell.key, s.margin]), wc.map((s) => [s.cell.key, s.margin, s.current])], [[[kk(x.clean.x, x.clean.y, x.clean.z), 1]], [[kk(x.clean.x, x.clean.y, x.clean.z), 1, false], [kk(x.cur.x, x.cur.y, x.cur.z), 0, true]]], "standCells order/filter");
    note(w, "QA-3a scores");
    { const w1 = mkSim({ blocks: x.blocks, items: mkItems({ lb: 1 }), start: [x.Bx + 0.5, x.By, x.Bz + 0.5] }); let acts = 0; setAct(w1, () => { acts += 1; return true; }); const res = await E.useAt(w1.bot, mkSc(), [{ cell: { ...x.cur, key: kk(x.cur.x, x.cur.y, x.cur.z) } }], "lava_bucket", face("lava_bucket"), w1.ctx, null, bfs, {}); eq([res.ok, res.reason, acts, w1.ops.filter((o) => o === "activate").length, w1.gotoLog.length], [false, "ray-blocked", 0, 0, 0], "CUR-only lava refusal"); note(w1, "QA-3a cur-only"); }
    for (const [item, items] of [["lava_bucket", mkItems({ lb: 1 })], ["water_bucket", mkItems({ wb: 1 })]]) {
      const w2 = mkSim({ blocks: new Map(x.blocks), items, start: [x.Bx + 0.5, x.By, x.Bz + 0.5] }), pos = []; setAct(w2, () => { pos.push(kk(Math.floor(w2.bot.entity.position.x), Math.floor(w2.bot.entity.position.y), Math.floor(w2.bot.entity.position.z))); if (item === "lava_bucket") w2.blocks.set(kk(x.target.x, x.target.y, x.target.z), OBS); return true; });
      const res = await E.useAt(w2.bot, mkSc(), [{ cell: { ...x.cur, key: kk(x.cur.x, x.cur.y, x.cur.z) } }, { cell: { ...x.clean, key: kk(x.clean.x, x.clean.y, x.clean.z) } }], item, face(item), w2.ctx, null, bfs, {});
      eq([res.ok, res.stand.key, w2.gotoLog, w2.budget.count, pos, w2.actBal()], [true, kk(x.clean.x, x.clean.y, x.clean.z), [kk(x.clean.x, x.clean.y, x.clean.z)], 1, [kk(x.clean.x, x.clean.y, x.clean.z)], true], `${item} CLEAN first`);
      if (item === "lava_bucket") eq(w2.worldAt(x.target.x, x.target.y, x.target.z).name, "obsidian", "obsidian poured");
      note(w2, `QA-3a ${item}`);
    }
  });
  await check("(b) downward pour: real click refuses obstacle at y=stand.y-1; clean alternative pours to target only; minY slack cannot pass real-eye; literal y65->y62 unreachable", async () => {
    const ref = { x: 0, y: 62, z: 0 }, target = { x: 1, y: 62, z: 0 }, aim = new Vec3(1, 62.5, 0.5), blocked = { x: 2, y: 64, z: 0 }, clean = { x: 1, y: 63, z: -3 }, obs = { x: 1, y: 63, z: 0 }, blocks = new Map([[kk(0, 62, 0), STONE], [kk(obs.x, obs.y, obs.z), STONE]]);
    aim.rayRef = ref; aim.rayTarget = target; aim.rayItem = "lava_bucket";
    const impBot = { blockAt: (p) => blocks.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR }, openBot = { blockAt: (p) => (kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) === kk(0, 62, 0) ? STONE : AIR) };
    eq([E.hasRayMargin(impBot, blocked, ref, target, aim), E.rayHitsRefFace(openBot, new Vec3(2.5, 65.62, 0.5), ref, target, aim, 4.0, -Infinity)], [false, true], "blocked stand margin/clear");
    { const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [2.5, 64, 0.5] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); const res = await E.clickUseItem(w.bot, aim, w.ctx); eq([res.ok, res.reason, acts, w.ops.filter((o) => o === "deactivate").length], [false, "ray-blocked", 0, 0], "blocked real click"); note(w, "QA-3b blocked"); }
    { const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [2.5, 64, 0.5] }), pos = []; setAct(w, () => { pos.push(kk(Math.floor(w.bot.entity.position.x), Math.floor(w.bot.entity.position.y), Math.floor(w.bot.entity.position.z))); blocks.set(kk(target.x, target.y, target.z), OBS); return true; }); const stands = [{ cell: { ...blocked, key: kk(blocked.x, blocked.y, blocked.z) } }, { cell: { ...clean, key: kk(clean.x, clean.y, clean.z) } }], bfs = fakeBfs([[kk(blocked.x, blocked.y, blocked.z), 0, null], [kk(clean.x, clean.y, clean.z), 1, kk(blocked.x, blocked.y, blocked.z)]]); const res = await E.useAt(w.bot, mkSc(), stands, "lava_bucket", aim, w.ctx, null, bfs, {}); eq([res.ok, res.stand.key, w.gotoLog, w.budget.count, pos, w.worldAt(target.x, target.y, target.z).name, w.worldAt(obs.x, obs.y, obs.z).name, w.actBal()], [true, kk(clean.x, clean.y, clean.z), [kk(clean.x, clean.y, clean.z)], 1, [kk(clean.x, clean.y, clean.z)], "obsidian", "stone", true], "clean alternative safe"); note(w, "QA-3b clean"); }
    { const ref2 = { x: -2, y: 62, z: -2 }, target2 = { x: -2, y: 63, z: -2 }, aim2 = new Vec3(-1.5, 63, -1.5), stS = { x: 0, y: 64, z: 0 }, obs2 = { x: -1, y: 63, z: -2 }, b2 = new Map([[kk(-2, 62, -2), STONE], [kk(obs2.x, obs2.y, obs2.z), STONE]]), bOpen = new Map([[kk(-2, 62, -2), STONE]]), ib = { blockAt: (p) => b2.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR }, ob = { blockAt: (p) => bOpen.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR }, offEye = new Vec3(0.5, 65.62, 0.22);
      eq([E.hasRayMargin(ib, stS, ref2, target2, aim2), E.rayHitsRefFace(ib, offEye, ref2, target2, aim2, 4.3, -Infinity), E.rayHitsRefFace(ob, offEye, ref2, target2, aim2, 4.3, -Infinity)], [true, false, true], "minY slack evidence"); aim2.rayRef = ref2; aim2.rayTarget = target2; aim2.rayItem = "lava_bucket";
      { const w = mkSim({ blocks: b2, items: mkItems({ lb: 1 }), start: [0.5, 64, 0.22] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); const res = await E.clickUseItem(w.bot, aim2, w.ctx); eq([res.ok, res.reason, acts], [false, "ray-blocked", 0], "offset real-eye refuses despite margin"); note(w, "QA-3b minY off"); }
      { const w = mkSim({ blocks: b2, items: mkItems({ lb: 1 }), start: [0.5, 64, 0.5] }); setAct(w, () => { b2.set(kk(target2.x, target2.y, target2.z), OBS); return true; }); const res = await E.clickUseItem(w.bot, aim2, w.ctx); eq([res.ok, b2.get(kk(target2.x, target2.y, target2.z)).name, b2.get(kk(obs2.x, obs2.y, obs2.z)).name, w.actBal()], [true, "obsidian", "stone", true], "center eye safe pour"); note(w, "QA-3b minY center"); }
    }
    { const r65 = { x: 0, y: 62, z: 0 }, t65 = { x: 1, y: 62, z: 0 }, a65 = new Vec3(1, 62.5, 0.5); a65.rayRef = r65; a65.rayTarget = t65; a65.rayItem = "lava_bucket"; const b65 = { blockAt: (p) => (kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) === kk(0, 62, 0) ? STONE : AIR) }, w = mkSim({ blocks: new Map([[kk(0, 62, 0), STONE]]), items: mkItems({ lb: 1 }), start: [0.5, 65, 0.5] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); eq(E.hasRayMargin(b65, { x: 0, y: 65, z: 0 }, r65, t65, a65), false, "y65->y62 out of reach margin"); const res = await E.clickUseItem(w.bot, a65, w.ctx); eq([res.ok, res.reason, acts], [false, "ray-blocked", 0], "y65->y62 click refused"); note(w, "QA-3b literal65"); }
  });
});

suite("[QA-4] negative controls by in-memory mutation for all 3 branches (no disk writes)", async (check) => {
  await check("(a) disable entry isLavaHazardNow abort -> QA-1a entry scenario breaks (no speedrun-lava)", async () => {
    const A = 'message: "speedrun-cast: no state or position" };\n  if (isLavaHazardNow(bot)) return lavaAbort();', M = await loadMod("neg-a", (s) => rep(s, A, 'message: "speedrun-cast: no state or position" };\n  if (false) return lavaAbort();'));
    const run = async (mod) => { const w = mkSim({ blocks: new Map(), items: mkItems({ wb: 1 }), start: [312.5, 24, -472.5] }), sc = mkSc({ poolKey: "qa-neg-a", stalls: 2, waypointSteps: 5 }); w.bot.entity.isInLava = true; w.state._speedrunCast = sc; const res = await mod.executeSpeedrunCastStep(w.bot, w.state, { key: sc.poolKey, pos: { x: 312.5, y: 24, z: -472.5 }, sources: [] }, w.ctx); note(w, mod === S ? "QA-4a base" : "QA-4a mut"); return res; };
    eq((await run(S)).reason, "speedrun-lava", "baseline aborts"); ok((await run(M)).reason !== "speedrun-lava", "mutant must lose speedrun-lava abort");
  });
  await check("(b) disable real-eye rayHitsRefFace and separately swallow lookErr -> pocket/ceiling and look-throw scenarios break", async () => {
    const rayA = 'if (!rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH)) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };', M1 = await loadMod("neg-b1", (s) => rep(EXPOSE(s), rayA, 'if (false) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };'));
    const lookA = 'if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };', M2 = await loadMod("neg-b2", (s) => rep(EXPOSE(s), lookA, 'if (false) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };'));
    const pocketRun = async (mod) => { const ref = { x: -2, y: 3, z: -2 }, target = { x: -1, y: 3, z: -2 }, aim = new Vec3(-1, 3.5, -1.5), blocks = new Map([[kk(-2, 3, -2), STONE], [kk(-1, 2, 0), STONE]]); aim.rayRef = ref; aim.rayTarget = target; aim.rayItem = "lava_bucket"; const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [0.2, 0, 0.5] }); let acts = 0; setAct(w, () => { acts += 1; blocks.set(kk(target.x, target.y, target.z), OBS); return true; }); const res = await mod.clickUseItem(w.bot, aim, w.ctx); note(w, mod === E ? "QA-4b1 base" : "QA-4b1 mut"); return { res, acts }; };
    const pB = await pocketRun(E); eq([pB.res.reason, pB.acts], ["ray-blocked", 0], "baseline real-eye refusal");
    const pM = await pocketRun(M1); eq(pM.acts, 1, "mutant must activate when real-eye check disabled");
    const lookRun = async (mod) => { const ref = { x: 10, y: 10, z: 10 }, target = { x: 11, y: 10, z: 10 }, aim = new Vec3(11, 10.5, 10.5), blocks = new Map([[kk(10, 10, 10), STONE]]); aim.rayRef = ref; aim.rayTarget = target; aim.rayItem = "lava_bucket"; const w = mkSim({ blocks, items: mkItems({ lb: 1 }), start: [13.5, 10, 10.5] }); let acts = 0; setAct(w, () => { acts += 1; return true; }); w.bot.look = () => { throw new Error("look boom"); }; const res = await mod.clickUseItem(w.bot, aim, w.ctx); note(w, mod === E ? "QA-4b2 base" : "QA-4b2 mut"); return { res, acts }; };
    const lB = await lookRun(E); eq([lB.res.reason, lB.acts], ["look-failed", 0], "baseline look refusal");
    const lM = await lookRun(M2); eq(lM.acts, 1, "mutant must activate when lookErr ignored");
  });
  await check("(c) force hasRayMargin true and separately drop water[0] prohibition -> CUR pocket gets used / water source overwritten", async () => {
    const M1 = await loadMod("neg-c1", (s) => rep(EXPOSE(s), "function hasRayMargin(bot, stand, ref, target, aimPt) {", "function hasRayMargin(bot, stand, ref, target, aimPt) { return true;")), M2 = await loadMod("neg-c2", (s) => rep(EXPOSE(s), "((LAVA_RE.test(tn) || WATER_RE.test(tn)) && tl === 0)", "false"));
    const Bx = 700, By = 40, Bz = -800, cur = { x: Bx, y: By, z: Bz }, ref = { x: Bx - 2, y: By + 3, z: Bz - 2 }, target = { x: Bx - 1, y: By + 3, z: Bz - 2 }, blocks = new Map([[kk(ref.x, ref.y, ref.z), STONE], [kk(Bx - 1, By + 2, Bz), STONE]]);
    const curRun = async (mod) => { const b2 = new Map(blocks), aim = new Vec3(Bx - 1, By + 3.5, Bz - 1.5); aim.rayRef = ref; aim.rayTarget = target; aim.rayItem = "lava_bucket"; const w = mkSim({ blocks: b2, items: mkItems({ lb: 1 }), start: [Bx + 0.5, By, Bz + 0.5] }); let acts = 0; setAct(w, () => { acts += 1; b2.set(kk(target.x, target.y, target.z), OBS); return true; }); const bfs = fakeBfs([[kk(cur.x, cur.y, cur.z), 0, null]]), res = await mod.useAt(w.bot, mkSc(), [{ cell: { ...cur, key: kk(cur.x, cur.y, cur.z) } }], "lava_bucket", aim, w.ctx, null, bfs, {}); note(w, mod === E ? "QA-4c1 base" : "QA-4c1 mut"); return { res, acts, obs: b2.get(kk(target.x, target.y, target.z))?.name }; };
    const cB = await curRun(E); eq([cB.res.ok, cB.acts], [false, 0], "baseline rejects CUR pocket");
    const cM = await curRun(M1); eq([cM.acts, cM.obs], [1, "obsidian"], "mutant pours from CUR pocket when hasRayMargin forced true");
    const waterRun = async (mod) => { const b2 = new Map([[kk(10, 10, 10), STONE], [kk(11, 10, 10), B("water", { level: 0 })]]), aim = new Vec3(11, 10.5, 10.5); aim.rayRef = { x: 10, y: 10, z: 10 }; aim.rayTarget = { x: 11, y: 10, z: 10 }; aim.rayItem = "lava_bucket"; const w = mkSim({ blocks: b2, items: mkItems({ lb: 1 }), start: [13.5, 10, 10.5] }); let acts = 0; setAct(w, () => { acts += 1; b2.set(kk(11, 10, 10), OBS); return true; }); const res = await mod.clickUseItem(w.bot, aim, w.ctx); note(w, mod === E ? "QA-4c2 base" : "QA-4c2 mut"); return { res, acts, cell: b2.get(kk(11, 10, 10))?.name }; };
    const wB = await waterRun(E); eq([wB.res.reason, wB.acts], ["target-blocked", 0], "baseline refuses water[0]");
    const wM = await waterRun(M2); eq([wM.acts, wM.cell], [1, "obsidian"], "mutant overwrites water source");
  });
});

suite("[QA-5] immutable git audit 5b4d29b..520bd3a, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "5b4d29b", author = "520bd3a";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +62/-32 (net +30<=48, 706<=724), 18 exports, MOLD & m2b45..55 anchors, 0 diff protected/frozen, no seed coords/4.2/sneak", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["62", "32", cast]]);
    ok(62 - 32 === 30 && 62 - 32 <= 48, "net budget");
    const src = git("show", `${author}:${cast}`), baseSrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 724], [706, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18);
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(baseSrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN not frozen");
    for (const tok of [
      "const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "(Number(sc.padAttempts) || 0) < 2", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "rayHitsTopFace(bot, eye, border, border.face)", "out.truncated = head < queue.length;", "const pts =", "slice(0, 3)", "if (onUpd && offName)", "for (const t of timers) clearTimeout(t); timers.clear();", "maxMs = 1200, stepMs = 120", "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", "const useAt = (b, s, st, it, aim, c, ra) => _useAt(b, s, st, it, aim, c, ra, bfs)", 'if (res.reason !== "speedrun-budget" && res.reason !== "speedrun-waypoint") sc.waypointSteps = 0;', 'if ((sc?.waypointSteps || 0) >= 24) return ban("speedrun-waypoint", "speedrun-cast: waypoint cap reached");', "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"', "phase0SealCell",
      'const lavaAbort = () => ({ ok: true, acted: false, fallback: false, nostall: true, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" });', "function isLavaHazardNow(bot) {", "function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {", "function hasRayMargin(bot, stand, ref, target, aimPt) {", 'if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };', 'if (!rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH)) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };', 'if (held === "lava_bucket") {', "const list = rRef && rTgt && rItem === \"lava_bucket\" ? out.filter((s) => s.margin === 1) : out;", 'if (reach.reason === "speedrun-lava") return reach;', 'if (act.reason === "speedrun-lava") return act; if (act.reason === "ray-blocked") continue;',
    ]) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 70)}`);
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [62, 32]);
    for (const tok of ["lavaAbort", "isLavaHazardNow", "rayHitsRefFace", "hasRayMargin", "look-failed", "ray-blocked", "target-blocked", "s.margin === 1", "speedrun-lava"]) ok(added.join("\n").includes(tok), `added missing ${tok}`);
    for (const tok of ["try { await bot.activateItem(); await pause(ctx, 120); return { ok: true }; }", "async function useAt(bot, sc, stands, item, aim, ctx, runAction, bfs) {", 'if (reach.budget) return { acted: false, nostall: true, reason: reach.reason || "speedrun-budget", message: reach.message };', "const act = await clickUseItem(bot, aim, ctx);", "const placed = await placeScaffold(bot, cell, opt.ref, opt.dir, opt.face);", "const dig = await digSolidSafe(bot, cell);", "const sources = lavaSourcesOf(bot, pool).filter((s) => !site.blockedKeys.has(s.key));"]) ok(removed.join("\n").includes(tok), `removed missing ${tok}`);
    for (const bad of ["106,62,187", "106,63,187", "106,64,187", "109,65,189", "108,65,189", "108,65,190", "105,61,190", "107,65,190", "4.2", "sneak = true", 'setControlState("sneak", true)']) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added.join("\n"), /\b(?:103|105|106|107|108|109|110),6[0-5],18[6-9]\b/); eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    ok(ledger.length >= 20, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, 0, [0, 0], 0, true, 0], e.label);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"520bd3a"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
