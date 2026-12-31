import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Vec3 } from "vec3";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root);
const nether = new URL("stages/nether/", src), read = url => readFileSync(url, "utf8");
const compass = read(new URL("biome-exit.js", nether)), travel = read(new URL("travel.js", nether));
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
const loadCompass = code => load(code + "\nexport { nearDrySafe, piglinBiomeDir };", "qa21-compass.js");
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
`, "qa21-travel.js");
}
async function collect(run) {
  const errors = [];
  await run(async (label, fn) => {
    try { await fn(); } catch (e) {
      if (!(e instanceof assert.AssertionError)) throw e;
      errors.push(label + " | " + e.message);
    }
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
async function drive(mod, { start, terrain, biome, course, label = "biome-exit", preferredDir = null, radius = 14, onAction = null, carve = null }) {
  const w = makeBot(terrain, biome, start);
  if (onAction) w.bot.onAction = onAction;
  if (carve) w.bot.carve = carve;
  const state = { c: course }, logs = [], ctx = { state, gotoBudget: { count: 0, max: 2 }, log: m => logs.push(m) };
  mod.clock(T);
  const result = await mod.scoutStep(w.bot, ctx, { label, key: "c", radius, preferredDir });
  return { ...w, logs, state, ctx, result };
}
function openWall(d) {
  const s = (x, z) => x * d.dx + z * d.dz;
  return {
    terrain: (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : s(x, z) >= 1 && s(x, z) <= 7 ? "netherrack" : AIR,
    biome: (x, y, z) => s(x, z) >= 8 ? "nether_wastes" : "basalt_deltas"
  };
}
function arenaWall(d) {
  const pd = { dx: d.dz, dz: -d.dx };
  const loc = (x, z) => ({ s: x * d.dx + z * d.dz, p: x * pd.dx + z * pd.dz });
  return {
    terrain: (x, y, z) => {
      if (y <= Y - 1) return NB;
      if (y > Y + 1) return AIR;
      const { s, p } = loc(x, z);
      if (s < -2 || s > 12 || p < -3 || p > 3) return "bedrock";
      if (s === 8 && Math.abs(p) >= 2) return "bedrock";
      if (s >= 1 && s <= 7 && Math.abs(p) <= 1) return "netherrack";
      return AIR;
    },
    biome: (x, y, z) => loc(x, z).s >= 8 ? "nether_wastes" : "basalt_deltas"
  };
}
function staleMeWorld() {
  return {
    terrain: (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : x >= 4 && x <= 10 ? "netherrack" : AIR,
    biome: (x, y, z) => x >= 11 ? "nether_wastes" : "basalt_deltas"
  };
}
async function oneA(mod, d, label) {
  const { terrain, biome } = label === "piglin" ? openWall(d) : arenaWall(d);
  const course = { slot: 0, ring: 0, biomeExitDir: d, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map(), pfTimeoutStreak: [T - 1000] };
  if (label === "piglin") course.piglinMarchDir = { dx: d.dx, dz: d.dz };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), terrain, biome, course, label, preferredDir: d, radius: label === "piglin" ? 14 : 9,
    onAction: () => ({ ok: false, reason: "no path" }) });
  const r = w.result, tag = label + " " + key(d);
  assert.equal(r.status, "acted", tag + " pfFail escalation must act, got " + r.reason + " digs=" + JSON.stringify(w.digs));
  assert.equal(r.reason, "direct-carve", tag + " escalation reason");
  assert.ok(Number(r.carved) >= 1, tag + " carved >= 1, got " + r.carved);
  assert.ok(w.digs.length >= 1, tag + " real digging, digs=" + JSON.stringify(w.digs));
  assert.ok(w.digs.every(x => { const s = x.x * d.dx + x.z * d.dz; return s >= 1 && s <= 7 && x.tool === "stone_pickaxe"; }) && w.digs.some(x => x.x * d.dx + x.z * d.dz === 1),
    tag + " wall breach digs, digs=" + JSON.stringify(w.digs));
  assert.equal(w.iron.durabilityUsed, 7, tag + " iron pickaxe wear");
  assert.ok(w.stone.durabilityUsed > 20, tag + " stone pickaxe used");
  assert.ok(w.ctx.gotoBudget.count >= 1 && w.ctx.gotoBudget.count <= 2, tag + " gotoBudget <= 2, got " + w.ctx.gotoBudget.count);
  assert.equal(course.pfTimeoutStreak.length, 0, tag + " pfTimeoutStreak cleared");
  assert.ok(w.steps.length >= 1, tag + " stepped into breach");
  for (const p of w.steps) {
    assert.notEqual(terrain(p.x, p.y, p.z), "lava", tag + " stepped into lava");
    assert.notEqual(terrain(p.x, p.y + 1, p.z), "lava", tag + " stepped into lava head");
    assert.equal(terrain(p.x, p.y - 1, p.z), NB, tag + " step has dry floor");
    assert.ok([[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([ax, az]) => terrain(p.x + ax, p.y - 1, p.z + az) === NB).length >= 2, tag + " 1-block bridge step");
  }
}
async function staleMe(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitBannedDirs: new Map() };
  const w = await drive(mod, { start: new Vec3(0, Y, 0), ...staleMeWorld(), course, preferredDir: E,
    onAction: (a, bot) => { bot.entity.position = new Vec3(3, Y, 0); return { ok: false, reason: "no path" }; } });
  const r = w.result;
  assert.equal(r.status, "acted", "stale me: directCarveStep must act from end=(3,50,0), got " + r.reason + " digs=" + JSON.stringify(w.digs));
  assert.equal(r.reason, "direct-carve", "stale me reason");
  assert.ok(Number(r.carved) >= 1, "stale me carved >= 1, got " + r.carved);
  assert.ok(w.digs.some(x => x.x === 4 && (x.y === Y || x.y === Y + 1)), "must dig wall at x=4, digs=" + JSON.stringify(w.digs));
  assert.ok(w.digs.length >= 1 && w.digs.every(x => x.x === 4), "digs only wall x=4");
}
async function detourVector(mod, variant) {
  const course = { slot: 0, ring: 0, biomeExitDir: S, biomeExitDirLockedUntil: 0, biomeExitMacroHeading: E,
    biomeExitMacroOrigin: { x: 0, y: Y, z: 0 }, biomeExitBannedDirs: new Map([[key(E), T + 500_000]]),
    biomeExitBanMeta: new Map([[key(E), { x: 0, z: 0, cause: "hazard", at: T }]]), biomeExitRecentUnbans: new Map(), biomeExitDetourActiveUntil: 0 };
  const before = mod.carveCalls.length;
  const w = await drive(mod, { start: new Vec3(0, Y, 0), ...staleMeWorld(), course, preferredDir: S,
    onAction: (a, bot) => { bot.entity.position = new Vec3(3, Y, 0); return { ok: false, reason: "no path" }; },
    carve: (opts, bot) => { if (variant === "back") bot.entity.position = new Vec3(2, Y, 0); return { acted: true, dug: 1, stepped: false, dir: { dx: 0, dy: 0, dz: 1 }, reason: "direct-carve", mode: opts.mode }; } });
  const calls = mod.carveCalls.slice(before);
  assert.ok(calls.some(o => o.preferredDir && o.preferredDir.dx === 0 && o.preferredDir.dz === 1), "pfFail carve path fired, calls=" + JSON.stringify(calls.map(o => o.preferredDir)));
  assert.equal(course.biomeExitDetourActiveUntil, 0, variant + " detour must use curMe-end vector, got " + (course.biomeExitDetourActiveUntil - T));
}
function coastWorld() {
  return {
    terrain: (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : (x === 0 && z === 1 && (y === Y || y === Y + 1)) ? "lava" : (x >= 1 && x <= 7) ? "netherrack" : AIR,
    biome: (x, y, z) => x >= 8 ? "nether_wastes" : "basalt_deltas"
  };
}
async function lavaNd(mod) {
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: 0, biomeExitNearHint: { dx: 0, dz: 1, dist: 12 }, biomeExitBannedDirs: new Map() };
  const w = await drive(mod, { start: new Vec3(0.5, Y, 0.5), ...coastWorld(), course, preferredDir: E, onAction: () => ({ ok: false, reason: "no path" }) });
  assert.equal(w.result.reason, "direct-carve", "lava nd fallback must reach clean wall E, got " + w.result.reason);
  assert.equal(w.result.status, "acted", "lava nd fallback acted");
  assert.ok(Number(w.result.carved) >= 1, "lava nd carved >= 1, got " + w.result.carved);
  assert.ok(w.digs.length >= 1 && w.digs.every(x => x.x === 1 && x.tool === "stone_pickaxe"), "clean wall x=1 dug, digs=" + JSON.stringify(w.digs));
  assert.ok(!w.digs.some(x => x.x === 0 && x.z === 1), "no dig into lava (0,1)");
  assert.ok(!w.steps.some(p => p.x === 0 && p.z === 1), "no step into lava (0,1)");
}
async function rearCap(mod) {
  const terrain = (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : (x === 36 && (y === Y || y === Y + 1)) ? "netherrack" : AIR;
  const biome = () => "basalt_deltas";
  const course = { slot: 0, ring: 0, biomeExitDir: W, biomeExitDirLockedUntil: T + 15_000, biomeExitMacroHeading: E,
    biomeExitMacroOrigin: { x: 0, y: Y, z: 0 }, biomeExitMaxMacroProj: 50, biomeExitHeadingStartedAt: T, biomeExitHeadingProgressAt: T,
    biomeExitHeadingBestProj: 0, biomeExitHeadingBans: 0, biomeExitExhaustedHeadings: {}, biomeExitBannedDirs: new Map(),
    biomeExitBanMeta: new Map(), biomeExitRecentUnbans: new Map() };
  const before = mod.carveCalls.length;
  const w = await drive(mod, { start: new Vec3(39, Y, 0), terrain, biome, course, preferredDir: W, radius: 2,
    onAction: (a, bot) => { bot.entity.position = new Vec3(37, Y, 0); return { ok: false, reason: "no path" }; } });
  const calls = mod.carveCalls.slice(before);
  const rear = calls.filter(o => o.preferredDir && o.preferredDir.dx === -1 && o.preferredDir.dz === 0);
  assert.equal(rear.length, 0, "must not call directCarveStep rear after end<=cap, calls=" + JSON.stringify(calls.map(o => o.preferredDir)));
  assert.equal(course.biomeExitDirLockedUntil, 0, "rear dir lock must clear by end (37<=50-12), lock=" + (course.biomeExitDirLockedUntil - T));
  assert.equal(w.digs.length, 0, "dug === 0 on rear direction");
  assert.ok(!w.digs.some(x => x.x === 36), "no dig at wall x=36");
}

function cworld(heading = E, mod = null) {
  const c = { slot: 0, ring: 0, biomeExitMacroHeading: heading, biomeExitBannedDirs: new Map() };
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, Y, 0), yaw: 0 }, game: { dimension: "the_nether" }, entities: {}, health: 20,
    inventory: { items: () => [], slots: [] }, pathfinder: { movements: { canDig: true } }
  });
  const logs = [], terrain = new Map();
  const w = { bot, c, logs, biome: () => "basalt_deltas",
    at: (x, z) => { bot.entity.position = new Vec3(x, Y, z); },
    put: (x, y, z, name) => terrain.set(x + "," + y + "," + z, name),
    ensure: (ms = 0, biome = "basalt_deltas") => (mod || api).ensureBiomeExitCourse(bot, {}, c, biome, { now: T + ms, log: m => logs.push(m) }),
    ban: (d, cause = "hazard", ms = 0) => (mod || api).banBiomeExitDir(c, d, T + ms, { cause, me: bot.entity.position, log: m => logs.push(m) }) };
  bot.world = { getColumnAt: () => ({ getBiome: p => w.biome(p) }) };
  bot.blockAt = p => {
    const x = Math.floor(Number(p.x)), y = Math.floor(Number(p.y)), z = Math.floor(Number(p.z));
    const name = terrain.get(x + "," + y + "," + z) ?? (y < Y || y >= Y + 3 ? "basalt" : "air");
    return { position: new Vec3(x, y, z), name, biome: w.biome(p), boundingBox: /^(air|lava)$/.test(name) ? "empty" : "block" };
  };
  return w;
}
const nearE = w => { w.biome = q => Math.floor(q.x) === 12 && Math.floor(q.z) === 0 ? "nether_wastes" : "basalt_deltas"; };

function dedup() {
  const w = cworld(E), { c } = w;
  w.at(0, 0); w.ban(E, "hazard", 0);
  assert.equal(c.biomeExitHeadingBans, 1, "primary ban count");
  w.at(0, 4); w.ensure(1000);
  assert.equal(c.biomeExitBannedDirs.has(key(E)), false, "auto-unban at perp 4");
  assert.equal(c.biomeExitHeadingBans, 1, "unban keeps ban counter");
  assert.ok(c.biomeExitRecentUnbans instanceof Map && c.biomeExitRecentUnbans.has(key(E)), "recent unban recorded");
  w.at(1, 4); w.ban(E, "hazard", 6000);
  assert.equal(c.biomeExitBannedDirs.get(key(E)), T + 6000 + 180_000, "re-ban 180s");
  assert.equal(c.biomeExitHeadingBans, 1, "auto-unban->re-ban dedup keeps count 1");
  assert.equal(c.biomeExitBanMeta.get(key(E))?.minPerp, 6, "re-ban meta minPerp 6");
  w.at(1, 8); w.ensure(7000);
  assert.equal(c.biomeExitBannedDirs.get(key(E)), T + 6000 + 180_000, "perp 4 must not release minPerp 6");
  assert.ok(c.biomeExitBanMeta.has(key(E)), "meta kept at perp 4");
  w.at(1, 10); w.ensure(8000);
  assert.equal(c.biomeExitBannedDirs.has(key(E)), false, "perp 6 releases ban");
  assert.equal(c.biomeExitBanMeta.has(key(E)), false, "meta deleted on release");
  assert.equal(c.biomeExitHeadingBans, 1, "release keeps ban counter");
}
function windowCase(kind) {
  const w = cworld(E), { c } = w;
  w.at(0, 0); w.ban(E, "hazard", 0);
  w.at(0, 4); w.ensure(1000);
  if (kind === "time") { w.at(1, 4); w.ban(E, "hazard", 47_000); }
  else { w.at(0, 17); w.ban(E, "hazard", 2000); }
  assert.equal(c.biomeExitHeadingBans, 2, kind + " outside dedup window increments count");
  assert.equal(c.biomeExitBanMeta.get(key(E))?.minPerp, undefined, kind + " outside window has no minPerp");
}
function sixBans() {
  const w = cworld(E), { c } = w;
  w.at(0, 0); w.ensure(0);
  for (const d of [SE, S, SW, W, NW, N]) w.ban(d, "hazard", 30_000);
  assert.equal(c.biomeExitHeadingBans, 6, "six independent bans counted");
  w.ensure(59_999);
  assert.equal(w.logs.some(l => l.includes("macro-rotate")), false, "no bans rotation before 60s");
  w.ensure(65_000);
  const rot = w.logs.filter(l => l.includes("macro-rotate"));
  assert.equal(rot.length, 1, "six independent bans rotate; logs=" + w.logs.join(" | "));
  assert.ok(rot[0].includes("reason=bans "), "reason=bans: " + rot[0]);
  assert.notDeepEqual(c.biomeExitMacroHeading, E, "macro heading rotated");
  assert.equal(c.biomeExitExhaustedHeadings[key(E)], T + 65_000 + 600_000, "old heading exhausted");
}
function recentCleanup() {
  const w = cworld(E), { c } = w;
  w.at(0, 0); w.ban(E, "hazard", 0);
  w.at(0, 4); w.ensure(1000);
  assert.ok(c.biomeExitRecentUnbans.has(key(E)), "recent unban present");
  w.at(1, 4); w.ban(E, "carveStalls", 2000);
  assert.equal(c.biomeExitHeadingBans, 2, "carveStalls increments count");
  assert.equal(c.biomeExitRecentUnbans.has(key(E)), false, "carveStalls must delete stale recent unban entry");
  w.ban(E, "hazard", 12_000);
  assert.equal(c.biomeExitHeadingBans, 3, "hazard after carveStalls is not falsely local");
  assert.equal(c.biomeExitBanMeta.get(key(E))?.minPerp, undefined, "hazard after carveStalls has no minPerp 6");
}
function nearGuard() {
  const w = cworld(E), { c } = w;
  c.biomeExitBannedDirs = new Map([[key(E), T + 500_000]]);
  Object.assign(c, { biomeExitHeadingStartedAt: T, biomeExitHeadingProgressAt: T, biomeExitHeadingBestProj: 0, biomeExitHeadingBans: 6, biomeExitExhaustedHeadings: {} });
  nearE(w); w.ensure(65_000);
  assert.deepEqual(c.biomeExitMacroHeading, E, "confirmed <=32m piglin biome suppresses bans rotation");
  assert.equal(c.biomeExitExhaustedHeadings[key(E)], undefined, "E not exhausted");
  assert.equal(w.logs.some(l => l.includes("macro-rotate")), false, "no macro-rotate");
  assert.equal(c.biomeExitNearHint && c.biomeExitNearHint.dist, 12, "nearHint at 12m");
}
function hardStop() {
  const w = cworld(E), { c } = w;
  c.biomeExitBannedDirs = new Map(DIRS.map(d => [key(d), T + 500_000]));
  Object.assign(c, { biomeExitHeadingStartedAt: T, biomeExitHeadingProgressAt: T, biomeExitHeadingBestProj: 0, biomeExitHeadingBans: 6, biomeExitExhaustedHeadings: {} });
  nearE(w);
  assert.equal(w.ensure(65_000), null, "8/8 hard stop returns null");
  assert.equal(c.biomeExitNearHint && c.biomeExitNearHint.dist, 12, "nearHint present at hard stop");
  assert.equal(w.logs.some(l => l.includes("macro-rotate")), false, "no rotate at 8/8");
}
function deepLimit() {
  const w = cworld(E), { c } = w;
  c.biomeExitBannedDirs = new Map([[key(E), T + 500_000]]);
  Object.assign(c, { biomeExitHeadingStartedAt: T, biomeExitHeadingProgressAt: T + 100_000, biomeExitHeadingBestProj: 0, biomeExitHeadingBans: 6,
    biomeExitExhaustedHeadings: {}, biomeExitMacroOrigin: { x: 0, y: Y, z: 0 } });
  nearE(w);
  const d = w.ensure(210_000);
  assert.ok(w.logs.some(l => l.includes("macro-rotate") && l.includes("reason=deep ")), "deep hard limit fires; logs=" + w.logs.join(" | "));
  assert.equal(c.biomeExitExhaustedHeadings[key(E)], T + 210_000 + 600_000, "E exhausted by deep");
  assert.ok(c.biomeExitNearHint && c.biomeExitNearHint.dist === 12, "nearHint present under deep");
  assert.ok(d && !(d.dx === 1 && d.dz === 0), "rotated on deep");
}
function stallLimit(extra) {
  const w = cworld(E), { c } = w;
  Object.assign(c, { biomeExitHeadingStartedAt: T, biomeExitHeadingProgressAt: T, biomeExitHeadingBestProj: 0, biomeExitHeadingBans: 6,
    biomeExitExhaustedHeadings: {}, biomeExitMacroOrigin: { x: 0, y: Y, z: 0 } });
  if (extra) { w.ban(E, "hazard", 30_000); c.biomeExitHeadingBans = 6; c.biomeExitDetourActiveUntil = T + 200_000; }
  else c.biomeExitBannedDirs = new Map([[key(E), T + 500_000]]);
  nearE(w);
  const at = extra ? 195_000 : 150_000;
  w.ensure(at - 1);
  assert.equal(w.logs.some(l => l.includes("macro-rotate")), false, "no premature stall at " + (at - 1));
  w.ensure(at);
  assert.ok(w.logs.some(l => l.includes("macro-rotate") && l.includes("reason=stall ")), "stall fires at " + at + "; logs=" + w.logs.join(" | "));
  assert.equal(c.biomeExitExhaustedHeadings[key(E)], T + at + 600_000, "E exhausted by stall");
}
function switchLock() {
  const w = cworld(S), { c } = w;
  w.ensure(0);
  assert.deepEqual(c.biomeExitDir, S, "locked S initially");
  assert.equal(c.biomeExitDirLockedUntil, T + 90_000, "initial 90s lock");
  w.biome = q => Math.floor(q.x) === 12 && Math.floor(q.z) === 0 ? "nether_wastes" : "basalt_deltas";
  const sw = api.refreshBiomeExitHints(w.bot, c, T + 10_000);
  assert.deepEqual(sw, E, "refresh nearHint E during dirLock");
  assert.deepEqual(c.biomeExitDir, E, "dir switched to nearHint E before 90s");
  assert.equal(c.biomeExitDirLockedUntil, T + 10_000 + 90_000, "lock renewed at t+10s");
}
function farDuringLock() {
  const w = cworld(S), { c } = w;
  w.ensure(0);
  const lock = c.biomeExitDirLockedUntil;
  w.biome = q => Math.floor(q.x) === -52 && Math.floor(q.z) === 0 ? "nether_wastes" : "basalt_deltas";
  const sw = api.refreshBiomeExitHints(w.bot, c, T + 10_000);
  assert.equal(sw, null, "no near switch");
  assert.equal(c.biomeExitFarHint, "-1,0", "far hint W at 52m during lock");
  assert.equal(c.biomeExitDirLockedUntil, lock, "dirLock untouched by far hint");
  assert.deepEqual(c.biomeExitDir, S, "dir remains S");
}
async function bannedPrefDir() {
  const terrain = (x, y, z) => y <= Y - 1 ? NB : y > Y + 1 ? AIR : (x === 2 && z === 0) ? "lava" : AIR;
  const biome = (x, y, z) => x === 12 && z === 0 && (y === Y || y === Y - 1) ? "nether_wastes" : "basalt_deltas";
  const course = { slot: 0, ring: 0, biomeExitDir: E, biomeExitDirLockedUntil: T + 60_000, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map(), biomeExitRecentUnbans: new Map() };
  const before = route.carveCalls.length;
  const w = await drive(route, { start: new Vec3(0.5, Y, 0.5), terrain, biome, course, preferredDir: E,
    onAction: (a, bot) => { bot.entity.position = new Vec3(a.x, a.y, a.z); return { ok: true }; } });
  const calls = route.carveCalls.slice(before);
  assert.equal(calls.some(o => o.preferredDir && o.preferredDir.dx === 1 && o.preferredDir.dz === 0), false, "no carve toward banned E; calls=" + JSON.stringify(calls.map(o => o.preferredDir)));
  assert.ok(course.biomeExitBannedDirs.has(key(E)), "lava E direction banned");
  const safe = course.biomeExitDir && !(course.biomeExitDir.dx === 1 && course.biomeExitDir.dz === 0) && !course.biomeExitBannedDirs.has(key(course.biomeExitDir));
  assert.ok(safe, "safe course must be reselected after ban; dir=" + JSON.stringify(course.biomeExitDir) + " gotos=" + JSON.stringify(w.gotos.map(a => [a.x, a.z])));
  for (const a of w.gotos) {
    const dx = a.x - 0.5, dz = a.z - 0.5;
    assert.ok(dx * course.biomeExitDir.dx + dz * course.biomeExitDir.dz > 0, "aim aligned with reselected safe course: " + JSON.stringify([a.x, a.z]));
  }
}
function telemetry() {
  const none = cworld(E);
  none.ensure(0);
  const l0 = none.logs.at(-1);
  assert.ok(l0 && l0.includes("near=none") && l0.includes("far=none"), "ensure log must carry near=none next to far=none: " + l0);
  const near1 = cworld(E), near0 = cworld(N);
  near1.biome = q => Math.floor(q.x) === 12 && Math.floor(q.z) === 0 ? "nether_wastes" : "basalt_deltas";
  near1.ensure(0);
  assert.ok(near1.logs.some(l => l.includes("near=1,0") && l.includes("far=none")), "near=1,0 telemetry: " + near1.logs.join(" | "));
  near0.biome = q => Math.floor(q.x) === 0 && Math.floor(q.z) === -12 ? "nether_wastes" : "basalt_deltas";
  near0.ensure(0);
  assert.ok(near0.logs.some(l => l.includes("near=0,-1")), "near=0,-1 telemetry: " + near0.logs.join(" | "));
}

function diff(from, to, options = [], paths = []) {
  assert.ok((from === "254b5f7" || from === "875ed33") && to === "b7b60f0");
  assert.ok(options.every(s => s === "--numstat"));
  return execFileSync("git", ["diff", ...options, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const stat = diff("254b5f7", "b7b60f0", ["--numstat"], ["agent/src/"]);
  assert.deepEqual(stat.trim().split("\n"), ["26\t26\tagent/src/stages/nether/biome-exit.js", "8\t8\tagent/src/stages/nether/travel.js"]);
  const paths = ["agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/barter.js", "agent/src/stages/nether/expedition.js",
    "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/gold-scan.js",
    "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/nether-survival.js",
    ":(glob)agent/src/**/combat*", ":(glob)agent/src/**/combat/**", ":(glob)agent/src/**/goal-planner.js", ":(glob)agent/src/**/snapshot.js",
    ":(glob)agent/src/**/equipment.js", ":(glob)agent/src/**/nether-fortress.js", ":(glob)agent/src/**/nether-blaze-farm.js",
    ":(glob)agent/src/**/nether-roof.js", ":(glob)agent/src/**/core/**", ":(glob)agent/src/**/actions.js", ":(glob)agent/src/**/portal*",
    ":(glob)agent/src/**/overworld/**", "agent/test/"];
  assert.equal(diff("254b5f7", "b7b60f0", [], paths), "");
  const cores = ["progression", "selftest", "insurance"].map(name => ":(glob)agent/src/**/" + name + ".js");
  assert.equal(diff("875ed33", "b7b60f0", [], cores), "");
  assert.equal(diff("254b5f7", "b7b60f0", [], cores), "");
  const added = diff("254b5f7", "b7b60f0").split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:57|64|68|38|71|50|48|56)\b|4,54,-67/);
  assert.doesNotMatch(added, /\bwest\b|(?:\bdx|\.x)\s*(?:===?|<=?)\s*(?:-1|0)\b/i);
  assert.deepEqual([lines(compass), lines(travel)], [148, 496]);
  assert.ok(lines(compass) <= 160);
}
function dag() {
  const imports = code => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map(m => m[1]);
  assert.deepEqual(imports(compass), ["vec3", "../../planner/snapshot.js"]);
  assert.doesNotMatch(compass, /pathfinder|goals|scoutGoto/i);
  const files = new Set(readdirSync(nether).filter(f => f.endsWith(".js")).map(f => new URL(f, nether).href));
  const visited = new Set(), stack = [], cycles = [];
  function visit(file) {
    if (stack.includes(file)) return cycles.push([...stack, file]);
    if (visited.has(file)) return;
    stack.push(file);
    for (const spec of imports(read(new URL(file)))) {
      const next = new URL(spec, file).href;
      if (spec.startsWith(".") && files.has(next)) visit(next);
    }
    stack.pop(); visited.add(file);
  }
  files.forEach(visit);
  assert.ok(visited.has(new URL("travel.js", nether).href));
  assert.deepEqual(cycles, []);
}
async function pins() {
  const locate = name => [nether, src, new URL("stages/", src), new URL("combat/", src)].map(dir => new URL(name + ".js", dir)).find(existsSync);
  const sizes = { barter: 377, expedition: 214, "direct-carve": 180, "cavern-escape": 196, "gold-route": 199,
    "gold-scan": 145, "tunnel-recovery": 134, "tunnel-escape": 319, "nether-survival": 348, "combat-reflex": 1386 };
  for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(locate(name))), n, name);
  const { CombatReflex } = await import(locate("combat-reflex"));
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"),
    "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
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

let api, route;
describe("m2s-21 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  before(async () => { api = await loadCompass(compass); route = await loadTravel(); });
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });
  it("[QA-1] pfFail breach, stale me, fallback runDir, detour vector and 12m rear cap", () => collect(async check => {
    for (const d of [E, N]) for (const label of ["biome-exit", "piglin"]) await check((label) + " " + key(d), () => oneA(route, d, label));
    await check("stale me carve from end", () => staleMe(route));
    await check("detour vector no forward step", () => detourVector(route, "keep"));
    await check("detour vector backward step", () => detourVector(route, "back"));
    await check("lava nd fallback to clean E", () => lavaNd(route));
    await check("rear cap cleared after scoutGoto rollback", () => rearCap(route));
  }));
  it("[QA-2] unban/re-ban dedup, minPerp 6, carveStalls cleanup and nearHint bans guard", () => collect(async check => {
    await check("dedup + minPerp 6", dedup);
    for (const kind of ["time", "dist"]) await check("outside window " + kind, () => windowCase(kind));
    await check("six independent bans rotate", sixBans);
    await check("carveStalls clears recent unban", recentCleanup);
    await check("nearHint suppresses bans", nearGuard);
    await check("8/8 hard stop", hardStop);
    await check("deep hard limit", deepLimit);
    for (const extra of [false, true]) await check("stall " + (extra ? 195 : 150), () => stallLimit(extra));
  }));
  it("[QA-3] dirLock refresh, banned prefDir reselect and near=none telemetry", () => collect(async check => {
    await check("nearHint switch during dirLock", switchLock);
    await check("far hint refresh during dirLock", farDuringLock);
    await check("banned prefDir cleared after refresh", bannedPrefDir);
    await check("near/far telemetry", telemetry);
  }));
  it("[QA-4] three independent live passes and assertion-specific mutants", async () => {
    await oneA(route, E, "biome-exit");
    const noEsc = await loadTravel(editSrc(travel, "if (pfFail && raceLabel && inNether)", "if (false && pfFail && raceLabel && inNether)"));
    await assert.rejects(oneA(noEsc, E, "biome-exit"), { code: "ERR_ASSERTION", message: /pfFail escalation must act/ });
    dedup();
    const noDedup = await loadCompass(editSrc(compass, "if (!local) course.biomeExitHeadingBans", "if (true) course.biomeExitHeadingBans"));
    assert.throws(() => { const w = cworld(E, noDedup), { c } = w; w.at(0, 0); w.ban(E, "hazard", 0); w.at(0, 4); w.ensure(1000); w.at(1, 4); w.ban(E, "hazard", 6000); assert.equal(c.biomeExitHeadingBans, 1, "local dedup keeps count 1"); }, { code: "ERR_ASSERTION", message: /local dedup keeps count 1/ });
    switchLock();
    const noSwitch = await loadCompass(editSrc(compass, "pick = okDir(nh) ? nh : okDir(visible) ? dirVec(visible) : null", "pick = null"));
    assert.throws(() => { const w = cworld(S, noSwitch), { c } = w; w.ensure(0); w.biome = q => Math.floor(q.x) === 12 && Math.floor(q.z) === 0 ? "nether_wastes" : "basalt_deltas"; assert.deepEqual(noSwitch.refreshBiomeExitHints(w.bot, c, T + 10_000), E, "refresh nearHint E during dirLock"); }, { code: "ERR_ASSERTION", message: /refresh nearHint E/ });
  });
  it("[QA-5] pinned audit, DAG, line pins, prototype and hygiene", async () => {
    pinned(); dag(); hygiene(); await pins();
  });
});
