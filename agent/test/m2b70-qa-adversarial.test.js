// m2b70-qa independent adversarial suite for pinned author range e7f4164..c99a376 (TEMP_SAME_FAMILY_QA)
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
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); };
let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [], note = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron, o.sneak], [true, true, 0, [0, 0], 0], `${o.label} max=${o.max} count=${o.count} wet=${o.wet} iron=${o.iron} sneak=${o.sneak}`); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const repo = new URL("../../", import.meta.url), git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }), base = "e7f4164", author = "c99a376";
const PURL = new URL("../src/stages/overworld/portal.js", import.meta.url), SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
async function loadMod(url, tag, transform, tail = "") {
  const q = new URL(url.href + `?qa-m2b70-${tag}`), body = `${(transform || ((s) => s))(readFileSync(url, "utf8"))}${tail}`;
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); return id === q.href ? { ...mod, source: body } : mod; } });
  try { return await import(q.href); } finally { hook.deregister(); }
}
const loadPortal = (tag, transform) => loadMod(PURL, tag, transform, "\nexport { runLavaMold };");
const P = await loadPortal("base");
const S = await import(SURL);

const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (["air", "cave_air", "void_air", "water", "lava", "flowing_lava", "nether_portal", "short_grass", "oak_leaves", "fire", "soul_fire"].includes(name) ? "empty" : "block"), waterlogged: !!o.wl, skyLight: o.sky ?? 0, metadata: lvl, stateProperties: { level: lvl }, _properties: { level: String(lvl) } }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air", { sky: 15 }), STONE = B("stone"), LAVA = B("lava"), WATER = B("water"), CAVE = B("cave_air"), OBS = B("obsidian");

function mkEnv({ blocks = new Map(), pos = [0.5, 64, 0.5], gotoMode = "arrive", entities = {}, pour = false } = {}) {
  const C = { gotos: [], wet: [], logs: [], sneak: 0, mode: gotoMode }, inv = [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "cobblestone", count: 64 }, { name: "flint_and_steel", count: 1 }, { name: "water_bucket", count: 1 }, { name: "bucket", count: 1 }], iron0 = [inv[0].used, inv[0].durabilityUsed];
  const item = (n) => inv.find((i) => i.name === n), take = (n) => { const it = item(n); if (!it || (it.count || 0) < 1) return false; it.count -= 1; return true; }, give = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; inv.push(it); } it.count += 1; return it; }, count = (n) => inv.filter((i) => i.name === n).reduce((s, i) => s + (Number(i.count) || 0), 0);
  const at = (x, y, z) => blocks.get(kk(x, y, z)) ? { ...blocks.get(kk(x, y, z)), position: v(x, y, z) } : { ...AIR, position: v(x, y, z) };
  const bot = new EventEmitter();
  Object.assign(bot, { username: "qa", entity: { id: 1000, name: "player", type: "player", position: v(...pos), velocity: v(0, 0, 0), onGround: true, yaw: 0, pitch: 0, height: 1.8, eyeHeight: 1.62, effects: {}, isValid: true }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, health: 20, food: 20, oxygenLevel: 20, time: { timeOfDay: 6000, age: 1 }, quickBarSlot: 0, heldItem: null, inventory: { items: () => inv, slots: [] }, players: {}, entities: { 1000: null, ...entities }, states: {}, blockAt: (p) => at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)), findBlock: () => null, findBlocks: () => [], lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; }, attack: async () => {}, deactivateItem: () => true, consume: async () => {}, toss: async () => {}, tossStack: async () => {}, dig: async () => true, placeBlock: async () => true, pathfinder: { movements: { canDig: false }, setGoal(g) { this.goal = g; } } });
  bot.heldItem = inv[0]; bot.entities[1000] = bot.entity;
  bot.activateItem = async () => { const h = bot.heldItem?.name, pt = bot._aim; if (!pt) return true; const tx = Math.floor(pt.x), ty = Math.floor(pt.y), tz = Math.floor(pt.z), k = kk(tx, ty, tz), cur = at(tx, ty, tz); if (h === "water_bucket") { if (!pour) return true; take("water_bucket"); give("bucket"); bot.heldItem = item("bucket"); blocks.set(k, WATER); for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) { const ox = tx + dx, oz = tz + dz; if (Math.floor(bot.entity.position.x) === ox && Math.floor(bot.entity.position.z) === oz) continue; blocks.set(kk(ox, ty - 1, oz), OBS); } } else if (h === "bucket" && cur.name === "water") { blocks.set(k, AIR); take("bucket"); bot.heldItem = give("water_bucket"); } return true; };
  bot.setControlState = (n, on) => { if (n === "sneak" && on) C.sneak += 1; bot.states[n] = !!on; }; bot.getControlState = (n) => !!bot.states[n]; bot.clearControlStates = () => { for (const k of Object.keys(bot.states)) bot.states[k] = false; };
  const state = {}, budget = { count: 0, used: 0, max: 2 };
  const ctx = { state, mcData: {}, gotoBudget: budget, log: (s) => C.logs.push(String(s)), sleep: async () => {}, control: null, token: null, executeAction: async (b, cmd) => { if (cmd.type === "goto") { C.gotos.push({ x: cmd.x, y: cmd.y, z: cmd.z }); if (C.mode === "timeout") return { ok: false, reason: "pathfinder_timeout", message: "goto timed out" }; const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z); for (const yy of [ty, ty + 1]) { const q = at(tx, yy, tz); if (q.waterlogged || /^(water|flowing_water|lava|flowing_lava)$/.test(q.name)) C.wet.push(kk(tx, yy, tz)); } b.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; } if (cmd.type === "equip") { const it = item(cmd.item); if (it) { b.heldItem = it; return { ok: true }; } return { ok: false }; } if (cmd.type === "dig" || cmd.type === "place") return { ok: true }; return { ok: false }; } };
  const snap = (label, b = budget) => ({ label, max: b.max, count: b.count, wet: C.wet.length, iron: [inv[0].used - iron0[0], inv[0].durabilityUsed - iron0[1]], sneak: C.sneak });
  return { bot, state, ctx, budget, C, inv, count, at, snap, blocks };
}
const lakeArena = (blocks, ax, az) => { for (let x = ax; x <= ax + 4; x += 1) for (let z = az; z <= az + 2; z += 1) blocks.set(kk(x, 63, z), LAVA); blocks.set(kk(ax + 2, 64, az + 3), STONE); blocks.set(kk(ax + 2, 65, az + 3), CAVE); for (let x = ax - 1; x <= ax + 6; x += 1) blocks.set(kk(x, 63, az + 4), STONE); };
const arenaPool = (key, ax, az, shore) => { const sources = []; for (let x = ax; x <= ax + 4; x += 1) for (let z = az; z <= az + 2; z += 1) sources.push({ x, y: 63, z }); return { key, pos: { x: ax + 2.5, y: 63, z: az + 1.5 }, shore, count: sources.length, accessible: sources.length, sources }; };
const zombies = (bx, bz) => ({ 1: { id: 1, name: "zombie", type: "mob", position: v(bx + 2, 64, bz), velocity: v(0, 0, 0), isValid: true }, 2: { id: 2, name: "zombie", type: "mob", position: v(bx + 2, 64, bz + 1), velocity: v(0, 0, 0), isValid: true }, 3: { id: 3, name: "zombie", type: "mob", position: v(bx + 2, 64, bz - 1), velocity: v(0, 0, 0), isValid: true } });
const qa1aEnv = () => { const blocks = new Map(); lakeArena(blocks, 9, -3); blocks.set(kk(0, 63, 0), STONE); blocks.set(kk(13, 63, 0), WATER); return { env: mkEnv({ blocks, pos: [0.5, 64, 0.5], gotoMode: "arrive", pour: true }), pool: arenaPool("qa-lakeA", 9, -3, { x: 18.5, y: 64, z: 0.5 }) }; };
const qa1bEnv = () => { const blocks = new Map(); lakeArena(blocks, 9, -3); blocks.set(kk(14, 63, 0), WATER); return { env: mkEnv({ blocks, pos: [13.5, 64, 1.5], gotoMode: "timeout" }), pool: arenaPool("qa-lakeB", 9, -3, { x: 27.5, y: 64, z: 1.5 }) }; };
const qa1cEnv = () => { const blocks = new Map(); lakeArena(blocks, -4, -4); for (const x of [12, 13, 14]) blocks.set(kk(x, 63, 1), STONE); blocks.set(kk(1, 63, -1), WATER); return { env: mkEnv({ blocks, pos: [0.5, 64, 0.5], gotoMode: "timeout", entities: zombies(0.5, 0.5), pour: true }), pool: arenaPool("qa-lakeC", -4, -4, { x: 17.5, y: 64, z: 0.5 }) }; };
const qa1dEnv = () => { const blocks = new Map(); lakeArena(blocks, -4, -4); return { env: mkEnv({ blocks, pos: [0.5, 64, 0.5], gotoMode: "timeout", entities: zombies(0.5, 0.5) }), pool: arenaPool("qa-lakeD", -4, -4, { x: 28.5, y: 64, z: 0.5 }) }; };
const distXZ = (p, q) => Math.hypot(Number(p.x) - Number(q.x), Number(p.z) - Number(q.z));

