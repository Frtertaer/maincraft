import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import * as recovery from "../src/stages/nether/tunnel-recovery.js";
import * as gold from "../src/stages/nether/gold-route.js";
import * as escape from "../src/stages/nether/cavern-escape.js";
import * as tunnel from "../src/stages/nether/tunnel-escape.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { CombatReflex } from "../src/combat-reflex.js";
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const nether = "minecraft:the_nether";
const BASE = "73bcc7d", TIP = "e8854fa", FROZEN = "875ed33";
const lines = s => s.split("\n").length - Number(s.endsWith("\n"));
const srcUrl = file => new URL("../src/" + file, import.meta.url);
const readSrc = file => readFileSync(srcUrl(file), "utf8");
const blk = (name, position) => ({ name, position,
  boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|nether_portal|water|flowing_water)$/.test(name) ? "empty" : "block",
  type: /^(lava|flowing_lava)$/.test(name) ? 2 : /^(air|cave_air|void_air)$/.test(name) ? 0 : 1 });
function git(...args) {
  if (args[0] === "diff") {
    const dash = args.indexOf("--"), refs = args.slice(1, dash === -1 ? args.length : dash).filter(a => !a.startsWith("-"));
    assert.ok(refs.length === 2 && [[BASE, TIP], [FROZEN, TIP]].some(([a, b]) => refs[0] === a && refs[1] === b), "unpinned diff: " + args.join(" "));
  }
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}
const relEdges = code => [...code.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?|require\s*\(\s*)["'](\.[^"']+)["']/g)].map(m => m[1]);
function asDataUrl(baseHref, code, overrides = {}) {
  const dir = baseHref.slice(0, baseHref.lastIndexOf("/") + 1);
  const out = code.replace(/\bfrom\s+(["'])([^"']+)\1/g, (_, q, spec) => "from " + JSON.stringify(overrides[spec] ?? (spec.startsWith(".") ? new URL(spec, dir).href : import.meta.resolve(spec))));
  return "data:text/javascript;base64," + Buffer.from(out).toString("base64");
}
const linked = (file, source, overrides) => asDataUrl(srcUrl(file).href, source, overrides);
const linkMut = (file, repls, overrides = {}) => {
  let code = readSrc(file);
  for (const [from, to] of repls) { assert.equal(code.split(from).length, 2, `QA-4 anchor ${file}: ${from.slice(0, 40)}`); code = code.replace(from, to); }
  return linked(file, code, overrides);
};
function flatBot(me, { solidFloorY = 59, goalsLog = null, failFirst = false } = {}) {
  let calls = 0;
  const bot = new EventEmitter();
  bot.game = { dimension: nether };
  bot.entity = { position: new Vec3(me.x, me.y, me.z), yaw: 0, height: 1.8, onGround: true };
  bot.entities = {}; bot.inventory = { items: () => [], slots: [] }; bot.heldItem = null;
  bot.pathfinder = { goal: null, movements: { canDig: true }, setGoal(goal) {
    calls += 1; this.goal = goal; if (!goal) return;
    if (failFirst && calls === 1) return;
    if (goalsLog) goalsLog.push({ x: goal.x, y: goal.y, z: goal.z });
    queueMicrotask(() => { if (this.goal !== goal) return; bot.entity.position = new Vec3(goal.x, goal.y, goal.z); bot.emit("goal_reached", goal); });
  } };
  bot.blockAt = (p) => { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; return blk(q.y <= solidFloorY ? "netherrack" : "air", q); };
  bot.findBlocks = () => []; bot.dig = async () => {}; bot.equip = async (item) => { bot.heldItem = item; };
  bot.lookAt = async () => {}; bot.clearControlStates = () => {}; bot.setControlState = () => {};
  return bot;
}
function goldBot(ores, names = {}) {
  const map = new Map(ores.map(o => [`${Math.floor(o.x)},${Math.floor(o.y)},${Math.floor(o.z)}`, "nether_gold_ore"]));
  for (const [k, v] of Object.entries(names)) map.set(k, v);
  return { entity: { position: { x: 0.5, y: 60, z: 0.5 } },
    blockAt(p) { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, k = `${q.x},${q.y},${q.z}`; return blk(map.get(k) || "netherrack", q); },
    findBlocks() { return ores.map(o => ({ ...o })); } };
}
function graphCycles(ref, dir) {
  const repoRoot = new URL("../../", import.meta.url), files = git("ls-tree", "-r", "--name-only", ref, "--", dir).trim().split("\n").filter(f => f.endsWith(".js"));
  const set = new Set(files), graph = new Map();
  for (const f of files) {
    const code = git("show", ref + ":" + f), base = new URL(f, repoRoot);
    graph.set(f, relEdges(code).map(spec => new URL(spec, base).href).filter(u => u.startsWith(repoRoot.href)).map(u => u.slice(repoRoot.href.length)).filter(t => set.has(t)));
  }
  const cycles = [], state = new Map();
  const visit = (f, stack = []) => {
    if (state.get(f) === 1) { cycles.push([...stack, f]); return; }
    if (state.get(f) === 2) return;
    state.set(f, 1);
    for (const t of graph.get(f) || []) visit(t, [...stack, f]);
    state.set(f, 2);
  };
  for (const f of files) if (!state.get(f)) visit(f, []);
  return cycles;
}

async function q1a(scoutFn = scoutStep) {
  const me = { x: 0.5, y: 60, z: 0.5 }, goals = [], bot = flatBot(me, { solidFloorY: 59, goalsLog: goals, failFirst: true });
  const now = Date.now();
  const course = { slot: 0, ring: 0, bearing: 3, goldScoutTimeouts: 0,
    shelfProgress: { x: me.x, y: me.y, z: me.z, at: now - 1000, steps: 1, lastGold: 0 },
    scoutBearingBans: {}, bannedTunnelDirs: {},
    committedGoldTarget: { x: me.x - 12, y: me.y, z: me.z + 12, at: now, bestDist: 20, stalls: 0 } };
  assert.equal(escape.bearingSlot(-12, 12), 3, "QA-1a committed target points slot 3");
  const state = { _plannerGoldScout: course };
  const tick = () => scoutFn(bot, { state, gotoBudget: { count: 0, max: 2 }, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 18, timeoutMs: 1100 });
  const t0 = Date.now();
  const r1 = await tick();
  assert.match(String(r1?.message), /pathfinder timeout/, "QA-1a tick1 pathfinder timeout");
  assert.ok(course.scoutBearingBans[3] >= t0 + 90_000, "QA-1a slot 3 banned 90s");
  assert.notEqual(course.bearing, 3, "QA-1a bearing rotated off slot 3");
  for (const i of [2, 3]) {
    bot.entity.position = new Vec3(me.x, me.y, me.z);
    const before = goals.length;
    const r = await tick();
    assert.equal(r?.status, "acted", `QA-1a tick${i} acted`);
    assert.ok(course.scoutBearingBans[3] > Date.now(), `QA-1a tick${i} ban still active`);
    assert.notEqual(course.bearing, 3, `QA-1a tick${i} bearing not banned slot 3`);
    const g = goals[before];
    assert.ok(g && escape.bearingSlot(g.x - me.x, g.z - me.z) !== 3, `QA-1a tick${i} target not slot 3`);
  }
}
async function q1b(goldApi = gold, scoutFn = scoutStep) {
  const me = { x: 0.5, y: 60, z: 0.5 }, now = Date.now();
  const kinds = [
    [{ ok: false, message: "pathfinder timeout" }, false],
    [{ ok: false, message: "no path" }, false],
    [{ ok: true }, true],
    [{ ok: false, message: "rock wall unreachable" }, false],
    [{ ok: false, message: "no dry sector" }, false],
  ];
  for (const [result, zeroMove] of kinds) {
    const course = {};
    goldApi.recordScoutMove({ entity: { position: me } }, course, 3, result, zeroMove, me, now);
    assert.equal(recovery.macroStallFails(course, now), 1, `QA-1b ${result.message || "zeroMove"} increments`);
  }
  const bot = flatBot(me, { solidFloorY: 59 });
  const course = { slot: 0, ring: 0, shelfProgress: { x: me.x, y: me.y, z: me.z, at: now - 1000, steps: 1, lastGold: 0 } };
  const res = await scoutFn(bot, { state: { _plannerGoldScout: course }, gotoBudget: { count: 0, max: 2 }, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 8, timeoutMs: 1500, forcedRelocate: true });
  assert.equal(res?.status, "acted", "QA-1b forced relocation acted");
  assert.ok(course.macroStall && course.macroStall.fails === 1 && course.macroStall.kind === "forced", "QA-1b forced increments macroStall");
}

function q2a(api = recovery) {
  const t = 1_700_000_000_000, PA = { x: 0.5, y: 64, z: 0.5 }, PB = { x: 20.5, y: 64, z: 0.5 };
  const c = {};
  escape.noteVisitedSector(c, PA, t); escape.noteVisitedSector(c, PB, t);
  for (let i = 0; i < 4; i++) api.recordMacroStall(c, PA, "cluster", t + i);
  assert.equal(api.macroStallFails(c, t + 3), 4, "QA-2a seed 4 fails");
  assert.equal(api.recordMacroStall(c, PB, "gold-scout", t + 10), 4, "QA-2a visited B no reset at 20m");
  assert.equal(c.macroStall.ax, PA.x, "QA-2a macro anchor retained");
  for (let i = 0; i < 4; i++) assert.equal(api.noteMacroCarve(c, PB, 1, t + 20 + i), false, `QA-2a visited B carve ${i} no clear`);
  assert.ok(c.macroStall && api.macroStallFails(c, t + 23) === 4, "QA-2a visited B carves keep fails");
  const c2 = {};
  escape.noteVisitedSector(c2, PA, t);
  for (let i = 0; i < 4; i++) api.recordMacroStall(c2, PA, "cluster", t + i);
  let cleared = false;
  for (let i = 0; i < 4; i++) cleared = api.noteMacroCarve(c2, { x: 36.5, y: 64, z: 0.5 }, 1, t + 10 + i);
  assert.ok(cleared === true && c2.macroStall === null, "QA-2a fresh unvisited sector clears");
  const c3 = {};
  api.recordMacroStall(c3, PA, "cluster", t);
  c3.shelfProgress = { x: PA.x, y: PA.y, z: PA.z, at: t, steps: 1, lastGold: 0 };
  gold.updateShelfProgress(c3, PA, 1, t + 1);
  assert.equal(c3.macroStall, null, "QA-2a gold growth positive control clears");
}
function q2b() {
  const now = 1_700_000_000_000, me = { x: 0, y: 64, z: 0 }, anchor = { x: 0, y: 64, z: 0 };
  const mk = (nx, nz, dx, dz, extra = {}) => ({ anchor, dy: 0, ny: 64, abyssExposure: 0, solidMass: 0, bfsDist: 1, nx, nz, dx, dz, ...extra });
  const carved = { carvedSectors: { "1_0": { count: 5, at: now - 1000 } } };
  const s1 = recovery.recoveryScore(mk(8, 0, 1, 0), me, false, false, null, carved, now);
  const s2 = recovery.recoveryScore(mk(8, 8, 0, 1), me, false, false, null, carved, now);
  assert.ok(Math.abs((s2 - s1) - 32) < 1e-9, `QA-2b over-carve penalty -32 (${s1} vs ${s2})`);
  assert.equal(recovery.recoveryScore(mk(8, 0, 1, 0), me, false, false, null, { carvedSectors: { "1_0": { count: 5, at: now - 300_001 } } }, now), s2, "QA-2b carvedSectors TTL 300s expires");
  assert.equal(recovery.recoveryScore(mk(8, 0, 1, 0), me, false, false, null, { carvedSectors: { "1_0": { count: 3, at: now } } }, now), s2, "QA-2b count<4 no penalty");
  const abyss0 = recovery.recoveryScore(mk(8, 0, 1, 0, { ny: 56 }), me, false, false, null, {}, now);
  const abyss1 = recovery.recoveryScore(mk(8, 0, 1, 0, { ny: 56, abyssExposure: 1 }), me, false, false, null, {}, now);
  assert.ok(abyss0 - abyss1 > 32, `QA-2b abyss protection beats -32 (${abyss0 - abyss1})`);
  assert.equal(recovery.recoveryScore(mk(8, 0, 1, 0, { ny: 56, abyssExposure: 1 }), me, false, false, null, carved, now), abyss1, "QA-2b abyss early-return ignores carve");
  const dryCarved = recovery.recoveryScore(mk(8, 0, 1, 0), me, false, false, null, { carvedSectors: { "1_0": { count: 5, at: now } } }, now);
  const abyssFresh = recovery.recoveryScore(mk(8, 0, 1, 0, { abyssExposure: 1 }), me, false, false, null, {}, now);
  assert.ok(dryCarved > abyssFresh, "QA-2b penalised dry cell still beats lava abyss");
  const sGoldCarved = recovery.recoveryScore(mk(8, 0, 1, 0), me, false, false, { x: 10, y: 64, z: 0 }, carved, now);
  const sNoGold = recovery.recoveryScore(mk(8, 0, 1, 0), me, false, false, null, {}, now);
  assert.ok(sGoldCarved > sNoGold && sGoldCarved > 0, `QA-2b close gold beats -32 (${sGoldCarved} vs ${sNoGold})`);
}
async function q2c(esc = escape) {
  const me = { x: 0.5, y: 60, z: 0.5 }, bot = flatBot(me, { solidFloorY: 59 }), logs = [];
  const ctx = { log: (...a) => logs.push(a.join(" ")) }, now = 1_700_000_000_000, c1 = {};
  const r1 = await esc.runRockWallFallback(bot, ctx, c1, me, [], { budgetOk: false, failSlot: 2, macroFails: 4, exposed: true, now });
  assert.equal(r1.ok, false, "QA-2c fallback no budget");
  assert.equal(logs.length, 1, "QA-2c one escalation log");
  assert.equal(logs[0], "[nether-route] macroStall fails=4 exposed=1 action=macroStall", "QA-2c macroStall log prefix");
  assert.ok(c1.scoutBearingBans[2] === now + 90_000 && c1.bearing === 3, "QA-2c failed slot banned and bearing rotated");
  await esc.runRockWallFallback(bot, ctx, c1, me, [], { budgetOk: false, failSlot: 2, macroFails: 4, exposed: true, now: now + 5000 });
  assert.equal(logs.length, 1, "QA-2c <10s throttle suppresses repeat log");
  await esc.runRockWallFallback(bot, ctx, c1, me, [], { budgetOk: false, failSlot: 4, macroFails: 0, exposed: false, now: now + 10_000 });
  assert.ok(logs.length === 2 && logs[1] === "[nether-route] macroStall fails=0 exposed=0 action=cavernEscape", "QA-2c cavernEscape log after throttle");
  const wbot = { entity: { position: me }, blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    return blk(q.y <= 59 || (q.x === 3 && q.y === 60 && q.z === 0) ? "netherrack" : "air", q);
  } };
  const goals = [];
  const r3 = await esc.runRockWallFallback(wbot, ctx, {}, me, [{ x: 2, y: 60, z: 0 }], { scoutGoto: async (b, c, t) => { goals.push(t); return { ok: true }; }, failSlot: 1, macroFails: 0, exposed: false, now });
  assert.ok(r3.ok === true && goals[0]?.x === 2.5, "QA-2c rock-wall target reached");
  assert.ok(logs.length === 3 && logs[2] === "[nether-route] macroStall fails=0 exposed=0 action=rock-wall-fallback", "QA-2c rock-wall fallback log");
}

let liveAltPromise;
const liveAlt = () => liveAltPromise ||= (async () => {
  const code = readSrc("stages/nether/travel.js").replace("function scoutBfsAlt(", "export function scoutBfsAlt(");
  return (await import(linked("stages/nether/travel.js", code))).scoutBfsAlt;
})();
async function q3a(alt) {
  alt = alt || await liveAlt();
  const me = { x: 0.5, y: 49, z: 0.5 };
  const botHigh = { blockAt(p) { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; return blk(q.y <= 47 ? "netherrack" : "air", q); }, findBlocks: () => [] };
  const H = { x: 8, y: 48, z: 0 };
  assert.equal(escape.lowDescentForbidden(botHigh, me, H), false, "QA-3a y=48 cell allowed from y=49");
  assert.deepEqual(alt([H], botHigh, me, 0, false, null, false), { x: 8.5, y: 48, z: 0.5 }, "QA-3a high cell picked");
  const botLow = { blockAt(p) { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; const surf = q.x <= 4 ? 48 : 43; return blk(q.y <= surf ? "netherrack" : "air", q); }, findBlocks: () => [] };
  const L = { x: 10, y: 44, z: 0 };
  assert.equal(escape.lowDescentForbidden(botLow, me, L), true, "QA-3a y=44 descent forbidden from y=49");
  assert.equal(alt([L], botLow, me, 0, false, null, false), null, "QA-3a low-descent cell filtered by scoutBfsAlt");
  assert.equal(escape.lowDescentForbidden(botLow, { x: 0.5, y: 45, z: 0.5 }, L), false, "QA-3a below y=46 not restricted");
  const botGold = { blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    if (q.x === 11 && q.y === 44 && q.z === 0) return blk("nether_gold_ore", q);
    const surf = q.x <= 4 ? 48 : 43; return blk(q.y <= surf ? "netherrack" : "air", q);
  }, findBlocks: () => [{ x: 11, y: 44, z: 0 }] };
  assert.equal(escape.lowDescentForbidden(botGold, me, L), false, "QA-3a live gold within 4.2m allows low cell");
  assert.deepEqual(alt([L], botGold, me, 0, false, null, false), { x: 10.5, y: 44, z: 0.5 }, "QA-3a gold-adjacent low cell allowed");
  const botFar = { blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    if (q.x === 15 && q.y === 44 && q.z === 0) return blk("nether_gold_ore", q);
    const surf = q.x <= 4 ? 48 : 43; return blk(q.y <= surf ? "netherrack" : "air", q);
  }, findBlocks: () => [{ x: 15, y: 44, z: 0 }] };
  assert.equal(escape.lowDescentForbidden(botFar, me, L), true, "QA-3a gold beyond 4.2m does not allow low cell");
  const botSpire = { blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    let name = q.y >= 48 ? "air" : "netherrack";
    if (q.y === 47 && ((q.x === 11 && q.z === 0) || (q.x === 10 && (q.z === -1 || q.z === 1)))) name = "lava";
    return blk(name, q);
  }, findBlocks: () => [] };
  const S = { x: 10, y: 48, z: 0 };
  assert.equal(escape.isSpireCell(botSpire, { x: 10.5, y: 48, z: 0.5 }), true, "QA-3a lava-edge cell is spire");
  assert.equal(escape.isSpireCell(botSpire, { x: 8.5, y: 48, z: 0.5 }), false, "QA-3a dry rock cell not spire");
  assert.deepEqual(alt([H, S], botSpire, me, 0, false, null, false), { x: 8.5, y: 48, z: 0.5 }, "QA-3a spire cell filtered by scoutBfsAlt");
  const botWall = { blockAt(p) {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
    return blk(q.y <= 47 || (q.y === 48 && !(q.x === 8 && q.z === 0)) ? "netherrack" : "air", q);
  }, findBlocks: () => [] };
  assert.equal(escape.isSpireCell(botWall, { x: 8.5, y: 48, z: 0.5 }), false, "QA-3a tight rock tunnel with <=2 dry neighbours not spire");
}
async function q3b() {
  const me = { x: 10.5, y: 60, z: 10.5 }, goals = [], bot = flatBot(me, { solidFloorY: 59, goalsLog: goals }), now = Date.now();
  const trail = { x: 10.5, y: 60, z: 22.5, at: now - 5000 }, logs = [];
  const course = { slot: 0, ring: 0, goldScoutTimeouts: 0,
    shelfProgress: { x: me.x, y: me.y, z: me.z, at: now - 1000, steps: 1, lastGold: 0 },
    macroStall: { ax: me.x, ay: me.y, az: me.z, fails: 4, at: now, lastProgressAt: now, carves: 0, kind: "cluster" },
    safeSolidTrail: [trail], scoutBearingBans: {}, bannedTunnelDirs: {} };
  const ctx = { state: { _plannerGoldScout: course }, gotoBudget: { count: 0, max: 2 }, log: (...a) => logs.push(a.join(" ")) };
  const res = await scoutStep(bot, ctx, { key: "_plannerGoldScout", label: "gold", radius: 18, timeoutMs: 1500 });
  assert.equal(res?.status, "acted", "QA-3b rock-wall fallback acted");
  assert.match(String(res?.message), /rock-wall fallback/, "QA-3b fallback message");
  assert.ok(ctx.gotoBudget.count <= 2 && goals.length === 1, "QA-3b goto budget <=2 and one goto");
  const g = goals[0], blkBelow = bot.blockAt(new Vec3(g.x, g.y - 1, g.z));
  assert.equal(blkBelow.name, "netherrack", "QA-3b fallback goal dry solid floor");
  assert.ok(Math.hypot(g.x - trail.x, g.z - trail.z) < Math.hypot(me.x - trail.x, me.z - trail.z), "QA-3b fallback moves toward safeSolidTrail cell");
  const banned = Object.keys(course.scoutBearingBans || {}).map(Number);
  assert.ok(banned.length === 1 && course.scoutBearingBans[banned[0]] > Date.now() && course.bearing !== banned[0], "QA-3b failed slot banned and bearing rotated");
  assert.equal(course.macroStall.kind, "rock-wall-fallback", "QA-3b macroStall counts fallback");
  assert.ok(logs.some(l => /^\[nether-route\] macroStall fails=4 exposed=0 action=rock-wall-fallback$/.test(l)), "QA-3b fallback logged");
  const goals2 = [], bot2 = flatBot(me, { solidFloorY: 59, goalsLog: goals2 }), now2 = Date.now();
  const c2 = { slot: 0, ring: 0, goldScoutTimeouts: 0,
    shelfProgress: { x: me.x, y: me.y, z: me.z, at: now2 - 1000, steps: 1, lastGold: 0 },
    macroStall: { ax: me.x, ay: me.y, az: me.z, fails: 4, at: now2, lastProgressAt: now2, carves: 0, kind: "cluster" },
    scoutBearingBans: {}, bannedTunnelDirs: {} };
  const ctx2 = { state: { _plannerGoldScout: c2 }, gotoBudget: { count: 0, max: 2 }, log: () => {} };
  const res2 = await scoutStep(bot2, ctx2, { key: "_plannerGoldScout", label: "gold", radius: 18, timeoutMs: 1500 });
  assert.equal(res2?.status, "acted", "QA-3b interior fallback acted");
  assert.ok(ctx2.gotoBudget.count <= 2 && goals2.length === 1 && bot2.blockAt(new Vec3(goals2[0].x, goals2[0].y - 1, goals2[0].z)).name === "netherrack", "QA-3b interior fallback safe target");
  const banned2 = Object.keys(c2.scoutBearingBans || {}).map(Number);
  assert.ok(banned2.length === 1 && c2.bearing !== banned2[0], "QA-3b interior fallback rotates bearing");
}
async function q3c(pick = gold.pickTunnelGoldTarget) {
  const now = 1_700_000_000_000, V1 = { x: 0, y: 60, z: 30 }, V3 = { x: 0, y: 60, z: 27 };
  const airOpen = { "1,60,30": "air", "0,61,30": "air", "1,60,27": "air", "0,61,27": "air" };
  const c0 = {};
  const r0 = pick(goldBot([V1], airOpen), { state: {} }, now, c0);
  assert.ok(r0 && r0.x === 0 && r0.z === 30, "QA-3c open belt vein picked");
  assert.ok(c0.committedGoldTarget && c0.committedGoldTarget.at === now && c0.committedGoldTarget.z === 30, "QA-3c committedGoldTarget recorded");
  const r2 = pick(goldBot([V1, V3], airOpen), { state: {} }, now + 5000, c0);
  assert.ok(r2 && r2.z === 30 && c0.committedGoldTarget.at === now, "QA-3c committed target retained over route cooldown window");
  const r3 = pick(goldBot([V1, V3], airOpen), { state: {} }, now + 120_001, c0);
  assert.ok(r3 && r3.z === 27 && c0.committedGoldTarget.at === now + 120_001, "QA-3c committed TTL 120s expires and re-picks");
  const cBan = { committedGoldTarget: { ...V1, at: now, bestDist: 20, stalls: 0 }, goldTunnelBans: { "0,60,30": now + 1000 } };
  const rBan = pick(goldBot([V1, V3], airOpen), { state: {} }, now, cBan);
  assert.ok(rBan && rBan.z === 27, "QA-3c goldTunnelBans cooldown drops committed target");
  const rOpen = pick(goldBot([{ x: 20, y: 60, z: 0 }, V1], airOpen), { state: {} }, now, {});
  assert.ok(rOpen && rOpen.z === 30, "QA-3c open faces +26 beats closer closed ore");
  assert.equal(pick(goldBot([{ x: 0, y: 43, z: 10 }]), { state: {} }, now, {}), null, "QA-3c ore.y<44 excluded");
  assert.equal(pick(goldBot([{ x: 20, y: 60, z: 5 }]), { state: {} }, now, { macroEscapeOrigin: { x: 20, y: 60, z: 0.5 } }), null, "QA-3c behind macroEscapeOrigin excluded");
  assert.equal(pick(goldBot([{ x: -20, y: 60, z: 5 }]), { state: {} }, now, { portalPos: { x: -20, y: 60, z: 0.5 } }), null, "QA-3c behind portalPos excluded");
  assert.equal(pick(goldBot([{ x: 37, y: 60, z: 0 }]), { state: {} }, now, {}), null, "QA-3c d>36 excluded");
  const r35 = pick(goldBot([{ x: 35, y: 60, z: 0 }]), { state: {} }, now, {});
  assert.ok(r35 && r35.x === 35, "QA-3c d<=36 allowed");
  const rBelt = pick(goldBot([{ x: 0, y: 80, z: 4 }, V1], airOpen), { state: {} }, now, {});
  assert.ok(rBelt && rBelt.y === 60, "QA-3c belt 44..72 preferred over >=78");
  const steerMe = { x: 0.5, y: 60, z: 0.5 }, steerGoals = [], steerBot = flatBot(steerMe, { solidFloorY: 59, goalsLog: steerGoals });
  const steerNow = Date.now();
  const steerCourse = { slot: 0, ring: 0, bearing: 4, goldScoutTimeouts: 0,
    shelfProgress: { x: steerMe.x, y: steerMe.y, z: steerMe.z, at: steerNow - 1000, steps: 1, lastGold: 0 },
    committedGoldTarget: { x: steerMe.x + 18, y: steerMe.y, z: steerMe.z, at: steerNow, bestDist: 18, stalls: 0 },
    scoutBearingBans: {}, bannedTunnelDirs: {} };
  const steerRes = await scoutStep(steerBot, { state: { _plannerGoldScout: steerCourse }, gotoBudget: { count: 0, max: 2 }, log: () => {} }, { key: "_plannerGoldScout", label: "gold", radius: 18, timeoutMs: 1500, forcedRelocate: true });
  assert.equal(steerRes?.status, "acted", "QA-3c committed steering acted through forced relocation");
  const sg = steerGoals[0];
  assert.ok(sg && escape.bearingSlot(sg.x - steerMe.x, sg.z - steerMe.z) === 0, "QA-3c committed target steers scouting bearing");
  const botF = { blockAt(p) { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }; return blk(q.y <= 59 ? "netherrack" : "air", q); } };
  const fme = { x: 0.5, y: 60, z: 0.5 };
  const mkCand = (dx, abyss = 0) => ({ anchor: { x: 0, y: 60, z: 0 }, dx, dz: 0, dy: 0, nx: dx, ny: 60, nz: 0, bfsDist: 1, abyssExposure: abyss, solidMass: 0 });
  const tgt = { x: 10, y: 60, z: 0.5 }, oppDir = { tunnelDir: { dx: -1, dz: 0, dy: 0 } };
  const chosenGold = tunnel.chooseTunnelVector(botF, fme, [], oppDir, now, null, [mkCand(1), mkCand(-1)], tgt);
  const chosenNone = tunnel.chooseTunnelVector(botF, fme, [], oppDir, now, null, [mkCand(1), mkCand(-1)], null);
  assert.ok(chosenGold?.dx === 1, "QA-3c committed gold overrides opposite tunnelDir");
  assert.ok(chosenNone?.dx === -1, "QA-3c persist dir holds without gold target");
  const chosenAbyss = tunnel.chooseTunnelVector(botF, fme, [], {}, now, null, [mkCand(1, 1), mkCand(-1, 0)], tgt);
  assert.ok(chosenAbyss?.dx === -1 && chosenAbyss.abyssExposure === 0, "QA-3c cliff abyss guard beats committed gold");
  const cT = { committedGoldTarget: { x: 10, y: 60, z: 0, at: now, bestDist: 20, stalls: 0 } }, key = "10,60,0";
  assert.equal(escape.trackCommittedProgress(cT, key, 20, now), false, "QA-3c stall 1");
  assert.equal(escape.trackCommittedProgress(cT, key, 20, now + 1000), false, "QA-3c stall 2");
  assert.equal(escape.trackCommittedProgress(cT, key, 20, now + 2000), false, "QA-3c stall 3");
  assert.equal(escape.trackCommittedProgress(cT, key, 20, now + 3000), true, "QA-3c 4th stall bans target");
  assert.ok(cT.committedGoldTarget === null && cT.goldTunnelBans[key] === now + 3000 + 180_000, "QA-3c goldTunnelBans 180s and committed cleared");
  const cT2 = { committedGoldTarget: { x: 10, y: 60, z: 0, at: now, bestDist: 20, stalls: 3 } };
  assert.ok(escape.trackCommittedProgress(cT2, key, 17, now + 3000) === false && cT2.committedGoldTarget.stalls === 0 && cT2.committedGoldTarget.bestDist === 17, "QA-3c 2m progress resets stalls");
}

