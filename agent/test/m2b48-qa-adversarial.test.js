// m2b48-qa independent adversarial suite for pinned author range 407aa16..c51b4ee (TEMP_SAME_FAMILY_QA)
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`;
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => warnings.push(`${w?.name || "Warning"}: ${w?.message || ""}`);
const warnAttached = process.listenerCount("warning") < process.getMaxListeners();
if (warnAttached) process.on("warning", onWarn);
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [], noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron], [true, true, 0, [0, 0]]); };
function suite(name, run) {
  test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); });
}

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const S = await import(SURL);
const BASE_SRC = readFileSync(SURL, "utf8");
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadMut(tag, transform) {
  const url = new URL(SURL.href + `?qa-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const SI = await loadMut("m2b48-internal", (s) => `${s}\nexport { waitWaterSource, withSneak };`);

const FLUID = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const EMPTY_NAME = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen|nether_portal)$/;
function B(name, o = {}) {
  const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (EMPTY_NAME.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: o.meta ?? lvl, _properties: o.props ?? (FLUID.test(name) ? { level: String(lvl) } : {}) };
  b.getProperties = function () { return Object.assign({}, this._properties); };
  return b;
}
const AIR = B("air"), CAVE = B("cave_air"), STONE = B("stone"), GRASS = B("grass_block"), OBS = B("obsidian"), LAVA = B("lava", { level: 0 }), WATER = B("water", { level: 0 }), FLOW = B("water", { level: 1 });
const withPos = (b, x, y, z) => Object.assign(Object.create(b), { position: new Vec3(x, y, z) });
const mapBot = (map) => ({ blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(map.get(kk(x, y, z)) || AIR, x, y, z); } });

