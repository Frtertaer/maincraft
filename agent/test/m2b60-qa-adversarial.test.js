// m2b60-qa independent adversarial suite for pinned author range 56a9818..acb3bfd (TEMP_SAME_FAMILY_QA)
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v = (x, y, z) => new Vec3(x, y, z), eq = assert.deepEqual, ok = (b, m) => assert.ok(b, m), kk = (x, y, z) => `${x},${y},${z}`;
const settle = async (n = 6) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], onWarn = (w) => { if (w?.name === "MaxListenersExceededWarning") warnings.push(w.message); }; let warnAttached = false;
before(() => { if (process.listenerCount("warning") < process.getMaxListeners()) { process.on("warning", onWarn); warnAttached = true; } });
after(() => { if (warnAttached) process.off("warning", onWarn); eq(warnings, []); });
const ledger = [];
function suite(name, run) { test(name, async () => { const fails = [], check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } }; await run(check); await settle(); if (fails.length) assert.fail(fails.join("\n")); }); }

const DIR = new URL("../src/stages/overworld/", import.meta.url);
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`anchor missing: ${a.slice(0, 70)}`); return s.replace(a, b); };
const EXPORTS = "\nexport { runLavaMold, seekLavaStep };";
const GET = { P: new URL("portal.js?m2b60qa", DIR), NP1: new URL("portal.js?m2b60qa-np1", DIR), NP2: new URL("portal.js?m2b60qa-np2", DIR), NP3: new URL("portal.js?m2b60qa-np3", DIR), NP4: new URL("portal.js?m2b60qa-np4", DIR) };
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id === GET.P.href) return { ...mod, source: String(mod.source) + EXPORTS };
  if (id === GET.NP1.href) return { ...mod, source: rep(String(mod.source), "if (!active && !activeSpeedrunCast(ctx.state) && needsSurfaceAscent(bot, me)) {", "if (!active && needsSurfaceAscent(bot, me)) {") + EXPORTS };
  if (id === GET.NP2.href) return { ...mod, source: rep(String(mod.source), "if (!activeSpeedrunCast(state) && needsSurfaceAscent(bot, me)) {", "if (needsSurfaceAscent(bot, me)) {") + EXPORTS };
  if (id === GET.NP3.href) return { ...mod, source: rep(String(mod.source), "    if (bp.fails >= 4) { state._portalAscentDryBypassExhaustedKey = key; delete state._portalAscentDryBypass; }\n    else { bp.active = true; }", "    bp.active = true;") + EXPORTS };
  if (id === GET.NP4.href) {
    let s = rep(String(mod.source), "  if (state._portalAscentDryBypassExhaustedKey === key) return { moved: false, message: \"ascent dry bypass exhausted on this cell — resuming stair plan\" };\n", "");
    s = rep(s, "if (dryStart && ascentWaterRoofAhead(read, fx, fy, fz) && ctx.state._portalAscentDryBypassExhaustedKey !== exhaustKey) {", "if (dryStart && ascentWaterRoofAhead(read, fx, fy, fz)) {");
    return { ...mod, source: s + EXPORTS };
  }
  return mod;
} });
let P, NP1, NP2, NP3, NP4;
try { P = await import(GET.P.href); NP1 = await import(GET.NP1.href); NP2 = await import(GET.NP2.href); NP3 = await import(GET.NP3.href); NP4 = await import(GET.NP4.href); } finally { hook.deregister(); }

const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const B = (name, o = {}) => ({ name, boundingBox: FLUID_RE.test(name) ? "empty" : (o.solid === false ? "empty" : "block"), skyLight: o.sky ?? 0, waterlogged: !!o.wl, position: { x: 0, y: 0, z: 0 }, getProperties: () => ({ level: 0, waterlogged: !!o.wl }) });
const AIR = B("air", { solid: false }), STONE = B("stone"), OBS = B("obsidian"), DIRT = B("dirt"), GRASS = B("grass_block"), WATER = B("water", { solid: false });

