import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import { scoutStep as realScoutStep } from "../src/stages/nether/travel.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src), read = url => readFileSync(url, "utf8");
const travel = read(new URL("travel.js", nether)), carve = read(new URL("direct-carve.js", nether));
const T = 1_800_000_000_000, Y = 50, NB = "nether_bricks", AIR = "air";
const [E, SE, S, SW, W, NW, N, NE] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]].map(([dx, dz]) => ({ dx, dz }));
const DIRS = [E, SE, S, SW, W, NW, N, NE], key = d => d.dx + "," + d.dz, lines = code => code.split("\n").length - 1;

function editSrc(code, from, to) {
  assert.equal(code.split(from).length, 2, "unique edit site " + from);
  return code.replace(from, to);
}
function load(code, name) {
  const resolved = code.replace(/from "([^"]+)"/g, (_, spec) =>
    'from "' + (spec.startsWith(".") ? new URL(spec, nether).href : import.meta.resolve(spec)) + '"');
  return import("data:text/javascript;base64," + Buffer.from(resolved + "\n//# sourceURL=" + name).toString("base64"));
}
function loadTravel(code = travel) {
  code = editSrc(code, 'import { executeAction } from "../../actions.js";', "const executeAction = (bot, action) => bot.action(action);");
  code = editSrc(code, "directCarveReady, directCarveStep,", "directCarveReady, directCarveStep as realDirectCarveStep,");
  return load(code + `
let qaNow = 0;
const Date = { now: () => qaNow };
export const clock = value => { qaNow = value; };
export const carveCalls = [];
export async function directCarveStep(bot, state, course, opts) {
  carveCalls.push(opts);
  if (typeof bot.carve === "function") return await bot.carve(opts, bot);
  return await realDirectCarveStep(bot, state, course, opts);
}
export { breachDir, frontCarveable, bumpCarve, noteVerifiedCarve };
`, "qa22-travel.js");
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
  const items = [iron, stone], digs = [], equips = [], steps = [], gotos = [], holes = new Set();
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: start.clone(), yaw: 0 }, game: { dimension: "the_nether" }, entities: {}, health: 20,
    inventory: { items: () => items, slots: [] }, heldItem: iron, pathfinder: { movements: { canDig: true } }
  });
  const atName = (x, y, z) => holes.has(x + "," + y + "," + z) ? AIR : terrain(x, y, z);
  bot.blockAt = p => {
    const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z)), name = atName(x, y, z);
    if (name == null) return null;
    return { position: new Vec3(x, y, z), name, biome: biome(x, y, z), boundingBox: /^(air|lava)$/.test(name) ? "empty" : "block" };
  };
  bot.world = { getColumnAt: () => ({ getBiome: q => biome(Math.floor(Number(q.x)), Math.floor(Number(q.y)), Math.floor(Number(q.z))) }) };
  bot.equip = async (item, dest) => { equips.push([item.name, dest, bot._toolLock]); bot.heldItem = item; };
  bot.dig = async blk => {
    const { x, y, z } = blk.position;
    digs.push({ x, y, z, name: blk.name, tool: bot.heldItem?.name, lock: bot._toolLock });
    bot.heldItem.durabilityUsed += 1; holes.add(x + "," + y + "," + z);
  };
  let aim = null;
  bot.lookAt = async p => { aim = { x: Number(p.x), y: Number(p.y), z: Number(p.z) }; };
  bot.setControlState = (k, on) => {
    if (k === "forward" && on && aim) {
      const nx = Math.floor(aim.x), ny = Math.floor(aim.y - 1.62), nz = Math.floor(aim.z);
      bot.entity.position = new Vec3(nx + 0.5, ny, nz + 0.5); steps.push({ x: nx, y: ny, z: nz });
    }
  };
  bot.clearControlStates = () => {};
  bot.action = async a => { gotos.push(a); return bot.onAction ? await bot.onAction(a, bot) : { ok: true }; };
  return { bot, stone, iron, items, digs, equips, steps, gotos, holes };
}
function mkSession(mod, { start, terrain, biome, course, onAction = null, carve = null, planner = null, extraState = {} }) {
  const w = makeBot(terrain, biome, start);
  if (onAction) w.bot.onAction = onAction;
  if (carve) w.bot.carve = carve;
  const state = { c: course, ...extraState }, logs = [], ctx = { state, gotoBudget: { count: 0, max: 2 }, log: m => logs.push(m) };
  if (planner) ctx.planner = planner;
  return { ...w, state, logs, ctx, call: (label = "biome-exit", preferredDir = null, radius = 14) => mod.scoutStep(w.bot, ctx, { label, key: "c", radius, preferredDir }) };
}
async function drive(mod, opts) {
  const w = mkSession(mod, opts);
  mod.clock(T);
  const result = await w.call(opts.label, opts.preferredDir, opts.radius);
  return { ...w, result };
}

