import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as recovery from "../src/stages/nether/tunnel-recovery.js";
import * as gold from "../src/stages/nether/gold-route.js";
import * as escape from "../src/stages/nether/tunnel-escape.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { CombatReflex } from "../src/combat-reflex.js";

const netherUrl = name => new URL("../src/stages/nether/" + name, import.meta.url);
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const lines = s => s.split("\n").length - Number(s.endsWith("\n"));
const blockOf = (name, position) => ({
  name, position,
  boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|nether_portal|water|flowing_water)$/.test(name) ? "empty" : "block",
});

function scoringBot(me, name = () => "netherrack") {
  return {
    entity: { position: me }, game: { dimension: "minecraft:the_nether" }, inventory: { items: () => [] }, entities: {}, heldItem: null,
    pathfinder: { movements: { canDig: true } },
    blockAt: p => { const pos = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, n = name(pos); return n === null ? null : blockOf(n, pos); },
  };
}

function world({ me = { x: 0.5, y: 64, z: 0.5 }, terrain = () => "netherrack", pick = true }) {
  const edits = new Map(), digs = [], tool = pick ? { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 7, slot: 0 } : null;
  const bot = {
    game: { dimension: "the_nether" }, entity: { position: { ...me } }, inventory: { items: () => (tool ? [tool] : []) }, heldItem: tool, entities: {},
    pathfinder: { movements: { canDig: true } },
    blockAt(p) { const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }, key = `${q.x},${q.y},${q.z}`; return blockOf(edits.has(key) ? edits.get(key) : terrain(q), q); },
    async equip(item) { this.heldItem = item; },
    async dig(b) {
      const p = b.position;
      digs.push({ x: p.x, y: p.y, z: p.z, tool: this.heldItem?.name, lock: this._toolLock });
      if (this.heldItem && Number.isFinite(this.heldItem.durabilityUsed)) this.heldItem.durabilityUsed++;
      edits.set(`${p.x},${p.y},${p.z}`, "air");
    },
  };
  return { bot, digs, put: (x, y, z, name) => edits.set(`${x},${y},${z}`, name) };
}

function cands(y, { dirs = [[1, 0]], dys = [1, 0, -1], abyss = 0, mass = 9, x = 0, z = 0 } = {}) {
  const out = [];
  for (const [dx, dz] of dirs) for (const dy of dys) out.push({ anchor: { x, y, z }, dx, dz, dy, nx: x + dx, ny: y + dy, nz: z + dz, abyssExposure: abyss, solidMass: mass, bfsDist: 0 });
  return out;
}

function ceilingCheck(api) {
  const now = Date.now();
  for (const y of [68, 74]) {
    const me = { x: 0.5, y, z: 0.5 }, bot = scoringBot(me);
    const chosen = api.chooseTunnelVector(bot, me, [], { tunnelDir: { dx: 1, dz: 0, dy: 1 } }, now, null, cands(y), { x: 10.7, y: 85, z: 0.5 });
    assert.ok(chosen && chosen.dy !== 1 && chosen.abyssExposure === 0, `QA-1a ceiling y=${y}`);
  }
  { const y = 74, me = { x: 0.5, y, z: 0.5 }, bot = scoringBot(me);
    const chosen = api.chooseTunnelVector(bot, me, [], { tunnelDir: { dx: 1, dz: 0, dy: 1 } }, now, null, cands(y), { x: 11, y: 77, z: 0 });
    assert.ok(chosen && chosen.dy !== 1, "QA-1a ceiling 10m band y=74"); }
  { const y = 74, me = { x: 0.5, y, z: 0.5 }, bot = scoringBot(me);
    const chosen = api.chooseTunnelVector(bot, me, [], { tunnelDir: { dx: 1, dz: 0, dy: 1 } }, now, null, cands(y), { x: 8, y: 77, z: 0 });
    assert.equal(chosen?.dy, 1, "QA-1a close gold exception");
    assert.equal(chosen?.abyssExposure, 0, "QA-1a close gold safe"); }
}

