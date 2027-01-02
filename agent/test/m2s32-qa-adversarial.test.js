import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import module from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Vec3 } from "vec3";
import { directCarveStep } from "../src/stages/nether/direct-carve.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { barterStep } from "../src/stages/nether/barter.js";
import { findFarCalmPiglin } from "../src/stages/nether/piglin-homing.js";
import { dirSafe } from "../src/stages/nether/biome-exit.js";
const TEST_FILE = fileURLToPath(import.meta.url);
const AGENT_DIR = path.resolve(path.dirname(TEST_FILE), "..");
const REPO_DIR = path.resolve(AGENT_DIR, "..");
const NETHER_DIR = path.join(AGENT_DIR, "src/stages/nether");
const NETHER_URL = pathToFileURL(NETHER_DIR + path.sep).href;
const ME48 = { x: 0.5, y: 48, z: 0.5 }, ME47 = { x: 0.5, y: 47, z: 0.5 }, WEST = { dx: -1, dz: 0 };
module.registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith(NETHER_URL) || !url.includes("?qa-mutant=")) return nextLoad(url, context);
    const [raw, tag] = url.split("?qa-mutant=");
    const original = fs.readFileSync(fileURLToPath(raw), "utf8");
    const rep = {
      travel: ['realHazard ? "hazard" : "carveStalls"', '"hazard"'],
      dc: ["descend ? ny < 36 : ny <= 46", "ny <= 46"],
      barter: ["if (fails < 3 || nearestGuardDistance(bot, cMe) <= GOLD_GUARD_RADIUS + 4) return blocked(", "if (true) return blocked("],
    }[tag];
    if (!rep || !original.includes(rep[0])) throw new Error(`mutant needle missing for ${tag}`);
    return { format: "module", source: original.replace(rep[0], rep[1]), shortCircuit: true };
  },
});
function watchWarnings() {
  const seen = [];
  const onWarning = (w) => seen.push(w);
  process.on("warning", onWarning);
  after(() => {
    process.removeListener("warning", onWarning);
    assert.equal(seen.length, 0, `unexpected process warnings: ${seen.map((w) => w.message).join("; ")}`);
  });
}
const mkBlock = (name, x, y, z, biome) => ({ name, boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|water)$/.test(name) ? "empty" : "block", biome, position: new Vec3(x, y, z) });
function fillBox(world, x0, x1, y0, y1, z0, z1, name) {
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) world[`${x},${y},${z}`] = name;
  return world;
}
function makeBot(world, pos, opts = {}) {
  const bot = new EventEmitter();
  bot.entity = { position: new Vec3(pos.x, pos.y, pos.z), yaw: 0, pitch: 0 };
  bot._items = opts.items || [{ name: "stone_pickaxe", count: 1, durabilityUsed: 0, maxDurability: 131, type: 1 }, { name: "gold_ingot", count: 1, type: 1 }];
  bot.inventory = { items: () => bot._items, slots: bot._items };
  bot.heldItem = opts.heldItem || bot._items[0];
  bot.entities = opts.entities || {}; bot.health = 20; bot.digMode = opts.digMode || "break";
  bot.game = { dimension: "the_nether" }; bot.registry = { blocksByName: {}, biomes: {} };
  bot.digCalls = 0; bot.digNames = []; bot.digPos = []; bot.forwardCalls = 0; bot.equipCalls = [];
  bot.pathfinder = { movements: { canDig: false } }; bot.world = { getColumnAt: () => ({}) };
  const biome = opts.biome || "basalt_deltas";
  bot.blockAt = (p) => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z), v = world[`${x},${y},${z}`];
    if (v === null) return null;
    return mkBlock(v === undefined ? "air" : v, x, y, z, biome);
  };
  bot.dig = async (blk) => {
    bot.digCalls += 1; bot.digNames.push(blk.name);
    bot.digPos.push([Math.floor(blk.position.x), Math.floor(blk.position.y), Math.floor(blk.position.z)]);
    if (bot.digMode === "throw") throw new Error("dig failed");
    if (bot.digMode === "noop") return true;
    const p = blk.position; world[`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`] = "air";
    if (typeof bot.onDig === "function") bot.onDig(blk);
    return true;
  };
  bot.equip = async (item) => { bot.equipCalls.push(item?.name); if (item) bot.heldItem = item; };
  bot._step = null;
  bot.lookAt = async (v) => { bot._step = { x: Math.floor(v.x) + 0.5, y: Math.floor(v.y - 1.62), z: Math.floor(v.z) + 0.5 }; };
  bot.setControlState = (kind, val) => { if (kind === "forward" && val === true) { bot.forwardCalls += 1; if (bot._step) bot.entity.position = new Vec3(bot._step.x, bot._step.y, bot._step.z); } };
  bot.clearControlStates = () => {};
  return bot;
}
function netherSnapshot() { return { dimension: { game: { dimension: "the_nether" } }, armor: { hasGoldHelmet: true, points: 15, shieldOffhand: true }, inventory: { exact: { gold_ingot: 1, ender_pearl: 0 }, foodPoints: 20 }, fireResistance: null }; }
function makeCtx(state, counter = { goto: 0 }, snapshot = netherSnapshot()) {
  return {
    state, snapshot, gotoBudget: { count: 0, max: 2 }, log: () => {}, mcData: {}, token: "tok",
    control: { generation: 1, exec: async () => { counter.goto += 1; return { ok: false, message: "no route" }; } },
    executeAction: async () => ({ ok: false, message: "no route" }),
  };
}
const dryFloorWorld = () => fillBox({}, -10, 10, 44, 46, -10, 10, "basalt");
const scoutCourse = (extra = {}) => ({ slot: 0, ring: 0, pfTimeoutStreak: [Date.now() - 1000, Date.now() - 2000], biomeExitDir: { dx: -1, dz: 0 }, ...extra });
const banCause = (course, key = "-1,0") => course.biomeExitBanMeta.get(key)?.cause ?? course._biomeExitBanCause;
async function dryScout(mod) {
  const bot = makeBot(dryFloorWorld(), ME47), state = { _plannerScoutCourse: scoutCourse() };
  const res = await mod.scoutStep(bot, makeCtx(state, { goto: 0 }), { label: "biome-exit", preferredDir: WEST });
  return { bot, res, course: state._plannerScoutCourse, cause: banCause(state._plannerScoutCourse) };
}
async function ladder(mod, dir) {
  const world = fillBox({}, -30, 10, 30, 47, -15, 15, "basalt"), bot = makeBot(world, ME48);
  const target = { x: 0.5 + dir.dx * 10, y: 37, z: 0.5 + dir.dz * 10 };
  let steps = 0;
  for (let i = 0; i < 22; i++) {
    const p = bot.entity.position;
    const res = await mod.directCarveStep(bot, {}, {}, { mode: "piglin", target, preferredDir: dir, alignDir: dir, descendPiglin: true, me: { x: p.x, y: p.y, z: p.z }, log: () => {} });
    if (!res.acted) break;
    steps += 1;
    if (Math.floor(bot.entity.position.y) <= 37) break;
  }
  return { steps, y: Math.floor(bot.entity.position.y) };
}
function needleWorld(unloaded) {
  const world = fillBox({}, -10, 10, 31, 31, -10, 10, "lava");
  fillBox(world, 0, 0, 43, 47, 0, 0, "basalt");
  world["-1,47,0"] = "basalt"; world["-1,46,0"] = "basalt";
  if (unloaded) world["-1,45,0"] = null;
  for (const [dx, dz] of [[1, 0], [0, 1], [0, -1]]) fillBox(world, dx, dx, 47, 49, dz, dz, "lava");
  return world;
}
async function runFarFail3(mod) {
  const world = fillBox({}, -40, 15, 43, 47, -10, 15, "basalt"), now = Date.now();
  const piglin = { id: 1, name: "piglin", position: new Vec3(-30.5, 48, 0.5), isValid: true, health: 16 };
  const bot = makeBot(world, ME48, { biome: "crimson_forest", entities: { 1: piglin } });
  const state = { _plannerPiglinScout: { slot: 0, ring: 0, _farPiglinFails: { "id:1": { fails: 2, at: now } }, _lastTraderPos: { x: -30.5, y: 48, z: 0.5, at: now, emptyChecks: 0 } } };
  const counter = { goto: 0 }, res = await mod.barterStep(bot, makeCtx(state, counter));
  const course = state._plannerPiglinScout;
  return { res, course, counter, ban: course._farPiglinBans?.["id:1"] };
}
describe("[QA-1] fake hazard cause shield — base + Attack 1a + Attack 1b", () => {
  watchWarnings();
  it("1-base: dry no-safe-dir hazard=false + carveStalls; lava wall hazard=true + hazard; 8/8 ban carves pocket wall", async () => {
    const bot = makeBot(dryFloorWorld(), ME47);
    assert.equal(dirSafe(bot, ME47, WEST), true);
    const dry = await directCarveStep(bot, {}, {}, { mode: "biome", preferredDir: WEST, me: ME47, log: () => {} });
    assert.equal(dry.reason, "direct-carve-no-safe-dir"); assert.equal(dry.lavaBlocked, false); assert.equal(dry.hazard, false);
    const ds = await dryScout({ scoutStep });
    assert.equal(ds.course._biomeExitBanCause, "carveStalls"); assert.equal(banCause(ds.course), "carveStalls");
    assert.notEqual(ds.course.biomeExitBanMeta.get("-1,0")?.cause, "hazard");
    const lavaWorld = fillBox({}, -10, 10, 44, 46, -10, 10, "basalt");
    for (let y = 47; y <= 49; y++) lavaWorld[`-1,${y},0`] = "lava";
    const lres = await directCarveStep(makeBot(lavaWorld, ME47), {}, {}, { mode: "biome", preferredDir: WEST, me: ME47, log: () => {} });
    assert.equal(lres.reason, "direct-carve-no-safe-dir"); assert.equal(lres.lavaBlocked, true); assert.equal(lres.hazard, true);
    const ls = { _plannerScoutCourse: scoutCourse() };
    await scoutStep(makeBot(lavaWorld, ME47), makeCtx(ls, { goto: 0 }), { label: "biome-exit", preferredDir: WEST });
    assert.equal(ls._plannerScoutCourse._biomeExitBanCause, "hazard");
    assert.equal(ls._plannerScoutCourse.biomeExitBanMeta.get("-1,0")?.cause, "hazard");
    const pw = fillBox({}, -6, 6, 47, 47, -6, 6, "basalt");
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let y = 48; y <= 49; y++) pw[`${dx},${y},${dz}`] = "basalt";
    const now = Date.now(), bans = new Map(), meta = new Map();
    for (const d of ["1,0", "-1,0", "0,1", "0,-1", "1,1", "-1,1", "1,-1", "-1,-1"]) { bans.set(d, now + 180000); meta.set(d, { x: 0.5, z: 0.5, cause: "carveStalls", at: now }); }
    const ps = { _plannerScoutCourse: { slot: 0, ring: 0, biomeExitBannedDirs: bans, biomeExitBanMeta: meta, _biomeExitMe: ME48 } };
    const pbot = makeBot(pw, ME48), pres = await scoutStep(pbot, makeCtx(ps, { goto: 0 }), { label: "biome-exit" });
    assert.equal(pres.status, "acted"); assert.equal(pres.reason, "biome-exit-spire-escape"); assert.ok(pbot.digCalls >= 1);
  });
  it("1a-i: 1-block dry shelf dy=-1 must not set hazard (direct-carve.js:71,176)", async () => {
    const world = fillBox({}, -10, 10, 47, 47, -10, 10, "basalt"), bot = makeBot(world, ME48);
    assert.equal(dirSafe(bot, ME48, WEST), true);
    const res = await directCarveStep(bot, {}, {}, { mode: "biome", preferredDir: WEST, me: ME48, log: () => {} });
    assert.equal(res.reason, "direct-carve-no-safe-dir"); assert.equal(res.hazard, false);
  });
  it("1a-ii: scoutStep shelf West cause must be carveStalls (travel.js:244)", async () => {
    const world = fillBox({}, -10, 10, 47, 47, -10, 10, "basalt"), bot = makeBot(world, ME48);
    assert.equal(dirSafe(bot, ME48, WEST), true);
    const state = { _plannerScoutCourse: scoutCourse() };
    await scoutStep(bot, makeCtx(state, { goto: 0 }), { label: "biome-exit", preferredDir: WEST });
    assert.notEqual(banCause(state._plannerScoutCourse), "hazard"); assert.equal(banCause(state._plannerScoutCourse), "carveStalls");
  });
  it("1b-i: East lava behind West preferredDir must not leak hazard (direct-carve.js:76,173,176)", async () => {
    const world = fillBox({}, -10, 10, 44, 46, -10, 10, "basalt"); world["1,48,0"] = "lava";
    const bot = makeBot(world, ME47); assert.equal(dirSafe(bot, ME47, WEST), true);
    const res = await directCarveStep(bot, {}, {}, { mode: "biome", preferredDir: WEST, me: ME47, log: () => {} });
    assert.equal(res.reason, "direct-carve-no-safe-dir"); assert.equal(res.hazard, false);
  });
  it("1b-i-cliff: East cliff behind West preferredDir must not leak hazard (direct-carve.js:71,173,176)", async () => {
    const world = fillBox({}, -10, 10, 44, 46, -10, 10, "basalt"); delete world["1,46,0"];
    const bot = makeBot(world, ME47); assert.equal(dirSafe(bot, ME47, WEST), true);
    const res = await directCarveStep(bot, {}, {}, { mode: "biome", preferredDir: WEST, me: ME47, log: () => {} });
    assert.equal(res.reason, "direct-carve-no-safe-dir"); assert.equal(res.hazard, false);
  });
  it("1b-ii: scoutStep West cause must stay carveStalls with East lava (travel.js:244)", async () => {
    const world = fillBox({}, -10, 10, 44, 46, -10, 10, "basalt"); world["1,48,0"] = "lava";
    const state = { _plannerScoutCourse: scoutCourse() };
    await scoutStep(makeBot(world, ME47), makeCtx(state, { goto: 0 }), { label: "biome-exit", preferredDir: WEST });
    assert.notEqual(banCause(state._plannerScoutCourse), "hazard"); assert.equal(banCause(state._plannerScoutCourse), "carveStalls");
  });
});
describe("[QA-2] vertical descendPiglin safety — base + 2a + 2b", () => {
  watchWarnings();
  it("2-base: safe piglin step uses stone_pickaxe, no iron_pickaxe; y=48 -> 37 ladder reaches 37", async () => {
    const world = fillBox({}, -8, 8, 43, 47, -8, 8, "basalt");
    const items = [{ name: "iron_pickaxe", count: 1, durabilityUsed: 0, maxDurability: 250, type: 1 }, { name: "stone_pickaxe", count: 1, durabilityUsed: 10, maxDurability: 131, type: 1 }];
    const bot = makeBot(world, ME48, { items, heldItem: items[0] });
    const res = await directCarveStep(bot, {}, {}, { mode: "piglin", target: { x: -6, y: 37, z: 0.5 }, preferredDir: WEST, alignDir: WEST, descendPiglin: true, me: ME48, log: () => {} });
    assert.equal(res.acted, true); assert.ok(res.dug >= 1); assert.equal(res.dir.dy, -1);
    assert.equal(bot.heldItem.name, "stone_pickaxe"); assert.ok(bot.equipCalls.includes("stone_pickaxe"));
    assert.equal(bot.equipCalls.filter((n) => n === "iron_pickaxe").length, 0);
    const w = await ladder({ directCarveStep }, WEST);
    assert.ok(w.steps >= 11, `west steps=${w.steps}`); assert.equal(w.y, 37);
  });
  it("2-base: lava roof rejects dy=-1; biome mode rejects dy=-1; ny<36 rejected; forbidGoldOre rejects nether_gold_ore", async () => {
    const world = fillBox({}, -8, 8, 43, 47, -8, 8, "basalt"); world["-1,45,0"] = "lava";
    const roofBot = makeBot(world, ME48);
    const roof = await directCarveStep(roofBot, {}, {}, { mode: "piglin", target: { x: -6, y: 37, z: 0.5 }, preferredDir: WEST, alignDir: WEST, descendPiglin: true, me: ME48, log: () => {} });
    assert.ok(!(roof.dir && roof.dir.dx === -1 && roof.dir.dy === -1));
    assert.ok(!roofBot.digPos.some(([x, y, z]) => x === -1 && y === 47 && z === 0));
    const clean = fillBox({}, -8, 8, 43, 47, -8, 8, "basalt");
    const biome = await directCarveStep(makeBot(clean, ME48), {}, {}, { mode: "biome", target: { x: -6, y: 37, z: 0.5 }, preferredDir: WEST, alignDir: WEST, me: ME48, log: () => {} });
    assert.equal(biome.reason, "direct-carve-no-safe-dir"); assert.equal(biome.dug, 0); assert.equal(biome.stepped, false);
    const lowW = fillBox({}, -8, 8, 32, 35, -8, 8, "basalt");
    const low = await directCarveStep(makeBot(lowW, { x: 0.5, y: 36, z: 0.5 }), {}, {}, { mode: "piglin", target: { x: -6, y: 34, z: 0.5 }, preferredDir: WEST, alignDir: WEST, descendPiglin: true, me: { x: 0.5, y: 36, z: 0.5 }, log: () => {} });
    assert.equal(low.reason, "direct-carve-no-safe-dir"); assert.equal(low.dug, 0); assert.equal(low.stepped, false);
    const goldW = fillBox({}, -8, 8, 43, 47, -8, 8, "basalt"); goldW["-1,47,0"] = "nether_gold_ore";
    const goldBot = makeBot(goldW, ME48);
    await directCarveStep(goldBot, {}, {}, { mode: "piglin", target: { x: -6, y: 37, z: 0.5 }, preferredDir: WEST, alignDir: WEST, descendPiglin: true, forbidGoldOre: true, me: ME48, log: () => {} });
    assert.equal(goldBot.digNames.filter((n) => n === "nether_gold_ore").length, 0);
    assert.ok(!goldBot.digPos.some(([x, y, z]) => x === -1 && y === 47 && z === 0));
  });
  it("2a-i: 1-block needle over lava ocean must be refused (direct-carve.js:70)", async () => {
    const bot = makeBot(needleWorld(false), ME48);
    const res = await directCarveStep(bot, {}, {}, { mode: "piglin", target: { x: -6, y: 38, z: 0.5 }, preferredDir: WEST, alignDir: null, descendPiglin: true, me: ME48, log: () => {} });
    assert.equal(res.acted, false); assert.equal(res.dug, 0); assert.equal(res.stepped, false);
  });
  it("2a-ii: unloaded support below descend step must be refused (direct-carve.js:70)", async () => {
    const bot = makeBot(needleWorld(true), ME48);
    const res = await directCarveStep(bot, {}, {}, { mode: "piglin", target: { x: -6, y: 38, z: 0.5 }, preferredDir: WEST, alignDir: null, descendPiglin: true, me: ME48, log: () => {} });
    assert.equal(res.acted, false); assert.equal(res.dug, 0);
  });
  it("2b-i: 3-block wall with 2-dig limit must not step while (-1,49,0) is solid (direct-carve.js:88,89)", async () => {
    const world = fillBox({}, -8, 8, 43, 46, -8, 8, "basalt");
    world["-1,47,0"] = "basalt"; world["-1,48,0"] = "basalt"; world["-1,49,0"] = "basalt";
    for (const [dx, dz] of [[1, 0], [0, 1], [0, -1]]) fillBox(world, dx, dx, 43, 49, dz, dz, "lava");
    const bot = makeBot(world, ME48);
    const res = await directCarveStep(bot, {}, {}, { mode: "piglin", target: { x: -6, y: 38, z: 0.5 }, preferredDir: WEST, alignDir: null, descendPiglin: true, me: ME48, log: () => {} });
    assert.equal(world["-1,49,0"], "basalt"); assert.equal(res.stepped, false); assert.equal(bot.forwardCalls, 0);
  });
  it("2b-ii: flowing_lava beside upper entry cell during dig must block forward (direct-carve.js:88,89)", async () => {
    const world = fillBox({}, -8, 8, 43, 46, -8, 8, "basalt"); world["-1,47,0"] = "basalt";
    for (const [dx, dz] of [[1, 0], [0, 1], [0, -1]]) fillBox(world, dx, dx, 43, 49, dz, dz, "lava");
    const bot = makeBot(world, ME48); bot.onDig = () => { world["-1,49,1"] = "flowing_lava"; };
    const res = await directCarveStep(bot, {}, {}, { mode: "piglin", target: { x: -6, y: 38, z: 0.5 }, preferredDir: WEST, alignDir: null, descendPiglin: true, me: ME48, log: () => {} });
    assert.equal(res.stepped, false); assert.equal(bot.forwardCalls, 0);
  });
});
describe("[QA-3] barter.js:335 + piglin-homing.js:39 — base + Attack 3a", () => {
  watchWarnings();
  it("3-base: homing penalty prefers y=42 over y=35", () => {
    const bot = makeBot({}, ME48);
    bot.entities = { 1: { id: 1, name: "piglin", position: new Vec3(5.5, 35, 0.5), isValid: true, health: 16 }, 2: { id: 2, name: "piglin", position: new Vec3(20.5, 42, 0.5), isValid: true, health: 16 } };
    const far = findFarCalmPiglin(bot, {}, Date.now(), { isCalm: () => true, isBanned: () => false, isSpooked: () => false });
    assert.equal(far?.id, 2); assert.equal(far?.position?.y, 42);
  });
  it("3-base: fails=3 far piglin >20m gets 120s ban, clears trader pos, runs scoutStep same tick", async () => {
    const r = await runFarFail3({ barterStep });
    assert.ok(typeof r.ban === "number" && r.ban - Date.now() > 115000 && r.ban - Date.now() <= 121000);
    assert.equal(r.course._lastTraderPos, null); assert.equal(r.res.reason, "piglin-scout");
    assert.ok(r.counter.goto >= 1 && r.counter.goto <= 2);
  });
  it("3-base: 16.3m piglin + nether_gold_ore keeps goldOreDigs at 0", async () => {
    const world = fillBox({}, -40, 15, 43, 47, -10, 15, "basalt"); world["-1,47,0"] = "nether_gold_ore";
    const px = 0.5 - Math.sqrt(16.3 ** 2 - 5 ** 2);
    assert.ok(Math.abs(Math.hypot(px - 0.5, 43 - 48, 0) - 16.3) < 0.01);
    const piglin = { id: 1, name: "piglin", position: new Vec3(px, 43, 0.5), isValid: true, health: 16 };
    const bot = makeBot(world, ME48, { biome: "crimson_forest", entities: { 1: piglin } });
    const res = await barterStep(bot, makeCtx({ _plannerPiglinScout: { slot: 0, ring: 0 } }, { goto: 0 }));
    assert.equal(res.reason, "far-piglin-homing");
    assert.equal(bot.digNames.filter((n) => n === "nether_gold_ore").length, 0);
    assert.ok(!bot.digPos.some(([x, y, z]) => x === -1 && y === 47 && z === 0));
  });
  it("3-base: combat-yield yields zero dig and zero goto in far-piglin branch", async () => {
    const world = fillBox({}, -40, 15, 43, 47, -10, 15, "basalt");
    const entities = { 1: { id: 1, name: "piglin", position: new Vec3(-8.5, 38, 0.5), isValid: true, health: 16 }, 2: { id: 2, name: "magma_cube", position: new Vec3(3.5, 48, 0.5), isValid: true, health: 16 } };
    const bot = makeBot(world, ME48, { biome: "crimson_forest", entities }), counter = { goto: 0 };
    const res = await barterStep(bot, makeCtx({ _plannerPiglinScout: { slot: 0, ring: 0 } }, counter));
    assert.equal(res.reason, "combat-yield"); assert.ok(res.message.includes("far piglin"));
    assert.equal(bot.digCalls, 0); assert.equal(counter.goto, 0);
  });
  it("3-base: N and W ladder descents are symmetric", async () => {
    const w = await ladder({ directCarveStep }, WEST), n = await ladder({ directCarveStep }, { dx: 0, dz: -1 });
    assert.equal(w.y, 37); assert.equal(n.y, 37); assert.equal(w.steps, n.steps); assert.ok(w.steps >= 11);
  });
  it("3a: single barterStep tick after direct-carve-dig keeps digCalls <= 2 (never 4)", async () => {
    const world = fillBox({}, -40, 15, 43, 47, -10, 15, "basalt");
    const items = [{ name: "stone_pickaxe", count: 1, durabilityUsed: 0, maxDurability: 131, type: 1 }, { name: "gold_ingot", count: 1, type: 1 }];
    const piglin = { id: 1, name: "piglin", position: new Vec3(-8.5, 38, 0.5), isValid: true, health: 16 };
    const bot = makeBot(world, ME48, { biome: "crimson_forest", entities: { 1: piglin }, digMode: "throw", items });
    const res = await barterStep(bot, makeCtx({ _plannerPiglinScout: { slot: 0, ring: 0 } }, { goto: 0 }));
    assert.equal(res.reason, "far-piglin-homing-fail");
    assert.ok(bot.digCalls >= 1 && bot.digCalls <= 2, `digCalls=${bot.digCalls}`);
  });
});
describe("[QA-4] in-memory mutant negative controls (baseline PASS -> mutant FAIL)", () => {
  watchWarnings();
  it("QA-4a travel.js:244 constant hazard breaks the 1-base carveStalls predicate", async () => {
    const orig = await dryScout({ scoutStep }), mut = await dryScout(await import(`${NETHER_URL}travel.js?qa-mutant=travel`));
    assert.equal(orig.cause, "carveStalls"); assert.equal(banCause(orig.course), "carveStalls");
    assert.equal(mut.cause, "hazard"); assert.notEqual(mut.cause, "carveStalls");
  });
  it("QA-4b direct-carve.js:70 ny<=46 breaks the 2-base y=48 -> 37 ladder predicate", async () => {
    const orig = await ladder({ directCarveStep }, WEST), mut = await ladder(await import(`${NETHER_URL}direct-carve.js?qa-mutant=dc`), WEST);
    assert.ok(orig.steps >= 11 && orig.y === 37);
    assert.ok(!(mut.steps >= 11 && mut.y === 37), `mutant steps=${mut.steps} y=${mut.y}`);
  });
  it("QA-4c barter.js:335 unconditional blocked breaks the 3-base fails=3 -> scoutStep predicate", async () => {
    const orig = await runFarFail3({ barterStep }), mut = await runFarFail3(await import(`${NETHER_URL}barter.js?qa-mutant=barter`));
    assert.equal(orig.res.reason, "piglin-scout"); assert.equal(mut.res.reason, "far-piglin-homing-fail");
    assert.ok(!(mut.res.reason === "piglin-scout" && mut.counter.goto <= 2));
  });
});
describe("[QA-5] pinned git audit, pins, CombatReflex prototype, DAG, seeds, hygiene", () => {
  watchWarnings();
  const PIN_A = "90bfedd", PIN_B = "adeeb55", PIN_C = "875ed33";
  const git = (args) => execFileSync("git", args, { cwd: REPO_DIR, encoding: "utf8" });
  const stat = (a, b, p) => git(["diff", "--numstat", a, b, "--", p]).trim();
  const lineCount = (text) => (text.match(/\n/g) || []).length;
  const wcFile = (p) => lineCount(fs.readFileSync(path.join(REPO_DIR, p), "utf8"));
  it("QA-5 pins resolve to fixed commit hashes", () => {
    assert.equal(git(["rev-parse", "--verify", `${PIN_A}^{commit}`]).trim(), "90bfedd6ed4077ac58704dd51a10595df209dc19");
    assert.equal(git(["rev-parse", "--verify", `${PIN_B}^{commit}`]).trim(), "adeeb5525052dab341af872cf61bde7aadcc1539");
    assert.equal(git(["rev-parse", "--verify", `${PIN_C}^{commit}`]).trim(), "875ed331b25c8a1277cbd27fd9f6bdf1b7fb1be2");
  });
  it("QA-5 exactly 4 changed src files and pinned file shapes", () => {
    const rows = git(["diff", "--numstat", PIN_A, PIN_B, "--", "agent/src/"]).trim().split("\n").filter(Boolean).map((l) => l.split("\t")[2]).sort();
    assert.deepEqual(rows, ["agent/src/stages/nether/barter.js", "agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/piglin-homing.js", "agent/src/stages/nether/travel.js"]);
    const dc = "agent/src/stages/nether/direct-carve.js";
    assert.equal(lineCount(git(["show", `${PIN_A}:${dc}`])), 180); assert.equal(lineCount(git(["show", `${PIN_B}:${dc}`])), 180);
    const dcSrc = fs.readFileSync(path.join(REPO_DIR, dc), "utf8");
    assert.equal((dcSrc.match(/^import /gm) || []).length, 5); assert.equal(/pathfinder|goals|scoutGoto/.test(dcSrc), false);
    const travel = "agent/src/stages/nether/travel.js";
    assert.equal(lineCount(git(["show", `${PIN_A}:${travel}`])), 496); assert.equal(lineCount(git(["show", `${PIN_B}:${travel}`])), 496);
    const barter = "agent/src/stages/nether/barter.js";
    assert.equal(lineCount(git(["show", `${PIN_A}:${barter}`])), 377); assert.equal(lineCount(git(["show", `${PIN_B}:${barter}`])), 377);
    const homing = "agent/src/stages/nether/piglin-homing.js", homingSrc = fs.readFileSync(path.join(REPO_DIR, homing), "utf8");
    assert.equal(lineCount(git(["show", `${PIN_B}:${homing}`])), 95); assert.ok(lineCount(git(["show", `${PIN_B}:${homing}`])) <= 120);
    assert.equal(/^(let|var)\s/m.test(homingSrc), false);
    const homingImports = homingSrc.match(/^import .*$/gm) || [];
    assert.equal(homingImports.length, 1); assert.ok(homingImports[0].includes("./biome-exit.js"));
  });
  it("QA-5 zero diff for protected files, frozen cores, combat, tests", () => {
    const zeros = [["agent/src/stages/nether/biome-exit.js", 148], ["agent/src/stages/nether/barter-retreat.js", 100], ["agent/src/stages/nether/cavern-escape.js", 196], ["agent/src/stages/nether/expedition.js", 214], ["agent/src/stages/nether/gold-route.js", 199], ["agent/src/stages/nether/equipment.js", null], ["agent/src/stages/nether/nether-survival.js", 348], ["agent/src/planner/goal-planner.js", 2561], ["agent/src/planner/magma-standoff.js", 106], ["agent/src/combat-reflex.js", 1386]];
    for (const [file, lines] of zeros) {
      assert.equal(stat(PIN_A, PIN_B, file), "", `unexpected diff in ${file}`);
      if (lines !== null) assert.equal(wcFile(file), lines, `line count drift in ${file}`);
    }
    assert.equal(stat(PIN_A, PIN_B, "agent/src/combat/"), ""); assert.equal(stat(PIN_A, PIN_B, "agent/test/"), "");
    for (const file of ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"]) {
      assert.equal(stat(PIN_A, PIN_B, file), "", `unexpected diff in ${file}`);
      assert.equal(stat(PIN_C, PIN_B, file), "", `unexpected frozen diff in ${file}`);
    }
  });
  it("QA-5 CombatReflex prototype is 165/165 with pinned sha256", async () => {
    const { CombatReflex } = await import("../src/combat-reflex.js");
    const names = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(names.length, 165);
    assert.equal(crypto.createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
  });
  it("QA-5 nether import DAG has zero cycles", () => {
    const files = fs.readdirSync(NETHER_DIR).filter((f) => f.endsWith(".js")), full = new Set(files.map((f) => path.join(NETHER_DIR, f)));
    const graph = new Map();
    for (const f of files) {
      const file = path.join(NETHER_DIR, f), src = fs.readFileSync(file, "utf8"), deps = [];
      for (const m of src.matchAll(/(?:from|import)\s+["']([^"']+)["']/g)) {
        if (!m[1].startsWith(".")) continue;
        let resolved = path.resolve(NETHER_DIR, m[1]);
        if (!resolved.endsWith(".js")) resolved += ".js";
        if (full.has(resolved)) deps.push(resolved);
      }
      graph.set(file, deps);
    }
    const colors = new Map(), cycles = [], stack = [];
    const visit = (n) => {
      colors.set(n, 1); stack.push(n);
      for (const d of graph.get(n) || []) {
        if (colors.get(d) === 1) cycles.push([...stack.slice(stack.indexOf(d)), d]);
        else if (!colors.has(d)) visit(d);
      }
      stack.pop(); colors.set(n, 2);
    };
    for (const n of graph.keys()) if (!colors.has(n)) visit(n);
    assert.deepEqual(cycles, []);
  });
  it("QA-5 zero hardcoded seed coordinate pairs in agent/src", () => {
    const pairs = [[-55, -59], [-60, -63], [-45, -43], [-51, -50], [-47, -58], [-75, -76], [570, 4], [54, -67]];
    const scan = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? scan(path.join(dir, e.name)) : e.name.endsWith(".js") ? [path.join(dir, e.name)] : []);
    const hits = [];
    for (const file of scan(path.join(AGENT_DIR, "src"))) {
      const src = fs.readFileSync(file, "utf8");
      for (const [a, b] of pairs) if (new RegExp(`${a}\\s*,\\s*${b}`).test(src)) hits.push(`${path.relative(REPO_DIR, file)}:${a},${b}`);
    }
    assert.deepEqual(hits, []);
  });
  it("QA-5 test self hygiene: <=500 lines, clean EOF, no timer, no skip modifiers, no sliding refs", () => {
    const src = fs.readFileSync(TEST_FILE, "utf8"), lines = (src.match(/\n/g) || []).length;
    assert.ok(lines <= 500, `test has ${lines} lines`);
    assert.ok(src.endsWith("\n")); assert.ok(!src.endsWith("\n\n"));
    assert.equal(src.includes("setTimeout" + "("), false);
    assert.equal(src.includes("server/" + "speedrun1"), false);
    assert.equal(src.includes('"' + "HE" + 'AD"'), false);
    const banned = [["sk", "ip"], ["to", "do"], ["on", "ly"]].map((a) => a.join(""));
    assert.equal(new RegExp("\\." + banned.join("|") + "\\s*\\(").test(src), false);
  });
});
