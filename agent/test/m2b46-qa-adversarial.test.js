// m2b46-qa independent adversarial suite for pinned author range e1ed71d..e26cf94 (TEMP_SAME_FAMILY_QA)
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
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

const DIR = new URL("../src/stages/overworld/", import.meta.url);
const PURL = new URL("portal.js?m2b46qa", DIR), SURL = new URL("speedrun-cast.js?m2b46qa", DIR);
const NPURL = new URL("portal.js?m2b46qa-nolog", DIR);
const NAURL = new URL("speedrun-cast.js?m2b46qa-center", DIR), NBURL = new URL("speedrun-cast.js?m2b46qa-nopre", DIR);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id === PURL.href) return { ...mod, source: String(mod.source) + "\nexport { runLavaMold };" };
  if (id === NPURL.href) {
    const s = rep(String(mod.source), '        ctx.log?.(`[speedrun] fallback key=${srPoolKey} reason=${sr.reason || "unknown"}: ${sr.message || ""}`);\n', "");
    return { ...mod, source: s + "\nexport { runLavaMold };" };
  }
  if (id === NAURL.href) {
    const s = rep(String(mod.source), "export function pickVisibleWaterAim(bot, eye, target) {", "export function pickVisibleWaterAim(bot, eye, target) { if (!target) return null; return new Vec3(Math.floor(target.x) + 0.5, Math.floor(target.y) + 0.5, Math.floor(target.z) + 0.5);");
    return { ...mod, source: s };
  }
  if (id === NBURL.href) return { ...mod, source: rep(String(mod.source), " || !pickVisibleWaterAim(bot, eye, tgt)", "") };
  return mod;
} });
const P = await import(PURL), S = await import(SURL), NP = await import(NPURL), NA = await import(NAURL), NB = await import(NBURL);
hook.deregister();

const B = (name, { bb, wl = false, sky = 15, level = 0 } = {}) => ({ name, boundingBox: bb ?? (/^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|short_grass|tall_grass|nether_portal|bubble_column)$/.test(name) ? "empty" : "block"), waterlogged: wl, skyLight: sky, getProperties: () => ({ level }) });
const AIR = B("air"), STONE = B("stone"), GRASS = B("grass_block"), WATER = B("water"), LAVA = B("lava");
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;

function traceHits(worldAt, eye, pt, ignoreKey = null, stopFluid = false) {
  const dx = pt.x - eye.x, dy = pt.y - eye.y, dz = pt.z - eye.z;
  if (!(Math.hypot(dx, dy, dz) > 1e-9)) return [];
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z);
  const tx = Math.floor(pt.x), ty = Math.floor(pt.y), tz = Math.floor(pt.z), sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz);
  const dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
  let mx = sx ? (Math.floor(eye.x) + (sx > 0 ? 1 : 0) - eye.x) / dx : Infinity;
  let my = sy ? (Math.floor(eye.y) + (sy > 0 ? 1 : 0) - eye.y) / dy : Infinity;
  let mz = sz ? (Math.floor(eye.z) + (sz > 0 ? 1 : 0) - eye.z) / dz : Infinity;
  const hits = [];
  for (let g = 0; g < 128; g += 1) {
    if (x === tx && y === ty && z === tz) break;
    const t = Math.min(mx, my, mz);
    if (t > 1 + 1e-9) break;
    if (mx === t) { x += sx; mx += dtx; } else if (my === t) { y += sy; my += dty; } else { z += sz; mz += dtz; }
    const k = kk(x, y, z);
    if (k === ignoreKey) continue;
    const b = worldAt(x, y, z);
    if (!b) continue;
    if (b.boundingBox === "block" || (stopFluid && (b.waterlogged || FLUID_RE.test(b.name) || HOT_RE.test(b.name)))) hits.push({ cell: k, name: b.name });
  }
  return hits;
}

