// m2s31-qa independent adversarial suite for pinned range 0cb73f1..8473b37 (TEMP_SAME_FAMILY_QA)
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root), nether = new URL("stages/nether/", src);
const read = (u) => readFileSync(u, "utf8"), lines = (s) => s.split("\n").length - 1;
const BASE = 1_900_000_000_000;
const travelFile = new URL("travel.js", nether), barterFile = new URL("barter.js", nether), homingFile = new URL("piglin-homing.js", nether);
const travelSrc = read(travelFile), barterSrc = read(barterFile), homingSrc = read(homingFile);

function at(now, fn) { const real = Date.now; Date.now = () => now; try { return fn(); } finally { Date.now = real; } }
function collect(run) {
  const errors = [];
  return run(async (label, fn) => { try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); } }).then(() => { if (errors.length) assert.fail(errors.join("\n")); });
}
const actionsUrl = (() => {
  const real = new URL("actions.js", src).href;
  const shim = `import { executeAction as real } from ${JSON.stringify(real)};export const executeAction = async (bot, action, mcData) => { if (typeof globalThis.__QA_EXEC === "function") return await globalThis.__QA_EXEC(bot, action, mcData); return await real(bot, action, mcData); };`;
  return "data:text/javascript;base64," + Buffer.from(shim).toString("base64");
})();
function urlOf(file, code, overrides = {}) {
  const body = code.replace(/from "([^"]+)"/g, (_, spec) => {
    if (overrides[spec]) return 'from "' + overrides[spec] + '"';
    if (spec === "../../actions.js") return 'from "' + actionsUrl + '"';
    if (spec.startsWith(".")) return 'from "' + new URL(spec, file).href + '"';
    return 'from "' + import.meta.resolve(spec) + '"';
  });
  return "data:text/javascript;base64," + Buffer.from(body + "\n//# sourceURL=" + file.pathname.split("/").pop()).toString("base64");
}
async function instrument(file, edits = [], overrides = {}) {
  let code = read(file);
  for (const [from, to] of edits) { assert.equal(code.split(from).length, 2, "unique mutant site " + from.slice(0, 50)); code = code.replace(from, () => to); }
  return import(urlOf(file, code, overrides));
}
const travelUrl = urlOf(travelFile, travelSrc), travel = await import(travelUrl);
const barterUrl = urlOf(barterFile, barterSrc, { "./travel.js": travelUrl }), barter = await import(barterUrl);
const homing = await import(homingFile.href);

const setExec = (fn) => { globalThis.__QA_EXEC = fn; };
const noRoute = async () => ({ ok: false, message: "no path" });
const pig = (id, x, y, z, extra = {}) => ({ id, name: "piglin", type: "mob", position: new Vec3(x, y, z), height: 1.8, health: 20, isValid: true, metadata: {}, ...extra });
const flat = (x, y, z) => (y <= 55 ? "netherrack" : "air");
function mkBot({ tile = flat, atp = [0.5, 56, 0.5], biomeOf = () => "nether_wastes", entities = {} } = {}) {
  const mined = new Set(), digs = [], equips = [], ents = { ...entities };
  const items = [{ name: "stone_pickaxe", maxDurability: 131, durabilityUsed: 0, count: 1, slot: 0 }, { name: "iron_pickaxe", maxDurability: 250, durabilityUsed: 0, count: 1, slot: 1 }, { name: "gold_ingot", count: 1, slot: 2 }];
  const bot = Object.assign(new EventEmitter(), {
    entity: { id: 1, position: new Vec3(...atp), height: 1.8, onGround: true, metadata: [0] },
    game: { dimension: "the_nether" }, entities: ents, health: 20, food: 20, heldItem: items[0],
    inventory: { items: () => items, slots: [] }, registry: { blocksByName: {}, biomes: {} },
    world: { getColumnAt: (p) => ({ getBiome: () => biomeOf(Math.floor(p?.x ?? atp[0]), Math.floor(p?.y ?? atp[1]), Math.floor(p?.z ?? atp[2])) }), height: 128 },
    blockAt(pos) {
      const x = Math.floor(Number(pos.x)), y = Math.floor(Number(pos.y)), z = Math.floor(Number(pos.z)), k = `${x},${y},${z}`;
      const raw = mined.has(k) ? "air" : tile(x, y, z), name = raw == null ? "air" : raw, solid = !/^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/.test(name);
      return { position: new Vec3(x, y, z), name, biome: biomeOf(x, y, z), boundingBox: solid ? "block" : "empty", diggable: solid, waterlogged: false };
    },
    async dig(block) { const p = block.position; digs.push({ x: p.x, y: p.y, z: p.z, name: block.name, held: bot.heldItem?.name }); mined.add(`${p.x},${p.y},${p.z}`); },
    async equip(it) { equips.push(it?.name); bot.heldItem = it; },
    lookAt: async () => {}, clearControlStates: () => {}, setControlState: () => {},
    pathfinder: { movements: { canDig: true }, goal: null, setGoal(g) { this.goal = g; } },
  });
  bot.findBlock = () => null; bot.findBlocks = () => [];
  const state = {};
  const ctx = { state, snapshot: { dimension: "the_nether", hp: 20, food: 20, armor: { hasGoldHelmet: true }, inventory: { exact: { gold_ingot: 1 } }, fireResistance: {} }, log: () => {}, gotoBudget: { count: 0, max: 2 } };
  return { bot, ctx, state, digs, equips, items, ents };
}

