// m2b42-qa independent adversarial suite for pinned author range fa9cf4e..cbbefbc (TEMP_SAME_FAMILY_QA)
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const EXPORTS = `\nexport { withSafeScoutMovements, scoutStartStraddleSafe, scoutPathUnsafe, scoutPathCellBad, scoutGoto };`;
const url = new URL("../src/stages/overworld/portal.js?m2b42qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) { const mod = next(id, context); return id === url.href ? { ...mod, source: mod.source + EXPORTS } : mod; } });
const P = await import(url).finally(() => hook.deregister());
const negUrl = new URL("../src/stages/overworld/portal.js?m2b42qa-neg", import.meta.url);
const negHook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== negUrl.href) return mod;
  let source = String(mod.source);
  source = source.replace("{ get: () => value, set() {}, configurable: true, enumerable: desc ? desc.enumerable : true }", "{ value, writable: true, configurable: true, enumerable: desc ? desc.enumerable : true }");
  source = source.replace("function scoutStartStraddleSafe(bot, pos, px, py, pz) {", "function scoutStartStraddleSafe(bot, pos, px, py, pz) { return false;");
  return { ...mod, source: source + EXPORTS };
} });
const NEG = await import(negUrl).finally(() => negHook.deregister());

function tuneFragile(bot) {
  const m = bot.pathfinder?.movements;
  if (!m) return;
  const fragile = (bot.health ?? 20) <= 6;
  const inNether = /nether/i.test(String(bot.game?.dimension || ""));
  m.maxDropDown = fragile ? 1 : inNether ? 2 : 4;
  m.allowParkour = !fragile && !inNether;
  m.allow1by1towers = !fragile && !inNether;
  if (inNether) { m.allowFreeMotion = false; m.allowSprinting = false; m.lavaCost = 10000; }
  m.liquidCost = inNether ? 10000 : 1000;
}
const v = (x, y, z) => new Vec3(x, y, z);
const eq = assert.deepEqual;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [];
const onWarn = (w) => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };

function suite(name, run) {
  test(name, async () => {
    const fails = [];
    const check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } };
    await run(check); await settle();
    if (fails.length) assert.fail(fails.join("\n"));
  });
}
async function noUnhandled(fn) {
  const seen = []; const h = (e) => seen.push(e);
  process.on("unhandledRejection", h);
  let out;
  try { out = await fn(); await settle(); } finally { process.off("unhandledRejection", h); }
  eq(seen.map((e) => e?.message || String(e)), []);
  return out;
}

