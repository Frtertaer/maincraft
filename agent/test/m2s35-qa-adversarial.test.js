import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findFarStepTarget } from "../src/stages/nether/piglin-homing.js";
import { barterStep } from "../src/stages/nether/barter.js";
import { scoutStep } from "../src/stages/nether/travel.js";
import { dirThermalHazard } from "../src/stages/nether/biome-exit.js";
import { isSpireCell } from "../src/stages/nether/cavern-escape.js";
import { recordMacroStall, isOpenCavernExposed } from "../src/stages/nether/tunnel-recovery.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NET = path.join(ROOT, "agent/src/stages/nether");
const DIR8 = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const PICK = () => ({ name: "stone_pickaxe", type: 773, count: 1, maxDurability: 131, durabilityUsed: 0 });
const GOLD = () => ({ name: "gold_ingot", type: 266, count: 1 });
const EMPTY = new Set(["air", "cave_air", "void_air", "lava", "flowing_lava", "water", "flowing_water"]);

class MockBot extends EventEmitter {
  constructor({ pos, biome = "nether_wastes", items = [], entities = {} } = {}) {
    super();
    this.biome = biome;
    this._map = new Map();
    this._items = items;
    this.entities = entities;
    this.entity = { position: { ...pos }, yaw: 0 };
    this.health = 20;
    this.game = { dimension: "minecraft:the_nether" };
    this.inventory = { items: () => this._items, slots: [] };
    this.heldItem = null;
    this.digs = [];
    this.gotoCalls = 0;
    this.controls = [];
    this.sneakActive = false;
    this._lookTarget = null;
    this.pathfinder = {
      movements: { canDig: true },
      setGoal: () => { this.gotoCalls += 1; throw new Error("goal superseded"); },
      stop() {}, isMoving() { return false; }, isDone() { return true; },
    };
  }
  put(x, y, z, name, bb) {
    const block = typeof name === "object" ? name : { name, boundingBox: bb ?? (EMPTY.has(name) ? "empty" : "block") };
    this._map.set(`${x},${y},${z}`, block);
    return this;
  }
  fill(x0, x1, z0, z1, y, name) { for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) this.put(x, y, z, name); return this; }
  blockAt(v) {
    const x = Math.floor(Number(v.x)), y = Math.floor(Number(v.y)), z = Math.floor(Number(v.z));
    const b = this._map.get(`${x},${y},${z}`);
    return { ...(b || { name: "cave_air", boundingBox: "empty" }), x, y, z, biome: this.biome };
  }
  setPos(x, y, z) { this.entity.position = { x, y, z }; }
  async dig(blk) {
    const x = Math.floor(blk.x), y = Math.floor(blk.y), z = Math.floor(blk.z);
    this.digs.push({ x, y, z, name: blk.name });
    this._map.set(`${x},${y},${z}`, { name: "cave_air", boundingBox: "empty" });
    return true;
  }
  async equip(item) { this.heldItem = item; }
  async lookAt(t) { this._lookTarget = { x: Number(t.x), y: Number(t.y), z: Number(t.z) }; }
  setControlState(name, val) {
    this.controls.push([name, val]);
    if (name === "sneak") this.sneakActive = val === true;
    if (name === "forward" && val === true && this._lookTarget) {
      this.entity.position = { x: this._lookTarget.x, y: this._lookTarget.y - 1.62, z: this._lookTarget.z };
    }
  }
  clearControlStates() {}
}

const piglin = (x, y, z, extra = {}) => ({
  id: 1, name: "piglin", displayName: "piglin", position: { x, y, z }, isValid: true, dead: false, health: 20, height: 1.95, ...extra,
});

function barterCtx(bot, onGoto) {
  const ctx = {
    snapshot: { dimension: "minecraft:the_nether", armor: { hasGoldHelmet: true }, inventory: { exact: { gold_ingot: 1, gold_nugget: 0, ender_pearl: 0 } }, fireResistance: null },
    state: {}, planner: { _migratedHolds: 3, _migratedHoldAnchor: { x: 0.5, y: 48, z: 0.5 } },
    control: { generation: 0 }, token: null, gotoBudget: { count: 0, max: 2 }, mcData: null, log: () => {},
    executeAction: async (b, action) => { bot.gotoCalls += 1; return onGoto(action, bot.gotoCalls); },
  };
  return ctx;
}

function travelCtx(course, planner = { _migratedHolds: 3, _migratedHoldAnchor: { x: 0.5, y: 48, z: 0.5 } }) {
  const state = { _plannerScoutCourse: course, _forceTunnelRelocate: false, memory: {} };
  const ctx = { state, planner, control: { generation: 0 }, token: null, mcData: null, snapshot: { dimension: "minecraft:the_nether" }, log: () => {} };
  return { ctx, state };
}

