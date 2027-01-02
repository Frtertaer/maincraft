// m2s33-qa independent adversarial suite for pinned range 4c95835..710f023 (TEMP_SAME_FAMILY_QA)
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Vec3 } from "vec3";
import { directCarveStep } from "../src/stages/nether/direct-carve.js";
import { findFarStepTarget, farPiglinFailCount } from "../src/stages/nether/piglin-homing.js";
import { barterStep } from "../src/stages/nether/barter.js";
import { scoutStep } from "../src/stages/nether/travel.js";

const NOW = 1_900_000_000_000;
const TEST_FILE = fileURLToPath(import.meta.url);
const AGENT_DIR = path.resolve(path.dirname(TEST_FILE), "..");
const REPO_DIR = path.resolve(AGENT_DIR, "..");
const NETHER_DIR = path.join(AGENT_DIR, "src/stages/nether");
const netherUrl = (f) => pathToFileURL(path.join(NETHER_DIR, f));

function watchWarnings() {
  const seen = [];
  const onWarn = (w) => seen.push(w);
  process.on("warning", onWarn);
  after(() => {
    process.removeListener("warning", onWarn);
    assert.equal(seen.length, 0, `unexpected process warnings: ${seen.map((w) => w.message).join("; ")}`);
  });
}
async function at(now, fn) {
  const real = Date.now;
  Date.now = () => now;
  try { return await fn(); } finally { Date.now = real; }
}
const SOLID_RE = /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|water|flowing_water|nether_portal)$/;
const BLOCK = (name, x, y, z, biome = "nether_wastes") => ({ name, boundingBox: SOLID_RE.test(name) ? "empty" : "block", biome, position: new Vec3(x, y, z) });
const tileOf = (map, def = "air") => (x, y, z) => { const k = `${x},${y},${z}`; return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : def; };
function fill(map, x0, x1, y0, y1, z0, z1, name) { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) map[`${x},${y},${z}`] = name; return map; }

function makeBot(tile, pos, opts = {}) {
  const bot = new EventEmitter();
  const biome = opts.biome || "nether_wastes";
  const items = opts.items || [{ name: "stone_pickaxe", count: 1, durabilityUsed: 0, maxDurability: 131, type: 1 }, { name: "gold_ingot", count: 1, type: 1 }];
  const mined = new Set();
  bot.entity = { position: new Vec3(pos.x, pos.y, pos.z), yaw: 0, pitch: 0 };
  bot.health = opts.health ?? 20;
  bot.inventory = { items: () => items, slots: items };
  bot.heldItem = opts.heldItem || items[0];
  bot.entities = opts.entities || {};
  bot.game = { dimension: "the_nether" };
  bot.registry = { blocksByName: {}, biomes: {} };
  bot.pathfinder = { movements: { canDig: opts.canDig ?? true } };
  bot.world = { getColumnAt: () => ({ getBiome: () => biome }) };
  bot.findBlocks = () => []; bot.findBlock = () => null;
  bot.digCalls = 0; bot.digNames = []; bot.digPos = []; bot.equipCalls = []; bot.lookAtCalls = 0; bot.forwardCalls = 0; bot._step = null;
  bot.blockAt = (p) => {
    if (opts.onBlockAt) opts.onBlockAt(p);
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
    const v = mined.has(`${x},${y},${z}`) ? "air" : tile(x, y, z);
    if (v === null) return null;
    return BLOCK(v === undefined ? "air" : v, x, y, z, biome);
  };
  bot.dig = async (blk) => {
    bot.digCalls += 1; bot.digNames.push(blk.name);
    const p3 = [Math.floor(blk.position.x), Math.floor(blk.position.y), Math.floor(blk.position.z)];
    bot.digPos.push(p3);
    if (opts.digThrow) throw new Error("dig failed");
    mined.add(p3.join(","));
    return true;
  };
  bot.equip = async (it) => { bot.equipCalls.push(it?.name); if (it) bot.heldItem = it; };
  bot.lookAt = async (v) => {
    bot.lookAtCalls += 1;
    if (!opts.noStepHook) bot._step = { x: Math.floor(v.x) + 0.5, y: Math.floor(v.y - 1.62), z: Math.floor(v.z) + 0.5 };
  };
  bot.setControlState = (kind, on) => {
    if (kind === "forward" && on === true) { bot.forwardCalls += 1; if (bot._step) bot.entity.position = new Vec3(bot._step.x, bot._step.y, bot._step.z); }
  };
  bot.clearControlStates = () => {};
  return bot;
}
const netherSnap = () => ({ dimension: { game: { dimension: "the_nether" } }, armor: { hasGoldHelmet: true, points: 15, shieldOffhand: true }, inventory: { exact: { gold_ingot: 1, ender_pearl: 0 }, foodPoints: 20 }, fireResistance: null });
function makeCtx(state, exec) {
  return {
    state, snapshot: netherSnap(), gotoBudget: { count: 0, max: 2 }, log: () => {}, mcData: {}, token: "tok",
    control: { generation: 1, exec: async (_t, fn) => await fn() }, executeAction: exec,
  };
}

