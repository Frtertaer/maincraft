// m2b61-qa independent adversarial suite for pinned author range c612a74..4dda91b (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, ok = (b, m) => assert.ok(b, m), kk = (x, y, z) => `${x},${y},${z}`;
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const SURL = new URL("../src/stages/overworld/speedrun-cast.js", import.meta.url), S = await import(SURL);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
const EXPOSE = (s) => { for (const nm of ["scoopRayHit", "scoopAimPoints", "scoopAimVisible", "rayClear"]) s = rep(s, `function ${nm}(`, `export function ${nm}(`); return s; };
async function loadMod(tag, transform = EXPOSE) { const url = new URL(SURL.href + `?qa-m2b61-${tag}`); const hook = registerHooks({ load(id, ctx, next) { const mod = next(id, ctx); if (id === url.href) return { ...mod, source: transform(String(mod.source)) }; return mod; } }); try { return await import(url.href); } finally { hook.deregister(); } }
const E = await loadMod("expose");

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/, PASSABLE_RE = /^(air|cave_air|void_air|short_grass|tall_grass|fern|large_fern|snow|snow_layer|dead_bush|seagrass|vine|glow_lichen)$/;
const B = (name, o = {}) => { const lvl = o.level ?? 0, b = { name, boundingBox: o.bb ?? (FLUID_RE.test(name) ? "empty" : (o.solid === false ? "empty" : "block")), waterlogged: !!o.wl, metadata: lvl, stateProperties: FLUID_RE.test(name) ? { level: lvl } : undefined, _properties: FLUID_RE.test(name) ? { level: lvl } : {} }; b.getProperties = () => ({ ...b._properties }); return b; };
const AIR = B("air", { solid: false }), STONE = B("stone"), OBS = B("obsidian"), WATER = B("water"), LAVA = B("lava"), FLOW = B("lava", { level: 2 });
const mkItems = ({ wb = 0, bk = 1, lb = 0 } = {}) => [{ name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0 }, { name: "water_bucket", count: wb }, { name: "bucket", count: bk }, { name: "lava_bucket", count: lb }, { name: "flint_and_steel", count: 0 }, { name: "cobblestone", count: 0 }];
const mkBot = (blocks, pos = [0.5, 0, 0.5], eyeH = 1.62) => ({ entity: { position: v(...pos), eyeHeight: eyeH }, getControlState: () => false, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = blocks.get(kk(x, y, z)) || AIR; return Object.assign(Object.create(b), { position: v(x, y, z) }); } });

function rayHit(blocks, eye, aim) {
  const dx = aim.x - eye.x, dy = aim.y - eye.y, dz = aim.z - eye.z, len = Math.hypot(dx, dy, dz); if (!(len > 1e-6)) return null;
  const ux = dx / len, uy = dy / len, uz = dz / len, sx = Math.sign(ux), sy = Math.sign(uy), sz = Math.sign(uz), dtx = sx ? Math.abs(1 / ux) : Infinity, dty = sy ? Math.abs(1 / uy) : Infinity, dtz = sz ? Math.abs(1 / uz) : Infinity;
  let x = Math.floor(eye.x), y = Math.floor(eye.y), z = Math.floor(eye.z), mx = sx ? (x + (sx > 0 ? 1 : 0) - eye.x) / ux : Infinity, my = sy ? (y + (sy > 0 ? 1 : 0) - eye.y) / uy : Infinity, mz = sz ? (z + (sz > 0 ? 1 : 0) - eye.z) / uz : Infinity;
  for (let g = 0; g < 64; g += 1) {
    const t = Math.min(mx, my, mz); if (t > S.SPEEDRUN_REACH + 1e-9) return null;
    if (mx === t) { x += sx; mx += dtx; } else if (my === t) { y += sy; my += dty; } else { z += sz; mz += dtz; }
    const k = kk(x, y, z), b = blocks.get(k); if (!b || b.name === "air" || PASSABLE_RE.test(b.name)) continue;
    if (FLUID_RE.test(b.name)) { if (b.getProperties().level === 0) return { x, y, z, key: k, b }; continue; }
    if (b.boundingBox === "block") return { x, y, z, key: k, b };
  }
  return null;
}
const SITE_KEY = "qa-m2b61-site", SITE = { ox: -6, oy: 60, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, lakeY: 59, key: SITE_KEY, needed: 10, blockedKeys: new Set() };
const scell = (s, [u, vv, w]) => ({ x: s.ox + u * s.ux + w * s.wx, y: s.oy + vv, z: s.oz + u * s.uz + w * s.wz });
const withCast = (w, site, poolKey, extra = {}) => { w.state._speedrunCast = Object.assign({ poolKey, site, siteKey: site.key, stage: "cast", stalls: 0, standBans: {}, phaseIdx: 0, cellIdx: 0, phaseWater: false, padCooled: true, padAttempts: 1, lightTries: 0 }, extra); return w.state._speedrunCast; };