function wallWorld(d, from = 1, to = 7, kind = "basalt") {
  const s = (x, z) => x * d.dx + z * d.dz;
  return {
    terrain: (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : s(x, z) >= from && s(x, z) <= to ? kind : AIR,
    biome: (x, y, z) => s(x, z) >= to + 1 ? "nether_wastes" : "basalt_deltas"
  };
}
function elevated(plat, walls) {
  return {
    terrain: (x, y, z) => { if (y <= 45) return NB; if (y === 49) return plat(x, z) ? NB : AIR; if (y === Y || y === Y + 1) return walls(x, y, z); return AIR; },
    biome: (x, y, z) => x >= 11 ? "nether_wastes" : "basalt_deltas"
  };
}
function staleWorld() { return elevated((x, z) => x >= 0 && x <= 10 && Math.abs(z) <= 2, (x) => x >= 4 && x <= 10 ? "basalt" : AIR); }
function detourWorld() { return elevated((x, z) => x >= 0 && x <= 10 && Math.abs(z) <= 2, (x, y, z) => x >= 4 && x <= 10 ? "basalt" : (x === 1 && z === 1 ? "nether_quartz_ore" : AIR)); }
function rearWorld() { return elevated((x, z) => x >= 34 && x <= 40 && Math.abs(z) <= 2, (x, y, z) => x === 36 ? "netherrack" : AIR); }
function escalationWorld() { return elevated((x, z) => x >= 0 && x <= 7 && Math.abs(z) <= 2, (x, y) => y === Y && x >= 1 && x <= 7 ? "nether_quartz_ore" : AIR); }
async function breach(mod, d, kind = "basalt", label = "biome-exit") {
  const w0 = wallWorld(d, 1, 7, kind), course = { slot: 0, ring: 0, biomeExitDir: d, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 0, pfTimeoutStreak: [T - 2000, T - 1000], biomeExitBannedDirs: new Map() };
  const w = mkSession(mod, { start: new Vec3(0.5, Y, 0.5), ...w0, course });
  mod.clock(T);
  const r1 = await w.call(label, d, 14);
  assert.equal(r1.status, "acted", "tick1 breach acted, got " + r1.reason);
  assert.equal(r1.reason, "direct-carve", "tick1 direct-carve");
  assert.ok(Number(r1.carved) >= 1, "tick1 carved>=1");
  assert.equal(course.pfTimeoutStreak.length, 0, "pfTimeoutStreak cleared before tick2");
  for (let i = 0; i < 3; i += 1) {
    mod.clock(T + i + 1);
    const r = await w.call(label, d, 14);
    assert.equal(r.status, "acted", "tick" + (i + 2) + " carveKeep acted, got " + (r.reason || r.message));
    assert.equal(r.reason, "direct-carve", "tick" + (i + 2) + " reason direct-carve");
    assert.ok(Number(r.carved) >= 1, "tick" + (i + 2) + " carved>=1, got " + r.carved);
  }
  assert.ok(w.digs.length >= 4, "carveKeep real digs, got " + w.digs.length);
  assert.ok(w.digs.every(x => { const s = x.x * d.dx + x.z * d.dz; return s >= 1 && s <= 7 && x.tool === "stone_pickaxe"; }), "digs inside wall with stone pickaxe");
  assert.equal(w.iron.durabilityUsed, 7, "iron pickaxe untouched");
  assert.ok(w.stone.durabilityUsed > 20, "stone pickaxe used");
  assert.ok(w.ctx.gotoBudget.count <= 2, "gotoBudget <= 2");
  for (const p of w.steps) {
    assert.equal(w0.terrain(p.x, p.y - 1, p.z), NB, "step dry floor");
    assert.ok(w0.terrain(p.x, p.y, p.z) !== "lava", "no lava step");
    assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([ax, az]) => w0.terrain(p.x + ax, p.y - 1, p.z + az) === NB).length >= 2, "no 1-block bridge step");
  }
}
async function hazardGuards(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 0, pfTimeoutStreak: [T - 2000, T - 1000] };
  const lavaWorld = { terrain: (x, y, z) => y <= Y - 1 ? NB : (x === 1 && y === Y && z === 1) ? "lava" : (x >= 1 && x <= 7 && (y === Y || y === Y + 1) && z === 0) ? "basalt" : AIR, biome: () => "basalt_deltas" };
  const lw = await drive(mod, { start: new Vec3(0.5, Y, 0.5), ...lavaWorld, course: { ...course, biomeExitBannedDirs: new Map() }, preferredDir: E });
  assert.ok(!lw.digs.some(x => x.x === 1 && x.z === 0), "lava guard: no dig beside lava");
  assert.ok(!lw.steps.some(p => p.x === 1 && p.z === 0), "lava guard: no step by lava");
  const bridgeWorld = { terrain: (x, y, z) => y <= Y - 1 ? (z === 0 ? NB : AIR) : (x >= 1 && x <= 7 && z === 0 && (y === Y || y === Y + 1)) ? "basalt" : AIR, biome: () => "basalt_deltas" };
  const bw = await drive(mod, { start: new Vec3(0.5, Y, 0.5), ...bridgeWorld, course: { ...course, biomeExitBanMeta: new Map(), biomeExitDir: E }, preferredDir: E });
  assert.ok(!bw.steps.some(p => p.x === 1 && p.z === 0), "abyss guard: no step over 1-block bridge");
  assert.ok(!bw.digs.some(x => x.x === 1 && x.z === 0), "abyss guard: no carve onto abyss");
}
async function staleMeCarve(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), macroStall: { at: T, ax: 0, ay: Y, az: 0, fails: 4, lastProgressAt: T, carves: 0, kind: "stall" } };
  const w = await drive(mod, { start: new Vec3(0, Y, 0), ...staleWorld(), course, preferredDir: E,
    onAction: (a, bot) => { bot.entity.position = new Vec3(3, Y, 0); return { ok: false, reason: "pathfinder timeout" }; } });
  const r = w.result;
  assert.equal(r.status, "acted", "stale me 323: directCarveStep must act from basePos=(3,50,0), got " + r.reason + " digs=" + JSON.stringify(w.digs));
  assert.equal(r.reason, "direct-carve", "stale me 323 reason direct-carve");
  assert.ok(Number(r.carved) >= 1, "stale me 323 carved >= 1");
  assert.ok(w.digs.some(x => x.x === 4 && (x.y === Y || x.y === Y + 1)), "stale me 323 digs wall x=4");
  assert.ok(w.digs.every(x => x.x === 4), "stale me 323 digs only x=4");
}
async function detourVector(mod, variant) {
  const course = { slot: 0, ring: 0, biomeExitDir: SE, biomeExitDirLockedUntil: 0, biomeExitMacroHeading: E,
    biomeExitMacroOrigin: { x: 0, y: Y, z: 0 }, biomeExitBannedDirs: new Map([[key(E), T + 500_000]]),
    biomeExitBanMeta: new Map([[key(E), { x: 0, z: 0, cause: "hazard", at: T }]]), biomeExitRecentUnbans: new Map(), biomeExitDetourActiveUntil: 0,
    macroStall: { at: T, ax: 0, ay: Y, az: 0, fails: 4, lastProgressAt: T, carves: 0, kind: "stall" } };
  const terrain = (x, y, z) => y <= 45 ? NB : y === 49 && x >= 0 && x <= 10 && Math.abs(z) <= 2 ? NB : y > Y + 1 ? AIR : (x >= 4 && x <= 10) ? "basalt" : (x === 1 && z === 1 && (y === Y || y === Y + 1)) ? "nether_quartz_ore" : AIR;
  const before = mod.carveCalls.length;
  const w = await drive(mod, { start: new Vec3(0, Y, 0), terrain, biome: () => "basalt_deltas", course, preferredDir: SE,
    onAction: (a, bot) => { bot.entity.position = new Vec3(3, Y, 0); return { ok: false, reason: "pathfinder timeout" }; },
    carve: (opts, bot) => { if (variant === "back") bot.entity.position = new Vec3(2, Y, 0); return { acted: true, dug: 1, stepped: false, dir: { dx: opts.preferredDir.dx, dy: 0, dz: opts.preferredDir.dz }, reason: "direct-carve", mode: opts.mode }; } });
  const calls = mod.carveCalls.slice(before);
  assert.ok(calls.some(o => o.preferredDir && o.preferredDir.dx === 1 && o.preferredDir.dz === 1), "detour 323 carve path fired, calls=" + JSON.stringify(calls.map(o => o.preferredDir)));
  assert.equal(course.biomeExitDetourActiveUntil, 0, variant + " detour must use curMe-basePos vector, got +" + (course.biomeExitDetourActiveUntil - T));
}
async function rearCap(mod) {
  const terrain = (x, y, z) => y <= 45 ? NB : y === 49 && x >= 34 && x <= 40 && Math.abs(z) <= 2 ? NB : y > Y + 1 ? AIR : (x === 36 && (y === Y || y === Y + 1)) ? "netherrack" : AIR;
  const course = { slot: 0, ring: 0, biomeExitDir: W, biomeExitDirLockedUntil: T + 15_000, biomeExitMacroHeading: E,
    biomeExitMacroOrigin: { x: 0, y: Y, z: 0 }, biomeExitMaxMacroProj: 50, biomeExitHeadingStartedAt: T, biomeExitHeadingProgressAt: T,
    biomeExitHeadingBestProj: 0, biomeExitHeadingBans: 0, biomeExitExhaustedHeadings: {}, biomeExitBannedDirs: new Map(),
    biomeExitBanMeta: new Map(), biomeExitRecentUnbans: new Map(), macroStall: { at: T, ax: 39, ay: Y, az: 0, fails: 4, lastProgressAt: T, carves: 0, kind: "stall" } };
  const before = mod.carveCalls.length;
  const w = await drive(mod, { start: new Vec3(39, Y, 0), terrain, biome: () => "basalt_deltas", course, preferredDir: W, radius: 2,
    onAction: (a, bot) => { bot.entity.position = new Vec3(37, Y, 0); return { ok: false, reason: "pathfinder timeout" }; } });
  const calls = mod.carveCalls.slice(before);
  const rear = calls.filter(o => o.preferredDir && o.preferredDir.dx === -1 && o.preferredDir.dz === 0);
  assert.equal(rear.length, 0, "must not carve rear after basePos 37<=50-12");
  assert.equal(w.digs.length, 0, "dug === 0 on rear direction");
  assert.ok(!w.digs.some(x => x.x === 36), "no dig at wall x=36");
}
async function escalationCase(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), macroStall: { at: T, ax: 0, ay: Y, az: 0, fails: 4, lastProgressAt: T, carves: 0, kind: "stall" } };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), ...escalationWorld(), course, preferredDir: E, onAction: () => ({ ok: false, reason: "blocked" }) });
  assert.equal(w.result.status, "acted", "323 breachDir escalation must act, got " + (w.result.reason || w.result.message));
  assert.equal(w.result.reason, "direct-carve", "323 escalation direct-carve");
  assert.ok(Number(w.result.carved) >= 1, "323 escalation carved >= 1");
  assert.ok(w.digs.some(x => x.x === 1 && x.y === Y && x.name === "nether_quartz_ore"), "323 digs quartz wall x=1");
}
function breachBannedCase(mod) {
  const bot = Object.assign(new EventEmitter(), { entity: { position: new Vec3(0.5, Y, 0.5) } });
  const wall = (x, y, z, d) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : (x === d.dx && z === d.dz && (y === Y || y === Y + 1)) ? "basalt" : AIR;
  bot.blockAt = p => { const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z)); const n = (x === 1 && z === 0) || (x === 0 && z === 1) ? wall(x, y, z, { dx: x, dz: z }) : (y <= Y - 1 ? NB : AIR); return { position: new Vec3(x, y, z), name: n, boundingBox: /^air$/.test(n) ? "empty" : "block" }; };
  const course = { biomeExitNearHint: { dx: 1, dz: 0, dist: 12 }, biomeExitBannedDirs: new Map([[key(E), T + 180_000]]), biomeExitBanMeta: new Map([[key(E), { x: 0, z: 0, cause: "hazard", at: T }]]), piglinMarchBans: {} };
  const me = { x: 0.5, y: Y, z: 0.5 }, d = mod.breachDir(bot, me, course, "piglin", null, T, false, false);
  assert.ok(!d || !(d.dx === 1 && d.dz === 0), "piglin@basalt_deltas breachDir must honor biomeExitBannedDirs, got " + JSON.stringify(d));
  assert.ok(!d || (d.dx === 0 && d.dz === 1), "must pick unbanned (0,1) or null, got " + JSON.stringify(d));
  for (const nd of DIRS) course.biomeExitBannedDirs.set(key(nd), T + 180_000);
  assert.equal(mod.breachDir(bot, me, course, "piglin", null, T, false, false), null, "all front dirs banned -> null");
}

