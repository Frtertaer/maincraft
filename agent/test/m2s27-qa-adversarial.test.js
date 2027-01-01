import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import { UtilityGoalPlanner } from "../src/planner/goal-planner.js";
import { isMagmaStandoffIgnored, isMagmaThreatActive, hasMagmaLineOfSight, noteMagmaHurt } from "../src/planner/magma-standoff.js";
import { combatYieldState } from "../src/stages/nether/direct-carve.js";

const root = new URL("../../", import.meta.url), src = new URL("../src/", import.meta.url);
const read = f => readFileSync(new URL(f, src), "utf8"), lines = s => s.split("\n").length - 1;
const T0 = 1_900_000_000_000;
const solidRe = /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire)$/;

function makeBot({ x = 0.5, y = 47, z = 0.5, hp = 20, blocks = null, attack = null } = {}) {
  const slots = Array(46).fill(null), items = [];
  const sword = { name: "iron_sword", count: 1, slot: 36, type: 1, maxDurability: 250, durabilityUsed: 0 };
  const shield = { name: "shield", count: 1, slot: 45, type: 1 };
  slots[36] = sword; slots[45] = shield; items.push(sword);
  const bot = Object.assign(new EventEmitter(), {
    username: "qa", health: hp, food: 20, oxygenLevel: 20, quickBarSlot: 0,
    entity: { id: 1, name: "player", type: "player", position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), onGround: true, height: 1.8, yaw: 0, pitch: 0, eyeHeight: 1.62, isValid: true, metadata: [0] },
    entities: {}, game: { dimension: "the_nether" }, inventory: { slots, items: () => items }, heldItem: sword,
    pathfinder: { movements: {}, goal: null, setGoal(g) { this.goal = g; } },
    blockAt(pos) {
      const bx = Math.floor(Number(pos.x)), by = Math.floor(Number(pos.y)), bz = Math.floor(Number(pos.z));
      const name = blocks ? blocks(bx, by, bz) : (by < 47 ? "netherrack" : "air");
      return { position: new Vec3(bx, by, bz), name, boundingBox: solidRe.test(name) ? "empty" : "block" };
    },
    setControlState() {}, clearControlStates() {}, lookAt: async () => {}, look: async () => {},
    equip: async (item, dest) => { if (dest === "off-hand") slots[45] = { ...item, slot: 45 }; else { const sl = item.slot ?? 36; slots[sl] = { ...item, slot: sl }; bot.heldItem = slots[sl]; } return true; },
    attack: attack || (async () => {}), consume: async () => {}, placeBlock: async () => {}, dig: async () => {}, stopDigging() {}, findBlock: () => null, findBlocks: () => [],
    activateItem() { this._shieldUseActive = true; this.usingHeldItem = true; },
    deactivateItem() { this._shieldUseActive = false; this.usingHeldItem = false; },
  });
  bot._shieldUseActive = false; bot.usingHeldItem = false; bot.entities[1] = bot.entity;
  return bot;
}
const cube = (id, x, y, z, extra = {}) => ({ id, name: "magma_cube", type: "mob", kind: "Hostile mobs", health: 20, hp: 20, isValid: true, position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0), ...extra });
const piglin = (id, x, y, z) => ({ id, name: "zombified_piglin", type: "mob", kind: "Hostile mobs", health: 20, hp: 20, isValid: true, angry: true, hostile: true, position: new Vec3(x, y, z), velocity: new Vec3(0, 0, 0) });
const add = (bot, list) => { for (const e of list) bot.entities[e.id] = e; };
const makeReflex = bot => {
  const r = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  r._blocking = true; bot._shieldUseActive = true; bot.usingHeldItem = true; r._shieldUpAt = r._blockSince = T0 - 1500;
  return r;
};
async function at(now, fn) { const real = Date.now; Date.now = () => now; try { return await fn(); } finally { Date.now = real; } }
function atSync(now, fn) { const real = Date.now; Date.now = () => now; try { return fn(); } finally { Date.now = real; } }
async function tickAt(bot, r, now) {
  const stops = [], orig = r._stopBlock;
  r._stopBlock = function (reason) { stops.push(reason); return orig.call(this, reason); };
  try { await at(now, () => r._tickImpl()); return stops; }
  finally { r._stopBlock = orig; clearTimeout(r._magmaSneakOff); clearTimeout(r._packEscapeTimer); }
}
const snap = (hp = 20) => ({ hp, dim: "the_nether", armor: {}, inventory: { exact: {} } });
const wallAt2 = (bx, by, bz) => (by >= 47 && by <= 48 && bx === 2 && bz === 0 ? "basalt" : (by < 47 ? "netherrack" : "air"));

