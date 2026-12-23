// m2b50-qa independent adversarial suite for pinned author range 4d4f8f1..63ca8e4 (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, kk = (x, y, z) => `${x},${y},${z}`, ok = (b, m) => assert.ok(b, m);
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [], noteRun = (o) => { ledger.push(o); eq([o.max <= 2, o.count <= 2, o.wet, o.iron], [true, true, 0, [0, 0]]); };
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url), S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadWith(tag, transform = (s) => s) {
  const url = new URL(SURL.href + `?qa-m2b50-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, LAVA_RE = /^(lava|flowing_lava)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const EMPTY_RE = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen|nether_portal)$/;
const fluidLvl = (b) => Number(b?.getProperties?.()?.level ?? b?.stateProperties?.level ?? b?._properties?.level ?? (typeof b?.metadata === "number" ? b.metadata : 0)) || 0;
function B(name, o = {}) { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (EMPTY_RE.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: o.meta ?? lvl, stateProperties: o.props ?? (FLUID_RE.test(name) ? { level: lvl } : undefined), _properties: o.props ?? (FLUID_RE.test(name) ? { level: lvl } : {}) }; b.getProperties = function () { return Object.assign({}, this._properties); }; return b; }
const AIR = B("air"), STONE = B("stone"), OBS = B("obsidian"), COBBLE = B("cobblestone"), LAVA = B("lava", { level: 0 }), WATER = B("water", { level: 0 }), FLOW = (l) => B("water", { level: l });
const withPos = (b, x, y, z) => Object.assign(Object.create(b), { position: new Vec3(x, y, z) });
const mapBot = (map) => ({ blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(map.get(kk(x, y, z)) || AIR, x, y, z); } });
function vclock() { let sim = 0, calls = 0; const ctx = { sleep: async (ms) => { calls += 1; sim += ms; } }; return { ctx, get sim() { return sim; }, get calls() { return calls; } }; }
const dynBot = (fn, ck) => ({ blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(fn(x, y, z, ck.sim) || AIR, x, y, z); } });

function trace8(blocks, pos, yaw, pitch, eyeH, maxD = 5) {
  const eye = { x: pos.x, y: pos.y + eyeH, z: pos.z }, cp = Math.cos(pitch), dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
  const at = (x, y, z) => blocks.get(kk(Math.floor(x), Math.floor(y), Math.floor(z))) || AIR;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), tEnter = 0, face = null;
  const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz), dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
  let mx = sx ? ((sx > 0 ? x + 1 : x) - eye.x) / dx : Infinity, my = sy ? ((sy > 0 ? y + 1 : y) - eye.y) / dy : Infinity, mz = sz ? ((sz > 0 ? z + 1 : z) - eye.z) / dz : Infinity;
  for (let g = 0; g < 200; g += 1) {
    const b = at(x, y, z), n = b.name, lvl = fluidLvl(b);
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

const MOLD_P = S.SPEEDRUN_MOLD_PLAN, OX = 14, OY = 70, OZ = -22, LAKE_Y = OY;
function lakeWorld({ permanentMold = false } = {}) {
  const blocks = new Map(), sources = [], put = (u, v, w, b, src = false) => { blocks.set(kk(OX + u, OY + v, OZ + w), b); if (src) sources.push({ x: OX + u, y: OY + v, z: OZ + w }); };
  for (let u = 0; u <= 3; u += 1) put(u, 0, 1, STONE);
  for (const [u, v, w] of MOLD_P.mold) { const standCell = v === 1 && w === 1 && (u === 1 || u === 2); put(u, v, w, standCell ? AIR : STONE); }
  put(1, 0, 0, LAVA, true); put(2, 0, 0, LAVA, true);
  for (const [u, v, w] of MOLD_P.frame) { if (v === 0) continue; put(u, v, w, u === 3 && v === 1 && w === 0 ? AIR : OBS); }
  for (const [u, v, w] of MOLD_P.interior) put(u, v, w, AIR);
  for (const [u, w] of [[1, 2], [0, 2], [0, 3], [2, 3]]) put(u, 0, w, LAVA, true);
  put(3, 0, 0, permanentMold ? STONE : LAVA, !permanentMold);
  if (permanentMold) put(0, 0, 0, LAVA, true);
  put(3, 0, -1, LAVA, true); put(3, 1, -1, STONE);
  put(6, 0, 1, LAVA, true); put(6, 0, 2, LAVA, true);
  for (let i = 0; i < 20; i += 1) put(20 + i, 0, 0, LAVA, true);
  put(6, 1, 5, WATER); put(5, 1, 5, WATER);
  return { blocks, sources, pool: { key: permanentMold ? "qa-m2b50-blocked" : "qa-m2b50-lake", pos: { x: OX + 1.5, y: LAKE_Y, z: OZ + 1.5 }, sources }, start: [OX + 0.5, OY + 1, OZ + 1.5] };
}

const mkItems = () => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }, { name: "cobblestone", count: 64 }];
function mkSim({ blocks, start, items, pool }) {
  const sched = [], ops = [], actLog = [], lookLog = [], gotoLog = [], logs = [], wet = [], snaps = []; let sim = 0, sq = 0, flowCells = [];
  const obsAtLake = () => { let n = 0; for (const [k, b] of blocks) if (b.name === "obsidian" && Number(k.split(",")[1]) === OY) n += 1; return n; };
  const at = (ms, fn) => sched.push({ t: sim + ms, s: (sq += 1), fn });
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const bot = new EventEmitter();
  const controls = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
  Object.assign(bot, { entity: { position: v(...start), eyeHeight: 1.62, yaw: 0, pitch: 0, onGround: true }, inventory: { items: () => items, slots: [] }, heldItem: items[0], _toolLock: false, _sneak: false, usingItem: false, offhand: { name: "shield", count: 1 },
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls) { controls[n] = !!on; ops.push(`ctl:${n}:${!!on}`); if (n === "sneak") bot._sneak = !!on; } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return withPos(worldAt(x, y, z), x, y, z); },
    look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; ops.push("look"); lookLog.push({ yaw, pitch, pos: bot.entity.position.clone() }); },
    lookAt: async (pt) => { const p = bot.entity.position, h = 1.62; await bot.look(Math.atan2(-(pt.x - p.x), -(pt.z - p.z)), Math.atan2(pt.y - (p.y + h), Math.hypot(pt.x - p.x, pt.z - p.z))); },
    equip: async (it) => { ops.push(`equip:${it?.name || ""}`); bot.heldItem = it; return true; },
  });
  const add = (n, d = 1) => { let it = items.find((i) => i.name === n); if (!it) { it = { name: n, count: 0 }; items.push(it); } it.count += d; return it; };
  const take = (n) => { const it = items.find((i) => i.name === n && i.count > 0); if (!it) return false; it.count -= 1; return true; };
  const isSrc = (k) => { const b = blocks.get(k); return !!b && b.name === "water" && fluidLvl(b) === 0; };
  function startCool(tx, ty, tz) {
    const dist = new Map([[kk(tx, ty, tz), 0]]), q = [[tx, ty, tz]];
    for (let h = 0; h < q.length; h += 1) { const [x, y, z] = q[h], d = dist.get(kk(x, y, z)); if (d >= 7) continue;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, nz = z + dz, k = kk(nx, y, nz); if (dist.has(k)) continue; const b = worldAt(nx, y, nz); if (b.boundingBox === "block") continue; if (b.name === "water" && fluidLvl(b) === 0) continue; dist.set(k, d + 1); q.push([nx, y, nz]); } }
    for (const [k, d] of dist) { if (d === 0) continue; const [x, y, z] = k.split(",").map(Number);
      at(250 * d, () => { if (!isSrc(kk(tx, ty, tz)) || worldAt(x, y, z).boundingBox === "block") return; blocks.set(k, FLOW(d)); flowCells.push({ x, y, z, level: d }); if (LAVA_RE.test(worldAt(x, y - 1, z).name)) blocks.set(kk(x, y - 1, z), OBS); }); }
  }
  bot.activateItem = async () => {
    const heldName = bot.heldItem?.name || ""; ops.push(`act:${heldName}`);
    actLog.push({ held: heldName, sneak: bot._sneak, eyeH: 1.62, pos: bot.entity.position.clone(), look: { yaw: bot.entity.yaw, pitch: bot.entity.pitch } });
    const res = trace8(blocks, bot.entity.position, bot.entity.yaw, bot.entity.pitch, 1.62, 5);
    if (heldName === "water_bucket") {
      if (res && !res.fluid && res.face) { const tx = res.x + res.face[0], ty = res.y + res.face[1], tz = res.z + res.face[2], cur = worldAt(tx, ty, tz);
        if (cur.boundingBox === "empty" && /^(air|cave_air|void_air)$/.test(cur.name)) { blocks.set(kk(tx, ty, tz), WATER); take("water_bucket"); bot.heldItem = add("bucket", 1); startCool(tx, ty, tz); } }
    } else if (heldName === "bucket") {
      if (res && res.fluid && res.name === "water") { const cur = worldAt(res.x, res.y, res.z);
        if (cur.name === "water" && fluidLvl(cur) === 0) { blocks.set(kk(res.x, res.y, res.z), AIR); take("bucket"); bot.heldItem = add("water_bucket", 1);
          const fc = flowCells; flowCells = []; for (const c of fc) { const L = c.level; at(250 * L, () => { const b = worldAt(c.x, c.y, c.z); if (b.name === "water" && fluidLvl(b) > 0) blocks.set(kk(c.x, c.y, c.z), AIR); }); } } }
    }
    return true;
  };
  bot.deactivateItem = () => { ops.push("deact"); bot.usingItem = false; };
  bot.placeBlock = async (ref, face) => { const p = ref.position.offset(face.x, face.y, face.z), x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); blocks.set(kk(x, y, z), COBBLE); return true; };
  const budget = { count: 0, used: 0, max: 2 }, state = {};
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)),
    sleep: async (ms) => { ops.push(`sleep:${ms}`); await advance(ms); },
    executeAction: async (b, cmd) => { if (cmd.type === "equip") return { ok: true }; if (cmd.type !== "goto") return { ok: false, message: "unexpected" };
      gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z }); const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), bad = (q) => q.waterlogged || FLUID_RE.test(q.name) || HOT_RE.test(q.name);
      for (const yy of [ty, ty + 1]) if (bad(worldAt(tx, yy, tz))) wet.push(kk(tx, ty, tz));
      bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" }; } };
  function advance(ms) { const before = sim, target = sim + ms; for (;;) { let next = null; for (const e of sched) if (e.t <= target && (!next || e.t < next.t || (e.t === next.t && e.s < next.s))) next = e; if (!next) break; sched.splice(sched.indexOf(next), 1); sim = Math.max(sim, next.t); next.fn(); } sim = target; for (const th of [450, 900]) if (before < th && sim >= th) snaps.push({ t: th, obs: obsAtLake() }); }
  const iron = items.find((i) => i.name === "iron_pickaxe");
  return { bot, ctx, state, pool, logs, wet, gotoLog, lookLog, actLog, ops, budget, worldAt, items, snaps, get sim() { return sim; }, get sneakTrue() { return ops.filter((o) => o === "ctl:sneak:true").length; }, get iron() { return [iron.used, iron.durabilityUsed]; } };
}
async function runFull(mod, w = lakeWorld()) {
  const sc = mkSim({ blocks: w.blocks, start: w.start, items: mkItems(), pool: w.pool });
  const r1 = await mod.executeSpeedrunCastStep(sc.bot, sc.state, w.pool, sc.ctx);
  const r2 = await mod.executeSpeedrunCastStep(sc.bot, sc.state, w.pool, sc.ctx);
  return { w, sc, r1, r2 };
}
async function runBlocked(mod) { const w = lakeWorld({ permanentMold: true }), sc = mkSim({ blocks: w.blocks, start: w.start, items: mkItems(), pool: w.pool });
  const r1 = await mod.executeSpeedrunCastStep(sc.bot, sc.state, w.pool, sc.ctx), s1 = sc.state._speedrunCast ? { padAttempts: sc.state._speedrunCast.padAttempts, padCooled: sc.state._speedrunCast.padCooled } : null;
  const r2 = await mod.executeSpeedrunCastStep(sc.bot, sc.state, w.pool, sc.ctx), s2 = sc.state._speedrunCast ? { padAttempts: sc.state._speedrunCast.padAttempts, padCooled: sc.state._speedrunCast.padCooled } : null;
  return { w, sc, r1, r2, s1, s2 }; }
const clickResetOK = (sc) => { const i = sc.ops.findIndex((o) => o === "look" || o.startsWith("act:")); return i >= 7 && ["forward", "back", "left", "right", "jump", "sprint", "sneak"].every((n) => sc.ops.slice(0, i).includes(`ctl:${n}:false`)) && sc.sneakTrue === 0; };

suite("[QA-1] MC 1.21.1 spread/drain physics + waitCoolSpread matrix", async (check) => {
  await check("(a) end-to-end cool(spread>=900ms) -> scoop(1.62) -> drain(foreign water[0] kept) -> site -> build, 0 goto/wet/sneak", async () => {
    const { w, sc, r1, r2 } = await runFull(S);
    eq([r1?.reason, r1?.acted, r1?.fallback, r2?.reason, r2?.acted, r2?.fallback], ["speedrun-cool", true, false, "speedrun-build", true, false]);
    const cs = sc.state._speedrunCast; ok(cs && cs.site, "site missing after tick2");
    eq([sc.state._speedrunCast.padAttempts, sc.state._speedrunCast.padCooled, sc.state._speedrunCast.stage], [1, false, "build"]);
    const coolLog = sc.logs.find((l) => /^\[speedrun\] cool border=.*target=.*recovered=true/.test(l));
    assert.ok(coolLog, `cool log missing: ${sc.logs.join("\n")}`);
    const g = /^\[speedrun\] cool border=(\d+),(\d+),(-?\d+) target=(-?\d+),(-?\d+),(-?\d+) recovered=true newObs=(\d+) flowDist=(\d+) drained=(true|false) stand=/.exec(coolLog);
    assert.ok(g, `cool log shape: ${coolLog}`);
    const newObs = Number(g[7]), flowDist = Number(g[8]);
    assert.ok(newObs >= 6 && newObs <= 8, `newObs=${newObs}`); assert.ok(flowDist >= 3, `flowDist=${flowDist}`); eq(g[9], "true");
    eq([sc.worldAt(20, 71, -17).name, fluidLvl(sc.worldAt(20, 71, -17)), sc.worldAt(19, 71, -17).name, fluidLvl(sc.worldAt(19, 71, -17))], ["water", 0, "water", 0], "foreign pond source altered");
    eq([sc.gotoLog.length, sc.budget.count <= 2, sc.wet, sc.sneakTrue, sc.iron, sc.bot._sneak], [0, true, [], 0, [0, 0], false]);
    ok(clickResetOK(sc), `clear controls pre-look: ${sc.ops.slice(0, 10).join("|")}`);
    eq([sc.actLog.every((a) => a.sneak === false && a.eyeH === 1.62), sc.actLog.some((a) => a.held === "water_bucket"), sc.actLog.some((a) => a.held === "bucket"), sc.ops.filter((o) => o === "deact").length === sc.ops.filter((o) => o.startsWith("act:")).length], [true, true, true, true]);
    ok(!sc.logs.some((l) => /padUnavailable/.test(l)), "unexpected padUnavailable");
    eq([sc.snaps.find((x) => x.t === 450)?.obs, sc.snaps.find((x) => x.t === 900)?.obs].map((n, i) => (i === 0 ? n >= 2 && n <= 4 : n >= 6 && n <= 8)), [true, true]);
    eq([sc.worldAt(OX + 1, OY, OZ).name, sc.worldAt(OX + 3, OY, OZ).name, sc.worldAt(OX + 1, 71, OZ + 1).name, sc.worldAt(OX + 2, 71, OZ + 1).name, sc.worldAt(OX, 71, OZ + 1).name], ["obsidian", "obsidian", "cobblestone", "air", "air"]);
    eq([sc.items.find((i) => i.name === "water_bucket")?.count, sc.items.find((i) => i.name === "bucket")?.count], [1, 0]);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: sc.iron });
    eq(w.sources.length, 30);
  });
  await check("(b) waitCoolSpread matrix: beforeObs exclusion/cap, early newObs=8@450, 6+flow3@900, newObs5 cap, noop sleep, negative/undefined", async () => {
    const target = { x: 10, y: 60, z: 10 }, obsAt = (pk) => { const [x, z] = pk; return kk(x, 59, z); };
    const eight = [[9, 9], [10, 9], [11, 9], [9, 10], [11, 10], [9, 11], [10, 11], [11, 11]].map(([x, z]) => kk(x, 59, z));
    { const ck = vclock(), bot = dynBot((x, y, z) => (eight.includes(kk(x, y, z)) ? OBS : AIR), ck);
      const r = await S.waitCoolSpread(bot, target, new Set(eight), ck.ctx);
      eq([r.newObs, r.elapsed, ck.calls, ck.sim], [0, 1350, 9, 1350]); }
    { const ck = vclock(), bot = dynBot((x, y, z, s) => (s >= 400 && eight.includes(kk(x, y, z)) ? OBS : AIR), ck);
      const r = await S.waitCoolSpread(bot, target, new Set(), ck.ctx);
      eq([r.newObs, r.elapsed, ck.calls, r.elapsed < 900], [8, 450, 3, true]); }
    { const six = eight.slice(0, 6), ck = vclock(), bot = dynBot((x, y, z) => (six.includes(kk(x, y, z)) ? OBS : kk(x, y, z) === kk(13, 60, 10) ? WATER : AIR), ck);
      const r = await S.waitCoolSpread(bot, target, new Set(), ck.ctx);
      eq([r.newObs, r.maxFlowDist, r.elapsed, ck.calls], [6, 3, 900, 6]); }
    { const five = eight.slice(0, 5), ck = vclock(), bot = dynBot((x, y, z) => (five.includes(kk(x, y, z)) ? OBS : kk(x, y, z) === kk(13, 60, 10) ? WATER : AIR), ck);
      const r = await S.waitCoolSpread(bot, target, new Set(), ck.ctx);
      eq([r.newObs, r.maxFlowDist, r.elapsed, ck.calls], [5, 3, 1350, 9]); }
    { let calls = 0; const t0 = Date.now(), r = await S.waitCoolSpread(mapBot(new Map()), target, undefined, { sleep: async () => { calls += 1; } });
      eq([r.newObs, r.elapsed, calls, Date.now() - t0 < 50], [0, 1350, 9, true]); }
    { const negTarget = { x: -40, y: 62, z: -55 }, neg = [[-42, -56], [-41, -56], [-40, -56], [-42, -55], [-40, -55], [-42, -54], [-41, -54], [-40, -54]].map(([x, z]) => kk(x, 61, z));
      const ck = vclock(), bot = dynBot((x, y, z) => (neg.includes(kk(x, y, z)) ? OBS : AIR), ck);
      const r = await S.waitCoolSpread(bot, negTarget, undefined, ck.ctx);
      eq([r.newObs, r.elapsed, ck.calls], [8, 150, 1]);
      const ck2 = vclock(), r2 = await S.waitCoolSpread(dynBot(() => AIR, ck2), negTarget, null, ck2.ctx);
      eq([r2.newObs, r2.elapsed], [0, 1350]); }
  });
});

suite("[QA-2] waitWaterDrain matrix", async (check) => {
  await check("(a) dry t=0 no sleeps; foreign water[0] in 5 formats ignored; negative dry", async () => {
    const target = { x: 10, y: 60, z: 10 }, ck = vclock(), dry = dynBot(() => AIR, ck);
    eq(await S.waitWaterDrain(dry, target, ck.ctx), { drained: true, residualFlow: 0, elapsed: 0 }); eq(ck.calls, 0);
    const fmts = [(lv) => B("water", { level: lv }), (lv) => ({ name: "water", boundingBox: "empty", stateProperties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", _properties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", metadata: lv }), () => ({ name: "water", boundingBox: "empty" })];
    const offs = [[2, 0], [-3, 4], [6, -6], [0, 5], [-6, 0], [4, -4]];
    for (let f = 0; f < fmts.length; f += 1) { const key = kk(10 + offs[f][0], 60, 10 + offs[f][1]), ck2 = vclock(), bot = dynBot((x, y, z) => (kk(x, y, z) === key ? fmts[f](0) : AIR), ck2);
      eq(await S.waitWaterDrain(bot, target, ck2.ctx), { drained: true, residualFlow: 0, elapsed: 0 }, `foreign fmt${f}`); eq(ck2.calls, 0); }
    const keys = offs.map(([dx, dz], i) => kk(10 + dx, 60, 10 + dz)), ck3 = vclock(), mix = dynBot((x, y, z) => { const k = kk(x, y, z), i = keys.indexOf(k); return i >= 0 ? fmts[i % fmts.length](0) : AIR; }, ck3);
    eq(await S.waitWaterDrain(mix, target, ck3.ctx), { drained: true, residualFlow: 0, elapsed: 0 }); eq(ck3.calls, 0);
    const negT = { x: -30, y: 62, z: -45 }, ck4 = vclock();
    eq(await S.waitWaterDrain(dynBot(() => AIR, ck4), negT, ck4.ctx), { drained: true, residualFlow: 0, elapsed: 0 }); eq(ck4.calls, 0);
  });
  await check("(b) flowing water[1..7] in all 4 formats holds until dry; target water[0]/water[1] holds; cap 1800; negative", async () => {
    const target = { x: 10, y: 60, z: 10 };
    const ffmts = [(lv) => B("water", { level: lv }), (lv) => ({ name: "water", boundingBox: "empty", stateProperties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", _properties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", metadata: lv })];
    for (let f = 0; f < 4; f += 1) for (let lv = 1; lv <= 7; lv += 1) { const ck = vclock(), key = kk(12, 60, 10), bot = dynBot((x, y, z, s) => (kk(x, y, z) === key && s < 380 ? ffmts[f](lv) : AIR), ck);
      const r = await S.waitWaterDrain(bot, target, ck.ctx); eq([r.drained, r.residualFlow, r.elapsed, ck.calls, r.elapsed > 0], [true, 0, 400, 4, true], `fmt${f} lv${lv}`); }
    for (const tb of [WATER, FLOW(1)]) { const ck = vclock(), bot = dynBot((x, y, z, s) => (kk(x, y, z) === kk(10, 60, 10) && s < 250 ? tb : AIR), ck);
      const r = await S.waitWaterDrain(bot, target, ck.ctx); eq([r.drained, r.residualFlow, r.elapsed, ck.calls], [true, 0, 300, 3], `target ${tb.name}/${fluidLvl(tb)}`); }
    { const ck = vclock(), bot = dynBot((x, y, z) => (kk(x, y, z) === kk(13, 60, 15) ? FLOW(2) : AIR), ck);
      const r = await S.waitWaterDrain(bot, target, ck.ctx); eq([r.drained, r.residualFlow, r.elapsed, ck.calls], [false, 1, 1800, 18]); }
    { const negT = { x: -30, y: 62, z: -45 }, ck = vclock(), bot = dynBot((x, y, z, s) => (kk(x, y, z) === kk(-28, 62, -45) && s < 200 ? FLOW(3) : AIR), ck);
      const r = await S.waitWaterDrain(bot, negT, ck.ctx); eq([r.drained, r.residualFlow, r.elapsed, ck.calls], [true, 0, 200, 2]); }
  });
});

suite("[QA-3] padCooled lock release, diagnostics and fast-fallback", async (check) => {
  await check("(a) 1st cool keeps padAttempts=1/padCooled=false; tick2 runs 2nd cool (not padUnavailable)", async () => {
    const { sc, r1, r2, s1, s2 } = await runBlocked(S);
    eq([r1?.reason, r1?.acted, s1], ["speedrun-cool", true, { padAttempts: 1, padCooled: false }]);
    eq([r2?.reason, r2?.acted, r2?.fallback, s2], ["speedrun-cool", true, false, { padAttempts: 2, padCooled: true }]);
    ok(!sc.logs.some((l) => /padUnavailable/.test(l)), `padUnavailable after tick2: ${sc.logs.join("\n")}`);
    eq([sc.logs.filter((l) => /cool border=.*recovered=true/.test(l)).length, sc.actLog.filter((a) => a.held === "water_bucket").length], [2, 2]);
    eq([sc.sneakTrue, sc.wet, sc.iron, sc.budget.count <= 2], [0, [], [0, 0], true]);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: sc.iron });
  });
  await check("(b) tick3 padUnavailable: valid JSON hist, y62Bfs matches BFS(y=lakeY+1), flow counts flowing only (foreign water[0] excluded)", async () => {
    const { w, sc, r2 } = await runBlocked(S);
    eq([r2?.reason, r2?.acted], ["speedrun-cool", true]);
    const bx = Math.floor(sc.bot.entity.position.x), bz = Math.floor(sc.bot.entity.position.z), ly = LAKE_Y + 1;
    const flowKeys = [], waterKeys = [];
    for (let dx = -6; dx <= 6 && flowKeys.length < 3; dx += 1) for (const dz of [5, -5, 4]) { const x = bx + dx, z = bz + dz; if (Math.abs(x - bx) <= 6 && Math.abs(z - bz) <= 6 && sc.worldAt(x, ly, z).name === "air") flowKeys.push(kk(x, ly, z)); }
    for (let dx = -6; dx <= 6 && waterKeys.length < 4; dx += 1) for (const dz of [3, -3]) { const x = bx + dx, z = bz + dz; if (Math.abs(x - bx) <= 6 && Math.abs(z - bz) <= 6 && sc.worldAt(x, ly, z).name === "air" && !flowKeys.includes(kk(x, ly, z))) waterKeys.push(kk(x, ly, z)); }
    eq([flowKeys.length, waterKeys.length], [3, 4]);
    const ffmts = [(lv) => B("water", { level: lv }), (lv) => ({ name: "water", boundingBox: "empty", stateProperties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", _properties: { level: lv } }), (lv) => ({ name: "water", boundingBox: "empty", metadata: lv })];
    flowKeys.forEach((k, i) => w.blocks.set(k, ffmts[i](i + 1)));
    waterKeys.forEach((k) => w.blocks.set(k, WATER));
    const bfsNow = S.speedrunBfsReachable(sc.bot, sc.bot.entity.position, 420), expY62 = [...bfsNow.keys()].filter((k) => Number(k.split(",")[1]) === ly).length;
    const r3 = await S.executeSpeedrunCastStep(sc.bot, sc.state, w.pool, sc.ctx);
    eq([r3?.fallback, r3?.reason, r3?.acted, sc.state._speedrunCast], [true, "speedrun-no-site", false, null]);
    const pl = sc.logs.find((l) => /\[speedrun\] fallback reason=speedrun-no-site padUnavailable/.test(l));
    assert.ok(pl, `padUnavailable log missing: ${sc.logs.join("\n")}`);
    const m = /padUnavailable y62Bfs=(\d+) flow=(\d+) hist=(\{.*\})$/.exec(pl); assert.ok(m, `log shape: ${pl}`);
    eq([Number(m[1]), Number(m[2])], [expY62, 3]);
    const hist = JSON.parse(m[3]), keys = ["origins", "lakeTouch", "frame", "interior", "mold", "free", "stands"];
    eq(Object.keys(hist), keys); for (const k of keys) eq([typeof hist[k], hist[k] >= 0, Number.isInteger(hist[k])], ["number", true, true], k);
    assert.ok(hist.mold >= 1 && hist.origins >= 1, `hist ${m[3]}`);
    eq([sc.worldAt(...flowKeys[0].split(",").map(Number)).name, fluidLvl(sc.worldAt(...flowKeys[0].split(",").map(Number))), sc.worldAt(...waterKeys[0].split(",").map(Number)).name, fluidLvl(sc.worldAt(...waterKeys[0].split(",").map(Number)))], ["water", 1, "water", 0]);
    eq([sc.sneakTrue, sc.wet, sc.iron], [0, [], [0, 0]]);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: sc.wet.length, iron: sc.iron });
  });
  await check("(c) planSpeedrunSite diag/no-diag identical; (d) fast fallback rawSources=13 / missing water_bucket writes 0 state keys", async () => {
    const w = lakeWorld();
    const bot = { entity: { position: v(...w.start), eyeHeight: 1.62 }, blockAt: mapBot(w.blocks).blockAt };
    eq(S.planSpeedrunSite(bot, {}, w.pool), null);
    for (const [u, z] of [[1, 0], [3, 0], [1, 2], [0, 2], [0, 3], [2, 3], [2, 0]]) w.blocks.set(kk(OX + u, OY, OZ + z), OBS);
    const dg = { origins: 0, lakeTouch: 0, frame: 0, interior: 0, mold: 0, free: 0, stands: 0 };
    const a = S.planSpeedrunSite(bot, {}, w.pool, { diag: dg }), b = S.planSpeedrunSite(bot, {}, w.pool), c = S.planSpeedrunSite(bot, {}, w.pool, { diag: null }), d = S.planSpeedrunSite(bot, {}, w.pool, {});
    eq([a?.key, b?.key, c?.key, d?.key, a?.needed, b?.needed], [`${OX},${OY},${OZ},x`, `${OX},${OY},${OZ},x`, `${OX},${OY},${OZ},x`, `${OX},${OY},${OZ},x`, 1, 1]);
    eq(a, b); eq(a, d); eq(c, d); eq(dg, { origins: 4, lakeTouch: 2, frame: 0, interior: 0, mold: 1, free: 0, stands: 0 });
    const tiny = (inv, map = new Map()) => ({ entity: { position: v(10.5, 64, 20.5), onGround: true }, blockAt: mapBot(map).blockAt, inventory: { items: () => inv, slots: [] }, placeBlock: async () => {}, activateItem: async () => {}, equip: async () => {}, lookAt: async () => {} });
    const st1 = {}, p13 = { key: "qa-13", pos: { x: 10, y: 63, z: 20 }, count: 13, sources: [...Array(13)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })) };
    const r1 = await S.executeSpeedrunCastStep(tiny([{ name: "water_bucket", count: 1 }]), st1, p13, { sleep: async () => {} });
    eq([r1.fallback, r1.reason, Object.keys(st1).length], [true, "speedrun-lake", 0]);
    const srcs = [...Array(14)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })), lmap = new Map(srcs.map((s) => [kk(s.x, s.y, s.z), LAVA])), st2 = {};
    const r2 = await S.executeSpeedrunCastStep(tiny([{ name: "cobblestone", count: 64 }], lmap), st2, { key: "qa-14", pos: { x: 100, y: 63, z: 30 }, count: 14, sources: srcs }, { sleep: async () => {} });
    eq([r2.fallback, /water_bucket/.test(String(r2.message)), Object.keys(st2).length], [true, true, 0]);
  });
});

suite("[QA-4] negative controls via in-memory mutation (3 branches, no disk writes)", async (check) => {
  await check("(a) fixed pause(400) instead of waitCoolSpread -> spread/site branch FAILS (only 2 obs, mold lava, no build)", async () => {
    const A = "if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { spread = await waitCoolSpread(bot, tgt, beforeObs, ctx); pick = cand; target = tgt; break; }";
    const B0 = "if (!spread) spread = await waitCoolSpread(bot, target, beforeObs, ctx);";
    const M = await loadWith("fixed400", (s) => { s = rep(s, A, "if (await waitWaterSource(bot, tgt, ctx, 1200, 120)) { await pause(ctx, 400); spread = { newObs: 0, maxFlowDist: 0, elapsed: 0 }; pick = cand; target = tgt; break; }"); return rep(s, B0, "if (!spread) { await pause(ctx, 400); spread = { newObs: 0, maxFlowDist: 0, elapsed: 0 }; }"); });
    const one = async (mod) => { const w = lakeWorld(), sc = mkSim({ blocks: w.blocks, start: w.start, items: mkItems(), pool: w.pool }); const r = await mod.executeSpeedrunCastStep(sc.bot, sc.state, w.pool, sc.ctx); return { w, sc, r, site: S.planSpeedrunSite({ entity: { position: v(...w.start), eyeHeight: 1.62 }, blockAt: mapBot(w.blocks).blockAt }, {}, w.pool) }; };
    const base = await runFull(S), mut = await runFull(M), b1 = await one(S), m1 = await one(M);
    eq([base.r2?.reason, base.r2?.acted], ["speedrun-build", true]);
    eq([mut.r2?.reason === "speedrun-build", mut.r2?.acted, b1.site?.key, m1.site], [false, true, `${OX},${OY},${OZ},x`, null]);
    ok(!m1.sc.state._speedrunCast?.site, "mutant planned site after 400ms");
    noteRun({ max: base.sc.budget.max, count: base.sc.budget.count, wet: base.sc.wet.length, iron: base.sc.iron });
  });
  await check("(b) removing waitWaterDrain leaves flowing water -> no build; counting foreign water[0] blocks drain (drained=false)", async () => {
    const M1 = await loadWith("nodrain", (s) => rep(s, "const dr = await waitWaterDrain(bot, target, ctx);", "const dr = { drained: true, residualFlow: 0, elapsed: 0 };"));
    const base = await runFull(S), mut1 = await runFull(M1);
    eq([base.r2?.reason, base.r2?.acted], ["speedrun-build", true]);
    eq([mut1.r2?.reason === "speedrun-build", mut1.sc.state._speedrunCast?.site || null], [false, null]);
    const M2 = await loadWith("foreignwater", (s) => rep(s, "(fluidLevel(b) > 0 || (dx === 0 && dz === 0))", "true"));
    const mut2 = await runFull(M2);
    const mut2Log = mut2.sc.logs.find((l) => /^\[speedrun\] cool border=.*recovered=true/.test(l)) || "", baseLog = base.sc.logs.find((l) => /^\[speedrun\] cool border=.*recovered=true/.test(l)) || "";
    ok(/drained=true/.test(baseLog), `base drained log ${baseLog}`); ok(/drained=false/.test(mut2Log), `mutant drained should fail: ${mut2Log}`);
    eq(mut2.r2?.reason, "speedrun-build");
  });
  await check("(c) restoring !sc.padCooled && + early padCooled=true -> tick2 hits padUnavailable at padAttempts=1 (QC FAILS)", async () => {
    const M = await loadWith("padlock", (s) => { s = rep(s, "else if ((Number(sc.padAttempts) || 0) < 2)", "else if (!sc.padCooled && (Number(sc.padAttempts) || 0) < 2)"); return rep(s, "if (sc.padAttempts >= 2) sc.padCooled = true;", "sc.padCooled = true;"); });
    const base = await runBlocked(S), mut = await runBlocked(M);
    eq([base.r2?.reason, base.r2?.acted, base.r2?.fallback, base.s2], ["speedrun-cool", true, false, { padAttempts: 2, padCooled: true }]);
    eq([mut.r2?.reason, mut.r2?.fallback, mut.r2?.acted, mut.s1], ["speedrun-no-site", true, false, { padAttempts: 1, padCooled: true }]);
    ok(mut.sc.logs.some((l) => /padUnavailable/.test(l)), "mutant padUnavailable missing");
  });
});

suite("[QA-5] immutable git audit 4d4f8f1..63ca8e4, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "4d4f8f1", author = "63ca8e4", cast = "agent/src/stages/overworld/speedrun-cast.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +38/-15 net+23, 585 lines, all 15 removed lines audited, 16+2 exports, guards, 0 diff untouched/frozen/tests, no 4.2/seed coords", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["38", "15", cast]]);
    ok(38 - 15 === 23 && 23 <= 40); eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim().split("\n"), [cast]); eq(git("diff", base, author, "--", "agent/test/"), "");
    const src = git("show", `${author}:${cast}`), n = lines(src); eq([n, n <= 602], [585, true]);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    for (const nm of names) ok(nm in S, `export missing ${nm}`); eq(Object.keys(S).sort(), names.slice().sort());
    eq([S.EYE_STAND, S.EYE_SNEAK, S.SPEEDRUN_REACH], [1.62, 1.27, 4.0]);
    const d = git("diff", "-U0", base, author, "--", cast).split("\n"), added = d.filter((l) => /^\+(?!\+)/.test(l)), removed = d.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [38, 15]);
    const delTok = ["const site = { ...cand, lakeY", "let lakeTouch = false;", "for (const p of frames)", "if (!reject) for (const p of interior)", "if (!reject) for (const p of moldCells)", "freeSources.length < needed", "if (!scoops.some", "let pick = null, target = null; const picks = [];", "for (let i = 0; i < picks.length && !pick", "if (await waitWaterSource(bot, tgt, ctx, 1200, 120))", "await pause(ctx, 400);", "sc.padCooled = true; sc.padAttempts", "site = planSpeedrunSite(bot, st, pool);", "!sc.padCooled", "padUnavailable"];
    delTok.forEach((tok, i) => assert.ok(removed[i].includes(tok), `removed[${i}] expected ${tok}: ${removed[i].slice(0, 120)}`));
    for (const keep of ["deactivateItem", "clearMoveControls", "SPEEDRUN_REACH", "bot._toolLock", "Math.min(2", "rawSources < 14", "EYE_STAND"]) assert.ok(!removed.some((l) => l.includes(keep)), `guard deleted: ${keep}`);
    const guards = ["const SPEEDRUN_REACH = 4.0", "export const EYE_STAND = 1.62, EYE_SNEAK = 1.27", '["forward", "back", "left", "right", "jump", "sprint", "sneak"]', "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "if (itemCount(bot, \"water_bucket\") < 1 && !(st._speedrunCast && st._speedrunCast.site))", "bot._toolLock = hadLock", "sc.stalls >= 3", "else if ((Number(sc.padAttempts) || 0) < 2) {", "if (sc.padAttempts >= 2) sc.padCooled = true;", "const dr = await waitWaterDrain(bot, target, ctx);", "newObs >= 8 || (newObs >= 6 && maxFlowDist >= 3 && elapsed + stepMs >= 900)", "(fluidLevel(b) > 0 || (dx === 0 && dz === 0))", "padUnavailable y62Bfs=${y62Bfs} flow=${flow} hist=${JSON.stringify(diag)}", "[speedrun] cool border=${pick.border.key} target=${target.x},${target.y},${target.z} recovered=true newObs=${spread.newObs} flowDist=${spread.maxFlowDist} drained=${dr.drained} stand="];
    for (const gd of guards) assert.ok(src.includes(gd), `guard missing: ${gd}`);
    const iBefore = src.indexOf("beforeObs = obsidianKeysAt(bot, tgt.x, tgt.y - 1, tgt.z, 6);") || src.indexOf("beforeObs = obsidianKeysAt(bot, tgt.x,tgt.y - 1, tgt.z, 6);");
    const iUse = src.indexOf("const used = await useAt(bot, sc, [{ cell: cand.stand }]", src.indexOf("beforeObs = obsidianKeysAt"));
    ok(iBefore > 0 && iUse > iBefore, "beforeObs not captured before useAt");
    ok(src.indexOf("const dr = await waitWaterDrain(bot, target, ctx);") > src.indexOf("recovered = await tryScoop();"), "drain before recovery");
    const wc = src.slice(src.indexOf("export async function waitCoolSpread"), src.indexOf("async function waitWaterSource")), wd = src.slice(src.indexOf("export async function waitWaterDrain"), src.indexOf("async function waitWaterSource"));
    eq([/Date\.now/.test(wc), /Date\.now/.test(wd), wc.includes("beforeObs instanceof Set"), wc.includes("new Set(beforeObs || [])"), wd.includes("if (residualFlow === 0) return { drained: true, residualFlow: 0, elapsed: 0 }")], [false, false, true, true, true]);
    assert.doesNotMatch(added.join("\n"), /\b4\.2\b|sneak\s*=\s*true|setControlState\("sneak", true\)|\b(?:104|108|109|110),6[1234],18[5-9]\b/);
    assert.doesNotMatch(src, /\b4\.2\b|setControlState\("sneak", true\)|\b(?:104|108|109|110),6[1234],18[5-9]\b/);
    const untouched = ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"];
    for (const f of untouched) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants, 0 warnings, hygiene (<=520 lines, clean EOF, no timers, pinned range only)", async () => {
    assert.ok(ledger.length >= 4, `ledger ${ledger.length}`); for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"63ca8e4"[,)]/); assert.doesNotMatch(self, /git\("diff",\s*"4d4f8f1"[,)]/);
  });
});