function makeBot({ blocks, start, items, onWaterPlaced = null, onBucket = null, onPlace = null, honestPose = false, emitter = false, sleep = null } = {}) {
  const events = [], sneaks = [], gotoLog = [], wet = [], rayHits = [], clickLog = [], actLog = [], ops = [];
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const item = (n) => items.find((i) => i.name === n);
  const heldName = () => bot.heldItem?.name || "";
  let pose = 1.62, ticksSinceSneak = 0;
  const bot = emitter ? new EventEmitter() : {};
  Object.assign(bot, {
    entity: { position: new Vec3(start[0], start[1], start[2]), eyeHeight: 1.62, yaw: 0, pitch: 0, onGround: true },
    inventory: { items: () => items, slots: [] }, heldItem: null, _toolLock: false, _sneak: false,
    getControlState: (n) => n === "sneak" && bot._sneak,
    setControlState: (n, on) => { if (n === "sneak") { bot._sneak = !!on; sneaks.push(!!on); ops.push(`sneak:${!!on}`); if (on) ticksSinceSneak = 0; else pose = 1.62; } },
    waitForTicks: async (n) => { ops.push(`ticks:${n}`); if (bot._sneak) { ticksSinceSneak += 1; if (honestPose) pose = 1.27; } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), o = Object.create(worldAt(x, y, z)); o.position = new Vec3(x, y, z); return o; },
    equip: async (it) => { bot.heldItem = it; return true; },
    look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
    lookAt: async (pt) => { const p = bot.entity.position, h = bot.entity.eyeHeight || 1.62, dx = pt.x - p.x, dz = pt.z - p.z, dy = pt.y - (p.y + h); await bot.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz))); },
  });
  const trace = (yaw, pitch, eyeH, maxD = 5) => {
    const pos = bot.entity.position, eye = { x: pos.x, y: pos.y + eyeH, z: pos.z }, cp = Math.cos(pitch), dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
    let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z);
    const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz), dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
    let mx = sx ? ((sx > 0 ? x + 1 : x) - eye.x) / dx : Infinity, my = sy ? ((sy > 0 ? y + 1 : y) - eye.y) / dy : Infinity, mz = sz ? ((sz > 0 ? z + 1 : z) - eye.z) / dz : Infinity;
    for (let g = 0; g < 200; g += 1) {
      const t = Math.min(mx, my, mz); if (t > maxD) return null;
      let face;
      if (mx === t) { x += sx; mx += dtx; face = [-sx, 0, 0]; } else if (my === t) { y += sy; my += dty; face = [0, -sy, 0]; } else { z += sz; mz += dtz; face = [0, 0, -sz]; }
      const b = worldAt(x, y, z), n = b.name;
      if (b.boundingBox === "block") return { x, y, z, name: n, face, t, eyeY: eye.y, fluid: false };
      if (FLUID.test(n)) { const lvl = Number(b.getProperties?.().level ?? b.stateProperties?.level ?? b._properties?.level ?? (typeof b.metadata === "number" ? b.metadata : 0)) || 0; if (lvl === 0) return { x, y, z, name: n, face, t, eyeY: eye.y, fluid: true }; }
    }
    return null;
  };
  bot.activateItem = async () => {
    const held = heldName(), eyeH = honestPose ? pose : (bot._sneak ? 1.27 : 1.62), res = trace(bot.entity.yaw, bot.entity.pitch, eyeH, 5);
    rayHits.push(res);
    actLog.push({ held, sneak: bot._sneak, pose, eyeH, ticks: ticksSinceSneak, pos: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name, eyeY: res.eyeY } : null });
    ops.push(`activate:${held}`); events.push({ type: "activate", held, sneak: bot._sneak, pos: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name, eyeY: res.eyeY } : null });
    if (held === "water_bucket") {
      if (res && !res.fluid && res.face) {
        const tx = res.x + res.face[0], ty = res.y + res.face[1], tz = res.z + res.face[2], cur = worldAt(tx, ty, tz);
        if (cur.boundingBox === "empty" && /^(air|cave_air|void_air)$/.test(cur.name)) {
          const okPlace = onPlace ? onPlace({ bot, tx, ty, tz, blocks, item, items, worldAt, events }) : (blocks.set(kk(tx, ty, tz), WATER), true);
          if (okPlace === false) events.push({ type: "place_miss", cell: kk(tx, ty, tz) });
          else {
            events.push({ type: "water_place", cell: kk(tx, ty, tz) });
            if (onWaterPlaced) onWaterPlaced({ bot, tx, ty, tz, blocks });
            item("water_bucket").count -= 1; let bk = item("bucket"); if (!bk) { bk = { name: "bucket", count: 0 }; items.push(bk); } bk.count += 1; bot.heldItem = bk;
          }
        } else events.push({ type: "place_blocked", cell: kk(tx, ty, tz), cur: cur.name });
      } else events.push({ type: "place_miss", ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name } : null });
    } else if (held === "bucket") {
      clickLog.push({ pos: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name, fluid: res.fluid } : null });
      const verdict = onBucket ? await onBucket({ bot, res, clickLog, events }) : "honest";
      if (verdict === "throw") throw new Error("bucket activate reject");
      if (verdict === "miss" || !res || !res.fluid || !/^(water|lava)$/.test(res.name)) events.push({ type: "scoop_miss", ray: res ? kk(res.x, res.y, res.z) : null });
      else if (res.name === "water") { blocks.set(kk(res.x, res.y, res.z), AIR); item("bucket").count -= 1; let wb = item("water_bucket"); if (!wb) { wb = { name: "water_bucket", count: 0 }; items.push(wb); } wb.count += 1; bot.heldItem = wb; events.push({ type: "water_scoop", cell: kk(res.x, res.y, res.z) }); }
      else if (res.name === "lava") { blocks.set(kk(res.x, res.y, res.z), AIR); item("bucket").count -= 1; let lb = item("lava_bucket"); if (!lb) { lb = { name: "lava_bucket", count: 0 }; items.push(lb); } lb.count += 1; bot.heldItem = lb; events.push({ type: "lava_scoop", cell: kk(res.x, res.y, res.z) }); }
    }
    return true;
  };
  const budget = { count: 0, used: 0, max: 2 }, state = {}, logs = [];
  let sleepCalls = 0;
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async (ms) => { sleepCalls += 1; if (sleep) await sleep(ms); }, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: "unexpected" };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), bad = (q) => q.waterlogged || FLUID.test(q.name) || HOT.test(q.name);
    if (bad(worldAt(tx, ty, tz)) || bad(worldAt(tx, ty + 1, tz))) wet.push(kk(tx, ty, tz));
    bot.entity.position = new Vec3(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, events, sneaks, gotoLog, wet, rayHits, clickLog, actLog, ops, budget, state, logs, ctx, worldAt, blocks, items, item, get sleepCalls() { return sleepCalls; } };
}
const spyTimers = async (fn) => { const st = globalThis["setTimeout"], ct = globalThis["clearTimeout"], ids = new Set(); let created = 0, cleared = 0; globalThis["setTimeout"] = (f, ms, ...a) => { const t = st(f, ms, ...a); ids.add(t); created += 1; return t; }; globalThis["clearTimeout"] = (t) => { if (ids.delete(t)) cleared += 1; return ct(t); }; try { return { r: await fn(), created, cleared, left: ids.size }; } finally { globalThis["setTimeout"] = st; globalThis["clearTimeout"] = ct; } };
const ironDelta = (w) => { const it = w.item("iron_pickaxe"); return [it.used, it.durabilityUsed]; };
const balanced = (arr) => arr.length % 2 === 0 && arr.every((x, i) => x === (i % 2 === 0));
const checkOps = (ops) => { let sneak = false, ticked = false; for (const op of ops) { if (op === "sneak:true") { sneak = true; ticked = false; } else if (op === "sneak:false") { sneak = false; ticked = false; } else if (op.startsWith("ticks:")) { if (sneak) ticked = true; } else if (op.startsWith("activate:")) { if (!(sneak && ticked)) return op; } } return null; };
const onTop = (bs, off = 0) => (tx, ty, tz) => bs.includes(kk(tx - off, ty, tz));

