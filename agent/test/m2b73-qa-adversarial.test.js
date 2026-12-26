// m2b73-qa independent adversarial suite for pinned author range dff5602..6df3fb3 (TEMP_SAME_FAMILY_QA)
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import * as S from "../src/stages/overworld/speedrun-cast.js";
import * as M from "../src/stages/overworld/lava-mold.js";

const eq = assert.deepStrictEqual, ok = (v, m) => assert.ok(v, m), warnings = [], ledger = [];
const warn = (w) => warnings.push(String(w?.message || w));
let warningAttached = false;
if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", warn); warningAttached = true; }
after(() => { if (warningAttached) process.off("warning", warn); eq(warnings, []); });

const root = new URL("../../", import.meta.url);
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const show = (rev, path) => git("show", rev + ":" + path);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
let serial = 0;
async function load(path, source = read(path), expose = "") {
  const url = new URL(path + "?qa73=" + ++serial, root).href;
  const hook = registerHooks({ load(id, context, next) {
    if (id !== url) return next(id, context);
    return { format: "module", source: source + (expose ? "\n" + expose : ""), shortCircuit: true };
  } });
  try { return await import(url); } finally { hook.deregister(); }
}
async function matrix(cases) {
  const errors = [];
  for (const [label, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errors.push(label + " → " + e.message); }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

// ---- shared block / invariant helpers ----
const V = (x, y, z) => new Vec3(x, y, z), K = (x, y, z) => `${x},${y},${z}`;
const FLUID = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const EMPTY = ["air", "cave_air", "void_air", "water", "lava", "flowing_lava", "nether_portal"];
const mkB = (name, o = {}) => {
  const lvl = o.level ?? 0, solid = !EMPTY.includes(name);
  const b = { name, boundingBox: o.bb ?? (solid ? "block" : "empty"), waterlogged: !!o.wl, metadata: lvl, skyLight: o.sky ?? (name === "air" ? 15 : 0),
    shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [], stateProperties: { level: lvl }, _properties: { level: String(lvl) } };
  b.getProperties = () => ({ ...b._properties });
  return b;
};
const AIR = mkB("air"), STONE = mkB("stone"), LAVA = mkB("lava", { bb: "empty" }), WATER = mkB("water", { bb: "empty" }), OBS = mkB("obsidian"), CAVE = mkB("cave_air");
const flushRecord = (label, o) => {
  eq([o.max <= 2, o.count <= 2, o.gotos <= 2, o.wet, o.iron[0], o.iron[1], o.sneak], [true, true, true, 0, 0, 0, 0], `${label}: ${JSON.stringify(o)}`);
  ledger.push({ label, ...o });
};

// ---- QA-1 speedrun-cast harness ----
function castEnv({ blocks, pos, items }) {
  const C = { activate: 0, deactivate: 0, place: 0, dig: 0, writes: 0, activateBlock: 0, sneak: 0, pours: 0, scoops: 0, gotoLog: [], wet: [], logs: [] };
  const at = (x, y, z) => blocks.get(K(x, y, z)) || AIR;
  const inv = [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, ...items.map((i) => ({ ...i }))];
  const item = (n) => inv.find((i) => i.name === n), count = (n) => inv.filter((i) => i.name === n).reduce((s, i) => s + (Number(i.count) || 0), 0);
  const take = (n) => { const it = item(n); if (!it || (it.count || 0) < 1) return false; it.count -= 1; return true; };
  const give = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; inv.push(it); } it.count += 1; return it; };
  const bot = new EventEmitter();
  Object.assign(bot, {
    entity: { position: V(...pos), velocity: V(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true, effects: {} },
    health: 20, food: 20, inventory: { items: () => inv, slots: [] }, heldItem: null, _toolLock: false,
    getControlState: () => false, setControlState: (n, on) => { if (n === "sneak" && on) C.sneak += 1; },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(at(x, y, z)), { position: V(x, y, z) }); },
    lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; },
  });
  bot.activateItem = async () => {
    C.activate += 1; const h = bot.heldItem?.name, pt = bot._aim; if (!pt) return true;
    const tx = Math.floor(pt.x), ty = Math.floor(pt.y), tz = Math.floor(pt.z), k = K(tx, ty, tz), cur = at(tx, ty, tz);
    if (h === "water_bucket") {
      C.pours += 1; take("water_bucket"); give("bucket"); bot.heldItem = item("bucket"); blocks.set(k, WATER);
      for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) { const ox = tx + dx, oz = tz + dz; if (ox === Math.floor(bot.entity.position.x) && oz === Math.floor(bot.entity.position.z)) continue; blocks.set(K(ox, ty - 1, oz), OBS); }
    } else if (h === "bucket" && cur.name === "water") { C.scoops += 1; blocks.set(k, AIR); take("bucket"); bot.heldItem = give("water_bucket"); }
    return true;
  };
  bot.deactivateItem = () => { C.deactivate += 1; };
  bot.placeBlock = async () => { C.place += 1; return true; };
  bot.dig = async () => { C.dig += 1; return true; };
  bot._client = { write: () => { C.writes += 1; } };
  bot.activateBlock = async () => { C.activateBlock += 1; return true; };
  const wetAt = (x, y, z) => { const q = at(x, y, z); return q.waterlogged || FLUID.test(q.name) || HOT.test(q.name); };
  const state = {}, budget = { count: 0, used: 0, max: 2 };
  const env = { bot, blocks, state, budget, C, count, item, pool: null };
  env.wetNow = () => { const p = bot.entity.position, x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return [y - 1, y, y + 1].some((yy) => wetAt(x, yy, z)) ? 1 : 0; };
  env.obsCount = () => [...blocks.values()].filter((b) => b.name === "obsidian").length;
  env.ironDelta = () => [item("iron_pickaxe").used || 0, item("iron_pickaxe").durabilityUsed || 0];
  env.goto = async (cmd, b) => { b.entity.position = V(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; };
  env.ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => C.logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: `bad ${cmd.type}` };
    C.gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    for (const yy of [ty, ty + 1]) if (wetAt(tx, yy, tz)) C.wet.push(K(tx, ty, tz));
    return env.goto(cmd, b);
  } };
  env.check = (label) => flushRecord(label, { max: env.budget.max, count: env.budget.count, gotos: C.gotoLog.length, wet: C.wet.length + env.wetNow(), iron: env.ironDelta(), sneak: C.sneak });
  return env;
}
function lakeWorld(kind) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(K(x, y, z), b);
  for (let x = 0; x <= 4; x += 1) for (let z = 0; z <= 2; z += 1) put(x, 40, z, LAVA);
  const sources = []; for (let x = 0; x <= 4; x += 1) for (let z = 0; z <= 2; z += 1) sources.push({ x, y: 40, z });
  let pos;
  if (kind === "two") { put(0, 40, 4, STONE); put(0, 41, 3, STONE); put(1, 41, 3, STONE); pos = [0.5, 41, 4.5]; }
  else if (kind === "one") { put(2, 41, 3, STONE); for (let x = -1; x <= 6; x += 1) put(x, 40, 4, STONE); put(2, 42, 3, CAVE); pos = [4.5, 41, 4.5]; }
  else { for (let x = -1; x <= 8; x += 1) put(x, 40, 4, x === 1 ? STONE : LAVA); put(1, 40, 5, STONE); put(0, 41, 3, STONE); put(2, 41, 3, STONE); pos = [1.5, 41, 5.5]; }
  const env = castEnv({ blocks, pos, items: [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }] });
  env.pool = { key: "qa73-" + kind, pos: { x: 2.5, y: 40, z: 2.5 }, sources };
  return env;
}
const scState = (poolKey) => ({ poolKey, site: null, siteKey: null, stage: "site", padCooled: false, padAttempts: 0, stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, lightTries: 0, waypointModeUntil: 0, waypointSteps: 0, waypointHopCap: 3 });
const timeout = () => ({ ok: false, reason: "pathfinder_timeout", message: "goto timed out" });
async function castA1(api = S) {
  const env = lakeWorld("two"); let n = 0;
  env.goto = async (cmd, b) => { n += 1; if (n === 1) return timeout(); b.entity.position = V(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; };
  const r = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  ok(r.ok === true && r.acted === true && r.cooled === true && r.reason === "speedrun-cool", "a1 cooled: " + JSON.stringify(r));
  eq([env.count("water_bucket"), env.C.pours, env.C.gotoLog.length], [1, 1, 2], "a1 cycle via alternate stand");
  ok((r.message || "").includes("cooled from 1,42,3"), "a1 cools from stand2: " + r.message);
  ok(env.obsCount() > 0, "a1 new obsidian");
  const sc = env.state._speedrunCast;
  ok(sc.standBans["0,42,3"] > Date.now() + 80000 && !(sc.standBans["1,42,3"] > Date.now()), "a1 stand1 banned only");
  env.check("qa1-a1");
  return r;
}
async function castA2(api = S) {
  const env = lakeWorld("two"), sc0 = scState(env.pool.key), sc = sc0;
  env.state._speedrunCast = sc0; env.budget = env.ctx.gotoBudget = { count: 1, used: 1, max: 2 };
  let n = 0;
  env.goto = async (cmd, b) => { n += 1; if (n === 1) return timeout(); b.entity.position = V(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; };
  const r1 = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  eq([r1.ok, r1.acted, r1.cooled, r1.nostall, r1.reason], [true, false, false, true, "speedrun-waypoint"], "a2 tick1 nostall");
  ok(r1.fallback !== true && env.state._speedrunCast === sc0, "a2 cast state preserved, no fallback");
  ok(sc.standBans["0,42,3"] > Date.now() + 80000, "a2 stand1 banned after spending budget 2/2");
  eq([env.budget.count, env.C.gotoLog.length, env.C.pours], [2, 1, 0], "a2 tick1 spent budget");
  env.check("qa1-a2-t1");
  env.budget = env.ctx.gotoBudget = { count: 0, used: 0, max: 2 };
  const r2 = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  eq([r2.ok, r2.acted, r2.cooled, r2.reason], [true, true, true, "speedrun-cool"], "a2 tick2 cooled");
  ok((r2.message || "").includes("1,42,3") && env.count("water_bucket") === 1 && env.C.pours === 1, "a2 tick2 via stand2");
  env.check("qa1-a2-t2");
}
async function castInPlace(api = S) {
  const env = lakeWorld("two"); env.budget = env.ctx.gotoBudget = { count: 2, used: 2, max: 2 };
  env.bot.entity.position = V(0.5, 42, 3.5);
  const r = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  eq([r.ok, r.acted, r.cooled, r.reason], [true, true, true, "speedrun-cool"], "in-place pour at 2/2: " + JSON.stringify(r));
  ok((r.message || "").includes("0,42,3"), "in-place stand 0,42,3");
  eq([env.C.gotoLog.length, env.C.pours, env.count("water_bucket"), Object.keys(env.state._speedrunCast.standBans).length], [0, 1, 1, 0], "in-place no goto no ban");
  env.check("qa1-b");
}
async function castShared(api = S) {
  const env = lakeWorld("shared");
  env.goto = async () => timeout();
  const r = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  eq([r.ok, r.acted, r.unavailable, r.message], [false, false, true, "speedrun-cast: stand unreachable"], "shared stand rejected immediately");
  eq([env.C.gotoLog.length, env.C.activate, env.C.pours, env.state._speedrunCast], [1, 0, 0, null], "shared stand single goto, no re-attempt");
  env.check("qa1-c-shared");
}
async function castOne(api = S) {
  const env = lakeWorld("one");
  env.goto = async () => timeout();
  const r = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  eq([r.ok, r.acted, r.unavailable, r.message], [false, false, true, "speedrun-cast: stand unreachable"], "single stand unreachable");
  eq([env.C.gotoLog.length, env.C.activate], [1, 0], "single stand attempts one goto");
  env.check("qa1-c-one");
}
async function castLava(api = S) {
  const env = lakeWorld("two"), sc0 = scState(env.pool.key);
  env.state._speedrunCast = sc0;
  env.goto = async () => ({ ok: false, reason: "speedrun-lava", message: "lava" });
  const r = await api.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
  eq([r.ok, r.acted, r.fallback, r.nostall, r.reason, r.message], [true, false, false, true, "speedrun-lava", "speedrun-cast: aborted (in lava / rescue active)"], "lava abort");
  eq([env.C.gotoLog.length, env.C.activate, env.C.pours, Object.keys(sc0.standBans).length], [1, 0, 0, 0], "lava abort 0 stand2 clicks/bans");
  ok(env.state._speedrunCast === sc0, "lava abort keeps cast state");
  env.check("qa1-d");
}

// ---- QA-2 lava-mold harness ----
const makeMold = ({ ox, oy = 64, oz, i = 0, sub = 0 }) => { const m = M.createMoldState({ ox, oy, oz, axis: "x", front: 1 }, { key: "qa73-pool", sources: [] }); m.i = i; m.sub = sub; return m; };
function lavaEnv(kind, { obsidian = false, i, idle = false } = {}) {
  const cells = new Map(), put = (x, y, z, b) => cells.set(K(x, y, z), b), gotos = [], logs = [], sneak = { n: 0 };
  const iron = { name: "iron_pickaxe", slot: 9, count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 };
  const inv = [iron, { name: "stone_pickaxe", slot: 10, count: 1, maxDurability: 131, durabilityUsed: 0 }, { name: "water_bucket", slot: 11, count: 1 }, { name: "bucket", slot: 12, count: 1 }];
  let pos, state, mold, key;
  if (kind === "preFeet") {
    for (let x = 8; x <= 12; x += 1) for (let z = 8; z <= 12; z += 1) if (!(x === 10 && z === 10)) put(x, 63, z, STONE);
    if (obsidian) put(101, 64, 100, OBS);
    mold = makeMold({ ox: 100, oz: 100, i: i ?? 0 }); key = "100,64,100"; pos = [10.5, 64, 10.5];
  } else {
    pos = [210.5, 64, 210.5];
    put(210, 63, 210, STONE); put(199, 63, 202, STONE); put(204, 63, 202, STONE);
    put(200, 64, 202, STONE); put(201, 65, 202, STONE); put(202, 66, 202, STONE); put(203, 66, 202, STONE);
    put(201, 64, 200, LAVA); if (obsidian) put(202, 64, 200, OBS);
    mold = makeMold({ ox: 200, oz: 200, i: 3, sub: 1 }); key = "200,64,200";
  }
  state = { _lavaMold: mold }; if (idle) state._lavaMoldIdle = { key, n: 1 };
  const bot = {
    health: 20, entity: { position: V(...pos), onGround: true }, _toolLock: false, inventory: { items: () => inv },
    setControlState: (n, on) => { if (n === "sneak" && on) sneak.n += 1; }, lookAt: async () => {}, equip: async (it) => { bot.heldItem = it; return true; },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(cells.get(K(x, y, z)) || AIR), { position: V(x, y, z) }); },
  };
  const ctx = { state, moldSleep: async () => {}, log: (s) => logs.push(String(s)), gotoBudget: { count: 0, max: 2 }, executeAction: async (b, act) => { gotos.push(act); return { ok: false, reason: "unsafe-route", unsafeEdge: "qa-" + kind }; } };
  const env = { bot, cells, state, ctx, gotos, logs, sneak, mold, key };
  env.wet = () => { const p = bot.entity.position, x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return [y - 1, y, y + 1].some((yy) => { const b = cells.get(K(x, yy, z)) || AIR; return b.waterlogged || FLUID.test(b.name) || HOT.test(b.name); }) ? 1 : 0; };
  env.iron = () => [iron.used || 0, iron.durabilityUsed || 0];
  env.beat = async (api, label) => {
    ctx.gotoBudget = { count: 0, max: 2 }; const g0 = gotos.length;
    const r = await api.executeLavaMoldStep(bot, ctx, {});
    flushRecord(label, { max: ctx.gotoBudget.max, count: ctx.gotoBudget.count, gotos: gotos.length - g0, wet: env.wet(), iron: env.iron(), sneak: sneak.n });
    return r;
  };
  return env;
}
async function unsafeBanCheck(api, kind) {
  const env = lavaEnv(kind, { i: 3, idle: true }), sameSite = () => Boolean(env.state._lavaMold && env.state._lavaMold.ox === env.mold.ox && env.state._lavaMold.oy === env.mold.oy && env.state._lavaMold.oz === env.mold.oz);
  for (let n = 1; n <= 3; n += 1) {
    const r = await env.beat(api, `qa2-${kind}-${n}`);
    ok(r.deferred === true && r.reason === "unsafe-route" && r.banned !== true, `${kind} beat ${n} safety refusal: ${JSON.stringify(r)}`);
    ok(sameSite(), `${kind} mold kept after beat ${n}`);
    ok(!(Number(env.state._moldSiteBans?.[env.key]) > Date.now()), `${kind} no site ban before 4th`);
  }
  const r4 = await env.beat(api, `qa2-${kind}-4`);
  ok(r4.ok === true && r4.banned === true && r4.deferred === true && r4.reason === "unsafe-route", `${kind} must ban on 4th: ${JSON.stringify(r4)}`);
  ok(/stalled 4x/.test(String(r4.message)) && /banned/.test(String(r4.message)), `${kind} ban message: ${r4.message}`);
  ok(env.state._lavaMold === undefined && env.state._lavaMoldIdle === undefined, `${kind} mold deleted on 4th`);
  ok(Number(env.state._moldSiteBans?.[env.key]) > Date.now(), `${kind} site ban on 4th`);
  return env;
}
const portalPath = "agent/src/stages/overworld/portal.js";
const portalShimSrc = () => {
  const src0 = show("6df3fb3", portalPath), anchor = 'import { executeSpeedrunCastStep } from "./speedrun-cast.js";';
  ok(src0.includes(anchor), "portal shim anchor");
  return src0.replace(anchor, 'import * as __qaSr from "./speedrun-cast.js";\nlet __qaSrCalls = 0;\nexport const __qaSrCount = () => __qaSrCalls;\nconst executeSpeedrunCastStep = async () => { __qaSrCalls += 1; return { ok: true, acted: false, done: false, fallback: false, cooled: true, reason: "speedrun-cool", message: "qa-shim" }; };');
};
const PShim = await load(portalPath, portalShimSrc(), "export { tryLavaCast };");
async function portalResume(state) {
  const inv = [{ name: "water_bucket", slot: 9, count: 1 }, { name: "bucket", slot: 10, count: 1 }, { name: "flint_and_steel", slot: 11, count: 1 }, { name: "cobblestone", slot: 12, count: 32 }, { name: "stone_pickaxe", slot: 13, count: 1, maxDurability: 131, durabilityUsed: 0 }];
  const bot = {
    health: 20, entity: { position: V(210.5, 65, 210.5), onGround: true, eyeHeight: 1.62 }, heldItem: inv[4], inventory: { items: () => inv },
    pathfinder: { movements: { canDig: false }, setGoal() {} }, setControlState() {}, clearControlStates() {}, equip: async (it) => { bot.heldItem = it; return true; },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return (x === 210 && y === 64 && z === 210) ? STONE : AIR; },
  };
  state._speedrunFallbackForPool = { "qa73-pool": Date.now() - 1000 };
  const ctx = { state, executeAction: async () => ({ ok: true }), log: () => {}, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: { count: 0, max: 2 } };
  const before = PShim.__qaSrCount();
  const r = await PShim.tryLavaCast(bot, ctx, { key: "qa73-pool", pos: { x: 210.5, y: 64, z: 210.5 }, sources: [] });
  return { r, calls: PShim.__qaSrCount() - before };
}

