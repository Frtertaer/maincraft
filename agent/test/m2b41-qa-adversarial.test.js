import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const url = new URL("../src/stages/overworld/lava-mold.js?m2b41qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  return id === url.href ? { ...mod, source: mod.source +
    `\nexport { withSafeMoldMovements, moldGuardedGoto, moldGoto, moldPathUnsafeEdge, moldPathCellBad, moldLocalFootingSafe, moldLavaEdgeUnsafe };` } : mod;
} });
const P = await import(url).finally(() => hook.deregister());

function tuneFragile(bot) {
  const m = bot.pathfinder?.movements;
  if (!m) return;
  const fragile = (bot.health ?? 20) <= 6;
  const inNether = /nether/i.test(String(bot.game?.dimension || ""));
  m.maxDropDown = fragile ? 1 : inNether ? 2 : 4;
  m.allowParkour = !fragile && !inNether;
  m.allow1by1towers = !fragile && !inNether;
  if (inNether) {
    m.allowFreeMotion = false;
    m.allowSprinting = false;
    m.lavaCost = 10000;
  }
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
    const check = async (label, probe) => {
      try { await probe(); }
      catch (e) { fails.push(`${label} -> ${e.message}`); }
    };
    await run(check);
    await settle();
    if (fails.length) assert.fail(fails.join("\n"));
  });
}

async function noUnhandled(fn) {
  const seen = [];
  const h = (e) => seen.push(e);
  process.on("unhandledRejection", h);
  let out;
  try { out = await fn(); await settle(); }
  finally { process.off("unhandledRejection", h); }
  eq(seen.map((e) => e?.message || String(e)), []);
  return out;
}

class ProtoMovements {
  constructor(opts = {}) {
    this.canDig = opts.canDig ?? true;
    this.allow1by1towers = opts.allow1by1towers ?? true;
    this.allowParkour = opts.allowParkour ?? true;
    this.maxDropDown = opts.maxDropDown ?? 4;
  }
  getMoveDiagonal() { return [[1, 1]]; }
}
class ProtoPathfinder {
  constructor(m0) { this.movements = m0; this.calls = []; this.goals = []; }
  setMovements(m) { this.movements = m; this.calls.push(m); return `set:${this.calls.length}`; }
  setGoal(g) { this.goals.push(g); }
}
const protoClean = (m, maxDrop) => {
  eq(own(m, "getMoveDiagonal"), false, "own getMoveDiagonal stub cemented");
  assert.equal(m.getMoveDiagonal, ProtoMovements.prototype.getMoveDiagonal, "getMoveDiagonal identity");
  eq([m.canDig, m.allow1by1towers, m.allowParkour, m.maxDropDown], [true, true, true, maxDrop]);
};
const pfClean = (pf) => {
  eq(own(pf, "setMovements"), false, "own setMovements stub cemented");
  assert.equal(pf.setMovements, ProtoPathfinder.prototype.setMovements, "setMovements identity");
};
const snap = (m) => ({ canDig: m.canDig, towers: m.allow1by1towers, parkour: m.allowParkour, drop: m.maxDropDown, diag: m.getMoveDiagonal() });
const LOCKED_2 = { canDig: false, towers: false, parkour: false, drop: 2, diag: undefined };
const dataProp = (o, k, want) => {
  const d = Object.getOwnPropertyDescriptor(o, k);
  assert.ok(d, `${k} descriptor missing`);
  eq([d.get, d.writable, o[k]], [undefined, true, want], `${k} not a writable data property`);
};
const terrain = (solid = [], extra = []) => {
  const cells = new Map(solid.map(([x, y, z]) => [`${x},${y},${z}`, "grass_block"]));
  for (const [x, y, z, name] of extra) cells.set(`${x},${y},${z}`, name);
  const blockAt = (p) => {
    const name = cells.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || "air";
    return { name, boundingBox: /^(air|lava|water)$/.test(name) ? "empty" : "block", waterlogged: false };
  };
  const set = (x, y, z, name) => { const k = `${x},${y},${z}`; if (name === "air") cells.delete(k); else cells.set(k, name); };
  return { blockAt, set };
};
function mkBot(pf, blockAt = () => null, pos = v(300.5, 70, 200.5)) {
  const bot = new EventEmitter();
  Object.assign(bot, {
    pathfinder: pf, blockAt, entity: { position: pos, velocity: v(0, 0, 0), height: 1.8, onGround: true },
    heldItem: { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 },
    dig: async () => { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; },
    setControlState: () => {}, clearControlStates: () => {},
  });
  return bot;
}