function mkCool({ blocks, sources, start, key = "qa-cool", wb = 1, bucket = 0, onActivate = null }) {
  const events = [], sneak = [], gotoLog = [], logs = [], wet = [];
  const items = [
    { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 },
    { name: "water_bucket", count: wb }, { name: "bucket", count: bucket },
  ];
  const itemOf = (n) => items.find((i) => i.name === n);
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const bot = {
    entity: { position: v(start[0], start[1], start[2]), onGround: true },
    inventory: { items: () => items, slots: [] },
    heldItem: itemOf("iron_pickaxe"),
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(worldAt(x, y, z)), { position: v(x, y, z) }); },
    setControlState: (n, on) => { if (n === "sneak") sneak.push(on); },
    lookAt: async (pt) => { bot.aim = pt; },
    equip: async (it) => { bot.heldItem = it; return true; },
    placeBlock: async () => true,
  };
  bot.activateItem = async () => {
    const held = bot.heldItem?.name || "", p = bot.entity.position, eye = v(p.x, p.y + 1.62, p.z), aim = bot.aim;
    if (!aim) throw new Error("no aim");
    if (onActivate) { const r = await onActivate({ bot, held, eye, aim, events }); if (r === "throw") throw new Error("activate reject"); if (r === "skip" || r === "handled") return; }
    const t = { x: Math.floor(aim.x), y: Math.floor(aim.y), z: Math.floor(aim.z) }, tk = kk(t.x, t.y, t.z), cur = worldAt(t.x, t.y, t.z);
    if (held === "water_bucket") {
      itemOf("water_bucket").count -= 1; itemOf("bucket").count += 1; bot.heldItem = itemOf("bucket");
      blocks.set(tk, WATER); events.push({ type: "water_place", cell: tk });
    } else if (held === "bucket") {
      if (cur.name !== "water") { events.push({ type: "scoop_miss", cell: tk }); return; }
      const hits = traceHits(worldAt, eye, aim, tk, true);
      if (hits.length) { events.push({ type: "scoop_blocked", cell: tk, hits }); return; }
      itemOf("bucket").count -= 1; itemOf("water_bucket").count += 1; bot.heldItem = itemOf("water_bucket");
      blocks.set(tk, AIR); events.push({ type: "water_scoop", cell: tk });
    } else events.push({ type: "activate_other", held, cell: tk });
  };
  const budget = { count: 0, used: 0, max: 2 }, state = {}, pool = { key, pos: { x: start[0], y: sources[0].y, z: start[2] }, sources };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: "unexpected" };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z);
    if (/water|lava/.test(worldAt(tx, ty, tz).name) || /water|lava/.test(worldAt(tx, ty + 1, tz).name)) wet.push(kk(tx, ty, tz));
    bot.entity.position = v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, items, itemOf, events, sneak, gotoLog, logs, wet, budget, state, pool, ctx, worldAt, blocks };
}

function overhangScene() {
  const blocks = new Map(), sources = [{ x: 5, y: 60, z: 0 }, ...Array.from({ length: 13 }, (_, i) => ({ x: 7 + i, y: 60, z: 0 }))];
  for (const s of sources) blocks.set(kk(s.x, s.y, s.z), LAVA);
  blocks.set(kk(5, 61, -1), STONE); blocks.set(kk(6, 61, -1), STONE); blocks.set(kk(5, 63, -1), GRASS);
  return { blocks, sources, start: [6.5, 62, -0.5] };
}
function twoBorderScene(includeB = true) {
  const blocks = new Map(), sources = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 18].map((x) => ({ x, y: 60, z: 0 }));
  for (const s of sources) blocks.set(kk(s.x, s.y, s.z), LAVA);
  for (let x = 0; x <= 20; x += 1) for (const z of [-2, -3]) blocks.set(kk(x, 61, z), STONE);
  blocks.set(kk(5, 61, -1), STONE); if (includeB) blocks.set(kk(18, 61, -1), STONE);
  for (const c of [[6, 62, -1], [4, 62, -1], [5, 62, 0], [5, 62, -2], [5, 63, -1]]) blocks.set(kk(c[0], c[1], c[2]), WATER);
  return { blocks, sources, start: [10.5, 62, -1.5] };
}
function altScene() { const sc = overhangScene(); sc.blocks.delete(kk(5, 63, -1)); sc.blocks.set(kk(6, 61, -2), STONE); return sc; }
function castScene() {
  const blocks = new Map(), sources = Array.from({ length: 14 }, (_, i) => ({ x: 10 + i, y: 50, z: 10 }));
  for (const s of sources) blocks.set(kk(s.x, s.y, s.z), LAVA);
  blocks.set(kk(1, 64, -1), WATER); blocks.set(kk(1, 65, -1), STONE); blocks.set(kk(3, 65, -1), STONE);
  return { blocks, sources, start: [3.5, 66, -0.5], wc: { x: 1, y: 64, z: -1 } };
}
function portalScene() {
  const logs = []; let moldCalls = 0;
  const items = [
    { name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0, used: 0 },
    { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 },
    { name: "flint_and_steel", count: 1 }, { name: "cobblestone", count: 64 },
    { name: "bucket", count: 1 }, { name: "water_bucket", count: 1 },
  ];
  const bot = {
    registry: { blocksByName: {} }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 },
    health: 20, food: 20, entity: { position: v(10.5, 70, 20.5), velocity: v(0, 0, 0), height: 1.8, onGround: true, effects: {} },
    inventory: { items: () => items, slots: [] }, findBlocks: () => [], findBlock: () => null, heldItem: items[0],
    pathfinder: { movements: { canDig: false }, setGoal() {} }, clearControlStates: () => {}, setControlState: () => {},
    lookAt: async () => {}, equip: async (it) => { bot.heldItem = it; return true; }, activateItem: async () => true,
    placeBlock: async () => true, dig: async () => true,
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(y <= 69 ? STONE : AIR), { position: v(x, y, z) }); },
  };
  const state = {}, budget = { count: 0, used: 0, max: 2 }, pool = { key: "qa-portal-pool", pos: { x: 10.5, y: 60, z: 20.5 }, shore: { x: 10.5, y: 70, z: 20.5 }, count: 13, accessible: 13, sources: Array.from({ length: 13 }, (_, i) => ({ x: 100 + i, y: 60, z: 100 })) };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async () => ({ ok: true }), castPortalLavaMold: () => { moldCalls += 1; return { ok: true, selected: true, message: "lava-mold-fallthrough", reason: "mold-test" }; } };
  return { bot, ctx, state, budget, pool, logs, items, moldCalls: () => moldCalls };
}