// ---- QA-3 mold dig call-site harness ----
const lavaPath = "agent/src/stages/overworld/lava-mold.js", castPath = "agent/src/stages/overworld/speedrun-cast.js";
const INT = await load(lavaPath, show("6df3fb3", lavaPath), "export { moldDigSoft, moldDigInterior, moldDigGrade, moldClearPourCell };");
const digSites = ["soft", "interior", "grade", "clear"], siteBlock = { soft: "short_grass", interior: "stone", grade: "stone", clear: "dirt" };
const pickItem = (slot, uses, name = "stone_pickaxe") => { const max = name === "iron_pickaxe" ? 250 : 131; return { name, slot, count: 1, maxDurability: max, durabilityUsed: max - uses, used: 0 }; };
function digBot({ order = [131], onlyIron = false, broken = false, holdIron = true, prevLock = false, throwDig = false, equip = "ok", blockName }) {
  const cell = { x: 5, y: 60, z: 2 }, cells = new Map(); cells.set(K(cell.x, cell.y, cell.z), mkB(blockName));
  const iron = pickItem(9, 250, "iron_pickaxe"), stones = onlyIron ? [] : broken ? [pickItem(10, 0)] : order.map((u, i) => pickItem(10 + i, u));
  const inv = [iron, ...stones], digs = [], equips = []; let sneaks = 0;
  const bot = {
    _toolLock: prevLock, heldItem: holdIron ? iron : stones[0], entity: { position: V(5.5, 60, 2.5) }, _moldPlacingUntil: 0,
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(cells.get(K(x, y, z)) || AIR), { position: V(x, y, z) }); },
    inventory: { items: () => inv },
    async equip(it) { equips.push(it?.name); if (equip === "throw") throw new Error("equip nope"); if (equip === "silent") return true; bot.heldItem = it; return true; },
    async lookAt() {}, setControlState(n, on) { if (n === "sneak" && on) sneaks += 1; },
    async dig(b) { const h = bot.heldItem; digs.push({ held: h?.name, usesLeft: h ? h.maxDurability - h.durabilityUsed : null, lock: bot._toolLock }); if (throwDig) throw new Error("dig boom"); if (h) { h.used += 1; h.durabilityUsed += 1; } cells.set(K(Math.floor(b.position.x), Math.floor(b.position.y), Math.floor(b.position.z)), AIR); return true; },
  };
  const ctx = { state: {}, moldSleep: async () => {}, sleep: async () => {}, gotoBudget: { count: 0, max: 2 }, log: () => {} };
  return { bot, cell, digs, equips, ctx, opts: { sleep: async () => {} }, ironDelta: () => [iron.used || 0, iron.durabilityUsed || 0], sneak: () => sneaks,
    wet: () => { const b = cells.get(K(cell.x, cell.y, cell.z)); return b && (FLUID.test(b.name) || HOT.test(b.name)) ? 1 : 0; }, budget: ctx.gotoBudget };
}
async function runDig(api, site, f) {
  const c = f.cell;
  if (site === "soft") return api.moldDigSoft(f.bot, c);
  if (site === "interior") return api.moldDigInterior(f.bot, c, f.ctx, f.opts);
  if (site === "grade") return api.moldDigGrade(f.bot, c, f.ctx, f.opts);
  return api.moldClearPourCell(f.bot, f.ctx, c, f.bot.blockAt(V(c.x, c.y, c.z)), f.opts);
}
async function qa3Worn(api, sites = digSites) {
  const errs = [];
  for (const site of sites) {
    try {
      const f = digBot({ order: [131, 80, 37], blockName: siteBlock[site] });
      const r = await runDig(api, site, f);
      flushRecord(`qa3-worn-${site}`, { max: f.budget.max, count: f.budget.count, gotos: 0, wet: f.wet(), iron: f.ironDelta(), sneak: f.sneak() });
      eq(f.digs.length, 1, `${site}: expected one dig`);
      eq(f.digs[0].held, "stone_pickaxe", `${site}: must dig with stone_pickaxe, got ${f.digs[0].held}`);
      eq(f.digs[0].usesLeft, 37, `${site}: must choose most worn 37-use pickaxe, got ${f.digs[0].usesLeft} uses`);
      eq([f.digs[0].lock, f.bot._toolLock], [true, false], `${site}: _toolLock true during dig and restored false`);
      eq(f.ironDelta(), [0, 0], `${site}: iron_pickaxe wear 0`);
      ok(r === true || (r && r.ok === true), `${site}: dig should succeed: ${JSON.stringify(r)}`);
    } catch (e) { errs.push(e.message); }
  }
  if (errs.length) assert.fail(errs.join(" | "));
}
async function qa3Lock(api, prevLock, throwDig) {
  const errs = [];
  for (const site of digSites) {
    try {
      const f = digBot({ order: [37], prevLock, throwDig, blockName: siteBlock[site] });
      const r = await runDig(api, site, f);
      flushRecord(`qa3-lock-${site}-${prevLock}-${throwDig}`, { max: f.budget.max, count: f.budget.count, gotos: 0, wet: f.wet(), iron: f.ironDelta(), sneak: f.sneak() });
      eq(f.digs.length, 1, `${site}: dig attempted once`);
      eq([f.digs[0].held, f.digs[0].lock], ["stone_pickaxe", true], `${site}: stone tool under lock during dig`);
      eq(f.bot._toolLock, prevLock, `${site}: prevLock restored (${prevLock})`);
      eq(f.ironDelta(), [0, 0], `${site}: iron wear 0`);
      if (throwDig) ok(r === false || (r && r.ok === false), `${site}: throw reported failure: ${JSON.stringify(r)}`);
      else ok(r === true || (r && r.ok === true), `${site}: success reported: ${JSON.stringify(r)}`);
    } catch (e) { errs.push(e.message); }
  }
  if (errs.length) assert.fail(errs.join(" | "));
}
async function qa3Refuse(api, opts, label) {
  const errs = [];
  for (const site of digSites) {
    try {
      const f = digBot({ ...opts, blockName: siteBlock[site] });
      await runDig(api, site, f);
      flushRecord(`qa3-refuse-${label}-${site}`, { max: f.budget.max, count: f.budget.count, gotos: 0, wet: f.wet(), iron: f.ironDelta(), sneak: f.sneak() });
      eq(f.digs.length, 0, `${site}: must not call bot.dig (${label})`);
      eq(f.ironDelta(), [0, 0], `${site}: iron wear 0 (${label})`);
      eq(f.bot._toolLock, opts.prevLock ?? false, `${site}: prevLock restored (${label})`);
    } catch (e) { errs.push(e.message); }
  }
  if (errs.length) assert.fail(errs.join(" | "));
}