async function qa1Base() {
  const w = mkBot(); w.ents[77] = pig(77, 10.5, 44, 0.5);
  assert.equal(barter.nearestCalmPiglin(w.bot, 18, w.state), null, "1-base nearestCalmPiglin must stay null for dH=10 dy=-12");
  const far = homing.findFarCalmPiglin(w.bot, w.state, BASE, { isCalm: barter.isCalmAdultPiglin, isBanned: () => false, isSpooked: () => false });
  assert.equal(far?.id, 77, "1-base findFarCalmPiglin must select the vertical calm piglin");
  let seen = null, canDigDuring = null;
  setExec(async (b, a) => { if (a.type === "goto") { seen = a; canDigDuring = b.pathfinder.movements.canDig; b.entity.position = new Vec3(a.x, a.y + 1, a.z); return { ok: true }; } return { ok: false }; });
  const r = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  assert.equal(r.status, "acted", "1-base barter status " + r.status + "/" + r.reason);
  assert.equal(r.reason, "far-piglin-homing", "1-base barter reason " + r.reason);
  assert.equal(seen?.allowWet, false, "1-base far goto allowWet:false " + JSON.stringify(seen));
  assert.equal(canDigDuring, false, "1-base far goto must run with canDig=false");
  assert.equal(w.bot.pathfinder.movements.canDig, true, "1-base canDig must be restored after goto");
  const s = mkBot({ tile: () => "air" }); s.ents[77] = pig(77, 10.5, 44, 0.5); s.ents[90] = { id: 90, name: "zombified_piglin", position: new Vec3(11.5, 44, 0.5), health: 20, isValid: true };
  const sActs = []; setExec(async (b, a) => { sActs.push(a); return noRoute(); });
  const rs = await at(BASE, () => barter.barterStep(s.bot, s.ctx));
  assert.notEqual(rs.reason, "far-piglin-homing", "1-base piglin spooked by zombified_piglin <=8m must not be homed: " + rs.status + "/" + rs.reason);
  assert.ok(!sActs.some((a) => a.type === "goto" && Math.abs(Number(a.y) - 44) <= 1), "1-base spooked must never goto piglin level y=44: " + JSON.stringify(sActs.map((a) => [a.type, a.y])));
  const low = mkBot(); low.ents[78] = pig(78, 10.5, 32, 0.5);
  assert.equal(homing.findFarCalmPiglin(low.bot, low.state, BASE, { isCalm: barter.isCalmAdultPiglin, isBanned: () => false, isSpooked: () => false }), null, "1-base y=32 lava piglin must be rejected");
  const c = mkBot(); c.ents[77] = pig(77, 10.5, 44, 0.5); c.bot._combatReflex = { _blocking: true };
  const cActs = []; setExec(async (b, a) => { cActs.push(a); return { ok: true }; });
  const rc = await at(BASE, () => barter.barterStep(c.bot, c.ctx));
  assert.equal(rc.status, "blocked", "1-base combat status " + rc.status + "/" + rc.reason);
  assert.equal(rc.reason, "combat-yield", "1-base combat reason " + rc.reason);
  assert.equal(cActs.length, 0, "1-base combat must perform 0 actions");
  assert.equal(c.digs.length, 0, "1-base combat must perform 0 digs");
}
async function qa1a() {
  const w = mkBot(); w.ents[77] = pig(77, 0.5, 44, 0.5);
  const far = homing.findFarCalmPiglin(w.bot, w.state, BASE, { isCalm: barter.isCalmAdultPiglin, isBanned: () => false, isSpooked: () => false });
  assert.ok(far && far.id === 77, "1a findFarCalmPiglin must return piglin directly below dH=0 (piglin-homing.js:35): got " + (far?.id ?? null));
}
async function qa1b() {
  const wallTile = (x, y, z) => (x === 0 && z === 0 && (y === 56 || y === 57)) ? "air" : (y <= 57 ? "netherrack" : "air");
  const w = mkBot({ tile: wallTile }); w.ents[77] = pig(77, 0.5, 44, 0.5);
  const acts = []; setExec(async (b, a) => { acts.push(a); return noRoute(); });
  const r = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  assert.equal(r.reason, "far-piglin-homing", "1b barterStep must homing-carve instead of falling to scout (barter.js:50,335): " + r.status + "/" + r.reason + " " + (r.message || ""));
  assert.ok(Number(r.carved) >= 1 && w.digs.length >= 1, "1b carved>=1: " + r.carved + " digs=" + JSON.stringify(w.digs.map((d) => [d.x, d.y, d.z])));
  assert.ok(w.digs.every((d) => d.held === "stone_pickaxe") && w.items[1].durabilityUsed === 0, "1b stone_pickaxe only, 0 iron_pickaxe");
}

