// m2b37-qa adversarial suite for pinned author range 690671c..fd259f4 (TEMP_SAME_FAMILY_QA)
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import Block from "prismarine-block";
import { Vec3 } from "vec3";

const portalUrl = new URL("../src/stages/overworld/portal.js?m2b37-qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== portalUrl.href) return mod;
  return { ...mod, source: mod.source + `\n    export { scoutGoto, scoutPathUnsafe };` };
} });
const P = await import(portalUrl).finally(() => hook.deregister());
const reg = Registry("1.21.1"), B = Block(reg), v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, cache = new Map();
const mk = n => { if (!cache.has(n)) { const def = reg.blocksByName[n], b = B.fromStateId(def.defaultState, 0); b.skyLight = n === "air" ? 15 : 0; cache.set(n, b); } return cache.get(n); };
const air = mk("air"), grass = mk("grass_block"), stone = mk("stone");
const WET = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const wet = b => !b || WET.test(String(b.name || "").replace(/^minecraft:/, "")) || b.isWaterlogged === true || b.getProperties?.()?.waterlogged === true;
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await flush(); };

class ProtoMovements {
  constructor(canDig = true) { this.canDig = canDig; }
  getMoveDiagonal(node, dir) { return { x: dir.x, y: dir.y ?? 0, z: dir.z }; }
}
class ProtoPathfinder {
  constructor(movements) { this.movements = movements; this.returns = []; }
  setMovements(m) { this.movements = m; const out = { set: m }; this.returns.push(out); return out; }
  setGoal(g) { this.goal = g; }
}

function scene(opts) {
  const x = opts.x, y = opts.y, z = opts.z, bot = new EventEmitter(), stops = [], entries = [], unexpected = [], controls = [], moves = [];
  const iron = { name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 }, items = [iron, { name: "cobblestone", count: 8 }];
  const budget = opts.budget ?? { count: 0, used: 0, max: 2 };
  const m0 = opts.movements ?? (opts.plainMovements ? { canDig: true } : new ProtoMovements(true));
  const overrides = new Map(), base = opts.base ?? ((bx, by, bz) => by <= y - 1 ? grass : air);
  const read = p => { const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z), k = `${bx},${by},${bz}`; return overrides.has(k) ? overrides.get(k) : base(bx, by, bz); };
  let pf;
  if (opts.pfFactory) pf = opts.pfFactory(m0, stops, bot);
  else if (opts.plainPf) pf = { movements: m0, goal: null, setGoal(g) { this.goal = g; stops.push([g, bot.listenerCount("path_update")]); } };
  else { pf = new ProtoPathfinder(m0); pf.setGoal = g => { try { pf.goal = g; } catch { /* frozen pf */ } stops.push([g, bot.listenerCount("path_update")]); }; }
  Object.assign(bot, {
    registry: reg, world: { getColumn: () => null }, entities: {}, players: {}, health: 20, food: 20, heldItem: iron, _toolLock: false,
    entity: { position: v(x + 0.5, y, z + 0.5), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    inventory: { slots: [], items: () => items }, time: { timeOfDay: 6000 }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    blockAt: read, clearControlStates() { controls.push("clear"); }, pathfinder: pf,
  });
  const a = { bot, pf, m0, iron, items, budget, stops, entries, unexpected, controls, moves, overrides, x, y, z,
    ctx: { bot, state: { memory: {} }, mcData: reg, gotoBudget: budget, log() {} } };
  a.set = (bx, by, bz, b) => overrides.set(`${bx},${by},${bz}`, typeof b === "string" ? mk(b) : b);
  a.exec = fn => { a.ctx.executeAction = (_, cmd) => {
    if (cmd?.type !== "goto") unexpected.push(cmd?.type);
    moves.push({ ...cmd, listeners: bot.listenerCount("path_update"), canDig: m0.canDig });
    return fn(cmd);
  }; };
  a.enter = p => { const bx = Math.floor(p.x), by = Math.floor(p.y), bz = Math.floor(p.z); for (const dy of [-1, 0, 1]) if (wet(read(v(bx, by + dy, bz)))) entries.push(`${bx},${by},${bz}`); };
  a.verify = () => {
    eq([bot.listenerCount("path_update"), a.entries, a.unexpected, a.moves.every(m => m.canDig === false && m.listeners === 1), a.stops.every(([g]) => g === null)], [0, [], [], true, true]);
    eq([Number(iron.used) || 0, Number(iron.durabilityUsed) || 0], [0, 0]);
    eq([Number(budget.max ?? 2), Number(budget.count ?? budget.used ?? 0) <= 2, Number(budget.used ?? budget.count ?? 0) <= 2], [2, true, true]);
  };
  return a;
}