suite("[QA-1] portal 12m approach, 12..20m handoff, no approach<->speedrun ping-pong, 2-fail recovery", async (check) => {
  await check("(a) before=18: dry hop to <=12m, next tick executeSpeedrunCastStep cool, 0 bans", async () => {
    const { env, pool } = qa1aEnv();
    const r1 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: env.budget }); await settle();
    eq([r1.status, r1.reason, env.C.gotos.length, env.budget.count], ["acted", "seek-lava-pool", 1, 1], "tick1 hop");
    ok(String(r1.message || "").includes("approaching accessible lava shore"), "tick1 approach message");
    const b2 = distXZ(env.bot.entity.position, pool.shore); ok(b2 <= 12, `before2=${b2}`);
    const n1 = env.C.logs.length;
    const r2 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: env.budget }); await settle();
    eq([r2.reason, r2.cooled, env.count("water_bucket"), env.C.gotos.length], ["speedrun-cool", true, 1, 2], "tick2 execute");
    ok(!env.C.logs.slice(n1).some((l) => /\[pool\] approach/.test(l)), "tick2 must not re-enter approach");
    eq([Number(env.state._portalPoolBans?.[pool.key]) > Date.now(), env.state._portalPoolApproach?.[pool.key] || 0], [false, 0], "no pool ban/fail");
    ok(env.C.logs.some((l) => /newObs=[1-9]/.test(l)), "newObs>0");
    note(env.snap("qa1a"));
  });
  await check("(b) before=14 !hop: immediate handoff (0 ban); nostall speedrun-waypoint leaves _speedrunCast at 14m; next tick no ping-pong", async () => {
    const { env, pool } = qa1bEnv();
    const r1 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: env.budget }); await settle();
    eq([r1.nostall, r1.reason, Boolean(env.state._speedrunCast), env.budget.count], [true, "speedrun-waypoint", true, 1], "tick1 handoff");
    ok(env.C.logs.some((l) => /failed 1\/2 — handing off to speedrun-cast/.test(l)), "handoff log");
    eq([Number(env.state._portalPoolBans?.[pool.key]) > Date.now(), env.state._portalPoolApproach?.[pool.key] || 0, env.state._portalPoolApproachBans?.[pool.key] || 0], [false, 0, 0], "0 ban on handoff");
    const b1 = distXZ(env.bot.entity.position, pool.shore); eq(b1, 14, "bot stays at 14m");
    const n1 = env.C.logs.length;
    const r2 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: env.budget }); await settle();
    eq([r2.nostall, r2.reason, env.budget.count], [true, "speedrun-waypoint", 2], "tick2 still execute");
    ok(!env.C.logs.slice(n1).some((l) => /approach|handing off/.test(l)), "tick2 must not return to approach");
    eq([env.state._portalPoolApproach?.[pool.key] || 0, Number(env.state._portalPoolBans?.[pool.key]) > Date.now()], [0, false], "no ping-pong state");
    const b2 = distXZ(env.bot.entity.position, pool.shore); ok(b2 > 12 && b2 <= 20, `before2=${b2}`);
    note(env.snap("qa1b"));
  });
  await check("(c) before=17 hop exists but no progress: fail 1 rotates (no handoff), fail 2 hands off, clears fails, 0 ban", async () => {
    const { env, pool } = qa1cEnv(), b1 = { count: 0, used: 0, max: 2 }, b2 = { count: 0, used: 0, max: 2 };
    const r1 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: b1 }); await settle();
    eq([r1.status, r1.reason, env.state._portalPoolApproach?.[pool.key], Boolean(env.state._speedrunCast), Number(env.state._portalPoolBans?.[pool.key]) > Date.now()], ["waiting", "seek-lava-pool-defense", 1, false, false], "tick1 first fail");
    ok(env.C.logs.some((l) => /failed 1\/2 — rotating/.test(l)) && !env.C.logs.some((l) => /handing off/.test(l)), "tick1 rotation log");
    const r2 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: b2 }); await settle();
    eq([r2.nostall, r2.reason, Boolean(env.state._speedrunCast), env.state._portalPoolApproach?.[pool.key] || 0, Number(env.state._portalPoolBans?.[pool.key]) > Date.now()], [true, "speedrun-waypoint", true, 0, false], "tick2 handoff+clear");
    ok(env.C.logs.some((l) => /failed 2\/2 — handing off to speedrun-cast/.test(l)) && !env.C.logs.some((l) => /banned/.test(l)), "tick2 handoff log, no ban");
    eq([b1.count, b2.count], [1, 2], "per-tick goto budget <=2");
    note(env.snap("qa1c-1", b1)); note(env.snap("qa1c-2", b2));
  });
  await check("(d) before=28 !hop: no false handoff, seeks instead (0 goto/0 ban)", async () => {
    const { env, pool } = qa1dEnv();
    const r1 = await P.runLavaMold(env.bot, env.ctx, pool, { active: false, gotoBudget: env.budget }); await settle();
    eq([r1.status, r1.reason, env.C.gotos.length, env.budget.count], ["waiting", "seek-lava-pool-defense", 0, 0], "far !hop seeks");
    eq([Boolean(env.state._speedrunCast), env.state._portalPoolApproach?.[pool.key] || 0, Number(env.state._portalPoolBans?.[pool.key]) > Date.now()], [false, 0, false], "no handoff/no ban");
    ok(!env.C.logs.some((l) => /approach|handing off/.test(l)), "no approach log");
    note(env.snap("qa1d"));
  });
});