async function qa2a1() {
  const w = mkBot(); const p = pig(55, 20.5, 48, 0.5); w.ents[55] = p;
  setExec(async (b, a) => { if (a.type === "goto") { p.position.x = 18.0; return { ok: true }; } return noRoute(); });
  const r = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  const fails = homing.farPiglinFailCount(w.state._plannerPiglinScout, p, BASE);
  assert.ok(fails >= 1 || (r.reason === "far-piglin-homing" && Number(r.carved || 0) >= 1), "2a(i) piglin-moved goto accepted as homing (barter.js:335): fails=" + fails + " reason=" + r.reason + " carved=" + r.carved);
}
async function qa2a2() {
  const w = mkBot(); const p = pig(55, 20.5, 48, 0.5); w.ents[55] = p;
  setExec(async (b, a) => { if (a.type === "goto") { b.entity.position = new Vec3(-0.5, 56, 0.5); return { ok: true }; } return noRoute(); });
  const r = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  const fails = homing.farPiglinFailCount(w.state._plannerPiglinScout, p, BASE);
  assert.ok(fails >= 1 || (r.reason === "far-piglin-homing" && Number(r.carved || 0) >= 1), "2a(ii) retreating goto accepted as homing (barter.js:335): fails=" + fails + " reason=" + r.reason + " carved=" + r.carved);
}
async function qa2b() {
  assert.ok(Math.hypot(16, 3) > 16 && Math.hypot(15, 3) <= 16, "2b setup distances bot->piglin 16.28m and piglin->ore 15.3m");
  const tile = (x, y, z) => { if (y <= 47) return "netherrack"; if (x === 0 && z === 0 && (y === 48 || y === 49)) return "air"; if (x === 1 && z === 0 && (y === 48 || y === 49)) return "nether_gold_ore"; if (((x === -1 && z === 0) || (x === 0 && (z === 1 || z === -1))) && (y === 48 || y === 49)) return "lava"; return "air"; };
  const w = mkBot({ tile, atp: [0.5, 48, 0.5] }); w.ents[55] = pig(55, 16.5, 45, 0.5);
  const acts = []; setExec(async (b, a) => { acts.push(a); return noRoute(); });
  await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  const oreDigs = w.digs.filter((d) => d.name === "nether_gold_ore").length + acts.filter((a) => a.type === "dig" && a.x === 1 && a.z === 0 && (a.y === 48 || a.y === 49)).length;
  assert.equal(oreDigs, 0, "2b nether_gold_ore 15.3m from piglin must never be dug (barter.js:335 forbidGoldOre guard): digs=" + JSON.stringify(w.digs.map((d) => [d.x, d.y, d.z, d.name])));
}
async function qa2c1() {
  const w = mkBot({ tile: (x, y, z) => (y <= 55 ? "lava" : "air") }); const p = pig(66, 20.5, 48, 0.5); w.ents[66] = p;
  let first = true; setExec(async (b, a) => { if (a.type === "goto" && first) { first = false; b.entity.position = new Vec3(10.5, 56, 0.5); return { ok: true }; } return noRoute(); });
  const r1 = await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  const course = w.state._plannerPiglinScout;
  assert.equal(r1.reason, "far-piglin-homing", "2c(i) setup partial progress " + r1.status + "/" + r1.reason);
  assert.ok(course._lastTraderPos && Math.abs(course._lastTraderPos.x - 20.5) < 0.01, "2c(i) setup _lastTraderPos at piglin: " + JSON.stringify(course._lastTraderPos));
  for (let i = 2; i <= 4; i += 1) await at(BASE + i * 1000, () => barter.barterStep(w.bot, w.ctx));
  assert.equal(homing.farPiglinBlocked(course, p, BASE + 4000), true, "2c(i) setup far piglin banned after 3 fails");
  assert.equal(course._lastTraderPos ?? null, null, "2c(i) ban must clear course._lastTraderPos (piglin-homing.js:57 / barter.js:335): still " + JSON.stringify(course._lastTraderPos));
}
async function qa2c2() {
  const w = mkBot({ tile: (x, y, z) => (y <= 55 ? "obsidian" : "air") }); w.ents[66] = pig(66, 20.5, 48, 0.5);
  delete w.ctx.gotoBudget;
  const gotos = []; setExec(async (b, a) => { if (a.type === "goto") { gotos.push(a); return { ok: false, message: "goal superseded" }; } return noRoute(); });
  await at(BASE, () => barter.barterStep(w.bot, w.ctx));
  assert.ok(gotos.length <= 2, "2c(ii) missing ctx.gotoBudget leaks goto budget (barter.js:337 / travel.js:201): gotoCalls=" + gotos.length);
}