function mkScoop({ tag = "scene", sources = [[0, 60, 0]], extra = [], site = SITE, start = [3.5, 61, 0.5], land = null, gotoMode = "ok", failKeys = null, delayPolls = 0, budgetCount = 0 } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b), worldAt = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  for (let x = 2; x <= 4; x += 1) for (let z = -1; z <= 1; z += 1) put(x, 60, z, STONE);
  const wc = scell(site, [1, 4, -1]), seal0 = scell(site, [0, 1, 0]), seal3 = scell(site, [3, 1, 0]); put(wc.x, wc.y, wc.z, WATER); put(seal0.x, seal0.y, seal0.z, OBS); put(seal3.x, seal3.y, seal3.z, OBS);
  for (const s of sources) put(s[0], s[1], s[2], LAVA);
  for (const q of extra) put(q[0], q[1], q[2], q[3]);
  const bot = new EventEmitter(), logs = [], ops = [], looks = [], acts = [], gotoLog = [], wet = [], sleeps = [], sneakTrue = [], events = [], controls = {}, state = {}, budget = { count: budgetCount, used: budgetCount, max: 2 };
  const inv = mkItems(), item = (n) => inv.find((i) => i.name === n), add = (n) => { let it = item(n); if (!it) { it = { name: n, count: 0 }; inv.push(it); } it.count += 1; return it; }, take = (n) => { const it = item(n); if (it && it.count > 0) { it.count -= 1; return true; } return false; };
  Object.assign(bot, {
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, eyeHeight: 1.62, onGround: true },
    inventory: { items: () => inv, slots: [] }, heldItem: null, _sneak: false, _toolLock: false,
    getControlState: (n) => (n === "sneak" ? !!bot._sneak : !!controls[n]),
    setControlState: (n, on) => { if (n in controls || ["forward", "back", "left", "right", "jump", "sprint", "sneak"].includes(n)) { controls[n] = !!on; if (n === "sneak") { bot._sneak = !!on; if (on) sneakTrue.push(1); } } },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), b = worldAt(x, y, z); return Object.assign(Object.create(b), { position: v(x, y, z) }); },
    lookAt: async (pt) => { looks.push(pt); bot._aim = pt; }, equip: async (it) => { bot.heldItem = it; return true; }, placeBlock: async () => false,
  });
  let pending = null;
  bot.activateItem = async () => {
    ops.push("activate"); const h = bot.heldItem?.name || "", aim = bot._aim;
    if (h !== "bucket" || !aim) return true;
    const ep = bot.entity.position, hit = rayHit(blocks, v(ep.x, ep.y + S.EYE_STAND, ep.z), aim);
    acts.push({ cell: hit?.key || null, aim: aim ? [aim.x, aim.y, aim.z] : null });
    if (!hit || hit.b.name !== "lava" || hit.b.getProperties().level !== 0) return true;
    if (failKeys && failKeys.has(hit.key)) return true;
    if (delayPolls > 0) { pending = { cell: hit.key, polls: 0, at: delayPolls }; return true; }
    take("bucket"); add("lava_bucket"); events.push({ type: "lava_scoop", cell: hit.key }); return true;
  };
  bot.deactivateItem = () => { ops.push("deactivate"); };
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)),
    sleep: async (ms) => { sleeps.push(ms); if (ms === 50 && pending) { pending.polls += 1; if (pending.polls >= pending.at) { const cell = pending.cell; pending = null; take("bucket"); add("lava_bucket"); events.push({ type: "lava_scoop", cell }); } } },
    executeAction: async (_b, cmd) => {
      if (cmd.type !== "goto") return { ok: false, message: `unexpected ${cmd.type}` };
      const tx = Math.floor(cmd.x), ty = Math.floor(cmd.y), tz = Math.floor(cmd.z); gotoLog.push(kk(tx, ty, tz));
      if (gotoMode === "lava") return { ok: false, reason: "speedrun-lava", message: "speedrun-cast: aborted (in lava / rescue active)" };
      if (gotoMode === "budget") return { ok: false, reason: "goto-budget", message: "mocked goto-budget" };
      for (const yy of [ty, ty + 1]) { const q = worldAt(tx, yy, tz); if (q.waterlogged || FLUID_RE.test(q.name)) wet.push(kk(tx, ty, tz)); }
      bot.entity.position = land ? v(...land) : v(cmd.x, cmd.y, cmd.z); return { ok: true, message: "arrived" };
    } };
  const pool = { key: site.key + "-pool", pos: { x: 0, y: 60, z: 0 }, sources: sources.map(([x, y, z]) => ({ x, y, z })) };
  const sc = withCast({ state }, site, pool.key);
  return { w: { bot, state, ctx, budget, blocks, ops, looks, acts, gotoLog, wet, sleeps, sneakTrue, events, item, count: (n) => item(n)?.count || 0, actBal: () => ops.filter((o) => o === "activate").length === ops.filter((o) => o === "deactivate").length, listeners: () => bot.eventNames().reduce((n, e) => n + bot.listenerCount(e), 0), worldAt, resetScoop: () => { item("lava_bucket").count = 0; item("bucket").count = 1; bot.heldItem = null; }, iron: () => [item("iron_pickaxe").used, item("iron_pickaxe").durabilityUsed] }, pool, sc, site, wc };
}
function note(run, label) { const w = run.w; ledger.push({ label, max: w.budget.max, count: w.budget.count, gotos: w.gotoLog.length, wet: w.wet.length, iron: w.iron(), sneak: w.sneakTrue.length, bal: w.actBal(), listen: w.listeners(), acts: w.acts.length }); }
const exec = async (mod, run) => { const r = await mod.executeSpeedrunCastStep(run.w.bot, run.w.state, run.pool, run.w.ctx); note(run, r?.reason || "exec"); return r; };
const NINE = [[0, 0], [0.28, 0], [-0.28, 0], [0, 0.28], [0, -0.28], [0.28, 0.28], [0.28, -0.28], [-0.28, 0.28], [-0.28, -0.28]];
const count9 = (mod, blocks, eye, aim, src) => { const bot = mkBot(blocks); return NINE.filter(([ox, oz]) => mod.scoopRayHit(bot, v(eye.x + ox, eye.y, eye.z + oz), aim, src)).length; };
const edgeScene = async (mod, opts = {}) => {
  const run = mkScoop({ tag: "edge", sources: [[0, 60, 0], [0, 60, -2]], extra: [[1, 60, 0, STONE], [1, 61, 1, STONE], [1, 62, 1, STONE], [2, 61, 1, STONE], [2, 62, 1, STONE]], start: [3.5, 61, 0.5], land: opts.land || [2.5, 61, 0.98], gotoMode: "ok" });
  const r = await exec(mod, run); return { ...run, r };
};
const qa1aScene = async (mod, flowing = false) => {
  const run = mkScoop({ tag: flowing ? "flow" : "q1a", sources: [[0, 60, 0]], extra: [[1, 60, 0, flowing ? FLOW : STONE]], start: [3.5, 61, 0.5], land: flowing ? null : [2.93, 61, 0.5], gotoMode: "ok" });
  const r = await exec(mod, run); return { ...run, r };
};
const qa1aGood = (t) => t.r?.ok === true && t.r?.acted === true && t.r?.reason === "speedrun-scoop" && t.w.count("lava_bucket") === 1 && t.w.looks.length === 1 && Math.abs((t.w.looks[0].y % 1) - 0.888) < 0.02 && Math.abs((t.w.acts[0]?.aim?.[1] % 1) - 0.888) < 0.02 && t.w.acts[0]?.cell === "0,60,0" && t.sc.stalls === 0 && t.w.budget.count <= 2;
const qa2aGood = (t) => t.r?.ok === true && t.r?.acted === true && t.r?.reason === "speedrun-scoop" && t.sc.stalls === 0 && !t.w.state._speedrunBannedSites?.[t.site.key] && t.w.acts.length === 2 && t.w.acts[0].cell === "0,60,0" && t.w.acts[1].cell === "0,60,-1" && t.sc.scoopBans && t.sc.scoopBans["2,61,0|0,60,0"] >= t.t0 + 45000 && t.sc.scoopBans["2,61,0|0,60,0"] <= t.t1 + 45000;
const qa2bGood = (t) => t.r?.ok === true && t.r?.acted === true && t.r?.reason === "speedrun-scoop" && t.w.acts.length === 1 && t.w.acts[0].cell === "0,60,0" && t.w.sleeps.filter((ms) => ms === 50).length >= 11 && Object.keys(t.sc.scoopBans || {}).length === 0 && t.sc.stalls === 0;
const edgeGood = (t) => t.r?.ok === true && t.r?.acted === true && t.r?.reason === "speedrun-scoop" && t.sc.stalls === 0 && !t.w.state._speedrunBannedSites?.[t.site.key] && t.w.acts.length === 1 && t.w.acts[0].cell === "0,60,-2" && t.w.gotoLog.length === 1 && t.w.budget.count <= 2 && t.sc.scoopBans && t.sc.scoopBans["2,61,0|0,60,0"] > Date.now() + 35000 && (t.sc.scoopBans["2,61,0|0,60,-2"] ?? 0) === 0 && !t.w.acts.some((a) => a.cell === "0,60,0");

