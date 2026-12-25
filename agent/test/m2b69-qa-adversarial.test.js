// m2b69-qa independent adversarial suite for pinned author range 4ead957..9f8a424 (TEMP_SAME_FAMILY_QA)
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
const settle = async (n = 10) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); };
let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
const note = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron, o.leaks], [true, true, 0, [0, 0], 0], `${o.label} max=${o.max} count=${o.count} wet=${o.wet} iron=${o.iron} leaks=${o.leaks}`); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const PURL = new URL("../src/stages/overworld/portal.js", import.meta.url), CURL = new URL("../src/combat-reflex.js", import.meta.url);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
async function loadMod(url, tag, transform, tail = "") {
  const q = new URL(url.href + `?qa-m2b69-${tag}`), body = `${(transform || ((s) => s))(readFileSync(url, "utf8"))}${tail}`;
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); return id === q.href ? { ...mod, source: body } : mod; } });
  try { return await import(q.href); } finally { hook.deregister(); }
}
const loadPortal = (tag, transform) => loadMod(PURL, tag, transform, "\nexport { seekLavaStep };");
const loadReflex = (tag, transform) => loadMod(CURL, tag, transform);
const P = await loadPortal("base"), R = await loadReflex("base"), Ref = R.CombatReflex;

const B = (name, o = {}) => ({ name, boundingBox: o.bb ?? (["air", "cave_air", "void_air", "water", "lava", "flowing_lava", "short_grass", "oak_leaves"].includes(name) ? "empty" : "block"), waterlogged: !!o.wl, skyLight: o.sky ?? 0, metadata: 0, getProperties: () => ({}) });
const AIR = B("air", { sky: 15 }), AIR0 = B("air"), STONE = B("stone"), DIRT = B("dirt"), GRASS = B("grass_block"), GRANITE = B("granite"), DIORITE = B("diorite"), ANDESITE = B("andesite"), WATER = B("water"), LAVA = B("lava"), CAVE = B("cave_air"), LEAVES = B("oak_leaves"), SHORT = B("short_grass", { bb: "empty" }), PLAIN_STONE = { name: "stone" };
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;

function portalEnv({ blocks = new Map(), pos = [10.5, 64, 10.5], tod = 2000, health = 20, entities = {}, lavaHits = [], surfaced = false, speedrun = false, ascentCol = false } = {}) {
  const bot = new EventEmitter(), inv = [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "cobblestone", count: 16 }, { name: "stick", count: 4 }], slots = Array(46).fill(null), gotoLog = [], ops = [], logs = [], wet = [], iron0 = [inv[0].used, inv[0].durabilityUsed];
  inv.forEach((it, i) => { slots[9 + i] = it; });
  const at = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), k = kk(x, y, z); if (blocks.has(k)) return { ...blocks.get(k), position: v(x, y, z) }; return { ...(y <= 63 ? STONE : AIR), position: v(x, y, z) }; };
  Object.assign(bot, {
    username: "qa", entity: { id: 1000, name: "player", type: "player", position: v(...pos), velocity: v(0, 0, 0), onGround: true, yaw: 0, pitch: 0, height: 1.8, eyeHeight: 1.62, effects: {}, isValid: true },
    game: { dimension: "minecraft:overworld" }, health, food: 20, oxygenLevel: 20, time: { timeOfDay: tod, age: 1 }, quickBarSlot: 0, heldItem: inv[0], inventory: { items: () => inv, slots }, players: {}, entities: { 1000: null, ...entities }, states: {},
    blockAt: at, findBlock: () => null, findBlocks: () => lavaHits.map(([x, y, z]) => v(x, y, z)), lookAt: async () => {}, look: async () => {}, equip: async (it) => { bot.heldItem = it; return true; }, attack: async () => {}, activateItem: async () => true, deactivateItem: () => true, consume: async () => {}, toss: async () => {}, tossStack: async () => {},
    dig: async () => { ops.push("dig"); return true; }, placeBlock: async () => { ops.push("place"); return true; }, pathfinder: { movements: { canDig: false }, setGoal(g) { this.goal = g; } },
  });
  bot.entities[1000] = bot.entity;
  bot.setControlState = (n, on) => { bot.states[n] = !!on; }; bot.getControlState = (n) => !!bot.states[n]; bot.clearControlStates = () => { for (const k of Object.keys(bot.states)) bot.states[k] = false; };
  const state = {}; if (surfaced) state._portalEverSurfaced = true; if (speedrun) state._speedrunCast = { site: { key: "qa-s1", ox: 0, oy: 60, oz: 0 }, poolKey: "qa-p1" }; if (ascentCol) state._portalAscentColumn = { x: 10, z: 10 };
  const gotoBudget = { count: 0, used: 0, max: 2 };
  const ctx = { state, mcData: {}, gotoBudget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "goto") { gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z }); const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z); for (const yy of [ty, ty + 1]) { const q = at({ x: tx, y: yy, z: tz }); if (q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name)) wet.push(kk(tx, yy, tz)); } b.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; }
    if (cmd.type === "equip") { const it = inv.find((i) => i.name === cmd.item); if (it) b.heldItem = it; return { ok: true }; }
    if (cmd.type === "dig") { ops.push("dig"); return { ok: true, message: "dug" }; }
    if (cmd.type === "place") { ops.push("place"); return { ok: true, message: "placed" }; }
    return { ok: false, message: `unexpected ${cmd.type}` };
  } };
  const snap = (label) => ({ label, max: gotoBudget.max, count: gotoBudget.count, wet: wet.length, iron: [inv[0].used - iron0[0], inv[0].durabilityUsed - iron0[1]], leaks: bot.listenerCount("path_update") + bot.listenerCount("blockUpdate") });
  return { bot, state, ctx, gotoBudget, gotoLog, ops, logs, wet, snap };
}
const seek = async (mod, env, opts = {}) => { const r = await mod.seekLavaStep(env.bot, env.ctx, { gotoBudget: env.gotoBudget, ...opts }); await settle(); return r; };
function nightEnv({ roofs = [[2, STONE]], tod = 19000, speedrun = false, y = 48 } = {}) {
  const blocks = new Map(); for (let dy = 0; dy <= 10; dy += 1) blocks.set(kk(10, y + dy, 10), AIR0); for (const [dy, b] of roofs) blocks.set(kk(10, y + dy, 10), b);
  return portalEnv({ blocks, pos: [10.5, y, 10.5], tod, speedrun, ascentCol: true });
}
const zombie = (id, x, y, z, hp = 20, name = "zombie") => ({ id, name, type: "mob", kind: "Hostile mobs", position: v(x, y, z), velocity: v(0, 0, 0), hp, health: hp, height: 1.95, isValid: true });
function beaconEnv({ ents = {}, health = 20 } = {}) {
  const blocks = new Map(), lavaHits = []; for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) { lavaHits.push([32 + dx, 63, 10 + dz]); blocks.set(kk(32 + dx, 63, 10 + dz), LAVA); }
  return portalEnv({ blocks, pos: [10.5, 64, 10.5], tod: 2000, health, entities: ents, lavaHits });
}
const gateBans = (s) => Object.keys(s._portalLavaBeaconBans || {}).length + Object.keys(s._portalShoreBans || {}).length + Object.keys(s._portalPoolBans || {}).length + Object.keys(s._portalLavaCourse?.failed || {}).length;
const gateWait = (r) => r.status === "waiting" && r.reason === "seek-lava-pool-defense" && r.expectedWait === true;
const gateHop = (env, r) => r.status === "acted" && r.reason === "seek-lava-pool" && env.gotoLog.length === 1 && env.gotoBudget.count === 1;