function plannerBot(terrain, biome, { noopDig = false } = {}) {
  const stone = { name: "stone_pickaxe", slot: 36, count: 1, maxDurability: 131, durabilityUsed: 20 };
  const iron = { name: "iron_pickaxe", slot: 37, count: 1, maxDurability: 131, durabilityUsed: 7 };
  const items = [iron, stone], holes = new Set(), digs = [];
  const bot = Object.assign(new EventEmitter(), {
    username: "qa", entity: { position: new Vec3(0.5, Y, 0.5), yaw: 0, pitch: 0, eyeHeight: 1.62, height: 1.8, width: 0.6, isValid: true, effects: {}, velocity: new Vec3(0, 0, 0) },
    game: { dimension: "the_nether", minY: -64, height: 384 }, entities: {}, players: {}, health: 20, food: 20, oxygenLevel: 20,
    time: { timeOfDay: 6000, age: 1 }, heldItem: iron, pathfinder: { movements: { canDig: false }, setGoal() {}, goto: async () => null, stop() {} },
    registry: null, inventory: { slots: [], items: () => items }
  });
  const at = (x, y, z) => noopDig ? terrain(x, y, z) : holes.has(x + "," + y + "," + z) ? AIR : terrain(x, y, z);
  bot.blockAt = p => {
    const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z)), name = at(x, y, z);
    return { position: new Vec3(x, y, z), name, biome: biome(x, y, z), boundingBox: /^(air)$/.test(name) ? "empty" : "block", skyLight: 0 };
  };
  bot.world = { getColumnAt: () => ({ getBiome: q => biome(Math.floor(Number(q.x)), Math.floor(Number(q.y)), Math.floor(Number(q.z))) }), raycast: () => null };
  bot.equip = async it => { bot.heldItem = it; return true; };
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.clearControlStates = () => {};
  bot.dig = async blk => { const { x, y, z } = blk.position; digs.push({ x, y, z }); if (!noopDig) { holes.add(x + "," + y + "," + z); bot.heldItem.durabilityUsed += 1; } };
  return { bot, stone, iron, digs, holes, at };
}
function plannerTerrain(noopDigWorld = false) {
  const wall = (x, y, z) => (y === Y || y === Y + 1) && ((Math.abs(x) === 1 && Math.abs(z) <= 1) || (Math.abs(z) === 1 && Math.abs(x) <= 1) || (Math.abs(x) === 2 && z === 0) || (Math.abs(z) === 2 && x === 0) || (Math.abs(x) === 3 && z === 0) || (Math.abs(z) === 3 && x === 0));
  return (x, y, z) => y <= Y - 1 ? NB : wall(x, y, z) ? "basalt" : AIR;
}
async function plannerChain() {
  const w = plannerBot(plannerTerrain(), () => "basalt_deltas");
  const state = { phase: "nether", memory: {}, _plannerTravelCourse: { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 1 } };
  let clock = T, calls = 0, captured = null, planner = null, lastOut = null;
  const mod = { id: "qa.exp", goals: ["gold_helmet"], canRun: () => true, isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "gold_helmet" }),
    step: async (bot, ctx) => {
      calls += 1; captured = ctx.planner; if (!planner) planner = ctx.planner;
      if (calls <= 2 || calls >= 7) return { status: "blocked", message: "qa stationary", reason: "qa-hold", phase: "nether" };
      return await realScoutStep(bot, ctx, { key: "_plannerTravelCourse", label: "piglin", preferredDir: [E, W, N, S][calls - 3], timeoutMs: 500, snapshot: ctx.snapshot });
    } };
  planner = createUtilityPlanner({ progressionStep: async () => ({ ok: true }), modules: [mod], detectPhase: () => "nether", log: () => {}, now: () => clock });
  planner.attach({ bot: w.bot, mcData: { itemsByName: {}, blocksByName: {} }, state, generation: 1 });
  const step = async () => { lastOut = await planner.step(); return lastOut; };
  await step(); clock += 1; await step();
  clock += 1; let out = await step(); assert.match(out.message || "", /cooldown/);
  clock += 1; out = await step(); assert.match(out.message || "", /cooldown/);
  assert.equal(planner._migratedHolds, 2, "two stationary holds accumulated before dig");
  assert.equal(planner._forcedTunnelRelocations, 0, "no relocation before verified dig");
  const digsBefore = w.digs.length; clock += 6000;
  for (let i = 0; i < 4; i += 1) {
    out = await step();
    assert.equal(out.status, "acted", "planner tick " + (i + 1) + " acted, got " + (out.reason || out.message));
    assert.equal(out.reason, "direct-carve", "planner tick " + (i + 1) + " direct-carve");
    assert.equal(w.digs.length - digsBefore, 2 * (i + 1), "each tick digs exactly 2 real blocks");
    assert.equal(planner._migratedHolds, 0, "verified dug=2 resets _migratedHolds through real GoalPlanner ctx");
    assert.equal(planner._forcedTunnelRelocations, 0, "forced relocation never fires while digging");
    clock += 1;
  }
  assert.equal(planner._routeCooldowns.size, 0, "acted dig ticks arm no 5000ms route cooldown");
  assert.equal(captured, planner, "real GoalPlanner passes ctx.planner = this");
  assert.equal(w.iron.durabilityUsed, 7, "iron pickaxe untouched in real chain");
  assert.ok(w.bot.entity.position.x === 0.5 && w.bot.entity.position.z === 0.5, "bot stayed put (moved === 0)");
  await step(); await step();
  clock += 1; out = await step();
  assert.equal(planner._forcedTunnelRelocations, 0, "after reset two more holds still do not relocate");
  assert.ok(planner._migratedHolds <= 1, "hold counter restarted from reset anchor, got " + planner._migratedHolds);
}
async function plannerNoopControl() {
  const w = plannerBot(plannerTerrain(), () => "basalt_deltas", { noopDig: true });
  const state = { phase: "nether", memory: {}, _plannerTravelCourse: { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 1 } };
  let clock = T, calls = 0, logs = [];
  const mod = { id: "qa.noop", goals: ["gold_helmet"], canRun: () => true, isDone: () => false,
    estimate: () => ({ deficit: 1, cost: 1, utility: 1, goal: "gold_helmet" }),
    step: async (bot, ctx) => { calls += 1; state._plannerTravelCourse._directCarveStreak = 1; return await realScoutStep(bot, ctx, { key: "_plannerTravelCourse", label: "piglin", preferredDir: E, timeoutMs: 500, snapshot: ctx.snapshot }); } };
  const planner = createUtilityPlanner({ progressionStep: async () => ({ ok: true }), modules: [mod], detectPhase: () => "nether", log: m => logs.push(m), now: () => clock });
  planner.attach({ bot: w.bot, mcData: { itemsByName: {}, blocksByName: {} }, state, generation: 1 });
  let out = await planner.step();
  assert.equal(out.status, "blocked", "no-op dig first tick blocked");
  clock += 1; out = await planner.step();
  assert.equal(out.status, "blocked", "no-op dig second tick blocked");
  clock += 1; out = await planner.step();
  clock += 1; out = await planner.step();
  clock += 1; out = await planner.step();
  assert.ok(w.digs.length >= 1, "no-op dig actually invoked bot.dig, got " + w.digs.length);
  assert.equal(w.at(1, Y, 0), "basalt", "no-op dig left the block in place (dug === 0)");
  assert.equal(planner._forcedTunnelRelocations, 1, "three stationary holds with dug===0 still trigger forced tunnel relocation");
  assert.ok(logs.some(l => l.includes("forced tunnel relocation after 3 stationary holds")), "relocation log line, logs=" + JSON.stringify(logs));
}