// ==== TESTS ====
test("[QA-1] alternate cool stands, in-place budget 2/2, shared stand and speedrun-lava abort", () => matrix({
  a1: () => castA1(S), a2: () => castA2(S), inPlace: () => castInPlace(S),
  sharedStand: () => castShared(S), oneStand: () => castOne(S), lavaAbort: () => castLava(S),
}));

test("[QA-2] both unsafe-route paths, obsidian>0, per-site progress reset and portal resume", async () => {
  const pe = await unsafeBanCheck(M, "preFeet"), er = await unsafeBanCheck(M, "early");
  for (const [label, env] of [["preFeet", pe], ["early", er]]) {
    const pr = await portalResume(env.state);
    eq([pr.calls, pr.r.ok, pr.r.reason, pr.r.cooled], [1, true, "speedrun-cool", true], `portal resumes speedrun-cast after ${label} deletion`);
  }
  for (const kind of ["preFeet", "early"]) {
    const env = lavaEnv(kind, { obsidian: true, i: 3, idle: true });
    for (let n = 1; n <= 4; n += 1) {
      const r = await env.beat(M, `qa2-obs-${kind}-${n}`);
      ok(r.deferred === true && r.reason === "unsafe-route" && r.banned !== true, `${kind} obs>0 refusal ${n}: ${JSON.stringify(r)}`);
      ok(env.state._lavaMold && env.state._lavaMold.ox === env.mold.ox && env.state._lavaMold.oz === env.mold.oz, `${kind} obs>0 keeps mold ${n}`);
      ok(!(Number(env.state._moldSiteBans?.[env.key]) > Date.now()), `${kind} obs>0 no site ban ${n}`);
    }
  }
  {
    const env = lavaEnv("preFeet", { idle: true });
    for (let n = 1; n <= 3; n += 1) await env.beat(M, `qa2-site1-${n}`);
    eq(env.state._lavaMoldDeferredFails["100,64,100"], 3, "site1 count 3");
    const mold2 = makeMold({ ox: 200, oz: 100 });
    env.state._lavaMold = mold2;
    const r = await env.beat(M, "qa2-site2-1");
    ok(r.banned !== true && env.state._lavaMold && env.state._lavaMold.ox === 200, "site2 not banned on first failure");
    eq([env.state._lavaMoldDeferredFails["200,64,100"], env.state._lavaMoldDeferredFails["100,64,100"]], [1, 3], "site counters isolated");
    ok(!env.state._moldSiteBans, "no site bans after switch");
  }
  for (const field of ["built", "dug", "i", "placed", "scooped"]) {
    const env = lavaEnv("preFeet", { idle: true, i: 0 });
    for (let n = 1; n <= 3; n += 1) await env.beat(M, `qa2-prog-${field}-pre${n}`);
    eq(env.state._lavaMoldDeferredFails["100,64,100"], 3, `${field}: pre count 3`);
    if (field === "i") env.mold.i = 1; else if (field === "placed") env.mold.placed = ["qa"]; else if (field === "scooped") env.mold.scooped = ["qa"]; else env.mold[field] = 1;
    const r1 = await env.beat(M, `qa2-prog-${field}-1`);
    ok(r1.banned !== true, `${field}: reset beat not banned`);
    eq(env.state._lavaMoldDeferredFails["100,64,100"], 1, `${field}: counter resets to 1 on progress`);
    ok(Boolean(env.state._lavaMold), `${field}: mold kept after reset`);
    await env.beat(M, `qa2-prog-${field}-2`); await env.beat(M, `qa2-prog-${field}-3`);
    eq(env.state._lavaMoldDeferredFails["100,64,100"], 3, `${field}: second run counts 3`);
    const r4 = await env.beat(M, `qa2-prog-${field}-4`);
    ok(r4.banned === true && env.state._lavaMold === undefined, `${field}: ban only on 4th new failure`);
  }
});