async function collect(run) {
  const errors = [];
  await run(async (label, fn) => {
    try { await fn(); } catch (e) { if (!(e instanceof assert.AssertionError)) throw e; errors.push(label + " | " + e.message); }
  });
  if (errors.length) assert.fail(errors.join("\n"));
}

async function baseCase() {
  const bot = makeBot(), A = cube(10, 5.8, 47, 0.5), r = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} }), P = new UtilityGoalPlanner();
  add(bot, [A]);
  const sway = phase => { const x = 0.5 + (phase ? 1 : 0); bot.entity.position = new Vec3(x, 47, 0.5); A.position = new Vec3(x + 5.3, 47, 0.5); };
  const state = async (t, phase) => at(T0 + t, async () => {
    sway(phase);
    const stops = await tickAt(bot, r, T0 + t);
    return { t, stops, blocking: r._blocking, reason: P._emergencyReason(snap(20), bot), active: combatYieldState(bot).active, ignored: isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now: T0 + t }) };
  });
  for (const [t, phase] of [[0, 0], [7000, 1]]) {
    const s = await state(t, phase);
    assert.equal(s.blocking, true, `1-base t=${t} reflex blocking`);
    assert.equal(s.reason, "combat-defense", `1-base t=${t} planner combat-defense`);
    assert.equal(s.active, true, `1-base t=${t} carve yield active`);
  }
  const late = await state(8500, 0);
  assert.equal(late.ignored, true, "1-base t=8500 standoff ignored");
  assert.equal(late.blocking, false, "1-base t=8500 reflex releases shield");
  assert.notEqual(late.reason, "combat-defense", "1-base t=8500 planner not combat-defense");
  assert.equal(late.active, false, "1-base t=8500 carve yield inactive");
  for (const [d, hp] of [[3.5, 20], [5.3, 12]]) {
    const b = makeBot({ hp }), c = cube(10, 0.5 + d, 47, 0.5), f = makeReflex(b), pl = new UtilityGoalPlanner();
    add(b, [c]);
    await at(T0, async () => {
      await f._tickImpl();
      assert.equal(f._blocking, true, `1-base d=${d} hp=${hp} immediate shield`);
      assert.equal(pl._emergencyReason(snap(hp), b), "combat-defense", `1-base d=${d} hp=${hp} immediate planner`);
      assert.equal(combatYieldState(b).active, true, `1-base d=${d} hp=${hp} immediate yield`);
    });
  }
}

async function attack1b() {
  const bot = makeBot({ blocks: wallAt2 }), A = cube(20, 3.1, 47, 0.5), B = cube(21, 0.5, 47, 3.5);
  add(bot, [A, B]);
  assert.equal(hasMagmaLineOfSight(bot, bot.entity.position, A), false, "1b cube A must be occluded by 2-block wall");
  const r = makeReflex(bot), stops = await tickAt(bot, r, T0);
  assert.ok(r._blocking === true && !stops.includes("magma-standoff"), "1b shield must remain up: blocking=" + r._blocking + " stops=" + JSON.stringify(stops));
  assert.equal(r._lockedId, 21, "1b target must stay on visible cube B id=21, got " + r._lockedId);
}