suite("[QA-1] scoopRayHit filters, scoopAimPoints top/fallback, scoopAimVisible 9-point margin and top-face aim", async (check) => {
  await check("(a) nominal collect passes, center 0/9 real/<9 nominal, top 9/9 real -> execute aims y+0.888 (not 0.5) and scoops", async () => {
    const t = await qa1aScene(S), blocks = t.w.blocks, src = { x: 0, y: 60, z: 0 }, bot = mkBot(blocks);
    eq(E.rayClear(bot, v(2.5, 62.62, 0.5), v(0.5, 60.5, 0.5), "0,60,0", { noSource: true }), true, "nominal collect ray must pass");
    const nom = v(2.5, 62.62, 0.5), real = v(2.93, 62.62, 0.5), center = v(0.5, 60.5, 0.5), top = v(0.5, 60.888, 0.5);
    const nc = count9(E, blocks, nom, center, src), nt = count9(E, blocks, nom, top, src), rc = count9(E, blocks, real, center, src), rt = count9(E, blocks, real, top, src);
    eq([nc < 9, nt, rc, rt], [true, 9, 0, 9], `margin counts nc=${nc} nt=${nt} rc=${rc} rt=${rt}`);
    const aim = E.scoopAimVisible(bot, real, src); ok(aim && Math.abs((aim.y % 1) - 0.888) < 0.02, `scoopAimVisible must return top face, got ${aim && [aim.x, aim.y, aim.z]}`);
    const openPts = E.scoopAimPoints(bot, src), closedBot = mkBot(new Map([...blocks, ["0,61,0", STONE]])), closedPts = E.scoopAimPoints(closedBot, src);
    ok(openPts.some((p) => Math.abs((p.y % 1) - 0.888) < 0.02) && openPts.some((p) => Math.abs((p.y % 1) - 0.5) < 0.02), "open top priority + center fallback");
    ok(closedPts.length && closedPts.every((p) => Math.abs((p.y % 1) - 0.888) > 0.02) && closedPts.some((p) => Math.abs((p.y % 1) - 0.5) < 0.02), "closed top falls back to center/offset points");
    ok(qa1aGood(t), `QA-1a end-to-end bad: r=${JSON.stringify(t.r)} aim=${JSON.stringify(t.w.looks[0])} acts=${JSON.stringify(t.w.acts)}`);
    eq([t.w.gotoLog, t.w.budget.count, t.w.state._speedrunCast === t.sc, t.w.count("bucket"), t.w.wet, t.w.iron()], [["2,61,0"], 1, true, 0, [], [0, 0]], "QA-1a invariants");
  });
  await check("(b) solid/lava0/water0/corner-tie/dist>4 filters reject, flowing lava[2] ignored and scooped; solid-blocked pair banned and switches", async () => {
    const m = new Map(), bot = mkBot(m), eye = v(0.5, 1.4, 0.5), aim = v(2.5, 0.5, 0.5), tgt = { x: 2, y: 0, z: 0 }, put = (x, y, z, b) => m.set(kk(x, y, z), b);
    eq(E.scoopRayHit(bot, eye, aim, tgt), true, "clear ray must pass");
    put(1, 1, 0, STONE); put(1, 0, 0, STONE); eq(E.scoopRayHit(bot, eye, aim, tgt), false, "solid block before target must reject");
    m.clear(); put(1, 1, 0, LAVA); eq(E.scoopRayHit(bot, eye, aim, tgt), false, "foreign lava[0] must reject"); put(1, 1, 0, WATER); eq(E.scoopRayHit(bot, eye, aim, tgt), false, "foreign water[0] must reject");
    m.clear(); put(1, 1, 0, FLOW); put(1, 0, 0, FLOW); eq(E.scoopRayHit(bot, eye, aim, tgt), true, "flowing lava[2] must be ignored");
    const ctBot = mkBot(new Map()), cEye = v(0.5, 1.5, 0.5), cAim = v(1.5, 0.5, 0.5), cTgt = { x: 1, y: 0, z: 0 }, cMap = new Map(); eq(E.scoopRayHit(ctBot, cEye, cAim, cTgt), true, "corner-tie clean must pass");
    cMap.set("1,1,0", STONE); cMap.set("0,0,0", STONE); eq(E.scoopRayHit(mkBot(cMap), cEye, cAim, cTgt), false, "corner-tie diagonal solid edge must reject");
    eq(E.scoopRayHit(bot, eye, v(5.5, 0.5, 0.5), { x: 5, y: 0, z: 0 }), false, "source >4.0 must reject");
    eq(E.scoopRayHit(bot, eye, v(4.5, 0.5, 0.5), { x: 4, y: 0, z: 0 }), true, "source within 4.0 control must pass");
    const fl = await qa1aScene(S, true);
    eq([fl.r?.ok, fl.r?.acted, fl.r?.reason, fl.w.count("lava_bucket"), fl.w.wet, fl.w.iron(), fl.w.budget.count <= 2], [true, true, "speedrun-scoop", 1, [], [0, 0], true], "flowing lava[2] between eye and target must still scoop");
    const ed = await edgeScene(S);
    ok(edgeGood(ed), `solid-blocked pair must be banned and switch to open src2: r=${JSON.stringify(ed.r)} acts=${JSON.stringify(ed.w.acts)} bans=${JSON.stringify(ed.sc.scoopBans)}`);
  });
});