async function combatYieldCase(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 4 };
  const w = mkSession(mod, { start: new Vec3(0.5, Y, 0.5), ...wallWorld(E), course });
  w.bot.entities = { 1: { name: "magma_cube", position: new Vec3(3.5, Y, 0.5), health: 16 } };
  mod.clock(T);
  const r = await w.call("biome-exit", E, 14);
  assert.equal(r.reason, "combat-yield", "combat-yield blocked, got " + r.reason);
  assert.equal(course._directCarveStreak, 0, "combat-yield must reset _directCarveStreak, got " + course._directCarveStreak);
}
async function noopDugCase(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 0 };
  const planner = { _migratedHolds: 3, _migratedHoldAnchor: { x: 0, y: Y, z: 0 } };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), ...wallWorld(E), course, preferredDir: E, planner, extraState: { _forceTunnelRelocate: true },
    carve: (opts, bot) => ({ acted: true, dug: 0, stepped: true, dir: { dx: opts.preferredDir.dx, dy: 0, dz: opts.preferredDir.dz }, reason: "direct-carve", mode: opts.mode }) });
  assert.equal(course._directCarveStreak, 0, "bumpCarve must not fire on dug === 0, got " + course._directCarveStreak);
  assert.equal(planner._migratedHolds, 3, "noteVerifiedCarve must not reset holds on dug === 0");
  assert.equal(w.result.status, "acted", "mock stepped-only step still reaches carve return, got " + w.result.reason);
}
async function resetCase(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), _directCarveStreak: 0 };
  const planner = { _migratedHolds: 2, _migratedHoldAnchor: { x: 0, y: Y, z: 0 } };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), ...wallWorld(E), course, preferredDir: E, planner, extraState: { _forceTunnelRelocate: true },
    carve: (opts, bot) => ({ acted: true, dug: 2, stepped: false, dir: { dx: opts.preferredDir.dx, dy: 0, dz: opts.preferredDir.dz }, reason: "direct-carve", mode: opts.mode }) });
  assert.equal(w.result.status, "acted", "verified dug=2 acted, got " + w.result.reason);
  assert.equal(planner._migratedHolds, 0, "verified dug=2 must reset planner._migratedHolds, got " + planner._migratedHolds);
  assert.equal(planner._migratedHoldAnchor, null, "verified dug=2 must clear planner._migratedHoldAnchor");
}
async function frontDirCase(mod, force) {
  const course = { slot: 0, ring: 0, _directCarveStreak: 2, biomeExitDir: W, biomeExitDirLockedUntil: 0, biomeExitNearHint: { dx: -1, dz: 0, dist: 10 }, biomeExitBannedDirs: new Map(), piglinMarchDir: E };
  const terrain = (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : (x === -1 && z === 0 && (y === Y || y === Y + 1)) ? "basalt" : AIR;
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain, biome: () => "basalt_deltas", course, label: "piglin", extraState: { _forceTunnelRelocate: force },
    onAction: () => ({ ok: false }) });
  assert.equal(w.result.status, "acted", "frontDir " + (force ? "force " : "") + "must continue wall breach, got " + (w.result.reason || w.result.message));
  assert.equal(w.result.reason, "direct-carve", "frontDir direct-carve");
  assert.ok(Number(w.result.carved) >= 1, "frontDir carved >= 1");
  assert.ok(!w.digs.some(x => x.x === 1), "must not carve empty air dir piglinMarchDir, digs=" + JSON.stringify(w.digs));
  assert.ok(w.digs.some(x => x.x === -1), "carves wall (-1,0), digs=" + JSON.stringify(w.digs));
  assert.ok(course._directCarveStreak > 0, "carveKeep streak not falsely reset to 0");
}
function regexParity(mod) {
  const names = (re, txt) => [...(txt.match(re)?.[1] || "").matchAll(/[a-z_]+/g)].map(m => m[0]);
  const carveNames = names(/const CARVE_RE = \/\^\(([^)]+)\)\$\/;/, carve), hardNames = names(/const HARD_RE = \/\^\(([^)]+)\)\$\/;/, carve);
  const frontNames = names(/const FRONT_CARVE_RE = \/\^\(([^)]+)\)\$\/;/, travel);
  const effective = carveNames.filter(n => !hardNames.includes(n)).sort(), front = frontNames.slice().sort();
  assert.deepEqual(front, effective, "FRONT_CARVE_RE must equal direct-carve effective carveable set");
  for (const n of ["soul_sand", "soul_soil", "crimson_nylium", "warped_nylium", "gravel"]) assert.ok(!carveNames.includes(n), "direct-carve does not carve " + n);
  const botAt = (x, y, z, nameAt) => { const p = { x, y, z }; return { blockAt: q => { const k = Math.floor(Number(q.x)) + "," + Math.floor(Number(q.y)) + "," + Math.floor(Number(q.z)); const n = nameAt(k); return { position: new Vec3(q.x, q.y, q.z), name: n, boundingBox: n === AIR ? "empty" : "block" }; } }; };
  const mk = name => botAt(0, Y, 0, k => k === "1,50,0" || k === "1,51,0" ? name : AIR), me = { x: 0.5, y: Y, z: 0.5 };
  for (const hard of ["obsidian", "bedrock", "nether_bricks", "gilded_blackstone"]) assert.equal(mod.frontCarveable(mk(hard), me, E), false, "strict refusal on hard " + hard);
  for (const n of frontNames) assert.equal(mod.frontCarveable(mk(n), me, E), true, "frontCarveable accepts " + n);
  assert.equal(mod.frontCarveable(mk("soul_sand"), me, E), false, "soul_sand consistent: neither direct-carve nor frontCarveable carves it");
}