function makeSim({ start = [0.5, 60, 0.5], trail = null } = {}) {
  const blocks = new Map(), put = (x, y, z, b) => blocks.set(kk(x, y, z), b), at = (x, y, z) => blocks.get(kk(x, y, z)) || AIR;
  const items = [{ name: "stone_pickaxe", count: 1, maxDurability: 131, durabilityUsed: 0, used: 0, slot: 9 }, { name: "iron_pickaxe", count: 1, maxDurability: 250, durabilityUsed: 0, used: 0, slot: 10 }];
  const state = { memory: trail ? { ironTunnel: { trail } } : {}, _portalAscentDir: 0 };
  const bot = { registry: { blocksByName: {}, itemsByName: {} }, entities: {}, players: {}, health: 20, food: 20, time: { timeOfDay: 6000 }, game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    entity: { position: v(...start), velocity: v(0, 0, 0), height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isInWater: false, waterDepth: 0 },
    inventory: { items: () => items, slots: [] }, heldItem: items[0],
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return Object.assign(Object.create(at(x, y, z)), { position: v(x, y, z) }); },
    findBlocks: () => [], findBlock: () => null, lookAt: async () => {}, look: async () => {}, setControlState() {}, clearControlStates() {}, placeBlock: async () => false,
    pathfinder: { movements: { canDig: true }, setGoal() {}, goal: null }, equip: async (it) => { bot.heldItem = it; return true; } };
  const budget = { count: 0, used: 0, max: 2 }, gotos = [], wet = [], acts = [], digs = [], logs = [];
  const ctx = { state, mcData: { itemsByName: {}, blocksByName: {} }, gotoBudget: budget, log: (s) => logs.push(String(s)),
    executeAction: async (_b, a) => {
      acts.push(a.type);
      if (a.type === "equip") { const it = items.find((i) => i.name === a.item); if (!it) return { ok: false, message: `no ${a.item}` }; bot.heldItem = it; return { ok: true, message: "equipped" }; }
      if (a.type === "dig" || a.type === "mine") {
        const b = at(a.x, a.y, a.z);
        if (FLUID_RE.test(b.name) || b.waterlogged) return { ok: false, message: "wet dig refused" };
        if (b.name === "obsidian") return { ok: false, message: "hard block refused" };
        if (b.name === "air") return { ok: true, message: "already open" };
        if (bot.heldItem) { bot.heldItem.used = (Number(bot.heldItem.used) || 0) + 1; bot.heldItem.durabilityUsed = (Number(bot.heldItem.durabilityUsed) || 0) + 1; }
        put(a.x, a.y, a.z, AIR); digs.push([a.x, a.y, a.z]);
        return { ok: true, message: "dug" };
      }
      if (a.type === "goto") {
        const tx = Math.floor(a.x), ty = Math.floor(a.y), tz = Math.floor(a.z), foot = at(tx, ty, tz), head = at(tx, ty + 1, tz), floor = at(tx, ty - 1, tz);
        for (const c of [foot, head, floor]) if (FLUID_RE.test(c.name) || c.waterlogged) { wet.push(kk(tx, ty, tz)); return { ok: false, message: "wet goto refused" }; }
        if (foot.boundingBox === "block" || head.boundingBox === "block" || floor.boundingBox !== "block") return { ok: false, message: "goto body/floor blocked" };
        gotos.push([tx, ty, tz]); bot.entity.position = v(a.x, a.y, a.z);
        return { ok: true, message: "arrived" };
      }
      return { ok: false, message: `refused ${a.type}` };
    } };
  return { bot, state, ctx, budget, put, at, items, gotos, wet, acts, digs, logs, iron: () => [items[1].used, items[1].durabilityUsed] };
}
async function beat(label, s, fn) {
  const b0 = { g: s.gotos.length, w: s.wet.length, l: s.logs.length };
  s.budget.count = 0; s.budget.used = 0;
  const res = await fn();
  const e = { label, max: s.budget.max, count: s.budget.count, gotos: s.gotos.length - b0.g, wet: s.wet.length - b0.w, iron: s.iron(), logs: s.logs.slice(b0.l) };
  ledger.push(e);
  eq([e.max <= 2, e.count <= 2, e.gotos <= 2, e.wet, e.iron], [true, true, true, 0, [0, 0]], `invariants ${label}`);
  return { res, ...e };
}

