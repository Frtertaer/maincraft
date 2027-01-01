import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";
import * as bioMod from "../src/stages/nether/biome-exit.js";
import * as dcMod from "../src/stages/nether/direct-carve.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src), read = url => readFileSync(url, "utf8");
const travel = read(new URL("travel.js", nether)), bioSrc = read(new URL("biome-exit.js", nether)), dcSrc = read(new URL("direct-carve.js", nether));
const T = 1_800_000_000_000, Y = 50, NB = "netherrack", AIR = "air";
const DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([dx, dz]) => ({ dx, dz }));
const lines = code => code.split("\n").length - 1;
const netherBiome = () => "nether_wastes";

function editSrc(code, from, to) {
  assert.equal(code.split(from).length, 2, "unique edit site " + from);
  return code.replace(from, to);
}
function load(code, name) {
  const resolved = code.replace(/from "([^"]+)"/g, (_, spec) => 'from "' + (spec.startsWith(".") ? new URL(spec, nether).href : import.meta.resolve(spec)) + '"');
  return import("data:text/javascript;base64," + Buffer.from(resolved + "\n//# sourceURL=" + name).toString("base64"));
}
function loadTravel(code = travel) {
  code = editSrc(code, 'import { executeAction } from "../../actions.js";', "const executeAction = (bot, action) => bot.action(action);");
  code = editSrc(code, "directCarveReady, directCarveStep,", "directCarveReady, directCarveStep as realDirectCarveStep,");
  return load(code + `
let qaNow = 0; const Date = { now: () => qaNow };
export const clock = value => { qaNow = value; };
export const advance = delta => { qaNow += delta; };
export const carveCalls = [];
export async function directCarveStep(bot, state, course, opts) { carveCalls.push(opts); if (typeof bot.carve === "function") return await bot.carve(opts, bot); return await realDirectCarveStep(bot, state, course, opts); }
export { standableAt, scoutRayUnsafe, scoutBfsAlt, scoutBfsReachable, noCarveBanned, banNoCarveCell, noSafeBump };
`, "qa24-travel.js");
}
async function collect(run) {
  const errors = [];
  await run(async (label, fn) => {
    try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); }
  });
  if (errors.length) assert.fail(errors.join("\n"));
}
function makeBot(terrain, biome, start) {
  const stone = { name: "stone_pickaxe", slot: 36, count: 1, maxDurability: 131, durabilityUsed: 20 };
  const iron = { name: "iron_pickaxe", slot: 37, count: 1, maxDurability: 131, durabilityUsed: 7 };
  const items = [iron, stone], digs = [], equips = [], steps = [], gotos = [], removed = new Set();
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: start.clone(), yaw: 0 }, game: { dimension: "the_nether" }, entities: {}, health: 20,
    inventory: { items: () => items, slots: [] }, heldItem: iron, pathfinder: { movements: { canDig: true } }
  });
  bot.blockAt = p => {
    const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z)), name = terrain(x, y, z);
    if (typeof bot.onBlock === "function") bot.onBlock(x, y, z);
    if (name == null) return null;
    if (removed.has(`${x},${y},${z}`)) return { position: new Vec3(x, y, z), name: AIR, biome: biome(x, y, z), boundingBox: "empty" };
    return { position: new Vec3(x, y, z), name, biome: biome(x, y, z), boundingBox: /^(air|lava)$/.test(name) ? "empty" : "block" };
  };
  bot.world = { getColumnAt: q => { const x = Math.floor(Number(q.x)), y = Math.floor(Number(q.y)), z = Math.floor(Number(q.z)); return terrain(x, y, z) == null ? null : { getBiome: () => biome(x, y, z) }; } };
  bot.equip = async (item, dest) => { equips.push([item.name, dest, bot._toolLock]); bot.heldItem = item; };
  bot.dig = async blk => { const { x, y, z } = blk.position; digs.push({ x, y, z, name: blk.name, tool: bot.heldItem?.name }); removed.add(`${x},${y},${z}`); if (bot.heldItem) bot.heldItem.durabilityUsed += 1; };
  bot.lookAt = async () => {};
  bot.setControlState = (k, on) => { if (k === "forward" && on) steps.push(1); };
  bot.clearControlStates = () => {};
  bot.action = async a => { gotos.push(a); return bot.onAction ? await bot.onAction(a, bot) : { ok: true }; };
  return { bot, stone, iron, items, digs, equips, steps, gotos, removed };
}