test("[QA-3] mold dig call-sites: most worn tool, lock restore, throw, iron guard and 0-use refusal", () => matrix({
  worn: () => qa3Worn(INT),
  lockFalse: () => qa3Lock(INT, false, false), lockTrue: () => qa3Lock(INT, true, false),
  throwFalse: () => qa3Lock(INT, false, true), throwTrue: () => qa3Lock(INT, true, true),
  onlyIron: () => qa3Refuse(INT, { onlyIron: true }, "onlyIron"),
  brokenStone: () => qa3Refuse(INT, { broken: true }, "brokenStone"),
  equipThrow: () => qa3Refuse(INT, { equip: "throw" }, "equipThrow"),
  equipSilent: () => qa3Refuse(INT, { equip: "silent" }, "equipSilent"),
}));

test("[QA-4] in-memory regressions must break the same passing behavioural assertions", async () => {
  await castA1(S); await castA2(S);
  const castSrc0 = show("6df3fb3", castPath);
  const guardLine = '    if (gbPreSpent && botCellKey(bot) !== candKey && altUnbanned()) return { ok: true, acted: false, cooled: false, nostall: true, reason: "speedrun-waypoint", message: "speedrun-cast: waypoint step in progress" };\n';
  const failRe = /if \(!used\.ok\) \{[\s\S]*?\n    \}\n/;
  ok(castSrc0.includes(guardLine) && failRe.test(castSrc0), "cast mutant anchors");
  const mutCast = await load(castPath, castSrc0.replace(guardLine, "").replace(failRe, 'if (!used.ok) return fail(`speedrun-cast: ${used.message}`);\n'));
  await assert.rejects(castA1(mutCast), /a1 cooled/);
  await assert.rejects(castA2(mutCast), /a2|a1 cooled/);

  await unsafeBanCheck(M, "preFeet"); await unsafeBanCheck(M, "early");
  const lavaSrc0 = show("6df3fb3", lavaPath), noteAnchor = "function moldNoteDeferredFailure(ctx, mold, bot) {";
  ok(lavaSrc0.includes(noteAnchor), "note mutant anchor");
  const mutLava = await load(lavaPath, lavaSrc0.replace(noteAnchor, noteAnchor + " return { n: 0, key: null, banned: false };"));
  await assert.rejects(unsafeBanCheck(mutLava, "preFeet"), /must ban on 4th|mold kept/);
  await assert.rejects(unsafeBanCheck(mutLava, "early"), /must ban on 4th|mold kept/);

  await qa3Worn(INT, ["soft"]);
  await qa3Refuse(INT, { onlyIron: true }, "onlyIron");
  const safeRe = /async function moldSafeDig\(bot, block\) \{[\s\S]*?\n\}/;
  const direct = 'async function moldSafeDig(bot, block) {\n  if (typeof bot?.dig !== "function") return { ok: false, why: "bot cannot dig" };\n  try { await bot.dig(block, true); return { ok: true }; } catch (err) { return { ok: false, why: err?.message || "dig threw" }; }\n}';
  ok(safeRe.test(lavaSrc0), "safeDig mutant anchor");
  const mutDig = await load(lavaPath, lavaSrc0.replace(safeRe, () => direct), "export { moldDigSoft, moldDigInterior, moldDigGrade, moldClearPourCell };");
  await assert.rejects(qa3Worn(mutDig, ["soft"]), /must dig with stone_pickaxe|qa3-worn|iron/);
  await assert.rejects(qa3Refuse(mutDig, { onlyIron: true }, "onlyIron"), /must not call bot\.dig|qa3-refuse|iron/);
});