function descentCheck(api) {
  const now = Date.now();
  { const y = 75, me = { x: 0.5, y, z: 0.5 }, bot = scoringBot(me);
    const chosen = api.chooseTunnelVector(bot, me, [], {}, now, null, cands(y), null);
    assert.equal(chosen?.dy, -1, "QA-1b high descent y=75");
    assert.equal(chosen?.abyssExposure, 0, "QA-1b high descent safe"); }
  { const y = 66, me = { x: 0.5, y, z: 0.5 }, bot = scoringBot(me);
    const chosen = api.chooseTunnelVector(bot, me, [], {}, now, null, cands(y), { x: 8, y: 58, z: 0 });
    assert.equal(chosen?.dy, -1, "QA-1b gold descent y=66");
    assert.equal(chosen?.abyssExposure, 0, "QA-1b gold descent safe"); }
  { const y = 46;
    const w = world({ me: { x: 0.5, y, z: 0.5 }, terrain: q => q.x === 0 && q.z === 0 && (q.y === y || q.y === y + 1) ? "air" : "basalt" });
    const front = api.findTunnelFrontier(w.bot, w.bot.entity.position, [{ x: 0, y, z: 0, bfsDist: 0 }], { course: {} });
    assert.ok(front.length > 0 && front.every(c => c.dy >= 0), "QA-1b low belt no descent"); }
  { const y = 66;
    const terrain = q => {
      if (q.y >= y + 2) return "basalt";
      if (q.y === y || q.y === y + 1) return q.x === 0 && q.z === 0 ? "air" : (Math.abs(q.x) <= 1 && Math.abs(q.z) <= 1 ? "basalt" : "air");
      if (q.y === y - 1) return Math.abs(q.x) <= 1 && Math.abs(q.z) <= 1 ? "basalt" : "air";
      if (q.y === y - 2) return Math.abs(q.x) <= 1 && Math.abs(q.z) <= 1 ? "basalt" : "lava";
      return "lava";
    };
    const w = world({ me: { x: 0.5, y, z: 0.5 }, terrain });
    const front = api.findTunnelFrontier(w.bot, w.bot.entity.position, [{ x: 0, y, z: 0, bfsDist: 0 }], { course: {} });
    const probe = { anchor: { x: 0, y, z: 0 }, dx: 1, dz: 0, dy: -1, nx: 1, ny: y - 1, nz: 0 };
    assert.ok(recovery.abyssExposure(w.bot, probe).abyssExposure > 0, "QA-1b abyss probe");
    assert.ok(front.length > 0 && front.every(c => c.dy >= 0), "QA-1b abyss no descent"); }
}

function beltCheck(api = gold) {
  const me = { x: 0.5, y: 70, z: 0.5 }, bot = scoringBot(me), ctx = { state: {} }, now = Date.now();
  const belt = { x: 20, y: 56, z: 0 }, ceiling = { x: 15, y: 82, z: 0 };
  bot.findBlocks = () => [belt, ceiling];
  assert.deepEqual(api.pickTunnelGoldTarget(bot, ctx, now, {}), belt, "QA-1c belt priority");
  bot.findBlocks = () => [{ x: 10, y: 75, z: 0 }, { x: 9, y: 82, z: 0 }];
  assert.equal(api.pickTunnelGoldTarget(bot, ctx, now, {})?.y, 75, "QA-1c ceiling penalty");
  bot.findBlocks = () => [{ x: 4, y: 43, z: 0 }];
  assert.equal(api.pickTunnelGoldTarget(bot, ctx, now, {}), null, "QA-1c low reject");
}

function maskWorld(ores, valueFor, bfsCells = []) {
  const me = { x: 0.5, y: 55, z: 0.5 }, calls = [], state = { memory: {} };
  const bot = {
    entity: { position: me },
    blockAt(p) {
      const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
      const known = ores.find(o => o.x === q.x && o.y === q.y && o.z === q.z), name = valueFor(q, known);
      return name === null ? null : typeof name === "object" ? name : blockOf(name, q);
    },
    findBlocks(opts) { calls.push(opts); return ores; },
  };
  return { bot, ctx: { state }, state, calls, bfsFn: () => ({ cells: bfsCells }) };
}

function maskCheck(api = gold) {
  const start = Date.now(), far = { x: 25, y: 30, z: 0 }, w = maskWorld([far], () => "nether_gold_ore");
  api.syncGoldReachabilityBans(w.bot, w.ctx, w.bfsFn);
  const end = Date.now(), until = w.state._oreFailBan?.["25,30,0"];
  assert.equal(w.calls.length, 1, "QA-2a findBlocks called");
  assert.ok(w.calls[0] && w.calls[0].maxDistance >= 40 && w.calls[0].count >= 128, "QA-2a findBlocks radius");
  assert.ok(until >= start + 300_000 && until <= end + 300_000, "QA-2a far mask ttl");
  assert.equal(w.state.memory.unreachableIronOres?.["25,30,0"], until, "QA-2a far mask memory");
  assert.equal(w.state._goldRouteMaskedKeys?.["25,30,0"], true, "QA-2a far mask key");
  for (const name of ["air", "basalt", null]) {
    const p = { x: 2, y: 55, z: 0 }, wp = maskWorld([p], () => name, [{ x: 2, y: 55, z: 0 }]);
    api.syncGoldReachabilityBans(wp.bot, wp.ctx, wp.bfsFn);
    const u = wp.state._oreFailBan?.["2,55,0"];
    assert.ok(u > Date.now(), `QA-2a phantom ${name} ban`);
    assert.equal(wp.state.memory.unreachableIronOres?.["2,55,0"], u, `QA-2a phantom ${name} memory`);
    assert.equal(wp.state._goldRouteMaskedKeys?.["2,55,0"], true, `QA-2a phantom ${name} key`);
  }
  const R = { x: 2, y: 55, z: 0 }, D = { x: 4, y: 55, z: 0 }, foreign = Date.now() + 501_000;
  let live = false;
  const wl = maskWorld([R, D], (q, known) => (known === D || live ? "nether_gold_ore" : "air"), [{ x: 2, y: 55, z: 0 }]);
  wl.state._oreFailBan = { "4,55,0": foreign }; wl.state.memory.unreachableIronOres = { "4,55,0": foreign };
  api.syncGoldReachabilityBans(wl.bot, wl.ctx, wl.bfsFn);
  assert.equal(wl.state._goldRouteMaskedKeys?.["2,55,0"], true, "QA-2a live setup masked");
  assert.equal(wl.state._oreFailBan?.["4,55,0"], foreign, "QA-2a foreign kept");
  assert.equal(wl.state._goldRouteMaskedKeys?.["4,55,0"], undefined, "QA-2a foreign mask absent");
  live = true;
  api.syncGoldReachabilityBans(wl.bot, wl.ctx, wl.bfsFn);
  assert.equal(wl.state._oreFailBan?.["2,55,0"], undefined, "QA-2a live unmasked map");
  assert.equal(wl.state.memory.unreachableIronOres?.["2,55,0"], undefined, "QA-2a live unmasked memory");
  assert.equal(wl.state._goldRouteMaskedKeys?.["2,55,0"], undefined, "QA-2a live unmasked key");
  assert.equal(wl.state._oreFailBan?.["4,55,0"], foreign, "QA-2a foreign dig-fail kept");
  assert.equal(wl.state.memory.unreachableIronOres?.["4,55,0"], foreign, "QA-2a foreign memory kept");
}