function diff(from, to, options = [], paths = []) {
  assert.ok((from === "27fc313" || from === "875ed33") && to === "26dec7d");
  assert.ok(options.every(s => s === "--numstat"));
  return execFileSync("git", ["diff", ...options, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const stat = diff("27fc313", "26dec7d", ["--numstat"], ["agent/src/"]);
  assert.deepEqual(stat.trim().split("\n"), ["16\t16\tagent/src/stages/nether/travel.js"]);
  const paths = ["agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/barter.js",
    "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/gold-route.js",
    "agent/src/stages/nether/gold-scan.js", "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js",
    "agent/src/stages/nether/nether-survival.js", ":(glob)agent/src/**/combat*", ":(glob)agent/src/**/combat/**", ":(glob)agent/src/**/goal-planner.js",
    ":(glob)agent/src/**/snapshot.js", ":(glob)agent/src/**/equipment.js", ":(glob)agent/src/**/nether-fortress.js",
    ":(glob)agent/src/**/nether-blaze-farm.js", ":(glob)agent/src/**/nether-roof.js", ":(glob)agent/src/**/core/**",
    ":(glob)agent/src/**/actions.js", ":(glob)agent/src/**/portal*", ":(glob)agent/src/**/overworld/**", "agent/test/"];
  assert.equal(diff("27fc313", "26dec7d", [], paths), "");
  const cores = ["progression", "selftest", "insurance"].map(name => ":(glob)agent/src/**/" + name + ".js");
  assert.equal(diff("875ed33", "26dec7d", [], cores), "");
  assert.equal(diff("27fc313", "26dec7d", [], cores), "");
  const added = diff("27fc313", "26dec7d").split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:57|64|63|54|75|53|82|68|38|71|50|48|56)\b|4,54,-67/);
  assert.doesNotMatch(added, /\bwest\b|(?:\bdx|\.x)\s*(?:===?|<=?)\s*(?:-1|0)\b/i);
  const sizes = { travel: 496, "direct-carve": 180, "biome-exit": 148, barter: 377, expedition: 214, "cavern-escape": 196 };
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
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"),
    "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
  assert.equal(lines(read(new URL("goal-planner.js", new URL("planner/", src)))), 2561);
}
function hygiene() {
  const self = read(new URL(import.meta.url));
  assert.ok(lines(self) <= 500 && self.endsWith("\n"));
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s));
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
}