class ProtoMovements {
  constructor(opts = {}) {
    this.canDig = opts.canDig ?? true;
    this.allow1by1towers = opts.allow1by1towers ?? true;
    this.allowParkour = opts.allowParkour ?? true;
    this.allowSprinting = opts.allowSprinting ?? true;
    this.maxDropDown = opts.maxDropDown ?? 4;
  }
  getMoveDiagonal() { return [[1, 1]]; }
}
class ProtoPathfinder {
  constructor(m0) { this.movements = m0; this.calls = []; this.goals = []; }
  setMovements(m) { this.movements = m; this.calls.push(m); return `set:${this.calls.length}`; }
  setGoal(g) { this.goals.push(g); }
}
function mkBot(pf, blockAt = () => null, pos = v(300.5, 70, 200.5)) {
  const bot = new EventEmitter();
  Object.assign(bot, {
    pathfinder: pf, blockAt, health: 20, game: { dimension: "minecraft:overworld" },
    entity: { position: pos, velocity: v(0, 0, 0), height: 1.8, onGround: true },
    heldItem: { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 },
    dig: async () => { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; },
    setControlState: () => {}, clearControlStates: () => {},
  });
  return bot;
}
const snap = (m) => ({ canDig: m.canDig, towers: m.allow1by1towers, parkour: m.allowParkour, sprint: m.allowSprinting, drop: m.maxDropDown, diag: m.getMoveDiagonal() });
const LOCKED = (drop) => ({ canDig: false, towers: false, parkour: false, sprint: false, drop: Math.min(drop, 2), diag: undefined });
const dataProp = (o, k, want) => { const d = Object.getOwnPropertyDescriptor(o, k); assert.ok(d, `${k} missing`); eq([d.get, d.writable, o[k]], [undefined, true, want], `${k} descriptor`); };
const BLOCKS = {
  air: { name: "air", boundingBox: "empty", waterlogged: false }, grass_block: { name: "grass_block", boundingBox: "block", waterlogged: false },
  short_grass: { name: "short_grass", boundingBox: "empty", waterlogged: false }, stone: { name: "stone", boundingBox: "block", waterlogged: false },
  water: { name: "water", boundingBox: "empty", waterlogged: false }, lava: { name: "lava", boundingBox: "empty", waterlogged: false },
  fire: { name: "fire", boundingBox: "empty", waterlogged: false }, magma_block: { name: "magma_block", boundingBox: "block", waterlogged: false },
  cactus: { name: "cactus", boundingBox: "block", waterlogged: false }, sweet_berry_bush: { name: "sweet_berry_bush", boundingBox: "empty", waterlogged: false },
  campfire: { name: "campfire", boundingBox: "block", waterlogged: false }, soul_campfire: { name: "soul_campfire", boundingBox: "block", waterlogged: false },
  wither_rose: { name: "wither_rose", boundingBox: "empty", waterlogged: false },
};
const WET_AIR = { name: "air", boundingBox: "empty", waterlogged: true };
const WET_GRASS = { name: "grass_block", boundingBox: "block", waterlogged: true };
const blk = (name, over = {}) => ({ ...BLOCKS[name], ...over });
function terrain(solid = [], extra = []) {
  const cells = new Map(solid.map(([x, y, z]) => [`${x},${y},${z}`, blk("grass_block")]));
  const put = (x, y, z, name) => cells.set(`${x},${y},${z}`, name === null ? null : typeof name === "string" ? blk(name) : name);
  for (const [x, y, z, name] of extra) put(x, y, z, name);
  const blockAt = (p) => { const k = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`; return cells.has(k) ? cells.get(k) : blk("air"); };
  return { blockAt, cells, put };
}
function straddleWorld(pos, overrides = []) {
  const px = Math.floor(pos.x), py = Math.floor(pos.y), pz = Math.floor(pos.z);
  const minX = Math.floor(pos.x - 0.3), maxX = Math.floor(pos.x + 0.3), minZ = Math.floor(pos.z - 0.3), maxZ = Math.floor(pos.z + 0.3);
  const tr = terrain([], [[px, py - 1, pz, "air"], [px, py - 2, pz, "grass_block"], [px, py, pz, "air"], [px, py + 1, pz, "air"]]);
  let neighbor = null;
  for (let cx = minX; cx <= maxX; cx += 1) for (let cz = minZ; cz <= maxZ; cz += 1) if (cx !== px || cz !== pz) {
    if (!neighbor) neighbor = { x: cx, z: cz };
    tr.put(cx, py - 1, cz, "grass_block"); tr.put(cx, py, cz, "short_grass"); tr.put(cx, py + 1, cz, "air");
  }
  for (const [x, y, z, n] of overrides) tr.put(x, y, z, n);
  return { ...tr, pos, px, py, pz, minX, maxX, minZ, maxZ, neighbor };
}
const mkStraddle = (pos, overrides = []) => { const w = straddleWorld(pos, overrides); const m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, w.blockAt, v(pos.x, pos.y, pos.z)); return { w, bot, pos, pf, m0 }; };

describe("m2b42-qa", () => { before(() => process.on("warning", onWarn)); after(() => { process.off("warning", onWarn); assert.equal(warnings.length, 0, warnings.join("\n")); });
suite("[QA-1] strict tuneFragile/setMovements inside runAction absorbed, descriptors restored", async (check) => {
  for (const drop of [4, 1, 0]) await check(`locked accessor drop=${drop} and setMovements(mNew)`, async () => {
    const m0 = new ProtoMovements({ maxDropDown: drop }), pf = new ProtoPathfinder(m0), bot = mkBot(pf);
    const newDrop = drop === 0 ? 0 : 1, mNew = new ProtoMovements({ maxDropDown: newDrop });
    const during = {}, duringNew = {};
    const res = await P.scoutGoto(bot, { executeAction: (_b, cmd) => {
      const m = pf.movements;
      tuneFragile(bot);
      m.maxDropDown = 4; m.allowParkour = true; m.allow1by1towers = true; m.allowSprinting = true; m.canDig = true;
      m.getMoveDiagonal = () => ["diag"]; pf.setMovements = () => "hijack";
      Object.assign(during, snap(m), { wrapper: own(pf, "setMovements") && typeof pf.setMovements === "function", setRet: pf.setMovements(mNew) });
      tuneFragile(bot);
      mNew.maxDropDown = 4; mNew.allowParkour = true; mNew.allow1by1towers = true; mNew.allowSprinting = true; mNew.canDig = true;
      mNew.getMoveDiagonal = () => ["diag"];
      Object.assign(duringNew, snap(mNew));
      return Promise.resolve({ ok: true, message: "arrived" });
    } }, { x: 1, y: 2, z: 3, timeoutMs: 1000 });
    eq(res, { ok: true, message: "arrived" });
    eq(during, { ...LOCKED(drop), wrapper: true, setRet: "set:1" });
    eq(duringNew, LOCKED(newDrop));
    for (const [mm, d] of [[m0, drop], [mNew, newDrop]]) {
      eq([mm.canDig, mm.allow1by1towers, mm.allowParkour, mm.allowSprinting, mm.maxDropDown], [true, true, true, true, d]);
      eq([own(mm, "getMoveDiagonal"), own(pf, "setMovements")], [false, false]);
      assert.equal(mm.getMoveDiagonal, ProtoMovements.prototype.getMoveDiagonal);
      for (const [k, want] of [["canDig", true], ["allow1by1towers", true], ["allowParkour", true], ["allowSprinting", true], ["maxDropDown", d]]) dataProp(mm, k, want);
      mm.maxDropDown = 3; eq(mm.maxDropDown, 3);
    }
    assert.equal(pf.setMovements, ProtoPathfinder.prototype.setMovements);
    eq(pf.movements, mNew);
    tuneFragile(bot);
    eq([mNew.maxDropDown, mNew.allowParkour, mNew.allow1by1towers, mNew.allowSprinting, mNew.canDig], [4, true, true, true, true]);
    eq(m0.maxDropDown, 3);
  });
  for (const kind of ["success", "unsafe-route", "refusal", "timeout", "syncThrow", "asyncReject"]) await check(`outcome ${kind} restores writable descriptors`, async () => {
    const tr = terrain([[300, 69, 200]]), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
    let inside = null;
    const ctx = { executeAction: (_b, cmd) => {
      tuneFragile(bot); inside = snap(m0);
      m0.canDig = true; m0.allowParkour = true; m0.allowSprinting = true;
      if (kind === "success") return Promise.resolve({ ok: true, message: "arrived" });
      if (kind === "unsafe-route") { bot.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] }); return Promise.resolve({ ok: false, message: "unsafe path" }); }
      if (kind === "refusal") return Promise.resolve({ ok: false, reason: "blocked", message: "refused" });
      if (kind === "timeout") return Promise.resolve({ ok: false, reason: "pathfinder_timeout", message: "scout hop timeout" });
      if (kind === "syncThrow") throw new Error("boom");
      return Promise.resolve({ ok: true });
    } };
    if (kind === "asyncReject") { ctx.control = { async exec(_t, fn) { await fn(); throw new Error("nope"); } }; ctx.token = { id: 1 }; }
    const args = { x: 301, y: 70, z: 200, timeoutMs: 1000 };
    if (kind === "syncThrow" || kind === "asyncReject") await noUnhandled(() => assert.rejects(P.scoutGoto(bot, ctx, args), kind === "syncThrow" ? /boom/ : /nope/));
    else {
      const res = await P.scoutGoto(bot, ctx, args);
      if (kind === "success") eq(res, { ok: true, message: "arrived" });
      else if (kind === "unsafe-route") { eq([res.ok, res.reason], [false, "unsafe-route"]); assert.ok(res.unsafeEdge); }
      else if (kind === "refusal") eq(res, { ok: false, reason: "blocked", message: "refused" });
      else eq(res, { ok: false, reason: "pathfinder_timeout", message: "scout hop timeout" });
    }
    await settle();
    eq(inside, LOCKED(4));
    eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.allowSprinting, m0.maxDropDown], [true, true, true, true, 4]);
    for (const [k, want] of [["canDig", true], ["allow1by1towers", true], ["allowParkour", true], ["allowSprinting", true], ["maxDropDown", 4]]) dataProp(m0, k, want);
    eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements"), pf.setMovements === ProtoPathfinder.prototype.setMovements], [false, false, true]);
    eq([bot.listenerCount("path_update"), pf.goals.every((g) => g === null)], [0, true]);
    tuneFragile(bot);
    eq([m0.maxDropDown, m0.allowParkour, m0.allow1by1towers], [4, true, true]);
  });
});

function hillTerrain() {
  const heights = new Map([["451,-78", 71], ["452,-78", 71]]), special = new Map([["451,71,-79", "lava"], ["450,71,-79", "water"]]);
  const blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), sk = `${x},${y},${z}`;
    if (special.has(sk)) return blk(special.get(sk));
    return y <= (heights.get(`${x},${z}`) ?? 70) ? blk("grass_block") : blk("air"); };
  return { blockAt };
}
const HILL_START = { x: 450, y: 71, z: -80 }, HILL_GOAL = { x: 452, y: 72, z: -78 };
function plan(bot, m, goal, start) {
  const q = [[start, []]], seen = new Set([`${start.x},${start.y},${start.z}`]);
  const probes = { diag: 0, parkour: 0, towers: 0, dig: 0, drop: 0, diagProbed: 0 };
  const safe = (x, y, z) => !P.scoutPathCellBad(bot, x, y - 1, z, true) && !P.scoutPathCellBad(bot, x, y, z, false) && !P.scoutPathCellBad(bot, x, y + 1, z, false);
  const runLoop = () => {
    while (q.length) {
      const [at, path] = q.shift();
      if (at.x === goal.x && at.y === goal.y && at.z === goal.z) return { path, probes };
      if (typeof m.getMoveDiagonal === "function") { probes.diagProbed += 1; if (m.getMoveDiagonal()) probes.diag += 1; }
      if (m.allowParkour === true) probes.parkour += 1;
      if (m.allow1by1towers === true) probes.towers += 1;
      if (m.canDig === true) probes.dig += 1;
      if (Number(m.maxDropDown) > 1) probes.drop += 1;
      const push = (nx, ny, nz) => { const k = `${nx},${ny},${nz}`; if (seen.has(k) || !safe(nx, ny, nz)) return; seen.add(k); q.push([{ x: nx, y: ny, z: nz }, path.concat({ x: nx, y: ny, z: nz })]); };
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) { if (dy === -1 && -dy > Number(m.maxDropDown ?? 0)) continue; push(at.x + dx, at.y + dy, at.z + dz); }
      if (typeof m.getMoveDiagonal === "function" && m.getMoveDiagonal()) for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) for (const dy of [0, 1, -1]) push(at.x + dx, at.y + dy, at.z + dz);
      if (m.allowParkour === true) for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) push(at.x + dx, at.y, at.z + dz);
      if (m.allow1by1towers === true) push(at.x, at.y + 1, at.z);
    }
    return { path: null, probes };
  };
  return runLoop();
}
async function runHillHop() {
  const tr = hillTerrain(), m0 = new ProtoMovements({ maxDropDown: 4 }), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt, v(450.5, 71, -79.5));
  const budget = { count: 0, max: 2 }, flags = [], out = {};
  const res = await P.scoutGoto(bot, { gotoBudget: budget, executeAction: async (_b, cmd) => {
    budget.count += 1;
    const m = pf.movements;
    tuneFragile(bot); m.allowSprinting = true;
    flags.push({ ...snap(m), ownDiag: own(m, "getMoveDiagonal"), ownSet: own(pf, "setMovements") });
    const goalNow = { x: Math.floor(cmd.x), y: Math.floor(cmd.y), z: Math.floor(cmd.z) };
    const planned = plan(bot, m, goalNow, HILL_START);
    out.probes = planned.probes; out.path = planned.path;
    out.safe = planned.path ? P.scoutPathUnsafe(bot, planned.path) === null : false;
    out.wet = planned.path ? planned.path.filter((n) => [v(n.x, n.y - 1, n.z), v(n.x, n.y, n.z), v(n.x, n.y + 1, n.z)].some((p) => ["water", "lava"].includes(tr.blockAt(p).name))).map((n) => `${n.x},${n.y},${n.z}`) : [];
    out.hitObstacles = planned.path ? planned.path.filter((n) => (n.x === 451 && n.y === 71 && n.z === -79) || (n.x === 450 && n.y === 71 && n.z === -79)).map((n) => `${n.x},${n.y},${n.z}`) : [];
    if (!planned.path) return { ok: false, message: "no path" };
    bot.emit("path_update", { status: "success", path: planned.path });
    const last = planned.path[planned.path.length - 1];
    bot.entity.position = v(last.x + 0.5, last.y, last.z + 0.5);
    return { ok: true, message: "arrived" };
  } }, { x: HILL_GOAL.x + 0.5, y: HILL_GOAL.y, z: HILL_GOAL.z + 0.5, timeoutMs: 1000 });
  return { res, budget, bot, pf, m0, flags, ...out };
}
async function runForcedPath(nodes) {
  const tr = hillTerrain(), m0 = new ProtoMovements({ maxDropDown: 4 }), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt, v(450.5, 71, -79.5));
  let pathRef = null;
  const res = await P.scoutGoto(bot, { executeAction: async () => { pathRef = nodes.map((n) => ({ ...n })); bot.emit("path_update", { status: "success", path: pathRef }); return { ok: true, message: "arrived" }; } }, { x: 451, y: 71, z: -79, timeoutMs: 1000 });
  return { res, pathRef, pf, bot, m0 };
}

suite("[QA-2] tuneFragile hill hop and full AABB edge-straddle start matrix", async (check) => {
  await check("hill hop orthogonal under lock; forced modify/parkour/leap cut", async () => {
    const r = await runHillHop();
    eq(r.flags, [{ ...LOCKED(4), ownDiag: true, ownSet: true }]);
    eq(r.probes, { diag: 0, parkour: 0, towers: 0, dig: 0, drop: 23, diagProbed: r.probes.diagProbed });
    assert.ok(r.probes.diagProbed > 0, "diagonal was never probed");
    assert.equal(r.res.ok, true, JSON.stringify(r.res));
    eq([r.safe, r.wet, r.hitObstacles], [true, [], []]);
    const path = r.path; assert.ok(path && path.length >= 3, "short path");
    eq([path.at(-1).x, path.at(-1).y, path.at(-1).z], [HILL_GOAL.x, HILL_GOAL.y, HILL_GOAL.z]);
    let prev = HILL_START;
    for (const n of path) {
      const dx = n.x - prev.x, dy = n.y - prev.y, dz = n.z - prev.z;
      assert.ok(Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && Math.abs(dz) <= 1 && !(dx && dz), `bad step ${JSON.stringify(prev)}->${JSON.stringify(n)}`);
      assert.ok(!(n.parkour === true) && !(n.toPlace?.length) && !(n.toBreak?.length), "marker on planned path");
      prev = n;
    }
    eq([r.budget.max, r.budget.count, r.bot.listenerCount("path_update")], [2, 1, 0]);
    eq([r.bot.heldItem.name, r.bot.heldItem.used, r.bot.heldItem.durabilityUsed], ["iron_pickaxe", 0, 0]);
    assert.ok(r.pf.goals.length >= 1 && r.pf.goals.every((g) => g === null));
    eq([r.m0.canDig, r.m0.allow1by1towers, r.m0.allowParkour, r.m0.allowSprinting, r.m0.maxDropDown], [true, true, true, true, 4]);
    eq([own(r.m0, "getMoveDiagonal"), own(r.pf, "setMovements"), r.m0.getMoveDiagonal()], [false, false, [[1, 1]]]);
    const forced = [
      ["toPlace pillar", [{ x: 450, y: 72, z: -80, toPlace: [{ x: 450, y: 71, z: -80 }] }], / modify$/],
      ["parkour", [{ x: 451, y: 71, z: -80, parkour: true }], / parkour$/],
      ["dy -3", [{ x: 450, y: 68, z: -80 }], / leap$/],
    ];
    for (const [label, nodes, why] of forced) { const f = await runForcedPath(nodes);
      eq([label, f.res.ok, f.res.reason, f.pathRef.length, f.pf.goals.includes(null), f.bot.listenerCount("path_update")], [label, false, "unsafe-route", 0, true, 0]); assert.match(f.res.unsafeEdge, why, label); }
  });
  await check("straddle PASS positive and negative coordinates", async () => {
    for (const pos of [{ x: 200.11, y: 72, z: 300.5 }, { x: -10.11, y: 72, z: -20.5 }, { x: -10.89, y: 72, z: -20.5 }]) {
      const s = mkStraddle(pos);
      eq([P.scoutStartStraddleSafe(s.bot, s.pos, s.w.px, s.w.py, s.w.pz), P.scoutPathUnsafe(s.bot, [])], [true, null], `straddle ${pos.x}`);
    }
  });
  await check("straddle REJECT matrix", async () => {
    const pos = { x: 200.11, y: 72, z: 300.5 };
    const neg = (label, apply) => { const s = mkStraddle(pos); apply(s);
      eq([label, P.scoutStartStraddleSafe(s.bot, s.pos, s.w.px, s.w.py, s.w.pz)], [label, false]); assert.match(P.scoutPathUnsafe(s.bot, []), / start$/, label); };
    for (const og of [false, undefined, null, 1, "true"]) neg(`onGround=${String(og)}`, (s) => { s.bot.entity.onGround = og; });
    for (const [label, bp] of [["NaN", { x: NaN, y: 72, z: 300.5 }], ["Infinity", { x: Infinity, y: 72, z: 300.5 }], ["null", { x: null, y: 72, z: 300.5 }],
      ["NaN y", { x: 200.11, y: NaN, z: 300.5 }], ["Infinity y", { x: 200.11, y: Infinity, z: 300.5 }], ["null y", { x: 200.11, y: null, z: 300.5 }],
      ["NaN z", { x: 200.11, y: 72, z: NaN }], ["Infinity z", { x: 200.11, y: 72, z: Infinity }], ["null z", { x: 200.11, y: 72, z: null }]]) {
      const s = mkStraddle(pos); eq([label, P.scoutStartStraddleSafe(s.bot, bp, s.w.px, s.w.py, s.w.pz)], [label, false]);
    }
    neg("no overlap", (s) => { s.pos = { x: 200.5, y: 72, z: 300.5 }; s.bot.entity.position = v(200.5, 72, 300.5); });
    for (const n of ["water", "lava", "fire", null]) neg(`center py-1=${String(n)}`, (s) => s.w.put(s.w.px, s.w.py - 1, s.w.pz, n));
    neg("center py-1=waterlogged", (s) => s.w.put(s.w.px, s.w.py - 1, s.w.pz, WET_AIR));
    neg("center py-1=short_grass/air", (s) => { s.w.put(s.w.px, s.w.py - 1, s.w.pz, "short_grass"); s.w.put(s.w.px, s.w.py - 2, s.w.pz, "air"); });
    for (const n of ["water", "lava", "magma_block", "fire", null]) neg(`center py-2=${String(n)}`, (s) => s.w.put(s.w.px, s.w.py - 2, s.w.pz, n));
    neg("center py-2=waterlogged", (s) => s.w.put(s.w.px, s.w.py - 2, s.w.pz, WET_GRASS));
    for (const n of ["stone", "cactus", "sweet_berry_bush", "water", "lava"]) neg(`neighbor body=${n}`, (s) => { const q = s.w.neighbor; s.w.put(q.x, s.w.py, q.z, n); });
    for (const n of ["stone", "fire"]) { neg(`center body=${n}`, (s) => s.w.put(s.w.px, s.w.py, s.w.pz, n)); neg(`center head=${n}`, (s) => s.w.put(s.w.px, s.w.py + 1, s.w.pz, n)); }
    const cornerHazards = [["water", 71], ["lava", 71], ["magma_block", 71], [WET_GRASS, 71], ["cactus", 71], ["water", 72], ["lava", 72], ["magma_block", 72], [WET_GRASS, 72], ["cactus", 72], ["water", 73], ["lava", 73], ["magma_block", 73], [WET_GRASS, 73], ["cactus", 73]];
    for (const [n, y] of cornerHazards) { const s = mkStraddle({ x: 200.11, y: 72, z: 300.11 }), tag = `${typeof n === "string" ? n : "wet_grass"}@${y}`;
      s.w.put(199, 71, 300, "grass_block"); s.w.put(200, y, 299, n);
      eq([tag, P.scoutStartStraddleSafe(s.bot, s.pos, s.w.px, s.w.py, s.w.pz)], [tag, false]); assert.match(P.scoutPathUnsafe(s.bot, []), / start$/, tag); }
  });
  await check("straddle exception does not leak to intermediate, goal or diagonal side", async () => {
    const pos = { x: 200.11, y: 72, z: 300.5 };
    { const s = mkStraddle(pos); assert.match(P.scoutPathUnsafe(s.bot, [{ x: s.w.px + 1, y: s.w.py, z: s.w.pz }]), / body$/); }
    { const s = mkStraddle(pos); s.w.put(s.w.px, s.w.py - 1, s.w.pz + 1, "grass_block");
      assert.match(P.scoutPathUnsafe(s.bot, [{ x: s.w.px, y: s.w.py, z: s.w.pz + 1 }, { x: s.w.px + 1, y: s.w.py, z: s.w.pz + 1 }]), / body$/); }
    { const s = mkStraddle(pos); s.w.put(s.w.px + 1, s.w.py - 1, s.w.pz + 1, "grass_block");
      assert.match(P.scoutPathUnsafe(s.bot, [{ x: s.w.px + 1, y: s.w.py, z: s.w.pz + 1 }]), new RegExp(` side ${s.w.px + 1},${s.w.pz}$`)); }
  });
});

suite("[QA-3] overlapping cancelled hops, mid-life tuneFragile, per-bot isolation", async (check) => {
  await check("shared movements: count 2->1, cancel hop1 only, late reject suppressed", async () => {
    const tr = terrain([[300, 69, 200]]), pf = new ProtoPathfinder(new ProtoMovements({ maxDropDown: 4 })), m0 = pf.movements;
    const botA = mkBot(pf, tr.blockAt), botB = mkBot(pf, tr.blockAt), relA = [], relB = [];
    const ctxA = { executeAction: () => new Promise((_res, rej) => relA.push(rej)) };
    const ctxB = { executeAction: () => new Promise((res) => relB.push(res)) };
    const args = { x: 301, y: 70, z: 200, timeoutMs: 1000 };
    const p1 = P.scoutGoto(botA, ctxA, args), p2 = P.scoutGoto(botB, ctxB, args);
    await settle();
    eq([relA.length, relB.length, botA.listenerCount("path_update"), botB.listenerCount("path_update")], [1, 1, 1, 1]);
    tuneFragile(botA);
    eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.allowSprinting, m0.maxDropDown], [false, false, false, false, 2]);
    eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [true, true]);
    const seen = [], h = (e) => seen.push(e); process.on("unhandledRejection", h);
    try {
      botA.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      const r1 = await p1;
      eq([r1.ok, r1.reason], [false, "unsafe-route"]);
      eq([botA.listenerCount("path_update"), botB.listenerCount("path_update")], [0, 1]);
      tuneFragile(botB);
      eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.allowSprinting, m0.maxDropDown], [false, false, false, false, 2]);
      eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [true, true]);
      relB[0]({ ok: true, message: "arrived" });
      const r2 = await p2;
      eq(r2, { ok: true, message: "arrived" });
      eq([botA.listenerCount("path_update"), botB.listenerCount("path_update")], [0, 0]);
      eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.allowSprinting, m0.maxDropDown], [true, true, true, true, 4]);
      eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements"), pf.setMovements === ProtoPathfinder.prototype.setMovements], [false, false, true]);
      relA[0](new Error("late hop1 reject"));
      await settle();
      tuneFragile(botA);
      eq([m0.maxDropDown, m0.allowParkour, m0.allow1by1towers, m0.canDig], [4, true, true, true]);
    } finally { process.off("unhandledRejection", h); }
    eq(seen.map((e) => e?.message || String(e)), []);
  });
  await check("Promise.all on botA/botB with independent movements isolates locks", async () => {
    const tr = terrain([[300, 69, 200], [300, 69, 201]]);
    const a0 = new ProtoMovements({ maxDropDown: 4 }), b0 = new ProtoMovements({ maxDropDown: 2 });
    const pfA = new ProtoPathfinder(a0), pfB = new ProtoPathfinder(b0);
    const botA = mkBot(pfA, tr.blockAt, v(300.5, 70, 200.5)), botB = mkBot(pfB, tr.blockAt, v(300.5, 70, 201.5));
    const rel = { A: [], B: [] }, snaps = [];
    const exec = (bot, key) => () => {
      tuneFragile(bot); const m = bot.pathfinder.movements;
      m.maxDropDown = 4; m.allowParkour = true; m.canDig = true; m.getMoveDiagonal = () => ["x"]; bot.pathfinder.setMovements = () => "hijack";
      snaps.push({ key, ...snap(m), ownSet: own(bot.pathfinder, "setMovements") });
      return new Promise((res, rej) => rel[key].push({ res, rej }));
    };
    const p1 = P.scoutGoto(botA, { executeAction: exec(botA, "A") }, { x: 301, y: 70, z: 200, timeoutMs: 1000 });
    const p2 = P.scoutGoto(botB, { executeAction: exec(botB, "B") }, { x: 301, y: 70, z: 201, timeoutMs: 1000 });
    await settle();
    snaps.sort((a, b) => a.key.localeCompare(b.key));
    eq(snaps, [{ key: "A", ...LOCKED(4), ownSet: true }, { key: "B", ...LOCKED(2), ownSet: true }]);
    try {
      botA.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      botB.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 201 }] });
      const [rA, rB] = await Promise.all([p1, p2]);
      eq([rA.ok, rA.reason, rB.ok, rB.reason], [false, "unsafe-route", false, "unsafe-route"]);
      eq([a0.maxDropDown, b0.maxDropDown, a0.canDig, b0.canDig, a0.allowSprinting, b0.allowSprinting], [4, 2, true, true, true, true]);
      eq([own(a0, "getMoveDiagonal"), own(b0, "getMoveDiagonal"), own(pfA, "setMovements"), own(pfB, "setMovements")], [false, false, false, false]);
      assert.equal(pfA.setMovements, ProtoPathfinder.prototype.setMovements); assert.equal(pfB.setMovements, ProtoPathfinder.prototype.setMovements);
      eq([botA.listenerCount("path_update"), botB.listenerCount("path_update")], [0, 0]);
    } finally { rel.A.forEach((x) => x.res({ ok: true })); rel.B.forEach((x) => x.res({ ok: true })); await settle(); }
    eq([a0.maxDropDown, b0.maxDropDown], [4, 2]);
  });
});

suite("[QA-4] descriptor edge cases, minimal mocks, m2b37 contract, negative control", async (check) => {
  await check("frozen/sealed canDig=true: 0 TypeError, 0 runAction, res.ok", async () => {
    const tr = terrain([[300, 69, 200]]);
    const proto = { canDig: true, allowParkour: true, maxDropDown: 4, getMoveDiagonal() { return [[1, 1]]; } };
    const cases = [["own", Object.freeze({ canDig: true, allowParkour: true, maxDropDown: 4, getMoveDiagonal() { return [[1, 1]]; } })], ["proto", Object.freeze(Object.create(proto))], ["seal", Object.seal({ canDig: true, allowParkour: true, maxDropDown: 4 })]];
    for (const [label, m] of cases) {
      const pf = new ProtoPathfinder(m), bot = mkBot(pf, tr.blockAt);
      let runs = 0, err = null, res = null;
      try { res = await P.scoutGoto(bot, { executeAction: async () => { runs += 1; return { ok: true, message: "arrived" }; } }, { x: 301, y: 70, z: 200, timeoutMs: 1000 }); } catch (e) { err = e; }
      eq([label, err, runs, res?.ok, m.canDig], [label, null, 0, true, true]);
      eq([own(m, "getMoveDiagonal"), bot.listenerCount("path_update")], [label === "own", 0], label);
    }
  });
  await check("frozen canDig=false, frozen pf, non-configurable run without TypeError", async () => {
    const tr = terrain([[300, 69, 200]]), args = { x: 301, y: 70, z: 200, timeoutMs: 1000 };
    const mF = Object.freeze({ canDig: false, allowParkour: false, maxDropDown: 4, getMoveDiagonal() { return true; } });
    let runs = 0, err = null, r1 = null;
    try { r1 = await P.scoutGoto(mkBot({ movements: mF, setGoal() {}, setMovements() {} }, tr.blockAt), { executeAction: async () => { runs += 1; return { ok: true, message: "frozen-movements" }; } }, args); } catch (e) { err = e; }
    eq([err, r1, runs], [null, { ok: true, message: "frozen-movements" }, 1]);
    const m0 = new ProtoMovements(), frozenPf = Object.freeze({ movements: m0, setGoal() {}, setMovements() {} });
    let err2 = null, r2 = null;
    try { r2 = await P.scoutGoto(mkBot(frozenPf, tr.blockAt), { executeAction: async () => ({ ok: true, message: "frozen-pf" }) }, args); } catch (e) { err2 = e; }
    eq([err2, r2], [null, { ok: true, message: "frozen-pf" }]);
    eq([m0.canDig, m0.allowParkour, m0.allow1by1towers, m0.allowSprinting, m0.maxDropDown, own(m0, "getMoveDiagonal")], [true, true, true, true, 4, false]);
    const mNC = new ProtoMovements(), diagOrig = function () { return [[1, 1]]; };
    Object.defineProperty(mNC, "getMoveDiagonal", { value: diagOrig, writable: true, configurable: false, enumerable: false });
    Object.defineProperty(mNC, "allowParkour", { value: true, writable: true, configurable: false, enumerable: true });
    const dD = Object.getOwnPropertyDescriptor(mNC, "getMoveDiagonal"), dP = Object.getOwnPropertyDescriptor(mNC, "allowParkour");
    const pfNC = new ProtoPathfinder(mNC);
    let err3 = null, r3 = null, duringNC = null;
    try { r3 = await P.scoutGoto(mkBot(pfNC, tr.blockAt), { executeAction: async () => { duringNC = { diagSame: mNC.getMoveDiagonal === diagOrig, parkour: mNC.allowParkour, canDig: mNC.canDig }; return { ok: true, message: "nc" }; } }, args); } catch (e) { err3 = e; }
    eq([err3, r3], [null, { ok: true, message: "nc" }]);
    eq(duringNC, { diagSame: true, parkour: true, canDig: false });
    eq([Object.getOwnPropertyDescriptor(mNC, "getMoveDiagonal"), Object.getOwnPropertyDescriptor(mNC, "allowParkour")], [dD, dP]);
    eq([mNC.canDig, mNC.allow1by1towers, mNC.allowSprinting, mNC.maxDropDown, own(mNC, "getMoveDiagonal")], [true, true, true, 4, true]);
  });
  await check("minimal mocks gain no properties", async () => {
    const mMin = { canDig: true }, pfMin = { movements: mMin, setGoal() {} }, keysBefore = Object.keys(pfMin);
    let during = null, err = null, res = null;
    try { res = await P.scoutGoto(mkBot(pfMin), { executeAction: async () => { during = { keys: Object.keys(mMin), canDig: mMin.canDig, drop: own(mMin, "maxDropDown"), parkour: own(mMin, "allowParkour"), sprint: own(mMin, "allowSprinting"), towers: own(mMin, "allow1by1towers"), diag: own(mMin, "getMoveDiagonal") }; return { ok: true }; } }, { x: 1, y: 2, z: 3, timeoutMs: 1000 }); } catch (e) { err = e; }
    eq([err, res], [null, { ok: true }]);
    eq(during, { keys: ["canDig"], canDig: false, drop: false, parkour: false, sprint: false, towers: false, diag: false });
    eq(Object.keys(mMin), ["canDig"]);
    eq([mMin.canDig, own(mMin, "maxDropDown"), own(mMin, "allowParkour"), own(mMin, "allowSprinting"), own(mMin, "allow1by1towers"), own(mMin, "getMoveDiagonal")], [true, false, false, false, false, false]);
    eq(Object.keys(pfMin), keysBefore);
    eq([own(pfMin, "setMovements"), "setMovements" in pfMin], [false, false]);
  });
  await check("negative control: writable lock bypassed and straddle disabled", async () => {
    const mN = new ProtoMovements({ maxDropDown: 4, allowParkour: true }), pfN = new ProtoPathfinder(mN), botN = mkBot(pfN), seenN = {};
    const r = await NEG.withSafeScoutMovements(botN, async () => { tuneFragile(botN); seenN.parkour = mN.allowParkour; seenN.drop = mN.maxDropDown; seenN.towers = mN.allow1by1towers; seenN.sprint = mN.allowSprinting; return { ok: true }; });
    eq(r, { ok: true });
    eq(seenN, { parkour: true, drop: 4, towers: true, sprint: false });
    eq([mN.allowParkour, mN.maxDropDown, mN.allow1by1towers, mN.allowSprinting], [true, 4, true, true]);
    const posP = { x: 200.11, y: 72, z: 300.5 }, w = straddleWorld(posP);
    const botM = mkBot(new ProtoPathfinder(new ProtoMovements()), w.blockAt, v(posP.x, posP.y, posP.z));
    eq([P.scoutStartStraddleSafe(botM, w.pos, w.px, w.py, w.pz), P.scoutPathUnsafe(botM, [])], [true, null]);
    eq([NEG.scoutStartStraddleSafe(botM, w.pos, w.px, w.py, w.pz), / start$/.test(String(NEG.scoutPathUnsafe(botM, [])))], [false, true]);
  });
});

suite("[QA-5] immutable git audit fa9cf4e..cbbefbc, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const base = "fa9cf4e", author = "cbbefbc", src = "agent/src/", portal = src + "stages/overworld/portal.js";
  await check("numstat, frozen, protected funcs, imports, literals", async () => {
    const rows = git("diff", "--numstat", base, author, "--", src).trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["61", "21", portal]]);
    const [plus, minus] = rows[0].slice(0, 2).map(Number);
    eq([plus, minus, plus - minus], [61, 21, 40]); assert.ok(plus - minus <= 55);
    eq(git("diff", "--numstat", base, author), "61\t21\t" + portal + "\n");
    eq([git("diff", "--name-only", base, author, "--", src).trim(), git("diff", "--numstat", base, author, "--", src, ":(exclude)" + portal), git("diff", base, author, "--", "agent/test/")], [portal, "", ""]);
    for (const file of ["agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js"]) eq(git("diff", base, author, "--", file), "", file);
    const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => src + n + ".js");
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    const diff = git("diff", base, author, "--", portal).split("\n");
    const added = diff.filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1));
    const removed = diff.filter((l) => /^-(?!--)/.test(l)).map((l) => l.slice(1));
    eq([added.length, removed.length], [61, 21]);
    for (const name of ["skyExit", "nearestDryScoutCell", "pitTrapped", "findDryPitRim", "pitEscapeStep", "columnSkyOpen", "darkSkySection", "farSurfaceLavaBeacons", "beaconProximityBan", "rawLavaBeaconFallback", "farScanDeadline", "maxWidth", "onPath"]) {
      const re = new RegExp("\\b" + name + "\\b"); eq([added.filter((l) => re.test(l)), removed.filter((l) => re.test(l))], [[], []], name);
    }
    const srcAuthor = git("show", `${author}:${portal}`);
    assert.ok(srcAuthor.includes("maxWidth: 28"), "maxWidth: 28 missing");
    eq(added.filter((l) => /^\s*import\b|lava-mold\.js/.test(l)), []); assert.ok(added.some((l) => l.includes("const SCOUT_PATCH_REF = new WeakMap()")));
    const callCount = (text) => text.split("\n").filter((l) => l.includes("withoutPathDigging(bot") && !l.includes("function withoutPathDigging")).length;
    eq([callCount(git("show", `${base}:${portal}`)), callCount(srcAuthor)], [14, 13]);
    eq(removed.filter((l) => l.includes("withoutPathDigging")), ["    const result = await withoutPathDigging(bot, () => withoutScoutDiagonals(bot, async () => {"]);
    eq(added.filter((l) => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
    eq(git("diff", "--check", base, author, "--", src), "");
  });
  await check("hill hop invariants, hit metrics and test hygiene", async () => {
    const r = await runHillHop();
    eq([r.budget.max, r.budget.count <= 2, r.wet, r.bot.heldItem.used, r.bot.heldItem.durabilityUsed], [2, true, [], 0, 0]);
    eq(r.bot.heldItem.name, "iron_pickaxe"); await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = self.split("\n").length - 1;
    assert.ok(n <= 520, `lines ${n} <= 520`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"));
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.ok(!self.includes(["H", "E", "A", "D"].join("")), "floating revision");
    assert.ok(!/["'`]diff["'`]\s*,\s*["'`]cbbefbc["'`]/.test(self), "one-arg cbbefbc diff");
    assert.ok(self.includes('"fa9cf4e"') && self.includes('"cbbefbc"'));
  });
}); });
