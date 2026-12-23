// m2b51-qa independent adversarial suite for pinned author range 45c5744..ada5a85 (TEMP_SAME_FAMILY_QA)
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
const ledger = [], noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron], [true, true, 0, [0, 0]]); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const DIRS = { cast: new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url), portal: new URL("../src/stages/overworld/portal.js", import.meta.url), equip: new URL("../src/stages/nether/equipment.js", import.meta.url), exp: new URL("../src/stages/nether/expedition.js", import.meta.url) };
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadMod(base, tag, transform = (s) => s, tail = "") {
  const url = new URL(base.href + `?qa-m2b51-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: `${transform(String(mod.source))}${tail}` }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const S = await import(DIRS.cast), E = await import(DIRS.equip);
const SI = await loadMod(DIRS.cast, "int", (s) => s, "\nexport { standCells, scoopLavaStep, buildStageStep, prepStageStep };");
const EI = await loadMod(DIRS.equip, "int", (s) => s, "\nexport { waterSupplyCandidates };");
const P = await loadMod(DIRS.portal, "int", (s) => s, "\nexport { runLavaMold };");
const { createOverworldPortalStage } = await import(DIRS.portal.href);
const { createNetherExpeditionStage } = await import(DIRS.exp.href);
const Exp = await import(DIRS.exp);

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|nether_portal|short_grass|tall_grass)$/.test(name) ? "empty" : "block"), waterlogged: !!o.wl, skyLight: o.sky ?? 15, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), GRASS = B("grass_block"), OBS = B("obsidian"), COBBLE = B("cobblestone"), LAVA = B("lava"), WATER = B("water"), FLOW = (l) => B("water", { level: l }), NETHER = B("nether_portal", { bb: "empty" });
const withPos = (b, x, y, z) => Object.assign(Object.create(b), { position: v(x, y, z) });

const SITE = { ox: 40, oy: 52, oz: -30, ux: 1, uz: 0, wx: 0, wz: 1 }, PL = S.SPEEDRUN_MOLD_PLAN;
const cell = (uv, s = SITE) => ({ x: s.ox + uv[0] * s.ux + uv[2] * s.wx, y: s.oy + uv[1], z: s.oz + uv[0] * s.uz + uv[2] * s.wz });
const keysOf = (arr) => new Set(arr.map((uv) => { const c = cell(uv); return kk(c.x, c.y, c.z); }));
const FR = keysOf(PL.frame), IN = keysOf(PL.interior), MO = keysOf(PL.mold), LI = keysOf(PL.lip);
const PW = [cell(PL.phases[0].water), cell(PL.phases[1].water)], PWK = new Set(PW.map((c) => kk(c.x, c.y, c.z)));
const BOTW = new Set([[1, 1, 0], [2, 1, 0]].map((uv) => { const c = cell(uv); return kk(c.x, c.y, c.z); }));
const PLAT = new Set(); for (let u = 0; u <= 3; u += 1) for (const w of [1, 2]) PLAT.add(kk(SITE.ox + u, SITE.oy, SITE.oz + w));
const LAVAS = []; for (let u = 4; u <= 6; u += 1) for (const w of [0, 1, 2, 3, 4]) LAVAS.push({ x: SITE.ox + u, y: SITE.oy, z: SITE.oz + w, key: kk(SITE.ox + u, SITE.oy, SITE.oz + w) });
function baseBlocks({ roof = false, frameObs = false, lava = true, water0 = false } = {}) {
  const m = new Map();
  for (const k of PLAT) m.set(k, GRASS);
  for (let u = 0; u <= 3; u += 1) { const c = cell([u, 0, 3]); m.set(kk(c.x, c.y, c.z), GRASS); }
  for (const [u, vv] of [[0, 1], [1, 1], [1, 2], [2, 1], [2, 2], [2, 3], [3, 1], [3, 2], [3, 3], [3, 4]]) { const c = cell([u, vv, 3]); m.set(kk(c.x, c.y, c.z), STONE); }
  for (const u of [1, 2, 3]) { const c = cell([u, 4, 2]); m.set(kk(c.x, c.y, c.z), STONE); }
  for (const k of MO) m.set(k, STONE);
  for (const k of LI) m.set(k, STONE);
  if (frameObs) for (const k of FR) m.set(k, OBS);
  if (lava) { for (const s of LAVAS) m.set(s.key, LAVA); if (roof) for (const s of LAVAS) { const c = cell([s.x - SITE.ox, 2, s.z - SITE.oz]); m.set(kk(c.x, c.y, c.z), STONE); } }
  if (water0) { const c = cell(PL.phases[0].water); m.set(kk(c.x, c.y, c.z), WATER); for (const k of BOTW) m.set(k, FLOW(1)); }
  return m;
}
const siteObj = (extra = {}) => ({ ox: SITE.ox, oy: SITE.oy, oz: SITE.oz, ux: SITE.ux, uz: SITE.uz, wx: SITE.wx, wz: SITE.wz, key: `${SITE.ox},${SITE.oy},${SITE.oz},x`, lakeY: SITE.oy, axis: "x", needed: 10, blockedKeys: new Set([...FR, ...IN, ...MO]), ...extra });
const mkItems = ({ wb = 1, bucket = 1, fs = 1, cobble = 0, lavaBucket = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bucket }, { name: "lava_bucket", count: lavaBucket }, { name: "flint_and_steel", count: fs }, { name: "cobblestone", count: cobble }];

function mkSim({ blocks, items, start, state = {}, pool }) {
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter();
  const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  const events = [], gotoLog = [], wet = [], logs = [], ops = [], sneakTrue = [];
  const item = (n) => items.find((i) => i.name === n && i.count > 0);
  const addItem = (n) => { let it = items.find((i) => i.name === n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += 1; return it; };
  const takeItem = (n) => { const it = item(n); if (!it) return false; it.count -= 1; return true; };
  Object.assign(bot, {
    registry: { blocksByName: {} }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 }, health: 20, food: 20,
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true, effects: {} },
    inventory: { items: () => items, slots: [] }, heldItem: items.find((i) => i.name === "iron_pickaxe") || null,
    findBlocks: () => [], findBlock: () => null, clearControlStates: () => {}, pathfinder: { movements: { canDig: true }, setGoal() {} },
    _sneak: false, _toolLock: false, usingItem: false, offhand: { name: "shield", count: 1 },
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(worldAt(x, y, z), x, y, z); },
    lookAt: async (pt) => { bot._aim = pt; },
    equip: async (it) => { bot.heldItem = it; return true; },
  });
  const held = () => bot.heldItem?.name, near = (q) => Math.abs(q - Math.round(q)) < 1e-6;
  function targetFromAim() {
    const aim = bot._aim; if (!aim) throw new Error("no aim");
    const fx = Math.floor(aim.x), fy = Math.floor(aim.y), fz = Math.floor(aim.z);
    const solid = (b) => b.boundingBox === "block", open = (b) => b.boundingBox === "empty" && b.name !== "obsidian" && b.name !== "nether_portal";
    const tryAxis = (ax, p) => { const c1 = { x: fx, y: fy, z: fz }, c2 = { x: fx, y: fy, z: fz }; if (ax === "x") { c1.x = p; c2.x = p - 1; } else if (ax === "y") { c1.y = p; c2.y = p + 1; } else { c1.z = p; c2.z = p - 1; } const b1 = worldAt(c1.x, c1.y, c1.z), b2 = worldAt(c2.x, c2.y, c2.z); if (solid(b1) && open(b2)) return c2; if (solid(b2) && open(b1)) return c1; return null; };
    for (const [ax, q] of [["x", aim.x], ["y", aim.y], ["z", aim.z]]) if (near(q)) { const r = tryAxis(ax, Math.round(q)); if (r) return r; }
    return { x: fx, y: fy, z: fz };
  }
  const wetBottom = () => { for (const k of BOTW) { const b = worldAt(...k.split(",").map(Number)); if (b.boundingBox !== "block" && b.name !== "obsidian") blocks.set(k, FLOW(1)); } };
  const dryBottom = () => { for (const k of BOTW) { const b = worldAt(...k.split(",").map(Number)); if (b.name === "water") blocks.set(k, AIR); } };
  bot.activateItem = async () => {
    const h = held(), t = targetFromAim(), k = kk(t.x, t.y, t.z), cur = worldAt(t.x, t.y, t.z); ops.push("act");
    if (h === "water_bucket") { blocks.set(k, WATER); wetBottom(); takeItem("water_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "water_place", cell: k }); }
    else if (h === "bucket") {
      if (cur.name === "water") { blocks.set(k, AIR); if (PWK.has(k)) dryBottom(); takeItem("bucket"); bot.heldItem = addItem("water_bucket"); events.push({ type: "water_scoop", cell: k }); }
      else if (cur.name === "lava") { blocks.set(k, AIR); takeItem("bucket"); bot.heldItem = addItem("lava_bucket"); events.push({ type: "lava_scoop", cell: k }); }
      else throw new Error(`bucket at ${cur.name} ${k}`);
    } else if (h === "lava_bucket") {
      const wet = [...PWK].some((pk) => worldAt(...pk.split(",").map(Number)).name === "water");
      blocks.set(k, wet ? OBS : LAVA); takeItem("lava_bucket"); bot.heldItem = addItem("bucket"); events.push({ type: "lava_place", cell: k, res: wet ? "obsidian" : "lava" });
    } else if (h === "flint_and_steel") { for (const c of IN) blocks.set(c, NETHER); events.push({ type: "ignite", cell: k }); }
    else throw new Error(`unexpected activate ${h}`);
    return true;
  };
  bot.deactivateItem = () => { ops.push("deact"); bot.usingItem = false; };
  bot.placeBlock = async (ref, face) => { const p = ref.position.offset(face.x, face.y, face.z), x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); blocks.set(kk(x, y, z), COBBLE); events.push({ type: "place", cell: kk(x, y, z) }); return true; };
  bot.dig = async (b) => { const x = Math.floor(b.position.x), y = Math.floor(b.position.y), z = Math.floor(b.position.z), k = kk(x, y, z); events.push({ type: "dig", cell: k, tool: held(), lock: !!bot._toolLock }); if (bot.heldItem?.used !== undefined) { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; } blocks.set(k, AIR); return true; };
  const budget = { count: 0, used: 0, max: 2 };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: "unexpected " + cmd.type };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, state, ctx, pool, budget, blocks, events, gotoLog, wet, logs, ops, sneakTrue, worldAt, item: (n) => items.find((i) => i.name === n), listeners: () => bot.listenerCount("blockUpdate") };
}

const skey = (uv) => { const c = cell(uv); return kk(c.x, c.y, c.z); };
const labelOf = new Map(PL.frame.map((uv) => [skey(uv), uv.join(",")]));
async function runCycle(mod, { maxTicks = 90 } = {}) {
  const sc = mkSim({ blocks: baseBlocks({ water0: true }), items: mkItems({ wb: 1, bucket: 1, fs: 1, cobble: 0 }), start: [SITE.ox + 1.5, SITE.oy + 1, SITE.oz + 2.5], pool: { key: "qa-cycle", pos: { x: SITE.ox + 1.5, y: SITE.oy - 1, z: SITE.oz - 1.5 }, sources: LAVAS } });
  sc.state._speedrunCast = { poolKey: "qa-cycle", site: siteObj({ needed: 10 }), siteKey: siteObj().key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] };
  let res = null, lit = false, maxBudget = 0; const tickBudgets = [];
  for (let i = 0; i < maxTicks; i += 1) {
    sc.budget.count = 0; sc.budget.used = 0;
    res = await mod.executeSpeedrunCastStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(String(s)));
    tickBudgets.push(sc.budget.count); maxBudget = Math.max(maxBudget, sc.budget.count);
    eq([sc.budget.count <= 2, sc.bot._toolLock, sc.listeners()], [true, false, 0], `tick ${i} invariants`);
    if (res?.lit || res?.done) { lit = true; break; }
    if (res?.fallback) break;
  }
  const order = sc.events.filter((e) => e.type === "lava_place").map((e) => [labelOf.get(e.cell) || e.cell, e.res]);
  const water = sc.events.filter((e) => e.type.startsWith("water")).map((e) => [e.type, e.cell]);
  return { sc, res, lit, order, water, maxBudget, tickBudgets };
}

suite("[QA-1] active cast guard in planner/supply + phase-water matrix", async (check) => {
  const snap = ({ wb = 0, bucket = 1 } = {}) => ({ dimension: "minecraft:overworld", hp: 20, armor: { points: 11, shieldOffhand: true, slots: { head: null, torso: { name: "iron_chestplate" }, legs: { name: "iron_leggings" }, feet: null } }, inventory: { foodPoints: 16, exact: { bucket, water_bucket: wb, cobblestone: 64, oak_log: 1, stick: 4, crafting_table: 1, flint_and_steel: 1, iron_pickaxe: 1, stone_pickaxe: 1, shield: 1 }, items: [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0 }, { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0 }, { name: "oak_log", count: 1 }, { name: "stick", count: 4 }, { name: "crafting_table", count: 1 }, { name: "cobblestone", count: 64 }, { name: "bucket", count: bucket }, { name: "water_bucket", count: wb }, { name: "flint_and_steel", count: 1 }, { name: "shield", count: 1 }] } });
  const active = { _speedrunCast: { site: { ox: -40, oy: 61, oz: -55, ux: 1, uz: 0, wx: 0, wz: 1 } } };
  await check("(a) active site + wb=0/bucket=1: supply ready, food bypass, portal canRun, expedition does not preempt", () => {
    const d = E.portalSupplyDeficits(null, snap({ wb: 0, bucket: 1 }), { onSurface: true, state: active });
    eq([d.ready, d.missing.includes("water_bucket")], [true, false]);
    const fsnap = { hp: 20, inventory: { foodPoints: 10, items: [{ name: "cobblestone", count: 64 }] } };
    eq([E.portalFoodSoftBypass({ health: 20, food: 14 }, fsnap, active), E.portalFoodSoftBypass({ health: 20, food: 14 }, fsnap, {}), E.portalFoodSoftBypass({ health: 20, food: 14 }, fsnap, { _speedrunCast: { padAttempts: 1, site: null } })], [true, false, false]);
    const ctx = { snapshot: snap({ wb: 0, bucket: 1 }), state: active };
    eq([createOverworldPortalStage().canRun(ctx), createNetherExpeditionStage().canRun(ctx)], [true, false]);
    eq(Exp.createNetherExpeditionStage().estimate(snap({ wb: 0, bucket: 1 }), ctx).goal, "enter_nether");
  });
  await check("(b) wb=0/bucket=0 still requires water_bucket; pre-site site:null requires it; 2-arg call is backward compatible", () => {
    eq([E.activeSpeedrunCast(null), E.activeSpeedrunCast({}), E.activeSpeedrunCast({ _speedrunCast: { padAttempts: 1, site: null } }), E.activeSpeedrunCast(active)], [false, false, false, true]);
    const d0 = E.portalSupplyDeficits(null, snap({ wb: 0, bucket: 0 }), { onSurface: true, state: active });
    eq([d0.ready, d0.missing.includes("water_bucket")], [false, true]);
    const pre = E.portalSupplyDeficits(null, snap({ wb: 0, bucket: 1 }), { onSurface: true, state: { _speedrunCast: { padAttempts: 1, site: null } } });
    eq([pre.ready, pre.missing.includes("water_bucket")], [false, true]);
    const legacy = E.portalSupplyDeficits(null, snap({ wb: 0, bucket: 1 }), { onSurface: true });
    eq([legacy.ready, legacy.missing.includes("water_bucket")], [false, true]);
    const full = E.portalSupplyDeficits(null, snap({ wb: 1, bucket: 1 }), { onSurface: true });
    eq([full.ready, full.missing], [true, []]);
  });
  await check("(c) speedrunPhaseWaterKeys matrix (both axes, 4 signs, negative coords) + waterSupplyCandidates protection", () => {
    const keyFor = (s, [u, vv, w]) => `${s.ox + u * s.ux + w * s.wx},${s.oy + vv},${s.oz + u * s.uz + w * s.wz}`;
    const ORIENTS = [{ ux: 1, uz: 0, wx: 0, wz: 1 }, { ux: 0, uz: 1, wx: -1, wz: 0 }, { ux: -1, uz: 0, wx: 0, wz: -1 }, { ux: 0, uz: -1, wx: 1, wz: 0 }];
    const SIGNS = []; for (const ux of [-1, 1]) for (const wz of [-1, 1]) { SIGNS.push({ ux, uz: 0, wx: 0, wz }); SIGNS.push({ ux: 0, uz: 1, wx: wz, wz: 0 }); }
    for (const o of [...ORIENTS, ...SIGNS]) {
      const s = { ox: -40, oy: 61, oz: -55, ...o }, keys = E.speedrunPhaseWaterKeys({ _speedrunCast: { site: s } });
      const exp = [keyFor(s, [1, 4, -1]), keyFor(s, [2, 4, -1])].sort();
      eq([...keys].sort(), exp); eq(keys.size, 2);
    }
    eq([E.speedrunPhaseWaterKeys({}).size, E.speedrunPhaseWaterKeys({ _speedrunCast: { site: null } }).size], [0, 0]);
    const s = { ox: -40, oy: 61, oz: -55, ux: 1, uz: 0, wx: 0, wz: 1 }, p0 = keyFor(s, [1, 4, -1]).split(",").map(Number), p1 = keyFor(s, [2, 4, -1]).split(",").map(Number), far = [p0[0] + 20, p0[1], p0[2]];
    const bot = { entity: { position: v(p0[0] - 3, p0[1], p0[2] + 0.5) }, findBlocks: () => [{ position: { x: p0[0], y: p0[1], z: p0[2] } }, { position: { x: p1[0], y: p1[1], z: p1[2] } }, { position: { x: far[0], y: far[1], z: far[2] } }] };
    const st = { _speedrunCast: { site: s } };
    const got = EI.waterSupplyCandidates(bot, 64, {}, st);
    eq(got.map((p) => kk(p.x, p.y, p.z)), [kk(...far)]);
    st._speedrunCast = null;
    const got2 = EI.waterSupplyCandidates(bot, 64, {}, st);
    eq([got2.length, kk(got2[0].x, got2[0].y, got2[0].z), kk(got2[1].x, got2[1].y, got2[1].z)], [3, kk(...p0), kk(...p1)]);
  });
});

suite("[QA-2] resume with pool===null: covered lava, clean+light at 0 lava, water recovery dead-end, fast fallback", async (check) => {
  await check("(a) pool===null + covered live lava: runLavaMold enters speedrun resume, scoops and pours obsidian, no seek-lava-pool", async () => {
    const blocks = baseBlocks({ roof: true, water0: true });
    ok(LAVAS.every((s) => blocks.get(kk(s.x, s.y + 2, s.z))?.name === "stone"), "covered lava roof missing (0 open-sky sources)");
    const sc = mkSim({ blocks, items: mkItems({ wb: 0, bucket: 1, fs: 1, cobble: 0 }), start: [SITE.ox + 0.5, SITE.oy + 1, SITE.oz + 2.5], pool: null });
    sc.state._speedrunCast = { poolKey: "qa-resume-a", site: siteObj({ needed: 10 }), siteKey: siteObj().key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] };
    sc.ctx.castPortalLavaMold = async () => ({ ok: true, message: "qa-injected" });
    const res = await P.runLavaMold(sc.bot, sc.ctx, null, { active: false, gotoBudget: sc.budget });
    const scoops = sc.events.filter((e) => e.type === "lava_scoop"), pours = sc.events.filter((e) => e.type === "lava_place" && e.res === "obsidian");
    ok(scoops.length >= 1 && pours.length >= 1, `resume did not scoop/pour through covered lava: ${JSON.stringify(sc.events)} reason=${res?.reason}`);
    ok(!sc.logs.some((l) => /seek-lava-pool/.test(l)), `unexpected seek-lava-pool: ${sc.logs.join("\n")}`);
    eq([sc.budget.max <= 2, sc.budget.count <= 2, sc.wet, sc.sneakTrue.length, sc.item("iron_pickaxe").used, sc.item("iron_pickaxe").durabilityUsed], [true, true, [], 0, 0, 0]);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: [0, 0] });
  });
  await check("(b) frame 10/10 obsidian, 0 live lava, pool===null: resume completes clean (2 lip digs stone_pickaxe/_toolLock) and light", async () => {
    const sc = mkSim({ blocks: baseBlocks({ frameObs: true, lava: false }), items: mkItems({ wb: 1, bucket: 0, fs: 1, cobble: 0 }), start: [SITE.ox + 1.5, SITE.oy + 1, SITE.oz + 2.5], pool: null });
    sc.state._speedrunCast = { poolKey: "0,0,0", site: siteObj({ needed: 10 }), siteKey: siteObj().key, stage: "clean", stalls: 0, standBans: {}, phaseIdx: 2, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] };
    let res = null;
    for (let i = 0; i < 4; i += 1) { sc.budget.count = 0; sc.budget.used = 0; res = await S.executeSpeedrunCastStep(sc.bot, sc.state, null, sc.ctx); eq(sc.budget.count <= 2, true); ok(!/speedrun-resume-no-lava/.test(String(res?.reason || "")), `resume fell over 0 lava: ${res?.reason}`); }
    const digs = sc.events.filter((e) => e.type === "dig");
    eq([res?.lit, res?.done, digs.length, digs.every((e) => [...LI].includes(e.cell) && e.tool === "stone_pickaxe" && e.lock === true)], [true, true, 2, true]);
    eq([[...LI].every((k) => sc.worldAt(...k.split(",").map(Number)).name === "air"), [...FR].every((k) => sc.worldAt(...k.split(",").map(Number)).name === "obsidian"), [...IN].every((k) => sc.worldAt(...k.split(",").map(Number)).name === "nether_portal")], [true, true, true]);
    eq([sc.wet, sc.sneakTrue.length, sc.bot._toolLock, sc.item("iron_pickaxe").used, sc.item("iron_pickaxe").durabilityUsed, sc.ops.filter((o) => o === "act").length, sc.ops.filter((o) => o === "deact").length], [[], 0, false, 0, 0, 1, 1]);
    noteRun({ max: sc.budget.max, count: 2, wet: 0, iron: [0, 0] });
  });
  await check("(c) dead-end resume (needed>0, 0 reachable lava, pool===null): recovers water_bucket, resets _speedrunCast, returns speedrun-resume-no-lava", async () => {
    const sc = mkSim({ blocks: baseBlocks({ lava: false, water0: true }), items: mkItems({ wb: 0, bucket: 1, fs: 1, cobble: 0 }), start: [SITE.ox + 1.5, SITE.oy + 1, SITE.oz + 2.5], pool: null });
    sc.state._speedrunCast = { poolKey: "0,0,0", site: siteObj({ needed: 10 }), siteKey: siteObj().key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] };
    const res = await S.executeSpeedrunCastStep(sc.bot, sc.state, null, sc.ctx);
    eq([res?.fallback, res?.reason, res?.acted], [true, "speedrun-resume-no-lava", false]);
    eq([sc.item("water_bucket").count, sc.state._speedrunCast, E.activeSpeedrunCast(sc.state)], [1, null, false]);
    eq([sc.events.filter((e) => e.type === "water_scoop").length, sc.budget.count <= 2, sc.wet, sc.sneakTrue.length, sc.bot._toolLock, sc.item("iron_pickaxe").used, sc.item("iron_pickaxe").durabilityUsed], [1, true, [], 0, false, 0, 0]);
    const again = E.activeSpeedrunCast(sc.state); eq(again, false);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: 0, iron: [0, 0] });
  });
  await check("(d) fresh state without site + rawSources=13: fast fallback speedrun-lake with 0 keys in state", async () => {
    const bot = { entity: { position: v(10.5, 64, 20.5) }, blockAt: () => withPos(AIR, 10, 64, 20), inventory: { items: () => [{ name: "water_bucket", count: 1 }], slots: [] }, placeBlock: async () => {}, activateItem: async () => {}, equip: async () => {}, lookAt: async () => {}, look: async () => {} };
    const st = {}, pool = { key: "qa-13", pos: { x: 10, y: 63, z: 20 }, count: 13, sources: [...Array(13)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })) };
    const r = await S.executeSpeedrunCastStep(bot, st, pool, { sleep: async () => {} });
    eq([r.fallback, r.reason, Object.keys(st).length], [true, "speedrun-lake", 0]);
  });
});

suite("[QA-3] 0-goto stand priority, curKey safety, phase0 seal ordering + full 10/10 + PORTAL_LIT", async (check) => {
  await check("(a) 0-goto priority for build / prep / lava[0] scoop from a valid dry current stand", async () => {
    const bmap = baseBlocks({ lava: false, frameObs: false });
    for (const uv of PL.mold) { const c = cell(uv); bmap.set(kk(c.x, c.y, c.z), STONE); }
    const hole = cell([0, 0, -1]); bmap.set(kk(hole.x, hole.y, hole.z), AIR);
    const scb = mkSim({ blocks: bmap, items: mkItems({ cobble: 64 }), start: [SITE.ox + 0.5, SITE.oy + 1, SITE.oz + 2.5], pool: null });
    const bfsB = S.speedrunBfsReachable(scb.bot, scb.bot.entity.position, 420);
    const rb = await SI.buildStageStep(scb.bot, { stage: "build", standBans: {}, stalls: 0 }, siteObj(), scb.ctx, null, bfsB, () => {});
    eq([rb.acted, rb.reason, scb.budget.count, scb.gotoLog.length, scb.events.filter((e) => e.type === "place").map((e) => e.cell)], [true, "speedrun-build", 0, 0, [kk(hole.x, hole.y, hole.z)]]);
    const pmap = baseBlocks({ lava: false, frameObs: false });
    for (const uv of PL.mold) { const c = cell(uv); pmap.set(kk(c.x, c.y, c.z), STONE); }
    const tgt = cell([0, 1, 0]); pmap.set(kk(tgt.x, tgt.y, tgt.z), COBBLE);
    const scp = mkSim({ blocks: pmap, items: mkItems({ cobble: 0 }), start: [SITE.ox + 0.5, SITE.oy + 1, SITE.oz + 2.5], pool: null });
    const bfsP = S.speedrunBfsReachable(scp.bot, scp.bot.entity.position, 420);
    const rp = await SI.prepStageStep(scp.bot, { stage: "prep", standBans: {}, stalls: 0 }, siteObj(), scp.ctx, null, bfsP);
    eq([rp.acted, rp.reason, scp.budget.count, scp.gotoLog.length, scp.events.filter((e) => e.type === "dig").map((e) => [e.cell, e.tool, e.lock])], [true, "speedrun-dig", 0, 0, [[kk(tgt.x, tgt.y, tgt.z), "stone_pickaxe", true]]]);
    const smap = baseBlocks({ lava: false, frameObs: false });
    for (const k of smap.keys()) { const [x, y, z] = k.split(",").map(Number); if (x === SITE.ox + 4 && z === SITE.oz + 2) smap.delete(k); }
    const lv = cell([4, 0, 2]); smap.set(kk(lv.x, lv.y, lv.z), LAVA);
    const scs = mkSim({ blocks: smap, items: mkItems({ wb: 0, bucket: 1, fs: 0, cobble: 0 }), start: [SITE.ox + 3.5, SITE.oy + 1, SITE.oz + 2.5], pool: { key: "qa-scoop", pos: { x: lv.x, y: lv.y, z: lv.z }, sources: [lv] } });
    const bfsS = S.speedrunBfsReachable(scs.bot, scs.bot.entity.position, 420);
    const rs = await SI.scoopLavaStep(scs.bot, { standBans: {} }, { blockedKeys: new Set() }, scs.pool, scs.ctx, null, bfsS, () => {});
    eq([rs.acted, rs.reason, scs.budget.count, scs.gotoLog.length, scs.events.filter((e) => e.type === "lava_scoop").map((e) => e.cell)], [true, "speedrun-scoop", 0, 0, [kk(lv.x, lv.y, lv.z)]]);
    noteRun({ max: scb.budget.max, count: 0, wet: 0, iron: [0, 0] });
  });
  const unsafeBot = () => {
    const map = new Map([[kk(10, 64, 10), STONE], [kk(10, 65, 10), WATER], [kk(14, 64, 10), STONE], [kk(13, 65, 10), LAVA]]);
    const worldAt = (x, y, z) => map.get(kk(x, y, z)) || AIR, items = [{ name: "bucket", count: 1 }], ops = [];
    const bot = new EventEmitter();
    Object.assign(bot, { entity: { position: v(10.5, 65, 10.5), eyeHeight: 1.62 }, inventory: { items: () => items, slots: [] }, heldItem: null, _toolLock: false, getControlState: () => false, setControlState: (n, on) => ops.push(`ctl:${n}:${on}`), blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(worldAt(x, y, z), x, y, z); }, lookAt: async () => {}, look: async () => {}, equip: async (it) => { bot.heldItem = it; return true; }, activateItem: async () => { ops.push("act"); const b = items.find((i) => i.name === "bucket"); b.count -= 1; let lb = items.find((i) => i.name === "lava_bucket"); if (!lb) { lb = { name: "lava_bucket", count: 0 }; items.push(lb); } lb.count += 1; bot.heldItem = lb; return true; }, deactivateItem: () => {} });
    ok(S.speedrunFootSafe(bot, 10, 65, 10) === false, "fixture current cell is not unsafe");
    const bfs = S.speedrunBfsReachable(bot, bot.entity.position, 420); eq(bfs.has(kk(10, 65, 10)), false);
    return { bot, bfs, ops };
  };
  await check("(b1) hostile curKey: unsafe current cell must never be injected as a stand by standCells", () => {
    const { bot, bfs } = unsafeBot();
    const stands = SI.standCells(bot, bfs, { standBans: {} }, [{ x: 13, y: 66, z: 10 }], v(13.5, 66, 10.5));
    assert.equal(stands.some((s) => s.cell.key === kk(10, 65, 10)), false, "unsafe curKey injected as a valid stand despite speedrunFootSafe===false");
  });
  await check("(b2) hostile curKey: unsafe current cell must not scoop lava in scoopLavaStep", async () => {
    const { bot, bfs } = unsafeBot();
    const r = await SI.scoopLavaStep(bot, { standBans: {} }, { blockedKeys: new Set() }, { key: "qa-unsafe", sources: [{ x: 13, y: 65, z: 10 }] }, { sleep: async () => {} }, null, bfs, () => {});
    assert.equal(r.acted === true, false, `scooped lava from an unsafe current cell (speedrunFootSafe===false): ${r.message}`);
  });
  await check("(c) phase0SealCell seals [0,1,0] & [3,1,0] first; Phase 0->1 water transfer; 10/10 obsidian; 2 lip digs; PORTAL_LIT", async () => {
    const run = await runCycle(S);
    ok(run.lit, `full cast did not light: ${run.res?.reason} ${run.res?.message}`);
    eq(run.order.slice(0, 2), [["0,1,0", "obsidian"], ["3,1,0", "obsidian"]]);
    const idx = Object.fromEntries(run.order.map(([label], i) => [label, i]));
    for (const later of ["0,2,0", "0,3,0", "1,4,0"]) ok(idx[later] > idx["3,1,0"], `${later} poured before [3,1,0]: ${JSON.stringify(run.order)}`);
    eq([run.order.length, new Set(run.order.map(([l]) => l)).size, run.order.every(([, res]) => res === "obsidian")], [10, 10, true]);
    for (const label of ["2,0,0", "3,2,0", "3,3,0", "2,4,0"]) ok(idx[label] > idx["1,4,0"], `${label} not in phase 1`);
    eq(run.water, [["water_scoop", kk(41, 56, -31)], ["water_place", kk(42, 56, -31)], ["water_scoop", kk(42, 56, -31)]]);
    const digs = run.sc.events.filter((e) => e.type === "dig");
    eq([digs.length, digs.every((e) => [...LI].includes(e.cell) && e.tool === "stone_pickaxe" && e.lock === true), [...LI].every((k) => run.sc.worldAt(...k.split(",").map(Number)).name === "air")], [2, true, true]);
    eq([[...FR].every((k) => run.sc.worldAt(...k.split(",").map(Number)).name === "obsidian"), [...IN].every((k) => run.sc.worldAt(...k.split(",").map(Number)).name === "nether_portal")], [true, true]);
    eq([run.tickBudgets.every((n) => n <= 2), run.sc.sneakTrue.length, run.sc.ops.filter((o) => o === "act").length === run.sc.ops.filter((o) => o === "deact").length, run.sc.wet.length, run.sc.bot._toolLock, run.sc.listeners(), run.sc.item("iron_pickaxe").used, run.sc.item("iron_pickaxe").durabilityUsed], [true, 0, true, 0, false, 0, 0, 0]);
    noteRun({ max: run.maxBudget, count: Math.max(...run.tickBudgets), wet: run.sc.wet.length, iron: [0, 0] });
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  const snap = ({ wb = 0, bucket = 1 } = {}) => ({ dimension: "minecraft:overworld", hp: 20, armor: { points: 11, shieldOffhand: true, slots: { head: null, torso: { name: "iron_chestplate" }, legs: { name: "iron_leggings" }, feet: null } }, inventory: { foodPoints: 16, exact: { bucket, water_bucket: wb, cobblestone: 64, oak_log: 1, stick: 4, crafting_table: 1, flint_and_steel: 1, iron_pickaxe: 1, stone_pickaxe: 1, shield: 1 }, items: [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0 }, { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0 }, { name: "oak_log", count: 1 }, { name: "stick", count: 4 }, { name: "crafting_table", count: 1 }, { name: "cobblestone", count: 64 }, { name: "bucket", count: bucket }, { name: "water_bucket", count: wb }, { name: "flint_and_steel", count: 1 }, { name: "shield", count: 1 }] } });
  const s0 = { ox: -40, oy: 61, oz: -55, ux: 1, uz: 0, wx: 0, wz: 1 }, active = { _speedrunCast: { site: s0 } };
  await check("(a) disabling activeSpeedrunCast flips supply ready->false and expedition canRun->true (planner protection breaks)", async () => {
    const ME = await loadMod(DIRS.equip, "neg-a-equip", (s) => rep(s, "export function activeSpeedrunCast(state) { return Boolean(state?._speedrunCast?.site); }", "export function activeSpeedrunCast(state) { return false; }"));
    const d = ME.portalSupplyDeficits(null, snap({ wb: 0, bucket: 1 }), { onSurface: true, state: active });
    eq([d.ready, d.missing.includes("water_bucket")], [false, true]);
    const MX = await loadMod(DIRS.exp, "neg-a-exp", (s) => rep(s, "const activeCast = activeSpeedrunCast(ctx?.state);", "const activeCast = false;"));
    eq(MX.createNetherExpeditionStage().canRun({ snapshot: snap({ wb: 0, bucket: 1 }), state: active }), true);
  });
  await check("(b) disabling speedrunPhaseWaterKeys exclusion returns the phase-water cell as a supply candidate", async () => {
    const MW = await loadMod(DIRS.equip, "neg-b", (s) => rep(s, "|| protectedWater.has(key)", "|| false"), "\nexport { waterSupplyCandidates };");
    const s = { ox: -40, oy: 61, oz: -55, ux: 1, uz: 0, wx: 0, wz: 1 }, p0 = { x: -41, y: 65, z: -56 }, p1 = { x: -42, y: 65, z: -56 }, far = { x: -21, y: 65, z: -56 };
    const bot = { entity: { position: v(p0.x + 3, p0.y, p0.z + 0.5) }, findBlocks: () => [{ position: p0 }, { position: p1 }, { position: far }] };
    const got = MW.waterSupplyCandidates(bot, 64, {}, { _speedrunCast: { site: s } });
    eq([got.length, got.some((p) => kk(p.x, p.y, p.z) === kk(p0.x, p0.y, p0.z)), kk(got[0].x, got[0].y, got[0].z)], [3, true, kk(p0.x, p0.y, p0.z)]);
  });
  await check("(c) disabling portal resume at pool===null skips scoop/pour; disabling phase0SealCell breaks bottom-end-first order", async () => {
    const MP = await loadMod(DIRS.portal, "neg-c-portal", (s) => rep(s, "const srPool = pool || (scSite ? { key: srState._speedrunCast.poolKey || scSite.key, lakeY: scSite.oy, sources: srState._speedrunCast.sources || [] } : null);", "const srPool = pool;"), "\nexport { runLavaMold };");
    const sc = mkSim({ blocks: baseBlocks({ roof: true, water0: true }), items: mkItems({ wb: 0, bucket: 1, fs: 1, cobble: 0 }), start: [SITE.ox + 0.5, SITE.oy + 1, SITE.oz + 2.5], pool: null });
    sc.state._speedrunCast = { poolKey: "qa-resume-a", site: siteObj({ needed: 10 }), siteKey: siteObj().key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: true, padCooled: true, padAttempts: 1, lightTries: 0, sources: [] };
    sc.ctx.castPortalLavaMold = async () => ({ ok: true, message: "qa-injected" });
    await MP.runLavaMold(sc.bot, sc.ctx, null, { active: false, gotoBudget: sc.budget });
    eq([sc.events.filter((e) => e.type === "lava_scoop").length, sc.events.filter((e) => e.type === "lava_place").length], [0, 0]);
    const MC = await loadMod(DIRS.cast, "neg-c-cast", (s) => rep(s, "const curLocal = sc.cellIdx < phase.cells.length ? phase.cells[sc.cellIdx] : null, local = (sc.phaseIdx === 0 ? phase0SealCell(bot, site, phase) : null) || curLocal;", "const curLocal = sc.cellIdx < phase.cells.length ? phase.cells[sc.cellIdx] : null, local = curLocal;"));
    const run = await runCycle(MC);
    const labels = run.order.map(([l]) => l), i3 = labels.indexOf("3,1,0"), i02 = labels.indexOf("0,2,0");
    eq([labels[0] === "0,1,0" && labels[1] === "3,1,0", i3 === -1 || i02 === -1 || i3 < i02], [false, false]);
  });
});

suite("[QA-5] immutable git audit 45c5744..ada5a85, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "45c5744", author = "ada5a85";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", portal = "agent/src/stages/overworld/portal.js", equip = "agent/src/stages/nether/equipment.js", exp = "agent/src/stages/nether/expedition.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 4 files +87/-48 with bounds, 612 lines, 18 exports, Vec3-only import, protected portal fns & planner untouched", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["13", "6", equip], ["7", "5", exp], ["12", "9", portal], ["55", "28", cast]]);
    const [e1, x1, p1, c1] = [13 - 6, 7 - 5, 12 - 9, 55 - 28]; ok(e1 <= 25 && x1 <= 10 && p1 <= 20 && c1 <= 35 && c1 === 27, "net budget");
    const src = git("show", `${author}:${cast}`), n = lines(src); eq([n, n <= 620], [612, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort()); ok(names.length === 18); for (const nm of names) ok(nm in S, `export missing ${nm}`);
    eq([S.SPEEDRUN_REACH, S.EYE_STAND, S.EYE_SNEAK], [4.0, 1.62, 1.27]);
    ok(src.includes("if (rawSources < 14 || sources.length < 10)"), "rawSources anchor lost");
    ok(src.includes("if (itemCount(bot, \"water_bucket\") < 1 && !(st._speedrunCast && st._speedrunCast.site))"), "resume water guard lost");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(git("show", `${base}:${cast}`)));
    eq([PL.frame.length, PL.interior.length, PL.mold.length, PL.lip.length, PL.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]]);
    const diffFile = (f) => git("diff", "-U0", base, author, "--", f).split("\n");
    const perFile = [equip, exp, portal, cast].map((f) => diffFile(f).filter((l) => /^-(?!-)/.test(l)).length);
    eq(perFile, [6, 5, 9, 28]); eq(perFile.reduce((a, b) => a + b, 0), 48);
    const dAll = git("diff", "-U0", base, author, "--", "agent/src/").split("\n"), added = dAll.filter((l) => /^\+(?!\+)/.test(l)), removed = dAll.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [87, 48]);
    for (const tok of ["speedrunFootSafe", "maxWidth: 28", "WATER_RE", "night shelter hold"]) ok(!removed.some((l) => l.includes(tok)), `guard removed: ${tok}`);
    const fnSlice = (s, nm) => { const ls = s.split("\n"), i = ls.findIndex((l) => new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${nm}\\b`).test(l)); assert.ok(i >= 0, `fn ${nm}`); let j = i; while (j < ls.length && ls[j] !== "}") j += 1; return ls.slice(i, j + 1).join("\n"); };
    const pBase = git("show", `${base}:${portal}`), pAuth = git("show", `${author}:${portal}`);
    for (const nm of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"]) eq(fnSlice(pAuth, nm), fnSlice(pBase, nm), `protected portal fn changed: ${nm}`);
    for (const tok of ["maxWidth: 28", "farScanDeadline", "findBridgeLaunchPlan", "const onPath = (r) => {", "const night = typeof tod === \"number\"", "12542", "23460"]) keyPresent(pAuth, tok);
    ok(!added.concat(removed).some((l) => /maxWidth: 28|farScanDeadline|findBridgeLaunchPlan|\bonPath\b|night shelter hold|const night =/.test(l)), "protected portal token touched");
    const diff2 = git("diff", base, author, "--", "agent/test/"); eq(diff2, "");
    for (const f of ["agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|sneak\s*=\s*true|setControlState\("sneak", true\)|\b(?:104|106|107|108|109|110),6[0-5],18[6-9]\b/);
    eq(git("diff", base, author, "--", "agent/src/").includes("4.2"), false);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    assert.ok(ledger.length >= 5, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"ada5a85"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from"), `unpinned diff: ${m[0]}`);
  });
});

function keyPresent(src, tok) { ok(src.includes(tok), `missing token: ${tok}`); }
