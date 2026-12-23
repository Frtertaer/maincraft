// m2b47-qa independent adversarial suite for pinned author range 32663fe..032afaf (TEMP_SAME_FAMILY_QA)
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

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url);
const S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 60)}`); return s.replace(a, b); };
async function loadMut(tag, transform) {
  const url = new URL(SURL.href + `?qa-${tag}`);
  const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
const BASE_SRC = readFileSync(new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url), "utf8");
const SI = await loadMut("internal", (s) => `${s}\nexport { scoopTry, scoopLavaStep };`);

const FLUID = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const EMPTY = /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen|nether_portal)$/;
function B(name, o = {}) {
  const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (EMPTY.test(name) ? "empty" : "block"), waterlogged: !!o.wl, metadata: o.meta ?? lvl, _properties: o.props ?? (FLUID.test(name) ? { level: String(lvl) } : {}) };
  b.getProperties = function () { return Object.assign({}, this._properties); };
  return b;
}
const AIR = B("air"), STONE = B("stone"), GRASS = B("grass_block"), OBS = B("obsidian"), LAVA = B("lava", { level: 0 }), WATER = B("water", { level: 0 }), FLOW = B("water", { level: 1 });

function makeBot({ blocks, start, items, onWaterPlaced = null, onBucket = null }) {
  const events = [], sneaks = [], gotoLog = [], wet = [], rayHits = [], clickLog = [];
  const worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const item = (n) => items.find((i) => i.name === n);
  const heldName = () => bot.heldItem?.name || "";
  const bot = { entity: { position: new Vec3(start[0], start[1], start[2]), eyeHeight: 1.62, yaw: 0, pitch: 0, onGround: true }, inventory: { items: () => items, slots: [] }, heldItem: null, _toolLock: false, _sneak: false,
    getControlState: (n) => n === "sneak" && bot._sneak,
    setControlState: (n, on) => { if (n === "sneak") { bot._sneak = !!on; sneaks.push(!!on); } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), o = Object.create(worldAt(x, y, z)); o.position = new Vec3(x, y, z); return o; },
    equip: async (it) => { bot.heldItem = it; return true; },
    look: async (yaw, pitch) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; },
    lookAt: async (pt) => { const p = bot.entity.position, h = bot.entity.eyeHeight || 1.62, dx = pt.x - p.x, dz = pt.z - p.z, dy = pt.y - (p.y + h); await bot.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz))); },
  };
  function trace(yaw, pitch, sneakFlag, maxD = 5) {
    const eye = { x: bot.entity.position.x, y: bot.entity.position.y + (sneakFlag ? 1.27 : 1.62), z: bot.entity.position.z };
    const cp = Math.cos(pitch), dx = -Math.sin(yaw) * cp, dy = Math.sin(pitch), dz = -Math.cos(yaw) * cp;
    let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z);
    const sx = Math.sign(dx), sy = Math.sign(dy), sz = Math.sign(dz), dtx = sx ? Math.abs(1 / dx) : Infinity, dty = sy ? Math.abs(1 / dy) : Infinity, dtz = sz ? Math.abs(1 / dz) : Infinity;
    let mx = sx ? ((sx > 0 ? x + 1 : x) - eye.x) / dx : Infinity, my = sy ? ((sy > 0 ? y + 1 : y) - eye.y) / dy : Infinity, mz = sz ? ((sz > 0 ? z + 1 : z) - eye.z) / dz : Infinity;
    for (let g = 0; g < 200; g += 1) {
      const t = Math.min(mx, my, mz); if (t > maxD) return null;
      let face;
      if (mx === t) { x += sx; mx += dtx; face = [-sx, 0, 0]; } else if (my === t) { y += sy; my += dty; face = [0, -sy, 0]; } else { z += sz; mz += dtz; face = [0, 0, -sz]; }
      const b = worldAt(x, y, z), n = b.name;
      if (b.boundingBox === "block") return { x, y, z, name: n, face, t, eyeY: eye.y, fluid: false };
      if (FLUID.test(n)) { const lvl = Number(b.getProperties?.().level ?? 0); if (lvl === 0) return { x, y, z, name: n, face, t, eyeY: eye.y, fluid: true }; }
    }
    return null;
  }
  bot.activateItem = async () => {
    const held = heldName(), res = trace(bot.entity.yaw, bot.entity.pitch, bot._sneak, 5);
    rayHits.push(res); events.push({ type: "activate", held, sneak: bot._sneak, pos: [bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], ray: res ? { x: res.x, y: res.y, z: res.z, name: res.name, eyeY: res.eyeY } : null });
    if (held === "water_bucket") {
      if (res && !res.fluid && res.face) {
        const tx = res.x + res.face[0], ty = res.y + res.face[1], tz = res.z + res.face[2], cur = worldAt(tx, ty, tz);
        if (cur.boundingBox === "empty" && /^(air|cave_air|void_air)$/.test(cur.name)) {
          blocks.set(kk(tx, ty, tz), WATER); events.push({ type: "water_place", cell: kk(tx, ty, tz) });
          if (onWaterPlaced) onWaterPlaced({ bot, tx, ty, tz, blocks });
          item("water_bucket").count -= 1; let bk = item("bucket"); if (!bk) { bk = { name: "bucket", count: 0 }; items.push(bk); } bk.count += 1; bot.heldItem = bk;
        } else events.push({ type: "place_blocked", cell: kk(tx, ty, tz), cur: cur.name });
      }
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
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)), sleep: async () => {}, executeAction: async (b, cmd) => {
    if (cmd.type === "equip") return { ok: true };
    if (cmd.type !== "goto") return { ok: false, message: "unexpected" };
    gotoLog.push({ x: cmd.x, y: cmd.y, z: cmd.z });
    const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z), bad = (q) => q.waterlogged || FLUID.test(q.name) || HOT.test(q.name);
    if (bad(worldAt(tx, ty, tz)) || bad(worldAt(tx, ty + 1, tz))) wet.push(kk(tx, ty, tz));
    bot.entity.position = new Vec3(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
  } };
  return { bot, events, sneaks, gotoLog, wet, rayHits, clickLog, budget, state, logs, ctx, worldAt, blocks, items, item };
}
const ironDelta = (w) => { const it = w.item("iron_pickaxe"); return [it.used, it.durabilityUsed]; };
const balanced = (arr) => arr.length % 2 === 0 && arr.every((x, i) => x === (i % 2 === 0));
const sneakZero = (arr) => arr.every((x) => x === false);
const margin = (p, t) => { const tx = Math.floor(t.x), ty = Math.floor(t.y), tz = Math.floor(t.z); return Math.min(p.x - tx, tx + 1 - p.x, p.y - ty, ty + 1 - p.y, p.z - tz, tz + 1 - p.z); };

function w1Scene() {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  put(70, 62, 40, STONE); put(71, 61, 38, STONE); put(71, 63, 38, GRASS); put(71, 61, 39, OBS);
  const local = [[70, 61, 39], [70, 61, 38], [71, 61, 37], [72, 61, 38], [72, 61, 37], [70, 61, 37], [70, 61, 36], [71, 61, 36], [72, 61, 36]];
  const far = [[120, 61, 150], [121, 61, 150], [122, 61, 150], [123, 61, 150], [124, 61, 150], [125, 61, 150]];
  for (const [x, y, z] of local) put(x, y, z, LAVA); for (const [x, y, z] of far) put(x, y, z, LAVA);
  const sources = [...local, ...far].map(([x, y, z]) => ({ x, y, z })), items = [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
  const w = makeBot({ blocks, start: [70.5, 63, 40.5], items, onWaterPlaced: ({ blocks: bl }) => { bl.set(kk(71, 62, 39), FLOW); bl.set(kk(70, 62, 39), FLOW); } });
  return { ...w, pool: { key: "qa-w1", pos: { x: 70.5, y: 61, z: 40.5 }, sources }, sources };
}
function w3Scene() {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  for (let k = 0; k <= 8; k += 1) put(60, 61, k, STONE);
  put(59, 62, 0, STONE); put(59, 64, 0, STONE); put(57, 61, -2, STONE);
  const src = [];
  for (let x = 55; x <= 58; x += 1) for (let z = -4; z <= -1; z += 1) { if (x === 57 && z === -2) continue; put(x, 61, z, LAVA); src.push({ x, y: 61, z }); }
  put(60, 61, 11, STONE); for (const [x, z] of [[60, 10], [59, 11], [61, 11]]) { put(x, 61, z, LAVA); src.push({ x, y: 61, z }); }
  const items = [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
  const w = makeBot({ blocks, start: [60.5, 62, 0.5], items });
  return { ...w, pool: { key: "qa-w3", pos: { x: 60.5, y: 61, z: 0.5 }, sources: src } };
}
function q3Scene({ two = false, onBucket = null, onWaterPlaced = null } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  put(60, 61, 0, STONE); if (two) put(61, 61, 0, STONE); put(60, 61, 3, STONE);
  const local = [[60, 61, 2], [59, 61, 2], [61, 61, 2]], far = Array.from({ length: 11 }, (_, i) => [120 + i, 61, 150]);
  for (const [x, y, z] of [...local, ...far]) put(x, y, z, LAVA);
  const sources = [...local, ...far].map(([x, y, z]) => ({ x, y, z })), items = [{ name: "water_bucket", count: 1 }, { name: "bucket", count: 0 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
  const w = makeBot({ blocks, start: [60.5, 62, 0.5], items, onBucket, onWaterPlaced });
  return { ...w, pool: { key: two ? "qa-q3b" : "qa-q3a", pos: { x: 60.5, y: 61, z: 0.5 }, sources } };
}
function lavaScene() {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b);
  put(80, 62, 0, STONE); put(80, 61, 2, LAVA);
  const items = [{ name: "bucket", count: 1 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
  const w = makeBot({ blocks, start: [80.5, 63, 0.5], items });
  return { ...w, sc: { standBans: {} }, site: { blockedKeys: new Set() }, bfs: new Map([[kk(80, 63, 0), 0]]), pool: { key: "qa-lava", sources: [{ x: 80, y: 61, z: 2 }] } };
}

suite("[QA-1] honest Paper 1.27 vs frozen mineflayer 1.62, lookAim signs and lake-bench #3 repro", async (check) => {
  await check("(a) lookAim vector/angles on 4 quadrants + up/down + effectiveEyeHeight contract", async () => {
    eq([S.EYE_STAND, S.EYE_SNEAK, S.SPEEDRUN_REACH], [1.62, 1.27, 4.0]);
    const pos = v(40.5, 63, -20.5), deltas = [[1, 0, 2], [-3, 2, 1], [2.5, -1.5, -4], [-2, 3.2, -1.5], [0.75, -4.1, 0.25], [-1.25, 2.75, 3.5]];
    for (const [dx, dy, dz] of deltas) for (const sneak of [true, false]) {
      let lookCalls = 0, lookAtCalls = 0, got = null;
      const bot = { entity: { position: pos, eyeHeight: 1.62 }, getControlState: () => false, look: async (y, p) => { lookCalls += 1; got = { y, p }; }, lookAt: async () => { lookAtCalls += 1; } };
      const pt = v(pos.x + dx, pos.y + dy, pos.z + dz), eyeH = sneak ? 1.27 : 1.62;
      await S.lookAim(bot, pt, sneak);
      eq([lookCalls, lookAtCalls], [1, 0]); assert.ok(got);
      const ex = pt.x - pos.x, ey = pt.y - (pos.y + eyeH), ez = pt.z - pos.z, len = Math.hypot(ex, ey, ez);
      const dir = [-Math.sin(got.y) * Math.cos(got.p), Math.sin(got.p), -Math.cos(got.y) * Math.cos(got.p)];
      const err = Math.hypot(dir[0] - ex / len, dir[1] - ey / len, dir[2] - ez / len);
      assert.ok(err < 1e-6, `lookAim vector err ${err}`);
      assert.ok(Math.abs(got.y - Math.atan2(-ex, -ez)) < 1e-9 && Math.abs(got.p - Math.atan2(ey, Math.hypot(ex, ez))) < 1e-9);
    }
    const b1 = { entity: { eyeHeight: 1.62 }, getControlState: () => true }, b2 = { entity: { eyeHeight: 1.62 }, getControlState: () => false };
    eq([S.effectiveEyeHeight(b1, true), S.effectiveEyeHeight(b2, false), S.effectiveEyeHeight(b1, undefined), S.effectiveEyeHeight(b2, undefined), S.effectiveEyeHeight({ entity: { eyeHeight: 1.8 } }, false), S.effectiveEyeHeight({}, false)], [1.27, 1.62, 1.27, 1.62, 1.8, 1.62]);
    let fallback = null;
    await S.lookAim({ entity: { position: pos }, lookAt: async (pt, f) => { fallback = { pt, f }; } }, v(12, 64, 30), true);
    assert.ok(fallback && fallback.f === true && fallback.pt.x === 12);
  });
  await check("(b) lake-bench #3 geometry: m2b47 center margin>=0.15, 1.27 first-hit target, cool+recover", async () => {
    const w = w1Scene(), eyeS = v(70.5, 63 + 1.62, 40.5), eyeN = v(70.5, 63 + 1.27, 40.5), tgt = { x: 71, y: 62, z: 38 };
    const dryAims = S.pickVisibleWaterAims(w.bot, eyeS, tgt);
    assert.ok(dryAims.length > 0 && margin(dryAims[0], tgt) >= 0.15 && !(dryAims[0].x === 71.5 && dryAims[0].y === 62.5 && dryAims[0].z === 38.5), `prefilter ${dryAims}`);
    const wet = new Map(w.blocks); wet.set(kk(71, 62, 38), WATER); wet.set(kk(71, 62, 39), FLOW); wet.set(kk(70, 62, 39), FLOW);
    const wetBot = { blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), o = Object.create(wet.get(kk(x, y, z)) || AIR); o.position = v(x, y, z); return o; } };
    const aims = S.pickVisibleWaterAims(wetBot, eyeN, tgt);
    assert.ok(aims[0] && Math.abs(aims[0].x - 71.5) < 1e-9 && Math.abs(aims[0].y - 62.5) < 1e-9 && Math.abs(aims[0].z - 38.5) < 1e-9, `center aim ${aims[0]}`);
    assert.ok(margin(aims[0], tgt) >= 0.15);
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    eq([res?.ok, res?.acted, res?.cooled, w.item("water_bucket").count, w.item("bucket").count], [true, true, true, 1, 0]);
    eq([w.events.filter((e) => e.type === "water_place").map((e) => e.cell), w.events.filter((e) => e.type === "water_scoop").map((e) => e.cell)], [["71,62,38"], ["71,62,38"]]);
    assert.ok(w.rayHits.length >= 2 && w.rayHits.every((h) => h && Math.abs(h.eyeY - (63 + 1.62)) < 1e-9), `server eyeY ${JSON.stringify(w.rayHits)}`);
    assert.ok(w.rayHits.every((h) => h.name !== "grass_block" && h.name !== "obsidian"), `hit overhang/obsidian ${JSON.stringify(w.rayHits)}`);
    eq([sneakZero(w.sneaks), w.bot._sneak, w.gotoLog.length, w.budget.count, w.wet, w.bot._toolLock || false, ironDelta(w)], [true, false, 0, 0, [], false, [0, 0]]);
    assert.ok(w.logs.some((l) => /cool border=71,61,38 target=71,62,38 recovered=true/.test(l)), `logs ${w.logs}`);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
  await check("(c) old scheme lookAt(1.62) at 0.08 corner misses through water[1] into obsidian (PASS, water_bucket=0)", async () => {
    const blocks = w1Scene().blocks, wet = new Map(blocks); wet.set(kk(71, 62, 38), WATER); wet.set(kk(71, 62, 39), FLOW); wet.set(kk(70, 62, 39), FLOW);
    const items = [{ name: "bucket", count: 1 }, { name: "water_bucket", count: 0 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }];
    const w = makeBot({ blocks: wet, start: [70.5, 63, 40.5], items });
    const eyeS = v(70.5, 63 + 1.62, 40.5), cx = 71.5, cz = 38.5, sx = eyeS.x < cx ? -1 : 1, sz = eyeS.z < cz ? -1 : 1, oldPt = v(cx + sx * 0.42, 62 + 0.16, cz + sz * 0.42);
    w.bot.heldItem = w.item("bucket"); w.bot.setControlState("sneak", true); eq(w.bot.entity.eyeHeight, 1.62);
    await w.bot.lookAt(oldPt, true);
    assert.ok(Math.abs(w.bot.entity.yaw + 0.3518) < 1e-3 && Math.abs(w.bot.entity.pitch + 0.9708) < 1e-3, `old angles ${w.bot.entity.yaw} ${w.bot.entity.pitch}`);
    await w.bot.activateItem();
    w.bot.setControlState("sneak", false);
    const hit = w.rayHits.at(-1);
    eq([hit?.name, hit?.x, hit?.y, hit?.z, w.item("water_bucket").count, w.events.at(-1)?.type], ["obsidian", 71, 61, 39, 0, "scoop_miss"]);
    eq([w.bot._sneak, balanced(w.sneaks), w.sneaks], [false, true, [true, false]]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
});

suite("[QA-2] rayFirstHit/pickVisibleWaterAims matrix and standing prefilter :469/:480", async (check) => {
  await check("(a) center is strictly first when open", () => {
    const eye = v(10.5, 63.62, 13.5), tgt = { x: 10, y: 62, z: 10 }, emptyBot = makeBot({ blocks: new Map(), start: [0, 0, 0], items: [] }).bot;
    const aims = S.pickVisibleWaterAims(emptyBot, eye, tgt);
    eq(aims.length, 11);
    eq([aims[0].x, aims[0].y, aims[0].z], [10.5, 62.5, 10.5]); eq(margin(aims[0], tgt), 0.5);
  });
  await check("(b) low-margin fallbacks strictly after all margin>=0.15 aims", () => {
    const eye = v(10.5, 63.62, 13.5), tgt = { x: 10, y: 62, z: 10 }, emptyBot = makeBot({ blocks: new Map(), start: [0, 0, 0], items: [] }).bot;
    const aims = S.pickVisibleWaterAims(emptyBot, eye, tgt), bad = [];
    aims.forEach((p, i) => { if (margin(p, tgt) < 0.15 - 1e-9) for (let j = i + 1; j < aims.length; j += 1) if (margin(aims[j], tgt) >= 0.15 - 1e-9) bad.push(`${i}(m=${margin(p, tgt).toFixed(3)})<${j}(m=${margin(aims[j], tgt).toFixed(3)})`); });
    eq(bad, [], "low-margin fallback precedes margin>=0.15 aim");
  });
  await check("(c) center occluded by overhang -> interior aim with margin>=0.15 first", () => {
    const w = w1Scene(), eyeS = v(70.5, 63 + 1.62, 40.5), tgt = { x: 71, y: 62, z: 38 };
    const aims = S.pickVisibleWaterAims(w.bot, eyeS, tgt);
    assert.ok(aims.length > 0); assert.ok(!(aims[0].x === 71.5 && aims[0].y === 62.5 && aims[0].z === 38.5)); assert.ok(margin(aims[0], tgt) >= 0.15, `margin ${margin(aims[0], tgt)}`);
  });
  await check("(d) flowing water[1..7] ignored via getProperties/stateProperties AND metadata/_properties", () => {
    const tgt = { x: 10, y: 62, z: 10 }, eye = v(13.5, 63.62, 10.5), variants = [
      ["props", B("water", { level: 1 })],
      ["stateProperties", { name: "water", boundingBox: "empty", waterlogged: false, stateProperties: { level: 1 } }],
      ["metadata", { name: "water", boundingBox: "empty", waterlogged: false, metadata: 1 }],
      ["_properties", { name: "water", boundingBox: "empty", waterlogged: false, _properties: { level: 1 } }],
    ], bad = [];
    for (const [label, flow] of variants) {
      const blocks = new Map([[kk(10, 62, 10), WATER], [kk(11, 62, 10), flow]]), bot = makeBot({ blocks, start: [0, 0, 0], items: [] }).bot;
      const aims = S.pickVisibleWaterAims(bot, eye, tgt);
      if (!(aims[0] && aims[0].x === 10.5 && aims[0].y === 62.5 && aims[0].z === 10.5)) bad.push(`${label}: aims=${aims.length}`);
    }
    eq(bad, [], "flowing fluid ignored via metadata/_properties");
  });
  await check("(e) foreign source/solid in front stops first-hit ([] / null)", () => {
    const tgt = { x: 10, y: 62, z: 10 }, eye = v(13.5, 63.62, 10.5);
    for (const blk of [WATER, LAVA, STONE]) {
      const blocks = new Map([[kk(10, 62, 10), WATER], [kk(11, 62, 10), blk], [kk(11, 63, 10), blk]]), bot = makeBot({ blocks, start: [0, 0, 0], items: [] }).bot;
      eq([S.pickVisibleWaterAims(bot, eye, tgt), S.pickVisibleWaterAim(bot, eye, tgt)], [[], null], blk.name);
    }
  });
  await check("(f) reach boundary 4.0: <=4.0 accepted, ~4.05 rejected", () => {
    const tgt = { x: 10, y: 62, z: 10 }, bot = makeBot({ blocks: new Map(), start: [0, 0, 0], items: [] }).bot, near = v(10.5, 62.5, 14.9), far = v(10.5, 62.5, 14.97);
    const ok = S.pickVisibleWaterAims(bot, near, tgt); assert.ok(ok.length > 0 && near.distanceTo(ok[0]) <= 4 + 1e-9, `near ${ok}`);
    eq([S.pickVisibleWaterAims(bot, far, tgt), S.pickVisibleWaterAim(bot, far, tgt)], [[], null]);
  });
  await check("(g) negative coords with overhang + flowing water on path", () => {
    const blocks = new Map([[kk(-20, 63, -33), STONE], [kk(-20, 62, -33), WATER], [kk(-20, 62, -32), FLOW], [kk(-20, 63, -32), FLOW]]);
    const bot = makeBot({ blocks, start: [0, 0, 0], items: [] }).bot, tgt = { x: -20, y: 62, z: -33 }, eyeS = v(-20.5, 64.62, -30.5), eyeN = v(-20.5, 64.27, -30.5);
    const st = S.pickVisibleWaterAims(bot, eyeS, tgt), sn = S.pickVisibleWaterAims(bot, eyeN, tgt);
    assert.ok(st.length > 0 && margin(st[0], tgt) >= 0.15 && !(st[0].x === -19.5 && st[0].y === 62.5 && st[0].z === -32.5), `neg standing ${st[0]}`);
    assert.ok(sn.length > 0 && Math.abs(sn[0].x + 19.5) < 1e-9 && Math.abs(sn[0].y - 62.5) < 1e-9 && Math.abs(sn[0].z + 32.5) < 1e-9, `neg sneak ${sn[0]}`);
    eq([margin(sn[0], tgt), st.length > 0], [0.5, true]);
  });
  await check("(h) standing prefilter :469/:480 must not pour into a border unrecoverable with 1.27", async () => {
    const w = w3Scene(), t1 = { x: 57, y: 62, z: -2 }, b2t = { x: 60, y: 62, z: 11 };
    assert.ok(S.pickVisibleWaterAims(w.bot, v(60.5, 62 + 1.62, 0.5), t1).length > 0, "prefilter must see T1 from 1.62");
    assert.ok(S.pickVisibleWaterAims(w.bot, v(60.5, 62 + 1.27, 8.5), b2t).length > 0, "good border B2 must be visible from 1.27");
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    const obs = { ok: res?.ok === true, cooled: res?.cooled === true, wb: w.item("water_bucket").count, wrongCell: w.worldAt(59, 63, 0).name, t1: w.worldAt(57, 62, -2).name, message: res?.message };
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
    eq([obs.ok, obs.cooled, obs.wb, obs.wrongCell], [true, true, 1, "air"], `standing prefilter poured into 1.27-blocked border (B2 recoverable visible): ${JSON.stringify(obs)}`);
  });
});

suite("[QA-3] multi-aim scoopTry, alt BFS stand, finally balance, scoopLavaStep 1.27", async (check) => {
  await check("(a) miss #1 -> success #2 with immediate early exit (no extra clicks)", async () => {
    const w = q3Scene({ onBucket: ({ clickLog }) => (clickLog.length === 1 ? "miss" : "honest") });
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    eq([res?.ok, res?.cooled, w.item("water_bucket").count, w.item("bucket").count, w.clickLog.length], [true, true, 1, 0, 2]);
    eq(w.events.filter((e) => e.type === "water_scoop").map((e) => e.cell), ["60,62,3"]);
    eq([sneakZero(w.sneaks), w.bot._sneak, w.gotoLog.length, w.budget.count, w.wet, w.bot._toolLock || false, ironDelta(w)], [true, false, 0, 0, [], false, [0, 0]]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
  await check("(b) all 3 aims fail on stand1 -> dry alt BFS stand2 goto -> success", async () => {
    const w = q3Scene({ two: true, onBucket: ({ bot }) => (Math.floor(bot.entity.position.x) === 60 && Math.floor(bot.entity.position.z) === 0 ? "miss" : "honest") });
    const res = await S.coolStarterPadStep(w.bot, w.state, w.pool, w.ctx, null, (s) => w.logs.push(s));
    eq([res?.ok, res?.cooled, w.item("water_bucket").count, w.gotoLog.length, w.budget.count, w.wet, w.clickLog.length], [true, true, 1, 1, 1, [], 4]);
    eq([w.gotoLog[0].x, w.gotoLog[0].y, w.gotoLog[0].z], [61.5, 62, 0.5]);
    eq([sneakZero(w.sneaks), w.bot._sneak, w.bot._toolLock || false, ironDelta(w)], [true, false, false, [0, 0]]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
  await check("(c) throw/reject in activateItem/look during scoopTry and scoopLavaStep clears sneak+_toolLock", async () => {
    const wt = q3Scene({ onBucket: () => "throw" });
    const rt = await S.coolStarterPadStep(wt.bot, wt.state, wt.pool, wt.ctx, null, (s) => wt.logs.push(s));
    eq([rt?.ok || false, wt.item("water_bucket").count, wt.events.filter((e) => e.type === "water_scoop").length], [false, 0, 0]);
    eq([sneakZero(wt.sneaks), wt.bot._sneak, wt.bot._toolLock || false], [true, false, false]);
    const wl = q3Scene({ onWaterPlaced: ({ bot }) => { bot._lookFail = true; } });
    const origLook = wl.bot.look; wl.bot._lookFail = false; wl.bot._lookThrows = 0; wl.bot.look = async (y, p) => { if (wl.bot._lookFail) { wl.bot._lookThrows += 1; throw new Error("look reject"); } return origLook(y, p); };
    const rl = await S.coolStarterPadStep(wl.bot, wl.state, wl.pool, wl.ctx, null, (s) => wl.logs.push(s));
    assert.ok(rl && typeof rl === "object" && wl.bot._lookThrows > 0, `look throw not exercised: ${JSON.stringify(rl)}`);
    eq([sneakZero(wl.sneaks), wl.bot._sneak, wl.bot._toolLock || false], [true, false, false]);
    const sl = lavaScene(); sl.bot.activateItem = async () => { throw new Error("lava reject"); };
    const rs = await SI.scoopLavaStep(sl.bot, sl.sc, sl.site, sl.pool, sl.ctx, null, sl.bfs, () => {});
    eq([rs?.acted || false, sl.events.filter((e) => e.type === "lava_scoop").length, sneakZero(sl.sneaks), sl.bot._sneak, sl.bot._toolLock || false, sl.budget.count], [false, 0, true, false, false, 0]);
    assert.ok(/lava reject/.test(rs?.message || ""), `message ${rs?.message}`);
  });
  await check("(d) scoopLavaStep under honest Paper 1.27 mock aims from 1.27 and scoops lava[0]", async () => {
    const w = lavaScene();
    const res = await SI.scoopLavaStep(w.bot, w.sc, w.site, w.pool, w.ctx, null, w.bfs, () => {});
    eq([res?.ok, res?.acted, res?.reason, w.item("lava_bucket")?.count, w.item("bucket").count], [true, true, "speedrun-scoop", 1, 0]);
    eq(w.events.filter((e) => e.type === "lava_scoop").map((e) => e.cell), ["80,61,2"]);
    assert.ok(w.rayHits.length === 1 && Math.abs(w.rayHits[0].eyeY - (63 + 1.62)) < 1e-9, `lava eyeY ${JSON.stringify(w.rayHits)}`);
    eq([w.rayHits[0].name, sneakZero(w.sneaks), w.bot._sneak, w.gotoLog.length, w.budget.count, w.wet, w.bot._toolLock || false, ironDelta(w)], ["lava", true, false, 0, 0, [], false, [0, 0]]);
    noteRun({ max: w.budget.max, count: w.budget.count, wet: w.wet.length, iron: ironDelta(w) });
  });
});

suite("[QA-4] negative controls via in-memory mutation (no disk writes)", async (check) => {
  await check("(a) EYE_SNEAK 1.27->1.62 breaks lookAim accuracy contract", async () => {
    const M = await loadMut("eye", (s) => rep(s, "EYE_SNEAK = 1.27", "EYE_SNEAK = 1.62"));
    eq(M.EYE_SNEAK, 1.62);
    const errOf = async (mod, pt) => { let got = null; const bot = { entity: { position: v(40.5, 63, -20.5), eyeHeight: 1.62 }, getControlState: () => true, look: async (y, p) => { got = { y, p }; }, lookAt: async () => { throw new Error("lookAt used"); } }; await mod.lookAim(bot, pt, true); const pos = bot.entity.position, ex = pt.x - pos.x, ey = pt.y - (pos.y + 1.27), ez = pt.z - pos.z, len = Math.hypot(ex, ey, ez), dir = [-Math.sin(got.y) * Math.cos(got.p), Math.sin(got.p), -Math.cos(got.y) * Math.cos(got.p)]; return Math.hypot(dir[0] - ex / len, dir[1] - ey / len, dir[2] - ez / len); };
    const pt = v(12.5, 65.2, 22.1), pass = (e) => e < 1e-6, base = await errOf(S, pt), mutant = await errOf(M, pt);
    eq([pass(base), pass(mutant)], [true, false], `baseErr=${base} mutantErr=${mutant}`);
  });
  await check("(b) old 0.08 corner-first + lookAt/rayClear breaks honest Paper 1.27 W1 recovery", async () => {
    const OLD_PTS = "[cx + sx * 0.42, ty + 0.16, cz + sz * 0.42], [cx, ty + 0.15, cz], [cx + sx * 0.42, ty + 0.35, cz], [cx, ty + 0.35, cz + sz * 0.42], [cx + sx * 0.42, ty + 0.35, cz + sz * 0.42], [cx, ty + 0.5, cz]";
    const NEW_PTS = "[cx, ty + 0.5, cz], [cx, ty + 0.25, cz], [cx, ty + 0.72, cz], [cx + sx * 0.30, ty + 0.35, cz], [cx, ty + 0.35, cz + sz * 0.30], [tx + ox, ty + 0.25, tz + oz], [cx + sx * 0.42, ty + 0.16, cz + sz * 0.42], [cx, ty + 0.15, cz], [cx + sx * 0.42, ty + 0.35, cz], [cx, ty + 0.35, cz + sz * 0.42], [cx + sx * 0.42, ty + 0.35, cz + sz * 0.42]";
    const M = await loadMut("old", (s) => rep(rep(rep(s, NEW_PTS, OLD_PTS), "return typeof bot.look === \"function\" ? bot.look(Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz)), true) : bot.lookAt?.(pt, true);", "return bot.lookAt?.(pt, true);"), "(wet ? rayFirstHit(bot, eye, pt)?.key === key : rayClear(bot, eye, pt, key, { stopFluid: true }))", "rayClear(bot, eye, pt, key, { stopFluid: true })"));
    const wb = w1Scene(), rb = await S.coolStarterPadStep(wb.bot, wb.state, wb.pool, wb.ctx, null, (s) => wb.logs.push(s));
    const wm = w1Scene(), rm = await M.coolStarterPadStep(wm.bot, wm.state, wm.pool, wm.ctx, null, (s) => wm.logs.push(s));
    eq([rb?.cooled === true, wb.item("water_bucket").count], [true, 1]);
    eq([rm?.cooled === true, wm.item("water_bucket").count], [false, 0], `old mutant ${rm?.message}`);
    assert.ok(wm.logs.some((l) => /recovered=false/.test(l)), `old mutant logs ${wm.logs}`);
  });
  await check("(c) slice(0,1) in scoopTry breaks multi-aim miss#1->success#2", async () => {
    const M = await loadMut("slice", (s) => rep(s, "pickVisibleWaterAims(bot, eyeVec(bot.entity.position, bot, false), target).slice(0, 3)", "pickVisibleWaterAims(bot, eyeVec(bot.entity.position, bot, false), target).slice(0, 1)"));
    const mk = () => q3Scene({ onBucket: ({ clickLog }) => (clickLog.length === 1 ? "miss" : "honest") });
    const wb = mk(), rb = await S.coolStarterPadStep(wb.bot, wb.state, wb.pool, wb.ctx, null, (s) => wb.logs.push(s));
    const wm = mk(), rm = await M.coolStarterPadStep(wm.bot, wm.state, wm.pool, wm.ctx, null, (s) => wm.logs.push(s));
    eq([rb?.cooled === true, wb.item("water_bucket").count, wb.clickLog.length], [true, 1, 2]);
    eq([rm?.cooled === true, wm.item("water_bucket").count, wm.clickLog.length], [false, 0, 1], `slice mutant ${rm?.message}`);
  });
});

suite("[QA-5] immutable git audit 32663fe..032afaf, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "32663fe", author = "032afaf";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned numstat, 23 deleted lines, guards intact, untouched/frozen 0 diff, no 4.2/seed coords", () => {
    const rows = git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["54", "23", cast]]);
    eq(git("diff", "--name-only", base, author, "--", "agent/src/").trim().split("\n"), [cast]);
    eq(git("diff", base, author, "--", "agent/test/"), "");
    const src = git("show", `${author}:${cast}`), n = lines(src);
    assert.ok(n === 517 && n <= 526 !== false, `wc ${n}`);
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`]);
    const d = git("diff", "-U0", base, author, "--", cast).split("\n"), added = d.filter((l) => /^\+(?!\+)/.test(l)), removed = d.filter((l) => /^-(?!-)/.test(l));
    eq([removed.length, added.length], [23, 54]);
    for (const guard of ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", 'itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site)', "withSneak(bot", "bot._toolLock = hadLock", "sc.stalls >= 3", "(Number(sc.padAttempts) || 0) < 2", "(Number(sc.stalls) || 0) + 1", "recovered=false", "recovered=true"]) assert.ok(src.includes(guard), `guard missing: ${guard}`);
    for (const tok of ["SPEEDRUN_REACH = 4.0", "Math.min(2", "_toolLock = hadLock", "stalls >= 3", "rawSources < 14 || sources.length < 10", "padAttempts"]) assert.ok(!removed.some((l) => l.includes(tok)), `guard deleted: ${tok}`);
    const addTxt = added.join("\n");
    assert.doesNotMatch(addTxt, /\b4\.2\b|109,63,188|110,61,186|110,62,186|110,63,186|110,61,187|108,61,188/, "forbidden literal");
    assert.doesNotMatch(src, /\b4\.2\b|109,63,188|110,61,186|110,62,186|110,63,186|110,61,187|108,61,188/);
    const untouched = ["agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/economy-turbo.js", "agent/src/planner/goal-planner.js", "agent/src/clear-run.js", "agent/src/stages/nether/expedition.js", "agent/src/stepctl.js", "agent/src/fire-utils.js"];
    for (const f of untouched) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:agent/src/stages/nether/economy-turbo.js`)), lines(git("show", `${author}:agent/src/stages/nether/economy-turbo.js`))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) invariants ledger, warnings, test hygiene", async () => {
    assert.ok(ledger.length >= 6, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.iron], [true, true, 0, [0, 0]]);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
  });
});