function goldBox(name) {
  const w = {};
  fill(w, -4, 4, 47, 47, -4, 4, "basalt");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const y of [48, 49]) w[`${dx},${y},${dz}`] = name;
  return tileOf(w);
}
const livePig = (x, name = "piglin") => ({ id: 1, name, position: new Vec3(x, 48, 0.5), isValid: true, health: 16 });
async function goldGuard(dc, name, ent, mode = "piglin", withTarget = false) {
  const bot = makeBot(goldBox(name), { x: 0.5, y: 48, z: 0.5 }, { entities: ent ? { 1: ent } : {} });
  const res = await dc(bot, {}, {}, { mode, ...(withTarget ? { target: { x: 1, y: 48, z: 0 } } : {}), me: { x: 0.5, y: 48, z: 0.5 }, now: NOW, log: () => {} });
  return { res, gold: bot.digNames.filter((n) => n === "nether_gold_ore" || n === "gilded_blackstone").length, digs: bot.digCalls, bot };
}

function shelfTile(shelves, extra = {}) {
  const w = { ...extra };
  for (const [x, z] of shelves) { w[`${x},39,${z}`] = "basalt"; w[`${x},38,${z}`] = "basalt"; }
  return tileOf(w);
}
async function runLedge(barterMod, fail = false) {
  const pig = { id: 1, name: "piglin", position: new Vec3(20.5, 40, 0.5), isValid: true, health: 16 };
  const bot = makeBot(shelfTile([[14, 0]]), { x: 0.5, y: 42, z: 0.5 }, { entities: { 1: pig }, canDig: true });
  const state = { _plannerPiglinScout: { slot: 0, ring: 0 } };
  const gotos = [], during = [];
  const ctx = makeCtx(state, async (b, a) => {
    if (a.type !== "goto") return { ok: false, message: "no route" };
    gotos.push({ x: a.x, y: a.y, z: a.z, range: a.range, timeoutMs: a.timeoutMs, allowWet: a.allowWet });
    during.push(b.pathfinder.movements.canDig);
    if (gotos.length === 1) { b.entity.position = new Vec3(10.5, 42, 0.5); return { ok: false, message: "pathfinder timeout" }; }
    if (fail) return { ok: false, message: "no path" };
    b.entity.position = new Vec3(14.5, 40, 0.5);
    return { ok: true };
  });
  const res = await at(NOW, () => barterMod.barterStep(bot, ctx));
  return { res, course: state._plannerPiglinScout, pig, bot, gotos, during };
}
async function run2a(backward) {
  const pig = { id: 1, name: "piglin", position: new Vec3(10.5, 40, 0.5), isValid: true, health: 16 };
  let moved = false;
  const bot = makeBot(shelfTile([[6, 0], [1, 0]]), { x: 0.5, y: 42, z: 20.5 }, {
    entities: { 1: pig }, canDig: true,
    onBlockAt: () => { if (!moved) { moved = true; bot.entity.position = new Vec3(0.5, 42, 0.5); } },
  });
  const state = { _plannerPiglinScout: { slot: 0, ring: 0 } };
  const gotos = [];
  const ctx = makeCtx(state, async (b, a) => {
    if (a.type !== "goto") return { ok: false, message: "no route" };
    gotos.push({ x: a.x, y: a.y, z: a.z, range: a.range, timeoutMs: a.timeoutMs });
    if (gotos.length === 1) { b.entity.position = backward ? new Vec3(4.5, 42, 0.5) : new Vec3(-1.5, 42, 0.5); return { ok: false, message: "pathfinder timeout" }; }
    if (gotos.length === 2) { b.entity.position = backward ? new Vec3(3.5, 42, 0.5) : new Vec3(0.0, 42, 0.5); return { ok: true }; }
    return { ok: false, message: "extra goto" };
  });
  const res = await at(NOW, () => barterStep(bot, ctx));
  return { res, course: state._plannerPiglinScout, pig, gotos };
}

const FLAT = (x, y, z) => (y === 47 && Math.abs(x) <= 14 && Math.abs(z) <= 14 ? "basalt" : "air");
const KEYS8 = ["1,0", "-1,0", "0,1", "0,-1", "1,1", "-1,1", "1,-1", "-1,-1"];
const baseBans = () => KEYS8.map((k) => ({ k, cause: k === "1,0" || k === "0,1" ? "bridge" : "hazard", x: 1, z: 1 }));
function travelCourse(bans = [], extra = {}) {
  const c = { slot: 0, ring: 0, biomeExitBannedDirs: new Map(), biomeExitBanMeta: new Map(), ...extra };
  for (const b of bans) c.biomeExitBannedDirs.set(b.k, NOW + 180000);
  for (const b of bans) c.biomeExitBanMeta.set(b.k, { cause: b.cause, x: b.x ?? 1, z: b.z ?? 1, at: NOW });
  return c;
}
function travelCtx(state, onGoto) {
  const counter = { goto: 0 };
  const ctx = {
    state, snapshot: netherSnap(), gotoBudget: { count: 0, max: 2 }, log: () => {}, mcData: {}, token: "tok",
    control: { generation: 1, exec: async () => { counter.goto += 1; return onGoto ? onGoto() : { ok: false, message: "no route" }; } },
  };
  return { ctx, counter };
}
async function relaxBase(stepFn) {
  const c = travelCourse(baseBans()), bot = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
  const state = { _plannerScoutCourse: c }, t = travelCtx(state);
  const t1 = await at(NOW, () => stepFn(bot, t.ctx, { label: "biome-exit" }));
  const s1 = c._allBanStreak;
  const t2 = await at(NOW + 1000, () => stepFn(bot, t.ctx, { label: "biome-exit" }));
  return { c, bot, t1, t2, s1 };
}