async function harnessRun(withNote) {
  const { RunHarness } = await import("../src/runharness.js");
  const { act, clearAct } = await import("../src/runstate.js");
  const realNow = Date.now; let now = 1800000000000; Date.now = () => now;
  try {
    const bot = { entity: { position: { x: 10.5, y: 48, z: 10.5 } }, health: 20, food: 20, game: { dimension: "minecraft:overworld" }, time: { timeOfDay: 12542, age: 1 }, inventory: { items: () => [], slots: [] }, entities: {}, findBlock: () => null, findBlocks: () => [], chat() {} };
    const h = new RunHarness({ t0: now }); h.bot = bot; h.state = {}; h.noCheckpoint = true; h._lastT = now; h._stallLastT = now; h._lastPhase = "stone";
    for (const k of Object.keys(h.splits)) h.splits[k].passedAt = 1; h._netherEntryElapsed = 1; h._sig = h._invSig(bot);
    let dawn = null, stopS = null;
    for (let s = 0; s <= 570; s += 1) {
      now = 1800000000000 + s * 1000; bot.time.timeOfDay = 12542 + 20 * s;
      if (withNote) { act("loopGov"); act("nightSealWait"); h.noteNightHold(); act("loopPace"); }
      else { act("loopGov"); act("loopPace"); }
      if (s % 3 === 0) h._sample();
      if (dawn == null && h._exemptedNight) dawn = { s, exempted: h._exemptedNight, sealed: h._sealedNightActive, stall: h._stallActiveMs, ends: h.events.filter((e) => e.kind === "night_wait_end").length };
      if (h.stopReason) { stopS = s; break; }
    }
    if (h._stopFallback) clearTimeout(h._stopFallback);
    clearAct();
    return { stop: h.stopReason, stopS, dawn, exempted: h._exemptedNight, sealed: h._sealedNightActive, stall: h._stallActiveMs, stallEvents: h.events.filter((e) => e.kind === "stall").length };
  } finally { Date.now = realNow; }
}

