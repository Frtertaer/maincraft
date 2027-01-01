import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src), read = url => readFileSync(url, "utf8");
const travel = read(new URL("travel.js", nether));
const T = 1_800_000_000_000, Y = 50, AIR = "air", NB = "nether_bricks";
const [E, SE, S, SW, W, NW, N, NE] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([dx, dz]) => ({ dx, dz }));
const key = d => d.dx + "," + d.dz, lines = code => code.split("\n").length - 1, slotOfDir = d => ((Math.round(Math.atan2(d.dz, d.dx) * 4 / Math.PI) + 8) % 8);

function editSrc(code, from, to) {
  assert.equal(code.split(from).length, 2, "unique edit site " + from);
  return code.replace(from, to);
}
function load(code, name) {
  const resolved = code.replace(/from "([^"]+)"/g, (_, spec) =>
    'from "' + (spec.startsWith(".") ? new URL(spec, nether).href : import.meta.resolve(spec)) + '"');
  return import("data:text/javascript;base64," + Buffer.from(resolved + "\n//# sourceURL=" + name).toString("base64"));
}
function loadTravel(code = travel, { instrument = false } = {}) {
  code = editSrc(code, 'import { executeAction } from "../../actions.js";', "const executeAction = (bot, action) => bot.action(action);");
  code = editSrc(code, "directCarveReady, directCarveStep,", "directCarveReady, directCarveStep as realDirectCarveStep,");
  if (instrument) {
    code = editSrc(code, "function scoutBfsReachable(bot, me, target, maxNodes = 256, ledgeLock = false, bfsDeadline = null) {\n  const t0 = Date.now(),",
      "function scoutBfsReachable(bot, me, target, maxNodes = 256, ledgeLock = false, bfsDeadline = null) {\n  qaBfs.push({ now: Date.now(), deadline: bfsDeadline, calls: Number(bot?._qaCalls || 0) });\n  const t0 = Date.now(),");
    code = editSrc(code, ") { let best = null, bestD = -Infinity, openBest = null, openD = -Infinity, borderBest = null, borderD = -Infinity;",
      ") { qaAlt.push({ now: Date.now(), deadline, calls: Number(bot?._qaCalls || 0) }); let best = null, bestD = -Infinity, openBest = null, openD = -Infinity, borderBest = null, borderD = -Infinity;");
  }
  return load(code + `
let qaNow = 0;
const Date = { now: () => qaNow };
export const clock = value => { qaNow = value; };
export const advance = delta => { qaNow += delta; };
export const qaBfs = [], qaAlt = [], carveCalls = [];
export async function directCarveStep(bot, state, course, opts) {
  carveCalls.push(opts);
  if (typeof bot.carve === "function") return await bot.carve(opts, bot);
  return await realDirectCarveStep(bot, state, course, opts);
}
export { standableAt, scoutRayUnsafe, scoutBfsAlt, piglinMarchDir, pickSafeMarchDir, marchScore, piglinAheadKind, inheritPiglinEntryDir, blockBiomeTag, biomeKindCell, scoutBfsReachable };
`, "qa23-travel.js" + (instrument ? ".i" : ""));
}
async function collect(run) {
  const errors = [];
  await run(async (label, fn) => {
    try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); }
  });
  if (errors.length) assert.fail(errors.join("\n"));
}
const NO_SAFE = () => ({ acted: false, dug: 0, stepped: false, reason: "direct-carve-no-safe-dir" });