const flat = (x, y) => y <= Y - 1 ? NB : AIR;
function mkBioBot(start = new Vec3(0.5, Y, 0.5), biome = () => "basalt_deltas") { return makeBot(flat, biome, start); }
function memPosFor(dir) { return dir.dx === 1 ? { x: 20, y: Y, z: 0, at: T } : dir.dz === -1 ? { x: 0, y: Y, z: -20, at: T } : { x: -20, y: Y, z: 0, at: T }; }
function bioCourse(extra = {}) {
  return { biomeExitLastBiome: "basalt_deltas", biomeExitOrigin: { x: 0.5, y: Y, z: 0.5 }, biomeExitMacroOrigin: { x: 0.5, y: Y, z: 0.5 }, biomeExitHeadingBestProj: 0, biomeExitBannedDirs: new Map(), biomeExitExhaustedHeadings: {}, _lastPiglinBiomePos: { x: -20, y: Y, z: 0, at: T }, ...extra };
}
function suppressCase(mod, dir, kind) {
  const w = mkBioBot(), course = bioCourse({ biomeExitMacroHeading: { ...dir }, biomeExitHeadingStartedAt: kind === "stall" ? T - 160_000 : T - 65_000, biomeExitHeadingProgressAt: kind === "stall" ? T - 160_000 : T, biomeExitHeadingBans: kind === "bans" ? 6 : 0, _lastPiglinBiomePos: memPosFor(dir) });
  const logs = [];
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T, log: m => logs.push(m) });
  assert.deepEqual(course.biomeExitExhaustedHeadings, {}, `${kind} ${dir.dx},${dir.dz} must not exhaust heading`);
  assert.deepEqual(course.biomeExitMacroHeading, dir, `${kind} ${dir.dx},${dir.dz} must keep macro heading via piglin memory`);
  assert.ok(!logs.some(m => /macro-rotate/.test(m)), `${kind} ${dir.dx},${dir.dz} must not rotate`);
}
function bans8Case(mod) {
  const w = mkBioBot(), bans = new Map(DIR8.map(d => [`${d.dx},${d.dz}`, T + 180_000]));
  const course = bioCourse({ biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitBannedDirs: bans });
  const ret = mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T });
  assert.equal(ret, null, "activeBans===8 must return null");
  assert.equal(course.biomeExitDir, null, "activeBans===8 must clear biomeExitDir");
}
function deepRotateCase(mod, dir) {
  const w = mkBioBot(), course = bioCourse({ biomeExitMacroHeading: { ...dir }, biomeExitDir: { ...dir }, biomeExitHeadingStartedAt: T - 215_000, biomeExitHeadingProgressAt: T, _lastPiglinBiomePos: memPosFor(dir) });
  const logs = [];
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T, log: m => logs.push(m) });
  assert.notDeepEqual(course.biomeExitMacroHeading, dir, `deep>=210s ${dir.dx},${dir.dz} must rotate macro`);
  assert.equal(course.biomeExitExhaustedHeadings[`${dir.dx},${dir.dz}`], T + 600_000, `deep>=210s ${dir.dx},${dir.dz} must exhaust for 600s`);
  assert.ok(logs.some(m => /macro-rotate/.test(m) && /reason=deep/.test(m)), "deep rotation must log reason=deep");
}
function memFlankCase(mod) {
  const w = mkBioBot(), bans = new Map([["-1,0", T + 180_000], ["-1,1", T + 180_000], ["-1,-1", T + 180_000]]);
  const course = bioCourse({ biomeExitBannedDirs: bans, _lastPiglinBiomePos: { x: -20, y: Y, z: 0, at: T } });
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T });
  assert.deepEqual(course.biomeExitMacroHeading, { dx: 0, dz: 1 }, "tick1 must pick safe 90-degree flank (0,1)");
  const started1 = course.biomeExitHeadingStartedAt;
  assert.equal(started1, T, "tick1 startedAt = T");
  course.biomeMarchNoProgressTicks = 3;
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T + 10_000 });
  assert.ok(course.biomeExitHeadingStartedAt === started1 && course.biomeMarchNoProgressTicks === 3, `flank (0,1) must not reset HeadingStartedAt/noProg every tick: started=${course.biomeExitHeadingStartedAt} expected=${started1}, noProg=${course.biomeMarchNoProgressTicks} expected=3`);
}
function memExhaustCase(mod) {
  const w = mkBioBot(), course = bioCourse({ biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitDir: { dx: -1, dz: 0 }, biomeExitHeadingStartedAt: T - 215_000, biomeExitHeadingProgressAt: T });
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T });
  assert.equal(course.biomeExitExhaustedHeadings["-1,0"], T + 600_000, "deep rotation must exhaust -1,0 for 600s");
  assert.notDeepEqual(course.biomeExitMacroHeading, { dx: -1, dz: 0 }, "deep rotation must turn macro away from -1,0");
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T + 2_000 });
  assert.notDeepEqual(course.biomeExitMacroHeading, { dx: -1, dz: 0 }, "tick2 piglin memory must respect biomeExitExhaustedHeadings and not return to -1,0");
  assert.notDeepEqual(course.biomeExitDir, { dx: -1, dz: 0 }, "tick2 dir must not return to exhausted -1,0");
}
function resetMemCase(mod) {
  const p = { x: -24, y: Y, z: 0, at: T }, course = { _lastPiglinBiomePos: { ...p }, _piglinMemDir: { dx: -1, dz: 0 } };
  mod.resetBiomeExitCourse(course);
  assert.deepEqual(course._lastPiglinBiomePos, p, "resetBiomeExitCourse must preserve _lastPiglinBiomePos called from barter.js:337");
  const w = mkBioBot();
  mod.ensureBiomeExitCourse(w.bot, {}, course, "basalt_deltas", { now: T });
  assert.deepEqual(course._piglinMemDir, { dx: -1, dz: 0 }, "ensure after reset must restore (-1,0) memory heading");
}