function reflexEnv({ blocks = new Map(), pos = [8.5, 64, 8.5], entities = {}, health = 20, pathfinder = true } = {}) {
  const bot = new EventEmitter(), states = {}, slots = Array(46).fill(null), items = [{ name: "iron_sword", count: 1, slot: 0 }];
  slots[0] = items[0]; slots[45] = { name: "shield", count: 1, slot: 45 };
  const at = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), k = kk(x, y, z); if (blocks.has(k)) return { ...blocks.get(k), position: v(x, y, z) }; return { ...(y <= 63 ? STONE : AIR), position: v(x, y, z) }; };
  Object.assign(bot, {
    username: "qa", entity: { id: 1000, name: "player", type: "player", position: v(...pos), velocity: v(0, 0, 0), onGround: true, yaw: 0, pitch: 0, height: 1.8, eyeHeight: 1.62, effects: {}, isValid: true },
    entities: { 1000: null, ...entities }, game: { dimension: "minecraft:overworld" }, health, food: 20, oxygenLevel: 20, time: { timeOfDay: 18000, age: 1 }, quickBarSlot: 0, heldItem: { ...items[0] }, inventory: { slots, items: () => items }, players: {}, states,
    blockAt: at, findBlock: () => null, findBlocks: () => [], lookAt: async (p) => { bot.entity.yaw = Math.atan2(-(p.x - bot.entity.position.x), -(p.z - bot.entity.position.z)); }, look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
    activations: 0, deactivations: 0, activateItem: async () => { bot.activations += 1; bot.usingHeldItem = true; }, deactivateItem: () => { bot.deactivations += 1; bot._shieldUseActive = false; bot.usingHeldItem = false; }, consume: async () => {}, attacks: [], attack: async (t) => { bot.attacks.push(t.id); },
    equip: async (it, dest) => { if (dest === "hand") bot.heldItem = it; if (dest === "off-hand") slots[45] = it; return true; }, toss: async () => {}, tossStack: async () => {}, setGoalCalls: [],
    pathfinder: { goal: null, setGoal(g) { this.goal = g; bot.setGoalCalls.push(g); }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } }, _phaseMove: "goto",
  });
  bot.entities[1000] = bot.entity;
  bot.setControlState = (k, val) => { states[k] = !!val; }; bot.getControlState = (k) => !!states[k]; bot.clearControlStates = () => { for (const k of Object.keys(states)) states[k] = false; };
  if (!pathfinder) delete bot.pathfinder;
  return { bot, at, states };
}
function fakeTimers() {
  const realST = globalThis.setTimeout, realCT = globalThis.clearTimeout, realNow = Date.now; let now = 1800000000000, id = 1; const q = [];
  Date.now = () => now;
  globalThis.setTimeout = (f, ms) => { const t = { id: id++, f, at: now + Number(ms || 0), ms: Number(ms || 0) }; q.push(t); return t.id; };
  globalThis.clearTimeout = (h) => { const i = q.findIndex((t) => t.id === h); if (i >= 0) q.splice(i, 1); };
  return { now: () => now, advance(ms) { now += ms; for (;;) { const due = q.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0]; if (!due) break; q.splice(q.indexOf(due), 1); try { due.f(); } catch {} } }, pending: () => q.slice(), restore() { Date.now = realNow; globalThis.setTimeout = realST; globalThis.clearTimeout = realCT; } };
}
const wetName = (b) => !!b && (b.waterlogged === true || FLUID_RE.test(String(b.name || "")) || HOT_RE.test(String(b.name || "")));
const forwardDry = (env) => { const { bot, at } = env; if (bot.states.forward !== true) return true; const yaw = Number(bot.entity.yaw) || 0, ux = -Math.sin(yaw), uz = -Math.cos(yaw), me = bot.entity.position; for (let s = 1; s <= 2; s += 1) { const x = Math.floor(me.x + ux * s), z = Math.floor(me.z + uz * s); for (const yy of [64, 63]) { const b = at({ x, y: yy, z }); if (wetName(b) || b.name === "air" && yy === 63 || b.name === "cave_air") return false; } } return true; };
const crowdWest = () => ({ 1: zombie(1, 4.5, 64, 8.5), 2: zombie(2, 6.5, 64, 6.5), 3: zombie(3, 6.5, 64, 10.5), 4: zombie(4, 5.5, 64, 7.5), 5: zombie(5, 5.5, 64, 9.5) });
const crowdClose = () => ({ 1: zombie(1, 6.5, 64, 8.5), 2: zombie(2, 7.5, 64, 7.5), 3: zombie(3, 7.5, 64, 9.5), 4: zombie(4, 6.5, 64, 7.5), 5: zombie(5, 6.5, 64, 9.5) });
const dryFanBlocks = () => new Map([[kk(9, 64, 8), WATER], [kk(10, 64, 8), WATER], [kk(9, 64, 9), LAVA], [kk(10, 64, 9), LAVA]]);
const allBlockedBlocks = () => { const m = new Map(); for (const k of ["9,64,8", "10,64,8", "9,64,9", "10,64,9"]) m.set(k, WATER); for (const k of ["9,64,7", "10,64,7", "8,64,9", "9,64,10"]) m.set(k, LAVA); for (const k of ["8,64,7", "9,64,6", "7,64,10", "7,64,6"]) for (const y of [64, 63, 62]) m.set(kk(+k.split(",")[0], y, +k.split(",")[2]), AIR0); return m; };