const WALL_SOLID = [[300, 69, 200], [300, 69, 201], [301, 69, 201], [302, 69, 201], [301, 69, 200], [301, 70, 200], [301, 71, 200], [303, 66, 199]];
const WALL_EXTRA = [[301, 69, 202, "lava"]];
const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
function plan(bot, m, goal, start = { x: 300, y: 70, z: 200 }) {
  const key = (p) => `${p.x},${p.y},${p.z}`;
  const q = [[start, []]], seen = new Set([key(start)]);
  const push = (path, n) => { const k = key(n); if (seen.has(k)) return;
    if (!P.moldPathCellBad(bot, n.x, n.y, n.z)) { seen.add(k); q.push([n, path.concat(n)]); return; }
    if (m?.canDig === true) { seen.add(k); q.push([n, path.concat({ ...n, toBreak: [v(n.x, n.y - 1, n.z)] })]); } };
  while (q.length) {
    const [at, path] = q.shift();
    if (at.x === goal.x && at.y === goal.y && at.z === goal.z) return path;
    for (const [dx, dz] of ORTH) for (const dy of [0, 1, -1]) { if (dy < 0 && -dy > Number(m?.maxDropDown ?? 0)) continue; push(path, { x: at.x + dx, y: at.y + dy, z: at.z + dz }); }
    if (typeof m?.getMoveDiagonal === "function" && m.getMoveDiagonal()) for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) push(path, { x: at.x + dx, y: at.y, z: at.z + dz });
    if (m?.allowParkour === true) for (const [dx, dz, dy] of [[2, 0, 0], [2, 0, 1], [0, 2, 0], [0, 2, 1]]) push(path, { x: at.x + dx, y: at.y + dy, z: at.z + dz });
    if (m?.allow1by1towers === true) push(path, { x: at.x, y: at.y + 1, z: at.z });
  }
  return null;
}
async function runWallHop() {
  const tr = terrain(WALL_SOLID, WALL_EXTRA);
  const m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
  const budget = { count: 0, max: 2 }, flags = [], out = {};
  const res = await P.moldGoto(bot, { gotoBudget: budget, executeAction: async (_b, cmd) => {
    const m = pf.movements, goal = { x: Math.floor(cmd.x), y: Math.floor(cmd.y), z: Math.floor(cmd.z) };
    tuneFragile(bot);
    flags.push({ diag: m.getMoveDiagonal(), canDig: m.canDig, towers: m.allow1by1towers, parkour: m.allowParkour, drop: m.maxDropDown, ownDiag: own(m, "getMoveDiagonal") });
    const path = plan(bot, m, goal);
    out.path = path;
    out.safe = path ? P.moldPathUnsafeEdge(bot, path) === null : false;
    out.wet = path ? path.filter((n) => ["water", "lava"].includes(tr.blockAt(v(n.x, n.y, n.z)).name)).map((n) => `${n.x},${n.y},${n.z}`) : [];
    const free = plan(bot, new ProtoMovements(), goal);
    out.free = free ? P.moldPathUnsafeEdge(bot, free) : null;
    if (!path) return { ok: false, message: "no path" };
    bot.emit("path_update", { status: "success", path });
    if (path.length === 0) return { ok: false, message: "unsafe path" };
    bot.entity.position = v(cmd.x, cmd.y, cmd.z);
    return { ok: true, message: "arrived" };
  } }, { x: 302.5, y: 70, z: 201.5 }, {});
  return { res, budget, bot, pf, m0, flags, ...out };
}

