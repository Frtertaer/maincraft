// m2b68-qa independent adversarial suite for pinned author range 1df84d9..2b5c62a (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, ok = (b, m) => assert.ok(b, m), kk = (x, y, z) => `${x},${y},${z}`;
const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); };
let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
const noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.gotosMax <= 2, o.wet, o.iron, o.sneak, o.bal, o.listen], [true, true, true, 0, [0, 0], 0, true, 0], `${o.label} max=${o.max} count=${o.count} gotos=${o.gotosMax} wet=${o.wet} iron=${o.iron} sneak=${o.sneak} bal=${o.bal} listen=${o.listen}`); };
function suite(name, run) {
  test(name, async () => {
    const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } };
    await run(check); await settle();
    if (fails.length) assert.fail(fails.join("\n"));
  });
}

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
const EXPOSE = (s) => { for (const nm of ["reachStand", "useAt", "digAtCell", "buildStageStep", "scoopWaterAt"]) s = rep(s, `async function ${nm}(`, `export async function ${nm}(`); return s; };
async function loadMod(tag, transform = (s) => s) {
  const url = new URL(SURL.href + `?qa-m2b68-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: EXPOSE(transform(String(mod.source))) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const E = await loadMod("base");

const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (["air", "cave_air", "void_air", "water", "lava", "nether_portal"].includes(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: lvl, stateProperties: { level: lvl }, _properties: { level: String(lvl) } }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), LAVA = B("lava"), WATER = B("water"), CAVE = B("cave_air");
const FLUID = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT = /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const LAVA_RES = { ok: false, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" };
const TIMEOUT_RES = { ok: false, reason: "pathfinder_timeout", message: "goto timed out" };
const newSc = (over = {}) => ({ standBans: {}, waypointModeUntil: 0, waypointHopCap: 3, waypointSteps: 0, ...over });

function mkEnv({ blocks = new Map(), pos = [10.5, 64, 0.5], items = [], goto = null } = {}) {
  const C = { activate: 0, deactivate: 0, place: 0, dig: 0, writes: 0, activateBlock: 0, sneakTrue: 0, pours: 0, scoops: 0, gotoLog: [], wet: [], logs: [] };
  const at = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const inv = [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, ...items.map((i) => ({ ...i }))];
  const item = (n) => inv.find((i) => i.name === n), count = (n) => inv.filter((i) => i.name === n).reduce((s, i) => s + (Number(i.count) || 0), 0);
  const take = (n) => { const it = item(n); if (!it || (it.count || 0) < 1) return false; it.count -= 1; return true; };
  const give = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; inv.push(it); } it.count += 1; return it; };
  const iron0 = [inv[0].used || 0, inv[0].durabilityUsed || 0];
  let sim = 0; const bot = new EventEmitter();
  Object.assign(bot, {
    entity: { position: v(pos[0], pos[1], pos[2]), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true, effects: {} },
    health: 20, food: 20, inventory: { items: () => inv, slots: [] }, heldItem: null, _toolLock: false,
    getControlState: () => false, setControlState: (n, on) => { if (n === "sneak" && on) C.sneakTrue += 1; },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(at(x, y, z)), { position: v(x, y, z) }); },
    lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; },
  });
  bot.activateItem = async () => {
    C.activate += 1; const h = bot.heldItem?.name, pt = bot._aim; if (!pt) return true;
    const tx = Math.floor(pt.x), ty = Math.floor(pt.y), tz = Math.floor(pt.z), k = kk(tx, ty, tz), cur = at(tx, ty, tz);
    if (h === "water_bucket") {
      C.pours += 1; take("water_bucket"); give("bucket"); bot.heldItem = item("bucket"); blocks.set(k, WATER);
      for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) { const ox = tx + dx, oz = tz + dz; if (ox === Math.floor(bot.entity.position.x) && oz === Math.floor(bot.entity.position.z)) continue; blocks.set(kk(ox, ty - 1, oz), OBS); }
    } else if (h === "bucket" && cur.name === "water") { C.scoops += 1; blocks.set(k, AIR); take("bucket"); bot.heldItem = give("water_bucket"); }
    return true;
  };
  bot.deactivateItem = () => { C.deactivate += 1; };
  bot.placeBlock = async () => { C.place += 1; return true; };
  bot.dig = async () => { C.dig += 1; return true; };
  bot._client = { write: () => { C.writes += 1; } };
  bot.activateBlock = async () => { C.activateBlock += 1; return true; };
  const state = {}, budget = { count: 0, used: 0, max: 2 };
  const env = { bot, blocks, inv, item, count, state, budget, C, at, now: () => sim, listeners: () => bot.listenerCount("blockUpdate"), iron: () => { const it = item("iron_pickaxe") || {}; return [(it.used || 0) - iron0[0], (it.durabilityUsed || 0) - iron0[1]]; } };
  env.ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => C.logs.push(String(s)), sleep: async (ms) => { sim += ms; }, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: `bad ${cmd.type}` };
    C.gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    for (const yy of [ty, ty + 1]) { const q = at(tx, yy, tz); if (q.waterlogged || FLUID.test(q.name) || HOT.test(q.name)) C.wet.push(kk(tx, ty, tz)); }
    return goto ? await goto(cmd, env) : (b.entity.position = v(cmd.x, cmd.y, cmd.z), { ok: true, message: "arrived" });
  } };
  env.note = (label) => noteRun({ label, max: env.budget.max, count: env.budget.count, gotosMax: C.gotoLog.length, wet: C.wet.length, iron: env.iron(), sneak: C.sneakTrue, bal: C.activate === C.deactivate, listen: env.listeners() });
  return env;
}
function lineBfs(s, tgt) {
  const map = new Map(), dx = Math.sign(tgt.x - s.x), n = Math.abs(tgt.x - s.x); let prev = null;
  for (let i = 0; i <= n; i += 1) { const x = s.x + dx * i, key = kk(x, s.y, s.z); map.set(key, { x, y: s.y, z: s.z, key, hops: i, parent: prev }); prev = key; }
  return map;
}
function lakeEnv({ startX = 4.5, goto = null, items = [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }] } = {}) {
  const blocks = new Map(), sources = [];
  for (let x = 0; x <= 4; x += 1) for (let z = 0; z <= 2; z += 1) { blocks.set(kk(x, 40, z), LAVA); sources.push({ x, y: 40, z }); }
  blocks.set(kk(2, 41, 3), STONE);
  for (let x = -1; x <= 6; x += 1) blocks.set(kk(x, 40, 4), STONE);
  blocks.set(kk(2, 42, 3), CAVE);
  const env = mkEnv({ blocks, pos: [startX, 41, 4.5], items, goto });
  env.pool = { key: "qa-m2b68-lake", pos: { x: 2.5, y: 40, z: 2.5 }, sources };
  return env;
}
async function reachHit(mod, { hops = 2, target = { x: 6, y: 64, z: 0 }, startX = null, move = null, res = null, hazard = false, sc: scOver = null, items = [], blocks = new Map() } = {}) {
  const key = kk(target.x, target.y, target.z), sCell = { x: target.x - hops, y: target.y, z: target.z }, sx = startX == null ? sCell.x + 0.5 : startX;
  const env = mkEnv({ blocks, pos: [sx, target.y, target.z + 0.5], items, goto: (cmd, e) => { if (hazard) e.bot.entity.isInLava = true; if (move) e.bot.entity.position = v(move[0], move[1], move[2]); return res ? { ...res } : { ...TIMEOUT_RES }; } });
  const sc = newSc(scOver || {});
  const t0 = Date.now();
  const r = await mod.reachStand(env.bot, sc, target, null, env.ctx, lineBfs(sCell, target));
  const t1 = Date.now();
  return { r, sc, env, key, t0, t1 };
}
async function arrivalBoundary(mod) {
  const env = lakeEnv({ startX: 3.01, goto: () => { env.bot.entity.position = v(2.01, 41, 4.5); return { ...TIMEOUT_RES }; } });
  const r = await mod.executeSpeedrunCastStep(env.bot, env.state, env.pool, env.ctx, null, null);
  const good = r.ok === true && r.acted === true && r.reason === "speedrun-cool" && r.cooled === true && env.count("water_bucket") === 1;
  return { r, env, good };
}
async function closerBoundary(mod) {
  const target = { x: 6, y: 64, z: 0 }, sCellX = 4;
  const t = await reachHit(mod, { hops: 2, target, startX: sCellX + 0.01, move: [sCellX + 0.99, target.y, target.z + 0.5] });
  const good = t.r.ok === false && t.r.budget === true && t.r.moved === true && t.r.reason === "speedrun-waypoint" && t.sc.waypointSteps === 1 && t.sc.waypointHopCap === 1 && t.sc.standBans[t.key] === undefined;
  return { ...t, good };
}
async function lavaBoundary(mod) {
  const target = { x: 6, y: 64, z: 0 }, sCellX = 4;
  const t = await reachHit(mod, { hops: 2, target, startX: sCellX + 0.01, move: [target.x + 0.5, target.y, target.z + 0.5], res: LAVA_RES });
  const good = t.r.ok === true && t.r.acted === false && t.r.fallback === false && t.r.nostall === true && t.r.reason === "speedrun-lava" && t.sc.standBans[t.key] === undefined;
  return { ...t, good };
}

suite("[QA-1] arrival on short-hop timeout (hops 1..3): no false ban, waypoint reset, same-tick cool action", async (check) => {
  await check("(a) direct reachStand hops=1,2,3: timeout + botCellKey===key -> ok:true, no ban, waypointModeUntil/Steps/HopCap=0/0/3", async () => {
    for (const hops of [1, 2, 3]) {
      const target = { x: 6, y: 64, z: 0 };
      const t = await reachHit(E, { hops, target, move: [target.x + 0.5, target.y, target.z + 0.5] });
      eq([t.r.ok, t.sc.standBans[t.key], t.sc.waypointModeUntil, t.sc.waypointSteps, t.sc.waypointHopCap], [true, undefined, 0, 0, 3], `hops=${hops}`);
      eq([t.env.C.gotoLog.length, t.env.budget.count <= 2, t.env.C.wet.length, t.env.listeners(), t.env.C.activate], [1, true, 0, 0, 0], `hops=${hops} invariants`);
      t.env.note(`qa1a-h${hops}`);
    }
  });
  await check("(b) arrival with stale waypoint state (hops=1, wpActive) resets waypointModeUntil/Steps/HopCap to 0/0/3", async () => {
    const t = await reachHit(E, { hops: 1, move: [6.5, 64, 0.5], sc: { waypointModeUntil: Date.now() + 15000, waypointSteps: 5, waypointHopCap: 3 } });
    eq([t.r.ok, t.r.reason ?? null, t.sc.waypointModeUntil, t.sc.waypointSteps, t.sc.waypointHopCap, t.sc.standBans[t.key]], [true, null, 0, 0, 3, undefined], "stale waypoint reset");
    t.env.note("qa1b-reset");
  });
  await check("(c) executeSpeedrunCastStep cool hops=1,2,3: same-tick speedrun-cool, wb=1, newObs>0, 0 floor/pool bans", async () => {
    for (const hops of [1, 2, 3]) {
      const env = lakeEnv({ startX: 2 + hops + 0.5, goto: (cmd, e) => { e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...TIMEOUT_RES }; } });
      const r = await E.executeSpeedrunCastStep(env.bot, env.state, env.pool, env.ctx, null, null), sc = env.state._speedrunCast, m = /recovered=true newObs=(\d+)/.exec(env.C.logs.join("\n"));
      eq([r.ok, r.acted, r.fallback, r.reason, r.cooled, env.count("water_bucket"), m ? Number(m[1]) > 0 : false], [true, true, false, "speedrun-cool", true, 1, true], `cool hops=${hops}`);
      eq([Object.keys(sc.standBans).length, sc.waypointSteps, sc.waypointHopCap, sc.waypointModeUntil, env.C.pours, env.C.scoops], [0, 0, 3, 0, 1, 1], `cool hops=${hops} state`);
      env.note(`qa1c-cool-h${hops}`);
    }
  });
});

suite("[QA-2] closer on short-hop timeout (hops 1..3), 24-step cap and honest 90s ban on moved=false/wpSteps=24/no_path", async (check) => {
  await check("(a1) direct closer hops=1,2,3 (0.98m approach, not in key): waypoint, steps+1, hopCap=1, mode>now, 0 bans", async () => {
    for (const hops of [1, 2, 3]) {
      const target = { x: 6, y: 64, z: 0 }, sCellX = target.x - hops;
      const t = await reachHit(E, { hops, target, startX: sCellX + 0.01, move: [sCellX + 0.99, target.y, target.z + 0.5] });
      eq([t.r.ok, t.r.budget, t.r.moved, t.r.reason, t.r.message], [false, true, true, "speedrun-waypoint", "speedrun-cast: waypoint step in progress"], `closer hops=${hops}`);
      eq([t.sc.waypointSteps, t.sc.waypointHopCap, t.sc.waypointModeUntil > t.t0, t.sc.standBans[t.key]], [1, 1, true, undefined], `closer hops=${hops} sc`);
      t.env.note(`qa2a-direct-h${hops}`);
    }
  });
  await check("(a2) closer via executeSpeedrunCastStep cool: tick1 waypoint nostall, tick2 reaches stand -> speedrun-cool cooled:true wb=1", async () => {
    let n = 0;
    const env = lakeEnv({ startX: 4.5, goto: (cmd, e) => { n += 1; if (n === 1) { e.bot.entity.position = v(3.5, 41, 4.5); return { ...TIMEOUT_RES }; } e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; } });
    const r1 = await E.executeSpeedrunCastStep(env.bot, env.state, env.pool, env.ctx, null, null), sc = env.state._speedrunCast;
    eq([r1.ok, r1.acted, r1.fallback, r1.nostall, r1.reason], [true, true, false, true, "speedrun-waypoint"], "tick1 waypoint");
    eq([sc.waypointSteps, sc.waypointHopCap, sc.waypointModeUntil > Date.now(), sc.standBans["2,41,4"]], [1, 1, true, undefined], "tick1 sc");
    env.note("qa2a-cool-t1");
    const nb = { count: 0, used: 0, max: 2 }; env.ctx.gotoBudget = nb; env.budget = nb;
    const r2 = await E.executeSpeedrunCastStep(env.bot, env.state, env.pool, env.ctx, null, null), m = /recovered=true newObs=(\d+)/.exec(env.C.logs.join("\n"));
    eq([r2.ok, r2.acted, r2.fallback, r2.reason, r2.cooled, env.count("water_bucket"), m ? Number(m[1]) > 0 : false], [true, true, false, "speedrun-cool", true, 1, true], "tick2 cool");
    eq([Object.keys(sc.standBans).length, sc.waypointSteps, sc.waypointHopCap, sc.waypointModeUntil, env.C.pours], [0, 0, 3, 0, 1], "tick2 reset");
    env.note("qa2a-cool-t2");
  });
  await check("(b1) moved=false (0.0m and 0.1m): honest 90s ban, budget falsy, wp reset; coolStarterPadStep -> stand unreachable", async () => {
    for (const shift of [0, 0.1]) {
      const t = await reachHit(E, { hops: 2, move: [4.5 + shift, 64, 0.5] });
      const ban = t.sc.standBans[t.key];
      eq([t.r.ok, t.r.budget ?? null, t.r.reason, ban > t.t0 + 80000, ban <= t.t1 + 90000, t.sc.waypointModeUntil, t.sc.waypointHopCap, t.sc.waypointSteps], [false, null, "pathfinder_timeout", true, true, 0, 3, 0], `moved=${shift}`);
      t.env.note(`qa2b1-direct-${shift}`);
    }
    const env = lakeEnv({ startX: 4.5, goto: () => ({ ...TIMEOUT_RES }) });
    const sc0 = { poolKey: env.pool.key, site: null, siteKey: null, stage: "site", padCooled: false, padAttempts: 0, stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, lightTries: 0, waypointModeUntil: 0, waypointSteps: 0, waypointHopCap: 3 };
    env.state._speedrunCast = sc0;
    const r = await E.coolStarterPadStep(env.bot, env.state, env.pool, env.ctx, null, null);
    eq([r.ok, r.acted, r.message, sc0.standBans["2,41,4"] > Date.now() + 80000, env.C.activate], [false, false, "speedrun-cast: stand unreachable", true, 0], "b1 cool");
    env.note("qa2b1-cool");
  });
  await check("(b2) wpSteps=24 cap exhausted even with 0.98m approach: no waypoint, honest 90s ban, steps stay 24", async () => {
    const target = { x: 6, y: 64, z: 0 }, sCellX = 4;
    const t = await reachHit(E, { hops: 2, target, startX: sCellX + 0.01, move: [sCellX + 0.99, target.y, target.z + 0.5], sc: { waypointSteps: 24 } });
    const ban = t.sc.standBans[t.key];
    eq([t.r.ok, t.r.reason, t.r.reason === "speedrun-waypoint", ban > t.t0 + 80000, t.sc.waypointSteps, t.sc.waypointHopCap, t.sc.waypointModeUntil], [false, "pathfinder_timeout", false, true, 24, 3, 0], "wpSteps=24");
    t.env.note("qa2b2");
  });
  await check("(b3) non-timeout no_path even at arrival or closer: no timeout branch, honest 90s ban", async () => {
    const target = { x: 6, y: 64, z: 0 }, sCellX = 4, noPath = { ok: false, reason: "no_path", message: "no path found" };
    for (const [label, move] of [["arrival", [target.x + 0.5, target.y, target.z + 0.5]], ["closer", [sCellX + 0.99, target.y, target.z + 0.5]]]) {
      const t = await reachHit(E, { hops: 2, target, startX: sCellX + 0.01, move, res: noPath });
      const ban = t.sc.standBans[t.key];
      eq([t.r.ok, t.r.reason, t.r.budget ?? null, ban > t.t0 + 80000, t.sc.waypointSteps, t.sc.waypointHopCap, t.sc.waypointModeUntil], [false, "no_path", null, true, 0, 3, 0], `no_path ${label}`);
      t.env.note(`qa2b3-${label}`);
    }
  });
});

suite("[QA-3] CRITICAL: speedrun-lava reason / isLavaHazardNow on every reachStand call-site - 0 actions, 0 bans, cast state kept", async (check) => {
  await check("(a1) reachStand res.reason=speedrun-lava while isLavaHazardNow=false (arrival & closer): lavaAbort, 0 ban, state untouched", async () => {
    const target = { x: 6, y: 64, z: 0 }, sCellX = 4;
    for (const [label, move] of [["arrival", [target.x + 0.5, target.y, target.z + 0.5]], ["closer", [sCellX + 0.99, target.y, target.z + 0.5]]]) {
      const t = await reachHit(E, { hops: 2, target, startX: sCellX + 0.01, move, res: LAVA_RES });
      eq([t.r.ok, t.r.acted, t.r.fallback, t.r.nostall, t.r.reason, t.r.message], [true, false, false, true, "speedrun-lava", "speedrun-cast: aborted (in lava / rescue active)"], `lava ${label}`);
      eq([t.sc.standBans[t.key], t.sc.waypointModeUntil, t.sc.waypointSteps, t.sc.waypointHopCap, t.env.bot.entity.isInLava ?? false], [undefined, 0, 0, 3, false], `lava ${label} sc`);
      t.env.note(`qa3a-reach-${label}`);
    }
  });
  await check("(a2) useAt call-site: res.reason=speedrun-lava + botCellKey===key -> 0 click/activate/write/place/dig, 0 ban", async () => {
    const env = mkEnv({ pos: [4.5, 64, 0.5], items: [{ name: "water_bucket", count: 1 }], goto: (cmd, e) => { e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...LAVA_RES }; } });
    const sc = newSc();
    const r = await E.useAt(env.bot, sc, [{ cell: { x: 5, y: 64, z: 0, key: "5,64,0" } }], "water_bucket", null, env.ctx, null, lineBfs({ x: 4, y: 64, z: 0 }, { x: 5, y: 64, z: 0 }));
    eq([r.ok, r.acted, r.fallback, r.nostall, r.reason], [true, false, false, true, "speedrun-lava"], "useAt lava");
    eq([env.C.activate, env.C.deactivate, env.C.writes, env.C.activateBlock, env.C.place, env.C.dig, Object.keys(sc.standBans).length], [0, 0, 0, 0, 0, 0, 0], "useAt 0 actions");
    env.note("qa3a-useAt");
  });
  await check("(a3) digAtCell, buildStageStep (place) and scoopWaterAt call-sites: 0 dig/place/activate, lava abort, 0 ban", async () => {
    const runs = [];
    { const blocks = new Map([[kk(6, 64, 0), STONE]]); const env = mkEnv({ blocks, pos: [6.5, 63.5, 0.5], goto: (cmd, e) => { e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...LAVA_RES }; } }); const sc = newSc(); const r = await E.digAtCell(env.bot, sc, { x: 6, y: 64, z: 0 }, env.ctx, null, lineBfs({ x: 4, y: 64, z: 0 }, { x: 5, y: 64, z: 0 })); runs.push(["dig", { r, sc, env, bad: [env.C.dig, env.C.place, env.C.activate] }]); }
    { const blocks = new Map([[kk(0, 59, 0), STONE]]); const env = mkEnv({ blocks, pos: [0.5, 60.5, 0.5], goto: (cmd, e) => { e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...LAVA_RES }; } }); const sc = newSc(), site = { ox: 0, oy: 60, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, key: "qa-site", blockedKeys: new Set() }; const r = await E.buildStageStep(env.bot, sc, site, env.ctx, null, lineBfs({ x: 2, y: 60, z: 0 }, { x: 1, y: 60, z: 0 }), () => {}); runs.push(["build", { r, sc, env, bad: [env.C.place, env.C.activate, env.C.dig] }]); }
    { const blocks = new Map([[kk(6, 64, 0), WATER]]); const env = mkEnv({ blocks, pos: [9.5, 64, 0.5], items: [{ name: "bucket", count: 1 }], goto: (cmd, e) => { e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...LAVA_RES }; } }); const sc = newSc(), bfs = new Map([[kk(8, 64, 0), { x: 8, y: 64, z: 0, key: kk(8, 64, 0), hops: 0, parent: null }]]); const r = await E.scoopWaterAt(env.bot, sc, { x: 6, y: 64, z: 0, key: kk(6, 64, 0) }, v(6.5, 64.5, 0.5), env.ctx, null, bfs); runs.push(["scoop", { r, sc, env, bad: [env.C.activate, env.C.place, env.C.dig] }]); }
    for (const [label, t] of runs) {
      eq([t.r.ok, t.r.acted, t.r.fallback, t.r.nostall, t.r.reason], [true, false, false, true, "speedrun-lava"], `${label} lava`);
      eq([...t.bad, Object.keys(t.sc.standBans).length], [0, 0, 0, 0], `${label} 0 actions/bans`);
      t.env.note(`qa3a-${label}`);
    }
  });
  await check("(a4) executeSpeedrunCastStep cool: res.reason=speedrun-lava at arrival -> lavaAbort, 0 clicks, 0 bans, state._speedrunCast kept", async () => {
    const env = lakeEnv({ startX: 4.5, goto: (cmd, e) => { e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...LAVA_RES }; } });
    const sc0 = { poolKey: env.pool.key, site: null, siteKey: null, stage: "site", padCooled: false, padAttempts: 0, stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, lightTries: 0, waypointModeUntil: 0, waypointSteps: 0, waypointHopCap: 3 };
    env.state._speedrunCast = sc0;
    const r = await E.executeSpeedrunCastStep(env.bot, env.state, env.pool, env.ctx, null, null);
    eq([r.ok, r.acted, r.fallback, r.nostall, r.reason], [true, false, false, true, "speedrun-lava"], "cool lava");
    eq([env.state._speedrunCast === sc0, Object.keys(sc0.standBans).length, sc0.padAttempts, env.state._speedrunBannedSites === undefined, env.C.pours, env.C.scoops, env.C.place, env.C.dig, env.C.writes], [true, 0, 0, true, 0, 0, 0, 0, 0], "cool state/actions");
    env.note("qa3a-cool");
  });
  await check("(b) isLavaHazardNow=true on timeout (arrival/closer reachStand + useAt hazard during goto): immediate lava abort, 0 actions/bans", async () => {
    const target = { x: 6, y: 64, z: 0 }, sCellX = 4;
    for (const [label, move] of [["arrival", [target.x + 0.5, target.y, target.z + 0.5]], ["closer", [sCellX + 0.99, target.y, target.z + 0.5]]]) {
      const t = await reachHit(E, { hops: 2, target, startX: sCellX + 0.01, move, res: TIMEOUT_RES, hazard: true });
      eq([t.r.ok, t.r.acted, t.r.fallback, t.r.nostall, t.r.reason], [true, false, false, true, "speedrun-lava"], `hazard ${label}`);
      eq([t.sc.standBans[t.key], t.sc.waypointModeUntil, t.sc.waypointSteps, t.sc.waypointHopCap], [undefined, 0, 0, 3], `hazard ${label} sc`);
      t.env.note(`qa3b-reach-${label}`);
    }
    const env = mkEnv({ pos: [4.5, 64, 0.5], items: [{ name: "water_bucket", count: 1 }], goto: (cmd, e) => { e.bot.entity.isInLava = true; e.bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ...TIMEOUT_RES }; } });
    const sc = newSc();
    const r = await E.useAt(env.bot, sc, [{ cell: { x: 5, y: 64, z: 0, key: "5,64,0" } }], "water_bucket", null, env.ctx, null, lineBfs({ x: 4, y: 64, z: 0 }, { x: 5, y: 64, z: 0 }));
    eq([r.ok, r.acted, r.nostall, r.reason, env.C.activate, env.C.writes, Object.keys(sc.standBans).length], [true, false, true, "speedrun-lava", 0, 0, 0], "hazard useAt");
    env.note("qa3b-useAt");
  });
});

suite("[QA-4] in-memory negative control for all 3 key fixes (baseline PASS -> mutant FAIL)", async (check) => {
  await check("(a) disable arrival branch (:414) -> arrival boundary cool FAILS (ban + stand unreachable instead of speedrun-cool)", async () => {
    const base = await arrivalBoundary(E); ok(base.good, `baseline arrival boundary must cool: ${JSON.stringify(base.r)}`);
    const M = await loadMod("mut-arrival", (s) => rep(s, `if (botCellKey(bot) === key && !isLavaHazardNow(bot))`, `if (false)`)), m = await arrivalBoundary(M);
    ok(!m.good, `mutant must fail: ${JSON.stringify(m.r)}`);
    eq([m.r.ok, m.r.reason, /stand unreachable/.test(String(m.r.message || "")), m.env.C.activate], [false, "speedrun-no-site", true, 0], "mutant a evidence");
  });
  await check("(b) disable closer branch (:414) -> closer FAILS (stand banned instead of speedrun-waypoint)", async () => {
    const base = await closerBoundary(E); ok(base.good, `baseline closer must waypoint: ${JSON.stringify(base.r)}`);
    const M = await loadMod("mut-closer", (s) => rep(s, `beforeDist - afterDist >= 0.25`, `false`)), m = await closerBoundary(M);
    ok(!m.good, `mutant must fail: ${JSON.stringify(m.r)}`);
    ok(m.sc.standBans[m.key] > Date.now() + 80000 && m.r.reason === "pathfinder_timeout" && !m.r.budget, `mutant b must ban: ban=${m.sc.standBans[m.key]} r=${JSON.stringify(m.r)}`);
  });
  await check("(c) disable post-goto lava guard (:409) -> lava arrival FAILS (no immediate lavaAbort, stand banned)", async () => {
    const base = await lavaBoundary(E); ok(base.good, `baseline lava must abort: ${JSON.stringify(base.r)}`);
    const M = await loadMod("mut-lava", (s) => rep(s, `if (res?.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort();`, `if (false) return lavaAbort();`)), m = await lavaBoundary(M);
    ok(!m.good, `mutant must fail: ${JSON.stringify(m.r)}`);
    ok(m.r.ok === false && m.sc.standBans[m.key] > Date.now() + 80000, `mutant c must ban: r=${JSON.stringify(m.r)} ban=${m.sc.standBans[m.key]}`);
  });
});

const ANCHORS = [
  "const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10",
  "if (sc.stalls >= 3) return await escalateSpeedrun", "bot._toolLock = hadLock", "for (const yy of [y - 1, y, y + 1])",
  "let rimWater = false; if (path && hops > 1)", "if (path && hops > 1 && rimWater)", "if (b && (b.waterlogged || WATER_RE.test(bname(b)))) rimWater = true;",
  "new Vec3(path[1].x + 0.5, path[1].y, path[1].z + 0.5)", 'reason: "speedrun-waypoint", message: "speedrun-cast: rim step in progress"',
  "const wpReady = !!(wpActive && path && wpSteps < 24 && hops > 1 && (hops > 3 || wpHop === 1));",
  "const consumedPending = invWater < preWater && invWater === 0 && !pending && !WATER_RE.test(bname(act));",
  "if (invWater >= 1 && i + 1 < picks.length) continue;", "if (picks.length === 1 && invWater >= 1 && i + 1 < 2) continue;",
  "if (invWater >= preWater && invWater >= 1) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))", "await pause(ctx, 240)",
  "waitWaterSource(bot, tgt, ctx, 1200, 120)", "maxMs = 1200, stepMs = 120", "recovered=false", "recovered=true", "pickVisibleWaterAim", "|| !pickVisibleWaterAim",
  "phase0SealCell", "out.truncated = head < queue.length;", "[speedrun] cool miss border=", "const pts =", "slice(0, 3)",
  "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", "clearMoveControls(bot);",
  "async function clickUseItem(bot, pt, ctx)", "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }",
  "function predictedWaterKeys(bot, site, ph) {", "const shore = safe.filter((s) => s.y <= wc.y);", "scoopRayHit", "scoopAimPoints", "scoopAimVisible",
  "Date.now() + 45000", "attempts >= 4", "newObs >= 8 || (newObs >= 6 && maxFlowDist >= 3 && elapsed + stepMs >= 900)",
  "(fluidLevel(b) > 0 || (dx === 0 && dz === 0))", "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"',
  "if (hopCap > 1) { sc.waypointHopCap = 1; continue; }", "PORTAL_LIT via speedrun-cast", "no dry lighting stance",
  "frame complete, interior dry, front lip removed", 'if (res?.reason === "speedrun-cast: all scoop stands refused" && gbSpent) return budgetStop(null);'
];

suite("[QA-5] immutable git audit 1df84d9..2b5c62a, versions/anchors, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }), base = "1df84d9", author = "2b5c62a";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
  await check("(a) pinned 1 file +3/-3 (net 0<=4), 817 lines, :700 coolStarterPadStep, Vec3-only, 18 exports, MOLD/anchors, 0 diff protected/frozen/tests, no seed/4.2/sneak", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon", "branch");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["3", "3", cast]], "only speedrun-cast +3/-3");
    ok(3 - 3 === 0 && 0 <= 4, "net 0 <= +4");
    const src = git("show", `${author}:${cast}`), bsrc = git("show", `${base}:${cast}`), L = src.split("\n"), n = lines(src);
    eq([n], [817], "wc 817");
    ok(L[699].startsWith("export async function coolStarterPadStep("), "coolStarterPadStep at :700");
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), ['import { Vec3 } from "vec3";'], "Vec3-only import");
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort(), "18 exports"); ok(names.length === 18, "18 exports count");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(src), planLit(bsrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]], "MOLD shape");
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN frozen");
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1)), removed = dU0.filter((l) => /^-(?!-)/.test(l)).map((l) => l.slice(1));
    eq([added.length, removed.length], [3, 3], "hunk +3/-3 audited");
    const addTxt = added.join("\n"), remTxt = removed.join("\n");
    for (const tok of ["const beforeDist = Math.hypot(me.x - cell.x - 0.5, me.y - cell.y, me.z - cell.z - 0.5)", `if (res?.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort();`, "if (isTimeoutReason(res) && hops <= 3)", "if (botCellKey(bot) === key && !isLavaHazardNow(bot))", "beforeDist - afterDist >= 0.25", "sc.waypointSteps = wpSteps + 1", "sc.waypointModeUntil = Date.now() + 15000", "sc.waypointHopCap = 1", "sc.standBans[key] = Date.now() + 90000"]) ok(addTxt.includes(tok), `added missing ${tok.slice(0, 60)}`);
    for (const tok of ["const res = await speedrunGoto(bot, { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 }, runAction, ctx, { range: 0.55, timeoutMs: 4000 });", `return { ok: false, message: res.message || "goto refused", reason: res.reason };`]) ok(remTxt.includes(tok), `removed missing ${tok.slice(0, 60)}`);
    for (const tok of ANCHORS) ok(src.includes(tok), `anchor missing: ${tok.slice(0, 70)}`);
    for (const bad of ["4.2", "sneak = true", "waitForTicks", "111,64,188", "110,64,188", "109,63,188", "110,61,186", "110,62,186", "109,61,189", "13,23", "14,24"]) ok(!addTxt.includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(addTxt, /\b(?:[1-9]\d+|\d{2,})\s*,\s*\d+\s*,\s*\d+\b/);
    assert.doesNotMatch(addTxt, /\b\d+\s*,\s*\d+\b/);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/stages/nether/equipment.js", econ, "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", `untouched ${f}`);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}..${author}`);
  });
  await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only", async () => {
    ok(ledger.length >= 20, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.gotosMax <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, true, 0, [0, 0], 0, true, 0], e.label);
    await settle(); eq(warnings, [], "0 warnings");
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    ok(n <= 520, `wc ${n} <= 520`); ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"2b5c62a"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