async function dryFanRun(Reflex, { pathfinder = true, release = false } = {}) {
  const env = reflexEnv({ blocks: dryFanBlocks(), entities: crowdWest(), pathfinder });
  const T = fakeTimers();
  try {
    const reflex = new Reflex({ bot: env.bot, cfg: { engageDistance: 20 }, log: () => {} });
    let err = null; try { await reflex._tickImpl(); await settle(); } catch (e) { err = String(e?.message || e); }
    const mid = { err, pm: env.bot._phaseMove, fwd: env.bot.states.forward === true, spr: env.bot.states.sprint === true, blocking: reflex._blocking === true, using: env.bot.usingHeldItem === true, acts: env.bot.activations, attacks: env.bot.attacks.length, deacts: env.bot.deactivations, kites: reflex._stats.kites, dry: forwardDry(env), t1100: T.pending().filter((t) => t.ms === 1100).length };
    let after = null;
    if (release) {
      for (const k of Object.keys(env.bot.entities)) if (k !== "1000") delete env.bot.entities[k];
      T.advance(1100); await reflex._tickImpl(); await settle();
      after = { fwd: env.bot.states.forward === true, spr: env.bot.states.sprint === true, timers: T.pending().length };
    }
    return { mid, after, env, reflex };
  } finally { T.restore(); }
}
const dryFanGood = (t) => t.mid.err === null && t.mid.pm === null && t.mid.fwd && t.mid.spr && t.mid.blocking && t.mid.using && t.mid.acts === 1 && t.mid.attacks === 0 && t.mid.deacts === 0 && t.mid.dry && t.mid.t1100 === 1;

async function allBlockedRun(Reflex, health = 20) {
  const env = reflexEnv({ blocks: allBlockedBlocks(), entities: crowdClose(), health });
  const T = fakeTimers();
  try {
    const reflex = new Reflex({ bot: env.bot, cfg: { engageDistance: 20 }, log: () => {} });
    const info = reflex._surfacePackInfo(7); let eerr = null, esc = null;
    try { esc = await reflex._surfacePackEscape(info, T.now()); } catch (e) { eerr = String(e?.message || e); }
    await settle();
    const direct = { packed: info.packed, n: info.threats.length, esc, eerr, pm: env.bot._phaseMove, fwd: env.bot.states.forward === true, spr: env.bot.states.sprint === true, acts: env.bot.activations, attacks: env.bot.attacks.length, deacts: env.bot.deactivations };
    const env2 = reflexEnv({ blocks: allBlockedBlocks(), entities: crowdClose(), health }), reflex2 = new Reflex({ bot: env2.bot, cfg: { engageDistance: 20 }, log: () => {} });
    let terr = null; try { await reflex2._tickImpl(); await settle(); } catch (e) { terr = String(e?.message || e); }
    const tick = { err: terr, attacks: env2.bot.attacks.length, deacts: env2.bot.deactivations, blocking: reflex2._blocking === true, dry: forwardDry(env2), fwd: env2.bot.states.forward === true, spr: env2.bot.states.sprint === true, pm: env2.bot._phaseMove, kites: reflex2._stats.kites };
    return { info, direct, tick, env, env2, T };
  } finally { T.restore(); }
}

async function singleFarRun(Reflex) {
  const env = reflexEnv({ entities: { 7: zombie(7, 17.5, 64, 8.5) } });
  const T = fakeTimers();
  try {
    const reflex = new Reflex({ bot: env.bot, cfg: { engageDistance: 20 }, log: () => {} });
    const packed = reflex._surfacePackInfo(7).packed; await reflex._tickImpl(); await settle();
    return { packed, pm: env.bot._phaseMove, kites: reflex._stats.kites, attacks: env.bot.attacks.length, dry: forwardDry(env) };
  } finally { T.restore(); }
}

function packProbe(parts, radius = 7) {
  const ents = {}; parts.forEach(([name, ang, d, hp, y], i) => { const e = ang == null ? zombie(700 + i, 8.5 + d, y ?? 64, 8.5, hp ?? 20, name) : zombie(700 + i, 8.5 + d * Math.cos(ang * Math.PI / 180), y ?? 64, 8.5 + d * Math.sin(ang * Math.PI / 180), hp ?? 20, name); ents[e.id] = e; });
  const env = reflexEnv({ entities: ents }), reflex = new Ref({ bot: env.bot, cfg: { engageDistance: 20 }, log: () => {} }), info = reflex._surfacePackInfo(radius);
  return { n: info.threats.length, packed: info.packed, names: info.threats.map((t) => t.name) };
}
async function gateScene(ents, health, mod = P) {
  const env = beaconEnv({ ents, health }); env.bot._lastHurtAt = 0;
  const r = await seek(mod, env);
  return { r, env, snap: env.snap("gate"), bans: gateBans(env.state) };
}

const ROOF_NEW = `      const roof = [2, 3, 4].some((dy) => {\n        const b = blockAt(bot, fx, fy + dy, fz);\n        const n = normalizeName(b?.name);\n        return !!b && (COBBLE_RE.test(n) || ((b.boundingBox == null || b.boundingBox === "block") && !AIR_RE.test(n) && !FLUID_RE.test(n) && !CANOPY_RE.test(n)));\n      });`;
const ROOF_OLD = `      const roof = [2, 3, 4].some((dy) => COBBLE_RE.test(normalizeName(blockAt(bot, fx, fy + dy, fz)?.name)));`;
const PACK_NEW = `    const packInfo = !this._inNether() ? this._surfacePackInfo(7) : null;\n    if (packInfo?.packed && (hp <= 16 || packInfo.threats.length >= 3) && await this._surfacePackEscape(packInfo, now)) { bot._combatReflexUntil = now + 400; return; }`;
const GATE_NEW = `  if (meleeNear >= 3 || (meleeNear >= 1 && Number(bot.health ?? 20) < 16)) {`;