const USE_A = 'const preWater = itemCount(bot, "water_bucket"), used = await useAt(bot, sc, [{ cell: cand.stand }], "water_bucket", cand.border.face, ctx, runAction, bfs, { ref: cand.border, target: tgt });';
const instr = (s) => rep(rep("const __qa = { caps: [], use: [] };\n" + s + "\nexport { __qa };", "export function speedrunBfsReachable(bot, from, maxNodes = 420) {", "export function speedrunBfsReachable(bot, from, maxNodes = 420) { __qa.caps.push(maxNodes);"), USE_A, 'const preWater = itemCount(bot, "water_bucket"), used = await useAt(bot, sc, [{ cell: cand.stand }], "water_bucket", cand.border.face, ctx, runAction, (__qa.use.push({ size: bfs.size, trunc: !!bfs.truncated, stand: cand.stand.key }), bfs), { ref: cand.border, target: tgt });');
const SI = await loadMod(SURL, "si", instr);
function mkSEnv({ blocks, pos }) {
  const C = { gotos: [], wet: [], logs: [], sneakTrue: 0, pours: 0, scoops: 0 }, inv = [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }], iron0 = [inv[0].used, inv[0].durabilityUsed];
  const item = (n) => inv.find((i) => i.name === n), count = (n) => inv.filter((i) => i.name === n).reduce((s, i) => s + (Number(i.count) || 0), 0), take = (n) => { const it = item(n); if (!it || (it.count || 0) < 1) return false; it.count -= 1; return true; }, give = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; inv.push(it); } it.count += 1; return it; };
  const at = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, bot = new EventEmitter(); let maxDist = 0;
  Object.assign(bot, { entity: { position: v(...pos), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true, effects: {} }, health: 20, food: 20, inventory: { items: () => inv, slots: [] }, heldItem: null, _toolLock: false, getControlState: () => false, setControlState: (n, on) => { if (n === "sneak" && on) C.sneakTrue += 1; }, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); maxDist = Math.max(maxDist, Math.abs(x), Math.abs(z)); return Object.assign(Object.create(at(x, y, z)), { position: v(x, y, z) }); }, lookAt: async (pt) => { bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; } });
  bot.activateItem = async () => { const h = bot.heldItem?.name, pt = bot._aim; if (!pt) return true; const tx = Math.floor(pt.x), ty = Math.floor(pt.y), tz = Math.floor(pt.z), k = kk(tx, ty, tz), cur = at(tx, ty, tz); if (h === "water_bucket") { C.pours += 1; take("water_bucket"); give("bucket"); bot.heldItem = item("bucket"); blocks.set(k, WATER); for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) { const ox = tx + dx, oz = tz + dz; if (ox === Math.floor(bot.entity.position.x) && oz === Math.floor(bot.entity.position.z)) continue; blocks.set(kk(ox, ty - 1, oz), OBS); } } else if (h === "bucket" && cur.name === "water") { C.scoops += 1; blocks.set(k, AIR); take("bucket"); bot.heldItem = give("water_bucket"); } return true; };
  bot.deactivateItem = () => {}, bot.placeBlock = async () => true, bot.dig = async () => true;
  const state = {}, budget = { count: 0, used: 0, max: 2 };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => C.logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => { if (cmd.type === "equip") return { ok: true }; if (cmd.type !== "goto") return { ok: false }; C.gotos.push({ x: cmd.x, y: cmd.y, z: cmd.z }); const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z); for (const yy of [ty, ty + 1]) { const q = at(tx, yy, tz); if (q.waterlogged || /^(water|flowing_water|lava|flowing_lava|bubble_column)$/.test(q.name) || /^(lava|flowing_lava|fire|magma_block)$/.test(q.name)) C.wet.push(kk(tx, yy, tz)); } b.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; } };
  return { bot, state, ctx, budget, C, inv, count, at, blocks, max: () => maxDist, resetMax: () => { maxDist = 0; }, snap: (label) => ({ label, max: budget.max, count: budget.count, wet: C.wet.length, iron: [inv[0].used - iron0[0], inv[0].durabilityUsed - iron0[1]], sneak: C.sneakTrue }) };
}
function slabWorld(lakeB = null) {
  const blocks = new Map(), sources = [];
  for (let x = -45; x <= 45; x += 1) for (let z = -45; z <= 45; z += 1) { blocks.set(kk(x, 62, z), STONE); blocks.set(kk(x, 63, z), STONE); }
  for (let x = 0; x <= 12; x += 1) for (let z = -6; z <= 6; z += 1) blocks.set(kk(x, 63, z), AIR);
  for (let x = 4; x <= 8; x += 1) for (let z = -1; z <= 1; z += 1) { blocks.set(kk(x, 63, z), LAVA); sources.push({ x, y: 63, z }); }
  for (let z = -1; z <= 1; z += 1) blocks.set(kk(9, 64, z), STONE);
  for (let x = 4; x <= 8; x += 1) { blocks.set(kk(x, 64, 2), STONE); blocks.set(kk(x, 64, -2), STONE); }
  if (lakeB) for (let x = lakeB.x0; x < lakeB.x0 + 3; x += 1) for (let z = lakeB.z0; z < lakeB.z0 + 3; z += 1) { blocks.set(kk(x, 63, z), LAVA); sources.push({ x, y: 63, z }); }
  return { blocks, sources };
}
async function coolCase(mod, env, pool) { mod.__qa.caps.length = 0; mod.__qa.use.length = 0; env.resetMax(); const res = await mod.coolStarterPadStep(env.bot, env.state, pool, env.ctx, null, (s) => env.C.logs.push(s)); await settle(4); return { res, caps: [...mod.__qa.caps], use: [...mod.__qa.use], max: env.max() }; }