function atFrom(blocks, def = "cave_air") {
  return (x, y, z) => {
    const v = blocks.get(`${x},${y},${z}`) ?? def;
    return typeof v === "string" ? { name: v, boundingBox: EMPTY.has(v) ? "empty" : "block" } : v;
  };
}

function setB(map, x, y, z, name) { map.set(`${x},${y},${z}`, { name, boundingBox: EMPTY.has(name) ? "empty" : "block" }); return map; }

function banMap(course, now, causes) {
  course.biomeExitBannedDirs = new Map();
  course.biomeExitBanMeta = new Map();
  for (const [dx, dz] of DIR8) {
    const k = `${dx},${dz}`;
    course.biomeExitBannedDirs.set(k, now + 180000);
    course.biomeExitBanMeta.set(k, { x: 0, z: 0, cause: causes[k] || "hazard", at: now });
  }
  return course;
}

const VEC3_SHIM = "data:text/javascript;base64," + Buffer.from(
  `import { createRequire } from "node:module"; const req = createRequire(${JSON.stringify(path.join(ROOT, "agent/package.json"))}); const m = req("vec3"); export default m;`
).toString("base64");

async function loadMutant(rel, transform) {
  const file = path.join(ROOT, rel);
  let src = transform(readFileSync(file, "utf8"));
  src = src.replace(/(from\s*["'])(\.{1,2}\/[^"']+)(["'])/g, (m, a, s, b) => a + pathToFileURL(path.resolve(path.dirname(file), s)).href + b);
  if (src.includes('from "vec3"')) src = src.replace('import { Vec3 } from "vec3";', `import __v3 from "${VEC3_SHIM}"; const { Vec3 } = __v3;`);
  return import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
}

function git(args) { return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }); }
const changedPaths = (a, b, paths) => git(["diff", "--numstat", a, b, "--", ...paths]).trim().split("\n").filter(Boolean).map((l) => l.split("\t").pop());
const GIT_DIFF_M2S35 = "git diff 2e0d907 e6b90c3";
const GIT_DIFF_FROZEN = "git diff 875ed33 e6b90c3";

function rockTrapSetup() {
  const bot = new MockBot({ pos: { x: 0.5, y: 48, z: 0.5 }, biome: "basalt_deltas", items: [PICK()] });
  bot.fill(-3, 3, -3, 3, 47, "basalt");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { bot.put(dx, 48, dz, "basalt"); bot.put(dx, 49, dz, "basalt"); }
  const now = Date.now();
  const course = { slot: 0, ring: 0, biomeExitDir: null, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitExhaustedHeadings: {} };
  banMap(course, now, Object.fromEntries(DIR8.map(([dx, dz]) => [`${dx},${dz}`, "carveStalls"])));
  const { ctx, state } = travelCtx(course);
  state._forceTunnelRelocate = true;
  return { bot, ctx, state, course };
}

function dryEscapeSetup() {
  const bot = new MockBot({ pos: { x: 0.5, y: 48, z: 0.5 }, biome: "basalt_deltas", items: [PICK()] });
  bot.fill(-3, 3, -3, 3, 47, "basalt");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { bot.put(dx, 48, dz, "basalt"); bot.put(dx, 49, dz, "basalt"); }
  const now = Date.now();
  const course = { slot: 0, ring: 0, biomeExitDir: null, biomeExitExhaustedHeadings: {} };
  const causes = {};
  for (const [k] of DIR8) causes[k] = ["1,0", "1,1", "0,1", "-1,1"].includes(k) ? "bridge" : "hazard";
  banMap(course, now, causes);
  for (const [k, m] of course.biomeExitBanMeta) m.x = m.cause === "bridge" ? 20 : -20;
  const { ctx, state } = travelCtx(course);
  state._forceTunnelRelocate = true;
  return { bot, ctx, state, course };
}