function captureCheck(api = escape) {
  const y = 55, now = Date.now(), me = { x: 0.5, y, z: 0.5 }, goldPos = { x: 6.8, y: 56, z: 0.5 };
  const bot = scoringBot(me, q => (q.x === 6 && q.y === 56 && q.z === 0 ? "nether_gold_ore" : "netherrack"));
  bot.findBlocks = () => [goldPos];
  const front = [...cands(y, { dirs: [[0, -1]], dys: [0] }), ...cands(y, { dirs: [[1, 0]], dys: [0] })];
  const chosen = api.chooseTunnelVector(bot, me, [], { tunnelDir: { dx: 0, dz: -1, dy: 0 } }, now, null, front);
  assert.ok(chosen && chosen.dx === 1 && chosen.dz === 0, "QA-2b close vein turns to gold");
  assert.equal(chosen.abyssExposure, 0, "QA-2b close vein safe");
}

async function safetyCheck() {
  const y = 48;
  const w = world({ me: { x: 0.5, y, z: 0.5 }, terrain: q => q.x >= 2 ? (q.y <= y - 11 ? "lava" : "air") : (q.x === 0 && q.z !== 0 ? "obsidian" : "basalt") });
  w.put(0, y, 0, "air"); w.put(0, y + 1, 0, "air");
  const cells = [{ x: 0, y, z: 0, bfsDist: 0 }], goldTarget = { x: 6.8, y: 49, z: 0.5 }, course = { tunnelDir: { dx: 1, dz: 0, dy: 0 } };
  const frontier = escape.findTunnelFrontier(w.bot, w.bot.entity.position, cells, { course });
  const chosen = escape.chooseTunnelVector(w.bot, w.bot.entity.position, cells, course, Date.now(), null, frontier, goldTarget);
  assert.ok(chosen && chosen.abyssExposure === 0 && chosen.dx !== 1, "QA-2c lava rim beats close gold");
  const res = await escape.tunnelEscapeStep(w.bot, { gotoBudget: { count: 0, max: 2 } }, {
    course, me: w.bot.entity.position, bfs: { cells, exhausted: true }, forcedRelocate: true, goldTarget, scoutGoto: async () => ({ ok: true }),
  });
  assert.equal(res?.reason, "tunnel-escape", "QA-2c lava rim escapes");
  assert.ok(w.digs.length >= 1 && w.digs.every(d => d.x <= 0), "QA-2c zero digs into abyss");
}

function antiReturnCheck(api = gold) {
  const me = { x: 0.5, y: 55, z: 0.5 }, toward = { x: 8.5, y: 55, z: 0.5 }, away = { x: -7.5, y: 55, z: 0.5 };
  for (const anchor of ["macroEscapeOrigin", "portalPos"]) {
    const bot = scoringBot(me), ctx = { state: {} }, now = Date.now();
    bot.findBlocks = () => [toward];
    assert.equal(api.pickTunnelGoldTarget(bot, ctx, now, { [anchor]: { x: 12.5, y: 55, z: 0.5 } }), null, `QA-2c anti-return ${anchor}`);
    assert.deepEqual(api.pickTunnelGoldTarget(bot, ctx, now, { [anchor]: { x: 12, y: 55, z: 0.5 } }), toward, `QA-2c anti-return threshold ${anchor}`);
    bot.findBlocks = () => [away];
    assert.deepEqual(api.pickTunnelGoldTarget(bot, ctx, now, { [anchor]: { x: 12.5, y: 55, z: 0.5 } }), away, `QA-2c forward allowed ${anchor}`);
  }
}