async function runCarve(mod, terrain, me, opts = {}) {
  const w = makeBot(terrain, netherBiome, new Vec3(me.x + 0.5, me.y, me.z + 0.5));
  const r = await mod.directCarveStep(w.bot, {}, {}, { mode: "piglin", me, preferredDir: { dx: 1, dz: 0 }, climbPiglin: true, log: () => {}, now: T, stepWait: 0, ...opts });
  return { ...w, r };
}
async function climbCase(mod) {
  const tClimb = (x, y, z) => y <= 46 ? NB : (x >= 1 && Math.abs(z) <= 2 && (y === 47 || y === 48)) ? NB : (x === 1 && z === 0 && y === 49) ? NB : (x === 0 && z === 0 && y === 49) ? NB : AIR;
  const c = await runCarve(mod, tClimb, { x: 0, y: 47, z: 0 });
  assert.deepEqual(c.r.dir, { dx: 1, dy: 1, dz: 0 }, `climb y=47 must pick dy=+1, got ${JSON.stringify(c.r.dir)} reason=${c.r.reason}`);
  assert.ok(c.r.acted && c.r.dug > 0, "climb must carve");
  assert.ok(c.digs.length > 0 && c.digs.every(d => d.tool === "stone_pickaxe" && d.name === NB), "climb must use stone_pickaxe");
  assert.equal(c.iron.durabilityUsed, 7, "iron pickaxe untouched");
  const tLava = (x, y, z) => (x === 1 && z === 0 && y === 50) ? "lava" : tClimb(x, y, z);
  const l = await runCarve(mod, tLava, { x: 0, y: 47, z: 0 });
  assert.equal(l.r.dir && l.r.dir.dy, 0, "lava at y+3 must reject dy=+1 and fall back to dy=0");
  assert.ok(!l.digs.some(d => d.name === "lava"), "must not open lava");
  const tPit = (x, y, z) => y <= 45 ? NB : (x === 1 && z === 0 && y === 46) ? NB : AIR;
  const p = await runCarve(mod, tPit, { x: 0, y: 47, z: 0 });
  assert.equal(p.r.acted, false, "y=47 dy=-1 remains forbidden");
  assert.equal(p.r.reason, "direct-carve-no-safe-dir", "only downward pocket must be rejected");
}
async function reversalCase(mod) {
  const tRev = (x, y, z) => y <= 47 ? NB : (x >= 1 && y >= 48 && y <= 50) ? NB : (x === 1 && z === 0 && y === 51) ? "lava" : (x <= -2 && y >= 47 && y <= 50) ? NB : (x === -1 && z === 0 && y === 48) ? "obsidian" : (x === -1 && z === 0 && (y === 49 || y === 50)) ? NB : (x === -1 && Math.abs(z) === 1 && y === 49) ? NB : (x === 0 && z === 0 && y === 50) ? NB : (x === 0 && Math.abs(z) === 1 && y === 49) ? "obsidian" : AIR;
  const c = await runCarve(mod, tRev, { x: 0, y: 48, z: 0 });
  assert.equal(c.r.dir.dx, 1, `preferredDir east must not reverse 180 to west, got ${JSON.stringify(c.r.dir)}`);
  assert.equal(c.r.dir.dy, 0, "east flat dy=0 must win over west dy=+1 bonus");
  assert.equal(c.r.dir.dz, 0, "dz must be 0");
}
async function hardClimbCase(mod) {
  const tHard = (x, y, z) => (x === 1 && z === 0 && y === 49) ? "obsidian" : (x === 1 && z === 0 && y === 50) ? NB : (x === 0 && z === 0 && y === 50) ? NB : (x === 0 && z === 0 && y === 47) ? NB : (x === 1 && z === 0 && y === 48) ? NB : (x === 1 && Math.abs(z) === 1 && y === 49) ? NB : (x === 2 && z === 0 && y === 49) ? NB : (x === 3 && z === 0 && y === 49) ? NB : AIR;
  const c = await runCarve(mod, tHard, { x: 0, y: 48, z: 0 });
  assert.equal(c.r.reason, "hard-block", `okClimb early reject must preserve hard-block reason, got ${c.r.reason}`);
}