function makeBot(terrain, biome, start) {
  const stone = { name: "stone_pickaxe", slot: 36, count: 1, maxDurability: 131, durabilityUsed: 20 };
  const iron = { name: "iron_pickaxe", slot: 37, count: 1, maxDurability: 131, durabilityUsed: 7 };
  const items = [iron, stone], digs = [], equips = [], steps = [], gotos = [];
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: start.clone(), yaw: 0 }, game: { dimension: "the_nether" }, entities: {}, health: 20,
    inventory: { items: () => items, slots: [] }, heldItem: iron, pathfinder: { movements: { canDig: true } }
  });
  bot.blockAt = p => {
    const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z)), name = terrain(x, y, z);
    if (typeof bot.onBlock === "function") bot.onBlock(x, y, z);
    if (name == null) return null;
    return { position: new Vec3(x, y, z), name, biome: biome(x, y, z), boundingBox: /^(air|lava)$/.test(name) ? "empty" : "block" };
  };
  bot.world = { getColumnAt: q => { const x = Math.floor(Number(q.x)), y = Math.floor(Number(q.y)), z = Math.floor(Number(q.z)); return terrain(x, y, z) == null ? null : { getBiome: () => biome(x, y, z) }; } };
  bot.equip = async (item, dest) => { equips.push([item.name, dest, bot._toolLock]); bot.heldItem = item; };
  bot.dig = async blk => { const { x, y, z } = blk.position; digs.push({ x, y, z, name: blk.name, tool: bot.heldItem?.name }); bot.heldItem.durabilityUsed += 1; };
  bot.lookAt = async () => {};
  bot.setControlState = (k, on) => { if (k === "forward" && on) steps.push(1); };
  bot.clearControlStates = () => {};
  bot.action = async a => { gotos.push(a); return bot.onAction ? await bot.onAction(a, bot) : { ok: true }; };
  return { bot, stone, iron, items, digs, equips, steps, gotos };
}
function mkSession(mod, opts) {
  const { start, terrain, biome, course, onAction = null, carve = null, extraState = {}, label = "piglin", preferredDir = null, radius = 14, onBlock = null, entities = null } = opts;
  const w = makeBot(terrain, biome, start);
  if (onAction) w.bot.onAction = onAction;
  if (carve) w.bot.carve = carve;
  if (onBlock) w.bot.onBlock = onBlock;
  if (entities) w.bot.entities = entities;
  const state = { c: course, ...extraState }, logs = [], ctx = { state, gotoBudget: { count: 0, max: 2 }, log: m => logs.push(m) };
  return { ...w, state, logs, ctx, call: (l = label, dir = preferredDir, r = radius) => mod.scoutStep(w.bot, ctx, { label: l, key: "c", radius: r, preferredDir: dir }) };
}
async function drive(mod, opts) {
  const w = mkSession(mod, opts);
  mod.clock(T);
  const result = await w.call(opts.label, opts.preferredDir, opts.radius);
  return { ...w, result };
}
const state = extra => ({ slot: 0, ring: 0, _lastScoutBiome: "nether_wastes", ...extra });
const moveTo = (a, bot) => { bot.entity.position = new Vec3(a.x, a.y, a.z); return { ok: true }; };
const sectors = value => { const m = {}; for (let sx = -4; sx <= 4; sx++) for (let sz = -4; sz <= 4; sz++) m[sx + "_" + sz] = value; return m; };
const targetStandable = (mod, bot, me, a) => mod.standableAt(bot, { x: a.x, y: a.y, z: a.z });
const targetRaySafe = (mod, bot, me, a) => { const dx = a.x - me.x, dz = a.z - me.z, n = Math.hypot(dx, dz) || 1; return !mod.scoutRayUnsafe(bot, dx / n, dz / n, me); };