function corridorWorld({ y, east = 5, west = 4, x0 = 0, z0 = 0, pick = true } = {}) {
  const w = world({ me: { x: x0 + 0.5, y, z: z0 + 0.5 }, terrain: () => "obsidian", pick });
  const cells = [{ x: x0, y, z: z0, bfsDist: 0 }];
  w.put(x0, y, z0, "air"); w.put(x0, y + 1, z0, "air");
  const lane = (sign, length) => {
    for (let i = 1; i <= length; i++) { cells.push({ x: x0 + sign * i, y, z: z0, bfsDist: i }); w.put(x0 + sign * i, y, z0, "air"); w.put(x0 + sign * i, y + 1, z0, "air"); }
    for (let i = length + 1; i <= length + 4; i++) for (let h = 0; h <= 1; h++) w.put(x0 + sign * i, y + h, z0, "basalt");
  };
  if (east) lane(1, east);
  if (west) lane(-1, west);
  return { ...w, cells };
}

async function approachRun({ message = "pathfinder timeout", twice = false } = {}) {
  const y = 61, w = corridorWorld({ y, east: 5, west: 4 });
  const course = { slot: 0, ring: 0, tunnelDir: { dx: 1, dz: 0, dy: 0 }, tunnelActive: true, tunnelOrigin: { x: 0.5, y, z: 0.5 }, stuck: 2 };
  const calls = [], ctx = { gotoBudget: { count: 0, max: 2 }, state: {} };
  const scoutGoto = async (_, context, p, _ms, lock) => {
    calls.push([p, lock === true || lock?.locked === true]); context.gotoBudget.count++;
    if (calls.length === 1 || twice) return { ok: false, message };
    w.bot.entity.position = { ...p }; return { ok: true };
  };
  const before = Date.now();
  const res = await escape.tunnelEscapeStep(w.bot, ctx, { course, me: w.bot.entity.position, bfs: { cells: w.cells, exhausted: true }, scoutGoto });
  return { w, course, ctx, calls, res, before, end: Date.now() };
}

function forceEscalationCheck(api = recovery) {
  const now = Date.now(), c = { tunnelDir: { dx: 0, dz: 1, dy: 0 }, tunnelActive: true }, p = { x: 10, y: 64, z: 10 }, key = (x, y, z) => `${x},${y},${z}|*`;
  let escalated = false;
  for (const dir of [{ dx: 1, dz: 0, dy: 0 }, { dx: 0, dz: 1, dy: 0 }, { dx: -1, dz: 0, dy: 0 }]) { c.tunnelDir = dir; escalated = api.recordClusterFail(c, p, null, dir, now); }
  assert.equal(escalated, true, "QA-3b escalation result");
  const bans = c.tunnelBans || {};
  assert.equal(bans[key(14, 66, 14)], now + 135_000, "QA-3b macro ttl");
  assert.equal(bans[key(15, 64, 10)], undefined, "QA-3b macro x extent");
  assert.equal(bans[key(14, 67, 10)], undefined, "QA-3b macro y extent");
  assert.equal(c.bannedTunnelDirs?.["1,0"], now + 120_000, "QA-3b dir ban 1,0");
  assert.equal(c.bannedTunnelDirs?.["0,1"], now + 120_000, "QA-3b dir ban 0,1");
  assert.equal(c.bannedTunnelDirs?.["-1,0"], now + 120_000, "QA-3b dir ban -1,0");
  assert.equal(c.tunnelDir, null, "QA-3b reset dir");
  assert.equal(c.tunnelActive, false, "QA-3b reset active");
  assert.equal(c.reorientUntil, now + 30_000, "QA-3b reorient");
  assert.deepEqual(c.clusterFails, [], "QA-3b cleared fails");
}