async function qa3Base() {
  const biomeX = (x) => (x <= 10 ? "nether_wastes" : "basalt_deltas");
  const w = mkBot({ biomeOf: biomeX }), me = { x: 0.5, y: 56, z: 0.5 };
  assert.equal(homing.piglinBiomeRayPenalty(w.bot, me, 1, 0).hitsNonPiglin, true, "3-base east ray must flag r=12 non-piglin boundary");
  assert.equal(homing.piglinBiomeRayPenalty(w.bot, me, -1, 0).hitsNonPiglin, false, "3-base west ray stays piglin");
  assert.ok(homing.piglinDepthBearingScore(w.bot, { _piglinEntryDir: { dx: -1, dz: 0 } }, me, -1, 0) > homing.piglinDepthBearingScore(w.bot, { _piglinEntryDir: { dx: -1, dz: 0 } }, me, 1, 0), "3-base west depth score must beat east");
  const biomeZ = (x, y, z) => (z >= 11 ? "basalt_deltas" : "nether_wastes");
  const wz = mkBot({ biomeOf: biomeZ });
  assert.ok(homing.piglinDepthBearingScore(wz.bot, { _piglinEntryDir: { dx: 0, dz: -1 } }, me, 0, -1) > homing.piglinDepthBearingScore(wz.bot, { _piglinEntryDir: { dx: 0, dz: -1 } }, me, 0, 1), "3-base north depth score must beat south (N/W symmetry)");
  assert.equal(homing.piglinBiomeRayPenalty(wz.bot, me, 0, 1).hitsNonPiglin, true, "3-base south ray flags non-piglin");
  assert.equal(homing.piglinBiomeRayPenalty(wz.bot, me, 0, -1).hitsNonPiglin, false, "3-base north ray clean");
  const w3 = mkBot({ biomeOf: biomeX });
  w3.state._plannerScoutCourse = { slot: 0, ring: 0, piglinMarchDir: { dx: 1, dz: 0 } };
  const gotos = []; setExec(async (b, a) => { if (a.type === "goto") { gotos.push(a); return { ok: true }; } return noRoute(); });
  const r = await at(BASE, () => travel.scoutStep(w3.bot, w3.ctx, { label: "piglin" }));
  assert.ok(gotos.length >= 1, "3-base bearing rotation must attempt a goto: " + r.status + "/" + r.reason);
  assert.ok(gotos.every((g) => g.x - 0.5 < 6 && Math.abs(g.z - 0.5) > Math.abs(g.x - 0.5)), "3-base bearing rotation must skip east non-piglin boundary: " + JSON.stringify(gotos.map((g) => [g.x, g.y, g.z])));
}
async function qa3a1() {
  const wallTile = (x, y, z) => (x === 0 && z === 0 && (y === 56 || y === 57)) ? "air" : (y <= 57 ? "netherrack" : "air");
  const biomeX = (x) => (x <= 10 ? "nether_wastes" : "basalt_deltas");
  const w = mkBot({ tile: wallTile, biomeOf: biomeX });
  w.state._plannerScoutCourse = { slot: 0, ring: 0, piglinMarchDir: { dx: 1, dz: 0 }, pfTimeoutStreak: [BASE - 1000, BASE - 500] };
  setExec(async () => noRoute());
  const r = await at(BASE, () => travel.scoutStep(w.bot, w.ctx, { label: "piglin" }));
  assert.equal(r.status, "acted", "3a(i) setup carve must act: " + r.status + "/" + r.reason);
  assert.ok(w.digs.every((d) => !(d.x > 0)), "3a(i) piglin scout carved east toward r=12 basalt_deltas boundary (travel.js:131-132,239,241): digs=" + JSON.stringify(w.digs.map((d) => [d.x, d.y, d.z])));
}
async function qa3a2() {
  const tile = (x, y, z) => (y <= 55 ? "netherrack" : ((x === 1 && z === 0 && (y === 56 || y === 57)) ? "netherrack" : "air"));
  const biomeX = (x) => (x <= 10 ? "nether_wastes" : "basalt_deltas");
  const w = mkBot({ tile, biomeOf: biomeX });
  const course = { slot: 0, ring: 0, piglinMarchDir: null };
  w.state._plannerScoutCourse = course;
  const gotos = []; setExec(async (b, a) => { if (a.type === "goto") { gotos.push(a); return { ok: false, message: "pathfinder timeout" }; } return noRoute(); });
  const r = await at(BASE, () => travel.scoutStep(w.bot, w.ctx, { label: "piglin", preferredDir: { dx: 1, dz: 0 } }));
  assert.ok(gotos.length >= 1, "3a(ii) setup scoutGoto timeout branch: " + r.status + "/" + r.reason);
  assert.ok(w.digs.every((d) => !(d.x > 0)), "3a(ii) pfFail carved east toward boundary (travel.js:364-365): digs=" + JSON.stringify(w.digs.map((d) => [d.x, d.y, d.z])));
  assert.ok(!(course.piglinMarchDir && course.piglinMarchDir.dx === 1 && course.piglinMarchDir.dz === 0), "3a(ii) pfFail must not set piglinMarchDir east (travel.js:367): " + JSON.stringify(course.piglinMarchDir));
}
async function qa3b1() {
  const w = mkBot({ tile: () => "air" }); const course = { slot: 0, ring: 0 }; w.state._plannerScoutCourse = course;
  setExec(async () => noRoute());
  for (let i = 0; i < 3; i += 1) await at(BASE + i, () => travel.scoutStep(w.bot, w.ctx, { label: "piglin" }));
  assert.ok(Number(course._piglinQuietSectors || 0) < 3, "3b(i) same-cell ticks must not count quiet sectors (travel.js:132,204): " + course._piglinQuietSectors);
}
async function qa3b2() {
  const w = mkBot({ tile: () => "air" }); const course = { slot: 0, ring: 0 }; w.state._plannerScoutCourse = course;
  setExec(async () => noRoute());
  const pts = [[0.5, 56, 0.5], [-10.5, 56, 0.5], [-20.5, 56, 0.5]];
  for (let i = 0; i < 3; i += 1) {
    w.bot.entity.position = new Vec3(...pts[i]);
    w.ents[100 + i] = i === 0 ? pig(100, pts[i][0] + 8, 56, pts[i][2], { health: 0, isValid: true }) : pig(100 + i, pts[i][0] - 8, 56, pts[i][2], { isBaby: true });
    await at(BASE + i, () => travel.scoutStep(w.bot, w.ctx, { label: "piglin" }));
  }
  assert.ok(Number(course._piglinQuietSectors || 0) >= 3, "3b(ii) dead/baby piglin must not reset quiet sectors (travel.js:132,204): " + course._piglinQuietSectors);
}