const SITE = { ox: 0, oy: 30, oz: 0, ux: 1, uz: 0, wx: 0, wz: 1, key: "qa-m2b60-site", lakeY: 29, needed: 10, blockedKeys: new Set() };
const mkCast = () => ({ site: SITE, poolKey: "qa-m2b60-site", sources: [] });
function gateScene({ cast, bypass = false }) {
  const s = makeSim({ start: [0.5, 30, 0.5], trail: [{ x: 1, y: 30, z: 0 }, { x: 0, y: 30, z: 0 }] });
  for (let x = -1; x <= 2; x += 1) for (let z = -1; z <= 1; z += 1) { s.put(x, 32, z, (x + z) % 2 ? GRASS : DIRT); s.put(x, 29, z, STONE); }
  s.state._speedrunCast = cast;
  if (bypass) s.state._portalAscentDryBypass = { active: true, dir: 0, bans: {}, key: "0,30,0" };
  return s;
}
async function runGate(mod, which, opts, label) {
  const s = gateScene(opts);
  ok(!mod.skyExit(s.bot, s.bot.entity.position) && mod.needsSurfaceAscent(s.bot, s.bot.entity.position), `${label}: shaft must need surface ascent`);
  const r = await beat(label, s, () => which === "lava"
    ? mod.runLavaMold(s.bot, s.ctx, null, { active: false, gotoBudget: s.budget })
    : mod.seekLavaStep(s.bot, s.ctx, { gotoBudget: s.budget }));
  return { ...r, s };
}
async function assertGateActive(mod, which, opts, label) {
  const t = await runGate(mod, which, opts, label);
  ok(!["surface-for-lava-cast", "surface-ascent-blocked"].includes(t.res?.reason), `${label}: ${which} must not return surface ascent gate (got ${t.res?.reason})`);
  ok(t.s.state._portalAscentMemory === undefined, `${label}: ${which} must not call ascendToSurface`);
  eq([t.count, t.gotos, t.wet, t.iron], [0, 0, 0, [0, 0]], `${label}: ${which} 0 ascent gotos/wet/iron`);
  if (opts.bypass) eq(t.s.state._portalAscentDryBypass?.active, true, `${label}: leftover dry bypass kept in state`);
  if (which === "lava") ok(t.logs.some((l) => /\[speedrun\]/.test(l)), `${label}: runLavaMold must delegate into speedrun-cast`);
}
async function assertGateAdmissible(mod, which, opts, label) {
  const t = await runGate(mod, which, opts, label);
  eq([t.res?.reason, t.res?.status], ["surface-for-lava-cast", "acted"], `${label}: ${which} must honestly run surface ascent`);
  ok(t.s.state._portalAscentMemory !== undefined, `${label}: ${which} must enter ascendToSurface`);
  eq([t.wet, t.iron], [0, [0, 0]], `${label}: ${which} hygiene`);
}

suite("[QA-1] activeSpeedrunCast guard at runLavaMold:3763 and seekLavaStep:7239", async (check) => {
  await check("(a) active valid _speedrunCast under dirt/grass ceiling (with/without leftover dry bypass): 0 ascent, delegates to speedrun-cast", async () => {
    for (const bypass of [true, false]) {
      await assertGateActive(P, "lava", { cast: mkCast(), bypass }, `QA-1a lava bypass=${bypass}`);
      await assertGateActive(P, "seek", { cast: mkCast(), bypass }, `QA-1a seek bypass=${bypass}`);
    }
  });
  await check("(b) shaft y=30 under dirt/grass roof with cast null and cast {site:null}: both gates run surface-for-lava-cast", async () => {
    for (const [tag, cast] of [["null", null], ["siteNull", { site: null }]]) {
      await assertGateAdmissible(P, "lava", { cast, bypass: false }, `QA-1b lava ${tag}`);
      await assertGateAdmissible(P, "seek", { cast, bypass: false }, `QA-1b seek ${tag}`);
    }
  });
});