describe("[QA-1] direct-carve global piglin gold guard + Attack 1a (opts.me vs stale bot.entity.position)", () => {
  watchWarnings();
  it("1-base: live piglin/piglin_brute at 12m blocks nether_gold_ore/gilded_blackstone; dead/25m/mode gold still digs", async () => {
    for (const mode of ["piglin", "biome"]) for (const name of ["nether_gold_ore", "gilded_blackstone"]) for (const pn of ["piglin", "piglin_brute"]) {
      const g = await goldGuard(directCarveStep, name, livePig(12.5, pn), mode);
      assert.equal(g.gold, 0, `${mode}/${name}/${pn} gold dug=${g.gold}`);
      assert.equal(g.digs, 0, `${mode}/${name}/${pn} digCalls=${g.digs}`);
      assert.equal(g.res.reason, "direct-carve-no-safe-dir");
    }
    for (const ent of [{ ...livePig(12.5, "piglin"), health: 0 }, livePig(25.5, "piglin")]) {
      const g = await goldGuard(directCarveStep, "nether_gold_ore", ent, "piglin");
      assert.equal(g.res.acted, true, `control ${ent.health ?? "25m"} must dig`);
      assert.ok(g.gold >= 1, `control ${ent.health ?? "25m"} gold=${g.gold}`);
    }
    const gg = await goldGuard(directCarveStep, "nether_gold_ore", livePig(12.5, "piglin"), "gold", true);
    assert.equal(gg.res.reason, "direct-carve-gold");
    assert.ok(gg.gold >= 1, `mode gold must dig despite 12m piglin: gold=${gg.gold}`);
  });
  it("1a: opts.me=(10.5,48,0.5), stale bot.entity.position=(0.5,48,0.5), piglin 12m from me / 22m from stale must carve North basalt, not East nether_gold_ore (direct-carve.js:12,116,159)", async () => {
    const w = {};
    fill(w, 6, 14, 47, 47, -4, 4, "basalt");
    for (const y of [48, 49]) { w[`11,${y},0`] = "nether_gold_ore"; w[`10,${y},-1`] = "basalt"; }
    for (const y of [48, 49, 50]) { w[`10,${y},1`] = "lava"; w[`9,${y},0`] = "lava"; }
    const bot = makeBot(tileOf(w), { x: 0.5, y: 48, z: 0.5 }, { entities: { 1: { id: 1, name: "piglin", position: new Vec3(22.5, 48, 0.5), isValid: true, health: 16 } } });
    const res = await directCarveStep(bot, {}, {}, { mode: "piglin", preferredDir: { dx: 1, dz: 0 }, me: { x: 10.5, y: 48, z: 0.5 }, now: NOW, log: () => {} });
    assert.equal(res.acted, true, `res=${JSON.stringify(res)}`);
    assert.ok(res.dug >= 1, `dug=${res.dug}`);
    assert.equal(bot.digNames.filter((n) => n === "nether_gold_ore").length, 0, `gold dug=${JSON.stringify(bot.digPos)}`);
    assert.deepEqual(bot.digPos.map((p) => p.join(",")).sort(), ["10,48,-1", "10,49,-1"]);
  });
});