function w1Blocks(extra) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  put(70, 62, 40, STONE); put(71, 61, 38, STONE); put(71, 63, 38, GRASS); put(71, 61, 39, OBS);
  if (extra) extra(put);
  const local = [[70, 61, 39], [70, 61, 38], [71, 61, 37], [72, 61, 38], [72, 61, 37], [70, 61, 37], [70, 61, 36], [71, 61, 36], [72, 61, 36]];
  const far = [[120, 61, 150], [121, 61, 150], [122, 61, 150], [123, 61, 150], [124, 61, 150], [125, 61, 150]];
  for (const [x, y, z] of [...local, ...far]) put(x, y, z, LAVA);
  return { blocks, sources: [...local, ...far].map(([x, y, z]) => ({ x, y, z })) };
}
function honestScene({ delayed, blocked = true }) {
  const w1 = w1Blocks((put) => { if (blocked) put(70, 64, 39, STONE); });
  const items = [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
  let sim = 0, placeAt = -1; const sched = [], updates = [];
  const at = (t, fn) => sched.push({ t, fn });
  const sleep = async (ms) => { if (!delayed) return; sim += ms; let moved = true; while (moved) { moved = false; for (const e of [...sched]) if (e.t <= sim) { sched.splice(sched.indexOf(e), 1); moved = true; e.fn(); } } };
  const w = makeBot({ blocks: w1.blocks, start: [70.5, 63, 40.5], items, honestPose: true, emitter: true, sleep, onPlace: ({ tx, ty, tz, blocks }) => {
    placeAt = sim;
    if (!delayed) { blocks.set(kk(tx, ty, tz), WATER); blocks.set(kk(tx, ty, tz + 1), FLOW); blocks.set(kk(tx - 1, ty, tz + 1), FLOW); return true; }
    at(sim + 240, () => { blocks.set(kk(tx, ty, tz), FLOW); updates.push({ at: sim, name: "water", level: 1 }); w.bot.emit("blockUpdate", withPos(AIR, tx, ty, tz), withPos(FLOW, tx, ty, tz)); });
    at(sim + 480, () => { blocks.set(kk(tx, ty, tz), WATER); blocks.set(kk(tx, ty, tz + 1), FLOW); blocks.set(kk(tx - 1, ty, tz + 1), FLOW); updates.push({ at: sim, name: "water", level: 0 }); w.bot.emit("blockUpdate", withPos(FLOW, tx, ty, tz), withPos(WATER, tx, ty, tz)); });
    return true;
  } });
  return { ...w, pool: { key: "qa-m2b48-honest", pos: { x: 70.5, y: 61, z: 40.5 }, sources: w1.sources }, updates, get sim() { return sim; }, get placeAt() { return placeAt; } };
}
function lakeScene({ lakeW = 4, borderXs = [1, 2, 3], floorXs = null, start = [2.5, 61, 4.5], onPlace = null, onBucket = null, extra = null } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b), sources = [];
  for (let x = 0; x <= lakeW; x += 1) for (let z = 0; z <= 2; z += 1) { put(x, 60, z, LAVA); sources.push({ x, y: 60, z }); }
  for (const bx of borderXs) { put(bx, 61, 3, STONE); put(bx, 62, 3, CAVE); }
  for (const x of (floorXs || Array.from({ length: lakeW + 3 }, (_, i) => i - 1))) put(x, 60, 4, STONE);
  if (extra) extra(put);
  const items = [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
  const w = makeBot({ blocks, start, items, onPlace, onBucket });
  return { ...w, pool: { key: "qa-m2b48-lake", pos: { x: start[0], y: 60, z: start[2] }, sources }, sources };
}

suite("[QA-1] honest Paper 1.62->1.27 tick settle, delayed/flowing blockUpdate, waitWaterSource cleanup", async (check) => {
  await check("(a) honest Paper: waitForTicks(1) between sneak and activate, ignore water[1], catch delayed water[0] @480ms", async () => {
    const w = honestScene({ delayed: true });
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    eq([res?.ok, res?.acted, res?.cooled, w.item("water_bucket").count, w.item("bucket").count], [true, true, true, 1, 0]);
    eq([w.events.filter((e) => e.type === "water_place").map((e) => e.cell), w.events.filter((e) => e.type === "water_scoop").map((e) => e.cell)], [["71,62,38"], ["71,62,38"]]);
    assert.ok(w.actLog.length >= 2 && w.actLog[0].held === "water_bucket", `actLog ${JSON.stringify(w.actLog)}`);
    for (const a of w.actLog) eq([a.sneak, a.pose, a.eyeH, a.ticks >= 1, Math.abs(a.ray?.eyeY - (63 + 1.27)) < 1e-9], [true, 1.27, 1.27, true, true], `shot from ${a.eyeH}`);
    eq(checkOps(w.ops), null, `ops ${w.ops.join("|")}`);
    eq([w.updates.length, w.updates[0].level, w.updates[1].level, w.updates[0].at - w.placeAt, w.updates[1].at - w.placeAt >= 360], [2, 1, 0, 240, true]);
    eq([w.bot.listenerCount("blockUpdate"), balanced(w.sneaks), w.sneaks.at(-1), w.bot._toolLock || false, w.bot._sneak], [0, true, false, false, false]);
    assert.ok(!w.logs.some((l) => /cool miss/.test(l)), `unexpected miss ${w.logs}`);
    eq([w.gotoLog.length, w.budget.count, w.wet, ironDelta(w)], [0, 0, [], [0, 0]]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
  await check("(b) waitWaterSource listener/timer cleanup across early-blockUpdate, 1200ms timeout and ctx.sleep throw on EventEmitter and plain .on/.removeListener bots", async () => {
    const mk = (mode) => {
      let listener = null, onCalls = 0, removeCalls = 0;
      const ee = new EventEmitter(), bot = mode === "ee" ? Object.assign(ee, { blockAt: () => AIR, waitForTicks: async () => {} }) : { blockAt: () => AIR, waitForTicks: async () => {},
        on: (ev, fn) => { if (ev === "blockUpdate") { listener = fn; onCalls += 1; } }, removeListener: (ev, fn) => { if (ev === "blockUpdate" && listener === fn) { listener = null; removeCalls += 1; } } };
      const count = () => (mode === "ee" ? ee.listenerCount("blockUpdate") : (listener ? 1 : 0));
      const emitBlock = (tx, ty, tz, b) => { const nb = withPos(b, tx, ty, tz); if (mode === "ee") ee.emit("blockUpdate", AIR, nb); else if (listener) listener(AIR, nb); };
      return { bot, count, emitBlock, onCalls: () => onCalls, removeCalls: () => removeCalls };
    };
    for (const mode of ["ee", "plain"]) {
      const tgt = { x: 3, y: 62, z: 3 }, base = mk(mode);
      const early = await spyTimers(async () => {
        let done = false;
        const p = SI.waitWaterSource(base.bot, tgt, { sleep: () => new Promise(() => {}) }, 1200, 120).then((r) => { done = true; return r; });
        await settle(); eq(base.count(), 1);
        base.emitBlock(3, 62, 3, FLOW); await settle(); eq([done, base.count()], [false, 1], `${mode} flowing resolved early`);
        base.emitBlock(3, 62, 3, WATER); return await p;
      });
      eq([early.r, early.created >= 1, early.cleared, early.left, base.count(), mode === "plain" ? base.removeCalls() > 0 : true], [true, true, early.created, 0, 0, true], `${mode} early leak`);
      const to = mk(mode), tOut = await spyTimers(() => SI.waitWaterSource(to.bot, tgt, { sleep: async () => {} }, 1200, 120));
      eq([tOut.r, tOut.created >= 1, tOut.cleared, tOut.left, to.count()], [false, true, tOut.created, 0, 0], `${mode} timeout leak`);
      const th = mk(mode), sOut = await spyTimers(() => SI.waitWaterSource(th.bot, tgt, { sleep: async () => { throw new Error("sleep reject"); } }, 1200, 120));
      eq([sOut.r, sOut.created >= 1, sOut.cleared, sOut.left, th.count()], [false, true, sOut.created, 0, 0], `${mode} sleep-throw leak`);
    }
  });
  await check("(c) t=0 source already in target returns true immediately with 0 sleeps and 0 blockUpdate subscriptions", async () => {
    for (const mode of ["ee", "plain"]) {
      let onCalls = 0, listener = null; const ee = new EventEmitter();
      const bot = mode === "ee" ? Object.assign(ee, { blockAt: () => WATER, on: ((orig) => function (ev, fn) { if (ev === "blockUpdate") onCalls += 1; return orig.call(this, ev, fn); })(ee.on) })
        : { blockAt: () => WATER, on: (ev, fn) => { if (ev === "blockUpdate") { onCalls += 1; listener = fn; } }, removeListener: () => {} };
      let sleeps = 0; const r = await SI.waitWaterSource(bot, { x: 3, y: 62, z: 3 }, { sleep: async () => { sleeps += 1; } }, 1200, 120);
      const cnt = mode === "ee" ? ee.listenerCount("blockUpdate") : (listener ? 1 : 0);
      eq([r, sleeps, onCalls, cnt], [true, 0, 0, 0], `${mode} t0`);
    }
  });
});

suite("[QA-2] rayHitsTopFace side-face/low-margin/negative matrix and isWaterSource strictness", async (check) => {
  await check("(a) rayHitsTopFace ACCEPT: central, flowing/lava on path, negative coords, 4.0 boundary", () => {
    const flow = B("water", { level: 1 }), lava = B("lava", { level: 0 }), m = new Map([["0,60,0", STONE], ["0,62,0", flow], ["0,61,0", lava], ["-26,61,-33", STONE]]), bot = mapBot(m);
    const b0 = { x: 0, y: 60, z: 0 }, f0 = v(0.5, 61, 0.5);
    eq([S.rayHitsTopFace(bot, v(0.5, 63.27, 0.5), b0, f0), S.rayHitsTopFace(bot, v(0.5, 65.0, 0.5), b0, f0)], [true, true]);
    eq(S.rayHitsTopFace(bot, v(-24.5, 64.27, -30.5), { x: -26, y: 61, z: -33 }, v(-25.5, 62, -32.5)), true);
    eq(S.rayHitsTopFace(bot, v(0.5, 63.27, 0.5), b0, null), false);
  });
  await check("(b) rayHitsTopFace REJECT: all 4 side faces, obstructed, low margin (<0.15), eye<=top, dist>4.0, invalid args", () => {
    const m = new Map([["0,60,0", STONE], ["0,62,0", STONE], ["-26,61,-33", STONE]]), bot = mapBot(m), b0 = { x: 0, y: 60, z: 0 };
    const sides = [[v(2.5, 61.27, 0.5), v(0.99, 60.5, 0.5)], [v(-2.5, 61.27, 0.5), v(0.01, 60.5, 0.5)], [v(0.5, 61.27, 2.5), v(0.5, 60.5, 0.99)], [v(0.5, 61.27, -2.5), v(0.5, 60.5, 0.01)]];
    for (const [eye, fp] of sides) eq(S.rayHitsTopFace(bot, eye, b0, fp), false, `side ${eye}`);
    const open = new Map([["0,60,0", STONE], ["0,62,0", STONE]]), ob = mapBot(open);
    eq([S.rayHitsTopFace(ob, v(0.5, 63.27, 0.5), b0, v(0.5, 61, 0.5)), S.rayHitsTopFace(mapBot(new Map([["0,60,0", STONE]])), v(0.08, 63.27, 0.5), b0, v(0.08, 61, 0.5)),
      S.rayHitsTopFace(mapBot(new Map([["-26,61,-33", STONE]])), v(-25.92, 64.27, -32.5), { x: -26, y: 61, z: -33 }, v(-25.92, 62, -32.5)),
      S.rayHitsTopFace(mapBot(new Map([["0,60,0", STONE]])), v(0.5, 65.05, 0.5), b0, v(0.5, 61, 0.5))], [false, false, false, false]);
    const one = mapBot(new Map([["0,60,0", STONE]]));
    eq([S.rayHitsTopFace(one, v(0.5, 61, 0.5), b0, v(0.5, 61, 0.5)), S.rayHitsTopFace(one, v(2.5, 60.8, 0.5), b0, v(0.5, 61, 0.5)),
      S.rayHitsTopFace(null, v(0.5, 63, 0.5), b0, v(0.5, 61, 0.5)), S.rayHitsTopFace(one, null, b0, v(0.5, 61, 0.5)),
      S.rayHitsTopFace(one, v(0.5, 63, 0.5), null, v(0.5, 61, 0.5)), S.rayHitsTopFace({}, v(0.5, 63, 0.5), b0, v(0.5, 61, 0.5))], [false, false, false, false, false, false]);
  });
  await check("(c) isWaterSource accepts water level 0 in all formats and rejects flowing 1..7 in all 4 formats, lava/air/null", () => {
    const acc = [B("water", { level: 0 }), { name: "water", stateProperties: { level: 0 } }, { name: "water", _properties: { level: 0 } }, { name: "water", metadata: 0 }, { name: "water" }, { name: "minecraft:water", getProperties: () => ({ level: "0" }) }];
    eq(acc.map(S.isWaterSource), [true, true, true, true, true, true]);
    const flow = [];
    for (let lv = 1; lv <= 7; lv += 1) {
      flow.push(B("water", { level: lv }), { name: "water", stateProperties: { level: lv } }, { name: "water", _properties: { level: lv } }, { name: "water", metadata: lv });
    }
    eq(flow.filter((b) => S.isWaterSource(b)).length, 0, "flowing accepted");
    eq([S.isWaterSource({ name: "lava", getProperties: () => ({ level: 0 }) }), S.isWaterSource({ name: "air" }), S.isWaterSource(null)], [false, false, false]);
  });
});

suite("[QA-3] coolStarterPadStep prefilter, cool-miss diagnostics, invWater retry matrix, finally balance", async (check) => {
  await check("(a) prefilter skips blocked Border A and picks Border B with 0 water loss", async () => {
    const w = lakeScene({ lakeW: 8, borderXs: [1, 7], floorXs: [3, 4, 5, 6, 7, 8, 9], start: [7.5, 61, 4.5], extra: (put) => { put(2, 62, 4, STONE); } });
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    eq([res?.ok, res?.cooled, w.item("water_bucket").count], [true, true, 1]);
    const placed = w.events.filter((e) => e.type === "water_place").map((e) => e.cell), scooped = w.events.filter((e) => e.type === "water_scoop").map((e) => e.cell);
    eq([placed, scooped], [["7,62,3"], ["7,62,3"]]);
    assert.ok(w.logs.some((l) => /cool border=7,61,3 target=7,62,3 recovered=true/.test(l)), `chosen logs ${w.logs}`);
    eq([balanced(w.sneaks), w.sneaks.at(-1), w.bot._toolLock || false, w.budget.count <= 2, w.wet, ironDelta(w)], [true, false, false, true, [], [0, 0]]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
  await check("(b) safe retry: 3 borders, first pour misses with invWater=1 -> cool miss log -> second border success; all-miss caps at 2 attempts", async () => {
    const missOne = ({ tx, ty, tz, blocks }) => { if (tx === 2 && ty === 62 && tz === 3) return false; blocks.set(kk(tx, ty, tz), WATER); return true; };
    const w = lakeScene({ borderXs: [1, 2, 3], onPlace: missOne });
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    eq([res?.ok, res?.cooled, w.item("water_bucket").count, w.item("bucket").count], [true, true, 1, 0]);
    assert.ok(w.logs.some((l) => /^\[speedrun\] cool miss border=2,61,3 target=2,62,3 actual=cave_air\[0\] invWater=1 stand=/.test(l)), `miss log ${w.logs}`);
    eq(w.events.filter((e) => e.type === "water_place").map((e) => e.cell), ["1,62,3"]);
    eq([w.actLog.filter((a) => a.held === "water_bucket").length, balanced(w.sneaks), w.sneaks.at(-1), w.bot._toolLock || false, w.wet], [2, true, false, false, []]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
    const all = lakeScene({ borderXs: [1, 2, 3], onPlace: () => false });
    const rAll = await S.coolStarterPadStep(all.bot, all.state, all.pool, all.ctx, null, (s) => all.logs.push(s));
    eq([rAll?.ok || false, rAll?.cooled || false, all.actLog.filter((a) => a.held === "water_bucket").length, all.item("water_bucket").count], [false, false, 2, 1]);
    eq(all.events.filter((e) => e.type === "place_miss").map((e) => e.cell), ["2,62,3", "1,62,3"], "must cap at 2 attempts and skip 3rd border");
    assert.ok(/cool water did not land/.test(rAll?.message || ""), `message ${rAll?.message}`);
    assert.ok(all.logs.filter((l) => /cool miss/.test(l)).length === 2 && all.logs.every((l) => /invWater=1/.test(l)), `logs ${all.logs}`);
    noteRun({ max: all.budget.max, count: all.budget.count, wet: all.wet.length, iron: ironDelta(all) });
  });
  await check("(c) invWater=0 forbids retry (flowing water[1] and cave_air); late water[0] recheck continues recovery", async () => {
    for (const [label, mkBlock, actual] of [["flow", (tx, ty, tz, blocks) => { blocks.set(kk(tx, ty, tz), FLOW); return true; }, "water\\[1\\]"], ["cave", (tx, ty, tz, blocks) => { blocks.set(kk(tx, ty, tz), CAVE); return true; }, "cave_air\\[0\\]"]]) {
      const w = lakeScene({ borderXs: [1, 2, 3], onPlace: ({ tx, ty, tz, blocks }) => mkBlock(tx, ty, tz, blocks) });
      const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
      eq([res?.ok || false, res?.cooled || false, w.item("water_bucket").count, w.actLog.filter((a) => a.held === "water_bucket").length], [false, false, 0, 1], label);
      assert.ok(w.logs.some((l) => new RegExp(`cool miss border=2,61,3 target=2,62,3 actual=${actual} invWater=0`).test(l)), `${label} log ${w.logs}`);
      assert.ok(/cool water did not land/.test(res?.message || ""), `${label} msg ${res?.message}`);
      eq([balanced(w.sneaks), w.sneaks.at(-1), w.bot._toolLock || false, w.wet], [true, false, false, []]);
      noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
    }
    let late = null; const wl = lakeScene({ borderXs: [1, 2], onPlace: ({ tx, ty, tz, blocks }) => { blocks.set(kk(tx, ty, tz), CAVE); late = { tx, ty, tz, blocks }; return true; } });
    const resL = await S.coolStarterPadStep(wl.bot, wl.state, wl.pool, wl.ctx, null, (s) => { wl.logs.push(s); if (/cool miss .*invWater=0/.test(s) && late) late.blocks.set(kk(late.tx, late.ty, late.tz), WATER); });
    eq([resL?.ok, resL?.cooled, wl.item("water_bucket").count], [true, true, 1]);
    assert.ok(wl.logs.some((l) => /cool miss .*actual=cave_air\[0\] invWater=0/.test(l)) && wl.logs.some((l) => /recovered=true/.test(l)), `late logs ${wl.logs}`);
    eq([balanced(wl.sneaks), wl.sneaks.at(-1), wl.bot._toolLock || false], [true, false, false]);
    noteRun({ max: wl.budget.max, count: wl.budget.count, wet: wl.wet.length, iron: ironDelta(wl) });
  });
  await check("(d) throw/reject in waitForTicks, activateItem and ctx.sleep still releases sneak and _toolLock in finally", async () => {
    const w1 = lakeScene({ borderXs: [2] });
    w1.bot.waitForTicks = async () => { throw new Error("tick reject"); };
    await assert.rejects(S.coolStarterPadStep(w1.bot, w1.state, w1.pool, w1.ctx, null, (s) => w1.logs.push(s)), /tick reject/);
    eq([balanced(w1.sneaks), w1.sneaks.at(-1), w1.bot._sneak, w1.bot._toolLock || false], [true, false, false, false]);
    const w2 = lakeScene({ borderXs: [2] });
    w2.bot.activateItem = async () => { throw new Error("activate reject"); };
    const r2 = await S.coolStarterPadStep(w2.bot, w2.state, w2.pool, w2.ctx, null, (s) => w2.logs.push(s));
    eq([r2?.ok || false, balanced(w2.sneaks), w2.sneaks.at(-1), w2.bot._sneak, w2.bot._toolLock || false], [false, true, false, false, false]);
    const w3 = lakeScene({ borderXs: [2] });
    w3.bot.waitForTicks = undefined; const origSleep = w3.ctx.sleep; let thrown = 0;
    w3.ctx.sleep = async () => { thrown += 1; throw new Error("sleep reject"); };
    await assert.rejects(S.coolStarterPadStep(w3.bot, w3.state, w3.pool, w3.ctx, null, (s) => w3.logs.push(s)), /sleep reject/);
    eq([thrown >= 1, balanced(w3.sneaks), w3.sneaks.at(-1), w3.bot._sneak, w3.bot._toolLock || false], [true, true, false, false, false]);
    assert.ok(typeof origSleep === "function");
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) disabling waitForTicks(1) settle makes honest Paper mock fire from frozen 1.62 eye", async () => {
    const M = await loadMut("m2b48-nosettle", (s) => rep(s, 'if (typeof bot?.waitForTicks === "function") await bot.waitForTicks(1); else if (typeof ctx?.sleep === "function") await ctx.sleep(60);', "/* QA-NOSETTLE */"));
    const wb = honestScene({ delayed: false }), rb = await S.coolStarterPadStep(wb.bot, wb.state, wb.pool, wb.ctx, null, (s) => wb.logs.push(s));
    const wm = honestScene({ delayed: false }), rm = await M.coolStarterPadStep(wm.bot, wm.state, wm.pool, wm.ctx, null, (s) => wm.logs.push(s));
    eq([rb?.cooled === true, wb.actLog.every((a) => a.eyeH === 1.27 && a.ticks >= 1 && a.pose === 1.27)], [true, true]);
    assert.ok(wm.actLog.length > 0, "mutant never activated");
    assert.ok(wm.actLog.some((a) => a.eyeH === 1.62 && a.pose === 1.62 && a.ticks === 0), `mutant still settled ${JSON.stringify(wm.actLog)}`);
    eq(checkOps(wm.ops), "activate:water_bucket");
    eq(rm?.cooled === true, false, `unsettled mutant still cooled ${JSON.stringify(rm)}`);
    noteRun({ max: wb.budget.max, count: wb.budget.count, wet: wb.wet.length, iron: ironDelta(wb) });
  });
  await check("(b) truncating waitWaterSource window to 250ms breaks 480ms delayed water[0] landing", async () => {
    const M = await loadMut("m2b48-win250", (s) => rep(s, "waitWaterSource(bot, tgt, ctx, 1200, 120)", "waitWaterSource(bot, tgt, ctx, 250, 120)"));
    const wb = honestScene({ delayed: true }), rb = await S.coolStarterPadStep(wb.bot, wb.state, wb.pool, wb.ctx, null, (s) => wb.logs.push(s));
    const wm = honestScene({ delayed: true }), rm = await M.coolStarterPadStep(wm.bot, wm.state, wm.pool, wm.ctx, null, (s) => wm.logs.push(s));
    eq([rb?.cooled === true, wb.item("water_bucket").count], [true, 1]);
    eq([rm?.cooled === true, wm.item("water_bucket").count], [false, 0], `250ms mutant ${rm?.message}`);
    assert.ok(/cool water did not land/.test(rm?.message || "") && wm.logs.some((l) => /invWater=0/.test(l)), `mutant logs ${wm.logs}`);
    noteRun({ max: wb.budget.max, count: wb.budget.count, wet: wb.wet.length, iron: ironDelta(wb) });
  });
  await check("(c) dropping invWater>=1 gate and margin>=0.15 guard breaks retry-forbid and low-edge rejection", async () => {
    const Mretry = await loadMut("m2b48-gate", (s) => rep(s, "if (invWater >= 1 && i + 1 < picks.length) continue;", "if (i + 1 < picks.length) continue;"));
    const mk = () => lakeScene({ borderXs: [1, 2, 3], onPlace: ({ tx, ty, tz, blocks }) => { blocks.set(kk(tx, ty, tz), FLOW); return true; } });
    const wb = mk(), rb = await S.coolStarterPadStep(wb.bot, wb.state, wb.pool, wb.ctx, null, (s) => wb.logs.push(s));
    const wm = mk(), rm = await Mretry.coolStarterPadStep(wm.bot, wm.state, wm.pool, wm.ctx, null, (s) => wm.logs.push(s));
    assert.ok(/cool water did not land/.test(rb?.message || "") && /missing water_bucket/.test(rm?.message || ""), `gate base=${rb?.message} mutant=${rm?.message}`);
    eq([wm.actLog.filter((a) => a.held === "water_bucket").length, rb?.ok || false, rm?.ok || false], [1, false, false]);
    const Mmargin = await loadMut("m2b48-margin", (s) => rep(s, " && ex >= bx + 0.15 - 1e-9 && ex <= bx + 0.85 + 1e-9 && ez >= bz + 0.15 - 1e-9 && ez <= bz + 0.85 + 1e-9", ""));
    const bot = mapBot(new Map([["0,60,0", STONE]])), low = [v(0.08, 63.27, 0.5), { x: 0, y: 60, z: 0 }, v(0.08, 61, 0.5)];
    eq([S.rayHitsTopFace(bot, ...low), Mmargin.rayHitsTopFace(bot, ...low)], [false, true]);
  });
});

suite("[QA-5] immutable git audit 407aa16..c51b4ee, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "407aa16", author = "c51b4ee";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +51/-12 net+39, 557 lines, 12 deleted audited, guards/anchors intact, 0 diff untouched/frozen, no 4.2/seed coords", () => {
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["51", "12", cast]]);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim().split("\n"), [cast]);
    eq(git("diff", base, author, "--", "agent/test/"), "");
    const src = git("show", `${author}:${cast}`), n = lines(src);
    assert.ok(n === 557 && n <= 558 && (51 - 12) <= 40, `wc ${n}`);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const d = git("diff", "-U0", base, author, "--", cast).split("\n"), added = d.filter((l) => /^\+(?!\+)/.test(l)), removed = d.filter((l) => /^-(?!-)/.test(l));
    eq([removed.length, added.length], [12, 51]);
    for (const guard of ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", 'itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site)', "withSneak(bot", "bot._toolLock = hadLock", "sc.stalls >= 3", "(Number(sc.padAttempts) || 0) < 2", "|| !pickVisibleWaterAim(bot, eye, tgt)", "isWaterSource", "rayHitsTopFace(bot, eye, border, border.face)", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "[speedrun] cool miss border=", "if (invWater >= 1 && i + 1 < picks.length) continue;", "picks.length >= 2", "recovered=false", "recovered=true"]) assert.ok(src.includes(guard), `guard missing: ${guard}`);
    for (const tok of ["SPEEDRUN_REACH = 4.0", "Math.min(2", "_toolLock = hadLock", "stalls >= 3", "rawSources < 14 || sources.length < 10", "padAttempts"]) assert.ok(!removed.some((l) => l.includes(tok)), `guard deleted: ${tok}`);
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|108,61,185|108,62,185|109,63,188|110,61,186|110,62,186|109,61,189/);
    assert.doesNotMatch(src, /\b4\.2\b|108,61,185|108,62,185|109,63,188|110,61,186|110,62,186|109,61,189/);
    const untouched = ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"];
    for (const f of untouched) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) invariants ledger, warnings, test hygiene (<=520 lines, clean EOF, no setTimeout, pinned range only)", async () => {
    assert.ok(ledger.length >= 8, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\("diff",\s*"c51b4ee"|git\("diff",\s*"HEAD"/);
  });
});