async function q4() {
  await q1a();
  const mutA = await import(linkMut("stages/nether/gold-route.js", [["const anchor = course.shelfProgress || {}, failed = zeroMove || !result?.ok;", "const anchor = course.shelfProgress || {}, failed = zeroMove || (!result?.ok && /pathfinder[ _-]*timeout|no[ _-]*path/i.test(`${result?.message} ${result?.reason}`));"]]));
  await assert.rejects(q1b(mutA), err => /QA-1b/.test(err.message), "QA-4a message-filter mutant fails QA-1b");
  const mutBanUrl = linkMut("stages/nether/gold-route.js", [["export function banScoutBearing(course, slot, now, ttlMs = 90_000) {", "export function banScoutBearing(course, slot, now, ttlMs = 90_000) { return;"]]);
  const mutTravelA = await import(linkMut("stages/nether/travel.js", [], { "./gold-route.js": mutBanUrl }));
  await assert.rejects(q1a(mutTravelA.scoutStep), err => /QA-1a/.test(err.message), "QA-4a no-ban mutant fails QA-1a");
  q2a();
  const mutRec = await import(linkMut("stages/nether/tunnel-recovery.js", [['(Math.hypot(x - m.ax, y - m.ay, z - m.az) >= 18 && !(course.visitedSectors && typeof course.visitedSectors === "object" && Number(course.visitedSectors[`${Math.floor(x / 8)}_${Math.floor(z / 8)}`]) > 0))', "Math.hypot(x - m.ax, y - m.ay, z - m.az) >= 18"]]));
  assert.throws(() => q2a(mutRec), err => /QA-2a/.test(err.message), "QA-4b blind-reset mutant fails QA-2a");
  await q2c();
  const mutEscLog = await import(linkMut("stages/nether/cavern-escape.js", [["export function routeLog(ctx, course, fails, exposed, action, now = Date.now()) {", "export function routeLog(ctx, course, fails, exposed, action, now = Date.now()) { return false;"]]));
  await assert.rejects(q2c(mutEscLog), err => /QA-2c/.test(err.message), "QA-4b no-log mutant fails QA-2c");
  await q3a(); await q3b(); await q3c();
  const mutTravelC = await import(linkMut("stages/nether/travel.js", [
    ["function scoutBfsAlt(", "export function scoutBfsAlt("],
    ["if (lowDescentForbidden(bot, me, c) || isSpireCell(bot, { x: cx, y: c.y, z: cz }, cavernAware)) continue;", ""],
  ]));
  await assert.rejects(q3a(mutTravelC.scoutBfsAlt), err => /QA-3a/.test(err.message), "QA-4c no-descent/spire-filter mutant fails QA-3a");
  const mutEscUrl = linked("stages/nether/cavern-escape.js", readSrc("stages/nether/cavern-escape.js").replace("export function committedPick(bot, me, course, now, picked, scores, keyOf) {", "export function committedPick(bot, me, course, now, picked, scores, keyOf) { return picked;"));
  const mutGoldC = await import(linkMut("stages/nether/gold-route.js", [], { "./cavern-escape.js": mutEscUrl }));
  await assert.rejects(q3c(mutGoldC.pickTunnelGoldTarget), err => /QA-3c/.test(err.message), "QA-4c no-commitment mutant fails QA-3c");
}