suite("[QA-1] pickVisibleWaterAim matrix + independent voxel DDA", async (check) => {
  const world = (blocks) => (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const mkBot = (blocks) => ({ blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(world(blocks)(x, y, z)), { position: v(x, y, z) }); } });
  const target = { x: 10, y: 63, z: 10 };
  await check("(a) overhang grass/stone blocks center; aim interior, dist <=4.0, independent DDA clear", () => {
    for (const ov of ["grass_block", "stone"]) {
      const blocks = new Map([[kk(10, 64, 10), ov === "grass_block" ? GRASS : STONE]]), bot = mkBot(blocks), eye = v(11.5, 65.62, 10.5), wAt = world(blocks);
      const pt = S.pickVisibleWaterAim(bot, eye, target);
      assert.ok(pt instanceof Vec3, `${ov}: null aim`);
      assert.ok(pt.x > 10.05 && pt.x < 10.95 && pt.y > 63.05 && pt.y < 63.95 && pt.z > 10.05 && pt.z < 10.95, `${ov}: not interior ${pt}`);
      assert.ok(eye.distanceTo(pt) <= S.SPEEDRUN_REACH + 1e-9, `${ov}: dist ${eye.distanceTo(pt)}`);
      eq(traceHits(wAt, eye, pt, kk(10, 63, 10), true), [], `${ov}: independent ray hit`);
      assert.ok(traceHits(wAt, eye, v(10.5, 63.5, 10.5), kk(10, 63, 10), true).some((h) => h.cell === kk(10, 64, 10)), `${ov}: center not blocked`);
    }
    eq([S.SPEEDRUN_REACH], [4.0]);
    eq([S.pickVisibleWaterAim(null, v(0, 64, 0), target), S.pickVisibleWaterAim({}, v(0, 64, 0), target), S.pickVisibleWaterAim(mkBot(new Map()), null, target), S.pickVisibleWaterAim(mkBot(new Map()), v(0, 64, 0), null)], [null, null, null, null]);
  });
  await check("(b) full occlusion (top overhang + 4 solid walls) -> null", () => {
    const blocks = new Map([[kk(10, 64, 10), STONE]]);
    for (const c of [[9, 63, 10], [11, 63, 10], [10, 63, 9], [10, 63, 11]]) blocks.set(kk(c[0], c[1], c[2]), STONE);
    const bot = mkBot(blocks);
    for (const eye of [v(10.5, 65.62, 10.5), v(13.5, 64.62, 10.5), v(10.5, 64.62, 13.5)]) eq(S.pickVisibleWaterAim(bot, eye, target), null);
  });
  await check("(c) foreign lava/water between eye and cell -> strictly null (stopFluid)", () => {
    for (const fluid of [LAVA, WATER]) {
      const blocks = new Map([[kk(11, 63, 10), fluid], [kk(11, 64, 10), fluid]]);
      eq(S.pickVisibleWaterAim(mkBot(blocks), v(12.5, 64.62, 10.5), target), null, fluid.name);
    }
  });
  await check("(d) reach boundary 4.0: accept nearest-internal 3.9 (candidate 3.995), reject nearest-internal 4.05", () => {
    const bot = mkBot(new Map()), eyeOk = v(14.9, 63.5, 10.5), eyeFar = v(15.05, 63.5, 10.5);
    assert.ok(Math.hypot(eyeOk.x - 10.92, eyeOk.y - 63.15, eyeOk.z - 10.5) <= 4.0 + 1e-9);
    assert.ok(Math.hypot(eyeFar.x - 11, 0, 0) > 4.0);
    const pt = S.pickVisibleWaterAim(bot, eyeOk, target);
    assert.ok(pt instanceof Vec3 && eyeOk.distanceTo(pt) <= 4.0 + 1e-9, "<=4.0 rejected");
    eq(S.pickVisibleWaterAim(bot, eyeFar, target), null, ">4.0 accepted");
  });
  await check("(e) negative coordinates with stone overhang", () => {
    const blocks = new Map([[kk(-20, 63, -33), STONE]]), bot = mkBot(blocks), eye = v(-20.5, 64.62, -30.5), wAt = world(blocks), tgt = { x: -20, y: 62, z: -33 };
    const pt = S.pickVisibleWaterAim(bot, eye, tgt);
    assert.ok(pt instanceof Vec3, "negative aim null");
    assert.ok(pt.x > -19.95 && pt.x < -19.05 && pt.y > 62.05 && pt.y < 62.95 && pt.z > -32.95 && pt.z < -32.05, `bounds ${pt}`);
    assert.ok(eye.distanceTo(pt) <= 4.0 + 1e-9, `dist ${eye.distanceTo(pt)}`);
    eq(traceHits(wAt, eye, pt, kk(-20, 62, -33), true), []);
    assert.ok(traceHits(wAt, eye, v(-19.5, 62.5, -32.5), kk(-20, 62, -33), true).some((h) => h.cell === kk(-20, 63, -33)), "center not blocked");
  });
});