suite("[QA-1] portal roof/night-shelter-hold + real clear-run -> RunHarness 570s STALL immunity", async (check) => {
  await check("(a1) real ceiling blocks at fy+2..4 (stone/dirt/grass/granite/diorite/andesite, plain stone) -> waiting night-shelter-hold, expectedWait, 0 dig/goto", async () => {
    const roofs = [[2, STONE], [2, DIRT], [2, GRASS], [2, GRANITE], [2, DIORITE], [2, ANDESITE], [2, PLAIN_STONE], [3, STONE], [4, DIRT]];
    for (const roofsSpec of roofs) {
      const env = nightEnv({ roofs: [roofsSpec] }), r = await seek(P, env);
      eq([r.status, r.reason, r.expectedWait], ["waiting", "night-shelter-hold", true], `${roofsSpec[0]}@${roofsSpec[1].name}`);
      eq([env.gotoLog.length, env.ops.length, env.gotoBudget.count], [0, 0, 0], `${roofsSpec[0]}@${roofsSpec[1].name} actions`);
      note(env.snap(`qa1a-roof-${roofsSpec[1].name}-dy${roofsSpec[0]}`));
    }
  });
  await check("(a2) non-roofs (air/cave_air/water/lava/oak_leaves/short_grass) in fy+2..4 + stone fy+5 open-cave -> NO hold (m2b44 preserved)", async () => {
    for (const [label, block] of [["air", AIR0], ["cave_air", CAVE], ["water", WATER], ["lava", LAVA], ["leaves", LEAVES], ["short_grass", SHORT]]) {
      const env = nightEnv({ roofs: [[2, block], [3, AIR0], [4, AIR0], [5, STONE]] }), r = await seek(P, env);
      ok(r.reason !== "night-shelter-hold" && !env.logs.some((l) => /night shelter hold/.test(l)), `${label} must not hold: ${r.status}/${r.reason}`);
      note(env.snap(`qa1a-open-${label}`));
    }
    const env = nightEnv({ roofs: [[5, STONE]] }), r = await seek(P, env);
    ok(r.reason !== "night-shelter-hold", `open-cave must not hold: ${r.reason}`);
    note(env.snap("qa1a-open-cave"));
  });
  await check("(a3) activeSpeedrunCast bypass (m2b60) and day bypass (tod 2000) both skip the hold", async () => {
    const s = nightEnv({ roofs: [[2, STONE]], speedrun: true }), sr = await seek(P, s);
    ok(sr.reason !== "night-shelter-hold" && !s.logs.some((l) => /night shelter hold/.test(l)), `speedrun bypass failed: ${sr.status}/${sr.reason}`);
    note(s.snap("qa1a-speedrun"));
    const d = nightEnv({ roofs: [[2, STONE]], tod: 2000 }), dr = await seek(P, d);
    ok(dr.reason !== "night-shelter-hold" && !d.logs.some((l) => /night shelter hold/.test(l)), `day bypass failed: ${dr.status}/${dr.reason}`);
    note(d.snap("qa1a-day"));
  });
  await check("(b) RunHarness 570s night with real act sequence loopGov -> nightSealWait+noteNightHold -> loopPace: no STALL, dawn reset; without note STALL at ~240s; clear-run reason wiring", async () => {
    const a = await harnessRun(true), b = await harnessRun(false);
    eq([a.stop, a.dawn?.exempted, a.dawn?.sealed, a.dawn?.stall, a.dawn?.ends, a.stallEvents], [null, true, false, 0, 1, 0], `with note: ${JSON.stringify(a)}`);
    eq([b.stop, b.stallEvents, Math.abs((b.stopS ?? 0) - 240) <= 6], ["STALL_DETECTED", 1, true], `without note: ${JSON.stringify(b)}`);
    const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    const cr = git("show", "9f8a424:agent/src/clear-run.js"), po = git("show", "9f8a424:agent/src/stages/overworld/portal.js");
    for (const tok of [`if (step.reason === "night-shelter-hold") {`, `act("nightSealWait")`, `harness?.noteNightHold?.()`, `act("loopGov")`, `act("loopPace")`]) ok(cr.includes(tok), `clear-run anchor ${tok}`);
    for (const tok of [`reason: "night-shelter-hold", expectedWait: true`, `const night = typeof tod === "number"`, `12542`, `23460`, `night shelter hold`, `activeSpeedrunCast`]) ok(po.includes(tok), `portal anchor ${tok}`);
  });
});