describe("m2b41-qa", () => { before(() => process.on("warning", onWarn)); after(() => { process.off("warning", onWarn); assert.equal(warnings.length, 0, warnings.join("\n")); });
suite("[QA-1] strict tuneFragile inside runAction absorbed, descriptors restored", async (check) => {
  for (const drop of [4, 1, 0]) {
    await check(`locked accessor maxDropDown=${drop} and setMovements(mNew)`, async () => {
      const m0 = new ProtoMovements({ maxDropDown: drop }), pf = new ProtoPathfinder(m0), bot = mkBot(pf);
      const newDrop = drop === 0 ? 0 : 1, mNew = new ProtoMovements({ maxDropDown: newDrop });
      const during = {};
      const res = await P.moldGuardedGoto(bot, {}, async () => {
        const m = pf.movements;
        tuneFragile(bot);
        m.maxDropDown = 4; m.allowParkour = true; m.allow1by1towers = true; m.canDig = true;
        m.getMoveDiagonal = () => ["diag"]; pf.setMovements = () => "hijack";
        during.orig = snap(m0);
        during.wrapper = own(pf, "setMovements") && pf.setMovements !== ProtoPathfinder.prototype.setMovements && typeof pf.setMovements === "function";
        during.setRet = pf.setMovements(mNew);
        tuneFragile(bot);
        mNew.maxDropDown = 4; mNew.allowParkour = true; mNew.canDig = true; mNew.getMoveDiagonal = () => ["diag"];
        during.new = snap(mNew);
        return { ok: true };
      }, {});
      eq(res, { ok: true });
      eq(during.wrapper, true);
      eq(during.orig, { canDig: false, towers: false, parkour: false, drop: Math.min(drop, 2), diag: undefined });
      eq(during.setRet, "set:1");
      eq(during.new, { canDig: false, towers: false, parkour: false, drop: Math.min(newDrop, 1), diag: undefined });
      for (const [mm, d] of [[m0, drop], [mNew, newDrop]]) {
        eq([mm.canDig, mm.allow1by1towers, mm.allowParkour, mm.maxDropDown], [true, true, true, d]);
        eq(own(mm, "getMoveDiagonal"), false);
        for (const k of ["canDig", "allow1by1towers", "allowParkour", "maxDropDown"]) dataProp(mm, k, mm[k]);
        mm.maxDropDown = 3; eq(mm.maxDropDown, 3);
      }
      pfClean(pf);
      assert.equal(pf.movements, mNew);
      tuneFragile(bot);
      eq([mNew.maxDropDown, mNew.allowParkour, mNew.allow1by1towers, mNew.canDig], [4, true, true, true]);
      eq(m0.maxDropDown, 3);
    });
  }
  for (const kind of ["success", "unsafe", "timeout", "syncThrow", "asyncReject"]) {
    await check(`outcome ${kind} restores writable descriptors`, async () => {
      const tr = terrain([[300, 69, 200]]), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
      let inside = null;
      const res = await noUnhandled(() => P.moldGuardedGoto(bot, {}, () => {
        tuneFragile(bot);
        inside = snap(m0);
        m0.canDig = true;
        if (kind === "success") return { ok: true };
        if (kind === "unsafe") { bot.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] }); return { ok: true }; }
        if (kind === "timeout") return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
        if (kind === "syncThrow") throw Error("boom");
        return Promise.reject(Error("nope"));
      }, {}));
      eq(inside, LOCKED_2);
      if (kind === "success") eq(res, { ok: true });
      else if (kind === "unsafe") { eq([res.ok, res.reason], [false, "unsafe-route"]); assert.ok(res.unsafeEdge); }
      else if (kind === "timeout") eq(res, { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
      else if (kind === "syncThrow") eq(res, { ok: false, message: "boom" });
      else eq(res, { ok: false, message: "nope" });
      eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.maxDropDown], [true, true, true, 4]);
      eq(own(m0, "getMoveDiagonal"), false);
      pfClean(pf);
      tuneFragile(bot);
      eq([m0.maxDropDown, m0.allowParkour, m0.allow1by1towers], [4, true, true]);
      eq(bot.listenerCount("path_update"), 0);
    });
  }
});