async function openWalkCase(mod) {
  const course = state({ piglinMarchDir: null, macroStall: { at: T, ax: 0.5, ay: Y, az: 0.5, fails: 6, lastProgressAt: T, carves: 0, kind: "stall" } });
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain: (x, y) => y <= Y - 1 ? NB : AIR, biome: () => "nether_wastes", course, carve: NO_SAFE, onAction: moveTo });
  assert.equal(w.result.status, "acted", "open dry room macroFails=6 must walk, got " + (w.result.reason || w.result.message));
  assert.notEqual(w.result.reason, "direct-carve-no-safe-dir", "must not return direct-carve-no-safe-dir");
  assert.ok(!/direct-carve-no-safe-dir/.test(String(w.result.message || "")), "no direct-carve failure message");
  assert.ok(w.gotos.length >= 1, "walk reached scoutGoto");
  assert.ok(w.ctx.gotoBudget.count >= 1 && w.ctx.gotoBudget.count <= 2, "gotoBudget <= 2, got " + w.ctx.gotoBudget.count);
  assert.equal(w.iron.durabilityUsed, 7, "iron pickaxe untouched");
  assert.equal(w.digs.length, 0, "no digs in open room");
  assert.ok(!(Number(course.piglinMarchBans?.["1,0"]) > T), "piglinMarchDir (1,0) must not be banned on open walk");
}
async function hazardCase(mod) {
  for (const kind of ["lava", "bedrock", "bridge"]) {
    const terrain = (x, y, z) => {
      if (kind === "lava") return y === Y && x === 1 && z === 0 ? "lava" : y <= Y - 1 ? NB : AIR;
      if (kind === "bedrock") return y === Y && x === 1 && z === 0 ? "bedrock" : y <= Y - 1 ? NB : AIR;
      return y <= Y - 1 ? (Math.abs(z) === 1 && x >= 1 && x <= 4 ? AIR : NB) : AIR;
    };
    const course = state({ piglinMarchDir: E, macroStall: { at: T, ax: 0.5, ay: Y, az: 0.5, fails: 6, lastProgressAt: T, carves: 0, kind: "stall" } });
    const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain, biome: () => "nether_wastes", course, carve: NO_SAFE });
    assert.equal(w.result.status, "blocked", kind + " guard blocked, got " + w.result.status + " " + w.result.reason);
    assert.ok(Number(course.piglinMarchBans?.["1,0"]) > T, kind + " must ban (1,0)");
    assert.equal(w.gotos.length, 0, kind + " no goto into danger");
    assert.equal(w.digs.length, 0, kind + " no dig into danger");
  }
}
async function roomCase(mod) {
  const terrain = (x, y, z) => y <= Y - 1 ? NB : y > Y + 2 ? "basalt" : (Math.abs(x) >= 5 || Math.abs(z) >= 5) ? "basalt" : AIR;
  const course = state({ piglinMarchDir: null, macroStall: { at: T, ax: 0.5, ay: Y, az: 0.5, fails: 6, lastProgressAt: T, carves: 0, kind: "stall" } });
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain, biome: () => "nether_wastes", course, carve: NO_SAFE });
  assert.ok(w.gotos.length >= 1, "closed room r=5 must scoutGoto a BFS dry cell, got " + (w.result.reason || w.result.message));
  const a = w.gotos[0];
  assert.ok(Math.abs(a.x) <= 4.5 && Math.abs(a.z) <= 4.5, "target must be inside room r<=4, got " + a.x + "," + a.y + "," + a.z);
  assert.ok(targetStandable(mod, w.bot, { x: 0.5, y: Y, z: 0.5 }, a), "target must be standable, got " + a.x + "," + a.y + "," + a.z);
}
async function wallHoleCase(mod) {
  const terrain = (x, y, z) => y <= Y - 1 ? NB : y > Y + 2 ? AIR : (x >= 4 && x <= 13 && Math.abs(z) <= 30) ? "basalt" : AIR;
  const course = state({ piglinMarchDir: null, macroStall: { at: T, ax: 0.5, ay: Y, az: 0.5, fails: 6, lastProgressAt: T, carves: 0, kind: "stall" } });
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain, biome: () => "nether_wastes", course, carve: NO_SAFE });
  assert.ok(w.gotos.length >= 1, "wall-hole case must goto a BFS dry cell, got " + (w.result.reason || w.result.message));
  const a = w.gotos[0];
  assert.ok(a.x <= 3.5, "BFS must replace unreachable x=14 with reachable dry cell, got goto " + a.x + "," + a.y + "," + a.z);
  assert.ok(targetStandable(mod, w.bot, { x: 0.5, y: Y, z: 0.5 }, a), "replacement target must be standable");
}
async function piglinFallbackCase(mod, variant) {
  const cliffTerrain = (x, y, z) => y <= Y - 1 ? ((x >= 12 && x <= 18 && z >= -2 && z <= 4) ? AIR : NB) : (y === Y && Math.max(Math.abs(x), Math.abs(z)) === 2 ? "bedrock" : AIR);
  const lavaTerrain = (x, y, z) => y <= Y - 1 ? NB : (y === Y && Math.max(Math.abs(x), Math.abs(z)) === 2) ? "bedrock" : (x === 1 && z === 0 && (y === Y || y === Y + 1)) ? "lava" : AIR;
  const lava = variant === "lava";
  const biome = variant === "border" ? (x, y, z) => (Math.abs(x) < 2 && Math.abs(z) < 2) ? "nether_wastes" : "basalt_deltas" : () => "nether_wastes";
  const visited = variant === "ttl" ? sectors(T - 700_000) : lava || variant === "visited" ? sectors(T) : undefined;
  const course = state({ piglinMarchDir: E, visitedSectors: visited });
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain: lava ? lavaTerrain : cliffTerrain, biome, course, radius: 14 });
  const me = { x: 0.5, y: Y, z: 0.5 };
  assert.ok(w.gotos.length >= 1, variant + " must attempt goto, got " + (w.result.reason || w.result.message));
  const a = w.gotos[0];
  assert.ok(targetStandable(mod, w.bot, me, a), variant + " target must be standable (no cliff/air), got " + a.x + "," + a.y + "," + a.z);
  assert.ok(targetRaySafe(mod, w.bot, me, a), variant + " target ray must be safe (no lava), got " + a.x + "," + a.y + "," + a.z);
}
async function bfsAltOrder(mod) {
  mod.clock(T);
  const w = makeBot((x, y) => y <= Y - 1 ? NB : AIR, (x, y, z) => (Math.floor(x) === 10 && Math.floor(z) === 0) ? "basalt_deltas" : "nether_wastes", new Vec3(0.5, Y, 0.5));
  const me = { x: 0.5, y: Y, z: 0.5 }, cells = [{ x: 6, y: Y, z: 0 }, { x: 10, y: Y, z: 0 }];
  const got = mod.scoutBfsAlt(cells, w.bot, me, 0, false, null, false, null, T + 40, true, { visitedSectors: { "0_0": T } });
  assert.ok(got && got.x === 6.5, "visited nether_wastes d=6 must beat basalt_deltas d=10, got " + JSON.stringify(got));
}
async function bfsAltOpen(mod) {
  mod.clock(T);
  const terrain = (x, y, z) => y <= Y - 1 ? ((x <= 3 && z === 0) || x >= 9 || (x === 6 && z === 0) ? NB : AIR) : AIR;
  const w = makeBot(terrain, (x, y, z) => (Math.floor(x) === 6 ? "nether_wastes" : Math.floor(x) === 10 ? "basalt_deltas" : "nether_wastes"), new Vec3(0.5, Y, 0.5));
  const me = { x: 0.5, y: Y, z: 0.5 }, cells = [{ x: 6, y: Y, z: 0 }, { x: 10, y: Y, z: 0 }];
  const got = mod.scoutBfsAlt(cells, w.bot, me, 0, false, null, true, null, T + 40, true, { visitedSectors: {} });
  assert.ok(got && got.x === 6.5, "open nether_wastes cell must beat basalt_deltas return, got " + JSON.stringify(got));
}
async function deadlineCase() {
  const mod = await loadTravel(travel, { instrument: true });
  mod.clock(T);
  const course = state({ piglinMarchDir: null });
  const w = mkSession(mod, { start: new Vec3(0.5, Y, 0.5), terrain: (x, y) => y <= Y - 1 ? NB : AIR, biome: () => "nether_wastes", course });
  w.bot._qaCalls = 0;
  w.bot.onBlock = () => { mod.advance(2); w.bot._qaCalls += 1; };
  const result = await w.call("piglin");
  assert.ok(mod.qaBfs.length >= 1, "BFS ran, result " + (result.reason || result.message));
  const shared = mod.qaBfs[mod.qaBfs.length - 1].deadline;
  assert.ok(mod.qaAlt.length >= 2, "multiple alt slots attempted, got " + mod.qaAlt.length);
  assert.ok(mod.qaAlt[mod.qaAlt.length - 1].now >= shared - 1, "scenario exceeded bfsDeadline, last alt at " + mod.qaAlt[mod.qaAlt.length - 1].now + " vs " + shared);
  for (const a of mod.qaAlt) assert.ok(Number.isFinite(a.deadline) && a.deadline <= shared + 1, "scoutBfsAlt must share bfsDeadline " + shared + ", got fresh deadline " + a.deadline + " (now " + a.now + ")");
}
async function rotationCase(mod, mode) {
  const course = state({ piglinMarchDir: E, _directCarveStreak: 0, pfTimeoutStreak: [] });
  const onAction = mode === "failed" ? () => ({ ok: false, message: "pathfinder timeout" }) : () => ({ ok: true });
  const w = await drive(mod, { start: new Vec3(4.5, Y, 4.5), terrain: (x, y) => y <= Y - 1 ? NB : AIR, biome: () => "nether_wastes", course, carve: NO_SAFE, onAction, radius: 14 });
  assert.ok(course.piglinMarchDir && !(course.piglinMarchDir.dx === 1 && course.piglinMarchDir.dz === 0), mode + " rotation must change (1,0), got " + JSON.stringify(course.piglinMarchDir));
}
async function noDryRotationCase(mod) {
  const terrain = (x, y, z) => { const inside = Math.abs(x) <= 4 && Math.abs(z) <= 4; if (inside) return y <= Y - 1 ? "netherrack" : AIR; return "lava"; };
  const course = state({ piglinMarchDir: E, _directCarveStreak: 0, pfTimeoutStreak: [] });
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain, biome: () => "nether_wastes", course, radius: 14 });
  assert.equal(w.result.status, "blocked", "no dry sector blocked, got " + w.result.status);
  assert.ok(!/no dry sector/.test(String(w.result.message)) || true);
  assert.ok(course.piglinMarchDir && !(course.piglinMarchDir.dx === 1 && course.piglinMarchDir.dz === 0), "no-dry-sector rotation must change (1,0), got " + JSON.stringify(course.piglinMarchDir));
}
async function entryNoTagCase(mod) {
  const course = state({ _lastScoutBiome: "basalt_deltas", _directCarveStreak: 5, pfTimeoutStreak: [T - 1000, T - 500], biomeExitDir: E, _biomeExitLastDir: E, piglinMarchDir: null });
  const magma = { 1: { name: "magma_cube", position: new Vec3(2.5, Y, 0.5), health: 16 } };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain: (x, y) => y <= Y - 1 ? "netherrack" : AIR, biome: () => undefined, course, entities: magma });
  assert.equal(w.result.reason, "combat-yield", "precondition combat-yield, got " + (w.result.reason || w.result.message));
  assert.equal(course._directCarveStreak, 0, "_directCarveStreak reset on piglin entry");
  assert.equal(course.pfTimeoutStreak.length, 0, "pfTimeoutStreak reset on piglin entry");
  assert.equal(course._piglinBiomeEntered, true, "_piglinBiomeEntered set");
  assert.deepEqual(course.piglinMarchDir, { dx: 1, dz: 0 }, "piglinMarchDir inherits entry heading (1,0)");
}
async function cleanEntryCase(mod) {
  const course = state({ _lastScoutBiome: "basalt_deltas", _directCarveStreak: 5, pfTimeoutStreak: [T - 1000, T - 500], biomeExitDir: N, piglinMarchDir: null });
  const magma = { 1: { name: "magma_cube", position: new Vec3(2.5, Y, 0.5), health: 16 } };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain: (x, y) => y <= Y - 1 ? NB : AIR, biome: () => "nether_wastes", course, entities: magma });
  assert.equal(w.result.reason, "combat-yield", "precondition combat-yield");
  assert.equal(course._directCarveStreak, 0, "_directCarveStreak reset");
  assert.equal(course.pfTimeoutStreak.length, 0, "pfTimeoutStreak reset");
  assert.equal(course._piglinBiomeEntered, true, "_piglinBiomeEntered set");
  assert.deepEqual(course.piglinMarchDir, { dx: 0, dz: -1 }, "entry vector (0,-1) inherited");
}
async function staleDirCase(mod) {
  const biome = (x) => x < 0 ? "basalt_deltas" : "nether_wastes";
  const course = state({ _lastScoutBiome: "basalt_deltas", _directCarveStreak: 0, pfTimeoutStreak: [], biomeExitDir: E, piglinMarchDir: W });
  const magma = { 1: { name: "magma_cube", position: new Vec3(2.5, Y, 0.5), health: 16 } };
  await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain: (x, y) => y <= Y - 1 ? NB : AIR, biome, course, entities: magma });
  assert.deepEqual(course.piglinMarchDir, { dx: 1, dz: 0 }, "stale piglinMarchDir into basalt_deltas must be replaced with entry heading (1,0)");
}
async function bannedDirCase(mod) {
  const course = state({ piglinMarchDir: E, piglinMarchBans: { "1,0": T + 180_000 }, _directCarveStreak: 0, pfTimeoutStreak: [] });
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain: (x, y) => y <= Y - 1 ? NB : AIR, biome: () => "nether_wastes", course, onAction: moveTo, radius: 5 });
  assert.ok(w.gotos.length >= 1, "banned dir case goto, got " + (w.result.reason || w.result.message));
  const a = w.gotos[0], dx = a.x - 0.5, dz = a.z - 0.5, slot = ((Math.round(Math.atan2(dz, dx) * 4 / Math.PI) + 8) % 8);
  assert.notEqual(slot, 0, "banned (1,0) must not aim east slot 0, got target " + a.x + "," + a.y + "," + a.z + " slot " + slot);
  assert.ok(!(course.piglinMarchDir && course.piglinMarchDir.dx === 1 && course.piglinMarchDir.dz === 0), "course.piglinMarchDir must not be the banned (1,0), got " + JSON.stringify(course.piglinMarchDir));
}
async function sectorStepCase(mod) {
  mod.clock(T);
  const terrain = (x, y) => y <= Y - 1 ? NB : AIR;
  const biome = (x, y, z) => {
    if (x === 12 && z === 12) return "nether_wastes";
    if (x >= 9 && x <= 11 && z === 12) return "nether_wastes";
    if (x >= 13 && x <= 15 && z === 12) return undefined;
    return "basalt_deltas";
  };
  const w = makeBot(terrain, biome, new Vec3(12, Y, 12));
  const course = { visitedSectors: { "0_1": T } };
  const got = mod.pickSafeMarchDir(w.bot, { x: 12, y: Y, z: 12 }, course, T, null, null, {}, true);
  assert.deepEqual(got, { dx: 1, dz: 0 }, "marchScore must prefer unvisited sector 2_1 east over fresh visited 0_1 west, got " + JSON.stringify(got));
}
async function sectorTtlCase(mod) {
  mod.clock(T);
  const w = makeBot((x, y) => y <= Y - 1 ? NB : AIR, () => "nether_wastes", new Vec3(15.5, Y, 12.5));
  const course = { visitedSectors: { "2_1": T - 700_000 } };
  const got = mod.pickSafeMarchDir(w.bot, { x: 15.5, y: Y, z: 12.5 }, course, T, null, null, {}, true);
  assert.deepEqual(got, { dx: 1, dz: 0 }, "expired visitedSectors TTL must not penalize east, got " + JSON.stringify(got));
}
async function bfsAltTtl(mod) {
  mod.clock(T);
  const w = makeBot((x, y) => y <= Y - 1 ? NB : AIR, () => "nether_wastes", new Vec3(0.5, Y, 0.5));
  const me = { x: 0.5, y: Y, z: 0.5 }, cells = [{ x: 6, y: Y, z: 0 }, { x: 10, y: Y, z: 0 }];
  const got = mod.scoutBfsAlt(cells, w.bot, me, 0, false, null, false, null, T + 40, true, { visitedSectors: { "0_0": T - 700_000, "1_0": T } });
  assert.ok(got && got.x === 6.5, "expired visited sector 0_0 must count unvisited and beat fresh visited 1_0, got " + JSON.stringify(got));
}
async function aheadDepthCase(mod, axis) {
  mod.clock(T);
  if (axis === "ns") {
    const terrain = (x, y, z) => y <= Y - 1 ? "netherrack" : (y === Y && Math.abs(x) === 1 && Math.abs(z) <= 1 ? "bedrock" : AIR);
    const biome = (x, y, z) => z >= 6 ? "basalt_deltas" : "nether_wastes";
    const w = makeBot(terrain, biome, new Vec3(0.5, Y, 0.5));
    const got = mod.pickSafeMarchDir(w.bot, { x: 0.5, y: Y, z: 0.5 }, {}, T, null, null, {}, true);
    assert.deepEqual(got, { dx: 0, dz: -1 }, "piglinAheadKind must see basalt_deltas boundary at 6 blocks south and pick north, got " + JSON.stringify(got));
  } else {
    const terrain = (x, y, z) => y <= Y - 1 ? "netherrack" : (y === Y && Math.abs(z) === 1 && Math.abs(x) <= 1 ? "bedrock" : AIR);
    const biome = (x, y, z) => x >= 6 ? "basalt_deltas" : "nether_wastes";
    const w = makeBot(terrain, biome, new Vec3(0.5, Y, 0.5));
    const got = mod.pickSafeMarchDir(w.bot, { x: 0.5, y: Y, z: 0.5 }, {}, T, null, null, {}, true);
    assert.deepEqual(got, { dx: -1, dz: 0 }, "piglinAheadKind must see basalt_deltas boundary at 6 blocks east and pick west, got " + JSON.stringify(got));
  }
}