suite("[QA-2] combat-reflex pack info wrap-around, dry fan escape, 1100ms release and all-blocked fan", async (check) => {
  await check("(a) +170/-170 wrap-around packed=false; +60/-60 and 0/120 packed=true; 3+ hp20 packed=true; PACK_MELEE_SKIP (phantom 14m/5m, skeleton, creeper) excluded", async () => {
    let p = packProbe([["zombie", 170, 5], ["zombie", -170, 5]]); eq([p.n, p.packed], [2, false], "wrap 170/-170");
    p = packProbe([["zombie", 60, 5], ["zombie", -60, 5]]); eq([p.n, p.packed], [2, true], "+60/-60");
    p = packProbe([["zombie", 0, 5], ["zombie", 120, 5]]); eq([p.n, p.packed], [2, true], "0/120");
    p = packProbe([["zombie", null, 2], ["zombie", null, 3], ["zombie", null, 5]]); eq([p.n, p.packed], [3, true], "3 hp20");
    p = packProbe([["phantom", 0, 5], ["phantom", 90, 5], ["phantom", 180, 5]]); eq([p.n, p.packed], [0, false], "3 phantoms");
    p = packProbe([["phantom", 0, 5], ["phantom", 90, 5], ["phantom", 180, 5]], 15); eq([p.n, p.packed], [0, false], "phantoms radius 15");
    p = packProbe([["skeleton", 0, 5], ["skeleton", 90, 5], ["skeleton", 180, 5]]); eq([p.n, p.packed], [0, false], "3 skeletons");
    p = packProbe([["creeper", 0, 5], ["creeper", 90, 5], ["creeper", 180, 5]]); eq([p.n, p.packed], [0, false], "3 creepers");
    p = packProbe([["phantom", 0, 5], ["phantom", 90, 5], ["phantom", 180, 5], ["zombie", 45, 5]]); eq([p.n, p.packed], [1, false], "phantoms+zombie");
  });
  await check("(b) 5-zombie dry fan (water 0deg, lava +35deg): picks dry angle, shield up, 0 attacks/deactivations, clears phaseMove, forward+sprint, works without pathfinder, controls release after 1100ms", async () => {
    const base = await dryFanRun(Ref, { release: true });
    ok(dryFanGood(base), `baseline dry-fan bad: ${JSON.stringify(base.mid)}`);
    ok(base.mid.dry, "escape direction must be dry");
    eq([base.after.fwd, base.after.spr, base.after.timers], [false, false, 0], `controls after 1100ms: ${JSON.stringify(base.after)}`);
    note({ label: "qa2b-dryfan", max: 2, count: 0, wet: base.mid.dry ? 0 : 1, iron: [0, 0], leaks: 0 });
    const nopf = await dryFanRun(Ref, { pathfinder: false });
    ok(dryFanGood(nopf), `pathfinder-less dry-fan bad: ${JSON.stringify(nopf.mid)}`);
    note({ label: "qa2b-nopathfinder", max: 2, count: 0, wet: nopf.mid.dry ? 0 : 1, iron: [0, 0], leaks: 0 });
  });
  await check("(c1) all-blocked 7-angle fan (hp20): direct escape false, full tick 0 water/lava, 0 exceptions, 0 attacks and 0 shield deactivations in the 5-zombie crowd", async () => {
    const t = await allBlockedRun(Ref, 20);
    eq([t.direct.n, t.direct.packed], [5, true], "crowd packed");
    eq([t.direct.esc, t.direct.eerr, t.direct.pm, t.direct.fwd, t.direct.spr, t.direct.acts, t.direct.attacks, t.direct.deacts], [false, null, "goto", false, false, 0, 0, 0], `direct all-blocked: ${JSON.stringify(t.direct)}`);
    eq([t.tick.err, t.tick.dry], [null, true], `tick safety: ${JSON.stringify(t.tick)}`);
    eq([t.tick.attacks, t.tick.deacts], [0, 0], `all-blocked crowd hp20 must keep shield and not swing (got attacks=${t.tick.attacks} deactivations=${t.tick.deacts} blocking=${t.tick.blocking} pm=${t.tick.pm})`);
    note({ label: "qa2c-allblocked-hp20", max: 2, count: 0, wet: t.tick.dry ? 0 : 1, iron: [0, 0], leaks: 0 });
  });
  await check("(c2) all-blocked 7-angle fan (hp12): shieldGuard must keep the shield, no _meleeHit/_stopBlock in the crowd", async () => {
    const t = await allBlockedRun(Ref, 12);
    eq([t.tick.err, t.tick.dry], [null, true], `tick safety: ${JSON.stringify(t.tick)}`);
    eq([t.tick.attacks, t.tick.deacts], [0, 0], `all-blocked crowd hp12 must keep shield and not swing (got attacks=${t.tick.attacks} deactivations=${t.tick.deacts} blocking=${t.tick.blocking} pm=${t.tick.pm})`);
    note({ label: "qa2c-allblocked-hp12", max: 2, count: 0, wet: t.tick.dry ? 0 : 1, iron: [0, 0], leaks: 0 });
  });
  await check("(d) lone zombie at 9m hp20 with phaseMove=goto: packed false, phaseMove kept, kites=0", async () => {
    const s = await singleFarRun(Ref);
    eq([s.packed, s.pm, s.kites, s.attacks, s.dry], [false, "goto", 0, 0, true], JSON.stringify(s));
    const solo = await (async () => { const env = reflexEnv({ blocks: new Map(), entities: { 7: zombie(7, 11.0, 64, 8.5) }, health: 11 }); const T = fakeTimers(); try { const reflex = new Ref({ bot: env.bot, cfg: { engageDistance: 20 }, log: () => {} }); const res = await reflex._meleeHit(env.bot.entities[7], { plain: true }); await settle(); return { res, attacks: env.bot.attacks.length, deacts: env.bot.deactivations, blocking: reflex._blocking === true }; } finally { T.restore(); } })();
    eq([solo.res, solo.attacks, solo.deacts, solo.blocking], [false, 0, 0, true], `lone hp11 shield kept: ${JSON.stringify(solo)}`);
  });
});