suite("[QA-2] tuneFragile before planning: clean orthogonal wall route, unsafe edges fail closed", async (check) => {
  await check("wall/terrace hop plans orthogonally under the lock", async () => {
    const r = await runWallHop();
    eq(r.flags, [{ diag: undefined, canDig: false, towers: false, parkour: false, drop: 2, ownDiag: true }]);
    assert.equal(r.res.ok, true, JSON.stringify(r.res));
    assert.equal(r.res.moved, true);
    eq(r.safe, true, "moldPathUnsafeEdge rejected the clean orthogonal route");
    eq(r.wet, []);
    eq(r.path.map((n) => [n.x, n.y, n.z]), [[300, 70, 201], [301, 70, 201], [302, 70, 201]]);
    assert.ok(r.path.every((n) => !n.toBreak && !n.toPlace));
    assert.match(r.free, /toBreak|parkour/, "unlocked planner should try an unsafe shortcut");
    let prev = { x: 300, y: 70, z: 200 };
    for (const n of r.path) {
      const dx = n.x - prev.x, dy = n.y - prev.y, dz = n.z - prev.z;
      assert.ok(Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && Math.abs(dz) <= 1 && !(dx && dz), "non-orthogonal step");
      prev = n;
    }
    eq([r.budget.max, r.budget.count], [2, 1]);
    eq([r.bot.heldItem.name, r.bot.heldItem.used, r.bot.heldItem.durabilityUsed], ["iron_pickaxe", 0, 0]);
    eq(r.bot.listenerCount("path_update"), 0);
    protoClean(r.m0, 4); pfClean(r.pf);
    eq(r.bot.pathfinder.goals.length, 0);
  });
  await check("forced dy=-3 drop, dx=2 parkour and lava floor reject with zero listeners", async () => {
    const cases = [
      ["drop dy=-3", [{ x: 300, y: 70, z: 201 }, { x: 301, y: 70, z: 201 }, { x: 301, y: 67, z: 201 }], /parkour\/leap/],
      ["parkour dx=2", [{ x: 300, y: 70, z: 201 }, { x: 302, y: 70, z: 201 }], /parkour\/leap/],
      ["lava floor", [{ x: 300, y: 70, z: 201 }, { x: 301, y: 70, z: 201 }, { x: 301, y: 70, z: 202 }], /floor/],
    ];
    for (const [label, nodes, why] of cases) {
      const tr = terrain(WALL_SOLID, WALL_EXTRA), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
      const path = nodes.map((n) => ({ ...n }));
      const res = await P.moldGuardedGoto(bot, {}, () => { bot.emit("path_update", { status: "success", path }); return { ok: true }; }, {});
      eq([label, res.ok, res.reason, path.length, pf.goals.includes(null), bot.listenerCount("path_update")], [label, false, "unsafe-route", 0, true, 0]);
      assert.match(res.unsafeEdge, why, label);
      protoClean(m0, 4); pfClean(pf);
    }
  });
});