function dryScene() {
  const s = makeSim({ start: [0.5, 60, 0.5] });
  for (const x of [0, 4]) { s.put(x, 59, 0, OBS); s.put(x, 64, 0, WATER); }
  return s;
}
async function dryTick(mod, s, label, maxSteps = 8) {
  const r = await beat(label, s, () => mod.ascendToSurface(s.bot, s.ctx, maxSteps, { gotoBudget: s.budget }));
  const bp = s.state._portalAscentDryBypass;
  return { ...r, msg: String(r.res?.message || ""), blockedBy: r.res?.blockedBy,
    bp: bp ? { active: bp.active, fails: bp.fails, failKey: bp.failKey, dir: bp.dir, key: bp.key, down: bp.down } : bp,
    exK: s.state._portalAscentDryBypassExhaustedKey, dir: s.state._portalAscentDir, pos: [s.bot.entity.position.x, s.bot.entity.position.y, s.bot.entity.position.z] };
}
async function dryTicks(mod, n = 8, opts = {}) {
  const s = opts.s || dryScene(), out = [];
  for (let t = 1; t <= n; t += 1) out.push(await dryTick(mod, s, `${opts.tag || "dry"} t${t}`, opts.maxSteps ?? 8));
  return { s, out };
}
const cellKeyOf = (pos) => kk(Math.floor(pos[0]), Math.floor(pos[1]), Math.floor(pos[2]));
function assertDryThreshold(out, label) {
  const key = cellKeyOf(out[0].pos);
  eq(out.length, 8, `${label}: 8 ticks`);
  for (let i = 0; i < 3; i += 1) {
    const b = out[i].bp;
    ok(b && b.active === true && b.fails === i + 1 && b.failKey === key && b.key === key && b.dir === i + 1, `${label}: tick${i + 1} must keep active/fails=${i + 1}/rotating dir=${i + 1} (got ${JSON.stringify(b)})`);
    ok(/^dry bypass blocked: step-down refused/.test(out[i].msg), `${label}: tick${i + 1} must refuse step-down (got ${out[i].msg})`);
  }
  eq([out[3].bp, out[3].exK, out[3].dir], [undefined, key, 0], `${label}: tick4 must exhaust/remove bypass and record exhaustedKey (bp=${JSON.stringify(out[3].bp)} exK=${out[3].exK})`);
  ok(/^dry bypass blocked: step-down refused/.test(out[3].msg), `${label}: tick4 must be the 4th refuse (got ${out[3].msg})`);
  for (let i = 4; i < 8; i += 1) {
    ok(out[i].bp === undefined, `${label}: tick${i + 1} must stay exhausted (not re-armed through :3319/:3616): bp=${JSON.stringify(out[i].bp)}`);
    ok(out[i].exK === key, `${label}: tick${i + 1} exhaustedKey must remain on cell (${out[i].exK})`);
    ok(/ascent dry bypass exhausted/.test(out[i].msg), `${label}: tick${i + 1} must hit :2362 early return (msg=${out[i].msg})`);
    ok(!/^dry bypass blocked/.test(out[i].msg), `${label}: tick${i + 1} must not re-enter dry bypass (msg=${out[i].msg})`);
    eq([out[i].pos, out[i].count, out[i].gotos], [out[0].pos, 0, 0], `${label}: tick${i + 1} must stay on cell with 0 gotos/budget`);
  }
}