suite("[QA-2] scoopBans TTL 45000ms, same-tick switch, 16x50ms poll (12th tick), cap 4 attempts/tick", async (check) => {
  await check("(a) not confirmed src1 -> ban stand|src1 ~45s, same-tick src2 scoop, stalls 0, no site ban; next tick skips banned pair; after expiry src1 available again", async () => {
    const run = mkScoop({ tag: "q2a", sources: [[0, 60, 0], [0, 60, -1]], start: [2.5, 61, 0.5], failKeys: new Set(["0,60,0"]) });
    const t0 = Date.now(), r1 = await exec(S, run), t1 = Date.now(), key = "2,61,0|0,60,0";
    ok(qa2aGood({ ...run, r: r1, t0, t1 }), `QA-2a tick1 bad: r=${JSON.stringify(r1)} acts=${JSON.stringify(run.w.acts)} bans=${JSON.stringify(run.sc.scoopBans)}`);
    run.w.resetScoop(); run.w.acts.length = 0;
    const r2 = await exec(S, run);
    eq([r2.acted, r2.reason, run.w.acts.length, run.w.acts[0]?.cell, run.sc.stalls, run.sc.scoopBans[key] > Date.now(), run.w.state._speedrunBannedSites?.[run.site.key] ?? 0], [true, "speedrun-scoop", 1, "0,60,-1", 0, true, 0], "tick2 must skip banned pair in collect/sweep");
    run.sc.scoopBans[key] = Date.now() - 1; run.w.resetScoop(); run.w.acts.length = 0; run.w.ctx.state;
    const cleared = mkScoop({ tag: "q2a-t3", sources: [[0, 60, 0], [0, 60, -1]], start: [2.5, 61, 0.5] });
    cleared.sc.scoopBans = run.sc.scoopBans; cleared.sc.scoopBans[key] = Date.now() - 1;
    const r3 = await exec(S, cleared);
    eq([r3.acted, r3.reason, cleared.w.acts.length, cleared.w.acts[0]?.cell], [true, "speedrun-scoop", 1, "0,60,0"], "after TTL expiry src1 must be available again");
  });
  await check("(b) lava_bucket lands on 12th poll tick (11x50ms, >8 and <=16) -> confirmed, 1 click, no ban, 0 stalls", async () => {
    const run = mkScoop({ tag: "q2b", sources: [[0, 60, 0], [0, 60, -1]], start: [2.5, 61, 0.5], delayPolls: 11 });
    const r = await exec(S, run), polls = run.w.sleeps.filter((ms) => ms === 50).length;
    ok(qa2bGood({ ...run, r }), `QA-2b delayed confirm bad: r=${JSON.stringify(r)} acts=${JSON.stringify(run.w.acts)} polls=${polls} bans=${JSON.stringify(run.sc.scoopBans)}`);
    eq([polls >= 11 && polls <= 15, run.w.count("lava_bucket")], [true, 1], "poll window 12th tick <=16x50ms");
  });
  await check("(c) 6 visible pairs all not confirmed -> cap 4 unique attempts/tick, clicks<=4, exact not-confirmed message, budget<=2", async () => {
    const srcs = [[1, 60, 0], [1, 60, 1], [1, 60, -1], [0, 60, 2], [0, 60, -2], [-1, 60, 0]], failKeys = new Set(srcs.map(([x, y, z]) => kk(x, y, z)));
    const run = mkScoop({ tag: "q2c", sources: srcs, start: [2.5, 61, 0.5], failKeys });
    const r = await exec(S, run);
    eq([r.acted, r.fallback, r.message, run.w.acts.length, Object.keys(run.sc.scoopBans || {}).length, run.w.budget.count <= 2, run.w.gotoLog.length, run.w.state._speedrunBannedSites?.[run.site.key] ?? 0, run.w.count("lava_bucket"), run.w.count("bucket")], [false, false, "speedrun-cast: lava_bucket not confirmed after scoop", 4, 4, true, 0, 0, 0, 1], "QA-2c cap 4 attempts/tick");
  });
});

