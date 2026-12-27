import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const url = new URL("../src/stages/overworld/lava-mold.js?m2b40qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  return id === url.href ? { ...mod, source: mod.source +
    `\nexport { withSafeMoldMovements, moldGuardedGoto, moldGoto, moldPathUnsafeEdge, moldPathCellBad, moldLocalFootingSafe, moldLavaEdgeUnsafe };` } : mod;
} });
const P = await import(url).finally(() => hook.deregister());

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
  eq(own(m, "getMoveDiagonal"), false, "own getMoveDiagonal stub left on movements");
  assert.equal(m.getMoveDiagonal, ProtoMovements.prototype.getMoveDiagonal, "getMoveDiagonal identity");
  eq([m.canDig, m.allow1by1towers, m.allowParkour, m.maxDropDown], [true, true, true, maxDrop]);
};
const pfClean = (pf) => {
  eq(own(pf, "setMovements"), false, "own setMovements stub left on pathfinder");
  assert.equal(pf.setMovements, ProtoPathfinder.prototype.setMovements, "setMovements identity");
};
const terrain = (solid = [], extra = []) => {
  const cells = new Map(solid.map(([x, y, z]) => [`${x},${y},${z}`, "grass_block"]));
  for (const [x, y, z, name] of extra) cells.set(`${x},${y},${z}`, name);
  const blockAt = (p) => {
    const name = cells.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || "air";
    return { name, boundingBox: name === "air" || name === "lava" || name === "water" ? "empty" : "block", waterlogged: false };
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

const SLOPE_SOLID = [[300, 69, 200], [301, 69, 200], [301, 69, 201], [302, 70, 200], [302, 70, 201]];
function slopePath(bot, pf, goal) {
  const start = { x: Math.floor(bot.entity.position.x), y: Math.floor(bot.entity.position.y), z: Math.floor(bot.entity.position.z) };
  const key = (p) => `${p.x},${p.y},${p.z}`;
  const q = [[start, []]], seen = new Set([key(start)]);
  const add = (at, n, path, seen, q, m) => {
    const k = key(n);
    if (seen.has(k)) return;
    const bad = P.moldPathCellBad(bot, n.x, n.y, n.z);
    if (!bad) { seen.add(k); q.push([n, path.concat(n)]); return; }
    if (m?.canDig === true) { seen.add(k); q.push([n, path.concat({ ...n, toBreak: [v(n.x, n.y - 1, n.z)] })]); }
  };
  while (q.length) {
    const [at, path] = q.shift();
    if (at.x === goal.x && at.y === goal.y && at.z === goal.z) return path;
    const m = pf.movements;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1, -1]) {
      if (dy < 0 && -dy > Number(m?.maxDropDown ?? 0)) continue;
      add(at, { x: at.x + dx, y: at.y + dy, z: at.z + dz }, path, seen, q, m);
    }
    const diag = typeof m?.getMoveDiagonal === "function" ? m.getMoveDiagonal() : undefined;
    if (diag) for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) add(at, { x: at.x + dx, y: at.y, z: at.z + dz }, path, seen, q, m);
    if (m?.allowParkour === true) for (const [dx, dz, dy] of [[2, 0, 0], [2, 0, 1], [0, 2, 0], [0, 2, 1]]) add(at, { x: at.x + dx, y: at.y + dy, z: at.z + dz }, path, seen, q, m);
    if (m?.allow1by1towers === true) add(at, { x: at.x, y: at.y + 1, z: at.z }, path, seen, q, m);
  }
  return null;
}
async function runSlopeHop() {
  const tr = terrain(SLOPE_SOLID, [[304, 70, 200, "lava"]]);
  const m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
  const budget = { count: 0, max: 2 }, flags = [], out = {};
  const res = await P.moldGoto(bot, { gotoBudget: budget, executeAction: async (_b, cmd) => {
    const m = pf.movements;
    flags.push({ diag: m.getMoveDiagonal(), canDig: m.canDig, towers: m.allow1by1towers, parkour: m.allowParkour, drop: m.maxDropDown, ownDiag: own(m, "getMoveDiagonal") });
    const path = slopePath(bot, pf, { x: Math.floor(cmd.x), y: Math.floor(cmd.y), z: Math.floor(cmd.z) });
    out.path = path && path.map((n) => ({ x: n.x, y: n.y, z: n.z, toBreak: n.toBreak, toPlace: n.toPlace }));
    out.safe = path ? P.moldPathUnsafeEdge(bot, path) === null : false;
    out.wet = path ? path.filter((n) => ["water", "lava"].includes(tr.blockAt(v(n.x, n.y, n.z)).name)).map((n) => `${n.x},${n.y},${n.z}`) : [];
    if (!path) return { ok: false, message: "no path" };
    bot.emit("path_update", { status: "success", path });
    out.canceled = path.length === 0;
    if (out.canceled) return { ok: false, message: "unsafe path" };
    bot.entity.position = v(cmd.x, cmd.y, cmd.z);
    return { ok: true, message: "arrived" };
  } }, { x: 302.5, y: 71, z: 201.5 }, {});
  return { res, budget, bot, pf, m0, flags, ...out };
}