suite("[QA-2] coolStarterPadStep: overhang recovery, pre-placement filter, alt BFS stand, sneak finally", async (check) => {
  await check("(a) overhang grass above target: aim is visible, water is scooped back, recovered=true", async () => {
    const sc = overhangScene(), wound = mkCool({ ...sc, key: "qa-overhang" }), eye = v(6.5, 63.62, -0.5), tgt = { x: 5, y: 62, z: -1 };
    assert.ok(traceHits(wound.worldAt, eye, v(5.5, 62.5, -0.5), kk(5, 62, -1), true).some((h) => h.cell === kk(5, 63, -1)), "overhang must block center");
    const aim = S.pickVisibleWaterAim(wound.bot, eye, tgt);
    assert.ok(aim instanceof Vec3 && !(aim.x === 5.5 && aim.y === 62.5 && aim.z === -0.5), `aim ${aim}`);
    eq(traceHits(wound.worldAt, eye, aim, kk(5, 62, -1), true), []);
    const res = await S.coolStarterPadStep(wound.bot, wound.state, wound.pool, wound.ctx, null, (s) => wound.logs.push(s));
    eq([res?.ok, res?.acted, res?.cooled, wound.itemOf("water_bucket").count, wound.itemOf("bucket").count], [true, true, true, 1, 0]);
    assert.ok(wound.logs.some((l) => /\[speedrun\] cool .*recovered=true/.test(l)), `logs ${wound.logs}`);
    eq([wound.events.filter((e) => e.type === "water_place").length, wound.events.filter((e) => e.type === "water_scoop").length], [1, 1]);
    eq([wound.sneak.length % 2, wound.sneak.every((x, i) => x === (i % 2 === 0)), wound.sneak.at(-1), wound.budget.count <= 2, wound.wet, wound.bot._toolLock || false, wound.itemOf("iron_pickaxe").used, wound.itemOf("iron_pickaxe").durabilityUsed], [0, true, false, true, [], false, 0, 0]);
    noteRun({ max: wound.budget.max, count: wound.budget.count, wet: wound.wet.length, iron: [0, 0] });
  });
  await check("(b) pre-placement filter skips fluid-enclosed unrecoverable Border A and chooses Border B (0 water lost)", async () => {
    const sc = twoBorderScene(true), wound = mkCool({ ...sc, key: "qa-two" }), eye7 = v(7.5, 63.62, -1.5);
    eq(S.pickVisibleWaterAim(wound.bot, eye7, { x: 5, y: 62, z: -1 }), null, "Border A must be unrecoverable");
    eq(traceHits(wound.worldAt, eye7, v(5.5, 62, -0.5), kk(5, 61, -1), false), [], "Border A face ray must be clean");
    assert.ok(traceHits(wound.worldAt, eye7, v(5.5, 62, -0.5), kk(5, 61, -1), true).length > 0, "Border A stopFluid trace must hit");
    const res = await S.coolStarterPadStep(wound.bot, wound.state, wound.pool, wound.ctx, null, (s) => wound.logs.push(s));
    eq([res?.ok, res?.acted, res?.cooled, wound.itemOf("water_bucket").count], [true, true, true, 1]);
    eq([wound.events.filter((e) => e.type === "water_place").map((e) => e.cell), wound.events.filter((e) => e.type === "water_scoop").map((e) => e.cell)], [["18,62,-1"], ["18,62,-1"]]);
    eq([wound.sneak.length % 2, wound.sneak.every((x, i) => x === (i % 2 === 0)), wound.budget.count <= 2, wound.wet, wound.itemOf("iron_pickaxe").used, wound.itemOf("iron_pickaxe").durabilityUsed], [0, true, true, [], 0, 0]);
    noteRun({ max: wound.budget.max, count: wound.budget.count, wet: wound.wet.length, iron: [0, 0] });
  });
  await check("(c) every border unrecoverable -> 0 water placements, water_bucket intact, fail", async () => {
    const sc = twoBorderScene(false), wound = mkCool({ ...sc, key: "qa-unrec" });
    const res = await S.coolStarterPadStep(wound.bot, wound.state, wound.pool, wound.ctx, null, (s) => wound.logs.push(s));
    eq([res?.ok, res?.acted, res?.unavailable, wound.events.filter((e) => e.type === "water_place").length, wound.itemOf("water_bucket").count, wound.worldAt(5, 62, -1).name], [false, false, true, 0, 1, "air"]);
    eq([wound.budget.count <= 2, wound.wet, wound.itemOf("iron_pickaxe").used, wound.itemOf("iron_pickaxe").durabilityUsed], [true, [], 0, 0]);
    noteRun({ max: wound.budget.max, count: wound.budget.count, wet: wound.wet.length, iron: [0, 0] });
  });
  await check("(d) first tryScoop fails at stand1; alternative dry BFS stand2 goto recovers water", async () => {
    const sc = altScene(), wound = mkCool({ ...sc, key: "qa-alt", onActivate: ({ bot, held }) => (held === "bucket" && bot.entity.position.z > -1 ? "skip" : undefined) });
    const res = await S.coolStarterPadStep(wound.bot, wound.state, wound.pool, wound.ctx, null, (s) => wound.logs.push(s));
    eq([res?.ok, res?.acted, res?.cooled, wound.itemOf("water_bucket").count], [true, true, true, 1]);
    eq([wound.gotoLog.length, wound.gotoLog[0]?.x, wound.gotoLog[0]?.y, wound.gotoLog[0]?.z, wound.budget.count], [1, 6.5, 62, -1.5, 1]);
    eq([wound.events.filter((e) => e.type === "water_place").length, wound.events.filter((e) => e.type === "water_scoop").length, wound.wet, wound.sneak.length % 2, wound.sneak.every((x, i) => x === (i % 2 === 0)), wound.bot._toolLock || false, wound.itemOf("iron_pickaxe").used, wound.itemOf("iron_pickaxe").durabilityUsed], [1, 1, [], 0, true, false, 0, 0]);
    noteRun({ max: wound.budget.max, count: wound.budget.count, wet: wound.wet.length, iron: [0, 0] });
  });
  await check("(e) throw in activateItem during recovery: sneak=false in finally, _toolLock not stuck", async () => {
    const sc = overhangScene(), wound = mkCool({ ...sc, key: "qa-throw", onActivate: ({ held }) => (held === "bucket" ? "throw" : undefined) });
    const res = await S.coolStarterPadStep(wound.bot, wound.state, wound.pool, wound.ctx, null, (s) => wound.logs.push(s));
    eq([res?.ok, res?.acted, wound.itemOf("water_bucket").count, wound.events.filter((e) => e.type === "water_place").length, wound.events.filter((e) => e.type === "water_scoop").length], [false, false, 0, 1, 0]);
    eq([wound.sneak.length % 2, wound.sneak.every((x, i) => x === (i % 2 === 0)), wound.sneak.at(-1), wound.bot._toolLock || false, wound.logs.some((l) => /recovered=false/.test(l))], [0, true, false, false, true]);
    eq([wound.budget.count <= 2, wound.wet, wound.itemOf("iron_pickaxe").used, wound.itemOf("iron_pickaxe").durabilityUsed], [true, [], 0, 0]);
    noteRun({ max: wound.budget.max, count: wound.budget.count, wet: wound.wet.length, iron: [0, 0] });
  });
});