suite("[QA-3] portal pre-hop melee gate before far-beacon scoutGoto", async (check) => {
  await check("(a) 3 zombies <=8m |dy|<=4 hp20 _lastHurtAt=0 -> waiting seek-lava-pool-defense expectedWait, 0 goto, budget 0, 0 bans", async () => {
    const t = await gateScene({ 1: zombie(1, 15.5, 64, 10.5), 2: zombie(2, 13.5, 64, 8.5), 3: zombie(3, 13.5, 64, 12.5) }, 20);
    ok(gateWait(t.r), `3z gate: ${JSON.stringify(t.r)}`); eq([t.env.gotoLog.length, t.env.gotoBudget.count, t.bans], [0, 0, 0], "3z goto/budget/bans"); note(t.snap);
  });
  await check("(b) 1 zombie <=8m hp=13 (<16) -> same waiting, expectedWait, 0 goto, 0 bans", async () => {
    const t = await gateScene({ 1: zombie(1, 15.5, 64, 10.5) }, 13);
    ok(gateWait(t.r), `1z hp13 gate: ${JSON.stringify(t.r)}`); eq([t.env.gotoLog.length, t.env.gotoBudget.count, t.bans], [0, 0, 0], "1z hp13 goto/budget/bans"); note(t.snap);
  });
  await check("(c) negative boundaries: 1 zombie 5m hp20, 3 zombies |dy|=5, 3 zombies dist=9m, 3 phantoms 6m, 3 skeletons 6m -> far-beacon hop runs (goto 1, 0 bans)", async () => {
    for (const [label, ents, health] of [
      ["1z-hp20", { 1: zombie(1, 15.5, 64, 10.5) }, 20],
      ["3z-dy5", { 1: zombie(1, 15.5, 69, 10.5), 2: zombie(2, 13.5, 69, 8.5), 3: zombie(3, 13.5, 69, 12.5) }, 20],
      ["3z-dist9", { 1: zombie(1, 19.5, 64, 10.5), 2: zombie(2, 19.5, 64, 9.5), 3: zombie(3, 19.5, 64, 11.5) }, 20],
      ["3phantom-13", { 1: zombie(1, 16.5, 64, 10.5, 13, "phantom"), 2: zombie(2, 15.0, 64, 8.0, 13, "phantom"), 3: zombie(3, 15.0, 64, 13.0, 13, "phantom") }, 13],
      ["3skeleton-20", { 1: zombie(1, 16.5, 64, 10.5, 20, "skeleton"), 2: zombie(2, 15.0, 64, 8.0, 20, "skeleton"), 3: zombie(3, 15.0, 64, 13.0, 20, "skeleton") }, 20],
    ]) {
      const t = await gateScene(ents, health);
      ok(gateHop(t.env, t.r), `${label} must hop: ${JSON.stringify(t.r)} gotos=${t.env.gotoLog.length}`);
      eq(t.bans, 0, `${label} bans`); note(t.snap);
    }
  });
});

suite("[QA-4] in-memory negative control for all 3 key fixes (baseline PASS -> mutant FAIL)", async (check) => {
  await check("(a) revert roof to COBBLE_RE-only -> stone/dirt ceiling hold FAILS", async () => {
    const env0 = nightEnv({ roofs: [[2, STONE]] }), r0 = await seek(P, env0);
    eq([r0.status, r0.reason], ["waiting", "night-shelter-hold"], "baseline roof hold");
    const PM = await loadPortal("mut-roof", (s) => rep(s, ROOF_NEW, ROOF_OLD)), envM = nightEnv({ roofs: [[2, STONE]] }), rM = await seek(PM, envM);
    ok(rM.reason !== "night-shelter-hold", `mutant must lose hold: ${rM.status}/${rM.reason}`);
    eq([r0.status === "waiting", rM.reason !== "night-shelter-hold"], [true, true], "roof mutant evidence");
  });
  await check("(b) disable surface pack escape branch -> dry-fan escape FAILS (no forward/sprint, phaseMove kept)", async () => {
    const b0 = await dryFanRun(Ref); ok(dryFanGood(b0), `baseline dry-fan bad: ${JSON.stringify(b0.mid)}`);
    const RM = await loadReflex("mut-pack", (s) => rep(s, PACK_NEW, "    const packInfo = null;")), m = await dryFanRun(RM.CombatReflex);
    ok(!dryFanGood(m), `mutant must fail dry-fan: ${JSON.stringify(m.mid)}`);
    eq([b0.mid.fwd, m.mid.fwd, m.mid.pm], [true, false, "goto"], "pack mutant evidence");
  });
  await check("(c) disable pre-hop melee gate -> 3-zombie hp20 gate FAILS (launches far-beacon go)", async () => {
    const zs = { 1: zombie(1, 15.5, 64, 10.5), 2: zombie(2, 13.5, 64, 8.5), 3: zombie(3, 13.5, 64, 12.5) };
    const t0 = await gateScene(zs, 20); ok(gateWait(t0.r), `baseline gate bad: ${JSON.stringify(t0.r)}`);
    const PG = await loadPortal("mut-gate", (s) => rep(s, GATE_NEW, "  if (false) {")), tM = await gateScene(zs, 20, PG);
    ok(!gateWait(tM.r), `mutant must not hold: ${JSON.stringify(tM.r)}`);
    eq([t0.r.status, tM.r.status, tM.env.gotoLog.length], ["waiting", "acted", 1], "gate mutant evidence");
  });
});