async function mixedEscalation() {
  const y = 64, course = { slot: 0, ring: 0, tunnelDir: { dx: 1, dz: 0, dy: 0 }, tunnelActive: false, stuck: 2 };
  const at = { x: 0.5, y, z: 0.5 }, anchor = { x: 0, y, z: 0 }, frontier = [{ anchor: { x: 4, y, z: 0 } }];
  for (let i = 0; i < 2; i++) recovery.recoverApproach(course, anchor, frontier, at, at, { message: "pathfinder timeout" });
  assert.equal(course.clusterFails?.length, 2, "QA-3b mixed approach events");
  assert.equal(course.bannedTunnelDirs, undefined, "QA-3b mixed no dir ban at 2");
  const w = world({ me: at, terrain: q => Math.abs(q.x) <= 2 && Math.abs(q.z) <= 2 && (q.y === y || q.y === y + 1) ? "air" : "netherrack", pick: false });
  course.tunnelDir = { dx: 1, dz: 0, dy: 0 }; course.tunnelActive = true;
  const ctx = { state: { _plannerScoutCourse: course }, gotoBudget: { count: 2, max: 2 }, log: () => {} }, start = Date.now();
  await scoutStep(w.bot, ctx, { key: "_plannerScoutCourse", label: "target", radius: 18, timeoutMs: 6500, forcedRelocate: true });
  const end = Date.now(), bans = course.tunnelBans || {}, key = (x, yy, z) => `${x},${yy},${z}|*`, dirUntil = course.bannedTunnelDirs?.["1,0"];
  assert.ok(bans[key(4, 66, 4)] >= start + 135_000 && bans[key(4, 66, 4)] <= end + 135_000, "QA-3b mixed macro ttl");
  assert.equal(bans[key(5, 64, 4)], undefined, "QA-3b mixed macro extent");
  assert.ok(dirUntil >= start + 120_000 && dirUntil <= end + 120_000, "QA-3b mixed dir ban ttl");
  assert.equal(course.tunnelDir, null, "QA-3b mixed reset dir");
  assert.equal(course.tunnelActive, false, "QA-3b mixed reset active");
  assert.ok(course.reorientUntil >= start + 30_000 && course.reorientUntil <= end + 30_000, "QA-3b mixed reorient");
  assert.deepEqual(course.clusterFails, [], "QA-3b mixed cleared fails");
  assert.ok(ctx.gotoBudget.count <= 2, "QA-3b mixed budget <= 2");
}

async function nextTickCheck() {
  const y = 61, x0 = 100, z0 = 100, now = Date.now(), w = corridorWorld({ y, east: 5, west: 5, x0, z0 });
  const course = { slot: 0, ring: 0, tunnelDir: null, tunnelActive: false, tunnelOrigin: null, bannedTunnelDirs: { "1,0": now + 120_000 }, reorientUntil: now + 30_000, clusterFails: [] };
  const ctx = { gotoBudget: { count: 0, max: 2 }, state: {} };
  let gotos = 0;
  const scoutGoto = async (_, context, p) => { gotos++; if (context.gotoBudget) context.gotoBudget.count++; w.bot.entity.position = { ...p }; return { ok: true }; };
  const res = await escape.tunnelEscapeStep(w.bot, ctx, { course, me: w.bot.entity.position, bfs: { cells: w.cells, exhausted: true }, forcedRelocate: true, scoutGoto });
  assert.equal(res?.reason, "tunnel-escape", "QA-3b next tick escapes");
  assert.deepEqual([course.tunnelDir?.dx, course.tunnelDir?.dz], [-1, 0], "QA-3b banned direction avoided");
  assert.ok(gotos <= 2 && ctx.gotoBudget.count <= 2, "QA-3b next tick budget <= 2");
  assert.ok(w.digs.length > 0 && w.digs.every(d => d.x < x0), "QA-3b safe digs only");
}

async function stepClears() {
  const y = 61, w = corridorWorld({ y, east: 5, west: 4 });
  const course = { slot: 0, ring: 0, tunnelDir: { dx: 1, dz: 0, dy: 0 }, tunnelActive: true, tunnelOrigin: { x: 0.5, y, z: 0.5 }, clusterFails: [{ x: 0.5, y, z: 0.5, at: Date.now() }] };
  const ctx = { gotoBudget: { count: 0, max: 2 } }, scoutGoto = async (_, context, p) => { if (context.gotoBudget) context.gotoBudget.count++; w.bot.entity.position = { ...p }; return { ok: true }; };
  const res = await escape.tunnelEscapeStep(w.bot, ctx, { course, me: w.bot.entity.position, bfs: { cells: w.cells, exhausted: true }, scoutGoto });
  assert.equal(res?.reason, "tunnel-escape", "QA-3c step clear escape");
  assert.ok(w.bot.entity.position.x >= 6.4, "QA-3c step moved >= 4m");
  assert.deepEqual(course.clusterFails, [], "QA-3c 4m step clears clusterFails");
}