async function audit() {
  for (const [a, b] of [[BASE, TIP], [FROZEN, TIP]]) git("merge-base", "--is-ancestor", a, b);
  const stat = git("diff", "--numstat", BASE, TIP, "--", "agent/src/");
  const rows = stat.trimEnd().split("\n").map(r => r.split("\t"));
  const want = ["cavern-escape.js", "gold-route.js", "travel.js", "tunnel-recovery.js"].map(f => "agent/src/stages/nether/" + f).sort();
  assert.deepEqual(rows.map(r => r[2]).sort(), want, "QA-5 exactly four changed src files");
  const by = Object.fromEntries(rows.map(r => [r[2], [+r[0], +r[1]]]));
  for (const [f, max] of [["agent/src/stages/nether/cavern-escape.js", 200], ["agent/src/stages/nether/tunnel-recovery.js", 240], ["agent/src/stages/nether/gold-route.js", 220]]) {
    const pinned = lines(git("show", TIP + ":" + f));
    assert.ok(pinned <= max, `QA-5 ${f} <= ${max} lines (${pinned})`);
    assert.equal(lines(readFileSync(ROOT + f, "utf8")), pinned, `QA-5 ${f} live matches pin`);
  }
  assert.ok(by["agent/src/stages/nether/travel.js"][0] - by["agent/src/stages/nether/travel.js"][1] <= 45, "QA-5 travel net <= +45");
  const te = "agent/src/stages/nether/tunnel-escape.js";
  assert.equal(lines(git("show", TIP + ":" + te)), 319, "QA-5 tunnel-escape 319 exact");
  assert.equal(lines(readFileSync(ROOT + te, "utf8")), 319, "QA-5 tunnel-escape live 319");
  assert.equal(lines(git("show", TIP + ":agent/src/stages/nether/nether-survival.js")), 348, "QA-5 nether-survival 348");
  const frozen = ["progression.js", "selftest.js", "insurance.js"].map(f => "agent/src/" + f);
  assert.equal(git("diff", BASE, TIP, "--", ...frozen), "", "QA-5 frozen cores vs BASE");
  assert.equal(git("diff", FROZEN, TIP, "--", ...frozen), "", "QA-5 frozen cores vs FROZEN");
  const untouched = ["agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/nether-survival.js", "agent/src/stages/nether/expedition.js", "agent/src/combat-reflex.js", "agent/src/combat", "agent/src/planner/goal-planner.js", "agent/src/core", "agent/src/actions.js", "agent/src/portal.js", "agent/src/portal", "agent/src/stages/overworld", "agent/test"];
  assert.equal(git("diff", BASE, TIP, "--", ...untouched), "", "QA-5 untouched scopes diff empty");
  const { CombatReflex: Pinned } = await import(linked("combat-reflex.js", git("show", BASE + ":agent/src/combat-reflex.js")));
  const pinnedApi = Object.getOwnPropertyNames(Pinned.prototype), liveApi = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(pinnedApi.length, 165, "QA-5 pinned CombatReflex 165");
  assert.deepEqual(liveApi, pinnedApi, "QA-5 CombatReflex 165/165 same order");
  assert.deepEqual(graphCycles(TIP, "agent/src/stages/nether"), [], "QA-5 nether static DAG cycles");
  for (const f of ["cavern-escape.js", "tunnel-recovery.js", "gold-route.js"]) {
    const code = git("show", TIP + ":agent/src/stages/nether/" + f);
    for (const spec of relEdges(code)) assert.ok(!["travel.js", "expedition.js", "tunnel-escape.js", "nether-survival.js", "equipment.js"].includes(spec.split("/").pop()), `QA-5 forbidden import ${f} -> ${spec}`);
  }
  const added = git("diff", "-U0", BASE, TIP, "--", "agent/src/").split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  for (const triple of ["29,41,12", "23,42,1", "23,47,-4", "11,47,-17", "13,46,-18", "48,47,-10", "38,49,0"]) assert.ok(!added.includes(triple), "QA-5 seed coordinate " + triple);
  assert.doesNotMatch(added, /-?\b\d+\s*,\s*(?:y\s*:\s*)?\d{2,3}\s*,\s*(?:z\s*:\s*)?-?\d+\b/, "QA-5 coordinate triple");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500, "QA-5 test lines <= 500");
  assert.equal(self, self.trimEnd() + "\n", "QA-5 clean EOF");
  assert.doesNotMatch(self, /[ \t]+$/m, "QA-5 trailing spaces");
  assert.doesNotMatch(self, new RegExp(["\\bHE[A]D\\b", "server/" + "speedrun1", "setTime" + "out\\s*\\("].join("|")), "QA-5 forbidden literal");
  const diffs = [...self.matchAll(/git\("diff", ([^\n]*)\)/g)];
  assert.ok(diffs.length === 5, "QA-5 pinned diff call count");
  for (const [, args] of diffs) assert.match(args, /^(?:(?:"--numstat"|"-U0"), )?(?:BASE|FROZEN), TIP, "--"/, "QA-5 floating diff " + args);
  assert.equal(process.listeners("warning").filter(fn => fn === onWarn).length, 1, "QA-5 warning listener");
  const describeAt = self.indexOf('describe("m2s-10-qa isolated adversarial QA"');
  const beforeAt = self.indexOf('before(() => process.on("warning", onWarn));');
  const afterAt = self.indexOf('process.off("warning", onWarn);');
  assert.ok(describeAt > 0 && beforeAt > describeAt && afterAt > beforeAt, "QA-5 describe-scoped warning listener");
}

const warnings = [], onWarn = w => warnings.push(w.message);
describe("m2s-10-qa isolated adversarial QA", () => {
  before(() => process.on("warning", onWarn));
  after(async () => { await new Promise(resolve => setImmediate(resolve)); process.off("warning", onWarn); assert.deepEqual(warnings, []); });
  it("[QA-1] bearing rotation/ban and all failure kinds feed macroStall", async () => { await q1a(); await q1b(); });
  it("[QA-2] visited-sector anti-loop, anti-overcarve penalty and throttled route logs", async () => { q2a(); q2b(); await q2c(); });
  it("[QA-3] low-descent/spire filter, rock-wall fallback and 36m committed gold", async () => { await q3a(); await q3b(); await q3c(); });
  it("[QA-4] three independent live baseline-pass / in-memory-mutant-fail branches", q4);
  it("[QA-5] pinned audit, frozen cores, 165 API, nether DAG, seeds and hygiene", audit);
});