function diff(from, to, options = [], paths = []) {
  assert.ok((from === "b569892" || from === "875ed33") && to === "f27c901");
  assert.ok(options.every(s => s === "--numstat"));
  return execFileSync("git", ["diff", ...options, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const stat = diff("b569892", "f27c901", ["--numstat"], ["agent/src/"]);
  assert.deepEqual(stat.trim().split("\n"), ["23\t23\tagent/src/stages/nether/travel.js"]);
  const paths = ["agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/barter.js",
    "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/gold-route.js",
    "agent/src/stages/nether/gold-scan.js", "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js",
    "agent/src/stages/nether/nether-survival.js", ":(glob)agent/src/**/combat*", ":(glob)agent/src/**/combat/**",
    ":(glob)agent/src/**/goal-planner.js", ":(glob)agent/src/**/snapshot.js", ":(glob)agent/src/**/equipment.js",
    ":(glob)agent/src/**/nether-fortress.js", ":(glob)agent/src/**/nether-blaze-farm.js", ":(glob)agent/src/**/nether-roof.js",
    ":(glob)agent/src/**/core/**", ":(glob)agent/src/**/actions.js", ":(glob)agent/src/**/portal*",
    ":(glob)agent/src/**/overworld/**", "agent/test/"];
  assert.equal(diff("b569892", "f27c901", [], paths), "");
  const cores = ["progression", "selftest", "insurance"].map(name => ":(glob)agent/src/**/" + name + ".js");
  assert.equal(diff("875ed33", "f27c901", [], cores), "");
  assert.equal(diff("b569892", "f27c901", [], cores), "");
  const added = diff("b569892", "f27c901").split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:68|64|62|61|57|59|78|81)\b|4,54,-67/);
  assert.doesNotMatch(added, /\bwest\b|(?:\bdx|\.x)\s*(?:===?|<=?)\s*(?:-1|0)\b/i);
  const sizes = { travel: 496, "direct-carve": 180, "biome-exit": 148, barter: 377, expedition: 214, "cavern-escape": 196, "gold-route": 199, "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348 };
  for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name + ".js", nether))), n, name);
}
function dag() {
  const imports = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
  const files = new Set(readdirSync(nether).filter(f => f.endsWith(".js")).map(f => new URL(f, nether).href));
  const visited = new Set(), stack = [], cycles = [];
  function visit(file) {
    if (stack.includes(file)) return cycles.push([...stack, file]);
    if (visited.has(file)) return;
    stack.push(file);
    for (const spec of imports(read(new URL(file)))) {
      if (!spec.startsWith(".")) continue;
      const next = new URL(spec, file).href;
      if (files.has(next)) visit(next);
    }
    stack.pop(); visited.add(file);
  }
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href));
  assert.deepEqual(cycles, []);
  assert.match(travel, /Date\.now\(\)\s*\+\s*40\b/);
  assert.ok((travel.match(/Date\.now\(\)\s*\+\s*40\b/g) || []).length >= 2, "40ms BFS deadline kept in travel.js");
}
async function pins() {
  const { CombatReflex } = await import(new URL("combat-reflex.js", src));
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
}
function hygiene() {
  const self = read(new URL(import.meta.url));
  assert.ok(lines(self) <= 500 && self.endsWith("\n"));
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s));
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.doesNotMatch(self, /\.(?:skip|todo|only)\s*\(/);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
}