const PROTECTED = ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"];
const sliceFn = (src, name) => { const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src); if (!m) return ""; const rest = src.slice(m.index + m[0].length), n = rest.search(/\n(?:export )?(?:async )?function /); return n < 0 ? src.slice(m.index) : src.slice(m.index, m.index + m[0].length + n); };

suite("[QA-5] immutable git audit 4ead957..9f8a424, protected functions, invariants and hygiene", async (check) => {
  await check("(a) pinned 3 files (+16/-1, +4/-0, +57/-3 nets 15/4/54 <= 25/15/55), 10/10 protected functions, anchors, 0 diff untouched/frozen/tests, no seed coords", async () => {
    const repo = new URL("../../", import.meta.url), git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" }), base = "4ead957", author = "9f8a424";
    const portal = "agent/src/stages/overworld/portal.js", clear = "agent/src/clear-run.js", reflex = "agent/src/combat-reflex.js", cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js";
    eq(git("branch", "--show-current").trim(), "work/legit-dragon", "branch");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["4", "0", clear], ["57", "3", reflex], ["16", "1", portal]], "exactly 3 files");
    ok([16 - 1 <= 25, 4 - 0 <= 15, 57 - 3 <= 55].every(Boolean), "diff limits");
    const pa = git("show", `${base}:${portal}`), pb = git("show", `${author}:${portal}`);
    for (const nm of PROTECTED) { const a = sliceFn(pa, nm), b = sliceFn(pb, nm); ok(a.length > 0 && a === b, `protected ${nm}`); }
    for (const tok of [`reason: "night-shelter-hold", expectedWait: true`, `const night = typeof tod === "number"`, `12542`, `23460`, `night shelter hold`, `activeSpeedrunCast`, `if (hostile || state._portalEverSurfaced === true || roof || bot._inShelter === true) {`]) ok(pb.includes(tok), `portal anchor ${tok.slice(0, 50)}`);
    const rb = git("show", `${author}:${reflex}`), cb = git("show", `${author}:${clear}`);
    for (const tok of [`_surfacePackInfo(radius = 7)`, `_surfacePackEscape(info, now = Date.now())`, `PACK_MELEE_SKIP`, `!this._surfacePacked(7)`]) ok(rb.includes(tok), `reflex anchor ${tok.slice(0, 50)}`);
    for (const tok of [`out.packed = out.threats.length >= 3 || (out.threats.length >= 2 && spread >= Math.PI / 2);`, `setControlState("forward", true); bot.setControlState("sprint", true);`, `}, 1100);`, `bot._phaseMove = null;`]) ok(rb.includes(tok), `reflex anchor ${tok.slice(0, 50)}`);
    for (const tok of [`if (step.reason === "night-shelter-hold") {`, `act("nightSealWait")`, `harness?.noteNightHold?.()`]) ok(cb.includes(tok), `clear-run anchor ${tok}`);
    for (const f of [cast, "agent/src/stages/nether/equipment.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", `untouched ${f}`);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}..${author}`);
    const cs = git("show", `${author}:${cast}`), cs0 = git("show", `${base}:${cast}`);
    eq(git("diff", base, author, "--", cast), "", "speedrun-cast 0 diff");
    eq([lines(cs), lines(cs0)], [817, 817], "speedrun-cast 817");
    ok(cs.split("\n")[699].startsWith("export async function coolStarterPadStep("), "speedrun-cast :700");
    eq(cs.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`], "Vec3-only");
    const S = await import(new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url));
    eq(Object.keys(S).sort(), ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"].sort(), "18 exports");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); };
    eq(planLit(cs), planLit(cs0), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length], [10, 6, 17, 2], "MOLD shape");
    const added = git("diff", "-U0", base, author, "--", "agent/src/").split("\n").filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1)).join("\n");
    for (const bad of ["105,71,109", "141,48,104", "107,61,188", "109,68,104", "107,70,104", "102,72,112", "105,65,189", "13,23", "14,24"]) ok(!added.includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added, /\b(?:[1-9]\d+|\d{2,})\s*,\s*\d+\s*,\s*\d+\b/);
  });
  await check("(b) ledger invariants, 0 warnings standalone, <=550 lines, clean EOF, no raw timer call, pinned range only, src/test untouched", async () => {
    ok(ledger.length >= 12, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron, e.leaks], [true, true, 0, [0, 0], 0], e.label);
    await settle(); eq(warnings, [], "0 warnings");
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    ok(n <= 550, `wc ${n} <= 550`); ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"9f8a424"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