describe("[QA-2] piglin-homing far step target + barter ledge-step Attack 2a", () => {
  watchWarnings();
  it("2-base(i): findFarStepTarget selects dry shelf (d=6m, dy=-3) and rejects visited/needle/lava/unloaded racks", () => {
    const me = { x: 0.5, y: 42, z: 0.5 }, target = { x: 6.5, y: 39, z: 0.5 };
    const atBot = (bot) => (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    const mk = (map) => makeBot(tileOf(map), me);
    const clean = { "4,39,0": "basalt", "4,38,0": "basalt" };
    const b = mk(clean);
    const hit = findFarStepTarget(b, me, target, { at: atBot(b), visited: {}, now: NOW });
    assert.deepEqual(hit, { x: 4.5, y: 40, z: 0.5, key: "4,40,0" });
    assert.ok(hit.y >= 36 && Math.hypot(hit.x - me.x, hit.z - me.z) >= 1.5 && Math.hypot(hit.x - me.x, hit.z - me.z) <= 6.5);
    assert.equal(findFarStepTarget(b, me, target, { at: atBot(b), visited: { "4,40,0": NOW + 1 }, now: NOW }), null);
    const needle = mk({ "4,39,0": "basalt", "3,39,0": "basalt" });
    assert.equal(findFarStepTarget(needle, me, target, { at: atBot(needle), visited: {}, now: NOW }), null);
    const lava = mk({ ...clean, "5,40,0": "lava" });
    assert.equal(findFarStepTarget(lava, me, target, { at: atBot(lava), visited: {}, now: NOW }), null);
    const unloaded = mk({ ...clean, "5,40,0": null });
    assert.equal(findFarStepTarget(unloaded, me, target, { at: atBot(unloaded), visited: {}, now: NOW }), null);
  });
  it("2-base(ii): barterStep far homing ledge-step uses allowWet:false, range 1.5/timeout 3500, canDig=false then restores; fail writes _farStepVisited", async () => {
    const ok = await runLedge({ barterStep });
    assert.equal(ok.res.status, "acted"); assert.equal(ok.res.reason, "far-piglin-homing");
    assert.equal(ok.gotos.length, 2, `gotos=${ok.gotos.length}`);
    assert.equal(ok.gotos[0].allowWet, false); assert.equal(ok.gotos[0].range, 3.5); assert.equal(ok.gotos[0].timeoutMs, 4500);
    assert.deepEqual([ok.gotos[1].x, ok.gotos[1].y, ok.gotos[1].z], [14.5, 40, 0.5]);
    assert.equal(ok.gotos[1].allowWet, false); assert.equal(ok.gotos[1].range, 1.5); assert.equal(ok.gotos[1].timeoutMs, 3500);
    assert.deepEqual(ok.during, [false, false]);
    assert.equal(ok.bot.pathfinder.movements.canDig, true, "canDig must be restored");
    assert.equal(farPiglinFailCount(ok.course, ok.pig, NOW), 0);
    const bad = await runLedge({ barterStep }, true);
    assert.equal(bad.gotos.length, 2);
    assert.equal(bad.res.reason, "far-piglin-homing-fail");
    assert.ok(bad.course._farStepVisited && bad.course._farStepVisited["14,40,0"] > NOW, `visited=${JSON.stringify(bad.course._farStepVisited)}`);
    assert.equal(bad.bot.pathfinder.movements.canDig, true);
  });
  it("2a-i: backward ledge-step (4.5->3.5, 7.28>6.32) must NOT count as progress (barter.js:335)", async () => {
    const r = await run2a(true);
    assert.equal(r.gotos.length, 2);
    assert.notEqual(r.res.status, "acted", `backward step accepted: ${r.res.status}/${r.res.reason}`);
    assert.ok(farPiglinFailCount(r.course, r.pig, NOW) >= 1, `fails=${farPiglinFailCount(r.course, r.pig, NOW)}`);
    assert.ok(r.course._farStepVisited && r.course._farStepVisited["6,40,0"] > NOW, `visited=${JSON.stringify(r.course._farStepVisited)}`);
  });
  it("2a-ii: valid forward ledge-step (12.17->10.69, 1.48m gain) must be accepted (barter.js:335)", async () => {
    const r = await run2a(false);
    assert.equal(r.gotos.length, 2);
    assert.equal(r.res.status, "acted", `forward step rejected: ${r.res.status}/${r.res.reason}`);
    assert.equal(r.res.reason, "far-piglin-homing");
    assert.equal(farPiglinFailCount(r.course, r.pig, NOW), 0);
  });
});

describe("[QA-3] travel all-banned relax + combat yield (base, 3a, 3b, 3c)", () => {
  watchWarnings();
  it("3-base(i): 8/8 (6 local <10m hazard + 2 bridge) tick1 blocked tick2 relax, hazards kept, 12s cooldown, all-hazard stays blocked", async () => {
    const r = await relaxBase(scoutStep);
    assert.equal(r.t1.status, "blocked"); assert.equal(r.t1.reason, "biome-exit-all-banned");
    assert.equal(r.s1, 1);
    assert.equal(r.t2.status, "acted", `tick2 ${r.t2.status}/${r.t2.reason}`);
    assert.equal(r.t2.reason, "biome-exit-relax-non-hazard");
    const hazardKeys = KEYS8.filter((k) => k !== "1,0" && k !== "0,1");
    for (const k of hazardKeys) assert.ok(r.c.biomeExitBannedDirs.get(k) > NOW + 1000, `hazard ban touched: ${k}`);
    assert.equal(r.c._allBanRelaxAt, NOW + 1000 + 12_000);
    const unlocked = KEYS8.find((k) => !r.c.biomeExitBannedDirs.has(k));
    r.c.biomeExitBannedDirs.set(unlocked, NOW + 13_000 + 180_000);
    r.c.biomeExitBanMeta.set(unlocked, { cause: "bridge", x: 1, z: 1, at: NOW });
    r.c.biomeExitDir = null; r.c.biomeExitDirLockedUntil = 0;
    const st = { _plannerScoutCourse: r.c }, t = travelCtx(st);
    const t3 = await at(NOW + 2000, () => scoutStep(r.bot, t.ctx, { label: "biome-exit" }));
    const t4 = await at(NOW + 3000, () => scoutStep(r.bot, t.ctx, { label: "biome-exit" }));
    assert.equal(t3.status, "blocked"); assert.equal(t4.status, "blocked");
    assert.equal(t4.reason, "biome-exit-all-banned");
    const hc = travelCourse(KEYS8.map((k) => ({ k, cause: "hazard", x: 1, z: 1 })));
    const hb = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
    const ht = travelCtx({ _plannerScoutCourse: hc });
    const h1 = await at(NOW, () => scoutStep(hb, ht.ctx, { label: "biome-exit" }));
    const h2 = await at(NOW + 1000, () => scoutStep(hb, ht.ctx, { label: "biome-exit" }));
    assert.equal(h1.status, "blocked"); assert.equal(h2.status, "blocked");
    assert.equal(h2.reason, "biome-exit-all-banned");
    assert.equal(hc.biomeExitBannedDirs.size, 8);
  });
  it("3-base(ii): blocking piglin scout yields 0 goto/combat-yield; deadzone yBreak still passes", async () => {
    const c1 = travelCourse(), b1 = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
    b1._combatReflex = { _blocking: true };
    const t1 = travelCtx({ _plannerScoutCourse: c1 });
    const r1 = await at(NOW, () => scoutStep(b1, t1.ctx, { label: "piglin" }));
    assert.equal(r1.status, "blocked"); assert.equal(r1.reason, "combat-yield"); assert.equal(t1.counter.goto, 0);
    const c2 = travelCourse([], { combatYieldStreak: 1, _lastYieldHp: 20 });
    const b2 = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "nether_wastes", entities: { 9: { id: 9, name: "magma_cube", position: new Vec3(6.2, 48, 0.5), isValid: true, health: 16 } } });
    const t2 = travelCtx({ _plannerScoutCourse: c2 }, () => { b2.entity.position = new Vec3(b2.entity.position.x + 2, 48, b2.entity.position.z); return { ok: true }; });
    const r2 = await at(NOW, () => scoutStep(b2, t2.ctx, { label: "piglin" }));
    assert.equal(r2.status, "acted", `deadzone yBreak blocked: ${r2.status}/${r2.reason}`);
    assert.ok(t2.counter.goto >= 1, `deadzone yBreak goto=${t2.counter.goto}`);
  });
  it("3a-i: non-consecutive 8/8 re-lock must not relax on its first tick (travel.js:192)", async () => {
    const c = travelCourse(baseBans()), bot = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
    const t = travelCtx({ _plannerScoutCourse: c }, () => { bot.entity.position = new Vec3(bot.entity.position.x + 2, 48, 0.5); return { ok: true }; });
    const r1 = await at(NOW, () => scoutStep(bot, t.ctx, { label: "biome-exit" }));
    assert.equal(r1.status, "blocked"); assert.equal(r1.reason, "biome-exit-all-banned"); assert.equal(c._allBanStreak, 1);
    c.biomeExitBannedDirs.set("1,0", NOW - 1); c.biomeExitBanMeta.delete("1,0");
    const r2 = await at(NOW + 2000, () => scoutStep(bot, t.ctx, { label: "biome-exit" }));
    assert.equal(r2.status, "acted", `tick2 normal walk: ${r2.status}/${r2.reason}`);
    c.biomeExitBannedDirs.set("1,0", NOW + 202000); c.biomeExitBanMeta.set("1,0", { cause: "bridge", x: 1, z: 1, at: NOW });
    c.biomeExitDir = null; c.biomeExitDirLockedUntil = 0;
    const r3 = await at(NOW + 4000, () => scoutStep(bot, t.ctx, { label: "biome-exit" }));
    assert.equal(r3.status, "blocked", `new 8/8 first tick relaxed: ${r3.status}/${r3.reason} streak=${c._allBanStreak}`);
    assert.equal(r3.reason, "biome-exit-all-banned");
    const active = [...c.biomeExitBannedDirs.values()].filter((u) => u > NOW + 4000).length;
    assert.equal(active, 8);
  });
  it("3a-ii: combat tick must not inflate _allBanStreak (travel.js:192)", async () => {
    const c = travelCourse(baseBans()), bot = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
    const t = travelCtx({ _plannerScoutCourse: c });
    bot._combatReflex = { _blocking: true };
    const r1 = await at(NOW, () => scoutStep(bot, t.ctx, { label: "biome-exit" }));
    assert.equal(r1.status, "blocked"); assert.equal(r1.reason, "combat-yield");
    assert.equal(Number(c._allBanStreak || 0), 0, `combat tick inflated streak=${c._allBanStreak}`);
    bot._combatReflex = { _blocking: false };
    const r2 = await at(NOW + 1000, () => scoutStep(bot, t.ctx, { label: "biome-exit" }));
    assert.equal(r2.status, "blocked", `post-combat tick relaxed: ${r2.status}/${r2.reason}`);
    assert.equal(r2.reason, "biome-exit-all-banned");
  });
  it("3b: blocking piglin scout yields before lookAt/yaw (travel.js:358-361)", async () => {
    const c = travelCourse(), bot = makeBot(FLAT, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
    bot._combatReflex = { _blocking: true }; bot.entity.yaw = 0;
    const t = travelCtx({ _plannerScoutCourse: c });
    const r = await at(NOW, () => scoutStep(bot, t.ctx, { label: "piglin" }));
    assert.equal(r.status, "blocked"); assert.equal(r.reason, "combat-yield");
    assert.equal(t.counter.goto, 0); assert.equal(bot.lookAtCalls, 0); assert.equal(bot.entity.yaw, 0);
  });
  it("3c: cavern/stall rock-wall path never calls scoutGoto under blocking (travel.js:321-323,361)", async () => {
    const wallMap = { "6,48,0": "basalt", "6,49,0": "basalt" };
    const tile = (x, y, z) => (Object.prototype.hasOwnProperty.call(wallMap, `${x},${y},${z}`) ? wallMap[`${x},${y},${z}`] : FLAT(x, y, z));
    const c = travelCourse([], { macroStall: { ax: 0.5, ay: 48, az: 0.5, fails: 4, at: NOW, lastProgressAt: NOW, carves: 0, kind: "macro" } });
    const bot = makeBot(tile, { x: 0.5, y: 48, z: 0.5 }, { biome: "basalt_deltas" });
    bot._combatReflex = { _blocking: true };
    const t = travelCtx({ _plannerScoutCourse: c });
    const r = await at(NOW, () => scoutStep(bot, t.ctx, { label: "piglin" }));
    assert.equal(r.status, "blocked"); assert.equal(r.reason, "combat-yield"); assert.equal(t.counter.goto, 0);
  });
});