async function crawlProbe(mode) {
  const bot = makeBot(), A = cube(10, 6.0, 47, 0.5);
  add(bot, [A]);
  let last;
  for (let i = 0; i < 7; i += 1) {
    const d = 5.5 - 0.3 * i, now = T0 + i * 1400;
    A.position = new Vec3(0.5 + d, 47, 0.5);
    last = await at(now, () => mode === "carve"
      ? { active: combatYieldState(bot).active, d }
      : { ignored: isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now }), active: isMagmaThreatActive(bot, A, { me: bot.entity.position, now }), d });
  }
  return last;
}
function observe4a(val) {
  const bot = makeBot(), A = cube(10, 5.8, 47, 0.5);
  add(bot, [A]); bot._combatReflex = { _lastHurtAt: val };
  atSync(T0, () => isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now: T0 }));
  const pre = atSync(T0 + 8500, () => isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, lastHurtAt: bot._combatReflex._lastHurtAt, now: T0 + 8500 }));
  atSync(T0 + 8600, () => noteMagmaHurt(bot, T0 + 8600));
  const window = [8700, 9700, 10700, 11700, 12600].map(off => {
    const res = atSync(T0 + off, () => isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, lastHurtAt: bot._combatReflex._lastHurtAt, now: T0 + off }));
    return { off, res, size: bot._magmaStandoff.size, val };
  });
  const late = atSync(T0 + 16_800, () => isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, lastHurtAt: bot._combatReflex._lastHurtAt, now: T0 + 16_800 }));
  return { pre, window, late, val };
}
function observe4b() {
  const b1 = makeBot(), C1 = cube(10, 5.8, 47, 0.5);
  add(b1, [C1]); b1._combatReflex = { _lastHurtAt: 0 };
  atSync(T0, () => noteMagmaHurt(b1, T0));
  const ys1 = atSync(T0 + 100, () => combatYieldState(b1));
  const b2 = makeBot(), C2 = cube(10, 5.8, 47, 0.5);
  add(b2, [C2]); b2._combatReflex = { _lastHurtAt: 0 };
  b2._magmaStandoff = new Map([["10", { firstAt: T0 - 9000, lastSeenAt: T0 - 100, botPos: { x: 0.5, y: 47, z: 0.5 }, minCubeToAnchor: 5.3, lastHp: 20 }]]);
  b2._magmaStandoffHurtAt = T0 - 100;
  const ys2 = atSync(T0, () => combatYieldState(b2));
  return { size1: b1._magmaStandoff.size, active1: ys1.active, size2: b2._magmaStandoff.size, active2: ys2.active };
}

async function losBaseCase() {
  const bot = makeBot({ blocks: wallAt2 }), A = cube(10, 5.0, 47, 0.5), P = new UtilityGoalPlanner();
  add(bot, [A]);
  assert.equal(hasMagmaLineOfSight(bot, bot.entity.position, A), false, "3-base 2-block wall occludes");
  assert.notEqual(P._emergencyReason(snap(20), bot), "combat-defense", "3-base occluded cube no planner defense");
  const one = makeBot({ blocks: (x, y, z) => (y === 47 && x === 2 && z === 0 ? "basalt" : (y < 47 ? "netherrack" : "air")) });
  const B = cube(11, 5.0, 47, 0.5); add(one, [B]);
  assert.equal(hasMagmaLineOfSight(one, one.entity.position, B), true, "3-base 1-block parapet visible");
  const open = makeBot(), C = cube(12, 2.5, 47, 0.5); add(open, [C]);
  assert.equal(hasMagmaLineOfSight(open, open.entity.position, C), true, "3-base d<=2.2 close visible");
  const none = makeBot(); none.blockAt = undefined;
  assert.equal(hasMagmaLineOfSight(none, none.entity.position, C), true, "3-base missing blockAt visible");
}

function floorProbe() {
  const floor = (x, y, z) => (y === 49 || y === 48 ? "basalt" : (y < 47 ? "netherrack" : "air"));
  const bot = makeBot({ y: 50, blocks: floor }), c1 = cube(1, 0.5, 47, 0.5), c2 = cube(2, 2.5, 47, 0.5), P = new UtilityGoalPlanner();
  add(bot, [c1, c2]);
  const ledge = makeBot({ y: 50, blocks: (x, y, z) => (y === 49 && x <= 0 ? "basalt" : "air") }), c3 = cube(3, 3.5, 47, 0.5);
  add(ledge, [c3]);
  return {
    los1: hasMagmaLineOfSight(bot, bot.entity.position, c1),
    los2: hasMagmaLineOfSight(bot, bot.entity.position, c2),
    reason: P._emergencyReason(snap(20), bot),
    ledge: hasMagmaLineOfSight(ledge, ledge.entity.position, c3),
  };
}