function linked(file, source, overrides = {}) {
  const code = source.replace(/\bfrom\s+(["'])([^"']+)\1/g, (_, q, spec) => {
    const url = overrides[spec] ?? (spec.startsWith(".") ? new URL(spec, netherUrl(file)).href : import.meta.resolve(spec));
    return "from " + JSON.stringify(url);
  });
  return "data:text/javascript;base64," + Buffer.from(code).toString("base64");
}
const readNether = file => readFileSync(netherUrl(file), "utf8");
const BASE = "5f4a5ad", TIP = "02a21c1", FROZEN = "875ed33";
function git(...args) {
  if (args[0] === "diff") {
    const dash = args.indexOf("--"), refs = args.slice(1, dash === -1 ? args.length : dash).filter(a => !a.startsWith("-"));
    assert.ok(refs.length === 2 && [[BASE, TIP], [FROZEN, TIP]].some(([a, b]) => refs[0] === a && refs[1] === b), "unpinned diff: " + args.join(" "));
  }
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function audit() {
  const nether = "agent/src/stages/nether/";
  for (const [a, b] of [[BASE, TIP], [FROZEN, TIP]]) execFileSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: ROOT, stdio: "ignore" });
  const rows = git("diff", "--numstat", BASE, TIP, "--", "agent/src/").trimEnd().split("\n").map(r => r.split("\t"));
  const want = ["gold-route.js", "travel.js", "tunnel-escape.js", "tunnel-recovery.js"].map(f => nether + f).sort();
  assert.deepEqual(rows.map(r => r[2]).sort(), want, "QA-5 four files only");
  const by = Object.fromEntries(rows.map(r => [r[2].slice(nether.length), [+r[0], +r[1]]]));
  assert.ok(by["travel.js"][0] - by["travel.js"][1] <= 35, "QA-5 travel net <= 35");
  const tipLine = f => lines(git("show", TIP + ":" + nether + f)), liveLine = f => lines(readFileSync(netherUrl(f), "utf8"));
  for (const [f, max] of [["gold-route.js", 220], ["tunnel-recovery.js", 240]]) {
    assert.ok(tipLine(f) <= max, "QA-5 " + f + " lines");
    assert.equal(liveLine(f), tipLine(f), "QA-5 " + f + " live matches pin");
  }
  assert.equal(tipLine("tunnel-escape.js"), 319, "QA-5 tunnel-escape 319");
  assert.equal(liveLine("tunnel-escape.js"), 319, "QA-5 tunnel-escape live 319");
  assert.equal(tipLine("nether-survival.js"), 348, "QA-5 nether-survival 348");
  const scope = name => ":(glob)agent/src/**/" + name;
  const frozen = ["progression.js", "selftest.js", "insurance.js"].map(scope);
  const untouched = ["equipment.js", "nether-survival.js", "expedition.js", "combat-reflex.js", "combat/*.js", "goal-planner.js", "core/*.js", "actions.js", "portal.js", "portal/*.js", "stages/overworld/*.js"].map(scope);
  assert.equal(git("diff", BASE, TIP, "--", ...untouched, "agent/test/"), "", "QA-5 untouched diff empty");
  assert.equal(git("diff", FROZEN, TIP, "--", ...frozen), "", "QA-5 frozen 875ed33 diff empty");
  assert.equal(git("diff", BASE, TIP, "--", ...frozen), "", "QA-5 frozen 5f4a5ad diff empty");
  const edges = git("grep", "-oE", "(from|import|require)[[:space:](]*['\"]\\./[^'\"]+\\.js['\"]", TIP, "--", ":(glob)" + nether + "*.js");
  const graph = new Map(), visiting = new Set(), done = new Set(), cycles = [];
  for (const line of edges.trimEnd().split("\n")) {
    const [, file, spec] = line.split(":"), from = file.slice(nether.length), to = spec.split("./")[1].slice(0, -1);
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(to);
  }
  for (const bad of ["travel.js", "expedition.js", "tunnel-escape.js", "nether-survival.js", "equipment.js"]) {
    for (const f of ["gold-route.js", "tunnel-recovery.js"]) assert.ok(!graph.get(f)?.has(bad), `QA-5 forbidden edge ${f} -> ${bad}`);
  }
  const visit = (file, path = []) => {
    if (visiting.has(file)) return cycles.push([...path, file]);
    if (done.has(file)) return;
    visiting.add(file);
    for (const to of graph.get(file) || []) visit(to, [...path, file]);
    visiting.delete(file); done.add(file);
  };
  for (const f of graph.keys()) visit(f);
  assert.deepEqual(cycles, [], "QA-5 nether DAG cycles");
  assert.equal(Object.getOwnPropertyNames(CombatReflex.prototype).length, 165, "QA-5 CombatReflex 165");
  const patch = git("diff", BASE, TIP, "--", "agent/src/");
  const added = patch.split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  for (const triple of ["21,73,-30", "22,73,-30", "8,47,-40", "34,49,-6", "1,81,-54", "11,47,-17", "12,46,-18", "36,49,-22"]) assert.ok(!added.includes(triple), "QA-5 seed coordinate " + triple);
  assert.doesNotMatch(added, /-?\b\d+\s*,\s*(?:y\s*:\s*)?\d{2,3}\s*,\s*(?:z\s*:\s*)?-?\d+\b/, "QA-5 coordinate triple");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500, "QA-5 test lines <= 500");
  assert.equal(self, self.trimEnd() + "\n", "QA-5 clean EOF");
  assert.doesNotMatch(self, /[ \t]+$/m, "QA-5 trailing spaces");
  assert.doesNotMatch(self, new RegExp(["\\bHE[A]D\\b", "server/" + "speedrun1", "setTime" + "out\\s*\\("].join("|")), "QA-5 forbidden literal");
  const diffs = [...self.matchAll(/git\("diff", ([^\n]*)\)/g)];
  assert.equal(diffs.length, 5, "QA-5 pinned diff count");
  for (const [, args] of diffs) assert.match(args, /^(?:"--numstat", )?(?:BASE|FROZEN), TIP, "--"/, "QA-5 floating diff " + args);
  assert.equal(process.listeners("warning").filter(fn => fn === onWarn).length, 1, "QA-5 warning listener");
}
const warnings = [], onWarn = w => warnings.push(w.message);