describe("[QA-4] in-memory mutants (baseline PASS -> mutant FAIL, no disk writes)", () => {
  watchWarnings();
  const urlOf = (fileUrl, code, overrides = {}) => {
    const body = code.replace(/from "([^"]+)"/g, (_, spec) => {
      if (overrides[spec]) return `from "${overrides[spec]}"`;
      if (spec.startsWith(".")) return `from "${new URL(spec, fileUrl).href}"`;
      return `from "${import.meta.resolve(spec)}"`;
    });
    return "data:text/javascript;base64," + Buffer.from(body + "\n//# sourceURL=" + fileUrl.pathname.split("/").pop()).toString("base64");
  };
  const mutate = (src, from, to) => { assert.equal(src.split(from).length, 2, `unique mutant site ${from.slice(0, 40)}`); return src.replace(from, () => to); };
  it("4a direct-carve.js:12 nearLivePiglin=_false breaks 1-base guard", async () => {
    const dcUrl = netherUrl("direct-carve.js");
    const dcMutSrc = readFileSync(dcUrl, "utf8").replace(/function nearLivePiglin\(bot, p\) \{[\s\S]*?\}\nconst dryFloor/, "function nearLivePiglin(bot, p) { return false; }\nconst dryFloor");
    assert.notEqual(dcMutSrc, readFileSync(dcUrl, "utf8"));
    const dcMut = await import(urlOf(dcUrl, dcMutSrc));
    const orig = await goldGuard(directCarveStep, "nether_gold_ore", livePig(12.5, "piglin"), "piglin");
    const mut = await goldGuard(dcMut.directCarveStep, "nether_gold_ore", livePig(12.5, "piglin"), "piglin");
    assert.equal(orig.gold, 0); assert.equal(orig.res.reason, "direct-carve-no-safe-dir");
    assert.ok(mut.gold > 0, `1-base predicate must FAIL under mutant: gold=${mut.gold}`);
  });
  it("4b piglin-homing.js:95 findFarStepTarget=_null breaks 2-base ledge-step", async () => {
    const homingUrl = netherUrl("piglin-homing.js");
    const homingSrc = readFileSync(homingUrl, "utf8");
    const idx = homingSrc.indexOf("export function findFarStepTarget");
    assert.ok(idx > 0);
    const homingMutSrc = homingSrc.slice(0, idx) + "export function findFarStepTarget(bot, me, targetPos, opts = {}) { return null; }\n";
    const homingMutUrl = urlOf(homingUrl, homingMutSrc);
    const homingMut = await import(homingMutUrl);
    const barterMut = await import(urlOf(netherUrl("barter.js"), readFileSync(netherUrl("barter.js"), "utf8"), { "./piglin-homing.js": homingMutUrl }));
    const b = makeBot(shelfTile([[4, 0]]), { x: 0.5, y: 42, z: 0.5 });
    const me = { x: 0.5, y: 42, z: 0.5 }, target = { x: 6.5, y: 39, z: 0.5 };
    const atB = (x, y, z) => b.blockAt(new Vec3(x, y, z));
    assert.notEqual(findFarStepTarget(b, me, target, { at: atB, visited: {}, now: NOW }), null);
    assert.equal(homingMut.findFarStepTarget(b, me, target, { at: atB, visited: {}, now: NOW }), null);
    const orig = await runLedge({ barterStep }), mut = await runLedge(barterMut);
    assert.equal(orig.res.status, "acted"); assert.equal(orig.res.reason, "far-piglin-homing");
    assert.ok(!(mut.res.status === "acted" && mut.res.reason === "far-piglin-homing"), `2-base ledge-step predicate must FAIL under mutant: ${mut.res.status}/${mut.res.reason}`);
    assert.ok(mut.gotos.length <= 1, `mutant step gotos=${mut.gotos.length}`);
  });
  it("4c travel.js:192 _allBanStreak>=2 disabled breaks 3-base non-hazard relax", async () => {
    const travelUrl = netherUrl("travel.js");
    const travelMutSrc = mutate(readFileSync(travelUrl, "utf8"), "if (course._allBanStreak >= 2 &&", "if (false && course._allBanStreak >= 2 &&");
    const travelMut = await import(urlOf(travelUrl, travelMutSrc));
    const orig = await relaxBase(scoutStep), mut = await relaxBase(travelMut.scoutStep);
    assert.equal(orig.t2.status, "acted"); assert.equal(orig.t2.reason, "biome-exit-relax-non-hazard");
    assert.equal(mut.t2.status, "blocked"); assert.equal(mut.t2.reason, "biome-exit-all-banned");
  });
});