function restored(a, ms, Pf = ProtoPathfinder) {
  for (const m of ms) { eq(Object.hasOwn(m, "getMoveDiagonal"), false); eq(m.getMoveDiagonal({}, { x: 1, z: 1 }), { x: 1, y: 0, z: 1 }); }
  eq([Object.hasOwn(a.pf, "setMovements"), a.pf.setMovements === Pf.prototype.setMovements, a.m0.canDig], [false, true, true]);
}

function suite(title, run) {
  test(title, async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 1800000000000 });
    const errors = [], warnings = [], watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
    process.on("warning", watch); t.after(() => process.off("warning", watch));
    async function check(label, probe) {
      const scenes = [], make = opts => { const a = scene(opts); scenes.push(a); return a; };
      try { await probe(make); }
      catch (e) { errors.push(label + " -> " + e.message + " " + String(e.stack || "").split("\n").find(s => s.includes(import.meta.filename))); }
      finally { for (const a of scenes) { try { a.verify(); } catch (e) { errors.push(label + " verify -> " + e.message); } } }
    }
    await run(check, t); await flush(); eq(warnings, []);
    if (errors.length) assert.fail(errors.join("\n"));
  });
}

suite("[QA-1] proto descriptors, setMovements m1/m2/null hook and five outcomes", async check => {
  const X = 53, Y = 62, Z = -24, tgt = { x: X + 1, y: Y, z: Z + 1 };
  for (const mode of ["success", "unsafe-route", "refusal", "sync throw", "async reject"]) await check(mode, async make => {
    const a = make({ x: X, y: Y, z: Z }); a.set(X + 1, Y, Z, "stone");
    const m1 = new ProtoMovements(), m2 = new ProtoMovements(); let seen;
    a.exec(() => {
      const R = a.pf.returns;
      const r1 = a.pf.setMovements(m1), r1b = a.pf.setMovements(m1), r2 = a.pf.setMovements(m2);
      const rn = a.pf.setMovements(null), nullMov = a.pf.movements === null;
      const ru = a.pf.setMovements(undefined), undefMov = a.pf.movements === undefined;
      const r0 = a.pf.setMovements(a.m0);
      seen = [a.m0.getMoveDiagonal({}, { x: 1, z: 1 }), m1.getMoveDiagonal({}, { x: 1, z: 1 }), m2.getMoveDiagonal({}, { x: 1, z: 1 }),
        Object.hasOwn(a.m0, "getMoveDiagonal"), Object.hasOwn(m1, "getMoveDiagonal"), Object.hasOwn(m2, "getMoveDiagonal"), Object.hasOwn(a.pf, "setMovements"),
        r1 === R[0], r1b === R[1], r2 === R[2], rn === R[3], ru === R[4], r0 === R[5], rn?.set === null, ru?.set === undefined, nullMov, undefMov, a.pf.movements === a.m0];
      if (mode === "sync throw") throw new Error("sync boom");
      if (mode === "unsafe-route") { a.pathRef = [v(X + 1, Y, Z + 1)]; a.bot.emit("path_update", { status: "success", path: a.pathRef }); return Promise.resolve({ ok: false, message: "unsafe path" }); }
      if (mode === "refusal") return Promise.resolve({ ok: false, reason: "blocked", message: "refused" });
      if (mode === "success") { a.enter(v(X, Y, Z - 1)); a.bot.entity.position = v(X + 0.5, Y, Z - 0.5); }
      return Promise.resolve({ ok: true, message: "arrived" });
    });
    if (mode === "async reject") { a.ctx.control = { async exec(token, fn) { await fn(); throw new Error("async boom"); } }; a.ctx.token = { id: 1 }; }
    if (mode === "sync throw") await assert.rejects(P.scoutGoto(a.bot, a.ctx, { ...tgt, timeoutMs: 1000 }), /sync boom/);
    else if (mode === "async reject") await assert.rejects(P.scoutGoto(a.bot, a.ctx, { ...tgt, timeoutMs: 1000 }), /async boom/);
    else {
      const res = await P.scoutGoto(a.bot, a.ctx, { ...tgt, timeoutMs: 1000 });
      if (mode === "unsafe-route") { eq(res.reason, "unsafe-route"); assert.match(res.unsafeEdge, / side 54,-24$/); eq(a.pathRef.length, 0); }
      else if (mode === "refusal") eq([res.ok, res.reason], [false, "blocked"]);
      else eq(res.ok, true);
    }
    await settle();
    eq(seen, [undefined, undefined, undefined, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true]);
    restored(a, [a.m0, m1, m2]); eq(a.pf.movements, a.m0); a.verify();
  });
  await check("own descriptor dedupe on repeated setMovements(m1)", async make => {
    const a = make({ x: X, y: Y, z: Z }), m1 = new ProtoMovements();
    const orig = function (node, dir) { return { x: dir.x, y: 0, z: dir.z, own: true }; };
    Object.defineProperty(m1, "getMoveDiagonal", { value: orig, writable: true, enumerable: false, configurable: true });
    let seen;
    a.exec(() => { a.pf.setMovements(m1); seen = [m1.getMoveDiagonal === orig, m1.getMoveDiagonal({}, { x: 1, z: 1 }), Object.hasOwn(m1, "getMoveDiagonal")]; a.pf.setMovements(m1); return Promise.resolve({ ok: true, message: "arrived" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq(seen, [false, undefined, true]); eq(m1.getMoveDiagonal, orig);
    const d = Object.getOwnPropertyDescriptor(m1, "getMoveDiagonal");
    eq([d.value === orig, d.writable, d.enumerable, d.configurable], [true, true, false, true]);
    restored(a, [a.m0]); a.verify();
  });
  await check("origSet throw still restores muted m0/m1 and prototype setMovements", async make => {
    class ThrowPf extends ProtoPathfinder { setMovements(m) { this.movements = m; throw new Error("origSet boom"); } }
    const a = make({ x: X, y: Y, z: Z, pfFactory: (m, stops, bot) => { const p = new ThrowPf(m); p.setGoal = g => { stops.push([g, bot.listenerCount("path_update")]); }; return p; } });
    const m1 = new ProtoMovements(); let seen;
    a.exec(() => {
      let thrown = null; try { a.pf.setMovements(m1); } catch (e) { thrown = e; }
      seen = { thrown: thrown?.message, m1Val: m1.getMoveDiagonal({}, { x: 1, z: 1 }), m1Own: Object.hasOwn(m1, "getMoveDiagonal"), pfOwn: Object.hasOwn(a.pf, "setMovements"), m0Val: a.m0.getMoveDiagonal({}, { x: 1, z: 1 }) };
      throw thrown;
    });
    await assert.rejects(P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z, timeoutMs: 1000 }), /origSet boom/);
    await settle();
    eq(seen, { thrown: "origSet boom", m1Val: undefined, m1Own: true, pfOwn: true, m0Val: undefined });
    restored(a, [a.m0, m1], ThrowPf); a.verify();
  });
});

suite("[QA-2] slope geometry: orthogonal bypass passes, diagonal side still cut", async check => {
  const X = 86, Y = 67, Z = -38, goal = { x: X - 1, y: Y + 1, z: Z + 1 };
  const slope = (bx, by, bz) => { if (by <= Y - 1) return bx === X && bz === Z + 1 && by === Y - 1 ? air : grass; if (bx === X - 1 && by === Y && (bz === Z || bz === Z + 1)) return grass; return air; };
  function plan(a, movements) {
    const stats = { calls: 0, allowed: 0 }, start = { x: X, y: Y, z: Z }, k = (bx, by, bz) => `${bx},${by},${bz}`;
    const bounds = (bx, by, bz) => bx >= X - 3 && bx <= X + 2 && by >= Y - 2 && by <= Y + 4 && bz >= Z - 2 && bz <= Z + 3;
    const okCell = (bx, by, bz) => {
      const f = a.bot.blockAt(v(bx, by - 1, bz)), b = a.bot.blockAt(v(bx, by, bz)), h = a.bot.blockAt(v(bx, by + 1, bz));
      return !!f && !wet(f) && f.boundingBox === "block" && !!b && !wet(b) && b.boundingBox !== "block" && !!h && !wet(h) && h.boundingBox !== "block";
    };
    const prev = new Map([[k(X, Y, Z), null]]), q = [start];
    let found = null;
    for (let qi = 0; qi < q.length && !found; qi += 1) {
      const node = q[qi];
      if (node.x === goal.x && node.y === goal.y && node.z === goal.z) { found = node; break; }
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        if (dx && dz) { stats.calls += 1; const mv = movements.getMoveDiagonal(node, { x: dx, z: dz }, []); if (!mv) continue; stats.allowed += 1; }
        for (const dy of [0, 1, -1]) {
          const nx = node.x + dx, ny = node.y + dy, nz = node.z + dz, nk = k(nx, ny, nz);
          if (prev.has(nk) || !bounds(nx, ny, nz) || !okCell(nx, ny, nz)) continue;
          const next = { x: nx, y: ny, z: nz }; prev.set(nk, node); q.push(next);
          if (nx === goal.x && ny === goal.y && nz === goal.z) { found = next; break; }
        }
        if (found) break;
      }
    }
    if (!found) return { path: [], stats };
    const path = [];
    for (let cur = found; prev.get(k(cur.x, cur.y, cur.z)) !== null; cur = prev.get(k(cur.x, cur.y, cur.z))) path.unshift(cur);
    return { path, stats };
  }
  await check("orthogonal BFS route survives scoutPathUnsafe and completes the hop", async make => {
    const a = make({ x: X, y: Y, z: Z, base: slope });
    assert.match(P.scoutPathUnsafe(a.bot, [v(goal.x, goal.y, goal.z)]), / side 85,-38$/);
    let seen;
    a.exec(() => {
      const movements = a.bot.pathfinder.movements, p = plan(a, movements), arr = p.path.map(n => v(n.x, n.y, n.z));
      seen = { calls: p.stats.calls, allowed: p.stats.allowed, sample: movements.getMoveDiagonal({ x: X, y: Y, z: Z }, { x: 1, z: 1 }, []), arr, unsafe: P.scoutPathUnsafe(a.bot, arr) };
      a.bot.emit("path_update", { status: "success", path: arr }); seen.kept = arr.length;
      if (seen.kept) { for (const n of arr) a.enter(n); const last = arr[arr.length - 1]; a.bot.entity.position = v(last.x + 0.5, last.y, last.z + 0.5); }
      return Promise.resolve(seen.kept && !seen.unsafe ? { ok: true, message: "arrived" } : { ok: false, message: "unsafe path" });
    });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...goal, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); assert.ok(seen.calls > 0, "getMoveDiagonal was never probed");
    eq([seen.allowed, seen.sample, seen.unsafe, seen.kept], [0, undefined, null, seen.arr.length]);
    assert.ok(seen.arr.length >= 2, "no orthogonal detour built");
    const last = seen.arr[seen.arr.length - 1]; eq([last.x, last.y, last.z], [goal.x, goal.y, goal.z]);
    for (let i = 1; i < seen.arr.length; i += 1) { const p = seen.arr[i], q = seen.arr[i - 1]; assert.ok(Math.abs(p.x - q.x) <= 1 && Math.abs(p.z - q.z) <= 1 && !(p.x !== q.x && p.z !== q.z), "diagonal step in orthogonal plan"); }
    restored(a, [a.m0]); a.verify();
  });
  await check("cached diagonal path_update is cut with side, path zeroed and setGoal(null)", async make => {
    const a = make({ x: X, y: Y, z: Z, base: slope });
    a.exec(() => { a.pathRef = [v(goal.x, goal.y, goal.z)]; a.bot.emit("path_update", { status: "success", path: a.pathRef }); return Promise.resolve({ ok: false, message: "unsafe path" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...goal, timeoutMs: 1000 });
    await settle();
    eq([res.ok, res.reason], [false, "unsafe-route"]); assert.match(res.unsafeEdge, / side 85,-38$/);
    eq([a.pathRef.length, a.bot.listenerCount("path_update")], [0, 0]);
    assert.ok(a.stops.length >= 1 && a.stops.every(([g]) => g === null), "setGoal(null) missing");
    restored(a, [a.m0]); a.verify();
  });
});

suite("[QA-3] timeout/cancel restoration, double dangerous path_update and two-bot isolation", async (check, t) => {
  const X = 97, Y = 61, Z = 19, badPath = () => [v(X + 1, Y, Z + 1)];
  await check("inner timeout inside grace window restores descriptors and canDig", async make => {
    const a = make({ x: X, y: Y, z: Z }); let finish, seen;
    a.exec(() => { seen = { val: a.m0.getMoveDiagonal({}, { x: 1, z: 1 }), own: Object.hasOwn(a.m0, "getMoveDiagonal"), pfOwn: Object.hasOwn(a.pf, "setMovements") }; return new Promise(r => { finish = r; }); });
    const pending = P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z, timeoutMs: 1000 });
    await settle(); assert.equal(typeof finish, "function"); t.mock.timers.tick(1000);
    finish({ ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" });
    await settle();
    const res = await pending; eq(res.reason, "pathfinder_timeout");
    eq([a.bot.listenerCount("path_update"), seen], [0, { val: undefined, own: true, pfOwn: true }]);
    restored(a, [a.m0]); a.verify();
  });
  await check("outer hop timer cleans listeners and restores after inner settles", async make => {
    const a = make({ x: X, y: Y, z: Z }); let finish;
    a.exec(() => new Promise(r => { finish = r; }));
    const pending = P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z, timeoutMs: 1000 });
    await settle(); t.mock.timers.tick(5000);
    const res = await pending;
    eq([res.ok, res.reason, res.message, a.bot.listenerCount("path_update")], [false, "pathfinder_timeout", "scout hop timeout", 0]);
    finish({ ok: true, message: "arrived" }); await settle();
    restored(a, [a.m0]); a.verify();
  });
  await check("cancel with two dangerous path_update restores immediately at scoutGoto return", async make => {
    const a = make({ x: X, y: Y, z: Z }); a.set(X + 1, Y, Z, "stone");
    let finish, seen;
    a.exec(() => {
      seen = { val: a.m0.getMoveDiagonal({}, { x: 1, z: 1 }), own: Object.hasOwn(a.m0, "getMoveDiagonal"), pfOwn: Object.hasOwn(a.pf, "setMovements") };
      a.p1 = badPath(); a.p2 = badPath();
      a.bot.emit("path_update", { status: "success", path: a.p1 }); a.bot.emit("path_update", { status: "success", path: a.p2 });
      return new Promise(r => { finish = r; });
    });
    const pending = P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z + 1, timeoutMs: 1000 });
    try {
      const res = await pending;
      eq([res.ok, res.reason], [false, "unsafe-route"]); assert.match(res.unsafeEdge, / side 98,19$/);
      eq([a.p1.length, a.p2.length, a.bot.listenerCount("path_update")], [0, 0, 0]);
      eq(seen, { val: undefined, own: true, pfOwn: true });
      restored(a, [a.m0]); a.verify();
    } finally { if (finish) finish({ ok: false, message: "unsafe path" }); await settle(); }
  });
  await check("overlapping cancelled hops restore fully after both inner actions settle", async make => {
    const a = make({ x: X, y: Y, z: Z }); a.set(X + 1, Y, Z, "stone");
    const finishes = []; a.exec(() => new Promise(r => finishes.push(r)));
    const hop = () => P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z + 1, timeoutMs: 1000 });
    const p1 = hop(); await settle();
    const p1arr = badPath(); a.bot.emit("path_update", { status: "success", path: p1arr });
    const r1 = await p1; eq([r1.reason, p1arr.length], ["unsafe-route", 0]);
    const p2 = hop(); await settle();
    const p2arr = badPath(); a.bot.emit("path_update", { status: "success", path: p2arr });
    const r2 = await p2; eq([r2.reason, p2arr.length], ["unsafe-route", 0]);
    const done = i => finishes[i]?.({ ok: false, message: "goal superseded" });
    try {
      done(0); await settle(); done(1); await settle();
      eq(a.bot.listenerCount("path_update"), 0); restored(a, [a.m0]); a.verify();
    } finally { done(0); done(1); await settle(); }
  });
  await check("two independent bots in overlapping Promise.all restore independently", async make => {
    const a = make({ x: X, y: Y, z: Z }), b = make({ x: 121, y: 58, z: -33 });
    const mA = new ProtoMovements(), mB = new ProtoMovements(), rel = {}, seen = {};
    const wire = (sc, key, m1) => sc.exec(() => {
      sc.pf.setMovements(m1); sc.pf.setMovements(sc.m0);
      seen[key] = { val: sc.m0.getMoveDiagonal({}, { x: 1, z: 1 }), own: Object.hasOwn(sc.m0, "getMoveDiagonal"), m1Own: Object.hasOwn(m1, "getMoveDiagonal"), pfOwn: Object.hasOwn(sc.pf, "setMovements") };
      return new Promise(r => { rel[key] = () => r({ ok: true, message: "arrived" }); });
    });
    wire(a, "A", mA); wire(b, "B", mB);
    const pA = P.scoutGoto(a.bot, a.ctx, { x: X + 1, y: Y, z: Z, timeoutMs: 1000 });
    const pB = P.scoutGoto(b.bot, b.ctx, { x: 121, y: 58, z: -32, timeoutMs: 1000 });
    await settle();
    eq(seen, { A: { val: undefined, own: true, m1Own: true, pfOwn: true }, B: { val: undefined, own: true, m1Own: true, pfOwn: true } });
    rel.A(); await settle();
    const rA = await pA; eq(rA.ok, true); restored(a, [a.m0, mA]);
    eq([b.m0.getMoveDiagonal({}, { x: 1, z: 1 }), Object.hasOwn(b.m0, "getMoveDiagonal"), Object.hasOwn(mB, "getMoveDiagonal"), Object.hasOwn(b.pf, "setMovements")], [undefined, true, true, true]);
    rel.B(); await settle();
    const rB = await pB; eq(rB.ok, true); restored(b, [b.m0, mB]);
    a.verify(); b.verify();
  });
});