describe("m2s-8 isolated adversarial QA", () => {
  before(() => process.on("warning", onWarn));
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.off("warning", onWarn);
    assert.deepEqual(warnings, []);
  });

  it("[QA-1] ceiling cap, safe descent, low-belt/abyss prohibitions and belt priority", () => {
    ceilingCheck(escape); descentCheck(escape); beltCheck(gold);
  });

  it("[QA-2] 40m phantom masks, close-vein capture, lava rim safety and anti-return", async () => {
    maskCheck(gold); captureCheck(escape); await safetyCheck(); antiReturnCheck(gold);
  });

  it("[QA-3] approach bans, cluster escalation, cleanup/TTL and all-banned fallback", async () => {
    const a = await approachRun({ message: "pathfinder timeout" });
    assert.equal(a.res?.reason, "tunnel-escape", "QA-3a fallback escape");
    assert.deepEqual(a.calls.map(([p, l]) => [p.x, p.y, p.z, l]), [[5.5, 61, 0.5, false], [-3.5, 61, 0.5, false]], "QA-3a timeout calls no lock");
    assert.equal(a.ctx.gotoBudget.count, 2, "QA-3a budget <= 2");
    assert.equal(a.course.clusterFails?.length, 1, "QA-3a one cluster fail");
    assert.equal(a.course.bannedTunnelDirs, undefined, "QA-3a no dir ban at 1 fail");
    const key = (x, y, z) => `${x},${y},${z}|*`, bansA = a.course.tunnelBans || {};
    assert.equal(Object.keys(bansA).length, 75, "QA-3a 5x5x3 ban size");
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 1; dy++) {
      const until = bansA[key(5 + dx, 61 + dy, dz)];
      assert.ok(until >= a.before + 105_000 && until <= a.end + 105_000, "QA-3a 105s ban ttl");
    }
    const b = await approachRun({ message: "no path", twice: true });
    assert.equal(b.res?.reason, "tunnel-approach", "QA-3a twice approach fail");
    assert.deepEqual(b.calls.map(([p, l]) => [p.x, l]), [[5.5, false], [-3.5, false]], "QA-3a no-path calls no lock");
    assert.equal(b.ctx.gotoBudget.count, 2, "QA-3a twice budget <= 2");
    assert.equal(b.course.clusterFails?.length, 2, "QA-3a two cluster fails");
    assert.equal(b.course.bannedTunnelDirs, undefined, "QA-3a no dir ban at 2 fails");
    assert.equal(b.course.tunnelDir, null, "QA-3a second fail resets dir");
    assert.ok(b.course.reorientUntil >= b.before + 30_000, "QA-3a second fail reorient");
    const bansB = b.course.tunnelBans || {};
    assert.equal(Object.keys(bansB).length, 150, "QA-3a two 5x5x3 bans");
    for (const ax of [5, -4]) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let dy = -1; dy <= 1; dy++) {
      const until = bansB[key(ax + dx, 61 + dy, dz)];
      assert.ok(until >= b.before + 105_000 && until <= b.end + 105_000, "QA-3a two 105s ban ttl");
    }
    const c = await approachRun({ message: "goal superseded", twice: true });
    assert.equal(c.res?.reason, "tunnel-approach", "QA-3a superseded approach");
    assert.deepEqual(c.calls.map(([p, l]) => [p.x, l]), [[5.5, false], [5.5, true]], "QA-3a locked retry only for superseded");
    assert.equal(c.ctx.gotoBudget.count, 2, "QA-3a superseded budget");
    assert.equal((c.course.clusterFails || []).length, 0, "QA-3a superseded no cluster fail");
    assert.equal(c.course.bannedTunnelDirs, undefined, "QA-3a superseded no dir ban");
    assert.deepEqual(Object.keys(c.course.tunnelBans || {}), ["5,61,0|*"], "QA-3a superseded anchor ban only");
    const untilC = c.course.tunnelBans["5,61,0|*"];
    assert.ok(untilC >= c.before + 45_000 && untilC <= c.end + 45_000, "QA-3a superseded anchor ttl");
    forceEscalationCheck(recovery); await mixedEscalation(); await nextTickCheck();
    const cs = { clusterFails: [{ x: 0, y: 64, z: 0 }, { x: 0, y: 64, z: 0 }] };
    recovery.clearClusterFails(cs, { x: 2.5, y: 64, z: 0 });
    assert.equal(cs.clusterFails.length, 2, "QA-3c sub-4m keeps clusterFails");
    recovery.clearClusterFails(cs, { x: 4, y: 64, z: 0 });
    assert.deepEqual(cs.clusterFails, [], "QA-3c 4m clears clusterFails");
    await stepClears();
    const shelf = { clusterFails: [{ x: 0, y: 64, z: 0 }], shelfProgress: { x: 0, y: 64, z: 0, at: 1, steps: 1, lastGold: 5 } };
    gold.updateShelfProgress(shelf, { x: 0, y: 64, z: 0 }, 5, Date.now());
    assert.equal(shelf.clusterFails.length, 1, "QA-3c shelf no gold growth keeps");
    gold.updateShelfProgress(shelf, { x: 0, y: 64, z: 0 }, 6, Date.now());
    assert.deepEqual(shelf.clusterFails, [], "QA-3c shelf gold growth clears");
    const rec = { clusterFails: [{ x: 0, y: 64, z: 0 }], shelfProgress: { lastGold: 0 } };
    const goldBot = { entity: { position: { x: 0.5, y: 64, z: 0.5 } }, inventory: { items: () => [{ name: "gold_nugget", count: 1, slot: 0 }] } };
    gold.recordGoldTunnel(rec, { x: 1, y: 64, z: 0 }, { x: 0.5, y: 64, z: 0.5 }, goldBot, { reason: "tunnel-escape" }, Date.now());
    assert.deepEqual(rec.clusterFails, [], "QA-3c record gold growth clears");
    const now = Date.now(), tc = { clusterFails: [{ x: 5, y: 64, z: 5, ax: 5, ay: 64, az: 5, dirKey: "1,0", at: now - 120_001 }] };
    const p = { x: 5.5, y: 64, z: 5.5 }, dir = { dx: 1, dz: 0, dy: 0 };
    assert.equal(recovery.recordClusterFail(tc, p, null, dir, now), false, "QA-3c stale event no escalation 1");
    assert.equal(recovery.recordClusterFail(tc, p, null, dir, now + 1), false, "QA-3c stale event no escalation 2");
    assert.equal(tc.clusterFails.length, 2, "QA-3c stale event purged");
    assert.equal(tc.bannedTunnelDirs, undefined, "QA-3c stale no dir ban");
    assert.equal(tc.tunnelBans, undefined, "QA-3c stale no macro ban");
    const m = { x: 0.5, y: 55, z: 0.5 }, safeBot = scoringBot(m), dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const front = dirs.map(([dx, dz]) => ({ anchor: { x: 0, y: 55, z: 0 }, dx, dz, dy: 0, nx: dx, ny: 55, nz: dz, abyssExposure: dx === -1 && dz === 0 ? 0 : 9, solidMass: dx === -1 && dz === 0 ? 9 : 0, bfsDist: 0 }));
    const banned = { "1,0": now + 120_000, "-1,0": now + 120_000, "0,1": now + 120_000, "0,-1": now + 120_000 };
    const chosen = escape.chooseTunnelVector(safeBot, m, [], { bannedTunnelDirs: banned }, now, null, front, null);
    assert.ok(chosen, "QA-3c all dirs banned not null");
    assert.equal(chosen?.abyssExposure, 0, "QA-3c all dirs banned safe");
    assert.equal(chosen?.dx, -1, "QA-3c all dirs banned best safe");
  });

  it("[QA-4] three live baselines pass and targeted in-memory mutants fail", async () => {
    const recSrc = readNether("tunnel-recovery.js"), escSrc = readNether("tunnel-escape.js");
    const ceilAnchor = "if (dy === 1 && ny >= 74 && !goldAbove(10)) score -= 250;";
    assert.equal(recSrc.split(ceilAnchor).length, 2, "QA-4a mutation anchor");
    const mutRec = linked("tunnel-recovery.js", recSrc.replace(ceilAnchor, "if (dy === 1 && ny >= 74 && !goldAbove(10)) score -= 0;"));
    const mutEsc = await import(linked("tunnel-escape.js", escSrc, { "./tunnel-recovery.js": mutRec }));
    ceilingCheck(escape);
    await assert.rejects(async () => ceilingCheck(mutEsc), err => err instanceof assert.AssertionError && err.message.startsWith("QA-1a"));
    const goldSrc = readNether("gold-route.js"), radAnchor = "maxDistance: 40, count: 128";
    assert.equal(goldSrc.split(radAnchor).length, 2, "QA-4b mutation anchor");
    const mutGold = await import(linked("gold-route.js", goldSrc.replace(radAnchor, "maxDistance: 32, count: 128")));
    maskCheck(gold);
    await assert.rejects(async () => maskCheck(mutGold), err => err instanceof assert.AssertionError && err.message.startsWith("QA-2a"));
    const escAnchor = "if (near.length < CLUSTER_LIMIT) return false;";
    assert.equal(recSrc.split(escAnchor).length, 2, "QA-4c mutation anchor");
    const mutRec2 = await import(linked("tunnel-recovery.js", recSrc.replace(escAnchor, "if (near.length < CLUSTER_LIMIT + 99) return false;")));
    forceEscalationCheck(recovery);
    await assert.rejects(async () => forceEscalationCheck(mutRec2), err => err instanceof assert.AssertionError && err.message.startsWith("QA-3b"));
  });

  it("[QA-5] pinned audit, frozen cores, nether DAG, seeds and hygiene", audit);
});