function fracProbe() {
  const walls = new Map([["2,47,0", "basalt"], ["2,48,0", "basalt"]]), reads = [];
  const bot = makeBot();
  bot.blockAt = p => {
    reads.push([p.x, p.y, p.z]);
    if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || !Number.isInteger(p.z)) return null;
    const name = walls.get(p.x + "," + p.y + "," + p.z) || (p.y < 47 ? "netherrack" : "air");
    return { position: new Vec3(p.x, p.y, p.z), name, boundingBox: solidRe.test(name) ? "empty" : "block" };
  };
  const me = { x: 0.5, y: 47, z: 0.5 }, c = cube(1, 4.5, 47, 0.5);
  return { reads, los: hasMagmaLineOfSight(bot, me, c) };
}

const urlOf = (file, code) => "data:text/javascript;base64," + Buffer.from(code.replace(/(\bfrom\s+["'])([^"']+)/g, (_, prefix, spec) => prefix + (spec.startsWith(".") ? new URL(spec, new URL(file, src)).href : import.meta.resolve(spec)))).toString("base64");
async function mutant(file, edits) {
  let code = read(file);
  for (const [from, to] of edits) { assert.equal(code.split(from).length, 2, "unique mutant site " + from); code = code.replace(from, () => to); }
  return import(urlOf(file, code));
}
async function releaseProbe(api) {
  const bot = makeBot(), A = cube(10, 5.8, 47, 0.5); add(bot, [A]);
  atSync(T0, () => api.isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now: T0 }));
  const res = atSync(T0 + 8500, () => api.isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now: T0 + 8500 }));
  assert.equal(res, true, "standoff release at 8500");
}
async function occludedPlannerProbe(Planner) {
  const bot = makeBot({ blocks: wallAt2 }), A = cube(10, 5.0, 47, 0.5); add(bot, [A]);
  const reason = new Planner()._emergencyReason(snap(20), bot);
  assert.notEqual(reason, "combat-defense", "occluded cube must not trigger combat-defense");
}
async function carveProbe(api) {
  const bot = makeBot(), A = cube(10, 5.8, 47, 0.5); add(bot, [A]);
  assert.equal(atSync(T0, () => api.combatYieldState(bot).active), true, "yield active at t=0");
  assert.equal(atSync(T0 + 8500, () => api.combatYieldState(bot).active), false, "yield inactive after standoff release at 8500");
}