suite("[QA-2] speedrun-cast collectPicks + 420->900->1800 expansion, early exits, distinct failure messages", async (check) => {
  await check("(a) barren rimCells in 420, valid candidate in 900: expands to 900 only, passes bfs(900) to useAt/reachStand, cools", async () => {
    const w = slabWorld({ x0: -1, z0: 17, w: 3, d: 3 }), env = mkSEnv({ blocks: w.blocks, pos: [0.5, 63, 0.5] });
    const pool = { key: "qa2a", pos: { x: 6.5, y: 63, z: 0.5 }, sources: w.sources }, run = await coolCase(SI, env, pool);
    eq([run.res.ok, run.res.acted, run.res.cooled, run.res.reason], [true, true, true, "speedrun-cool"], "cooled");
    eq(run.caps, [420, 900], "expanded once to 900 only");
    eq([run.use.length, run.use[0].size, run.use[0].trunc, run.use[0].stand], [1, 900, true, "-1,64,15"], "widened bfs(900) passed to useAt");
    ok(run.max >= 18 && run.max <= 26, `blockAt bound ${run.max} proves no 1800`);
    eq([env.count("water_bucket"), env.C.pours, env.C.scoops, env.C.gotos.length, env.budget.count], [1, 1, 1, 1, 1], "wb=1, newObs/cool, 1 goto");
    ok(env.C.logs.some((l) => /newObs=[1-9]/.test(l)) && !/no reachable border face/.test(`${run.res.message || ""}`), "newObs>0, no failure message");
    ok(!env.C.logs.some((l) => /no reachable border face/.test(l)), "no failure log");
    note(env.snap("qa2a"));
  });
  await check("(b) barren 420 and 900, valid candidate in 1800: expands to 1800 and cools", async () => {
    const w = slabWorld({ x0: -1, z0: 26, w: 3, d: 3 }), env = mkSEnv({ blocks: w.blocks, pos: [0.5, 63, 0.5] });
    const pool = { key: "qa2b", pos: { x: 6.5, y: 63, z: 0.5 }, sources: w.sources }, run = await coolCase(SI, env, pool);
    eq([run.res.ok, run.res.cooled, run.res.reason], [true, true, "speedrun-cool"], "cooled at 1800");
    eq([...run.caps], [420, 900, 1800], "expanded to 1800");
    eq([run.use.length, run.use[0].size, run.use[0].trunc], [1, 1800, true], "bfs(1800) passed to useAt");
    ok(run.max >= 27 && run.max <= 36, `blockAt bound ${run.max} proves 1800`);
    eq(env.count("water_bucket"), 1, "wb=1");
    note(env.snap("qa2b"));
  });
  await check("(c) barren rimCells even in 1800 -> no reachable border face (0 goto); isolated hill rimCells=0 -> no dry rim", async () => {
    const w = slabWorld(null), env = mkSEnv({ blocks: w.blocks, pos: [0.5, 63, 0.5] });
    const pool = { key: "qa2c1", pos: { x: 6.5, y: 63, z: 0.5 }, sources: w.sources }, run = await coolCase(SI, env, pool);
    eq([run.res.ok, run.res.message, run.caps, run.use.length, env.C.gotos.length, env.budget.count], [false, "speedrun-cast: no reachable border face to cool", [420, 900, 1800], 0, 0, 0], "1800 barren");
    ok(run.max >= 27, `1800 bound ${run.max}`);
    note(env.snap("qa2c1"));
    const blocks = new Map(), src = []; blocks.set(kk(0, 63, 0), STONE);
    for (let x = 20; x <= 24; x += 1) for (let z = 20; z <= 22; z += 1) { blocks.set(kk(x, 63, z), LAVA); src.push({ x, y: 63, z }); }
    const he = mkSEnv({ blocks, pos: [0.5, 64, 0.5] }), hrun = await coolCase(SI, he, { key: "qa2c2", pos: { x: 0.5, y: 63, z: 0.5 }, sources: src });
    eq([hrun.res.ok, hrun.res.message, hrun.caps, he.C.gotos.length], [false, "speedrun-cast: no dry rim in lava reach", [420], 0], "isolated hill message");
    ok(run.res.message !== hrun.res.message, "failure messages not swapped");
    note(he.snap("qa2c2"));
  });
  await check("(d) early exit: valid pick in 420 -> no 900/1800; !bfs.truncated island -> no 900/1800 (blockAt bound)", async () => {
    const blocks = new Map(), src = [];
    for (let x = -20; x <= 20; x += 1) for (let z = -20; z <= 20; z += 1) { blocks.set(kk(x, 62, z), STONE); blocks.set(kk(x, 63, z), STONE); }
    for (let x = 3; x <= 7; x += 1) for (let z = -1; z <= 1; z += 1) { blocks.set(kk(x, 63, z), LAVA); src.push({ x, y: 63, z }); }
    const env = mkSEnv({ blocks, pos: [0.5, 64, 0.5] }), pool = { key: "qa2d1", pos: { x: 5.5, y: 63, z: 0.5 }, sources: src }, run = await coolCase(SI, env, pool);
    eq([run.res.ok, run.res.cooled, run.caps, run.use.length, run.use[0].size], [true, true, [420], 1, 420], "early 420");
    ok(run.max <= 19, `420 bound ${run.max}`);
    note(env.snap("qa2d1"));
    const ib = new Map(), isrc = [];
    for (let x = 0; x <= 7; x += 1) for (let z = 0; z <= 7; z += 1) ib.set(kk(x, 62, z), STONE);
    for (let x = 2; x <= 5; x += 1) for (let z = 2; z <= 5; z += 1) { ib.set(kk(x, 63, z), LAVA); isrc.push({ x, y: 63, z }); }
    for (let z = 2; z <= 5; z += 1) ib.set(kk(6, 64, z), STONE);
    for (let x = 2; x <= 5; x += 1) { ib.set(kk(x, 64, 1), STONE); ib.set(kk(x, 64, 6), STONE); }
    const ie = mkSEnv({ blocks: ib, pos: [0.5, 63, 0.5] }), bfs = S.speedrunBfsReachable(ie.bot, ie.bot.entity.position, 420);
    eq([bfs.truncated, bfs.size < 420], [false, true], "island not truncated");
    const irun = await coolCase(SI, ie, { key: "qa2d2", pos: { x: 0.5, y: 63, z: 0.5 }, sources: isrc });
    eq([irun.res.ok, irun.res.message, irun.caps, ie.C.gotos.length], [false, "speedrun-cast: no reachable border face to cool", [420], 0], "island early exit");
    ok(irun.max <= 18, `island bound ${irun.max}`);
    note(ie.snap("qa2d2"));
  });
});