test("[QA-5] immutable git audit dff5602..6df3fb3, protected functions, invariants and hygiene", async () => {
  const base = "dff5602", author = "6df3fb3", src = "agent/src/", ow = src + "stages/overworld/", nether = src + "stages/nether/";
  const cast = ow + "speedrun-cast.js", lava = ow + "lava-mold.js", port = ow + "portal.js";
  const stat = git("diff", "--numstat", base, author, "--", src).trim().split("\n").map((l) => l.split("\t"));
  const byPath = Object.fromEntries(stat.map(([a, d, p]) => [p, [Number(a), Number(d)]]));
  eq(Object.keys(byPath).sort(), [lava, cast].sort(), "exactly 2 src files");
  eq(byPath[cast], [14, 5], "cast numstat"); eq(byPath[lava], [57, 23], "lava numstat");
  ok(14 - 5 <= 25 && 57 - 23 <= 35, "net limits <= +25/+35");
  eq(git("diff", "--name-only", base, author).trim().split("\n").sort(), [lava, cast].sort(), "commit touches 2 files");
  // above :700 net 0 in speedrun-cast
  let oldL = 0, newL = 0, netAbove = 0;
  for (const ln of git("diff", "-U0", base, author, "--", cast).split("\n")) {
    let m;
    if ((m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(ln))) { oldL = +m[1]; newL = +m[2]; continue; }
    if (ln.startsWith("+") && !ln.startsWith("+++")) { if (newL < 700) netAbove += 1; newL += 1; }
    else if (ln.startsWith("-") && !ln.startsWith("---")) { if (oldL < 700) netAbove -= 1; oldL += 1; }
  }
  eq(netAbove, 0, "speedrun-cast above :700 net 0");
  const castSrc = show(author, cast), castApi = await load(cast, castSrc), castBase = await load(cast, show(base, cast));
  eq(castSrc.split("\n")[699].startsWith("export async function coolStarterPadStep("), true, "coolStarterPadStep at :700");
  eq(Object.keys(castApi).length, 18, "speedrun-cast 18 exports");
  eq(castSrc.match(/^import .*$/gm), ['import { Vec3 } from "vec3";'], "Vec3-only imports");
  const plan = castApi.SPEEDRUN_MOLD_PLAN;
  ok([plan, plan.frame, ...plan.frame, plan.phases, ...plan.phases].every(Object.isFrozen) && plan.frame.length > 0 && plan.phases.length > 0, "SPEEDRUN_MOLD_PLAN frozen");
  eq(JSON.stringify(plan), JSON.stringify(castBase.SPEEDRUN_MOLD_PLAN), "SPEEDRUN_MOLD_PLAN unchanged");
  const digLines = lavaSrcRows(show(author, lava));
  eq(digLines.map((x) => x[0]), [1453], "single bot.dig at :1453");
  eq(digLines[0][1].trim(), "await bot.dig(block, true);", "bot.dig call is moldSafeDig");
  // protected files and frozen files, all pinned to the author range
  const econ = nether + "economy-turbo.js";
  eq(git("diff", base, author, "--", port, ow + "shoreline.js", nether + "equipment.js", src + "combat-reflex.js", src + "clear-run.js", econ,
    src + "planner/goal-planner.js", nether + "expedition.js", src + "stepctl.js", src + "fire-utils.js", "agent/test/"), "", "0 diff protected/tests");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => src + n + ".js");
  for (const rev of ["875ed33", base]) eq(git("diff", rev, author, "--", ...frozen), "", `frozen vs ${rev}`);
  const names = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
  const functions = async (rev) => (await load(port, show(rev, port), "export const audited = {" + names.join(",") + "};")).audited;
  const before = await functions(base), afterFns = await functions(author);
  for (const name of names) {
    eq(typeof before[name], "function", name + " exists");
    eq(Function.prototype.toString.call(before[name]), Function.prototype.toString.call(afterFns[name]), name + " unchanged");
  }
  eq([lines(show(base, econ)), lines(show(author, econ))], [350, 350], "economy-turbo 350/350");
  // added lines audit: +71/-28, no seed coordinates
  const full = git("diff", "-U0", base, author, "--", src);
  const added = full.split("\n").filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1)), removed = full.split("\n").filter((l) => /^-(?!-)/.test(l));
  eq([added.length, removed.length], [71, 28], "author diff +71/-28");
  const delta = added.join("\n");
  assert.doesNotMatch(delta, /\b[xyz]\s*[:=]\s*-?\d/i);
  for (const seed of ["110,64,185", "111,63,190", "109,63,188", "104,66,188", "101,69,185", "108,61,186", "13,23"]) ok(!delta.includes(seed), "no seed coord " + seed);
  const triples = [...delta.matchAll(/(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d+(?:\.\d+)?/g)].map((m) => m[0]);
  eq(triples.filter((t) => t.split(",").some((n) => Math.abs(Number(n)) > 1)), [], "no added absolute coordinate triples");
  // self hygiene and ledger invariants
  const self = readFileSync(new URL(import.meta.url), "utf8");
  ok(lines(self) <= 550, "test file <= 550 lines: " + lines(self));
  assert.match(self, /\S\n$/, "clean EOF");
  assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/, "no trailing whitespace or real timers");
  eq(warnings, [], "0 warnings");
  ok(ledger.length > 0, "ledger populated");
  for (const b of ledger) ok(b.max <= 2 && b.count <= 2 && b.gotos <= 2 && b.wet === 0 && b.iron[0] === 0 && b.iron[1] === 0 && b.sneak === 0, "ledger " + JSON.stringify(b));
});
function lavaSrcRows(src) {
  const out = [];
  src.split("\n").forEach((ln, i) => { if (/bot\.dig\(/.test(ln)) out.push([i + 1, ln]); });
  return out;
}