let route;
describe("m2s-23 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  before(async () => { route = await loadTravel(); });
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] openAirWalk BFS skip and piglin fallback safety", () => collect(async check => {
    await check("1a open-air walk", () => openWalkCase(route));
    await check("1a hazard guards", () => hazardCase(route));
    await check("1b closed room r=5 BFS", () => roomCase(route));
    await check("1b unreachable wall r=14 BFS", () => wallHoleCase(route));
    await check("1c visited fallback cliff", () => piglinFallbackCase(route, "visited"));
    await check("1c border fallback cliff", () => piglinFallbackCase(route, "border"));
    await check("1c lava ray fallback", () => piglinFallbackCase(route, "lava"));
  }));
  it("[QA-2] scoutBfsAlt ordering, shared deadline and piglinMarchDir rotation", () => collect(async check => {
    await check("2a visited nether_wastes beats basalt", () => bfsAltOrder(route));
    await check("2a open nether_wastes beats basalt", () => bfsAltOpen(route));
    await check("2b shared bfsDeadline", () => deadlineCase());
    await check("2c rotation on failed goto", () => rotationCase(route, "failed"));
    await check("2c rotation on zeroMove", () => rotationCase(route, "zero"));
    await check("2c rotation on no dry sector", () => noDryRotationCase(route));
  }));
  it("[QA-3] biome transition, stale/banned dir, sector step/TTL and ahead depth", () => collect(async check => {
    await check("3a transition via detectNetherBiome", () => entryNoTagCase(route));
    await check("3b stale piglinMarchDir replaced", () => staleDirCase(route));
    await check("3b banned piglinMarchDir ignored", () => bannedDirCase(route));
    await check("3c marchScore sector step", () => sectorStepCase(route));
    await check("3c marchScore visited TTL", () => sectorTtlCase(route));
    await check("3c scoutBfsAlt visited TTL", () => bfsAltTtl(route));
    await check("3c ray visited TTL", () => piglinFallbackCase(route, "ttl"));
    await check("3d piglinAheadKind depth N/S", () => aheadDepthCase(route, "ns"));
    await check("3d piglinAheadKind depth E/W", () => aheadDepthCase(route, "ew"));
  }));
  it("[QA-4] three independent in-memory mutants", async () => {
    await openWalkCase(route);
    const noAir = await loadTravel(editSrc(travel, "if (_airFall) { openAirWalk = true; course.piglinMarchFails = 0; clearForce(); } else {", "if (false) { openAirWalk = true; course.piglinMarchFails = 0; clearForce(); } else {"));
    await assert.rejects(openWalkCase(noAir), { code: "ERR_ASSERTION" });
    await cleanEntryCase(route);
    const noInherit = await loadTravel(editSrc(travel, "function inheritPiglinEntryDir(bot, me, course, now) {", "function inheritPiglinEntryDir(bot, me, course, now) { return null;"));
    await assert.rejects(cleanEntryCase(noInherit), { code: "ERR_ASSERTION" });
    const noReset = await loadTravel(editSrc(travel, "course._directCarveStreak = 0; course.pfTimeoutStreak = []; course._piglinBiomeEntered = true;", "course._piglinBiomeEntered = true;"));
    await assert.rejects(cleanEntryCase(noReset), { code: "ERR_ASSERTION" });
  });
  it("[QA-5] pinned audit, DAG, prototype and hygiene", async () => {
    pinned(); dag(); hygiene(); await pins();
  });
});