const NO_SAFE = () => ({ acted: false, dug: 0, stepped: false, reason: "direct-carve-no-safe-dir" });
const moveTo = (a, bot) => { bot.entity.position = new Vec3(a.x, a.y, a.z); return { ok: true }; };
const timeoutAt = (x, y, z) => (a, bot) => { bot.entity.position = new Vec3(x, y, z); return { ok: false, reason: "pathfinder timeout" }; };
const tstate = extra => ({ slot: 0, ring: 0, _lastScoutBiome: "nether_wastes", ...extra });
function makeSession(mod, { terrain, biome, start = new Vec3(0.5, Y, 0.5), course, extra = {}, carve = null, onAction = null, label = "piglin", radius = 4, preferredDir = null }) {
  const w = makeBot(terrain, biome, start);
  if (carve) w.bot.carve = carve;
  if (onAction) w.bot.onAction = onAction;
  const state = { c: course, ...extra }, logs = [], ctx = { state, gotoBudget: { count: 0, max: 2 }, log: m => logs.push(m) };
  mod.clock(T);
  return { ...w, state, logs, ctx, call: (over = {}) => mod.scoutStep(w.bot, ctx, { label, key: "c", radius, preferredDir, ...over }) };
}
async function terraceWalk(mod) {
  const terrain = (x, y, z) => y <= Y - 1 ? NB : (x === 0 && z === 1 && (y === Y || y === Y + 1)) ? "basalt" : AIR;
  const course = tstate({ piglinMarchDir: { dx: 1, dz: 0 }, macroStall: { at: T, ax: 0.5, ay: Y, az: 0.5, fails: 6, lastProgressAt: T, carves: 0, kind: "stall" } });
  const s = makeSession(mod, { terrain, biome: netherBiome, course, carve: NO_SAFE, onAction: moveTo, label: "piglin", radius: 4 });
  const r1 = await s.call();
  assert.equal(r1.status, "blocked", `tick1 terrace no-safe must block, got ${r1.status} ${r1.reason || r1.message}`);
  assert.ok(Number(course.piglinMarchBans?.["1,0"]) > T, "tick1 must strictly ban (1,0)");
  assert.equal(course._noSafeCell?.count, 1, "tick1 noSafeBump count=1");
  mod.advance(1_000);
  const r2 = await s.call();
  assert.equal(r2.status, "acted", `tick2 _rep must fall through to dry walk, got ${r2.status} ${r2.reason || r2.message}`);
  assert.ok(s.gotos.length >= 1, "tick2 dry BFS walk must call scoutGoto");
  assert.ok(course._noCarveCells && Number(course._noCarveCells["0,50,0"]) > T, "tick2 banNoCarveCell must set 45s cell ban");
  s.bot.entity.position = new Vec3(0.5, Y, 0.5); s.state._forceTunnelRelocate = true; const calls = mod.carveCalls.length;
  mod.advance(1_000);
  await s.call();
  assert.equal(mod.carveCalls.length, calls, "tick3 noCarve must skip directCarveStep with forceTunnelRelocate");
}
async function lavaMoatCase(mod) {
  const terrain = (x, y, z) => { const r = Math.max(Math.abs(x), Math.abs(z)); if (y <= Y - 1) return NB; if (r <= 1) return AIR; if (r <= 5) return y === Y ? "lava" : AIR; if (r <= 12) return y === Y ? null : AIR; return AIR; };
  const course = tstate({ piglinMarchDir: { dx: 1, dz: 0 }, macroStall: { at: T, ax: 0.5, ay: Y, az: 0.5, fails: 6, lastProgressAt: T, carves: 0, kind: "stall" }, visitedSectors: {} });
  const s = makeSession(mod, { terrain, biome: netherBiome, course, carve: NO_SAFE, label: "piglin", radius: 14 });
  s.bot.onBlock = () => mod.advance(1);
  const r1 = await s.call();
  assert.equal(r1.status, "blocked", `lava-moat tick1 must block, got ${r1.status} ${r1.reason || r1.message}`);
  assert.equal(course._noSafeCell?.count, 1, "lava-moat tick1 noSafeBump count=1");
  mod.advance(1_000);
  const r2 = await s.call();
  assert.equal(r2.status, "blocked", `lava-moat tick2 must return blocked, got ${r2.status} ${r2.reason || r2.message}`);
  assert.equal(s.gotos.length, 0, `tick2 _rep must not scoutGoto unreachable raw target through lava moat, got ${s.gotos.length} goto ${JSON.stringify(s.gotos[0] || null)}`);
}
async function terraceBanShapeCase(mod) {
  const c = {};
  mod.banNoCarveCell(c, { x: 0, y: Y, z: 0 }, T);
  assert.equal(mod.noCarveBanned(c, { x: 0, y: Y, z: 0 }, T), true, "origin cell banned");
  assert.equal(mod.noCarveBanned(c, { x: 1, y: Y, z: 0 }, T), true, "1-block push on same 3x2x3 terrace must stay banned like noSafeBump");
  assert.equal(mod.noCarveBanned(c, { x: 0, y: Y, z: -1 }, T), true, "z-neighbor on same terrace must stay banned");
  assert.equal(mod.noCarveBanned(c, { x: 0, y: Y, z: 0 }, T + 45_000), false, "ban TTL 45s");
}
async function moveBiomeCase(mod, kind) {
  const enter = kind === "enter";
  const tEnter = (x, y, z) => y <= 47 ? NB : (x >= 4 && Math.abs(z) <= 2 && y <= 49) ? NB : (x === 3 && z === 0 && y === 50) ? NB : AIR;
  const tExit = (x, y, z) => (x <= 1 && y <= 47) ? NB : AIR;
  const terrain = enter ? tEnter : tExit;
  const biome = enter ? (x) => x >= 2 ? "nether_wastes" : "basalt_deltas" : netherBiome;
  const course = tstate({ piglinMarchDir: { dx: 1, dz: 0 }, visitedSectors: {}, _lastScoutBiome: enter ? "basalt_deltas" : "nether_wastes" });
  const s = makeSession(mod, { terrain, biome, course, label: "piglin", radius: 4, onAction: timeoutAt(3, 48, 0) });
  await s.call();
  const opts = mod.carveCalls[mod.carveCalls.length - 1];
  assert.ok(opts, `${kind} pfFail must call directCarveStep`);
  if (enter) {
    const ceiling = s.digs.some(d => d.x === 3 && d.y === 50 && d.z === 0);
    assert.ok(opts.climbPiglin === true && ceiling, `enter nether_wastes must pass fresh climbPiglin=true and carve ceiling (3,50,0), got climbPiglin=${opts.climbPiglin} ceiling=${ceiling}`);
  } else assert.equal(opts.climbPiglin, false, "exiting to open cavern must compute fresh exposedNow from basePos");
}
async function scoutAltSpireCase(mod, mode) {
  mod.clock(T);
  const terrain = (x, y, z) => y <= 46 ? NB : (y === 50 && x >= 5 && x <= 7 && Math.abs(z) <= 1) ? NB : (y === 50 && x === 9 && z === 0) ? NB : AIR;
  const w = makeBot(terrain, netherBiome, new Vec3(0.5, 47, 0.5)), me = { x: 0.5, y: 47, z: 0.5 }, course = { visitedSectors: {} };
  const call = cells => mod.scoutBfsAlt(cells, w.bot, me, 0, false, null, true, null, T + 1000, true, course);
  if (mode === "open") {
    const onlyOpen = call([{ x: 6, y: 51, z: 0 }, { x: 9, y: 51, z: 0 }]);
    assert.ok(onlyOpen && onlyOpen.x === 6.5 && onlyOpen.y === 51, `safe upper hall B (x=6.5) must beat spire C (x=9.5), got ${JSON.stringify(onlyOpen)}`);
  } else {
    const withLow = call([{ x: 3, y: 47, z: 0 }, { x: 6, y: 51, z: 0 }, { x: 9, y: 51, z: 0 }]);
    assert.ok(withLow && withLow.x === 6.5 && withLow.y === 51, `inPiglin y<64 must prefer upper hall y=51 over low dead-end y=47, got ${JSON.stringify(withLow)}`);
  }
}