suite("[QA-3] real-position margin fail switch, speedrun-lava/goto-budget no false pair ban, one stand multiple srcs", async (check) => {
  await check("(a) goto lands at stand edge -> all aims to src1 fail 9/9 margin (nominal could pass), pair banned, same-tick src2 scoop, no click on src1", async () => {
    const t = await edgeScene(S), blocks = t.w.blocks, bot = mkBot(blocks), src1 = { x: 0, y: 60, z: 0 };
    const nomEye = v(2.5, 62.62, 0.5), realEye = v(2.5, 62.62, 0.98);
    ok(E.scoopAimVisible(bot, nomEye, src1), "nominal stand center could see src1");
    eq(E.scoopAimVisible(bot, realEye, src1), null, "real edge position must have NO visible aim for src1");
    ok(edgeGood(t), `QA-3a bad: r=${JSON.stringify(t.r)} acts=${JSON.stringify(t.w.acts)} bans=${JSON.stringify(t.sc.scoopBans)}`);
    eq([t.w.bot.entity.position.z, t.w.gotoLog, t.w.budget.count], [0.98, ["2,61,0"], 1], "goto landing + budget");
    eq([t.sc.scoopBans["2,61,0|0,60,0"] > Date.now() + 35000, t.sc.scoopBans["2,61,0|0,60,-2"] ?? 0], [true, 0], "only src1 pair banned");
  });
  await check("(b) reachStand speedrun-lava and goto-budget 2/2 -> immediate stop, 0 clicks, no false scoopBans, state._speedrunCast kept", async () => {
    const lava = mkScoop({ tag: "q3b-lava", sources: [[0, 60, 0]], extra: [[1, 60, 0, STONE]], start: [3.5, 61, 0.5], gotoMode: "lava" }), rl = await exec(S, lava);
    eq([rl.acted, rl.reason, lava.w.ops.filter((o) => o === "activate").length, Object.keys(lava.sc.scoopBans || {}).length, lava.w.state._speedrunCast === lava.sc, Boolean(lava.w.state._speedrunBannedSites?.[SITE_KEY]), lava.w.gotoLog.length, lava.w.budget.count <= 2], [false, "speedrun-lava", 0, 0, true, false, 1, true], `QA-3b lava: r=${JSON.stringify(rl)}`);
    const bud = mkScoop({ tag: "q3b-bud", sources: [[0, 60, 0]], extra: [[1, 60, 0, STONE]], start: [3.5, 61, 0.5], gotoMode: "ok", budgetCount: 2 }), rb = await exec(S, bud);
    eq([rb.ok, rb.acted, rb.reason, bud.w.ops.filter((o) => o === "activate").length, Object.keys(bud.sc.scoopBans || {}).length, bud.w.state._speedrunCast === bud.sc, Boolean(bud.w.state._speedrunBannedSites?.[SITE_KEY]), bud.w.gotoLog.length, bud.w.budget.count], [true, false, "speedrun-budget", 0, 0, true, false, 0, 2], `QA-3b budget: r=${JSON.stringify(rb)}`);
  });
  await check("(c) one stand + 3 sources (2 not confirmed, 3rd succeeds) -> triedStands cap 6 does not block multiple srcs from one stand, 0 extra goto, 1 tick", async () => {
    const srcs = [[1, 60, 0], [1, 60, 1], [0, 60, 2]], run = mkScoop({ tag: "q3c", sources: srcs, start: [2.5, 61, 0.5], failKeys: new Set(["1,60,0", "1,60,1"]) });
    const r = await exec(S, run), cells = run.w.acts.map((a) => a.cell);
    eq([r.ok, r.acted, r.reason, run.w.count("lava_bucket"), cells, run.sc.stalls, run.w.gotoLog.length, run.w.budget.count, Object.keys(run.sc.scoopBans || {}).length, run.w.state._speedrunBannedSites?.[run.site.key] ?? 0], [true, true, "speedrun-scoop", 1, ["1,60,0", "1,60,1", "0,60,2"], 0, 0, 0, 2, 0], "QA-3c multi-src one stand");
  });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key branches", async (check) => {
  await check("(a) disabling y+0.888 top priority + 9-point margin breaks QA-1a (no top-face aim)", async () => {
    const base = await qa1aScene(S); ok(qa1aGood(base), "baseline QA-1a must pass");
    const A1 = "if (open) { out.push(new Vec3(cx, y + 0.888, cz), new Vec3(cx + 0.25, y + 0.888, cz), new Vec3(cx - 0.25, y + 0.888, cz), new Vec3(cx, y + 0.888, cz + 0.25), new Vec3(cx, y + 0.888, cz - 0.25)); }";
    const A2 = "offs.every(([ox, oz]) => scoopRayHit(bot, new Vec3(eye.x + ox, eye.y, eye.z + oz), aim, source))";
    const M = await loadMod("neg-a", (s) => rep(rep(s, A1, "if (false) { out.push(new Vec3(cx, y + 0.888, cz)); }"), A2, "scoopRayHit(bot, eye, aim, source)"));
    const m = await qa1aScene(M);
    ok(!qa1aGood(m), `QA-1a mutant must fail baseline aim-y=0.888 invariant; mutant r=${JSON.stringify(m.r)} aim=${JSON.stringify(m.w.looks[0])}`);
  });
  await check("(b) disabling banPair+continue on not confirmed breaks QA-2a (no ban, no same-tick switch)", async () => {
    const mk = async (mod) => { const run = mkScoop({ tag: "neg-b", sources: [[0, 60, 0], [0, 60, -1]], start: [2.5, 61, 0.5], failKeys: new Set(["0,60,0"]) }); const t0 = Date.now(), r = await exec(mod, run), t1 = Date.now(); return { ...run, r, t0, t1 }; };
    const b = await mk(S); ok(qa2aGood(b), "baseline QA-2a must pass");
    const M = await loadMod("neg-b", (s) => rep(s, "banPair(combo); notConfirmed = true;", "notConfirmed = true; return { acted: false, message: \"speedrun-cast: lava_bucket not confirmed after scoop\" };"));
    const m = await mk(M);
    ok(!qa2aGood(m), `QA-2a mutant must fail (ban/switch): r=${JSON.stringify(m.r)} acts=${JSON.stringify(m.w.acts)} bans=${JSON.stringify(m.sc.scoopBans)}`);
    eq([m.sc.scoopBans?.["2,61,0|0,60,0"] ?? 0, m.w.acts.length, m.w.acts.some((a) => a.cell === "0,60,-1"), m.r.acted], [0, 1, false, false], "mutant must not ban src1 or switch to src2 same tick");
  });
  await check("(c) shortening poll 16 -> 8 breaks QA-2b (12th tick confirmation lost)", async () => {
    const mk = async (mod) => { const run = mkScoop({ tag: "q2b-neg", sources: [[0, 60, 0], [0, 60, -1]], start: [2.5, 61, 0.5], delayPolls: 11 }); const r = await exec(mod, run); return { ...run, r }; };
    const b = await mk(S); ok(qa2bGood(b), "baseline QA-2b must pass");
    const M = await loadMod("neg-c", (s) => rep(s, "for (let i = 0; i < 16; i += 1)", "for (let i = 0; i < 8; i += 1)"));
    const m = await mk(M);
    ok(!qa2bGood(m), `QA-2b mutant (8 poll) must fail 12-tick confirmation: r=${JSON.stringify(m.r)} acts=${JSON.stringify(m.w.acts)}`);
    eq([m.r.acted, m.r.reason], [false, "speedrun-wait"], "mutant 8-poll must lose 12th-tick confirmation");
  });
});