const CLEAR_SRC = git("show", `${author}:agent/src/clear-run.js`);
function clearApi(src) {
  const sl = (from, to) => { const i = src.indexOf(from), j = src.indexOf(to, i); if (i < 0 || j <= i) throw new Error(`clear-run slice missing: ${from.slice(0, 40)}`); return src.slice(i, j); };
  const NP = sl("    const nightPackFoes = night && (bot.health ?? 20) <= 10 ?", "    const utilityNightPlannerWork ="), UT = sl("    const utilityNightPlannerWork =", "    if (utilityNightPlannerWork && Date.now()"), HL = sl("      const hostilesNear = Object.values(bot.entities || {})", "      if (connectionDead) continue;");
  const HC = sl('const stillHigh = readRisk(bot, state)?.risk?.level === "high";', "        // hunkered for the night").replace("if (hostilesNear === 0", "const hold = (hostilesNear === 0").replace(/\) \{\s*$/, ");\nreturn { hold, stillHigh, stillNight };");
  const AsyncFunction = (async () => {}).constructor;
  const np = async (bot, night) => new AsyncFunction("bot", "night", `${NP}\nreturn { n: nightPackFoes.length, nightPack };`)(bot, night);
  const ut = async (o) => new AsyncFunction("defenseEmergency", "nightPack", "utilityOwnsUndergroundPrep", "utilityOwnsPortalPipeline", "useUtilityPlanner", "state", "utilityPhase", "nightWork", "bot", "utilityPlanner", `${UT}\nreturn utilityNightPlannerWork;`)(o.defenseEmergency, o.nightPack, o.utilityOwnsUndergroundPrep, o.utilityOwnsPortalPipeline, o.useUtilityPlanner, o.state || {}, o.utilityPhase || "stone", o.nightWork || false, o.bot, o.utilityPlanner || null);
  const shelter = async (bot, state, night = true) => { const calls = []; const out = await new AsyncFunction("bot", "combat", "log", "state", "night", "armed", "tod", "burrowForNight", "runStep", "connLost", "sprintAway", "readRisk", "shouldBlockShelterInWater", "mcData", `do { ${HL}\nreturn { hostilesNear, burrowT, burrowRet }; } while (false);`)(bot, { setMode: (m) => calls.push(m) }, () => {}, state, night, true, 14000, async () => { calls.push("burrow"); return true; }, async (_, fn) => fn(), () => new Promise(() => {}), async () => calls.push("sprint"), () => ({ risk: { level: "low" } }), () => false, {}); return { ...(out || {}), calls }; };
  const hold = async (o) => new AsyncFunction("hostilesNear", "sheetFrame", "nightWork", "bot", "foeNear", "readRisk", "state", HC)(o.hostilesNear, o.sheetFrame, o.nightWork, o.bot, o.foeNear, () => ({ risk: { level: "low" } }), {});
  return { np, ut, shelter, hold };
}
const CAP = clearApi(CLEAR_SRC);
const mob = (id, name, x, y, z) => ({ id, name, type: "mob", position: v(x, y, z), velocity: v(0, 0, 0), isValid: true }), mobs = (...a) => Object.fromEntries(a.map((e) => [e.id, e]));
const cBot = (hp, entities) => ({ entity: { position: v(0.5, 64, 0.5) }, health: hp, food: 20, time: { timeOfDay: 14000 }, game: { dimension: "minecraft:overworld" }, entities, blockAt: () => null, findBlock: () => null });
const utArgs = (bot, nightPack, over = {}) => ({ defenseEmergency: true, nightPack, utilityOwnsUndergroundPrep: () => true, utilityOwnsPortalPipeline: () => false, useUtilityPlanner: false, state: {}, utilityPhase: "stone", nightWork: false, bot, utilityPlanner: null, ...over });
const governCalls = async (api, bot, npm, utVal, state = {}) => (utVal ? [] : (await api.shelter(bot, state)).calls);