describe("[QA-5] pinned git audit git diff 4c95835 710f023 / git diff 875ed33 710f023, pins, prototype 165/165, DAG, seeds, hygiene", () => {
  watchWarnings();
  const PIN_A = "4c95835", PIN_B = "710f023", PIN_C = "875ed33";
  const git = (args) => execFileSync("git", args, { cwd: REPO_DIR, encoding: "utf8" });
  const pinnedDiff = (from, to, args = [], paths = []) => {
    assert.ok((from === PIN_A && to === PIN_B) || (from === PIN_C && to === PIN_B), `pinned diff pair ${from} ${to}`);
    assert.ok(args.every((s) => s === "--numstat"), "only numstat");
    return git(["diff", ...args, from, to, "--", ...paths]);
  };
  const linesOf = (text) => (text.match(/\n/g) || []).length;
  it("QA-5 pins, 4-file numstat, line pins, zero diff protected/frozen, prototype 165/165, DAG, seeds, hygiene", async () => {
    const pins = [[PIN_A, "4c958352dc97aee1c37974a2ed253729b85be3ce"], [PIN_B, "710f0236ec70cab7075c9151be1ad19bf210ee29"], [PIN_C, "875ed331b25c8a1277cbd27fd9f6bdf1b7fb1be2"]];
    for (const [ref, full] of pins) assert.equal(git(["rev-parse", "--verify", `${ref}^{commit}`]).trim(), full);
    const rows = pinnedDiff(PIN_A, PIN_B, ["--numstat"], ["agent/src/"]).trim().split("\n").filter(Boolean).map((l) => l.split("\t")[2]).sort();
    assert.deepEqual(rows, ["agent/src/stages/nether/barter.js", "agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/piglin-homing.js", "agent/src/stages/nether/travel.js"]);
    const pinLines = {
      "agent/src/stages/nether/direct-carve.js": [180, 180], "agent/src/stages/nether/piglin-homing.js": [95, 95],
      "agent/src/stages/nether/barter.js": [377, 377], "agent/src/stages/nether/travel.js": [496, 496],
    };
    for (const [f, [a, b]] of Object.entries(pinLines)) {
      assert.equal(linesOf(git(["show", `${PIN_A}:${f}`])), a, `PIN_A ${f}`);
      assert.equal(linesOf(git(["show", `${PIN_B}:${f}`])), b, `PIN_B ${f}`);
    }
    const dcSrc = readFileSync(path.join(NETHER_DIR, "direct-carve.js"), "utf8");
    assert.equal((dcSrc.match(/^import /gm) || []).length, 5);
    assert.equal(/pathfinder|goals|scoutGoto/.test(dcSrc), false);
    const homingSrc = readFileSync(path.join(NETHER_DIR, "piglin-homing.js"), "utf8");
    assert.ok(linesOf(homingSrc) <= 120);
    assert.equal(/^(let|var)\s/m.test(homingSrc), false);
    const homingImports = homingSrc.match(/^import .*$/gm) || [];
    assert.equal(homingImports.length, 1);
    assert.ok(homingImports[0].includes("./biome-exit.js"));
    const untouched = [
      "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/cavern-escape.js",
      "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/gold-scan.js",
      "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/nether-survival.js",
      "agent/src/stages/nether/equipment.js", "agent/src/planner/goal-planner.js", "agent/src/planner/magma-standoff.js",
      "agent/src/combat-reflex.js", ":(glob)agent/src/combat/**", "agent/test/",
    ];
    assert.equal(pinnedDiff(PIN_A, PIN_B, [], untouched), "", "unexpected diff in protected path");
    const zeroSizes = {
      "agent/src/stages/nether/biome-exit.js": 148, "agent/src/stages/nether/barter-retreat.js": 100, "agent/src/stages/nether/cavern-escape.js": 196,
      "agent/src/stages/nether/expedition.js": 214, "agent/src/stages/nether/gold-route.js": 199, "agent/src/stages/nether/gold-scan.js": 145,
      "agent/src/stages/nether/tunnel-recovery.js": 134, "agent/src/stages/nether/tunnel-escape.js": 319, "agent/src/stages/nether/nether-survival.js": 348,
      "agent/src/planner/goal-planner.js": 2561, "agent/src/planner/magma-standoff.js": 106, "agent/src/combat-reflex.js": 1386,
    };
    for (const [f, n] of Object.entries(zeroSizes)) assert.equal(linesOf(readFileSync(path.join(REPO_DIR, f), "utf8")), n, `line drift ${f}`);
    const cores = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"];
    assert.equal(pinnedDiff(PIN_A, PIN_B, [], cores), "", "frozen core changed in pinned range");
    assert.equal(pinnedDiff(PIN_C, PIN_B, [], cores), "", "frozen core changed since 875ed33");
    const { CombatReflex } = await import("../src/combat-reflex.js");
    const proto = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(proto.length, 165);
    assert.equal(createHash("sha256").update(JSON.stringify(proto)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
    const netherFiles = readdirSync(NETHER_DIR).filter((f) => f.endsWith(".js")), full = new Set(netherFiles.map((f) => path.join(NETHER_DIR, f))), graph = new Map();
    for (const f of netherFiles) {
      const file = path.join(NETHER_DIR, f), src = readFileSync(file, "utf8"), deps = [];
      for (const m of src.matchAll(/from\s+["']([^"']+)["']/g)) {
        if (!m[1].startsWith(".")) continue;
        let r = path.resolve(NETHER_DIR, m[1]);
        if (!r.endsWith(".js")) r += ".js";
        if (full.has(r)) deps.push(r);
      }
      graph.set(file, deps);
    }
    const color = new Map(), cycles = [], stack = [];
    const visit = (n) => {
      color.set(n, 1); stack.push(n);
      for (const d of graph.get(n) || []) {
        if (color.get(d) === 1) cycles.push([...stack.slice(stack.indexOf(d)), d]);
        else if (!color.has(d)) visit(d);
      }
      stack.pop(); color.set(n, 2);
    };
    for (const n of graph.keys()) if (!color.has(n)) visit(n);
    assert.deepEqual(cycles, []);
    const seeds = [-66, -52, -58, -54, -87, -88, -60, -61, -69, -49, -38, -77, -106, -65, -50, -53, -48, -57, 4, 54, -67];
    const pairs = [];
    for (let i = 0; i + 1 < seeds.length; i += 1) pairs.push([seeds[i], seeds[i + 1]]);
    const scan = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? scan(path.join(dir, e.name)) : e.name.endsWith(".js") ? [path.join(dir, e.name)] : []);
    const hits = [];
    for (const f of scan(path.join(AGENT_DIR, "src"))) {
      const s = readFileSync(f, "utf8");
      for (const [a, b] of pairs) if (new RegExp(`(?<![\\d])${a}\\s*,\\s*${b}(?![\\d])`).test(s)) hits.push(`${path.relative(REPO_DIR, f)}:${a},${b}`);
      if (/(?<![\d])4\s*,\s*54\s*,\s*-67(?![\d])/.test(s)) hits.push(`${path.relative(REPO_DIR, f)}:4,54,-67`);
    }
    assert.deepEqual(hits, []);
    const src = readFileSync(TEST_FILE, "utf8"), lineCount = linesOf(src);
    assert.ok(lineCount <= 500, `test has ${lineCount} lines`);
    assert.ok(src.endsWith("\n")); assert.ok(!src.endsWith("\n\n"));
    for (const needle of ["set" + "Timeout(", "server/" + "speedrun1", "HE" + "AD", "Mock" + "Timers", "mock" + ".timers"]) assert.equal(src.includes(needle), false, `forbidden literal ${needle}`);
    const banned = [["sk", "ip"], ["to", "do"], ["on", "ly"]].map((a) => a.join(""));
    assert.equal(new RegExp("\\.(?:" + banned.join("|") + ")\\s*\\(").test(src), false);
    assert.doesNotMatch(src, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
    assert.match(src, /process\.on\("warning"/);
    assert.match(src, /process\.removeListener\("warning"/);
    assert.match(src, /new EventEmitter\(\)/);
  });
});