suite("[QA-3] overlapping hops, mid-life tuneFragile, cancel isolation", async (check) => {
  await check("same-bot overlap locks at count 2 and restores at 0", async () => {
    const tr = terrain(WALL_SOLID, WALL_EXTRA), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
    const rel = [], snaps = [];
    const exec = async () => {
      const m = pf.movements;
      tuneFragile(bot);
      m.maxDropDown = 4; m.allowParkour = true; m.canDig = true; m.getMoveDiagonal = () => ["x"]; pf.setMovements = () => "hijack";
      snaps.push(snap(m)); return new Promise((r) => rel.push(r));
    };
    const p1 = P.moldGuardedGoto(bot, {}, exec, {}), p2 = P.moldGuardedGoto(bot, {}, exec, {});
    await settle();
    eq(snaps, [LOCKED_2, LOCKED_2]);
    eq(bot.listenerCount("path_update"), 2);
    const seen = [], h = (e) => seen.push(e);
    process.on("unhandledRejection", h);
    try {
      bot.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      const r1 = await p1;
      eq([r1.ok, r1.reason], [false, "unsafe-route"]);
      eq([m0.canDig, m0.allowParkour, m0.allow1by1towers, m0.maxDropDown], [false, false, false, 2]);
      eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [true, true]);
      eq(bot.listenerCount("path_update"), 1);
      tuneFragile(bot);
      eq(snap(m0), LOCKED_2);
      bot.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      const r2 = await p2;
      eq([r2.ok, r2.reason], [false, "unsafe-route"]);
      eq(bot.listenerCount("path_update"), 0);
      eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.maxDropDown], [true, true, true, 4]);
      eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [false, false]);
      tuneFragile(bot);
      eq([m0.maxDropDown, m0.allowParkour], [4, true]);
      rel.forEach((r) => r({ ok: true }));
      await settle();
    } finally { process.off("unhandledRejection", h); }
    eq(seen.map((e) => e?.message || String(e)), []);
    eq([m0.maxDropDown, own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [4, false, false]);
  });
  await check("shared movements: cancel hop1 only, lock survives count 2 -> 1", async () => {
    const tr = terrain(WALL_SOLID, WALL_EXTRA), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0);
    const botA = mkBot(pf, tr.blockAt), botB = mkBot(pf, tr.blockAt);
    const relA = [], relB = [], seen = [];
    const p1 = P.moldGuardedGoto(botA, {}, async () => new Promise((r) => relA.push(r)), {});
    const p2 = P.moldGuardedGoto(botB, {}, async () => { tuneFragile(botB); return new Promise((r) => relB.push(r)); }, {});
    await settle();
    eq([relA.length, relB.length], [1, 1]);
    tuneFragile(botA);
    eq([m0.canDig, m0.allowParkour, m0.allow1by1towers, m0.maxDropDown], [false, false, false, 2]);
    const h = (e) => seen.push(e);
    process.on("unhandledRejection", h);
    try {
      botA.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      const r1 = await p1;
      eq([r1.ok, r1.reason], [false, "unsafe-route"]);
      eq([botA.listenerCount("path_update"), botB.listenerCount("path_update")], [0, 1]);
      tuneFragile(botA); tuneFragile(botB);
      eq([m0.canDig, m0.allowParkour, m0.allow1by1towers, m0.maxDropDown], [false, false, false, 2]);
      eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [true, true]);
      relB[0]({ ok: true });
      const r2 = await p2;
      eq(r2, { ok: true });
      eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.maxDropDown], [true, true, true, 4]);
      eq([own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [false, false]);
      tuneFragile(botA);
      eq([m0.maxDropDown, m0.allowParkour, m0.allow1by1towers], [4, true, true]);
      relA[0]({ ok: false });
      await settle();
    } finally { process.off("unhandledRejection", h); }
    eq(seen.map((e) => e?.message || String(e)), []);
    eq([m0.maxDropDown, own(m0, "getMoveDiagonal"), own(pf, "setMovements"), botB.listenerCount("path_update")], [4, false, false, 0]);
  });
  await check("Promise.all on two bots keeps per-bot locks and restores", async () => {
    const tA = terrain(WALL_SOLID, WALL_EXTRA), tB = terrain(WALL_SOLID, WALL_EXTRA);
    const a0 = new ProtoMovements({ maxDropDown: 4 }), b0 = new ProtoMovements({ maxDropDown: 2 });
    const pfA = new ProtoPathfinder(a0), pfB = new ProtoPathfinder(b0);
    const botA = mkBot(pfA, tA.blockAt), botB = mkBot(pfB, tB.blockAt), rel = [], snaps = [];
    const go = (bot, pf) => P.moldGuardedGoto(bot, {}, async () => { tuneFragile(bot); snaps.push(snap(pf.movements)); return new Promise((r) => rel.push(r)); }, {});
    const p1 = go(botA, pfA), p2 = go(botB, pfB);
    await settle();
    eq(snaps, [LOCKED_2, LOCKED_2]);
    try {
      botA.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      botB.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      const [rA, rB] = await Promise.all([p1, p2]);
      eq([rA.reason, rB.reason], ["unsafe-route", "unsafe-route"]);
      eq([a0.maxDropDown, b0.maxDropDown], [4, 2]);
      eq([own(a0, "getMoveDiagonal"), own(b0, "getMoveDiagonal")], [false, false]);
      pfClean(pfA); pfClean(pfB);
      eq([botA.listenerCount("path_update"), botB.listenerCount("path_update")], [0, 0]);
    } finally { rel.forEach((r) => r({ ok: true })); await settle(); }
    eq([a0.maxDropDown, b0.maxDropDown], [4, 2]);
  });
});