suite("[QA-3] phase-water overhang scoop, portal fallback logging, fast-fallback 0 state keys", async (check) => {
  await check("(a) phase water (1,4,-1) under stone overhang: scoopWaterAt aims visibly, scoops bucket, iron untouched", async () => {
    const sc = castScene(), wound = mkCool({ ...sc, key: "qa-cast", wb: 0, bucket: 1 }), wc = sc.wc, eye = v(3.5, 67.62, -0.5);
    const site = { ox: 0, oy: 60, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1 };
    wound.state._speedrunCast = { poolKey: wound.pool.key, site, siteKey: "qa-site", stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 5, phaseWater: true, padCooled: true, padAttempts: 1 };
    assert.ok(traceHits(wound.worldAt, eye, v(wc.x + 0.5, wc.y + 0.5, wc.z + 0.5), kk(wc.x, wc.y, wc.z), true).some((h) => h.cell === kk(1, 65, -1)), "overhang must block center");
    const res = await S.executeSpeedrunCastStep(wound.bot, wound.state, wound.pool, wound.ctx, null, (s) => wound.logs.push(s));
    eq([res?.ok, res?.acted, res?.fallback, wound.itemOf("water_bucket").count, wound.worldAt(wc.x, wc.y, wc.z).name], [true, true, false, 1, "air"]);
    eq(wound.events.filter((e) => e.type === "water_scoop").map((e) => e.cell), ["1,64,-1"]);
    eq([wound.budget.count <= 2, wound.wet, wound.sneak.length % 2, wound.sneak.every((x, i) => x === (i % 2 === 0)), wound.itemOf("iron_pickaxe").used, wound.itemOf("iron_pickaxe").durabilityUsed], [true, [], 0, true, 0, 0]);
    noteRun({ max: wound.budget.max, count: wound.budget.count, wet: wound.wet.length, iron: [0, 0] });
  });
  await check("(b) runLavaMold fallback logs key/reason/message, sets 90s pool fallback, falls into lava-mold, tolerates log undefined", async () => {
    const sc = portalScene(), t0 = Date.now();
    const res = await P.runLavaMold(sc.bot, sc.ctx, sc.pool, { active: false, gotoBudget: sc.budget }), ttl = Number(sc.state._speedrunFallbackForPool?.[sc.pool.key] || 0) - t0;
    assert.ok(sc.logs.some((l) => /\[speedrun\] fallback key=qa-portal-pool reason=speedrun-lake: .*lake too small/.test(l)), `missing log ${JSON.stringify(sc.logs)}`);
    eq([res?.reason, sc.moldCalls(), ttl > 88000 && ttl <= 90500], ["cast-lava-portal", 1, true]);
    eq([sc.budget.count <= 2, sc.items.find((i) => i.name === "iron_pickaxe").used, sc.items.find((i) => i.name === "iron_pickaxe").durabilityUsed], [true, 0, 0]);
    noteRun({ max: sc.budget.max, count: sc.budget.count, wet: 0, iron: [0, 0] });
    const sc2 = portalScene(); sc2.ctx.log = undefined;
    const res2 = await P.runLavaMold(sc2.bot, sc2.ctx, sc2.pool, { active: false, gotoBudget: sc2.budget });
    eq([res2?.reason, sc2.moldCalls(), Number(sc2.state._speedrunFallbackForPool?.[sc2.pool.key] || 0) > Date.now()], ["cast-lava-portal", 1, true]);
  });
  await check("(c) fast fallback rawSources<14 and missing water_bucket: 0 state keys, reason logged", async () => {
    const mkBot = (inv, lavaMap = new Map()) => ({ entity: { position: v(10.5, 64, 20.5), onGround: true }, blockAt: (p) => lavaMap.get(kk(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || AIR, inventory: { items: () => inv, slots: [] }, placeBlock: async () => {}, activateItem: async () => {}, equip: async () => {}, lookAt: async () => {} });
    const logs1 = [], st1 = {}, r1 = await S.executeSpeedrunCastStep(mkBot([{ name: "water_bucket", count: 1 }]), st1, { key: "qa-13", pos: { x: 0, y: 63, z: 0 }, count: 13, sources: [...Array(13)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })) }, { sleep: async () => {} }, null, (s) => logs1.push(String(s)));
    eq([r1.fallback, r1.reason, Object.keys(st1).length], [true, "speedrun-lake", 0]);
    assert.ok(logs1.some((l) => /\[speedrun\] fallback reason=speedrun-lake rawSources=13 sources=0/.test(l)), `logs1 ${logs1}`);
    const srcs = [...Array(14)].map((_, i) => ({ x: 100 + i, y: 63, z: 30 })), lavaMap = new Map(srcs.map((s) => [kk(s.x, s.y, s.z), LAVA])), st2 = {}, logs2 = [];
    const r2 = await S.executeSpeedrunCastStep(mkBot([{ name: "cobblestone", count: 64 }], lavaMap), st2, { key: "qa-14", pos: { x: 0, y: 63, z: 0 }, count: 14, sources: srcs }, { sleep: async () => {} }, null, (s) => logs2.push(String(s)));
    eq([r2.fallback, r2.reason, Object.keys(st2).length], [true, "speedrun-kit", 0]);
    assert.ok(logs2.some((l) => /\[speedrun\] fallback reason=speedrun-kit missing=water_bucket/.test(l)), `logs2 ${logs2}`);
  });
});