describe("m2b40-qa", () => { before(() => process.on("warning", onWarn)); after(() => { process.off("warning", onWarn); assert.equal(warnings.length, 0, warnings.join("\n")); });
suite("[QA-1] prototype movements, setMovements sequence, outcomes and frozen canDig hook", async (check) => {
  await check("setMovements sequence m1/m1/m2(0)/null and return values", async () => {
    const m0 = new ProtoMovements(), m1 = new ProtoMovements(), m2 = new ProtoMovements({ maxDropDown: 0 });
    const pf = new ProtoPathfinder(m0), bot = mkBot(pf), seen = [];
    const res = await P.moldGuardedGoto(bot, {}, async () => {
      const m = pf.movements;
      seen.push([m.getMoveDiagonal(), m.canDig, m.allow1by1towers, m.allowParkour, m.maxDropDown]);
      const out = [pf.setMovements(m1), pf.setMovements(m1), pf.setMovements(m2)];
      seen.push([m1.getMoveDiagonal(), m1.canDig, m1.allow1by1towers, m1.allowParkour, m1.maxDropDown]);
      seen.push([m2.getMoveDiagonal(), m2.canDig, m2.allow1by1towers, m2.allowParkour, m2.maxDropDown]);
      out.push(pf.setMovements(null));
      return { ok: true, out };
    }, { type: "goto" });
    eq(res, { ok: true, out: ["set:1", "set:2", "set:3", "set:4"] });
    eq(seen, [[undefined, false, false, false, 2], [undefined, false, false, false, 2], [undefined, false, false, false, 0]]);
    eq(pf.calls, [m1, m1, m2, null]);
    assert.equal(pf.movements, null);
    protoClean(m0, 4); protoClean(m1, 4); protoClean(m2, 0); pfClean(pf);
    eq(bot.listenerCount("path_update"), 0);
  });
  await check("origSet throw and all outcomes restore before return", async () => {
    for (const kind of ["success", "unsafe", "refusal", "timeout", "syncThrow", "asyncReject"]) {
      const tr = terrain([[300, 69, 200]]), m0 = new ProtoMovements(), m1 = new ProtoMovements();
      const pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt), p1 = [{ x: 301, y: 70, z: 200 }];
      const res = await noUnhandled(() => P.moldGuardedGoto(bot, {}, () => {
        pf.setMovements(m1);
        if (kind === "success") return { ok: true, message: "ok" };
        if (kind === "unsafe") { bot.emit("path_update", { status: "success", path: p1 }); return { ok: true }; }
        if (kind === "refusal") return { ok: false, reason: "refusal", message: "no" };
        if (kind === "timeout") return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
        if (kind === "syncThrow") throw Error("boom");
        return Promise.reject(Error("nope"));
      }, { type: "goto" }));
      if (kind === "unsafe") { eq([res.ok, res.reason], [false, "unsafe-route"]); assert.ok(res.unsafeEdge); eq(p1.length, 0); }
      else if (kind === "success") eq(res, { ok: true, message: "ok" });
      else if (kind === "refusal") eq(res, { ok: false, reason: "refusal", message: "no" });
      else if (kind === "timeout") eq(res, { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
      else if (kind === "syncThrow") eq(res, { ok: false, message: "boom" });
      else eq(res, { ok: false, message: "nope" });
      protoClean(m0, 4); protoClean(m1, 4); pfClean(pf);
      eq(bot.listenerCount("path_update"), 0);
    }
    const m0 = new ProtoMovements(), m1 = new ProtoMovements(), pf = new ProtoPathfinder(m0);
    const original = function () { throw Error("set boom"); };
    pf.setMovements = original;
    const bot = mkBot(pf);
    const res = await P.moldGuardedGoto(bot, {}, async () => { pf.setMovements(m1); return { ok: true }; }, {});
    eq(res, { ok: false, message: "set boom" });
    assert.equal(pf.setMovements, original);
    eq(own(pf, "setMovements"), true);
    protoClean(m0, 4); protoClean(m1, 4);
  });
  await check("frozen canDig=true via setMovements must not silently activate", async () => {
    const m0 = new ProtoMovements({ canDig: false }), pf = new ProtoPathfinder(m0), bot = mkBot(pf);
    const frozen = Object.freeze({ canDig: true });
    let active = false;
    const res = await P.moldGuardedGoto(bot, {}, async () => {
      try { pf.setMovements(frozen); } catch { return { ok: false, reason: "unsafe-route", message: "rejected" }; }
      active = pf.movements === frozen && pf.movements.canDig === true;
      return { ok: true };
    }, { type: "goto" });
    assert.equal(active, false, "frozen canDig=true movements silently installed as active movements");
    assert.ok(res?.ok === false || active === false);
  });
});

suite("[QA-2] stepped grass slope orthogonal detour and unsafe cached path_update rejection", async (check) => {
  await check("orthogonal non-digging path succeeds via moldGoto", async () => {
    const r = await runSlopeHop();
    eq(r.flags, [{ diag: undefined, canDig: false, towers: false, parkour: false, drop: 2, ownDiag: true }]);
    assert.equal(r.res.ok, true, JSON.stringify(r.res));
    assert.equal(r.res.moved, true);
    assert.equal(r.safe, true, "moldPathUnsafeEdge rejected clean orthogonal path");
    assert.equal(r.canceled, false);
    eq(r.wet, []);
    eq(r.path.map((n) => [n.x, n.y, n.z]), [[301, 70, 200], [302, 71, 200], [302, 71, 201]]);
    assert.ok(r.path.every((n) => !n.toBreak && !n.toPlace));
    let prev = { x: 300, y: 70, z: 200 };
    for (const n of r.path) {
      const dx = n.x - prev.x, dy = n.y - prev.y, dz = n.z - prev.z;
      assert.ok(Math.abs(dx) <= 1 && Math.abs(dy) <= 1 && Math.abs(dz) <= 1 && !(dx && dz), "non-orthogonal path step");
      prev = n;
    }
    eq([r.budget.max, r.budget.count <= 2, r.budget.count], [2, true, 1]);
    eq([r.bot.heldItem.used, r.bot.heldItem.durabilityUsed], [0, 0]);
    eq(r.bot.listenerCount("path_update"), 0);
    protoClean(r.m0, 4); pfClean(r.pf);
    assert.equal(r.bot.pathfinder.goals.length, 0);
  });
  await check("diagonal, toBreak/toPlace, parkour/leap and lava edge are rejected", async () => {
    const cases = [
      ["side floor", null, [{ x: 301, y: 70, z: 201 }], /side .*floor/],
      ["side body", (tr) => { tr.set(300, 69, 201, "grass_block"); tr.set(300, 70, 201, "grass_block"); }, [{ x: 301, y: 70, z: 201 }], /side .*body/],
      ["toBreak", null, [{ x: 301, y: 70, z: 200, toBreak: [v(301, 69, 200)] }], /toBreak\/toPlace/],
      ["toPlace", null, [{ x: 301, y: 70, z: 200, toPlace: [v(301, 69, 200)] }], /toBreak\/toPlace/],
      ["parkour", null, [{ x: 302, y: 71, z: 200 }], /parkour\/leap/],
      ["lava edge", (tr) => { tr.set(301, 69, 200, "lava"); }, [{ x: 301, y: 70, z: 200 }], /floor/],
    ];
    for (const [label, mutate, nodes, why] of cases) {
      const tr = terrain(SLOPE_SOLID, [[304, 70, 200, "lava"]]);
      if (mutate) mutate(tr);
      const m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
      const path = nodes.map((n) => ({ ...n, ...(n.toBreak ? { toBreak: [...n.toBreak] } : {}), ...(n.toPlace ? { toPlace: [...n.toPlace] } : {}) }));
      const res = await P.moldGuardedGoto(bot, {}, () => {
        bot.emit("path_update", { status: "success", path });
        return { ok: true };
      }, { type: "goto" });
      eq([label, res.ok, res.reason, path.length, pf.goals.includes(null), bot.listenerCount("path_update")],
        [label, false, "unsafe-route", 0, true, 0]);
      assert.match(res.unsafeEdge, why, label);
      protoClean(m0, 4); pfClean(pf);
    }
  });
});

suite("[QA-3] double unsafe update, timeout, overlapping cancelled hops and bot isolation", async (check) => {
  await check("two unsafe path_updates cancel while actionP pending and restore immediately", async () => {
    const tr = terrain([[300, 69, 200]]), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
    const p1 = [{ x: 301, y: 70, z: 200 }], p2 = [{ x: 302, y: 70, z: 200 }], release = [];
    const res = await P.moldGuardedGoto(bot, {}, async () => {
      bot.emit("path_update", { status: "success", path: p1 });
      bot.emit("path_update", { status: "partial", path: p2 });
      return new Promise((r) => release.push(r));
    }, { type: "goto" });
    eq([res.ok, res.reason, p1.length, p2.length, bot.listenerCount("path_update")], [false, "unsafe-route", 0, 0, 0]);
    assert.ok(pf.goals.includes(null));
    protoClean(m0, 4); pfClean(pf);
    release.forEach((r) => r({ ok: true })); await settle();
    protoClean(m0, 4); pfClean(pf);
  });
  await check("timeout outcome preserves fail message and restores", async () => {
    const m0 = new ProtoMovements(), m1 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf);
    const res = await P.moldGuardedGoto(bot, {}, async () => { pf.setMovements(m1); return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" }; }, {});
    eq(res, { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
    protoClean(m0, 4); protoClean(m1, 4); pfClean(pf); eq(bot.listenerCount("path_update"), 0);
  });
  await check("overlapping cancelled hops on one bot leave no cemented stubs", async () => {
    const tr = terrain([[300, 69, 200]]), m0 = new ProtoMovements(), pf = new ProtoPathfinder(m0), bot = mkBot(pf, tr.blockAt);
    const releases = [];
    const exec = async () => new Promise((r) => releases.push(r));
    const p1 = P.moldGuardedGoto(bot, {}, exec, { type: "goto" });
    const p2 = P.moldGuardedGoto(bot, {}, exec, { type: "goto" });
    await settle();
    eq(releases.length, 2);
    const seen = [], h = (e) => seen.push(e);
    process.on("unhandledRejection", h);
    let r1, r2;
    try {
      bot.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      r1 = await p1;
      eq([r1.ok, r1.reason], [false, "unsafe-route"]);
      bot.emit("path_update", { status: "success", path: [{ x: 301, y: 70, z: 200 }] });
      r2 = await p2;
      eq([r2.ok, r2.reason], [false, "unsafe-route"]);
      eq([releases.length, bot.listenerCount("path_update")], [2, 0]);
      protoClean(m0, 4); pfClean(pf);
    } finally {
      releases.forEach((r) => r({ ok: true }));
      await settle();
      process.off("unhandledRejection", h);
    }
    eq(seen.map((e) => e?.message || String(e)), []);
    protoClean(m0, 4); pfClean(pf);
  });
  await check("two bots in Promise.all isolate seen/restores", async () => {
    const tA = terrain([[300, 69, 200]]), tB = terrain([[300, 69, 200]]);
    const mA0 = new ProtoMovements({ maxDropDown: 4 }), mB0 = new ProtoMovements({ maxDropDown: 2 });
    const mA1 = new ProtoMovements(), mB1 = new ProtoMovements();
    const pfA = new ProtoPathfinder(mA0), pfB = new ProtoPathfinder(mB0);
    const botA = mkBot(pfA, tA.blockAt), botB = mkBot(pfB, tB.blockAt), releases = [];
    const go = (bot, pf, m1, p) => P.moldGuardedGoto(bot, {}, async () => {
      pf.setMovements(m1);
      bot.emit("path_update", { status: "success", path: p });
      return new Promise((r) => releases.push(r));
    }, { type: "goto" });
    const p1 = [{ x: 301, y: 70, z: 200 }], p2 = [{ x: 301, y: 70, z: 200 }];
    try {
      const [rA, rB] = await Promise.all([go(botA, pfA, mA1, p1), go(botB, pfB, mB1, p2)]);
      eq([rA.reason, rB.reason, p1.length, p2.length], ["unsafe-route", "unsafe-route", 0, 0]);
      protoClean(mA0, 4); protoClean(mA1, 4); protoClean(mB0, 2); protoClean(mB1, 4);
      pfClean(pfA); pfClean(pfB);
      eq([botA.listenerCount("path_update"), botB.listenerCount("path_update")], [0, 0]);
    } finally { releases.forEach((r) => r({ ok: true })); await settle(); }
    protoClean(mA0, 4); protoClean(mB0, 2);
  });
});

suite("[QA-4] exact own descriptor, minimal mocks, frozen and non-configurable properties", async (check) => {
  await check("pre-existing own getMoveDiagonal identity and descriptor survive", async () => {
    const m0 = new ProtoMovements(), fn = function tagged() { return [[1, 0]]; };
    Object.defineProperty(m0, "getMoveDiagonal", { value: fn, writable: false, configurable: true, enumerable: false });
    const before = Object.getOwnPropertyDescriptor(m0, "getMoveDiagonal");
    const pf = new ProtoPathfinder(m0), bot = mkBot(pf);
    let inside = null;
    const res = await P.moldGuardedGoto(bot, {}, async () => { inside = m0.getMoveDiagonal; return { ok: true }; }, {});
    eq(res, { ok: true });
    assert.equal(inside(), undefined);
    assert.equal(m0.getMoveDiagonal, fn);
    eq(Object.getOwnPropertyDescriptor(m0, "getMoveDiagonal"), before);
    eq([m0.canDig, m0.maxDropDown], [true, 4]);
  });
  await check("minimal mocks gain no properties", async () => {
    const pfMin = { setGoal() {} }, botMin = mkBot(pfMin);
    const r1 = await P.moldGuardedGoto(botMin, {}, async () => ({ ok: true }), {});
    eq(r1, { ok: true });
    eq(Object.keys(pfMin), ["setGoal"]);
    eq(own(pfMin, "setMovements"), false);
    const mMin = { allowParkour: true }, pf2 = new ProtoPathfinder(mMin), bot2 = mkBot(pf2);
    let during = null;
    const r2 = await P.moldGuardedGoto(bot2, {}, async () => { during = { keys: Object.keys(mMin), parkour: mMin.allowParkour }; return { ok: true }; }, {});
    eq(r2, { ok: true });
    eq(during, { keys: ["allowParkour"], parkour: false });
    eq(Object.keys(mMin), ["allowParkour"]);
    for (const k of ["canDig", "getMoveDiagonal", "maxDropDown", "allow1by1towers"]) eq(own(mMin, k), false, k);
    pfClean(pf2);
  });
  await check("frozen movements canDig=true own and proto fail closed without run", async () => {
    for (const mode of ["own", "proto"]) {
      let m;
      if (mode === "own") m = Object.freeze({ canDig: true, allowParkour: true, maxDropDown: 4 });
      else { const proto = { canDig: true, allowParkour: true, getMoveDiagonal() { return [[1, 1]]; }, maxDropDown: 4 }; m = Object.freeze(Object.create(proto)); }
      const pf = new ProtoPathfinder(m), bot = mkBot(pf);
      let runs = 0;
      const res = await P.moldGuardedGoto(bot, {}, async () => { runs += 1; return { ok: true }; }, {});
      eq([mode, runs, res.ok, res.reason], [mode, 0, false, "unsafe-route"]);
      assert.match(res.message, /frozen movements canDig=true/);
      eq(m.canDig, true);
      eq(Object.keys(m), mode === "own" ? ["canDig", "allowParkour", "maxDropDown"] : []);
    }
  });
  await check("frozen movements canDig=false runs, frozen pf and non-configurables do not throw", async () => {
    const mFrozen = Object.freeze({ canDig: false, allowParkour: false, getMoveDiagonal() { return true; }, maxDropDown: 4 });
    const pf = { movements: mFrozen, setGoal() {} }, bot = mkBot(pf);
    let runs = 0;
    const r1 = await P.moldGuardedGoto(bot, {}, async () => { runs += 1; return { ok: true }; }, {});
    eq([r1.ok, runs], [true, 1]);
    const m0 = new ProtoMovements(), frozenPf = Object.freeze({ movements: m0, setGoal() {}, setMovements() {} });
    const r2 = await P.moldGuardedGoto(mkBot(frozenPf), {}, async () => ({ ok: true, message: "frozen-pf" }), {});
    eq(r2, { ok: true, message: "frozen-pf" });
    protoClean(m0, 4);
    const mNC = { canDig: true, allow1by1towers: true, maxDropDown: 4 };
    Object.defineProperty(mNC, "getMoveDiagonal", { value: () => true, writable: false, configurable: false, enumerable: false });
    Object.defineProperty(mNC, "allowParkour", { value: true, writable: false, configurable: false, enumerable: true });
    const dDiag = Object.getOwnPropertyDescriptor(mNC, "getMoveDiagonal");
    const dPark = Object.getOwnPropertyDescriptor(mNC, "allowParkour");
    const pfNC = new ProtoPathfinder(mNC);
    const r3 = await P.moldGuardedGoto(mkBot(pfNC), {}, async () => ({ ok: true, message: "nc" }), {});
    eq(r3, { ok: true, message: "nc" });
    eq([mNC.canDig, mNC.allow1by1towers, mNC.maxDropDown], [true, true, 4]);
    eq(Object.getOwnPropertyDescriptor(mNC, "getMoveDiagonal"), dDiag);
    eq(Object.getOwnPropertyDescriptor(mNC, "allowParkour"), dPark);
    assert.equal(mNC.getMoveDiagonal, dDiag.value);
    eq(own(mNC, "canDig"), true);
    pfClean(pfNC);
  });
});

suite("[QA-5] immutable git audit 57f7888..103e18b, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url);
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const base = "57f7888", author = "103e18b", lm = "agent/src/stages/overworld/lava-mold.js";
  await check("numstat, frozen files, untouched functions and anti-lava files", async () => {
    const rows = git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["37", "3", lm]]);
    assert.ok(Number(rows[0][0]) - Number(rows[0][1]) <= 35);
    eq(Number(rows[0][0]) - Number(rows[0][1]), 34);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim(), lm);
    eq(git("diff", base, author, "--", "agent/test/"), "");
    const untouched = [
      "agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/shoreline.js",
      "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js",
    ];
    for (const file of untouched) eq(git("diff", base, author, "--", file), "", file);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => `agent/src/${n}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const srcDiff = git("diff", "-U0", base, author, "--", lm);
    const hunks = srcDiff.split("\n").filter((l) => l.startsWith("@@"));
    eq(hunks.map((h) => h.match(/^@@ [^@]+ @@/)[0]), ["@@ -1827 +1827,30 @@", "@@ -1832,2 +1861,7 @@"]);
    const added = srcDiff.split("\n").filter((l) => /^\+(?!\+\+)/.test(l));
    eq(added.length, 37);
    eq(added.filter((l) => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
    const src = readFileSync(new URL(`../../${lm}`, import.meta.url), "utf8");
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l) && /portal\.js/.test(l)), []);
    assert.doesNotMatch(src, /import\s*\(\s*["'][^"']*portal\.js/);
    assert.doesNotMatch(src, /from\s+["'][^"']*portal\.js/);
    eq(git("diff", "--check", base, author, "--", "agent/src/"), "");
  });
  await check("budget, wet/lava, iron durability, warnings and self hygiene", async () => {
    const r = await runSlopeHop();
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
  });
}); });