suite("[QA-4] netherCornerVeto identity, untouched mocks, non-configurable and object freeze", async check => {
  const X = 63, Y = 69, Z = -52, target = { x: X + 1, y: Y, z: Z };
  await check("netherCornerVeto own wrapper restored with exact identity and descriptor flags", async make => {
    const m0 = new ProtoMovements();
    const veto = function (node, dir, neighbors) { return { x: dir.x, y: 0, z: dir.z, veto: true }; };
    veto._cornerVeto = true; Object.defineProperty(m0, "getMoveDiagonal", { value: veto, writable: true, enumerable: false, configurable: true }); m0._cornerVeto = true;
    const a = make({ x: X, y: Y, z: Z, movements: m0 });
    let seen;
    a.exec(() => { seen = { same: m0.getMoveDiagonal === veto, val: m0.getMoveDiagonal({}, { x: 1, z: 1 }), own: Object.hasOwn(m0, "getMoveDiagonal") }; return Promise.resolve({ ok: true, message: "arrived" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...target, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq(seen, { same: false, val: undefined, own: true }); eq(m0.getMoveDiagonal, veto);
    const d = Object.getOwnPropertyDescriptor(m0, "getMoveDiagonal");
    eq([d.value === veto, d.writable, d.enumerable, d.configurable, m0._cornerVeto, veto._cornerVeto], [true, true, false, true, true, true]);
    eq([Object.hasOwn(a.pf, "setMovements"), a.pf.setMovements === ProtoPathfinder.prototype.setMovements, m0.canDig], [false, true, true]);
    a.verify();
  });
  await check("plain { canDig } mock and pf without setMovements stay untouched", async make => {
    const a = make({ x: X, y: Y, z: Z, plainMovements: true, plainPf: true }); let seen;
    a.exec(() => { seen = { gmd: "getMoveDiagonal" in a.m0, sm: "setMovements" in a.pf, canDig: a.m0.canDig, keys: Object.keys(a.m0) }; return Promise.resolve({ ok: true, message: "arrived" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...target, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq(seen, { gmd: false, sm: false, canDig: false, keys: ["canDig"] });
    eq(["getMoveDiagonal" in a.m0, "setMovements" in a.pf, a.m0.canDig, Object.keys(a.m0)], [false, false, true, ["canDig"]]);
    a.verify();
  });
  await check("non-configurable own getMoveDiagonal is preserved and does not break scoutGoto", async make => {
    const a = make({ x: X, y: Y, z: Z }), orig = function (node, dir) { return { x: dir.x, y: 0, z: dir.z, nc: true }; };
    Object.defineProperty(a.m0, "getMoveDiagonal", { value: orig, writable: true, enumerable: true, configurable: false }); let seen;
    a.exec(() => { seen = a.m0.getMoveDiagonal({}, { x: 1, z: 1 }); return Promise.resolve({ ok: true, message: "arrived" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...target, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq(a.m0.getMoveDiagonal, orig); eq(seen, { x: 1, y: 0, z: 1, nc: true });
    const d = Object.getOwnPropertyDescriptor(a.m0, "getMoveDiagonal");
    eq([d.value === orig, d.writable, d.enumerable, d.configurable, Object.hasOwn(a.pf, "setMovements"), a.pf.setMovements === ProtoPathfinder.prototype.setMovements, a.m0.canDig], [true, true, true, false, false, true, true]);
    a.verify();
  });
  await check("Object.freeze(pathfinder) skips the setMovements hook and restores muting", async make => {
    const a = make({ x: X, y: Y, z: Z }); Object.freeze(a.pf); let seen;
    a.exec(() => { seen = { val: a.m0.getMoveDiagonal({}, { x: 1, z: 1 }), own: Object.hasOwn(a.m0, "getMoveDiagonal") }; return Promise.resolve({ ok: true, message: "arrived" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...target, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq(seen, { val: undefined, own: true });
    eq([Object.hasOwn(a.m0, "getMoveDiagonal"), Object.isFrozen(a.pf), a.pf.setMovements === ProtoPathfinder.prototype.setMovements, a.m0.canDig, a.m0.getMoveDiagonal({}, { x: 1, z: 1 })], [false, true, true, true, { x: 1, y: 0, z: 1 }]);
    a.verify();
  });
  await check("frozen movements passed to setMovements does not throw and restores m0", async make => {
    const a = make({ x: X, y: Y, z: Z }), frozen = Object.freeze(new ProtoMovements()); let seen;
    a.exec(() => { a.pf.setMovements(frozen); seen = { mov: a.pf.movements === frozen, ownM0: Object.hasOwn(a.m0, "getMoveDiagonal"), valM0: a.m0.getMoveDiagonal({}, { x: 1, z: 1 }) }; return Promise.resolve({ ok: true, message: "arrived" }); });
    const res = await P.scoutGoto(a.bot, a.ctx, { ...target, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq(seen, { mov: true, ownM0: true, valM0: undefined });
    eq([Object.isFrozen(frozen), Object.hasOwn(a.m0, "getMoveDiagonal"), Object.hasOwn(a.pf, "setMovements"), a.m0.canDig, a.m0.getMoveDiagonal({}, { x: 1, z: 1 })], [true, false, false, true, { x: 1, y: 0, z: 1 }]);
    a.verify();
  });
  await check("Object.freeze(bot.pathfinder.movements) does not reject scoutGoto", async make => {
    const a = make({ x: X, y: Y, z: Z }); Object.freeze(a.m0);
    a.exec(() => Promise.resolve({ ok: true, message: "arrived" }));
    let err = null, res = null;
    try { res = await P.scoutGoto(a.bot, a.ctx, { ...target, timeoutMs: 1000 }); } catch (e) { err = e; }
    await settle();
    eq([Object.isFrozen(a.m0), a.bot.listenerCount("path_update")], [true, 0]);
    eq(err, null, err ? `${err.name}: ${err.message}` : "");
    eq(res?.ok, true); a.verify();
  });
});

suite("[QA-5] immutable audit 690671c..fd259f4, spot invariants and hygiene", async check => {
  await check("pinned git range, two hunks, frozen files and no x/y/z literals", async () => {
    const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
    const baseRev = "690671c", author = "fd259f4", src = "agent/src/", portalPath = src + "stages/overworld/portal.js", turbo = src + "stages/nether/economy-turbo.js";
    const stats = git("diff", "--numstat", baseRev, author, "--", src);
    eq(stats, "22\t1\t" + portalPath + "\n"); eq(git("diff", "--numstat", baseRev, author), stats);
    const [plus, minus] = stats.split("\t").map(Number);
    eq([plus, minus, plus - minus], [22, 1, 21]); assert.ok(plus - minus <= 30);
    eq(git("diff", "--numstat", baseRev, author, "--", src, ":(exclude)" + portalPath), "");
    eq(git("diff", baseRev, author, "--", "agent/test/"), "");
    for (const rev of [baseRev, author]) eq(git("show", rev + ":" + turbo).split("\n").length - 1, 350);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
    for (const rev of ["875ed33", baseRev]) eq(git("diff", rev, author, "--", ...frozen), "");
    const rows = git("diff", "-U0", baseRev, author, "--", portalPath).split("\n");
    const added = rows.filter(l => /^\+(?!\+\+)/.test(l)), removed = rows.filter(l => /^-(?!--)/.test(l));
    eq([added.length, removed.length], [22, 1]);
    const ranges = rows.filter(l => /^@@ /.test(l)).map(h => { const m = h.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/); return [Number(m[3]), m[4] ? Number(m[4]) : 1]; });
    eq(ranges, [[2215, 21], [4149, 1]]);
    for (const name of ["scoutPathUnsafe", "skyExit", "onPath", "nearestDryScoutCell", "pitTrapped", "findDryPitRim", "pitEscapeStep"]) eq([added.filter(l => new RegExp("\\b" + name + "\\b").test(l)), removed.filter(l => new RegExp("\\b" + name + "\\b").test(l))], [[], []], name);
    eq(added.filter(l => /function\s+withoutScoutDiagonals\b/.test(l)).length, 1);
    assert.ok((added.join("\n").match(/configurable:\s*true/g) || []).length >= 2);
    assert.ok((added.join("\n").match(/writable:\s*true/g) || []).length >= 2);
    eq(added.filter(l => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
    eq(git("diff", "--check", baseRev, author), "");
  });
  await check("test hygiene: <=500 lines, clean EOF, no timer literal, no floating revision", async () => {
    const self = readFileSync(import.meta.filename, "utf8"), lines = self.split("\n").length - 1;
    assert.ok(lines <= 500, `lines=${lines}`); assert.ok(/\S\n$/.test(self), "clean EOF"); assert.ok(!/[ \t]+$/m.test(self), "trailing whitespace");
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/); assert.ok(!self.includes(["H", "E", "A", "D"].join("")), "no floating revision");
    assert.ok(!/["'`]diff["'`]\s*,\s*["'`]fd259f4/.test(self), "no one-arg fd259f4 diff");
    assert.ok(self.includes('"690671c"') && self.includes('"fd259f4"'));
  });
  await check("budget<=2, zero wet entries, zero iron delta on spot hop", async make => {
    const a = make({ x: 53, y: 62, z: -24, budget: { count: 1, used: 1, max: 2 } });
    a.exec(() => Promise.resolve({ ok: true, message: "arrived" }));
    const res = await P.scoutGoto(a.bot, a.ctx, { x: 53, y: 62, z: -23, timeoutMs: 1000 });
    await settle();
    eq(res.ok, true); eq([a.budget.count, a.budget.used, a.budget.max], [1, 1, 2]); a.verify();
  });
});