suite("[QA-4] negative controls (in-memory mutation, no disk writes) for all 3 key branches", async (check) => {
  await check("(a) pickVisibleWaterAim -> cellVec(target) breaks overhang recovery (recovered=false)", async () => {
    const eye = v(6.5, 63.62, -0.5), tgt = { x: 5, y: 62, z: -1 }, b = overhangScene(), wB = mkCool({ ...b, key: "qa-neg-center" });
    const naive = NA.pickVisibleWaterAim(wB.bot, eye, tgt);
    assert.ok(naive instanceof Vec3 && naive.x === 5.5 && naive.y === 62.5 && naive.z === -0.5, `naive ${naive}`);
    const resNeg = await NA.coolStarterPadStep(wB.bot, wB.state, wB.pool, wB.ctx, null, (s) => wB.logs.push(s));
    eq([resNeg?.ok || false, resNeg?.cooled || false, wB.itemOf("water_bucket").count], [false, false, 0]);
    assert.ok(wB.events.some((e) => e.type === "scoop_blocked" && e.hits.some((h) => h.cell === kk(5, 63, -1) && h.name === "grass_block")), `scoop_blocked ${JSON.stringify(wB.events)}`);
    assert.ok(wB.logs.some((l) => /recovered=false/.test(l)), "recovered=false log missing");
  });
  await check("(b) disabling pre-placement pickVisible check pours water on unrecoverable Border A", async () => {
    const b = twoBorderScene(true), wB = mkCool({ ...b, key: "qa-neg-pre" });
    const resNeg = await NB.coolStarterPadStep(wB.bot, wB.state, wB.pool, wB.ctx, null, (s) => wB.logs.push(s));
    assert.ok(wB.events.some((e) => e.type === "water_place" && e.cell === "5,62,-1"), `no A pour ${JSON.stringify(wB.events)}`);
    eq([resNeg?.ok || false, wB.itemOf("water_bucket").count], [false, 0]);
  });
  await check("(c) removing portal fallback log line breaks runLavaMold logging", async () => {
    const a = portalScene(); await P.runLavaMold(a.bot, a.ctx, a.pool, { active: false, gotoBudget: a.budget });
    assert.ok(a.logs.some((l) => /\[speedrun\] fallback key=/.test(l)), "main key log missing");
    const b = portalScene(), res = await NP.runLavaMold(b.bot, b.ctx, b.pool, { active: false, gotoBudget: b.budget });
    assert.ok(!b.logs.some((l) => /\[speedrun\] fallback key=/.test(l)), `mutant logged ${JSON.stringify(b.logs)}`);
    eq([res?.reason, b.moldCalls(), Number(b.state._speedrunFallbackForPool?.[b.pool.key] || 0) > Date.now()], ["cast-lava-portal", 1, true]);
  });
});