suite("[QA-5] immutable git audit c612a74..4dda91b, anchors, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "c612a74", author = "4dda91b";
  const cast = "agent/src/stages/overworld/speedrun-cast.js", econ = "agent/src/stages/nether/economy-turbo.js", lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +49/-15 (net +34<=45, 776<=787), Vec3-only, 18 exports, MOLD/reachStand/useAt/messages/m2b45..60 anchors, 0 diff untouched/frozen/tests, no seed/4.2/sneak", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", "agent/src/").trim().split("\n").map((l) => l.split("\t")), [["49", "15", cast]], "only speedrun-cast +49/-15");
    ok(49 - 15 === 34 && 34 <= 45, "net +34 <= +45");
    const src = git("show", `${author}:${cast}`), bsrc = git("show", `${base}:${cast}`), n = lines(src); eq([n, n <= 787], [776, true], "wc 776 <= 787");
    eq(src.split("\n").filter((l) => /^\s*import\b/.test(l)), [`import { Vec3 } from "vec3";`], "Vec3-only import");
    const names = ["SPEEDRUN_REACH", "SPEEDRUN_MOLD_PLAN", "isWaterSource", "EYE_STAND", "EYE_SNEAK", "effectiveEyeHeight", "lookAim", "speedrunFootSafe", "speedrunBfsReachable", "rayHitsTopFace", "pickVisibleWaterAim", "pickVisibleWaterAims", "withSafeSpeedrunMovements", "planSpeedrunSite", "waitCoolSpread", "waitWaterDrain", "coolStarterPadStep", "executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(), names.slice().sort(), "18 exports"); ok(names.length === 18, "18 exports count");
    const planLit = (s) => { const i = s.indexOf("const P = {"), j = s.indexOf("\n};", i); return s.slice(i, j + 3); }; eq(planLit(src), planLit(bsrc), "MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length, S.SPEEDRUN_MOLD_PLAN.interior.length, S.SPEEDRUN_MOLD_PLAN.mold.length, S.SPEEDRUN_MOLD_PLAN.lip.length, S.SPEEDRUN_MOLD_PLAN.phases.map((p) => p.water)], [10, 6, 17, 2, [[1, 4, -1], [2, 4, -1]]], "MOLD shape");
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN) && Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame), "MOLD_PLAN frozen");
    const slice = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); return i >= 0 && j > i ? s.slice(i, j) : ""; };
    eq(slice(src, "async function reachStand(", "async function useAt("), slice(bsrc, "async function reachStand(", "async function useAt("), "reachStand changed");
    eq(slice(src, "async function useAt(", "const _useAt = useAt;"), slice(bsrc, "async function useAt(", "const _useAt = useAt;"), "useAt changed");
    for (const msg of ["speedrun-cast: lava_bucket not confirmed after scoop", "speedrun-cast: all scoop stands refused", "speedrun-cast: no reachable scoop stand", "scoopRayHit", "scoopAimPoints", "scoopAimVisible", "const r = 0.28", "Date.now() + 45000", "for (let i = 0; i < 16; i += 1)", "new Vec3(ep.x, ep.y + EYE_STAND, ep.z)", "new Vec3(chosen.stand.x + 0.5, chosen.stand.y + EYE_STAND, chosen.stand.z + 0.5)", "if (!pairBanned(combo)) out.push(combo);", "if (pairBanned(combo)) continue;", "if (attempts >= 4) break;", "attempts += 1;", "const aim = scoopAimVisible(bot, realEye, combo.source); if (!aim) { banPair(combo); continue; }", "for (const t of timers) clearTimeout(t); timers.clear();", "if (sc.stalls >= 3) return await escalateSpeedrun(bot, st, sc, site, pool, ctx, runAction, say, res);", "await pause(ctx, 240)", "frame complete, interior dry, front lip removed", "PORTAL_LIT via speedrun-cast", "no dry lighting stance"]) ok(src.includes(msg), `anchor missing: ${msg}`);
    const anchor = ["const SPEEDRUN_REACH = 4.0", "Math.min(2, Number(budget.max ?? 2))", "rawSources < 14 || sources.length < 10", "bot._toolLock = hadLock", "pickVisibleWaterAim", "|| !pickVisibleWaterAim", "phase0SealCell", "out.truncated = head < queue.length;", "const pts =", "slice(0, 3)", "if (onUpd && offName)", "maxMs = 1200, stepMs = 120", "function bfsPath(bfs, targetKey) {", "function isTimeoutReason(r) {", "function botCellKey(bot) {", "const _useAt = useAt;", "if (dPath && dPath.length - 1 > 3 && gbFree)", 'reason: "speedrun-resume-descend"', "function isLavaHazardNow(bot) {", "function rayHitsRefFace(bot, eye, ref, target, aimPt, maxDist = SPEEDRUN_REACH, minY = -Infinity) {", "function hasRayMargin(bot, stand, ref, target, aimPt) {", 'if (lookErr) return { ok: false, reason: "look-failed", message: "speedrun-cast: look failed" };', "if (held === \"lava_bucket\") {", "const list = rRef && rTgt && rItem === \"lava_bucket\" ? out.filter((s) => s.margin === 1) : out;", "if (act.reason === \"speedrun-lava\") return act; if (act.reason === \"ray-blocked\") continue;", "if (near || siteNear) sc.poolKey = poolKey; else sc = null; } else sc = null;", "Math.abs(ib[0] - ia[0]) <= 2", "Date.now() + 90000", "if (!opts.bfsMap) for (const cap of [900, 1800]) { if (!map?.truncated || (best && best.scoopStands.length >= 4)) break; map = speedrunBfsReachable(bot, me, cap); best = run(map) || best; }", "function predictedWaterKeys(bot, site, ph) {", "const waterOpen = (b) => Boolean(b) && (dryPassable(b) || WATER_RE.test(bname(b)));", "if (wc.y >= site.oy + 1 && waterOpen(blockAt(bot, nx, wc.y, nz)))", "addDrop(wc.x, wc.y - 1, wc.z);", "for (const [dx, dz] of DIRS4) { const nx = wc.x + dx", "pKeys = predictedWaterKeys(bot, site, phase);", "const isBudgetReason = (r) => Boolean(r?.budget || r?.reason === \"goto-budget\" || r?.reason === \"no-goto\" || r?.reason === \"speedrun-budget\");", "const budgetStop = (r) => ({ ok: true, acted: false, done: false, fallback: false, nostall: true, reason: \"speedrun-budget\", message: r?.message || \"speedrun goto budget spent\" });", "if (res?.reason === \"speedrun-cast: all scoop stands refused\" && gbSpent) return budgetStop(null);", "if (res?.nostall || isBudgetReason(res)) return res.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(res);", "clearMoveControls(bot);", "async function clickUseItem(bot, pt, ctx)", "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }", "if (invWater >= 1 && i + 1 < picks.length) continue;", "recovered=false", "recovered=true", "const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, \"water_bucket\", face, ctx, runAction);", "if (missingFrame > 0 && live.length > 0 && bfs.size === 0 && (Number(sc.stalls) || 0) < 2) { const step = nearestSafeStepOff(bot, sc.banned || sc.standBans, live);", "const safeRoot = !bfs || bfs.size === 0 ? nearestSafeStepOff(bot, sc?.banned || sc?.standBans, null) : null, workBfs = safeRoot ? speedrunBfsReachable(bot, safeRoot, 420) : bfs;", "const curLocal = sc.cellIdx < phase.cells.length ? phase.cells[sc.cellIdx] : null, local = (sc.phaseIdx === 0 ? phase0SealCell(bot, site, phase) : null) || curLocal;", "sc.waypointModeUntil = 0; sc.waypointSteps = 0; sc.waypointHopCap = 3;"];
    for (const tok of anchor) ok(src.includes(tok), `m2b45..60 anchor missing: ${tok.slice(0, 80)}`);
    const dU0 = git("diff", "-U0", base, author, "--", cast).split("\n"), added = dU0.filter((l) => /^\+(?!\+)/.test(l)), removed = dU0.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [49, 15], "hunk +49/-15 audited");
    for (const tok of ["function scoopRayHit(bot, eye, aim, target) {", "if (!b || AIR_RE.test(n) || PASSABLE_RE.test(n)) return 0; if (FLUID_RE.test(n)) return fluidLevel(b) === 0 ? -1 : 0;", "if (t > SPEEDRUN_REACH + 1e-9) return false;", "> 1) { let res = 0;", "function scoopAimPoints(bot, source) {", "open = Boolean(dryPassable(blockAt(bot, x, y + 1, z)))", "new Vec3(cx, y + 0.888, cz)", "function scoopAimVisible(bot, eye, source) {", "const r = 0.28, offs = [[0, 0], [r, 0], [-r, 0], [0, r], [0, -r], [r, r], [r, -r], [-r, r], [-r, -r]]", "offs.every(([ox, oz]) => scoopRayHit(bot, new Vec3(eye.x + ox, eye.y, eye.z + oz), aim, source))", "if (seen(center)) return center;", "const pairKeyOf = (c) => `${c.stand.key}|${c.source.key}`", "Date.now() + 45000", "if (!pairBanned(combo)) out.push(combo);", "if (pairBanned(combo)) continue;", "attempts >= 4", "for (let i = 0; i < 16; i += 1)", "new Vec3(ep.x, ep.y + EYE_STAND, ep.z)", "const aim = scoopAimVisible(bot, realEye, combo.source); if (!aim) { banPair(combo); continue; }", "if (confirmed) { say?.(", "if (notConfirmed) return { acted: false, message: \"speedrun-cast: lava_bucket not confirmed after scoop\" };"]) ok(added.join("\n").includes(tok), `added missing ${tok.slice(0, 80)}`);
    for (const tok of ["triedStands = new Set();", "out.push({ stand: { x, y, z, key }, source: s, d, cur:", "let combos = collect(bfs), wideBfs = bfs, chosen = null;", "const act = await clickUseItem(bot, cellVec(chosen.source), ctx);", "for (let i = 0; i < 8; i += 1)", "return { acted: false, message: \"speedrun-cast: lava_bucket not confirmed after scoop\" };"]) ok(removed.join("\n").includes(tok), `removed missing ${tok.slice(0, 80)}`);
    for (const bad of ["4.2", "sneak = true", "waitForTicks", "105,62,187", "104,61,187", "103,61,187", "102,61,188", "109,61,189", "108,65,190", "107,65,190", "105,65,191", "104,65,190", "13,23", "14,23"]) ok(!added.join("\n").includes(bad), `forbidden ${bad}`);
    assert.doesNotMatch(added.join("\n"), /\b\d+\s*,\s*\d+\s*,\s*\d+\b/);
    for (const f of ["agent/src/stages/overworld/portal.js", "agent/src/clear-run.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/overworld/lava-mold.js", "agent/src/stages/overworld/shoreline.js", "agent/src/combat-reflex.js", econ, "agent/src/planner/goal-planner.js", "agent/src/stepctl.js", "agent/src/fire-utils.js", "agent/test/"]) eq(git("diff", base, author, "--", f), "", `untouched ${f}`);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => `agent/src/${nm}.js`);
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
  });
  await check("(b) ledger invariants (gotoBudget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only", async () => {
    ok(ledger.length >= 10, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.gotos <= 2, e.wet, e.iron, e.sneak, e.bal, e.listen], [true, true, true, 0, [0, 0], 0, true, 0], e.label);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`); assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/); assert.doesNotMatch(self, /git\("diff",\s*"4dda91b"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base") || m[0].includes("from") || m[0].includes("author"), `unpinned diff: ${m[0]}`);
  });
});