function diff(from, to, options = [], paths = []) {
  assert.ok((from === "86b849b" || from === "875ed33") && to === "ee74b11");
  assert.ok(options.every(s => s === "--numstat"));
  return execFileSync("git", ["diff", ...options, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const stat = diff("86b849b", "ee74b11", ["--numstat"], ["agent/src/"]);
  assert.deepEqual(stat.trim().split("\n"), ["5\t5\tagent/src/stages/nether/biome-exit.js", "4\t4\tagent/src/stages/nether/direct-carve.js", "10\t10\tagent/src/stages/nether/travel.js"]);
  const paths = ["agent/src/stages/nether/barter.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/cavern-escape.js",
    "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/gold-scan.js", "agent/src/stages/nether/tunnel-recovery.js",
    "agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/nether-survival.js", ":(glob)agent/src/**/combat*",
    ":(glob)agent/src/**/combat/**", ":(glob)agent/src/**/goal-planner.js", ":(glob)agent/src/**/snapshot.js",
    ":(glob)agent/src/**/equipment.js", ":(glob)agent/src/**/nether-fortress.js", ":(glob)agent/src/**/nether-blaze-farm.js",
    ":(glob)agent/src/**/nether-roof.js", ":(glob)agent/src/**/core/**", ":(glob)agent/src/**/actions.js",
    ":(glob)agent/src/**/portal*", ":(glob)agent/src/**/overworld/**", "agent/test/"];
  assert.equal(diff("86b849b", "ee74b11", [], paths), "");
  const cores = ["progression", "selftest", "insurance"].map(name => ":(glob)agent/src/**/" + name + ".js");
  assert.equal(diff("875ed33", "ee74b11", [], cores), "");
  assert.equal(diff("86b849b", "ee74b11", [], cores), "");
  const added = diff("86b849b", "ee74b11").split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:64|84|68|80|81|75|63|54|11|101)\b|4,54,-67/);
  assert.doesNotMatch(added, /\bwest\b|(?:\bdx|\.x)\s*(?:===?|<=?)\s*(?:-1|0)\b/i);
  const sizes = { travel: 496, "direct-carve": 180, "biome-exit": 148, barter: 377, expedition: 214, "cavern-escape": 196, "gold-route": 199, "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348 };
  for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name + ".js", nether))), n, name);
}
function dag() {
  const imports = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
  const files = new Set(readdirSync(nether).filter(f => f.endsWith(".js")).map(f => new URL(f, nether).href)), visited = new Set(), stack = [], cycles = [];
  const visit = file => { if (stack.includes(file)) return cycles.push([...stack, file]); if (visited.has(file)) return; stack.push(file); for (const spec of imports(read(new URL(file)))) { if (!spec.startsWith(".")) continue; const next = new URL(spec, file).href; if (files.has(next)) visit(next); } stack.pop(); visited.add(file); };
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href));
  assert.deepEqual(cycles, []);
  assert.deepEqual(imports(bioSrc), ["vec3", "../../planner/snapshot.js"]);
  assert.doesNotMatch(dcSrc, /pathfinder|goals|scoutGoto/);
  assert.match(travel, /Date\.now\(\)\s*\+\s*40\b/);
  assert.ok((travel.match(/Date\.now\(\)\s*\+\s*40\b/g) || []).length >= 2, "40ms BFS deadline kept in travel.js");
  assert.equal(lines(read(new URL("combat-reflex.js", src))), 1386);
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
describe("m2s-24 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  before(async () => { route = await loadTravel(); });
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] piglin memory heading and reset semantics", () => collect(async check => {
    for (const dir of [{ dx: 1, dz: 0 }, { dx: 0, dz: -1 }]) for (const kind of ["stall", "bans"]) await check(`1a ${kind} ${dir.dx},${dir.dz}`, () => suppressCase(bioMod, dir, kind));
    await check("1a activeBans===8", () => bans8Case(bioMod));
    for (const dir of [{ dx: 1, dz: 0 }, { dx: 0, dz: -1 }]) await check(`1a deep rotate ${dir.dx},${dir.dz}`, () => deepRotateCase(bioMod, dir));
    await check("1b 90-degree flank reset", () => memFlankCase(bioMod));
    await check("1c exhausted heading reopen", () => memExhaustCase(bioMod));
    await check("1d resetBiomeExitCourse memory", () => resetMemCase(bioMod));
  }));
  it("[QA-2] direct-carve safe ascent and preferredDir", () => collect(async check => {
    await check("2a climb dy=+1 y=47", () => climbCase(dcMod));
    await check("2b preferredDir 180-degree reversal", () => reversalCase(dcMod));
    await check("2c okClimb swallows hard-block", () => hardClimbCase(dcMod));
  }));
  it("[QA-3] terrace cooldown, lava moat and stale biome state", () => collect(async check => {
    await check("3a terrace two-tick walk", () => terraceWalk(route));
    await check("3a lava-moat raw fallback", () => lavaMoatCase(route));
    await check("3b 3x2x3 carve ban shape", () => terraceBanShapeCase(route));
    await check("3c stale inPiglinBiome after scoutGoto", () => moveBiomeCase(route, "enter"));
    await check("3c stale exposedNow after scoutGoto", () => moveBiomeCase(route, "exit"));
    await check("3d scoutBfsAlt spire in openBest", () => scoutAltSpireCase(route, "open"));
    await check("3d scoutBfsAlt upper hall priority", () => scoutAltSpireCase(route, "low"));
  }));
  it("[QA-4] three independent in-memory mutants", async () => {
    await terraceWalk(route);
    const noRep = await loadTravel(editSrc(travel, "_rep = _ns >= 2; if (_rep) { banNoCarveCell(course, me, escNow); delete course._noSafeCell; clearForce(); openAirWalk = true; } else { const hard =", "_rep = false; if (_rep) { banNoCarveCell(course, me, escNow); delete course._noSafeCell; clearForce(); openAirWalk = true; } else { const hard ="));
    await assert.rejects(terraceWalk(noRep), { code: "ERR_ASSERTION" });
    suppressCase(bioMod, { dx: 1, dz: 0 }, "stall");
    const noMem = await load(editSrc(bioSrc, "function piglinMemDir(course, me, now) {", "function piglinMemDir(course, me, now) { return null;"), "qa24-bio-mutant.js");
    assert.throws(() => suppressCase(noMem, { dx: 1, dz: 0 }, "stall"), { code: "ERR_ASSERTION" });
    await climbCase(dcMod);
    const noBonus = await load(editSrc(dcSrc, "if (opts.climbPiglin === true && cand.dy === 1 && Math.floor(Number(me.y)) < 56 && cand.ny <= 76) cand.score += 100;", "if (false) cand.score += 100;"), "qa24-dc-mutant.js");
    await assert.rejects(climbCase(noBonus), { code: "ERR_ASSERTION" });
  });
  it("[QA-5] pinned audit, DAG, prototype and hygiene", async () => {
    pinned(); dag(); hygiene(); await pins();
  });
});