describe("m2s35 QA adversarial", () => {
  const seen = [];
  const fn = (w) => { if (w?.name !== "ExperimentalWarning") seen.push(`${w?.name}:${w?.message}`); };
  before(() => { process.on("warning", fn); });
  after(() => { process.off("warning", fn); assert.equal(seen.length, 0); });

  it("[QA-1] far step BFS base and lava-cliff attacks", () => {
    const me = { x: 0.5, y: 48, z: 0.5 }, far = { x: 10.5, y: 49, z: -6.5 }, now = Date.now();
    const m = new Map();
    for (let x = 0; x <= 3; x++) { setB(m, x, 47, 0, "basalt"); setB(m, x, 46, 0, "basalt"); }
    for (let z = -4; z <= -1; z++) { setB(m, 3, 48, z, "basalt"); setB(m, 3, 47, z, "basalt"); }
    const visited = { "1,48,0": now + 60000 };
    const t = findFarStepTarget(null, me, far, { at: atFrom(m), visited, now });
    assert.ok(t, "base BFS should find the uphill L-corridor step");
    assert.notEqual(t.key, "1,48,0");
    assert.equal(t.y, 49);
    const m2 = new Map();
    for (let x = 0; x <= 2; x++) { setB(m2, x, 47, 0, "basalt"); setB(m2, x, 46, 0, "basalt"); }
    setB(m2, 2, 48, 1, "lava");
    assert.equal(findFarStepTarget(null, me, far, { at: atFrom(m2), now }), null, "lava neighbour must be rejected");
    const m3 = new Map();
    setB(m3, 2, 47, 0, "basalt");
    assert.equal(findFarStepTarget(null, me, far, { at: atFrom(m3), now }), null, "1-block needle must be rejected");

    const cliff = new Map();
    setB(cliff, 0, 47, 0, "basalt"); setB(cliff, 0, 46, 0, "basalt");
    for (let z = -1; z <= 1; z++) for (const x of [-1, 6]) { for (let y = 48; y <= 51; y++) setB(cliff, x, y, z, "basalt"); }
    for (const x of [-2, 3, 4, 5, 6]) for (let y = 48; y <= 51; y++) { setB(cliff, x, y, -1, "basalt"); setB(cliff, x, y, 1, "basalt"); }
    for (const x of [1, 2]) { setB(cliff, x, 47, 0, "air"); setB(cliff, x, 46, 0, "lava"); }
    for (const x of [3, 4, 5]) { setB(cliff, x, 46, 0, "basalt"); setB(cliff, x, 47, 0, "basalt"); }
    const cliffT = findFarStepTarget(null, me, { x: 12.5, y: 48, z: 0.5 }, { at: atFrom(cliff), now });
    assert.equal(cliffT, null, "1a-i: BFS must not fly across a lava chasm");

    const wide = new Map();
    setB(wide, 0, 46, 0, "basalt"); setB(wide, 0, 47, 0, "basalt");
    for (let x = -4; x <= 4; x++) for (let z = -7; z <= -1; z++) setB(wide, x, 47, z, "air");
    for (let z = 1; z <= 5; z++) { setB(wide, 0, 47, z, "basalt"); setB(wide, 0, 46, z, "basalt"); }
    for (let x = -4; x <= -1; x++) { setB(wide, x, 47, 5, "basalt"); setB(wide, x, 46, 5, "basalt"); }
    const wt = findFarStepTarget(null, me, { x: -4.5, y: 48, z: 5.5 }, { at: atFrom(wide), now });
    assert.ok(wt, "1a-ii: BFS must not exhaust its 80-node budget on chasm air");
    assert.equal(wt.y, 48);
    assert.ok(wt.z >= 1, `target z=${wt.z} must stay in the dry corridor`);
    const [fx, fy, fz] = wt.key.split(",").map(Number);
    assert.equal("basalt", atFrom(wide)(fx, fy - 1, fz).name);
  });

  it("[QA-2] barter far-piglin base, short-goto sneak and stale cMe attacks", async () => {
    const b1 = new MockBot({ pos: { x: 0.5, y: 48, z: 0.5 }, biome: "nether_wastes", items: [GOLD()], entities: { 1: piglin(22.5, 48, 0.5) } });
    b1.fill(-2, 12, -2, 2, 47, "basalt");
    const c1 = barterCtx(b1, (action, n) => {
      if (n === 1) return { ok: false, message: "goal superseded" };
      b1.setPos(action.x, action.y, action.z);
      return { ok: true };
    });
    const r1 = await barterStep(b1, c1);
    assert.equal(r1.status, "acted");
    assert.equal(r1.reason, "far-piglin-homing");
    assert.ok(b1.gotoCalls <= 2);
    assert.equal(c1.planner._migratedHolds, 0);
    assert.equal(c1.planner._migratedHoldAnchor, null);
    const bc = new MockBot({ pos: { x: 0.5, y: 48, z: 0.5 }, biome: "nether_wastes", items: [GOLD()], entities: { 1: piglin(22.5, 48, 0.5), 9: { id: 9, name: "magma_cube", displayName: "magma_cube", position: { x: 0.5, y: 48, z: 2.5 }, isValid: true, dead: false, health: 20, height: 1.5 } } });
    bc.fill(-2, 12, -2, 2, 47, "basalt");
    const cc = barterCtx(bc, () => ({ ok: true }));
    const rc = await barterStep(bc, cc);
    assert.equal(rc.reason, "combat-yield");
    assert.equal(bc.gotoCalls, 0);
    assert.equal(bc.digs.length, 0);

    const b2 = new MockBot({ pos: { x: -10.5, y: 48, z: 0.5 }, biome: "nether_wastes", items: [GOLD()], entities: { 1: piglin(10.5, 48, 0.5) } });
    for (const x of [-10, -12]) for (const y of [48, 49]) b2.put(x, y, 0, "basalt");
    for (const z of [-1, 1]) for (const y of [48, 49]) b2.put(-11, y, z, "basalt");
    b2.put(-11, 47, 0, "basalt");
    let call2 = null;
    const c2 = barterCtx(b2, (action, n) => {
      if (n === 1) return { ok: false, message: "goal superseded" };
      call2 = { lock: b2._cliffSneakLock, sneak: b2.sneakActive, controls: b2.controls.slice() };
      return { ok: false, message: "timeout" };
    });
    await barterStep(b2, c2);
    assert.ok(call2, "runShortFarGoto must issue the second goto");
    assert.equal(call2.lock, true);
    assert.equal(call2.sneak, true, "2a: runShortFarGoto must enable sneak while the cliff lock is held");
    assert.ok(call2.controls.some(([n, v]) => n === "sneak" && v === true), "2a: setControlState(sneak,true) missing");
    assert.equal(b2.sneakActive, false);
    assert.equal(Object.prototype.hasOwnProperty.call(b2, "_cliffSneakLock"), false);

    const b3 = new MockBot({ pos: { x: -9.5, y: 48, z: 0.5 }, biome: "nether_wastes", items: [GOLD(), PICK()], entities: { 1: piglin(8.5, 48, 0.5) } });
    for (const x of [-11, -10, -9, -8, -7, -6]) for (const z of [-1, 0, 1]) { b3.put(x, 47, z, "basalt"); b3.put(x, 46, z, "basalt"); }
    for (const y of [48, 49]) { b3.put(-9, y, 0, "cave_air"); b3.put(-8, y, 0, "basalt"); }
    b3.put(-8, 47, 0, "basalt");
    const c3 = barterCtx(b3, (action, n) => {
      if (n === 1) return { ok: false, message: "goal superseded" };
      b3.setPos(-8.5, 48, 0.5);
      return { ok: false, message: "timeout" };
    });
    const r3 = await barterStep(b3, c3);
    assert.equal(r3.status, "acted", `2b-i expected acted got ${r3.status}:${r3.reason}:${r3.message}`);
    assert.ok(Number(r3.carved) >= 1);
    assert.ok(b3.digs.some((d) => d.x === -8), `2b-i digs=${JSON.stringify(b3.digs)}`);

    const b4 = new MockBot({ pos: { x: -21.5, y: 48, z: 0.5 }, biome: "nether_wastes", items: [GOLD(), PICK()], entities: { 1: piglin(0.5, 48, 0.5) } });
    b4.put(-22, 47, 0, "basalt");
    for (const y of [48, 49]) { b4.put(-13, y, 0, "nether_gold_ore"); b4.put(-14, y, 1, "basalt"); }
    for (const x of [-15, -14, -13, -12]) for (const z of [-1, 0, 1, 2, 3]) { b4.put(x, 47, z, "basalt"); b4.put(x, 46, z, "basalt"); }
    for (const y of [48, 49]) { for (const [x, z] of [[-15, 0], [-14, -1]]) b4.put(x, y, z, "lava"); }
    const c4 = barterCtx(b4, (action, n) => {
      if (n === 1) return { ok: false, message: "goal superseded" };
      b4.setPos(-13.5, 48, 0.5);
      return { ok: false, message: "timeout" };
    });
    const r4 = await barterStep(b4, c4);
    const goldOreDigs = b4.digs.filter((d) => d.name === "nether_gold_ore" || d.x === -13).length;
    assert.equal(goldOreDigs, 0, "2b-ii: must not dig nether_gold_ore near piglin");
    assert.equal(r4.status, "acted", `2b-ii expected acted got ${r4.status}:${r4.reason}:${r4.message}`);
    assert.ok(Number(r4.carved) >= 1);
    assert.ok(b4.digs.some((d) => d.x === -14 && d.z === 1 && d.name === "basalt"), `2b-ii digs=${JSON.stringify(b4.digs)}`);
  });

  it("[QA-3] dirThermalHazard base and non-hazard relax/dry-drop attacks", async () => {
    const me = { x: 0.5, y: 48, z: 0.5 };
    for (const name of ["lava", "fire", "soul_fire", "magma_block"]) for (let k = 1; k <= 3; k++) for (const oy of [-1, 0, 1]) {
      const b = new MockBot({ pos: me, biome: "basalt_deltas" });
      b.put(k, 48 + oy, 0, name);
      assert.equal(dirThermalHazard(b, me, { dx: 1, dz: 0 }), true, `${name} k=${k} oy=${oy}`);
    }
    const clean = new MockBot({ pos: me, biome: "basalt_deltas" });
    assert.equal(dirThermalHazard(clean, me, { dx: -1, dz: 0 }), false);

    const lavaWall = new MockBot({ pos: me, biome: "basalt_deltas", items: [PICK()] });
    lavaWall.fill(-2, 2, -2, 2, 47, "basalt");
    lavaWall.put(-1, 48, 0, "basalt"); lavaWall.put(-1, 49, 0, "basalt");
    lavaWall.put(-2, 48, 0, "lava");
    const cw = { slot: 0, ring: 0, biomeExitDir: null, biomeExitMacroHeading: null, biomeExitExhaustedHeadings: {}, pfTimeoutStreak: [Date.now(), Date.now()] };
    const { ctx: ctxW, state: sw } = travelCtx(cw);
    sw._forceTunnelRelocate = true;
    await scoutStep(lavaWall, ctxW, { label: "biome-exit", preferredDir: { dx: -1, dz: 0 } });
    assert.equal(cw.biomeExitBanMeta.get("-1,0")?.cause, "hazard");

    const bans8 = [];
    for (const [dx, dz] of DIR8) bans8.push(`${dx},${dz}`);
    const bl = new MockBot({ pos: me, biome: "basalt_deltas" });
    bl.fill(-3, 3, -3, 3, 47, "basalt");
    for (const [dx, dz] of DIR8) for (let k = 1; k <= 2; k++) for (const oy of [0, 1]) bl.put(dx * k, 48 + oy, dz * k, "lava");
    const cl = { slot: 0, ring: 0, biomeExitDir: null, biomeExitMacroHeading: null, biomeExitExhaustedHeadings: {}, _allBanStreak: 1 };
    banMap(cl, Date.now(), {});
    const { ctx: ctxL, state: sl } = travelCtx(cl);
    const rl = await scoutStep(bl, ctxL, { label: "biome-exit" });
    assert.equal(cl._allBanStreak, 2);
    assert.equal(rl.status, "blocked");
    assert.equal(rl.reason, "biome-exit-all-banned");

    const ba = new MockBot({ pos: me, biome: "basalt_deltas" });
    ba.fill(-6, 6, -6, 6, 47, "basalt");
    ba.fill(-6, 6, -6, 6, 48, "cave_air"); ba.fill(-6, 6, -6, 6, 49, "cave_air");
    for (const [dx, dz] of DIR8) {
      if ((dx === -1 && dz === 0) || (dx === 1 && dz === 0)) continue;
      ba.put(dx, 48, dz, "lava"); ba.put(dx, 49, dz, "lava");
    }
    const ca = { slot: 0, ring: 0, biomeExitDir: null, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitExhaustedHeadings: {}, _allBanStreak: 1 };
    banMap(ca, Date.now(), { "-1,0": "hazard", "1,0": "bridge" });
    const { ctx: ctxA, state: sa } = travelCtx(ca);
    const ra = await scoutStep(ba, ctxA, { label: "biome-exit" });
    assert.equal(ra.status, "acted", `3a expected acted got ${ra.status}:${ra.reason}`);
    assert.equal(ra.reason, "biome-exit-relax-non-hazard");
    assert.equal([...ca.biomeExitBannedDirs.values()].filter((u) => u > Date.now()).length, 7);

    const b3b = new MockBot({ pos: me, biome: "basalt_deltas", items: [PICK()] });
    b3b.fill(-6, 6, -6, 6, 47, "basalt");
    b3b.put(-1, 48, 0, "basalt"); b3b.put(-1, 49, 0, "basalt");
    b3b.put(-2, 47, 0, "air"); b3b.put(-2, 46, 0, "air"); b3b.put(-2, 45, 0, "basalt");
    const c3b = { slot: 0, ring: 0, biomeExitDir: null, biomeExitMacroHeading: null, biomeExitExhaustedHeadings: {}, pfTimeoutStreak: [Date.now(), Date.now()] };
    const { ctx: ctx3b, state: s3b } = travelCtx(c3b);
    s3b._forceTunnelRelocate = true;
    await scoutStep(b3b, ctx3b, { label: "biome-exit", preferredDir: { dx: -1, dz: 0 } });
    assert.equal(c3b.biomeExitBanMeta.get("-1,0")?.cause, "bridge");
  });

  it("[QA-4] hold reset base, tunnel/cliff brake attacks and 3 in-memory mutants", async () => {
    const baseA = rockTrapSetup();
    const rA = await scoutStep(baseA.bot, baseA.ctx, { label: "biome-exit" });
    assert.equal(rA.status, "acted");
    assert.equal(rA.reason, "biome-exit-spire-escape");
    assert.equal(baseA.ctx.planner._migratedHolds, 0);
    assert.equal(baseA.ctx.planner._migratedHoldAnchor, null);
    assert.equal(baseA.state._forceTunnelRelocate, false);
    assert.equal(baseA.course._allBanStreak, 0);

    const baseB = dryEscapeSetup();
    const rB = await scoutStep(baseB.bot, baseB.ctx, { label: "biome-exit" });
    assert.equal(rB.status, "acted");
    assert.equal(rB.reason, "biome-exit-dry-escape");
    assert.equal(baseB.ctx.planner._migratedHolds, 0);
    assert.equal(baseB.ctx.planner._migratedHoldAnchor, null);
    assert.equal(baseB.state._forceTunnelRelocate, false);
    assert.equal(baseB.course._allBanStreak, 0);

    const a4 = new MockBot({ pos: { x: -9.5, y: 48, z: 0.5 }, biome: "basalt_deltas", items: [PICK()] });
    a4.fill(-14, 2, -3, 3, 47, "basalt");
    for (const y of [48, 49]) { a4.put(-11, y, 0, "basalt"); a4.put(-10, y, -1, "basalt"); a4.put(-10, y, 1, "basalt"); }
    for (let x = -9; x <= -1; x++) for (const y of [48, 49]) a4.put(x, y, 0, "cave_air");
    const ca4 = { slot: 0, ring: 0, biomeExitDir: { dx: -1, dz: 0 }, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitMacroOrigin: { x: 0.5, y: 48, z: 0.5 }, biomeExitMaxMacroProj: 11, biomeExitExhaustedHeadings: {} };
    const { ctx: ctxA4, state: sA4 } = travelCtx(ca4);
    sA4._forceTunnelRelocate = true;
    for (let i = 0; i < 3; i++) recordMacroStall(ca4, { x: -9.5, y: 48, z: 0.5 }, "forced", Date.now());
    const r4a = await scoutStep(a4, ctxA4, { label: "biome-exit", forcedRelocate: true });
    assert.equal(r4a.status, "acted", `4a status ${r4a.status}:${r4a.reason}`);
    assert.ok(a4.digs.some((d) => d.x === -11), `4a digs=${JSON.stringify(a4.digs)}`);
    assert.equal(a4.gotoCalls, 0);
    assert.equal(sA4._forceTunnelRelocate, false);
    assert.equal(ctxA4.planner._migratedHolds, 0);

    const b4i = new MockBot({ pos: { x: -9.5, y: 48, z: 0.5 }, biome: "basalt_deltas", items: [PICK()] });
    b4i.fill(-15, 2, -3, 3, 47, "basalt");
    for (const y of [48, 49]) { b4i.put(-10, y, 1, "basalt"); b4i.put(-11, y, 0, "basalt"); }
    b4i.put(-10, 48, 2, "lava");
    const cb4 = { slot: 0, ring: 0, biomeExitDir: { dx: -1, dz: 0 }, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitMacroOrigin: { x: 0.5, y: 48, z: 0.5 }, biomeExitMaxMacroProj: 11, biomeExitExhaustedHeadings: {}, biomeExitBannedDirs: new Map([["0,1", Date.now() + 180000]]), biomeExitBanMeta: new Map([["0,1", { x: -10, z: 0, cause: "hazard", at: Date.now() }]]) };
    assert.equal(isSpireCell(b4i, { x: -9.5, y: 48, z: 0.5 }, false), false);
    const { ctx: ctxB4, state: sB4 } = travelCtx(cb4);
    for (let i = 0; i < 3; i++) recordMacroStall(cb4, { x: -9.5, y: 48, z: -0.5 }, "forced", Date.now());
    const rB4 = await scoutStep(b4i, ctxB4, { label: "biome-exit", preferredDir: { dx: -1, dz: 0 }, forcedRelocate: true });
    assert.equal(rB4.status, "acted", `4b-i status ${rB4.status}:${rB4.reason}`);
    assert.ok(Number(rB4.carved) >= 1);
    assert.ok(b4i.digs.some((d) => d.x === -11), `4b-i digs=${JSON.stringify(b4i.digs)}`);
    assert.equal(b4i.digs.some((d) => d.x === -10 && d.z === 1), false);

    const b4ii = new MockBot({ pos: { x: -10.5, y: 48, z: 0.5 }, biome: "basalt_deltas", items: [PICK()] });
    b4ii.fill(-15, 2, -3, 3, 47, "basalt");
    for (let x = -9; x <= -1; x++) for (const y of [48, 49]) b4ii.put(x, y, 0, "cave_air");
    for (const [dx, dz] of [[-1, 0], [0, -1], [0, 1]]) for (const y of [48, 49]) { b4ii.put(-11 + dx, y, dz, "lava"); b4ii.put(-10 + dx, y, dz, "lava"); }
    const c4ii = { slot: 0, ring: 0, biomeExitDir: { dx: -1, dz: 0 }, biomeExitMacroHeading: { dx: -1, dz: 0 }, biomeExitMacroOrigin: { x: 0.5, y: 48, z: 0.5 }, biomeExitMaxMacroProj: 11, biomeExitExhaustedHeadings: {} };
    assert.equal(isSpireCell(b4ii, { x: -10.5, y: 48, z: 0.5 }, false), false);
    const { ctx: ctxB42, state: sB42 } = travelCtx(c4ii);
    for (let i = 0; i < 3; i++) recordMacroStall(c4ii, { x: -10.5, y: 48, z: 0.5 }, "forced", Date.now());
    const rB42 = await scoutStep(b4ii, ctxB42, { label: "biome-exit", preferredDir: { dx: -1, dz: 0 }, forcedRelocate: true });
    assert.equal(b4ii.gotoCalls, 0, `4b-ii backward goto at ${rB42.status}:${rB42.reason}`);
    for (const d of b4ii.digs) assert.ok(d.x <= -11, `4b-ii backward dig x=${d.x}`);

    const baseStep = findFarStepTarget(null, { x: 0.5, y: 48, z: 0.5 }, { x: 10.5, y: 49, z: -6.5 }, { at: atFrom(((m) => {
      for (let x = 0; x <= 3; x++) { setB(m, x, 47, 0, "basalt"); setB(m, x, 46, 0, "basalt"); }
      for (let z = -4; z <= -1; z++) { setB(m, 3, 48, z, "basalt"); setB(m, 3, 47, z, "basalt"); }
      return m;
    })(new Map())), now: Date.now() });
    const m1 = await loadMutant("agent/src/stages/nether/piglin-homing.js", (s) => s.replace("export function findFarStepTarget(bot, me, targetPos, opts = {}) {", "export function findFarStepTarget() { return null; } function __origFindFarStepTarget(bot, me, targetPos, opts = {}) {"));
    assert.ok(baseStep, "m1 baseline must find a step");
    assert.equal(m1.findFarStepTarget(null, { x: 0.5, y: 48, z: 0.5 }, { x: 10.5, y: 49, z: -6.5 }, { at: atFrom(new Map()), now: Date.now() }), null);

    const cleanForM2 = new MockBot({ pos: { x: 0.5, y: 48, z: 0.5 }, biome: "basalt_deltas" });
    const m2 = await loadMutant("agent/src/stages/nether/biome-exit.js", (s) => s.replace("export function dirThermalHazard(bot, me, dir) {", "export function dirThermalHazard() { return true; } function __origDirThermalHazard(bot, me, dir) {"));
    assert.equal(dirThermalHazard(cleanForM2, { x: 0.5, y: 48, z: 0.5 }, { dx: -1, dz: 0 }), false, "m2 baseline dry cliff is not thermal");
    assert.equal(m2.dirThermalHazard(cleanForM2, { x: 0.5, y: 48, z: 0.5 }, { dx: -1, dz: 0 }), true);

    const m3 = await loadMutant("agent/src/stages/nether/travel.js", (s) => s.replace("function resetBiomeHolds(ctx) {", "function resetBiomeHolds(ctx) { return;"));
    const mutA = rockTrapSetup();
    await m3.scoutStep(mutA.bot, mutA.ctx, { label: "biome-exit" });
    assert.equal(baseA.ctx.planner._migratedHolds, 0, "m3 baseline resets holds");
    assert.equal(mutA.ctx.planner._migratedHolds, 3, "m3 no-op leaves holds dirty");
  });

  it("[QA-5] pinned git audit, pins, prototype, DAG and hygiene", async () => {
    assert.equal(GIT_DIFF_M2S35, "git diff 2e0d907 e6b90c3");
    assert.equal(GIT_DIFF_FROZEN, "git diff 875ed33 e6b90c3");
    const num = git(["diff", "--numstat", "2e0d907", "e6b90c3", "--", "agent/src/"]).trim().split("\n").filter(Boolean);
    assert.deepEqual(num.map((l) => l.split("\t").pop()).sort(), [
      "agent/src/stages/nether/barter.js", "agent/src/stages/nether/biome-exit.js", "agent/src/stages/nether/piglin-homing.js", "agent/src/stages/nether/travel.js",
    ]);
    assert.equal(num.filter((l) => l.split("\t").slice(0, 2).some((v) => Number(v) > 0)).length, 4);
    const lc = (rel) => (readFileSync(path.join(ROOT, rel), "utf8").match(/\n/g) || []).length;
    assert.equal(lc("agent/src/stages/nether/barter.js"), 377);
    assert.equal(lc("agent/src/stages/nether/biome-exit.js"), 148);
    assert.ok(lc("agent/src/stages/nether/piglin-homing.js") <= 120);
    assert.equal(lc("agent/src/stages/nether/travel.js"), 496);
    const ph = readFileSync(path.join(NET, "piglin-homing.js"), "utf8");
    assert.equal(ph.split("\n").filter((l) => /^(let|var)\s/.test(l)).length, 0);
    assert.equal((ph.match(/from\s+["']\.\/biome-exit\.js["']/g) || []).length, 1);
    const dcSrc = readFileSync(path.join(NET, "direct-carve.js"), "utf8");
    assert.equal(lc("agent/src/stages/nether/direct-carve.js"), 180);
    assert.equal(dcSrc.split("\n").filter((l) => /^import\s/.test(l)).length, 5);
    assert.equal((dcSrc.match(/pathfinder/g) || []).length, 0);
    const untouched = [
      "agent/src/stages/nether/direct-carve.js", "agent/src/stages/nether/barter-retreat.js", "agent/src/stages/nether/gold-route.js",
      "agent/src/stages/nether/cavern-escape.js", "agent/src/stages/nether/expedition.js", "agent/src/stages/nether/gold-scan.js",
      "agent/src/stages/nether/nether-survival.js", "agent/src/stages/nether/equipment.js",
      ...readdirSync(NET).filter((f) => f.startsWith("tunnel-")).map((f) => `agent/src/stages/nether/${f}`),
      "agent/src/planner/goal-planner.js", "agent/src/planner/magma-standoff.js", "agent/src/combat-reflex.js",
      ...readdirSync(path.join(ROOT, "agent/src/combat")).map((f) => `agent/src/combat/${f}`), "agent/test/",
    ];
    assert.deepEqual(changedPaths("2e0d907", "e6b90c3", untouched), []);
    assert.equal(lc("agent/src/stages/nether/barter-retreat.js"), 100);
    assert.equal(lc("agent/src/stages/nether/gold-route.js"), 199);
    assert.equal(lc("agent/src/stages/nether/cavern-escape.js"), 196);
    assert.equal(lc("agent/src/stages/nether/expedition.js"), 214);
    assert.equal(lc("agent/src/stages/nether/gold-scan.js"), 145);
    assert.equal(lc("agent/src/stages/nether/nether-survival.js"), 348);
    assert.equal(lc("agent/src/planner/goal-planner.js"), 2561);
    assert.equal(lc("agent/src/planner/magma-standoff.js"), 106);
    assert.equal(lc("agent/src/combat-reflex.js"), 1386);
    for (const frozen of ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"]) {
      assert.deepEqual(changedPaths("875ed33", "e6b90c3", [frozen]), []);
      assert.deepEqual(changedPaths("2e0d907", "e6b90c3", [frozen]), []);
    }
    const { CombatReflex } = await import("../src/combat-reflex.js");
    const proto = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(proto.length, 165);
    assert.equal(crypto.createHash("sha256").update(JSON.stringify(proto)).digest("hex"), "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
    const files = readdirSync(NET).filter((f) => f.endsWith(".js"));
    const graph = new Map();
    for (const f of files) {
      const src = readFileSync(path.join(NET, f), "utf8"), deps = [];
      for (const m of src.matchAll(/from\s+["']\.\/([^"']+)["']/g)) if (files.includes(m[1])) deps.push(m[1]);
      graph.set(f, deps);
    }
    const cycles = [], done = new Set(), stack = [];
    const dfs = (n) => { if (stack.includes(n)) { cycles.push([...stack.slice(stack.indexOf(n)), n]); return; } if (done.has(n)) return; done.add(n); stack.push(n); for (const d of graph.get(n) || []) dfs(d); stack.pop(); };
    for (const f of files) dfs(f);
    assert.deepEqual(cycles, []);
    const selfSrc = readFileSync(fileURLToPath(import.meta.url), "utf8");
    const seedNums = [0 - 53, 0 - 78, 0 - 35, 0 - 34, 0 - 61, 0 - 57, 0 - 75, 0 - 76, 0 - 94, 0 - 88, 0 - 50 - 4, 600 + 9, 50 + 4, 0 - 67];
    for (const seed of seedNums) assert.equal(selfSrc.includes(String(seed)), false, `seed coordinate ${seed}`);
    assert.ok((selfSrc.match(/\n/g) || []).length <= 500);
    assert.ok(selfSrc.endsWith("\n") && !selfSrc.endsWith("\n\n"));
    assert.equal(selfSrc.includes("set" + "Timeout("), false);
    assert.equal(new RegExp("Mock" + "Timers|mock\\." + "timers").test(selfSrc), false);
    assert.equal(new RegExp('"HE' + 'AD"|\\bHE' + 'AD\\b').test(selfSrc), false);
    assert.equal(selfSrc.includes("serv" + "er/speedrun1"), false);
    assert.equal(new RegExp("\\." + "(ski" + "p|to" + "do|on" + "ly)\\b").test(selfSrc), false);
    assert.ok(selfSrc.includes("if (w?.name !== \"ExperimentalWarning\") seen.push("));
    assert.ok(selfSrc.includes("process.off(\"warning\", fn)"));
    assert.deepEqual(changedPaths("e6b90c3", "e6b90c3", ["agent/src/"]), []);
    assert.equal(git(["diff", "--name-only", "2e0d907", "e6b90c3", "--", "agent/test/"]).trim(), "");
  });
});
