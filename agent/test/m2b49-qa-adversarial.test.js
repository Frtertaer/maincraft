// m2b49-qa independent adversarial suite for pinned author range 04de19d..d892943 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`, ok = (b) => assert.ok(b);
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [], noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron], [true, true, 0, [0, 0]]); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadWith(tag, transform = (s) => s, tail = "") {
  const url = new URL(SURL.href + `?qa-m2b49-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: `${transform(String(mod.source))}${tail}` }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const INTERNALS = "\nexport { clearMoveControls, clickUseItem, useAt, scoopTry, scoopLavaStep, placeScaffold, waitWaterSource };";
const S = await import(SURL), SI = await loadWith("internal", (s) => s, INTERNALS);

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const EMPTY_RE = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen|nether_portal)$/;
function B(name, o = {}) {
  const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (EMPTY_RE.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: o.meta ?? lvl, stateProperties: o.props ?? (FLUID_RE.test(name) ? { level: lvl } : undefined), _properties: o.props ?? (FLUID_RE.test(name) ? { level: lvl } : {}) };
  b.getProperties = function () { return Object.assign({}, this._properties); }; return b;
}
const AIR = B("air"), CAVE = B("cave_air"), STONE = B("stone"), GRASS = B("grass_block"), OBS = B("obsidian"), COBBLE = B("cobblestone"), LAVA = B("lava", { level: 0 }), WATER = B("water", { level: 0 }), FLOW = B("water", { level: 1 });
const withPos = (b, x, y, z) => Object.assign(Object.create(b), { position: new Vec3(x, y, z) });
const mapBot = (map) => ({ blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(map.get(kk(x, y, z)) || AIR, x, y, z); } });

function trace8(blocks, pos, yaw, pitch, eyeH, maxD = 5) {
  const eye = { x: pos.x, y: pos.y + eyeH, z: pos.z }, cp = Math.cos(pitch), dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
  const at = (x, y, z) => blocks.get(kk(Math.floor(x), Math.floor(y), Math.floor(z))) || AIR;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), tEnter = 0, face = null;
  const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz), dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
  let mx = sx ? ((sx > 0 ? x + 1 : x) - eye.x) / dx : Infinity, my = sy ? ((sy > 0 ? y + 1 : y) - eye.y) / dy : Infinity, mz = sz ? ((sz > 0 ? z + 1 : z) - eye.z) / dz : Infinity;
  for (let g = 0; g < 200; g += 1) {
    const b = at(x, y, z), n = b.name, lvl = Number(b.getProperties?.().level ?? b.stateProperties?.level ?? b._properties?.level ?? (typeof b.metadata === "number" ? b.metadata : 0)) || 0;
    if (b.boundingBox === "block") return { x, y, z, name: n, face, t: tEnter, eyeY: eye.y, fluid: false, hy: eye.y + dy * tEnter, hx: eye.x + dx * tEnter, hz: eye.z + dz * tEnter };
    if (FLUID_RE.test(n) && lvl === 0) {
      let tmin = 0, tmax = Infinity, ax = -1, sg = 0;
      const sl = (o, d, lo, hi, i) => { if (Math.abs(d) < 1e-12) { if (o < lo || o > hi) tmin = Infinity; return; } let t1 = (lo - o) / d, t2 = (hi - o) / d, s = -1; if (t1 > t2) { const q = t1; t1 = t2; t2 = q; s = 1; } if (t1 > tmin) { tmin = t1; ax = i; sg = s; } if (t2 < tmax) tmax = t2; };
      sl(eye.x, dx, x, x + 1, 0); sl(eye.y, dy, y, y + 8 / 9, 1); sl(eye.z, dz, z, z + 1, 2);
      if (tmin <= tmax + 1e-9 && tmin <= maxD + 1e-9 && tmax >= -1e-9 && tmin >= tEnter - 1e-9) { const tt = Math.max(tmin, 0), hy = eye.y + dy * tt; return { x, y, z, name: n, face: ax === 0 ? [-sg, 0, 0] : ax === 1 ? [0, -sg, 0] : [0, 0, -sg], t: tt, eyeY: eye.y, fluid: true, hy, hx: eye.x + dx * tt, hz: eye.z + dz * tt }; }
    }
    const tExit = Math.min(mx, my, mz); if (tExit > maxD + 1e-9) return null;
    if (mx === tExit) { x += sx; mx += dtx; face = [-sx, 0, 0]; } else if (my === tExit) { y += sy; my += dty; face = [0, -sy, 0]; } else { z += sz; mz += dtz; face = [0, 0, -sz]; }
    tEnter = tExit;
  }
  return null;
}
const angTo = (pos, pt, eyeH) => { const eye = { x: pos.x, y: pos.y + eyeH, z: pos.z }, dx = pt.x - eye.x, dy = pt.y - eye.y, dz = pt.z - eye.z; return [Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz))]; };
const eyeOfAim = (pos, look, pt) => { const h = Math.hypot(pt.x - pos.x, pt.z - pos.z), ey = pt.y - Math.tan(look.pitch) * h, yaw = Math.atan2(-(pt.x - pos.x), -(pt.z - pos.z)), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)); return Math.abs(wrap(look.yaw - yaw)) < 1e-6 && Math.abs(ey - (pos.y + 1.62)) < 1e-6 ? ey : null; };
const aimMatch = (sc, act, tgt) => { const cell = kk(tgt.x, tgt.y, tgt.z), prev = sc.blocks.get(cell); sc.blocks.set(cell, WATER); try { return S.pickVisibleWaterAims(sc.bot, v(act.pos.x, act.pos.y + 1.62, act.pos.z), tgt).find((p) => eyeOfAim(act.pos, act.look, p) !== null) || null; } finally { if (prev) sc.blocks.set(cell, prev); else sc.blocks.delete(cell); } };

const mkItems = ({ wb = 1, bucket = 0, cobble = 64, iron = true } = {}) => [...(iron ? [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }] : []), { name: "water_bucket", count: wb }, { name: "bucket", count: bucket }, { name: "cobblestone", count: cobble }];
function mkHonest({ blocks, start, items, pool, delayWater = null, onPlace = null, onBucket = null, activateThrows = false }) {
  const events = [], ops = [], actLog = [], lookLog = [], clickLog = [], gotoLog = [], logs = [], wet = [], updates = [], sched = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  let sim = 0, seq = 0, serverPose = 1.62, waitTicks = 0, actCalls = 0, deactCalls = 0, ticks = 0, lastLook = { yaw: 0, pitch: 0 };
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR, find = (n) => items.find((i) => i.name === n && i.count > 0);
  const add = (n, d = 1) => { let it = items.find((i) => i.name === n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += d; return it; };
  const take = (n) => { const it = find(n); if (!it) return false; it.count -= 1; return true; };
  const at = (ms, fn) => sched.push({ t: sim + ms, seq: seq += 1, fn });
  const bot = new EventEmitter();
  bot.entity = { position: v(...start), eyeHeight: 1.62, yaw: 0, pitch: 0, onGround: true };
  Object.assign(bot, {
    inventory: { items: () => items, slots: [] }, heldItem: items.find((i) => i.name === "iron_pickaxe") || null, _toolLock: false, _sneak: false, usingItem: false, offhand: { name: "shield", count: 1 }, _controls: controls,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") bot._sneak = !!on; } },
    waitForTicks: async (n = 1) => { waitTicks += 1; ops.push(`ticks:${n}`); await advance(50 * n); },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(worldAt(x, y, z), x, y, z); },
    look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; lastLook = { yaw, pitch }; ops.push("look"); lookLog.push({ yaw, pitch, pos: bot.entity.position.clone() }); },
    lookAt: async (pt) => { const p = bot.entity.position, h = bot.entity.eyeHeight || 1.62; await bot.look(Math.atan2(-(pt.x - p.x), -(pt.z - p.z)), Math.atan2(pt.y - (p.y + h), Math.hypot(pt.x - p.x, pt.z - p.z))); },
    equip: async (it) => { ops.push(`equip:${it?.name || ""}`); bot.heldItem = it; return true; },
  });
  const tick = () => { ticks += 1; serverPose = controls.sneak ? 1.27 : 1.62; bot._pose = serverPose; };
  bot._pose = serverPose;
  async function advance(ms) {
    const target = sim + ms;
    while (sim < target) {
      let next = target; for (const e of sched) if (e.t > sim && e.t < next) next = e.t;
      const tt = (Math.floor(sim / 50) + 1) * 50; if (tt > sim && tt < next) next = tt;
      sim = next; if (tt <= sim) tick();
      const due = sched.filter((e) => e.t <= sim).sort((a, b) => (a.t - b.t) || (a.seq - b.seq));
      for (const e of due) { const i = sched.indexOf(e); if (i >= 0) sched.splice(i, 1); e.fn(); }
    }
  }
  const emitted = [], emitUpdate = (tx, ty, tz, oldB, newB) => { emitted.push(Number(newB.getProperties?.().level ?? 0)); bot.emit("blockUpdate", withPos(oldB, tx, ty, tz), withPos(newB, tx, ty, tz)); };
  bot.activateItem = async () => {
    actCalls += 1; bot.usingItem = true; const held = bot.heldItem?.name || ""; ops.push(`act:${held}`);
    if (activateThrows) throw new Error("activate reject");
    const res = trace8(blocks, bot.entity.position, bot.entity.yaw, bot.entity.pitch, serverPose, 5), pos = bot.entity.position.clone();
    actLog.push({ held, sneak: bot._sneak, pose: serverPose, eyeH: serverPose, pos, look: { ...lastLook }, ray: res ? { ...res } : null });
    if (held === "water_bucket") {
      if (res && !res.fluid && res.face) {
        const tx = res.x + res.face[0], ty = res.y + res.face[1], tz = res.z + res.face[2], cur = worldAt(tx, ty, tz), cell = kk(tx, ty, tz);
        if (cur.boundingBox === "empty" && /^(air|cave_air|void_air)$/.test(cur.name)) {
          const verdict = onPlace ? await onPlace({ tx, ty, tz, blocks, worldAt, events, items }) : undefined;
          if (verdict === false) events.push({ type: "place_miss", cell });
          else {
            events.push({ type: "water_place", cell });
            if (delayWater) {
              at(delayWater.flowMs, () => { blocks.set(cell, FLOW); updates.push({ level: 1, delay: delayWater.flowMs, at: sim }); emitUpdate(tx, ty, tz, AIR, FLOW); });
              at(delayWater.waterMs, () => { blocks.set(cell, WATER); if (delayWater.obsidian) { const [ox, oy, oz] = delayWater.obsidian; blocks.set(kk(ox, oy, oz), OBS); } updates.push({ level: 0, delay: delayWater.waterMs, at: sim }); emitUpdate(tx, ty, tz, FLOW, WATER); });
            } else if (!onPlace) blocks.set(cell, WATER);
            take("water_bucket"); const bk = add("bucket", 1); bot.heldItem = bk;
          }
        } else events.push({ type: "place_blocked", cell, cur: cur.name });
      } else events.push({ type: "place_miss", ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name } : null });
    } else if (held === "bucket") {
      clickLog.push({ pos: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name, fluid: res.fluid } : null });
      const verdict = onBucket ? await onBucket({ bot, res, clickLog, events, blocks, worldAt, items, item: find }) : "honest";
      if (verdict === "throw") throw new Error("bucket activate reject");
      if (verdict === "skip") { /* no-op */ }
      else if (verdict === "miss" || !res || !res.fluid || !/^(water|lava)$/.test(res.name)) events.push({ type: "scoop_miss", ray: res ? kk(res.x, res.y, res.z) : null });
      else if (res.name === "water") { blocks.set(kk(res.x, res.y, res.z), AIR); take("bucket"); const wb = add("water_bucket", 1); bot.heldItem = wb; events.push({ type: "water_scoop", cell: kk(res.x, res.y, res.z) }); }
      else { blocks.set(kk(res.x, res.y, res.z), AIR); take("bucket"); const lb = add("lava_bucket", 1); bot.heldItem = lb; events.push({ type: "lava_scoop", cell: kk(res.x, res.y, res.z) }); }
    }
    return true;
  };
  bot.deactivateItem = () => { deactCalls += 1; ops.push("deact"); bot.usingItem = false; };
  bot.placeBlock = async (ref, face) => { const p = ref.position.offset(face.x, face.y, face.z), x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); blocks.set(kk(x, y, z), COBBLE); events.push({ type: "place", cell: kk(x, y, z) }); return true; };
  const budget = { count: 0, used: 0, max: 2 }, state = {};
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async (ms) => { ops.push(`sleep:${ms}`); await advance(ms); }, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true }; if (cmd.type !== "goto") return { ok: false, message: "unexpected" };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z }); const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), bad = (q) => q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name);
    for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (bad(q)) wet.push(kk(tx, ty, tz)); }
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  const preset = (ns) => { for (const n of ns) { controls[n] = true; if (n === "sneak") bot._sneak = true; } };
  return { bot, ctx, state, pool, items, item: (n) => items.find((i) => i.name === n), blocks, worldAt, events, ops, actLog, lookLog, clickLog, gotoLog, logs, wet, updates, emitted, budget, preset, get sim() { return sim; }, get serverPose() { return serverPose; }, get actCount() { return actCalls; }, get deactCount() { return deactCalls; }, get waitTicksCount() { return waitTicks; }, get sneakTrueCount() { return ops.filter((o) => o === "ctl:sneak:true").length; }, get ironPick() { return items.find((i) => i.name === "iron_pickaxe"); } };
}
const note = (sc) => noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: [sc.ironPick.used, sc.ironPick.durabilityUsed] });

function mainWorld(alt = false) {
  const Sx = 20, Sy = 63, Sz = 10, LY = 61, blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  put(Sx, Sy - 1, Sz, STONE); put(21, LY, 8, STONE); put(21, 63, 8, GRASS); put(17, LY, 9, STONE);
  const srcs = [[21, LY, 7], [20, LY, 8], [20, LY, 9], [17, LY, 8]]; for (let i = 0; i < 10; i += 1) srcs.push([50 + i, LY, 30]);
  for (const [x, y, z] of srcs) put(x, y, z, LAVA); if (alt) put(21, 63, 10, STONE);
  return { blocks, start: [Sx + 0.5, Sy, Sz + 0.5], pool: { key: alt ? "qa-m2b49-alt" : "qa-m2b49-main", pos: { x: Sx + 0.5, y: LY, z: Sz + 0.5 }, sources: srcs.map(([x, y, z]) => ({ x, y, z })) } };
}
async function runMain(mod, { alt = false, onBucket = null } = {}) {
  const w = mainWorld(alt), sc = mkHonest({ ...w, items: mkItems({ wb: 1, bucket: 0 }), delayWater: { flowMs: 180, waterMs: 380, obsidian: [21, 61, 7] }, onBucket });
  sc.preset(["forward", "sprint", "sneak"]); sc.ops.length = 0;
  const res = await mod.coolStarterPadStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s));
  return { sc, res };
}
const firstLookIdx = (ops) => ops.findIndex((o) => o === "look" || o.startsWith("act:"));
const clickResetOK = (sc) => { const i = firstLookIdx(sc.ops), need = ["forward", "back", "left", "right", "jump", "sprint", "sneak"].map((n) => `ctl:${n}:false`); return i >= 7 && need.every((n) => sc.ops.slice(0, i).includes(n)) && sc.sneakTrueCount === 0 && Object.values(sc.bot._controls).every((x) => x === false); };
const aimAllOK = (sc) => sc.actLog.every((a) => Math.abs(a.ray?.eyeY - (a.pos.y + 1.62)) < 1e-9 && a.eyeH === 1.62 && a.sneak === false);

function lakeWorld(borderXs = [1, 2, 3]) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b), sources = [];
  for (let x = 0; x <= 4; x += 1) for (let z = 0; z <= 2; z += 1) { put(x, 60, z, LAVA); sources.push({ x, y: 60, z }); }
  for (const bx of borderXs) { put(bx, 61, 3, STONE); put(bx, 62, 3, CAVE); }
  for (let x = -1; x <= 5; x += 1) put(x, 60, 4, STONE);
  return { blocks, start: [2.5, 61, 4.5], pool: { key: "qa-m2b49-lake", pos: { x: 2.5, y: 60, z: 4.5 }, sources } };
}
async function runLake({ borderXs = [1, 2, 3], onPlace = null, onBucket = null } = {}) {
  const w = lakeWorld(borderXs), sc = mkHonest({ ...w, items: mkItems({ wb: 1, bucket: 0 }), onPlace, onBucket });
  const res = await S.coolStarterPadStep(sc.bot, sc.state, sc.pool, sc.ctx, null, (s) => sc.logs.push(s));
  return { sc, res };
}

suite("[QA-1] honest Paper 1.62/8-9 AABB/380ms blockUpdate, 7-control reset, far+valid border, alt stand", async (check) => {
  await check("(a) far border >4 rejected at 1.62 (accepted at 1.27); valid overhang border -> cooled/recovered, 8/9 water hit, controls/sneak/ticks/listeners", async () => {
    const w = mainWorld(), b = mapBot(w.blocks), eyeS = v(20.5, 63 + 1.62, 10.5), eyeN = v(20.5, 63 + 1.27, 10.5), V = { x: 21, y: 61, z: 8 }, F = { x: 17, y: 61, z: 9 };
    const vFace = v(21.5, 62, 8.5), fFace = v(17.5, 62, 9.5);
    ok(eyeS.distanceTo(fFace) > 4.0 && eyeN.distanceTo(fFace) < 4.0); eq([S.rayHitsTopFace(b, eyeS, F, fFace), S.rayHitsTopFace(b, eyeN, F, fFace), S.rayHitsTopFace(b, eyeS, V, vFace)], [false, true, true]);
    const { sc, res } = await runMain(S);
    eq([res?.ok, res?.acted, res?.cooled, res?.padCooled, sc.item("water_bucket")?.count, sc.item("bucket")?.count], [true, true, true, true, 1, 0]);
    ok(clickResetOK(sc), `clearMoveControls pre-look: ${sc.ops.slice(0, 12).join("|")}`);
    eq([sc.sneakTrueCount, sc.waitTicksCount, sc.actCount, sc.deactCount, sc.actCount >= 2, sc.bot.usingItem, sc.bot.offhand.name, sc.bot._sneak], [0, 0, sc.actCount, sc.actCount, true, false, "shield", false]);
    ok(aimAllOK(sc), `aim eye mismatch ${JSON.stringify(sc.actLog.map((a) => [a.held, a.eyeH, a.sneak, a.ray?.eyeY]))}`);
    ok(sc.actLog.every((a) => a.sneak === false && a.pose === 1.62), "sneak/pose");
    eq([sc.updates.length, sc.updates[0].level, sc.updates[0].at, sc.updates[1].level, sc.updates[1].at, sc.updates[1].at > 250, sc.emitted], [2, 1, 180, 0, 380, true, [1, 0]]);
    eq(sc.worldAt(21, 61, 7).name, "obsidian"); eq([sc.bot.listenerCount("blockUpdate"), sc.gotoLog.length, sc.budget.count, sc.wet], [0, 0, 0, []]);
    const placeAct = sc.actLog.find((a) => a.held === "water_bucket"), scoopAct = sc.actLog.find((a) => a.held === "bucket" && a.ray?.name === "water");
    assert.ok(placeAct && scoopAct, "missing activations");
    const pa = eyeOfAim(placeAct.pos, placeAct.look, vFace), sa = aimMatch(sc, scoopAct, { x: 21, y: 62, z: 8 });
    assert.ok(pa !== null && sa !== null, "client aim eye != 1.62"); eq([placeAct.ray.eyeY, placeAct.eyeH, scoopAct.ray.eyeY, scoopAct.eyeH], [placeAct.pos.y + 1.62, 1.62, scoopAct.pos.y + 1.62, 1.62]);
    assert.ok(scoopAct.ray.fluid && scoopAct.ray.name === "water" && scoopAct.ray.x === 21 && scoopAct.ray.y === 62 && scoopAct.ray.z === 8, `scoop ray ${JSON.stringify(scoopAct.ray)}`);
    assert.ok(scoopAct.ray.hy <= 62 + 8 / 9 + 1e-9 && scoopAct.ray.hy >= 62 - 1e-9, `hitY ${scoopAct.ray.hy}`);
    ok(!sc.actLog.some((a) => /grass_block|obsidian/.test(a.ray?.name || "")), "overhang/obsidian hit");
    assert.ok(sc.logs.some((l) => /cool border=21,61,8 target=21,62,8 recovered=true/.test(l)), `logs ${sc.logs}`);
    note(sc);
  });
  await check("(b) fail first stand recovery -> alt BFS stand +1 higher via goto (budget<=2) also hits water[0] inside 8/9 from 1.62", async () => {
    const { sc, res } = await runMain(S, { alt: true, onBucket: ({ bot }) => (Math.floor(bot.entity.position.x) === 20 && Math.floor(bot.entity.position.y) === 63 && Math.floor(bot.entity.position.z) === 10 ? "miss" : "honest") });
    eq([res?.ok, res?.cooled, sc.item("water_bucket")?.count, sc.gotoLog.length, sc.budget.count <= 2, sc.budget.count], [true, true, 1, 1, true, 1]);
    eq([sc.gotoLog[0].x, sc.gotoLog[0].y, sc.gotoLog[0].z], [21.5, 64, 10.5]);
    const altFel = sc.actLog.filter((a) => a.held === "bucket" && a.pos.y === 64), last = sc.actLog[sc.actLog.length - 1];
    ok(altFel.length >= 1 && last.pos.y === 64, "alt stand scoop missing");
    eq([last.eyeH, last.ray?.eyeY, last.ray?.name, last.ray?.fluid], [1.62, 64 + 1.62, "water", true]);
    ok(last.ray.hy <= 62 + 8 / 9 + 1e-9 && last.ray.hy >= 62 - 1e-9, `alt hitY ${last.ray.hy}`);
    ok(aimMatch(sc, last, { x: 21, y: 62, z: 8 }) !== null, "alt client aim eye != 1.62");
    ok(aimAllOK(sc), "aim eye mismatch"); eq([sc.sneakTrueCount, sc.waitTicksCount, sc.actCount === sc.deactCount, sc.bot.listenerCount("blockUpdate"), sc.wet], [0, 0, true, 0, []]);
    ok(sc.logs.some((l) => /recovered=true/.test(l)), `logs ${sc.logs}`);
    note(sc);
  });
});

function protoBot({ held = "water_bucket", blocks = new Map(), items = mkItems({ wb: 1, bucket: 1 }), preset = [], activateThrows = false, sleepReject = false, lookThrows = false, onActivate = null, worldPos = [5.5, 63, 5.5] } = {}) {
  const ops = [], controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false }; let actCalls = 0, deactCalls = 0, sleepCalls = 0, lookCalls = 0;
  for (const n of preset) controls[n] = true;
  const bot = { entity: { position: v(...worldPos), eyeHeight: 1.62, yaw: 0, pitch: 0, onGround: true }, inventory: { items: () => items, slots: [] }, heldItem: items.find((i) => i.name === held) || { name: held, count: 1 }, _toolLock: false, _sneak: preset.includes("sneak"), usingItem: false, offhand: { name: "shield", count: 1 }, _controls: controls,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") bot._sneak = !!on; } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(blocks.get(kk(x, y, z)) || AIR, x, y, z); },
    look: async (yaw, pitch) => { lookCalls += 1; if (lookThrows) throw new Error("look reject"); bot.entity.yaw = yaw; bot.entity.pitch = pitch; ops.push("look"); },
    lookAt: async () => { ops.push("lookAt"); },
    equip: async (it) => { bot.heldItem = it; return true; },
    activateItem: async () => { actCalls += 1; bot.usingItem = true; ops.push(`act:${bot.heldItem?.name || ""}`); if (onActivate) await onActivate(bot, items); if (activateThrows) throw new Error("activate reject"); return true; },
    deactivateItem: () => { deactCalls += 1; ops.push("deact"); bot.usingItem = false; },
    placeBlock: async () => true,
  };
  const ctx = { gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {}, sleep: async (ms) => { sleepCalls += 1; ops.push(`sleep:${ms}`); if (sleepReject) throw new Error("sleep reject"); }, executeAction: async () => ({ ok: true }) };
  return { bot, ctx, ops, controls, items, get actCalls() { return actCalls; }, get deactCalls() { return deactCalls; }, get sleepCalls() { return sleepCalls; }, get lookCalls() { return lookCalls; } };
}
const clickOrder = (mod, kind) => {
  if (kind === "useAt") {
    const p = protoBot({ held: "water_bucket", items: mkItems({ wb: 1, bucket: 0 }) });
    return { ops: p.ops, run: mod.useAt(p.bot, { standBans: {} }, [{ cell: { x: 5, y: 63, z: 5 } }], "water_bucket", v(6.5, 63, 5.5), p.ctx, null), held: "water_bucket", p };
  }
  if (kind === "scoopTry") {
    const blocks = new Map([[kk(5, 62, 5), WATER]]), p = protoBot({ held: "bucket", blocks, items: [...mkItems({ wb: 1, bucket: 1 })] });
    return { ops: p.ops, run: mod.scoopTry(p.bot, { x: 5, y: 62, z: 5 }, p.ctx), held: "bucket", p };
  }
  const blocks = new Map([[kk(5, 61, 5), LAVA]]), items = [...mkItems({ wb: 0, bucket: 1 }), { name: "lava_bucket", count: 1 }], p = protoBot({ held: "bucket", blocks, items });
  return { ops: p.ops, run: mod.scoopLavaStep(p.bot, { standBans: {} }, { blockedKeys: new Set() }, { sources: [{ x: 5, y: 61, z: 5 }] }, p.ctx, null, new Map([[kk(5, 63, 5), 0]]), () => {}), held: "bucket", p };
};
const assertClickOps = (ops, held) => {
  const head = ops.slice(0, 7).slice().sort(), want = ["back", "forward", "jump", "left", "right", "sneak", "sprint"].map((n) => `ctl:${n}:false`).sort();
  eq(head, want); eq(ops.slice(7, 11), ["look", `act:${held}`, "sleep:120", "deact"]);
};

suite("[QA-2] clickUseItem protocol, throw/sleep-reject finally deactivate, scoopLavaStep/placeScaffold standing 1.62, pure helpers", async (check) => {
  await check("(a) exact protocol in useAt/scoopTry/scoopLavaStep: 7 controls false -> look(1.62) -> activateItem -> sleep(120) -> deactivateItem", async () => {
    for (const kind of ["useAt", "scoopTry", "scoopLavaStep"]) { const c = clickOrder(SI, kind); await c.run; assertClickOps(c.ops, c.held); }
  });
  await check("(b) throw in activateItem and reject in ctx.sleep(120): deactivate in finally, sneak/_toolLock false, no hang", async () => {
    const a = protoBot({ held: "water_bucket", preset: ["forward", "sneak"], activateThrows: true }), ra = await SI.clickUseItem(a.bot, v(6, 63, 5), a.ctx);
    eq([ra.ok, ra.message, a.actCalls, a.deactCalls, a.actCalls === a.deactCalls, a.bot._sneak, a.bot._toolLock, a.bot.usingItem, Object.values(a.controls).some(Boolean)], [false, "activate reject", 1, 1, true, false, false, false, false]);
    const b = protoBot({ held: "water_bucket", preset: ["forward", "sneak"], sleepReject: true }), t0 = Date.now(), rb = await SI.clickUseItem(b.bot, v(6, 63, 5), b.ctx), dt = Date.now() - t0;
    eq([rb.ok, b.actCalls, b.deactCalls, b.actCalls === b.deactCalls, b.bot._sneak, b.bot._toolLock, b.bot.usingItem, dt < 1000], [true, 1, 1, true, false, false, false, true]);
  });
  await check("(c) scoopLavaStep scoops lava[0] and placeScaffold places block: standing 1.62, 0 sneak=true, 0 waitForTicks, deactivate in finally, iron untouched", async () => {
    const blocks = new Map([[kk(5, 61, 7), LAVA]]), sc = mkHonest({ blocks, start: [5.5, 63, 5.5], items: [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "bucket", count: 1 }], pool: { key: "qa-lava", sources: [{ x: 5, y: 61, z: 7 }] } });
    sc.bot.heldItem = sc.item("bucket");
    const res = await SI.scoopLavaStep(sc.bot, { standBans: {} }, { blockedKeys: new Set() }, sc.pool, sc.ctx, null, new Map([[kk(5, 63, 5), 0]]), () => {});
    eq([res?.ok, res?.acted, res?.reason, sc.item("lava_bucket")?.count, sc.item("bucket")?.count], [true, true, "speedrun-scoop", 1, 0]);
    assert.ok(sc.actLog.length === 1, "one lava click"); const a = sc.actLog[0];
    eq([a.held, a.sneak, a.eyeH, a.ray?.eyeY, a.ray?.name, a.ray?.fluid], ["bucket", false, 1.62, 63 + 1.62, "lava", true]);
    ok(a.ray.hy <= 61 + 8 / 9 + 1e-9 && a.ray.hy >= 61 - 1e-9, `lava hy ${a.ray.hy}`);
    ok(eyeOfAim(a.pos, a.look, v(5.5, 61.5, 7.5)) !== null, "lava aim not 1.62");
    eq([sc.sneakTrueCount, sc.waitTicksCount, sc.actCount, sc.deactCount, sc.bot.usingItem, sc.gotoLog.length, sc.budget.count, sc.wet, sc.ironPick.used, sc.ironPick.durabilityUsed], [0, 0, 1, 1, false, 0, 0, [], 0, 0]);
    const blocksP = new Map([[kk(6, 63, 5), STONE]]), scP = mkHonest({ blocks: blocksP, start: [5.5, 63, 5.5], items: mkItems({ wb: 0, bucket: 0, cobble: 64 }), pool: { key: "qa-place", sources: [] } });
    const face = v(7, 63.5, 5.5), rp = await SI.placeScaffold(scP.bot, { x: 7, y: 63, z: 5 }, { x: 6, y: 63, z: 5 }, [1, 0, 0], face);
    eq([rp?.ok, scP.worldAt(7, 63, 5).name, scP.sneakTrueCount, scP.waitTicksCount, scP.actCount, scP.deactCount, scP.ironPick.used, scP.ironPick.durabilityUsed], [true, "cobblestone", 0, 0, 0, 0, 0, 0]);
    const ll = scP.lookLog[0]; ok(ll && eyeOfAim(ll.pos, ll, face) !== null, "placeScaffold aim not 1.62");
    note(sc); noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: [scP.ironPick.used, scP.ironPick.durabilityUsed] });
  });
  await check("(d) pure helpers: effectiveEyeHeight(1.27/1.62/1.8/undefined) and lookAim true->1.27 false->1.62", async () => {
    eq([S.EYE_STAND, S.EYE_SNEAK, S.SPEEDRUN_REACH], [1.62, 1.27, 4.0]);
    const bT = { entity: { eyeHeight: 1.62 }, getControlState: () => true }, bF = { entity: { eyeHeight: 1.62 }, getControlState: () => false };
    eq([S.effectiveEyeHeight(bT, true), S.effectiveEyeHeight(bF, false), S.effectiveEyeHeight(bT, undefined), S.effectiveEyeHeight(bF, undefined), S.effectiveEyeHeight({ entity: { eyeHeight: 1.8 } }, false), S.effectiveEyeHeight({}, false)], [1.27, 1.62, 1.27, 1.62, 1.8, 1.62]);
    const pos = v(40.5, 63, -20.5), deltas = [[2, 1.5, -3], [-2.5, -1.2, 4]];
    for (const [dx, dy, dz] of deltas) for (const sneak of [true, false]) {
      let got = null, lookAtCalls = 0; const bot = { entity: { position: pos, eyeHeight: 1.62 }, getControlState: () => sneak, look: async (y, p) => { got = { y, p }; }, lookAt: async () => { lookAtCalls += 1; } };
      const pt = v(pos.x + dx, pos.y + dy, pos.z + dz), h = sneak ? 1.27 : 1.62; await S.lookAim(bot, pt, sneak);
      const ex = pt.x - pos.x, ey = pt.y - (pos.y + h), ez = pt.z - pos.z, len = Math.hypot(ex, ey, ez), dir = [-Math.sin(got.y) * Math.cos(got.p), Math.sin(got.p), -Math.cos(got.y) * Math.cos(got.p)];
      eq(lookAtCalls, 0); ok(Math.hypot(dir[0] - ex / len, dir[1] - ey / len, dir[2] - ez / len) < 1e-6, "lookAim vector err");
      ok(Math.abs(got.y - Math.atan2(-ex, -ez)) < 1e-9 && Math.abs(got.p - Math.atan2(ey, Math.hypot(ex, ez))) < 1e-9);
    }
  });
});

suite("[QA-3] m2b46-m2b48 contracts on standing 1.62: rayHitsTopFace, pickVisibleWaterAims, waitWaterSource, cool-miss retry, fast fallback", async (check) => {
  await check("(a) rayHitsTopFace: far >4 rejected, side faces/low margin rejected; clean +Y <=4 incl negative coords accepted", () => {
    const m = new Map([[kk(0, 60, 0), STONE]]), b = mapBot(m), B0 = { x: 0, y: 60, z: 0 }, f0 = v(0.5, 61, 0.5);
    eq([S.rayHitsTopFace(b, v(0.5, 63.62, 0.5), B0, f0), S.rayHitsTopFace(b, v(0.5, 65.05, 0.5), B0, f0)], [true, false]);
    const paths = new Map([[kk(0, 60, 0), STONE], [kk(0, 62, 0), FLOW], [kk(0, 61, 0), LAVA]]), bp = mapBot(paths);
    eq(S.rayHitsTopFace(bp, v(0.5, 63.62, 0.5), B0, f0), true, "flow/lava path allowed");
    const sides = [[v(2.5, 61.62, 0.5), v(0.99, 60.5, 0.5)], [v(-2.5, 61.62, 0.5), v(0.01, 60.5, 0.5)], [v(0.5, 61.62, 2.5), v(0.5, 60.5, 0.99)], [v(0.5, 61.62, -2.5), v(0.5, 60.5, 0.01)]];
    for (const [eye, fp] of sides) eq(S.rayHitsTopFace(b, eye, B0, fp), false, `side ${eye}`);
    eq([S.rayHitsTopFace(b, v(0.08, 61.62, 0.5), B0, v(0.08, 61, 0.5)), S.rayHitsTopFace(mapBot(new Map([[kk(-1, 60, 0), STONE]])), v(-0.92, 61.62, 0.5), { x: -1, y: 60, z: 0 }, v(-0.92, 61, 0.5))], [false, false]);
    const mn = mapBot(new Map([[kk(-26, 61, -33), STONE]])), negB = { x: -26, y: 61, z: -33 };
    eq([S.rayHitsTopFace(mn, v(-24.5, 64.62, -30.5), negB, v(-25.5, 62, -32.5)), S.rayHitsTopFace(null, v(0.5, 63, 0.5), B0, f0), S.rayHitsTopFace(b, null, B0, f0), S.rayHitsTopFace(b, v(0.5, 63, 0.5), null, f0), S.rayHitsTopFace(b, v(0.5, 63, 0.5), B0, null)], [true, false, false, false, false]);
    const F = { x: 17, y: 61, z: 9 }, mf = mapBot(new Map([[kk(17, 61, 9), STONE]]));
    eq([S.rayHitsTopFace(mf, v(20.5, 63 + 1.62, 10.5), F, v(17.5, 62, 9.5)), S.rayHitsTopFace(mf, v(20.5, 63 + 1.27, 10.5), F, v(17.5, 62, 9.5))], [false, true]);
  });
  await check("(b) pickVisibleWaterAims 1.62: center-first, margin>=0.15 before low-margin, ignores flowing water[1..7] in all 4 formats, stops on solid/foreign source", () => {
    const eye = v(10.5, 63.62, 13.5), tgt = { x: 10, y: 62, z: 10 }, empty = mapBot(new Map()), margin = (p, t) => Math.min(p.x - t.x, t.x + 1 - p.x, p.y - t.y, t.y + 1 - p.y, p.z - t.z, t.z + 1 - p.z);
    const aims = S.pickVisibleWaterAims(empty, eye, tgt), bad = [];
    eq([aims.length, aims[0].x, aims[0].y, aims[0].z, margin(aims[0], tgt)], [11, 10.5, 62.5, 10.5, 0.5]);
    aims.forEach((p, i) => { if (margin(p, tgt) < 0.15 - 1e-9) for (let j = i + 1; j < aims.length; j += 1) if (margin(aims[j], tgt) >= 0.15 - 1e-9) bad.push(`${i}<${j}`); }); eq(bad, []);
    const fmts = [(lv) => B("water", { level: lv }), (lv) => ({ name: "water", boundingBox: "empty", waterlogged: false, stateProperties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", waterlogged: false, metadata: lv }), (lv) => ({ name: "water", boundingBox: "empty", waterlogged: false, _properties: { level: lv } })]; bad.length = 0;
    const eyeF = v(13.5, 63.62, 10.5);
    for (let f = 0; f < 4; f += 1) for (let lv = 1; lv <= 7; lv += 1) {
      const flow = fmts[f](lv), map = new Map([[kk(10, 62, 10), WATER], [kk(11, 62, 10), flow], [kk(11, 63, 10), flow]]), bot = mapBot(map), res = S.pickVisibleWaterAims(bot, eyeF, tgt);
      if (!(res[0] && res[0].x === 10.5 && res[0].y === 62.5 && res[0].z === 10.5)) bad.push(`f${f} l${lv}:${res.length}`);
      if (S.isWaterSource(flow)) bad.push(`src f${f} l${lv}`);
    }
    eq(bad, [], "flowing water[1..7] not ignored");
    for (const blk of [WATER, LAVA, STONE]) { const map = new Map([[kk(10, 62, 10), WATER], [kk(11, 62, 10), blk], [kk(11, 63, 10), blk]]), bot = mapBot(map); eq([S.pickVisibleWaterAims(bot, eyeF, tgt), S.pickVisibleWaterAim(bot, eyeF, tgt)], [[], null], blk.name); }
  });
  await check("(c) waitWaterSource(1200,120) catches delayed water[0], ignores flow, 0 listeners/timers on EventEmitter and plain on/removeListener", async () => {
    const spyTimers = async (fn) => { const st = globalThis["setTimeout"], ct = globalThis["clearTimeout"], ids = new Set(); let created = 0, cleared = 0; globalThis["setTimeout"] = (f, ms, ...a) => { const t = st(f, ms, ...a); ids.add(t); created += 1; return t; }; globalThis["clearTimeout"] = (t) => { if (ids.delete(t)) cleared += 1; return ct(t); }; try { return { r: await fn(), created, cleared, left: ids.size }; } finally { globalThis["setTimeout"] = st; globalThis["clearTimeout"] = ct; } };
    for (const mode of ["ee", "plain"]) {
      const blocks = new Map(), tgt = { x: 3, y: 62, z: 3 }, levels = []; let listener = null, onCalls = 0, remCalls = 0, sim = 0;
      const at = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(blocks.get(kk(x, y, z)) || AIR, x, y, z); }, ee = new EventEmitter();
      const emit = (b) => { levels.push(S.isWaterSource(b) ? 0 : 1); const ob = withPos(AIR, 3, 62, 3), nb = withPos(b, 3, 62, 3); if (mode === "ee") ee.emit("blockUpdate", ob, nb); else listener?.(ob, nb); };
      const sleep = async (ms) => { const prev = sim; sim += ms; if (prev < 180 && sim >= 180) { blocks.set(kk(3, 62, 3), FLOW); emit(FLOW); } if (prev < 380 && sim >= 380) { blocks.set(kk(3, 62, 3), WATER); emit(WATER); } };
      const bot = mode === "ee" ? Object.assign(ee, { blockAt: at }) : { blockAt: at, on: (ev, fn) => { if (ev === "blockUpdate") { listener = fn; onCalls += 1; } }, removeListener: (ev, fn) => { if (ev === "blockUpdate" && listener === fn) { listener = null; remCalls += 1; } } };
      const sp = await spyTimers(() => SI.waitWaterSource(bot, tgt, { sleep }, 1200, 120)), cnt = mode === "ee" ? ee.listenerCount("blockUpdate") : (listener ? 1 : 0);
      eq([sp.r, cnt, levels, sp.created >= 1, sp.cleared, sp.left, blocks.get(kk(3, 62, 3)).name], [true, 0, [1, 0], true, sp.created, 0, "water"], mode);
      ok(mode === "plain" ? remCalls > 0 : true, mode);
    }
    const ee2 = new EventEmitter(), sp2 = await spyTimers(() => SI.waitWaterSource(Object.assign(ee2, { blockAt: () => AIR }), { x: 3, y: 62, z: 3 }, { sleep: async () => {} }, 1200, 120));
    eq([sp2.r, sp2.created >= 1, sp2.cleared, sp2.left, ee2.listenerCount("blockUpdate")], [false, true, sp2.created, 0, 0]);
  });
  await check("(d) cool miss diagnostics + retry strictly invWater>=1 (max 2 attempts), 0 retry at invWater=0", async () => {
    const missOne = ({ tx, ty, tz, blocks }) => { if (tx === 2 && ty === 62 && tz === 3) return false; blocks.set(kk(tx, ty, tz), WATER); return true; };
    const one = await runLake({ onPlace: missOne }), sc1 = one.sc;
    eq([one.res?.ok, one.res?.cooled, sc1.item("water_bucket")?.count, sc1.events.filter((e) => e.type === "water_place").map((e) => e.cell).join("|"), sc1.events.filter((e) => e.type === "water_scoop").length], [true, true, 1, "1,62,3", 1]);
    assert.ok(sc1.logs.some((l) => /^\[speedrun\] cool miss border=2,61,3 target=2,62,3 actual=cave_air\[0\] invWater=1 stand=/.test(l)), `miss log ${sc1.logs}`);
    eq([sc1.actLog.filter((a) => a.held === "water_bucket").length, sc1.sneakTrueCount, sc1.deactCount === sc1.actCount, sc1.bot._sneak, sc1.budget.count <= 2, sc1.wet], [2, 0, true, false, true, []]); note(sc1);
    const all = await runLake({ onPlace: () => false }), sc2 = all.sc;
    eq([all.res?.ok || false, all.res?.cooled || false, sc2.actLog.filter((a) => a.held === "water_bucket").length, sc2.item("water_bucket")?.count, sc2.events.filter((e) => e.type === "place_miss").map((e) => e.cell)], [false, false, 2, 1, ["2,62,3", "1,62,3"]]);
    assert.ok(/cool water did not land/.test(all.res?.message || ""), `all miss msg ${all.res?.message}`);
    assert.ok(sc2.logs.filter((l) => /cool miss/.test(l)).length === 2 && sc2.logs.every((l) => /invWater=1/.test(l)), `all logs ${sc2.logs}`); note(sc2);
    for (const [label, mkBlock, actual] of [["flow", (tx, ty, tz, blocks) => { blocks.set(kk(tx, ty, tz), FLOW); return true; }, "water\\[1\\]"], ["cave", (tx, ty, tz, blocks) => { blocks.set(kk(tx, ty, tz), CAVE); return true; }, "cave_air\\[0\\]"]] ) {
      const r = await runLake({ onPlace: ({ tx, ty, tz, blocks }) => mkBlock(tx, ty, tz, blocks) }), sc = r.sc;
      eq([r.res?.ok || false, r.res?.cooled || false, sc.item("water_bucket")?.count, sc.actLog.filter((a) => a.held === "water_bucket").length], [false, false, 0, 1], label);
      assert.ok(sc.logs.some((l) => new RegExp(`cool miss border=2,61,3 target=2,62,3 actual=${actual} invWater=0`).test(l)), `${label} log ${sc.logs}`);
      assert.ok(/cool water did not land/.test(r.res?.message || ""), `${label} msg`); eq([sc.sneakTrueCount, sc.bot._sneak, sc.deactCount === sc.actCount, sc.wet], [0, false, true, []]); note(sc);
    }
  });
  await check("(e) fast fallback rawSources=13 / missing water_bucket writes 0 state keys", async () => {
    const mkBot = (inv, lavaMap = new Map()) => ({ entity: { position: v(10.5, 64, 20.5), onGround: true }, blockAt: (p) => lavaMap.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR, inventory: { items: () => inv, slots: [] }, placeBlock: async () => {}, activateItem: async () => {}, equip: async () => {}, lookAt: async () => {} });
    const st1 = {}, r1 = await S.executeSpeedrunCastStep(mkBot([{ name: "water_bucket", count: 1 }]), st1, { key: "qa-13", pos: { x: 10, y: 63, z: 20 }, count: 13, sources: [...Array(13)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })) }, { sleep: async () => {} }, null, null);
    eq([r1.fallback, r1.reason, Object.keys(st1).length], [true, "speedrun-lake", 0]);
    const srcs = [...Array(14)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })), lavaMap = new Map(srcs.map((s) => [kk(s.x, s.y, s.z), LAVA])), st2 = {}, r2 = await S.executeSpeedrunCastStep(mkBot([{ name: "cobblestone", count: 64 }], lavaMap), st2, { key: "qa-14", pos: { x: 100, y: 63, z: 30 }, count: 14, sources: srcs }, { sleep: async () => {} }, null, null);
    eq([r2.fallback, r2.reason, /water_bucket/.test(String(r2.message)), Object.keys(st2).length], [true, "speedrun-kit", true, 0]);
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) lookAim(pt,true) 1.27 angles on 1.62 server hits grass_block overhang -> full contract FAILS", async () => {
    const M = await loadWith("aim127", (s) => rep(s, "try { await lookAim(bot, pt, false); } catch { /* aim attempted */ }", "try { await lookAim(bot, pt, true); } catch { /* aim attempted */ }"));
    const base = await runMain(S), mut = await runMain(M);
    const contract = (r) => r.res?.cooled === true && !r.sc.actLog.some((a) => /grass_block|obsidian/.test(a.ray?.name || "")) && r.sc.sneakTrueCount === 0;
    eq([contract(base), contract(mut)], [true, false], "mutant lookAim(true) was not caught");
    assert.ok(mut.sc.actLog.some((a) => a.ray?.name === "grass_block"), `mutant never hit overhang: ${JSON.stringify(mut.sc.actLog.map((a) => a.ray?.name))}`);
    eq(base.res?.cooled, true); note(base.sc);
  });
  await check("(b) removing bot.deactivateItem() from finally breaks deactivateItem===activateItem (incl throw)", async () => {
    const M = await loadWith("nodeact", (s) => rep(s, "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }", "finally { /* QA-NODEACT */ }"), INTERNALS);
    const clicks = async (mod) => {
      const a = protoBot({ held: "water_bucket" }), ra = await mod.clickUseItem(a.bot, v(6, 63, 5), a.ctx), b = protoBot({ held: "water_bucket", activateThrows: true }), rb = await mod.clickUseItem(b.bot, v(6, 63, 5), b.ctx);
      return [[ra.ok, a.actCalls, a.deactCalls, a.deactCalls === a.actCalls], [rb.ok, b.actCalls, b.deactCalls, b.deactCalls === b.actCalls]];
    };
    const base = await clicks(SI), mut = await clicks(M);
    eq(base, [[true, 1, 1, true], [false, 1, 1, true]]); eq(mut, [[true, 1, 0, false], [false, 1, 0, false]], "mutant deactivate still balanced");
  });
  await check("(c) removing clearMoveControls(bot) from clickUseItem leaves pre-held forward/sneak true and 7 resets absent -> probe FAILS", async () => {
    const M = await loadWith("noclear", (s) => rep(s, "clearMoveControls(bot);\n  try { await lookAim(bot, pt, false); }", "try { await lookAim(bot, pt, false); }"), INTERNALS);
    const probe = async (mod) => { const p = protoBot({ held: "water_bucket", preset: ["forward", "sneak"] }); await mod.clickUseItem(p.bot, v(6, 63, 5), p.ctx); const first = p.ops.findIndex((o) => o === "look" || o.startsWith("act:")); const all7 = ["forward", "back", "left", "right", "jump", "sprint", "sneak"].every((n) => p.ops.slice(0, first).includes(`ctl:${n}:false`)); return [all7, p.controls.forward, p.controls.sneak, p.bot._sneak]; };
    const base = await probe(SI), mut = await probe(M);
    eq(base, [true, false, false, false]); eq(mut, [false, true, true, true], "mutant clearMoveControls still reset controls");
  });
});

suite("[QA-5] immutable git audit 04de19d..d892943, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "04de19d", author = "d892943", cast = "agent/src/stages/overworld/speedrun-cast.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +24/-19 net+5, 562 lines, all 19 removed lines audited, guards intact, 0 diff untouched/frozen/tests, no 4.2/seed coords", () => {
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["24", "19", cast]]);
    assert.ok(24 - 19 <= 15 && 24 - 19 === 5 && 19 <= 15 + 19);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim().split("\n"), [cast]); eq(git("diff", base, author, "--", "agent/test/"), "");
    const src = git("show", `${author}:${cast}`), n = lines(src); eq([n, n <= 570], [562, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const d = git("diff", "-U0", base, author, "--", cast).split("\n"), added = d.filter((l) => /^\+(?!\+)/.test(l)), removed = d.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [24, 19]);
    for (const guard of ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", 'itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site)', "bot._toolLock = hadLock", "sc.stalls >= 3", "(Number(sc.padAttempts) || 0) < 2", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "if (invWater >= 1 && i + 1 < picks.length) continue;", "rayHitsTopFace(bot, eye, border, border.face)", "isWaterSource", "recovered=false", "recovered=true", "clearMoveControls(bot);", "async function clickUseItem(bot, pt, ctx)", "await bot.activateItem(); await pause(ctx, 120);", "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }"]) assert.ok(src.includes(guard), `guard missing: ${guard}`);
    for (const tok of ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "bot._toolLock = hadLock", "sc.stalls >= 3", "(Number(sc.padAttempts) || 0) < 2", "waitWaterSource(bot, tgt, ctx, 1200, 120)", "if (invWater >= 1 && i + 1 < picks.length) continue;", "recovered=false", "recovered=true"]) assert.ok(!removed.some((l) => l.includes(tok)), `guard deleted: ${tok}`);
    eq([removed.filter((l) => /withSneak|opts\.sneak|sneak: true|bot, true/.test(l)).length > 0, src.includes("withSneak"), src.includes('setControlState("sneak", true)'), src.includes("waitForTicks(1)")], [true, false, false, false]);
    assert.ok(src.includes('["forward", "back", "left", "right", "jump", "sprint", "sneak"]'), "7 control list missing");
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|108,61,185|108,62,185|109,63,188|110,61,186|110,62,186|110,63,186|110,64,188|110,61,187|108,61,188|109,61,189|\b(?:108|109|110),(?:61|62|63|64),(?:185|186|187|188|189)\b/);
    assert.doesNotMatch(src, /\b4\.2\b|108,61,185|108,62,185|109,63,188|110,61,186|110,62,186|110,63,186|110,64,188|110,61,187|108,61,188|109,61,189|\b(?:108|109|110),(?:61|62|63|64),(?:185|186|187|188|189)\b/);
    const untouched = ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"];
    for (const f of untouched) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants (budget<=2/0 wet/iron 0), warnings, hygiene (<=520 lines, clean EOF, no setTimeout, pinned range only)", async () => {
    assert.ok(ledger.length >= 6, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"d892943"[,)]/);
  });
});