suite("[QA-2] ascentDryBypass 4-refusal threshold and anti-4-tick loop", async (check) => {
  await check("(a) 1..3 refusals keep active/fails/rotating dir; 4th exhausts cell; ticks 5..8 resume stair plan with 0 re-arm", async () => {
    const { s, out } = await dryTicks(P, 8, { tag: "QA-2" });
    eq(s.state._speedrunCast, undefined, "QA-2 runs without _speedrunCast");
    assertDryThreshold(out, "QA-2");
  });
});

suite("[QA-3] reset on cell change, return and successful step-down (:2363 :2384 :3316)", async (check) => {
  await check("(a) exhaust A -> move to B clears exhaustedKey, dry bypass available fails=1; return A available fails=1", async () => {
    const s = dryScene();
    for (let t = 1; t <= 4; t += 1) await dryTick(P, s, `QA-3a A t${t}`);
    eq([s.state._portalAscentDryBypass, s.state._portalAscentDryBypassExhaustedKey], [undefined, "0,60,0"], "A must be exhausted");
    s.bot.entity.position = v(4.5, 60, 0.5);
    const b1 = await dryTick(P, s, "QA-3a B1");
    eq([s.state._portalAscentDryBypassExhaustedKey, b1.bp?.active, b1.bp?.fails, b1.bp?.key, b1.bp?.failKey], [undefined, true, 1, "4,60,0", "4,60,0"], `B must clear exhaustedKey and start fails=1: ${JSON.stringify(b1)}`);
    ok(/^dry bypass blocked: step-down refused/.test(b1.msg), `B must attempt dry bypass: ${b1.msg}`);
    s.bot.entity.position = v(0.5, 60, 0.5);
    const a1 = await dryTick(P, s, "QA-3a backA1");
    eq([s.state._portalAscentDryBypassExhaustedKey, a1.bp?.active, a1.bp?.fails, a1.bp?.key, a1.bp?.failKey], [undefined, true, 1, "0,60,0", "0,60,0"], `return to A must be available fails=1: ${JSON.stringify(a1)}`);
    ok(/^dry bypass blocked: step-down refused/.test(a1.msg), `A must attempt dry bypass again: ${a1.msg}`);
  });
  await check("(b) 2 refusals on A then shift to B: fails resets to 1 (not 3) via :2363", async () => {
    const s = dryScene();
    const a1 = await dryTick(P, s, "QA-3b A1"), a2 = await dryTick(P, s, "QA-3b A2");
    eq([a1.bp?.fails, a2.bp?.fails, a2.bp?.key], [1, 2, "0,60,0"], "A fails must reach 2");
    s.bot.entity.position = v(4.5, 60, 0.5);
    const b1 = await dryTick(P, s, "QA-3b B1");
    eq([b1.bp?.active, b1.bp?.fails, b1.bp?.key, b1.bp?.failKey, b1.bp?.dir], [true, 1, "4,60,0", "4,60,0", 3], `B refusal must reset fails to 1: ${JSON.stringify(b1)}`);
  });
  await check("(c) successful step-down resets fails=0/failKey, next single refusal is fails=1 (not 3/4)", async () => {
    const s = dryScene();
    await dryTick(P, s, "QA-3c A1");
    const a2 = await dryTick(P, s, "QA-3c A2");
    eq(a2.bp?.fails, 2, "A fails must reach 2");
    s.put(0, 59, 0, STONE); s.put(0, 58, 0, STONE);
    const down = await dryTick(P, s, "QA-3c down", 1);
    eq([down.pos[1], down.bp?.active, down.bp?.fails, down.bp?.failKey, down.bp?.key, down.bp?.down, down.count, down.gotos], [59, true, 0, "0,59,0", "0,59,0", 1, 1, 1], `step-down must reset fails=0: ${JSON.stringify(down)}`);
    ok(/step-down|escaped 1m/.test(down.msg), `step-down outcome: ${down.msg}`);
    s.put(0, 58, 0, OBS);
    const ref = await dryTick(P, s, "QA-3c ref1", 1);
    eq([ref.bp?.active, ref.bp?.fails, ref.bp?.key, ref.bp?.failKey], [true, 1, "0,59,0", "0,59,0"], `single refusal after step-down must be fails=1: ${JSON.stringify(ref)}`);
    ok(/^dry bypass blocked: step-down refused \(banned\)/.test(ref.msg), `refusal reason: ${ref.msg}`);
  });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key branches", async (check) => {
  await check("(a1) removing :3763 !activeSpeedrunCast on runLavaMold breaks QA-1a", async () => {
    await assertGateActive(P, "lava", { cast: mkCast(), bypass: true }, "QA-4a baseline lava");
    let msg = ""; try { await assertGateActive(NP1, "lava", { cast: mkCast(), bypass: true }, "QA-4a NP1 lava"); } catch (e) { msg = String(e.message); }
    ok(/surface/i.test(msg), `NP1 mutant must fail QA-1a baseline; got: ${msg}`);
  });
  await check("(a2) removing :7239 !activeSpeedrunCast on seekLavaStep breaks QA-1a", async () => {
    await assertGateActive(P, "seek", { cast: mkCast(), bypass: true }, "QA-4a baseline seek");
    let msg = ""; try { await assertGateActive(NP2, "seek", { cast: mkCast(), bypass: true }, "QA-4a NP2 seek"); } catch (e) { msg = String(e.message); }
    ok(/surface|ascend/i.test(msg), `NP2 mutant must fail QA-1a baseline; got: ${msg}`);
  });
  await check("(b) disabling bp.fails>=4 threshold/delete in refuse() breaks QA-2", async () => {
    assertDryThreshold((await dryTicks(P, 8, { tag: "QA-4b base" })).out, "QA-4b baseline");
    let msg = "", mut = null;
    try { mut = await dryTicks(NP3, 8, { tag: "QA-4b NP3" }); assertDryThreshold(mut.out, "QA-4b NP3"); } catch (e) { msg = String(e.message); }
    ok(/tick4/.test(msg), `NP3 mutant must fail QA-2 at tick4; got: ${msg}`);
    ok(mut && mut.out[3].bp?.active === true && mut.out[3].bp?.fails === 4, "NP3 tick4 keeps bypass active with fails=4 (no exhaustion)");
  });
  await check("(c) disabling exhausted-key guards at :3319 and :2362 breaks QA-2 ticks 5..8", async () => {
    assertDryThreshold((await dryTicks(P, 8, { tag: "QA-4c base" })).out, "QA-4c baseline");
    let msg = "", mut = null;
    try { mut = await dryTicks(NP4, 8, { tag: "QA-4c NP4" }); assertDryThreshold(mut.out, "QA-4c NP4"); } catch (e) { msg = String(e.message); }
    ok(/tick5/.test(msg), `NP4 mutant must fail QA-2 at tick5 re-arm; got: ${msg}`);
    ok(mut && mut.out[4].bp?.active === true && mut.out[4].bp?.fails === 1, "NP4 tick5 re-arms dry bypass (4-tick loop)");
  });
});