function probe1Base(h) {
  const w = mkBot(); w.ents[77] = pig(77, 10.5, 44, 0.5);
  assert.equal(barter.nearestCalmPiglin(w.bot, 18, w.state), null, "1-base nearestCalmPiglin null");
  assert.equal(h.findFarCalmPiglin(w.bot, w.state, BASE, { isCalm: barter.isCalmAdultPiglin, isBanned: () => false, isSpooked: () => false })?.id, 77, "1-base vertical piglin selected");
}
function probe3Base(h) {
  const biomeX = (x) => (x <= 10 ? "nether_wastes" : "basalt_deltas");
  const w = mkBot({ biomeOf: biomeX }), me = { x: 0.5, y: 56, z: 0.5 };
  assert.equal(h.piglinBiomeRayPenalty(w.bot, me, 1, 0).hitsNonPiglin, true, "3-base non-piglin boundary flagged");
  assert.ok(h.piglinDepthBearingScore(w.bot, { _piglinEntryDir: { dx: -1, dz: 0 } }, me, -1, 0) > h.piglinDepthBearingScore(w.bot, { _piglinEntryDir: { dx: -1, dz: 0 } }, me, 1, 0), "3-base west > east");
}
function probeFarHoming(b) {
  const w = mkBot({ tile: () => "air" }); w.ents[77] = pig(77, 10.5, 44, 0.5);
  setExec(async (bb, a) => { if (a.type === "goto") { bb.entity.position = new Vec3(a.x, a.y + 1, a.z); return { ok: true }; } return noRoute(); });
  return at(BASE, () => b.barterStep(w.bot, w.ctx)).then((r) => {
    assert.equal(r.status, "acted", "1-base barter far status " + r.status + "/" + r.reason);
    assert.equal(r.reason, "far-piglin-homing", "1-base barter far reason " + r.reason);
  });
}