suite("[QA-4] freeze, seal, non-configurable, minimal mocks, dynamic frozen setMovements", async (check) => {
  await check("frozen and sealed canDig=true fail closed before runAction", async () => {
    const proto = { canDig: true, allowParkour: true, getMoveDiagonal() { return [[1, 1]]; }, maxDropDown: 4 };
    const cases = [
      ["frozen own", Object.freeze({ canDig: true, allowParkour: true, maxDropDown: 4 })],
      ["frozen proto", Object.freeze(Object.create(proto))],
      ["sealed", Object.seal({ canDig: true, allowParkour: true, maxDropDown: 4 })],
    ];
    for (const [label, m] of cases) {
      const pf = new ProtoPathfinder(m), bot = mkBot(pf);
      let runs = 0;
      const res = await P.moldGuardedGoto(bot, {}, async () => { runs += 1; return { ok: true }; }, {});
      eq([label, runs, res.ok, res.reason], [label, 0, false, "unsafe-route"]);
      assert.match(res.message, /frozen movements canDig=true/, label);
      eq(m.canDig, true);
      const d = Object.getOwnPropertyDescriptor(m, "canDig");
      if (d) eq([d.get, d.writable, d.configurable], [undefined, label !== "frozen own" ? true : false, false], label);
    }
  });
  await check("frozen canDig=false, frozen pf and non-configurables run without TypeError", async () => {
    const tr = terrain([[300, 69, 200]]);
    const mF = Object.freeze({ canDig: false, allowParkour: false, getMoveDiagonal() { return true; }, maxDropDown: 4 });
    let runs = 0;
    const r1 = await P.moldGuardedGoto(mkBot({ movements: mF, setGoal() {} }, tr.blockAt), {}, async () => { runs += 1; return { ok: true, message: "frozen-movements" }; }, {});
    eq([r1, runs], [{ ok: true, message: "frozen-movements" }, 1]);
    const m0 = new ProtoMovements(), frozenPf = Object.freeze({ movements: m0, setGoal() {}, setMovements() {} });
    const r2 = await P.moldGuardedGoto(mkBot(frozenPf), {}, async () => ({ ok: true, message: "frozen-pf" }), {});
    eq(r2, { ok: true, message: "frozen-pf" });
    eq([m0.canDig, m0.allowParkour, m0.allow1by1towers, m0.maxDropDown], [true, true, true, 4]);
    eq(own(m0, "getMoveDiagonal"), false);
    const mNC = { canDig: false, allow1by1towers: true, maxDropDown: 4 };
    Object.defineProperty(mNC, "getMoveDiagonal", { value: () => true, writable: false, configurable: false, enumerable: false });
    Object.defineProperty(mNC, "allowParkour", { value: true, writable: false, configurable: false, enumerable: true });
    const dDiag = Object.getOwnPropertyDescriptor(mNC, "getMoveDiagonal"), dPark = Object.getOwnPropertyDescriptor(mNC, "allowParkour");
    const pfNC = new ProtoPathfinder(mNC);
    const r3 = await P.moldGuardedGoto(mkBot(pfNC, tr.blockAt), {}, async () => ({ ok: true, message: "nc" }), {});
    eq(r3, { ok: true, message: "nc" });
    eq([mNC.canDig, mNC.allow1by1towers, mNC.allowParkour, mNC.maxDropDown], [false, true, true, 4]);
    eq(Object.getOwnPropertyDescriptor(mNC, "getMoveDiagonal"), dDiag);
    eq(Object.getOwnPropertyDescriptor(mNC, "allowParkour"), dPark);
    assert.equal(mNC.getMoveDiagonal, dDiag.value);
    pfClean(pfNC);
  });
  await check("minimal mocks gain no properties, no invented maxDropDown lock", async () => {
    const pfMin = { setGoal() {} }, botMin = mkBot(pfMin);
    const r1 = await P.moldGuardedGoto(botMin, {}, async () => ({ ok: true }), {});
    eq(r1, { ok: true });
    eq(Object.keys(pfMin), ["setGoal"]);
    eq(own(pfMin, "setMovements"), false);
    const mMin = { allowParkour: true }, pf2 = new ProtoPathfinder(mMin), bot2 = mkBot(pf2);
    let during = null;
    const r2 = await P.moldGuardedGoto(bot2, {}, async () => {
      during = { keys: Object.keys(mMin), parkour: mMin.allowParkour, drop: own(mMin, "maxDropDown"), canDig: own(mMin, "canDig"), diag: own(mMin, "getMoveDiagonal") };
      return { ok: true };
    }, {});
    eq(r2, { ok: true });
    eq(during, { keys: ["allowParkour"], parkour: false, drop: false, canDig: false, diag: false });
    eq(Object.keys(mMin), ["allowParkour"]);
    for (const k of ["canDig", "getMoveDiagonal", "maxDropDown", "allow1by1towers"]) eq(own(mMin, k), false, k);
    pfClean(pf2);
  });
  await check("dynamic setMovements(frozen canDig=true) is rejected without installing", async () => {
    const m0 = new ProtoMovements({ canDig: false }), pf = new ProtoPathfinder(m0), bot = mkBot(pf);
    const frozen = Object.freeze({ canDig: true });
    let caught = null, inside = null;
    const res = await P.moldGuardedGoto(bot, {}, async () => {
      inside = [m0.canDig, m0.maxDropDown, own(pf, "setMovements")];
      try { pf.setMovements(frozen); } catch (e) { caught = e; }
      return { ok: true, active: pf.movements === frozen, canDig: pf.movements.canDig };
    }, {});
    eq(inside, [false, 2, true]);
    assert.ok(caught, "frozen canDig=true movements installed without rejection");
    assert.match(caught.message, /unsafe-route/);
    eq([res.ok, res.active, res.canDig, pf.calls.length, pf.movements === m0], [true, false, false, 0, true]);
    eq([m0.canDig, m0.maxDropDown, own(m0, "getMoveDiagonal"), own(pf, "setMovements")], [false, 4, false, false]);
  });
});