let route;
describe("m2s-22 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  before(async () => { route = await loadTravel(); });
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] breach carveKeep, stale me, detour/rear vector and piglin bans", () => collect(async check => {
    for (const d of [E, N]) await check("carveKeep breach " + key(d), () => breach(route, d));
    await check("lava/abyss guards", () => hazardGuards(route));
    await check("stale me after scoutGoto at 323", () => staleMeCarve(route));
    await check("323 breach escalation after fallback", () => escalationCase(route));
    await check("detour vector keep", () => detourVector(route, "keep"));
    await check("detour vector back", () => detourVector(route, "back"));
    await check("rear cap from basePos", () => rearCap(route));
    await check("piglin@basalt_deltas banned dirs", () => breachBannedCase(route));
  }));
  it("[QA-2] real GoalPlanner chain: ctx.planner reset vs honest no-op holds", async () => {
    await plannerChain();
    await plannerNoopControl();
  });
  it("[QA-3] combat-yield, no-op dug, frontDir stale march and FRONT_CARVE_RE parity", () => collect(async check => {
    await check("combat-yield resets streak", () => combatYieldCase(route));
    await check("bumpCarve refuses dug === 0", () => noopDugCase(route));
    await check("frontDir uses biomeExit hints not stale piglinMarchDir", () => frontDirCase(route, false));
    await check("frontDir forced relocate variant", () => frontDirCase(route, true));
    await check("FRONT_CARVE_RE vs direct-carve.js", () => regexParity(route));
  }));
  it("[QA-4] three independent in-memory mutants", async () => {
    await breach(route, E, "basalt", "piglin");
    const noKeep = await loadTravel(editSrc(travel, "carveKeep = carveStreak > 0 && carveStreak < 12", "carveKeep = false"));
    await assert.rejects(breach(noKeep, E, "basalt", "piglin"), { code: "ERR_ASSERTION" });
    await resetCase(route);
    const noReset = await loadTravel(editSrc(travel, "function noteVerifiedCarve(ctx, dc) { if (!dc || !dc.acted || !(Number(dc.dug) > 0)) return;", "function noteVerifiedCarve(ctx, dc) { return;"));
    await assert.rejects(resetCase(noReset), { code: "ERR_ASSERTION" });
    await escalationCase(route);
    const noEsc = await loadTravel(editSrc(travel, ", bd = breachDir(bot, me, course, label, prefDir, escNow, rbBounded, rbRear); if (bd) {", ", bd = null; if (bd) {"));
    await assert.rejects(escalationCase(noEsc), { code: "ERR_ASSERTION" });
  });
  it("[QA-5] pinned audit, DAG, prototype and hygiene", async () => {
    pinned(); dag(); hygiene(); await pins();
  });
});