suite("[QA-5] immutable git audit 56a9818..acb3bfd, protected fns, hygiene and invariants", async (check) => {
  const repo = new URL("../../", import.meta.url), git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }), base = "56a9818", author = "acb3bfd";
  const src = "agent/src/", portal = src + "stages/overworld/portal.js", econ = src + "stages/nether/economy-turbo.js";
  const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
  await check("(a) pinned 1 file +17/-6 (net +11<=20), 10 protected portal fns byte-identical, 0 diff untouched/frozen/economy 350/350, no coord literals added", () => {
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    eq(git("diff", "--numstat", base, author, "--", src).trim().split("\n").map((l) => l.split("\t")), [["17", "6", portal]], "only portal.js +17/-6");
    ok(17 - 6 === 11 && 17 - 6 <= 20, "net +11 <= +20");
    const fnSlice = (s, nm) => { const ls = s.split("\n"); const i = ls.findIndex((l) => new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${nm}\\b`).test(l)); assert.ok(i >= 0, `fn ${nm}`); let j = i + 1; while (j < ls.length && ls[j] !== "}") j += 1; const out = ls.slice(i, j + 1).join("\n"); assert.ok(ls[j] === "}" && out.length > 40, `unbalanced ${nm}`); return out; };
    const pBase = git("show", `${base}:${portal}`), pAuth = git("show", `${author}:${portal}`);
    for (const nm of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements", "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"]) eq(fnSlice(pAuth, nm), fnSlice(pBase, nm), `protected portal fn changed: ${nm}`);
    eq(git("diff", base, author, "--", "agent/test/"), "", "agent/test/ untouched in author range");
    for (const f of [src + "stages/overworld/speedrun-cast.js", src + "clear-run.js", src + "stages/nether/equipment.js", src + "stages/nether/expedition.js", src + "stages/overworld/lava-mold.js", src + "stages/overworld/shoreline.js", src + "combat-reflex.js", econ, src + "planner/goal-planner.js", src + "stepctl.js", src + "fire-utils.js"]) eq(git("diff", base, author, "--", f), "", f);
    eq([lines(git("show", `${base}:${econ}`)), lines(git("show", `${author}:${econ}`))], [350, 350], "economy-turbo 350/350");
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((nm) => src + nm + ".js");
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", `frozen ${from}`);
    const d = git("diff", "-U0", base, author, "--", src).split("\n");
    const added = d.filter((l) => /^\+(?!\+)/.test(l)), removed = d.filter((l) => /^-(?!-)/.test(l));
    eq([added.length, removed.length], [17, 6], "17 added / 6 removed lines audited");
    const addTxt = added.join("\n"), remTxt = removed.join("\n");
    for (const tok of ["!activeSpeedrunCast(ctx.state)", "!activeSpeedrunCast(state)", "_portalAscentDryBypassExhaustedKey === key", "bp.fails >= 4", "delete state._portalAscentDryBypass", "delete ctx.state._portalAscentDryBypassExhaustedKey", "bp.failKey = bp.key", "bp.failKey = key", "const exhaustKey = ascentVisitedKey(fx, fy, fz);"]) ok(addTxt.includes(tok), `added missing ${tok}`);
    for (const tok of ["if (!active && needsSurfaceAscent(bot, me)) {", "if (needsSurfaceAscent(bot, me)) {", "if (dryStart && ascentWaterRoofAhead(read, fx, fy, fz)) {", "const refuse = (why, blocked) => { bp.active = true;", "const bp = state._portalAscentDryBypass = state._portalAscentDryBypass", "bp.active = true; bp.down = downs + 1;"]) ok(remTxt.includes(tok), `removed missing ${tok}`);
    for (const bad of ["103,63,187", "103,62,186", "106,62,187", "109,61,189", "107,65,189", "101,61,184"]) ok(!addTxt.includes(bad), `seed coord ${bad}`);
    assert.doesNotMatch(addTxt, /\b\d+\s*,\s*\d+\s*,\s*\d+\b/);
    assert.doesNotMatch(addTxt, /\b(?:103|104|105|106|107|108|109|110),6[0-5],18[4-9]\b/);
  });
  await check("(b) ledger invariants (gotoBudget<=2, 0 wet, iron used/damage 0), 0 warnings, <=520 lines, clean EOF, no timers, pinned range only", async () => {
    ok(ledger.length >= 20, `ledger ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.gotos <= 2, e.wet, e.iron], [true, true, true, 0, [0, 0]], e.label);
    await settle(); eq(warnings, []);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = lines(self);
    assert.ok(n <= 520, `wc ${n} <= 520`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n/);
    assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.doesNotMatch(self, /git\([^)]*"HEAD"/);
    assert.doesNotMatch(self, /git\("diff",\s*"acb3bfd"\s*[,)]/);
    for (const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(/base|from|author/.test(m[0]), `unpinned diff: ${m[0]}`);
  });
});