suite("[QA-5] immutable git audit e1ed71d..e26cf94, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "e1ed71d", author = "e26cf94";
  const portal = "agent/src/stages/overworld/portal.js", cast = "agent/src/stages/overworld/speedrun-cast.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) numstat, all 14 deleted lines audited, guards intact, portal 1-line only, frozen/protected 0 diff", () => {
    const rows = git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["1", "0", portal], ["20", "14", cast]]);
    assert.ok(20 - 14 <= 35 && 20 - 14 === 6 && 1 <= 6);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim().split("\n"), [portal, cast]);
    eq(git("diff", base, author, "--", "agent/test/"), "");
    const src = git("show", `${author}:${cast}`), n = lines(src);
    assert.ok(n === 486 && n <= 515, `wc ${n}`);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    assert.ok(!/lava-mold\.js|portal\.js|progression\.js|castPortalLavaMold|#20S|dev_lake_ready/.test(src));
    const d = git("diff", "-U0", base, author, "--", cast).split("\n");
    eq([d.filter((l) => /^-(?!-)/.test(l)).length, d.filter((l) => /^\+(?!\+)/.test(l)).length], [14, 20]);
    for (const guard of [
      "const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10",
      'itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site)', "withSneak(bot", "bot._toolLock = hadLock",
      "sc.stalls >= 3", "(Number(sc.padAttempts) || 0) < 2", "pickVisibleWaterAim(bot, eye, tgt)", "pickVisibleWaterAim(bot, eye, target)",
      "recovered=false", "recovered=true",
    ]) assert.ok(src.includes(guard), `guard missing: ${guard}`);
    const pd = git("diff", "-U0", base, author, "--", portal).split("\n");
    const pRem = pd.filter((l) => /^-(?!-)/.test(l)), pAdd = pd.filter((l) => /^\+(?!\+)/.test(l));
    eq([pRem.length, pAdd.length], [0, 1]);
    assert.ok(pAdd[0].startsWith("+        ctx.log?.(") && pAdd[0].includes("[speedrun] fallback key=${srPoolKey} reason=${sr.reason || \"unknown\"}: ${sr.message || \"\"}"), `portal added ${pAdd[0]}`);
    eq(pd.filter((l) => l.startsWith("@@")).map((h) => h.match(/^@@ [^@]+ @@/)[0]), ["@@ -3884,0 +3885 @@"]);
    const untouched = ["agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"];
    for (const f of untouched) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    const oldP = git("show", `${base}:${portal}`), newP = git("show", `${author}:${portal}`);
    const fnText = (s, nm) => { const m = s.match(new RegExp(`(?:async )?function ${nm}\\([\\s\\S]*?\\n}\\n`)); assert.ok(m, `protected ${nm} missing`); return m[0]; };
    for (const nm of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "nearestDryScoutCell", "columnSkyOpen"]) eq(fnText(oldP, nm), fnText(newP, nm), nm);
    const cnt = (s, q) => s.split(q).length - 1;
    for (const token of ["pit-escape", "darkSkySection", "farScanDeadline", "maxWidth: 28", "findBridgeLaunchPlan", "onPath", "_portalNightWorkUntil", "holdNightWork", "clearNightWork"]) eq(cnt(oldP, token), cnt(newP, token), token);
  });
  await check("(b) ledger invariants, warnings, test file hygiene", async () => {
    assert.ok(ledger.length >= 7, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
  });
});