function gitDiff(from, to, args = [], paths = []) {
  assert.ok((from === "76a39c3" || from === "875ed33") && to === "75991a7", "pinned pair");
  assert.ok(args.every(s => s === "--numstat"), "only numstat allowed");
  return execFileSync("git", ["diff", ...args, from, to, "--", ...paths], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}
function pinned() {
  const num = gitDiff("76a39c3", "75991a7", ["--numstat"], ["agent/src/"]).trim().split("\n");
  assert.deepEqual(num.map(s => s.split("\t")[2]), ["agent/src/combat-reflex.js", "agent/src/planner/goal-planner.js", "agent/src/planner/magma-standoff.js", "agent/src/stages/nether/direct-carve.js"]);
  assert.deepEqual(num.map(s => s.split("\t").slice(0, 2).join("/")), ["22/22", "2/2", "106/0", "2/2"]);
  const ms = read("planner/magma-standoff.js"), gp = read("planner/goal-planner.js"), cr = read("combat-reflex.js"), dc = read("stages/nether/direct-carve.js");
  assert.equal(lines(ms), 106); assert.ok(lines(ms) <= 120);
  assert.equal(lines(gp), 2561); assert.equal(lines(cr), 1386); assert.equal(lines(dc), 180);
  assert.doesNotMatch(ms, /^\s*import\s|\b(?:from|import)\s*["']/m); assert.doesNotMatch(ms, /^(?:let|var)\s/m);
  assert.doesNotMatch(dc, /pathfinder|goals|scoutGoto/);
  assert.equal((dc.match(/^import\s/gm) || []).length, 5);
  const untouched = [
    "agent/src/combat/magma-burn.js", "agent/src/combat/shield-eat.js", "agent/src/stages/nether/travel.js", "agent/src/stages/nether/biome-exit.js",
    "agent/src/stages/nether/barter.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-route.js", "agent/src/stages/nether/gold-scan.js",
    "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/tunnel-recovery.js", "agent/src/stages/nether/tunnel-escape.js", "agent/src/stages/nether/nether-survival.js",
    "agent/src/stages/nether/equipment.js", "agent/src/planner/snapshot.js", "agent/src/nether-fortress.js", "agent/src/nether-blaze-farm.js", "agent/src/nether-roof.js", "agent/src/actions.js",
    ":(glob)agent/src/combat/**", ":(glob)agent/src/core/**", ":(glob)agent/src/**/portal*", ":(glob)agent/src/stages/overworld/**", "agent/test/",
  ];
  assert.equal(gitDiff("76a39c3", "75991a7", [], untouched), "", "untouched pinned paths");
  const cores = ["progression", "selftest", "insurance"].map(n => ":(glob)agent/src/**/" + n + ".js");
  assert.equal(gitDiff("875ed33", "75991a7", [], cores), "", "frozen cores from 875ed33");
  assert.equal(gitDiff("76a39c3", "75991a7", [], cores), "", "frozen cores from 76a39c3");
  const added = gitDiff("76a39c3", "75991a7").split("\n").filter(s => /^\+[^+]/.test(s)).map(s => s.slice(1)).join("\n");
  assert.doesNotMatch(added.replace(/\s+/g, ""), /-(?:43|47|59|56|54|48|40|57)\b|4,54,-67/);
  assert.doesNotMatch(added, /size\s*===\s*0/);
  const names = Object.getOwnPropertyNames(CombatReflex.prototype);
  assert.equal(names.length, 165);
  assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
  for (const method of ["constructor", "start", "stop", "_pickBestThreat", "_tickImpl"]) assert.ok(cr.includes("  " + (method === "_tickImpl" ? "async " : "") + method + "("), "facade anchor " + method);
}
function dag() {
  const files = ["combat-reflex.js", ...readdirSync(new URL("combat/", src)).filter(f => f.endsWith(".js")).map(f => "combat/" + f), "planner/magma-standoff.js", ...readdirSync(new URL("stages/nether/", src)).filter(f => f.endsWith(".js")).map(f => "stages/nether/" + f)];
  const urls = new Set(files.map(f => new URL(f, src).href));
  const importsOf = file => [...read(file).matchAll(/\b(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map(m => m[1]);
  const seen = new Set(), stack = [], cycles = [];
  const visit = file => {
    if (stack.includes(file)) return cycles.push([...stack, file]);
    if (seen.has(file)) return;
    stack.push(file);
    for (const spec of importsOf(file)) if (spec.startsWith(".")) { const next = new URL(spec, new URL(file)).href; if (urls.has(next)) visit(next); }
    stack.pop(); seen.add(file);
  };
  files.forEach(f => visit(new URL(f, src).href));
  assert.deepEqual(cycles, [], "static DAG cycles");
  for (const f of files) for (const spec of importsOf(new URL(f, src).href)) {
    const abs = spec.startsWith(".") ? new URL(spec, new URL(f, src)).href : null;
    assert.notEqual(abs, new URL("combat-reflex.js", src).href, f + " must not import facade");
  }
  assert.equal(importsOf(new URL("planner/magma-standoff.js", src).href).length, 0, "magma-standoff imports 0");
}
function hygiene() {
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500 && self.endsWith("\n"), "test size and clean EOF");
  assert.doesNotMatch(self, /[ \t]+\n|\n\n$|\r/);
  for (const s of ["HE" + "AD", "server/" + "speedrun1", "set" + "Timeout("]) assert.ok(!self.includes(s), "forbidden literal " + s);
  assert.doesNotMatch(self, /git\s+diff\s+(?:--\S+\s+)*[0-9a-f]{7,}\s+(?![0-9a-f]{7,}\b)/);
  assert.equal((self.match(/execFileSync\("git"/g) || []).length, 1);
  assert.doesNotMatch(self, /\.(?:skip|todo|only)\s*\(/);
  assert.match(self, /before\(\(\) => process\.on\("warning"/);
  assert.match(self, /process\.removeListener\("warning"/);
}

describe("m2s-27 cross-model adversarial QA", () => {
  const warnings = [], listen = w => warnings.push(w.message);
  before(() => process.on("warning", listen));
  after(async () => {
    await new Promise(setImmediate);
    process.removeListener("warning", listen);
    assert.deepEqual(warnings, []);
  });

  it("[QA-1] magma standoff masking and shield drop attacks 1a/1b/1c + base sync", () => collect(async check => {
    await check("1-base", baseCase);
    await check("1a-i standoff A masks active cube B", async () => {
      const b = makeBot(), A = cube(10, 4.3, 47, 0.5), B = cube(11, 5.1, 47, 0.5); add(b, [A, B]);
      atSync(T0, () => isMagmaStandoffIgnored(b, A, { me: b.entity.position, now: T0 }));
      const r = makeReflex(b), stops = await tickAt(b, r, T0 + 8500);
      assert.ok(r._blocking === true && !stops.includes("magma-standoff"), "1a-i standoff A at 3.8m must not hide active cube B at 4.6m: blocking=" + r._blocking + " stops=" + JSON.stringify(stops));
    });
    await check("1a-i walled A + active cube B", async () => {
      const wb = makeBot({ blocks: wallAt2 }), WA = cube(10, 4.3, 47, 0.5), WB = cube(11, 0.5, 47, 5.1); add(wb, [WA, WB]);
      const wr = makeReflex(wb), stops = await tickAt(wb, wr, T0);
      assert.ok(wr._blocking === true && !stops.includes("magma-standoff"), "1a-i walled A must not hide active cube B: blocking=" + wr._blocking + " stops=" + JSON.stringify(stops));
    });
    await check("1a-ii standoff A masks aggressive zombified_piglin", async () => {
      const pb = makeBot(), PA = cube(10, 4.3, 47, 0.5), ZP = piglin(12, 4.5, 47, 0.5); add(pb, [PA, ZP]);
      atSync(T0, () => isMagmaStandoffIgnored(pb, PA, { me: pb.entity.position, now: T0 }));
      const pr = makeReflex(pb), stops = await tickAt(pb, pr, T0 + 8500);
      assert.ok(pr._blocking === true && !stops.includes("magma-standoff"), "1a-ii standoff A at 3.8m must not hide aggressive zombified_piglin at 4.0m: blocking=" + pr._blocking + " stops=" + JSON.stringify(stops));
    });
    await check("1b hidden cube A target overwrite", attack1b);
    await check("1c blaze under standoff stopBlock", async () => {
      const bot = makeBot(), A = cube(10, 5.8, 47, 0.5);
      const blaze = { id: 30, name: "blaze", type: "mob", kind: "Hostile mobs", health: 20, hp: 20, isValid: true, position: new Vec3(5.5, 47, 0.5), velocity: new Vec3(0, 0, 0) };
      add(bot, [A, blaze]);
      atSync(T0, () => isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now: T0 }));
      const r = makeReflex(bot), stops = await tickAt(bot, r, T0 + 8500);
      assert.ok(r._blocking === true && !stops.includes("magma-standoff"), "1c blaze 5.0m: shield must stay up: blocking=" + r._blocking + " stops=" + JSON.stringify(stops));
    });
    await check("1c fireball under standoff stopBlock", async () => {
      const bot = makeBot(), A = cube(10, 5.8, 47, 0.5);
      const ball = { id: 31, name: "small_fireball", type: "projectile", health: 1, isValid: true, position: new Vec3(10.5, 48, 0.5), velocity: new Vec3(-1.5, 0, 0) };
      add(bot, [A, ball]);
      atSync(T0, () => isMagmaStandoffIgnored(bot, A, { me: bot.entity.position, now: T0 }));
      const r = makeReflex(bot), stops = await tickAt(bot, r, T0 + 8500);
      assert.ok(r._blocking === true && !stops.includes("magma-standoff"), "1c fireball 10m: shield must stay up: blocking=" + r._blocking + " stops=" + JSON.stringify(stops));
    });
  }));

  it("[QA-2] quiet cube crawl 2a and lastHurtAt shadowing 4a/4b", () => collect(async check => {
    await check("2a-i module quiet crawl stays active", async () => {
      const last = await crawlProbe("module");
      assert.equal(last.ignored, false, "2a-i quiet crawl 1.8m in 8.4s must not count as standoff ignored (final d=" + last.d.toFixed(1) + ")");
      assert.equal(last.active, true, "2a-i quiet crawl cube must stay an active threat at t=8400");
    });
    await check("2a-ii direct-carve crawl stays active", async () => {
      const last = await crawlProbe("carve");
      assert.equal(last.active, true, "2a-ii direct-carve combatYieldState must stay active at t=8400 (final d=" + last.d.toFixed(1) + ")");
    });
    for (const [label, val] of [["stale", T0 - 10_000], ["zero", 0]]) {
      const obs = observe4a(val);
      await check("4a " + label + " hurt window clears store", () => {
        assert.equal(obs.pre, true, "4a " + label + " standoff reaches release before hurt");
        for (const w of obs.window) {
          assert.equal(w.size, 0, "4a " + label + " fresh noteMagmaHurt must keep store empty at T0+" + w.off + " (lastHurtAt=" + val + ")");
          assert.equal(w.res, false, "4a " + label + " fresh hurt window must not ignore cube at T0+" + w.off);
        }
      });
      await check("4a " + label + " tail after hurt window", () => assert.equal(obs.late, false, "4a " + label + " at T0+16800 (4.2s past hurt window) standoff must not ignore cube (lastHurtAt=" + val + ")"));
    }
    const o4b = observe4b();
    await check("4b fresh hurt leaves store empty", () => {
      assert.equal(o4b.size1, 0, "4b fresh hurt must leave bot._magmaStandoff empty at T0+100, got " + o4b.size1);
      assert.equal(o4b.active1, true, "4b fresh hurt cube must be active while store cleared");
    });
    await check("4b existing entry cleared by fresh hurt", () => {
      assert.equal(o4b.size2, 0, "4b existing entry must be cleared by fresh hurt timestamp, got " + o4b.size2);
      assert.equal(o4b.active2, true, "4b standing cube must be active after fresh hurt clears store");
    });
  }));

  it("[QA-3] hasMagmaLineOfSight floor hole 3a and fractional blockAt 3b", () => collect(async check => {
    await check("3-base conservative 2-ray LOS", losBaseCase);
    const fl = floorProbe();
    await check("3a-i sealed 2-block floor LOS d=3.0/d=3.6", () => {
      assert.equal(fl.los1, false, "3a-i sealed 2-block floor must occlude cube below (d=3.0), got " + fl.los1);
      assert.equal(fl.los2, false, "3a-i sealed 2-block floor must occlude cube below (d=3.6), got " + fl.los2);
    });
    await check("3a-ii sealed-floor cube no planner combat-defense", () => assert.notEqual(fl.reason, "combat-defense", "3a-ii sealed-floor cube must not trigger planner combat-defense"));
    await check("3a-iii open lower-ledge control visible", () => assert.equal(fl.ledge, true, "3a-iii open lower-ledge control must remain visible"));
    const fr = fracProbe();
    await check("3b-i blockAt receives integer coordinates", () => {
      assert.ok(fr.reads.length > 0, "3b-i LOS must probe blocks");
      assert.ok(fr.reads.every(([x, y, z]) => Number.isInteger(x) && Number.isInteger(y) && Number.isInteger(z)), "3b-i blockAt must receive integer coords (Math.floor), got " + JSON.stringify(fr.reads.slice(0, 4)));
    });
    await check("3b-ii fractional plain me detects wall", () => assert.equal(fr.los, false, "3b-ii fractional plain me must still detect the 2-block wall, got " + fr.los));
  }));

  it("[QA-4] three independent in-memory mutants", async () => {
    await releaseProbe({ isMagmaStandoffIgnored });
    const m1 = await mutant("planner/magma-standoff.js", [["return now - entry.firstAt >= STANDOFF_MS;", "return false;"]]);
    await assert.rejects(releaseProbe(m1), { code: "ERR_ASSERTION" });
    await occludedPlannerProbe(UtilityGoalPlanner);
    const m2 = await mutant("planner/goal-planner.js", [["&& isMagmaThreatActive(bot, e, { me, hp: snapshot.hp, lastHurtAt: bot?._combatReflex?._lastHurtAt ?? bot?._combatReflexInstance?._lastHurtAt ?? bot?._lastHurtAt, now: Date.now() })", ""]]);
    await assert.rejects(occludedPlannerProbe(m2.UtilityGoalPlanner), { code: "ERR_ASSERTION" });
    await carveProbe({ combatYieldState });
    const m3 = await mutant("stages/nether/direct-carve.js", [["if (d > reach || isolatedCube(bot, me, e) || standoffCube(bot, e, me, hp)) continue;", "if (d > reach || isolatedCube(bot, me, e)) continue;"]]);
    await assert.rejects(carveProbe(m3), { code: "ERR_ASSERTION" });
  });

  it("[QA-5] pinned audit, DAG, prototype and hygiene", async () => { pinned(); dag(); hygiene(); });
});