describe("m2s31-qa", () => {
  const warnings = [], listen = (w) => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => { await flush(); process.removeListener("warning", listen); assert.deepEqual(warnings, []); });

  it("[QA-1] piglin-homing + barter base controls, attack 1a (dH=0 vertical), attack 1b (farCardinalDryDir {0,0})", async () => collect(async (check) => {
    await check("1-base vertical far homing + spook/y32/combat controls", qa1Base);
    await check("1a findFarCalmPiglin vertical dH=0 (piglin-homing.js:35)", qa1a);
    await check("1b barter far homing carve with 4-side walls (barter.js:50,335)", qa1b);
  }));

  it("[QA-2] barter.js:335-337 gotoOk moved-piglin/retreat, 15.3m gold ore guard, ban _lastTraderPos, goto budget", async () => collect(async (check) => {
    await check("2a(i) piglin-moved goto must not count as homing", qa2a1);
    await check("2a(ii) retreating bot goto must not count as homing", qa2a2);
    await check("2b nether_gold_ore at 15.3m from piglin must never be dug", qa2b);
    await check("2c(i) far-piglin ban must clear course._lastTraderPos", qa2c1);
    await check("2c(ii) missing ctx.gotoBudget must keep gotoCalls <= 2", qa2c2);
  }));

  it("[QA-3] travel.js base bearing symmetry, attack 3a (r=12 boundary leak), attack 3b (quiet sectors ticks + dead/baby)", async () => collect(async (check) => {
    await check("3-base depth bearing W>E and N>S symmetry + rotation skips east", qa3Base);
    await check("3a(i) piglinMarchDir east must not carve into basalt_deltas boundary", qa3a1);
    await check("3a(ii) pfFail carve must not dig/set east into boundary", qa3a2);
    await check("3b(i) same-cell ticks must not count as 3 quiet sectors", qa3b1);
    await check("3b(ii) dead/baby piglin must not reset quiet-sector count", qa3b2);
  }));

  it("[QA-4] three in-memory mutants (baseline PASS -> mutant FAIL)", async () => collect(async (check) => {
    await check("4a findFarCalmPiglin -> return null breaks 1-base vertical homing", async () => {
      probe1Base(homing);
      const mut = await instrument(homingFile, [["export function findFarCalmPiglin(bot, state, now = Date.now(), opts = {}) {", "export function findFarCalmPiglin() { return null; }\nfunction __qaUnusedFar(bot, state, now = Date.now(), opts = {}) {"]]);
      assert.throws(() => probe1Base(mut), { code: "ERR_ASSERTION" }, "4a mutant must fail 1-base");
    });
    await check("4b piglinBiomeRayPenalty hitsNonPiglin removal breaks 3-base bearing brake", async () => {
      probe3Base(homing);
      const mut = await instrument(homingFile, [["{ result.penalty += nonPenalty; result.hitsNonPiglin = true; }", "{ result.penalty += nonPenalty; }"]]);
      assert.throws(() => probe3Base(mut), { code: "ERR_ASSERTION" }, "4b mutant must fail 3-base");
    });
    await check("4c barter far-piglin-homing branch disabled breaks 1-base barter homing", async () => {
      await probeFarHoming(barter);
      const mut = await instrument(barterFile, [["if (far?.position && findGoldIngot(bot))", "if (false && far?.position && findGoldIngot(bot))"]], { "./travel.js": travelUrl });
      await assert.rejects(() => probeFarHoming(mut), { code: "ERR_ASSERTION" }, "4c mutant must fail 1-base barter");
    });
  }));

  it("[QA-5] pinned audit (git diff 0cb73f1 8473b37 and git diff 875ed33 8473b37), pins, prototype 165/165, DAG, hygiene", async () => {
    const num = gitDiff("0cb73f1", "8473b37", ["--numstat"], ["agent/src/"]).trim().split("\n").map((r) => r.split("\t"));
    assert.deepEqual(num.map((r) => r[2]), ["agent/src/stages/nether/barter.js", "agent/src/stages/nether/piglin-homing.js", "agent/src/stages/nether/travel.js"], "exactly 3 changed src files");
    assert.deepEqual(num.map((r) => `${r[0]}/${r[1]}`), ["3/3", "95/0", "9/9"], "numstat barter 3/3 piglin-homing 95/0 travel 9/9");
    assert.equal(lines(homingSrc), 95, "piglin-homing.js 95 lines"); assert.ok(lines(homingSrc) <= 120, "piglin-homing <= 120");
    assert.equal(lines(barterSrc), 377, "barter.js 377"); assert.equal(lines(travelSrc), 496, "travel.js 496");
    assert.doesNotMatch(homingSrc, /^(?:let|var)\s/m, "piglin-homing 0 top-level let/var");
    assert.equal((homingSrc.match(/^import\s/gm) || []).length, 1, "piglin-homing single import");
    assert.match(homingSrc, /^import .* from "\.\/biome-exit\.js";$/m, "piglin-homing imports ./biome-exit.js");
    const sizes = { "direct-carve.js": 180, "biome-exit.js": 148, "barter-retreat.js": 100, "cavern-escape.js": 196, "expedition.js": 214, "gold-route.js": 199, "nether-survival.js": 348 };
    for (const [name, n] of Object.entries(sizes)) assert.equal(lines(read(new URL(name, nether))), n, name + " " + n);
    assert.equal(lines(read(new URL("planner/goal-planner.js", src))), 2561, "goal-planner 2561");
    assert.equal(lines(read(new URL("planner/magma-standoff.js", src))), 106, "magma-standoff 106");
    assert.equal(lines(read(new URL("combat-reflex.js", src))), 1386, "combat-reflex 1386");
    const dcSrc = read(new URL("direct-carve.js", nether));
    assert.equal((dcSrc.match(/^import\s/gm) || []).length, 5, "direct-carve 5 imports");
    assert.doesNotMatch(dcSrc, /pathfinder|goals|scoutGoto/, "direct-carve 0 pathfinder");
    const untouched = ["agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/equipment.js", "agent/src/stages/nether/nether-survival.js", "agent/src/planner/goal-planner.js", "agent/src/planner/magma-standoff.js", "agent/src/combat-reflex.js", ":(glob)agent/src/combat/**", "agent/test/"];
    assert.equal(gitDiff("0cb73f1", "8473b37", [], untouched), "", "untouched pinned paths changed in 0cb73f1..8473b37");
    const cores = ["progression", "selftest", "insurance"].map((n) => ":(glob)agent/src/**/" + n + ".js");
    assert.equal(gitDiff("875ed33", "8473b37", [], cores), "", "frozen cores changed since 875ed33");
    assert.equal(gitDiff("0cb73f1", "8473b37", [], cores), "", "frozen cores changed since 0cb73f1");
    const added = gitDiff("0cb73f1", "8473b37", [], ["agent/src/"]).split("\n").filter((s) => /^\+[^+]/.test(s)).map((s) => s.slice(1)).join("\n");
    assert.doesNotMatch(added, /-(?:75|76|70|72|65|62|68|82|81|100|103|107|105|39|66|51|71|73|67)\b|4,54,-67/, "no seed coordinates added");
    const names = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(names.length, 165, "CombatReflex prototype 165");
    assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea", "CombatReflex prototype sha256");
    dag(); hygiene();
  });
});