suite("[QA-5] immutable git audit 885718e..3a29718, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const base = "885718e", author = "3a29718", lm = "agent/src/stages/overworld/lava-mold.js";
  await check("numstat, two hunks, frozen files, untouched functions, no portal import", async () => {
    const rows = git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["2", "2", lm]]);
    eq(Number(rows[0][0]) - Number(rows[0][1]), 0);
    assert.ok(Number(rows[0][0]) <= 20);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim(), lm);
    eq(git("diff", base, author, "--", "agent/test/"), "");
    const diff = git("diff", base, author, "--", lm).split("\n");
    eq(diff.filter((l) => l.startsWith("@@")).map((l) => l.match(/^@@ -\d+,\d+ \+\d+,\d+ @@/)[0]), ["@@ -1831,7 +1831,7 @@", "@@ -1847,7 +1847,7 @@"]);
    const added = diff.filter((l) => /^\+(?!\+\+)/.test(l)).map((l) => l.slice(1));
    const removed = diff.filter((l) => /^-(?!--)/.test(l)).map((l) => l.slice(1));
    eq([added.length, removed.length], [2, 2]);
    assert.match(added[0], /get: \(\) => value, set\(\) \{\}, configurable: true, enumerable: desc \? desc\.enumerable : true/);
    assert.match(added[1], /^    if \(typeof m\.maxDropDown === "number"\) patchProp\(m, "maxDropDown", Math\.min\(m\.maxDropDown, 1\)\);$/);
    assert.match(removed[0], /Object\.defineProperty\(obj, key, \{ value, writable: true/);
    assert.match(removed[1], /&& m\.maxDropDown > 1\) patchProp\(m, "maxDropDown", 1\);/);
    const anti = ["moldLocalFootingSafe", "moldLavaEdgeUnsafe", "moldStepCellBad", "moldPathCellBad", "moldPathUnsafeEdge", "onPath"];
    for (const line of [...added, ...removed]) for (const name of anti) eq(line.includes(name), false, `${name} touched: ${line}`);
    eq(added.filter((l) => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
    for (const file of ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/shoreline.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js"]) eq(git("diff", base, author, "--", file), "", file);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => `agent/src/${n}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const src = git("show", `${author}:${lm}`);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l) && /portal\.js/.test(l)), []);
    assert.doesNotMatch(src, /import\s*\(\s*["'][^"']*portal\.js/);
    assert.doesNotMatch(src, /from\s+["'][^"']*portal\.js/);
    eq(git("diff", "--check", base, author, "--", "agent/src/"), "");
  });
  await check("budget, wet/lava, iron durability, warnings, tuneFragile pin and self hygiene", async () => {
    const r = await runWallHop();
    eq([r.budget.max, r.budget.count <= 2, r.wet, r.bot.heldItem.used, r.bot.heldItem.durabilityUsed], [2, true, [], 0, 0]);
    eq(r.bot.heldItem.name, "iron_pickaxe");
    await settle();
    eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8");
    const n = self.split("\n").length - 1;
    assert.ok(n <= 500, `lines ${n} <= 500`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"));
    assert.doesNotMatch(self, /[ \t]+\n/);
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    const tune = ["m.maxDropDown = fragile ? 1 : inNether ? 2 : 4;", "m.allowParkour = !fragile && !inNether;", "m.allow1by1towers = !fragile && !inNether;", "m.allowFreeMotion = false;", "m.allowSprinting = false;", "m.lavaCost = 10000;", "m.liquidCost = inNether ? 10000 : 1000;"];
    const actions = git("show", `${author}:agent/src/actions.js`);
    for (const line of tune) { assert.ok(actions.includes(line), `actions.js drift: ${line}`); assert.ok(self.includes(line), `local tuneFragile drift: ${line}`); }
  });
}); });