suite("[QA-3] hostile night defense, combat stays active, peaceful/vertical filters, quiet night contract", async (check) => {
  await check("(a) hp=10 night defenseEmergency + packs/single skeleton/zombie: nightPack true, utility work true, 0 off/0 burrow", async () => {
    for (const [label, ents] of [["skel5+zomb7", mobs(mob(1, "skeleton", 5.5, 64, 0.5), mob(2, "zombie", 7.5, 64, 0.5))], ["skel8", mobs(mob(1, "skeleton", 8.5, 64, 0.5))], ["zomb6", mobs(mob(1, "zombie", 6.5, 64, 0.5))], ["spider6+creeper7", mobs(mob(1, "spider", 6.5, 64, 0.5), mob(2, "creeper", 7.5, 64, 0.5))]]) {
      const bot = cBot(10, ents), r = await CAP.np(bot, true), u = await CAP.ut(utArgs(bot, r.nightPack)), sh = await CAP.shelter(bot, {});
      eq([r.nightPack, u, ...sh.calls], [true, true, "auto"], `${label} nightPack/utility/defer`);
      ok(!sh.calls.includes("off") && !sh.calls.includes("burrow"), `${label} no off/burrow`);
      eq(await governCalls(CAP, bot, r.nightPack, u), [], `${label} gated calls`);
    }
    note({ label: "qa3a", max: 2, count: 0, wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(b) shelter branch entered with hostilesNear>0 (2 hostiles at 7m): deferred, combat auto, 0 off/0 burrow, hold blocked", async () => {
    const bot = cBot(20, mobs(mob(1, "zombie", 7.5, 64, 0.5), mob(2, "zombie", 7.5, 64, 1.5))), r = await CAP.np(bot, true), u = await CAP.ut(utArgs(bot, r.nightPack));
    eq([r.n, r.nightPack, u], [0, false, false], "hp20 pack false -> utility false");
    const sh = await CAP.shelter(bot, {});
    eq([sh.hostilesNear, sh.burrowT, ...sh.calls], [2, null, "auto"], "shelter deferred");
    ok(!sh.calls.includes("off") && !sh.calls.includes("burrow"), "no off/burrow");
    const h = await CAP.hold({ hostilesNear: 2, sheetFrame: () => false, nightWork: false, bot, foeNear: () => false });
    eq(h.hold, false, "hold blocked by hostilesNear");
    note({ label: "qa3b", max: 2, count: 0, wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(c) filters: peaceful mobs & underground dy=-25 hostiles do not block shelter (nightPack=0, hostilesNear=0)", async () => {
    const peace = cBot(10, mobs(mob(1, "cow", 3.5, 64, 0.5), mob(2, "sheep", 4.5, 64, 0.5), mob(3, "pig", 3.5, 64, 1.5), mob(4, "villager", 5.5, 64, 0.5), mob(5, "item", 2.5, 64, 0.5)));
    const pr = await CAP.np(peace, true), ps = await CAP.shelter(peace, {});
    eq([pr.n, pr.nightPack, ps.hostilesNear, ...ps.calls], [0, false, 0, "off", "burrow"], "peaceful mobs ignored");
    const under = cBot(10, mobs(mob(1, "zombie", 2.5, 39, 0.5), mob(2, "skeleton", 2.5, 39, 1.5)));
    eq(under.entities[1].position.distanceTo(under.entity.position) > 12, true, "dy=-25 3D dist > 12");
    const ur = await CAP.np(under, true), us = await CAP.shelter(under, {});
    eq([ur.n, ur.nightPack, us.hostilesNear, ...us.calls], [0, false, 0, "off", "burrow"], "underground hostiles ignored");
    note({ label: "qa3c", max: 2, count: 0, wet: 0, iron: [0, 0], sneak: 0 });
  });
  await check("(d) quiet night hp=6 enemy 17.9m -> shell off+burrow; hold true; :1539-1540 nightSealWait/noteNightHold preserved", async () => {
    const bot = cBot(6, mobs(mob(1, "drowned", 0.5 + 17.9, 64, 0.5))), r = await CAP.np(bot, true), u = await CAP.ut(utArgs(bot, r.nightPack, { defenseEmergency: false, utilityOwnsUndergroundPrep: () => false }));
    eq([r.n, r.nightPack, u], [0, false, false], "quiet night");
    const sh = await CAP.shelter(bot, {});
    eq([sh.hostilesNear, ...sh.calls], [0, "off", "burrow"], "quiet night off+burrow");
    const h = await CAP.hold({ hostilesNear: 0, sheetFrame: () => false, nightWork: false, bot, foeNear: () => false });
    eq(h.hold, true, "quiet night hold");
    const rows = CLEAR_SRC.split("\n");
    ok(rows[1537].includes('if (step.reason === "night-shelter-hold") {') && rows[1538].includes('act("nightSealWait");') && rows[1539].includes("harness?.noteNightHold?.();"), ":1539-1540 anchors");
    note({ label: "qa3d", max: 2, count: 0, wet: 0, iron: [0, 0], sneak: 0 });
  });
});

suite("[QA-4] in-memory negative control for all 3 key fixes (baseline PASS -> mutant FAIL)", async (check) => {
  await check("(a) portal SCOUT_APPROACH_MAX 12->20 + handoff disabled: QA-1a/QA-1b contracts FAIL", async () => {
    const PM = await loadPortal("mut-portal", (s) => rep(rep(s, "const SCOUT_APPROACH_MAX = 12;", "const SCOUT_APPROACH_MAX = 20;"), "const handoff = before <= SCOUT_APPROACH_HANDOFF && (!hop || failure.fails >= SCOUT_POOL_APPROACH_FAILS);", "const handoff = false;"));
    const baseA = qa1aEnv(), br = await P.runLavaMold(baseA.env.bot, baseA.env.ctx, baseA.pool, { active: false, gotoBudget: baseA.env.budget });
    ok(br.status === "acted" && br.reason === "seek-lava-pool", `base QA-1a: ${br.status}/${br.reason}`);
    const mutA = qa1aEnv(), mr = await PM.runLavaMold(mutA.env.bot, mutA.env.ctx, mutA.pool, { active: false, gotoBudget: mutA.env.budget });
    ok(!(mr.status === "acted" && mr.reason === "seek-lava-pool"), `mutant QA-1a must fail: ${mr.status}/${mr.reason}`);
    const baseB = qa1bEnv(), b1 = await P.runLavaMold(baseB.env.bot, baseB.env.ctx, baseB.pool, { active: false, gotoBudget: baseB.env.budget });
    const baseOk = b1.nostall === true && baseB.env.C.logs.some((l) => /handing off to speedrun-cast/.test(l)) && Boolean(baseB.env.state._speedrunCast);
    ok(baseOk, "base QA-1b handoff contract");
    const mutB = qa1bEnv(), m1 = await PM.runLavaMold(mutB.env.bot, mutB.env.ctx, mutB.pool, { active: false, gotoBudget: mutB.env.budget });
    const mutOk = m1.nostall === true && mutB.env.C.logs.some((l) => /handing off to speedrun-cast/.test(l)) && Boolean(mutB.env.state._speedrunCast);
    ok(!mutOk, "mutant QA-1b must fail handoff contract");
    ok(mutA.env.budget.count <= 2 && mutB.env.budget.count <= 2, "budget bounded");
  });
  await check("(b) speedrun-cast pick-based BFS expansion disabled: QA-2a (barren 420, valid 900) FAILS with no reachable border face", async () => {
    const w = slabWorld({ x0: -1, z0: 17, w: 3, d: 3 }), e0 = mkSEnv({ blocks: w.blocks, pos: [0.5, 63, 0.5] }), pool = { key: "qa4b", pos: { x: 6.5, y: 63, z: 0.5 }, sources: w.sources }, r0 = await coolCase(SI, e0, pool);
    eq([r0.res.ok, r0.res.cooled], [true, true], "baseline cools");
    const SM = await loadMod(SURL, "mut-expand", (s) => rep(instr(s), "for (const cap of picks.length || !bfs.truncated ? [] : [900, 1800]) {", "for (const cap of []) {"));
    const eM = mkSEnv({ blocks: w.blocks, pos: [0.5, 63, 0.5] }), run = await coolCase(SM, eM, pool);
    eq([run.res.ok, run.res.message, run.caps], [false, "speedrun-cast: no reachable border face to cool", [420]], "mutant fails");
  });
  await check("(c) clear-run nightPack formula + hostilesNear guard disabled: QA-3a/QA-3b FAIL (off + burrow called in pack)", async () => {
    const mutSrc = CLEAR_SRC.replace("(!defenseEmergency || nightPack) &&", "!defenseEmergency &&").replace("      if (hostilesNear > 0) {", "      if (false) {"), MUT = clearApi(mutSrc);
    ok(mutSrc !== CLEAR_SRC, "mutations applied");
    const botA = cBot(10, mobs(mob(1, "skeleton", 5.5, 64, 0.5), mob(2, "zombie", 7.5, 64, 0.5))), rA = await CAP.np(botA, true), uBase = await CAP.ut(utArgs(botA, rA.nightPack)), uMut = await MUT.ut(utArgs(botA, rA.nightPack));
    const baseG = await governCalls(CAP, botA, rA.nightPack, uBase), mutG = await governCalls(MUT, botA, rA.nightPack, uMut);
    eq([uBase, baseG, uMut], [true, [], false], "nightPack formula mutant");
    ok(mutG.includes("off") && mutG.includes("burrow"), `mutant QA-3a calls off/burrow: ${mutG}`);
    const botB = cBot(20, mobs(mob(1, "zombie", 7.5, 64, 0.5), mob(2, "zombie", 7.5, 64, 1.5))), shBase = await CAP.shelter(botB, {}), shMut = await MUT.shelter(botB, {});
    eq(shBase.calls, ["auto"], "baseline shelter defer");
    ok(shMut.calls.includes("off") && shMut.calls.includes("burrow"), `mutant QA-3b calls off/burrow: ${shMut.calls}`);
  });
});

const PROTECTED = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
const sliceFn = (src, name) => { const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src); if (!m) return ""; const rest = src.slice(m.index + m[0].length), n = rest.search(/\n(?:export )?(?:async )?function /); return n < 0 ? src.slice(m.index) : src.slice(m.index, m.index + m[0].length + n); };

suite("[QA-5] immutable git audit e7f4164..c99a376, protected functions, invariants and hygiene", async (check) => {
  await check("(a) pinned 3 files (+11/-10, +11/-5, +12/-4 nets 1/6/8), 10/10 protected + m2b66-fix, :700 + 18 exports, 0 diff untouched/frozen/tests, no seed coords", async () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon", "branch");
    const portal = "agent/src/stages/overworld/portal.js", clear = "agent/src/clear-run.js", cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["12", "4", clear], ["11", "10", portal], ["11", "5", cast]], "exactly 3 files");
    eq([11 - 10, 11 - 5, 12 - 4], [1, 6, 8], "nets +1/+6/+8");
    ok([11 - 10 <= 12, 11 - 5 <= 12, 12 - 4 <= 15].every(Boolean), "diff limits");
    const pa = git("show", `${base}:${portal}`), pb = git("show", `${author}:${portal}`);
    for (const nm of PROTECTED) { const a = sliceFn(pa, nm), b = sliceFn(pb, nm); ok(a.length > 0 && a === b, `protected ${nm}`); }
    const fb = (s) => { const i = s.indexOf("if (sr?.fallback) {"), j = s.indexOf("        fellBack = true;\n        break;\n      }", i); return s.slice(i, j + 40); };
    ok(fb(pa).includes("fellBack = true;") && fb(pa) === fb(pb), "m2b66-fix fallback block identical");
    for (const tok of ["const SCOUT_APPROACH_MAX = 12;", "const SCOUT_APPROACH_HANDOFF = 20;", "const handoff = before <= SCOUT_APPROACH_HANDOFF", "!hop && before > SCOUT_APPROACH_HANDOFF", "before - after >= 0.5", "if (handoff) clearPoolApproachFailure"]) ok(pb.includes(tok), `portal anchor ${tok.slice(0, 40)}`);
    const cb = git("show", `${author}:${clear}`);
    for (const tok of ["const nightPackFoes = night && (bot.health ?? 20) <= 10 ?", "const nightPack = nightPackFoes.length >= 2", "(!defenseEmergency || nightPack) &&", "const hostilesNear = Object.values(bot.entities || {})", "if (hostilesNear > 0) {", "if (hostilesNear === 0 && !sheetFrame()", 'if (step.reason === "night-shelter-hold") {', 'act("nightSealWait")', "harness?.noteNightHold?.()"]) ok(cb.includes(tok), `clear anchor ${tok.slice(0, 45)}`);
    const cs = git("show", `${author}:${cast}`), cs0 = git("show", `${base}:${cast}`);
    eq([lines(cs), lines(cs0)], [823, 817], "speedrun-cast 823 (+6 from 817)");
    ok(cs.split("\n")[699].startsWith("export async function coolStarterPadStep("), "coolStarterPadStep :700");
    eq(cs.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`], "Vec3-only");
    const Sx = await import(SURL);
    eq(Object.keys(Sx).sort(), ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"].sort(), "18 exports");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(cs), planLit(cs0), "MOLD plan unchanged");
    ok(Object.isFrozen(Sx.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(Sx.SPEEDRUN_MOLD_PLAN.frame) && Object.isFrozen(Sx.SPEEDRUN_MOLD_PLAN.frame[0]) && Object.isFrozen(Sx.SPEEDRUN_MOLD_PLAN.phases[0]), "MOLD plan frozen");
    for (const tok of ["bfsCap = 420", "for (const cap of picks.length || !bfs.truncated ? [] : [900, 1800]) {", "if (cap <= bfsCap) continue;", "no reachable border face to cool", "no dry rim in lava reach"]) ok(cs.includes(tok), `cast anchor ${tok.slice(0, 40)}`);
    for (const f of ["agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", `untouched ${f}`);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}..${author}`);
    const added = git("diff", "-U0", base, author, "--", "agent/src/").split("\n").filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1)).join("\n");
    for (const bad of ["95,70,173", "103,70,182", "109,63,188", "110,61,186", "109,61,189", "104,63,207", "14,24", "13,23"]) ok(!added.includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added, /\b\d+\s*,\s*\d+\s*,\s*\d+\b/); assert.doesNotMatch(added, /\b\d+\.\d+\s*,\s*\d+\.\d+\s*,\s*\d+\.\d+\b/);
    assert.doesNotMatch(added, /sneak\s*=\s*true/); ok(!added.includes("waitForTicks") && !added.includes("4.2"), "no forbidden helpers/const");
  });
  await check("(b) ledger invariants, 0 warnings standalone, <=550 lines, clean EOF, no raw timer call, pinned range only", async () => {
    ok(ledger.length >= 12, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.sneak], [true, true, 0, [0, 0], 0], e.label);
    await settle(); eq(warnings, [], "0 warnings");
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    ok(n <= 550, `wc ${n} <= 550`); ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"c99a376"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