function dag() {
  const importsOf = (code) => [...code.matchAll(/\b(?:from\s*|(?:import|require)\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);
  const files = new Set(readdirSync(nether).filter((f) => f.endsWith(".js")).map((f) => new URL(f, nether).href)), visited = new Set(), stack = [], cycles = [];
  const visit = (file) => { if (stack.includes(file)) return cycles.push([...stack, file]); if (visited.has(file)) return; stack.push(file); for (const spec of importsOf(read(new URL(file)))) { if (!spec.startsWith(".")) continue; const next = new URL(spec, file).href; if (files.has(next)) visit(next); } stack.pop(); visited.add(file); };
  files.forEach(visit);
  for (const n of ["travel.js", "barter.js", "piglin-homing.js"]) assert.ok(visited.has(new URL(n, nether).href), "DAG visited " + n);
  assert.deepEqual(cycles, [], "nether DAG cycles");
}
function gitDiff(from, to, args = [], paths = []) {
  assert.ok((from === "0cb73f1" && to === "8473b37") || (from === "875ed33" && to === "8473b37"), "pinned git diff pair " + from + " " + to);
  assert.ok(args.length === 0 || args.every((s) => s === "--numstat"), "only numstat allowed");
  return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function hygiene() {
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500 && self.endsWith("\n"), "test <= 500 lines and clean EOF");
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s), "forbidden literal " + s);
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.doesNotMatch(self, /\.(?:skip|todo|only)\s*\(/);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
  assert.match(self, /new EventEmitter\(\)/);
}
