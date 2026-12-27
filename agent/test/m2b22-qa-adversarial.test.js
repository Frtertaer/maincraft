// m2b22 independent adversarial QA for commit b35d897 (dry 1x2 bypass + bounded dry step-down).
// Strictly additive: real portal.js exports on a synthetic prismarine-world 1.21.1, no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ascendToSurface, skyExit } from "../src/stages/overworld/portal.js";
import { MotionControl } from "../src/planner/control.js";
const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const Block = req("prismarine-block")(registry);
const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|bubble_column|lava|flowing_lava)$/;
const GRAVITY_RE = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel)$/;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const norm = (n) => String(n || "").replace(/^minecraft:/, "");
function makeWorld() {
  const aw = new World(null, null);
  const columns = new Map();
  const col = (cx, cz) => {
    const k = `${cx},${cz}`;
    let c = columns.get(k);
    if (!c) { c = new Chunk({ minY: -64, worldHeight: 384 }); aw.setLoadedColumn(cx, cz, c); columns.set(k, c); }
    return c;
  };
  const set = (x, y, z, name, props = null) => {
    const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
    const cx = Math.floor(bx / 16), cz = Math.floor(bz / 16);
    const id = props ? Block.fromProperties(name, props, 0).stateId : registry.blocksByName[name].defaultState;
    col(cx, cz).setBlockStateId(new Vec3(bx - cx * 16, by, bz - cz * 16), id);
  };
  const fill = (x0, y0, z0, x1, y1, z1, name) => {
    for (let x = Math.floor(x0); x <= Math.floor(x1); x += 1)
      for (let y = Math.floor(y0); y <= Math.floor(y1); y += 1)
        for (let z = Math.floor(z0); z <= Math.floor(z1); z += 1) set(x, y, z, name);
  };
  const blockAt = (pos) => {
    const bx = Math.floor(pos.x), by = Math.floor(pos.y), bz = Math.floor(pos.z);
    const cx = Math.floor(bx / 16), cz = Math.floor(bz / 16);
    const c = columns.get(`${cx},${cz}`);
    if (!c) return null;
    const b = c.getBlock(new Vec3(bx - cx * 16, by, bz - cz * 16));
    if (b) b.position = new Vec3(bx, by, bz);
    return b;
  };
  const waterlogged = (x, y, z, name = "oak_slab") => set(x, y, z, name, { waterlogged: "true", type: "bottom" });
  return { set, fill, blockAt, waterlogged, columns };
}
function item(name, count = 1, extra = {}) {
  const max = name === "iron_pickaxe" ? 250 : name === "stone_pickaxe" ? 131 : registry.itemsByName[name]?.maxDurability;
  return { name, count, type: registry.itemsByName[name]?.id ?? 1, slot: -1, metadata: 0, nbt: null, maxDurability: max, durabilityUsed: 0, ...extra };
}
function kit(extra = []) { return [item("stone_pickaxe"), item("iron_pickaxe"), ...extra]; }
function makeBot(world, pos, inventory, opts = {}) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let s = 9;
  for (const it of inventory) { slots[s] = { ...it, slot: s }; s += 1; }
  bot.username = "m2b22qa";
  bot.registry = registry;
  bot.entity = { id: 0, position: new Vec3(pos.x, pos.y, pos.z), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, isValid: true };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 }; bot.players = {};
  bot.inventory = {
    slots,
    items() { return slots.filter((it, i) => it && ![5, 6, 7, 8, 45].includes(i)); },
    count(name) { return this.items().reduce((sum, it) => sum + (it.name === name ? Number(it.count) || 0 : 0), 0); },
    remove(name, count) {
      let left = count;
      for (let i = 9; i < 45 && left > 0; i += 1) {
        const e = slots[i];
        if (!e || e.name !== name) continue;
        const take = Math.min(left, Number(e.count) || 0);
        e.count -= take; left -= take;
        if (e.count <= 0) slots[i] = null;
      }
      return count - left;
    },
  };
  bot.blockAt = (p) => (opts.blockAt ? opts.blockAt(p) : world.blockAt(p));
  bot.findBlocks = () => []; bot.findBlock = () => null;
  bot.equip = async (it) => { bot.heldItem = it; return true; };
  bot.lookAt = async () => {}; bot.look = async () => {};
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  bot.placeBlock = async () => false;
  bot.pathfinder = { movements: { canDig: false }, goal: null, setGoal(g) { this.goal = g; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } };
  bot.world = { getColumn: (cx, cz) => world.columns.get(`${cx},${cz}`) || null };
  bot.heldItem = opts.held || null;
  bot._toolLock = opts.toolLock === true;
  return bot;
}
function invSig(bot) {
  const items = bot.inventory.items().map((it) => `${norm(it?.name)}:${Number(it?.count) || 0}`).sort();
  return `${bot.heldItem ? norm(bot.heldItem.name) : "none"}|${items.join("|")}`;
}
function newStats() {
  return { gotos: [], digs: [], equips: [], breaches: [], collapses: [], blockedMoves: [], ironDigs: 0, waterEntries: 0, beatGotos: 0 };
}
function makeExec(bot, world, stats) {
  return async (_bot, action) => {
    if (action.type === "equip") {
      const found = bot.inventory.items().find((it) => norm(it.name) === norm(action.item));
      if (!found) return { ok: false, message: `no ${action.item}` };
      bot.heldItem = found; stats.equips.push(norm(action.item));
      return { ok: true, message: "equipped" };
    }
    if (action.type === "dig" || action.type === "mine") {
      const b = world.blockAt({ x: action.x, y: action.y, z: action.z });
      if (!b) return { ok: false, message: "unloaded dig cell" };
      const name = norm(b.name);
      let props = {};
      try { props = b.getProperties?.() || {}; } catch { props = {}; }
      if (FLUID_RE.test(name)) { stats.breaches.push({ kind: name, x: action.x, y: action.y, z: action.z }); return { ok: false, message: "fluid breach" }; }
      if (props.waterlogged) { stats.breaches.push({ kind: "waterlogged", x: action.x, y: action.y, z: action.z }); return { ok: false, message: "waterlogged breach" }; }
      if (GRAVITY_RE.test(name)) { stats.collapses.push({ kind: name, x: action.x, y: action.y, z: action.z }); return { ok: false, message: "gravity cut" }; }
      const held = bot.heldItem;
      if (held?.name === "iron_pickaxe") { stats.ironDigs += 1; held.durabilityUsed = (Number(held.durabilityUsed) || 0) + 1; }
      world.set(action.x, action.y, action.z, "air");
      stats.digs.push({ x: action.x, y: action.y, z: action.z, name, pick: held?.name || "hand" });
      return { ok: true, message: "dug" };
    }
    if (action.type === "goto") {
      const tx = Number(action.x), ty = Number(action.y), tz = Number(action.z);
      const feet = world.blockAt({ x: tx, y: ty, z: tz });
      const head = world.blockAt({ x: tx, y: ty + 1, z: tz });
      const floor = world.blockAt({ x: tx, y: ty - 1, z: tz });
      if (!feet || !head || !floor) { stats.blockedMoves.push({ x: tx, y: ty, z: tz, why: "unloaded" }); return { ok: false, message: "goto unloaded" }; }
      if (FLUID_RE.test(norm(feet.name)) || FLUID_RE.test(norm(head.name))) { stats.waterEntries += 1; stats.blockedMoves.push({ x: tx, y: ty, z: tz, why: "fluid body" }); return { ok: false, message: "goto into fluid" }; }
      if (!AIR_RE.test(norm(feet.name)) || !AIR_RE.test(norm(head.name))) { stats.blockedMoves.push({ x: tx, y: ty, z: tz, why: "solid body" }); return { ok: false, message: "goto body solid" }; }
      if (floor.boundingBox !== "block" || FLUID_RE.test(norm(floor.name))) { stats.blockedMoves.push({ x: tx, y: ty, z: tz, why: "dry floor" }); return { ok: false, message: "goto floor not dry solid" }; }
      stats.gotos.push({ x: tx, y: ty, z: tz });
      stats.beatGotos += 1;
      bot.entity.position = new Vec3(tx, ty, tz);
      return { ok: true, message: "went" };
    }
    if (action.type === "place") { world.set(action.x, action.y, action.z, action.item || "cobblestone"); return { ok: true, message: "placed" }; }
    return { ok: false, message: `refused ${action.type}` };
  };
}
async function runAsc(bot, state, exec, opts = {}) {
  const budget = opts.budget || { count: 0, max: opts.maxGoto ?? 2 };
  const logs = [];
  const ctx = {
    state,
    control: opts.control || null,
    token: opts.token || null,
    mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
    gotoBudget: budget,
    log: (line) => logs.push(String(line)),
    executeAction: exec,
  };
  const res = await ascendToSurface(bot, ctx, opts.maxSteps ?? 8, { gotoBudget: budget });
  return { res, budget, logs };
}
describe("m2b22-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] #19V y=48 void=4 escalated+exhausted: dry step-down, dry 1x2 corridor, stair resumes above y=48", async () => {
  const w = makeWorld();
  w.fill(-2, 44, -2, 5, 55, 2, "stone");
  w.fill(-1, 48, -1, 1, 51, 1, "air");
  w.set(0, 51, 0, "water");
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) w.set(dx, 47, dz, "air");
  const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
  const probeState = { _portalAscentDir: 0, memory: {}, _portalAscentMemory: { planIndex: 2, plan: "stair", blockedStreak: 0 } };
  const probeStats = newStats();
  const probe = await runAsc(bot, probeState, makeExec(bot, w, probeStats), { maxSteps: 1, maxGoto: 2 });
  assert.equal(probe.res.blockedBy, "void=4", `stair turns must all fail with void=4: ${JSON.stringify(probe.res)}`);
  assert.equal(probeStats.digs.length + probeStats.gotos.length, 0, "void=4 probe does not dig or move");
  const state = {
    _portalAscentDir: 0,
    memory: {},
    _portalAscentMemory: { planIndex: 3, plan: "escape", blockedStreak: 2, exhausted: true, noProgress: 2, visitedEdges: {}, lastEdge: null, ladderCells: [] },
  };
  const stats = newStats();
  const exec = makeExec(bot, w, stats);
  const b1 = await runAsc(bot, state, exec, { maxSteps: 2, maxGoto: 2 });
  assert.equal(Math.floor(bot.entity.position.y), 47, `beat1 dry step-down to y=47: ${JSON.stringify(bot.entity.position)}`);
  assert.ok(stats.beatGotos <= 2, `beat1 gotoBudget <= 2: ${stats.beatGotos}`);
  assert.equal(stats.digs.length, 1, `beat1 digs the single dry support cell: ${JSON.stringify(stats.digs)}`);
  assert.equal(stats.digs[0].pick, "stone_pickaxe", `step-down uses stone_pickaxe only: ${JSON.stringify(stats.digs)}`);
  assert.equal(state._portalAscentDryBypass?.active, true, "bypass stays active right after step-down");
  assert.equal(state._portalAscentDryBypass?.down, 1, "down=1 after the first step-down");
  assert.equal(state._portalAscentMemory.blockedStreak, 0, `progress clears blockedStreak (b1=${JSON.stringify(b1.res)})`);
  assert.equal(state._portalAscentMemory.exhausted, false, "progress clears exhausted");
  stats.beatGotos = 0;
  const b2 = await runAsc(bot, state, exec, { maxSteps: 1, maxGoto: 2 });
  assert.ok(stats.beatGotos <= 2, `beat2 gotoBudget <= 2: ${stats.beatGotos}`);
  assert.equal(Math.floor(bot.entity.position.x), 2, `beat2 tunnels east to x=2: ${JSON.stringify(bot.entity.position)}`);
  assert.equal(Math.floor(bot.entity.position.y), 47, "beat2 stays on y=47");
  assert.equal(state._portalAscentDryBypass, undefined, `dry column + solid stone exits bypass (b2=${JSON.stringify(b2.res)})`);
  for (let beat = 0; beat < 6 && Math.floor(bot.entity.position.y) <= 48; beat += 1) {
    stats.beatGotos = 0;
    await runAsc(bot, state, exec, { maxSteps: 8, maxGoto: 2 });
    assert.ok(stats.beatGotos <= 2, `resume beat gotoBudget <= 2: ${stats.beatGotos}`);
  }
  assert.ok(Math.floor(bot.entity.position.y) > 48, `stair resumes above y=48, at ${JSON.stringify(bot.entity.position)}`);
  assert.ok(stats.digs.length >= 3 && stats.digs.every((d) => d.pick === "stone_pickaxe"), `every dry dig uses stone_pickaxe: ${JSON.stringify(stats.digs)}`);
  assert.equal(stats.ironDigs, 0, "iron_pickaxe is never used");
  const iron = bot.inventory.items().find((it) => it.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed) || 0, 0, "iron_pickaxe wear stays 0");
  assert.equal(stats.breaches.length, 0, `no water/lava/waterlogged dig: ${JSON.stringify(stats.breaches)}`);
  assert.equal(stats.waterEntries, 0, "no goto enters water");
  assert.equal(skyExit(bot, bot.entity.position), false, "synthetic sky light is not a real surface exit");
});
test("[QA-2] ascentBodyHazard water/lava/gravity, 15s dir bans, anti-reverse, stone_pickaxe-only and _toolLock", async () => {
  {
    const w = makeWorld();
    const [name, props] = ["oak_slab", { waterlogged: "true", type: "bottom" }];
    w.set(0, 48, 0, "air"); w.set(0, 49, 0, "air"); w.set(0, 47, 0, "stone");
    // east: waterlogged first cell then water; south: lava; west: water head; north: clean stone run of 2
    w.waterlogged(1, 48, 0, name); w.set(1, 49, 0, "air"); w.set(1, 50, 0, "stone"); w.set(1, 47, 0, "stone");
    w.set(2, 48, 0, "water"); w.set(2, 49, 0, "water");
    w.set(0, 48, 1, "lava"); w.set(0, 49, 1, "air"); w.set(0, 50, 1, "stone"); w.set(0, 47, 1, "stone");
    w.set(-1, 48, 0, "stone"); w.set(-1, 49, 0, "water"); w.set(-1, 50, 0, "stone"); w.set(-1, 47, 0, "stone");
    for (const z of [-1, -2]) {
      w.set(0, 48, z, "stone"); w.set(0, 49, z, "stone"); w.set(0, 50, z, "stone"); w.set(0, 47, z, "stone");
      for (const x of [-1, 1]) { w.set(x, 48, z, "stone"); w.set(x, 49, z, "stone"); }
    }
    w.set(0, 47, -3, "air"); w.set(0, 48, -3, "air");
    const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
    const state = { _portalAscentDir: 0, _portalAscentEscapeDir: 0, memory: {}, _portalAscentDryBypass: { active: true, dir: 0, bans: {} } };
    const stats = newStats();
    const exec = makeExec(bot, w, stats);
    const r = await runAsc(bot, state, exec, { maxSteps: 1, maxGoto: 2 });
    assert.equal(stats.gotos.length, 2, `2A chooses the only clean direction with 2 gotos: ${JSON.stringify(stats.gotos)}`);
    assert.ok(stats.gotos.every((g) => Math.abs(g.x - 0.5) < 0.01 && g.z < 0), `2A all gotos go north: ${JSON.stringify(stats.gotos)}`);
    assert.ok(stats.digs.length >= 2 && stats.digs.every((d) => d.z <= -1 && d.x === 0 && d.pick === "stone_pickaxe"), `2A only dry stone north is dug: ${JSON.stringify(stats.digs)}`);
    assert.equal(stats.breaches.length, 0, `2A no waterlogged/lava/water dig: ${JSON.stringify(stats.breaches)}`);
    assert.equal(stats.ironDigs, 0, "2A iron_pickaxe never used");
    const slab = w.blockAt({ x: 1, y: 48, z: 0 });
    assert.equal(slab?.getProperties?.().waterlogged, true, "2A waterlogged slab stays intact");
    assert.equal(Math.floor(bot.entity.position.z), -2, `2A reached north run end: ${JSON.stringify(bot.entity.position)} (${JSON.stringify(r.res)})`);
  }
  {
    const w = makeWorld();
    w.fill(-3, 44, -3, 3, 52, 3, "stone");
    for (const [x, y, z] of [[1, 48, 0], [1, 49, 0], [1, 50, 0], [0, 48, 0], [0, 49, 0], [-1, 48, 0], [-1, 49, 0]]) w.set(x, y, z, "air");
    for (const [x, y, z] of [[2, 48, 0], [2, 49, 0], [1, 48, 1], [1, 49, 1], [1, 48, -1], [1, 49, -1]]) w.set(x, y, z, "water");
    w.set(1, 47, 0, "water");
    const bot = makeBot(w, { x: 1.5, y: 48, z: 0.5 }, kit());
    const state = {
      _portalAscentDir: 2, _portalAscentEscapeDir: 2, memory: {},
      _portalAscentMemory: { lastEdge: { from: "0,48,0", to: "1,48,0", y: 48, sig: invSig(bot) }, visitedEdges: {} },
      _portalAscentDryBypass: { active: true, dir: 2, bans: {}, key: "1,48,0" },
    };
    const stats = newStats();
    const exec = makeExec(bot, w, stats);
    const r = await runAsc(bot, state, exec, { maxSteps: 1, maxGoto: 2 });
    assert.equal(stats.gotos.length, 0, `2A anti-reverse forbids jumping back A<-B: ${JSON.stringify(stats.gotos)}`);
    assert.equal(stats.digs.length, 0, "2A reverse cell is open so nothing is dug");
    assert.equal(Math.floor(bot.entity.position.x), 1, "2A bot stays at B");
    assert.equal(r.res.blockedBy, "water", `2A step-down refused on water below: ${JSON.stringify(r.res)}`);
    const bp = state._portalAscentDryBypass;
    const ban = Number(bp?.bans?.[2]);
    assert.ok(ban > Date.now() + 14000 && ban < Date.now() + 16000, `2A failed dir gets a ~15s ban: ${ban - Date.now()}`);
    assert.equal(bp?.active, true, "2A bypass stays active after the refused step-down");
    bot.entity.position = new Vec3(3.5, 48, 0.5);
    for (const [x, y, z] of [[3, 48, 0], [3, 49, 0]]) w.set(x, y, z, "air");
    for (const [x, y, z] of [[2, 48, 0], [2, 49, 0], [4, 48, 0], [4, 49, 0], [3, 48, 1], [3, 49, 1], [3, 48, -1], [3, 49, -1], [3, 47, 0]]) w.set(x, y, z, "water");
    const stats2 = newStats();
    await runAsc(bot, state, makeExec(bot, w, stats2), { maxSteps: 1, maxGoto: 2 });
    assert.equal(bp.key, "3,48,0", "2A key follows the moved cell");
    assert.equal(Object.keys(bp.bans || {}).length, 0, `2A dir bans reset on (x,y,z) change: ${JSON.stringify(bp.bans)}`);
    assert.equal(stats2.gotos.length + stats2.digs.length, 0, "2A no move/dig in fully wet cell");
  }
  {
    const w = makeWorld();
    w.fill(-2, 44, -2, 2, 52, 2, "stone");
    w.set(0, 48, 0, "air"); w.set(0, 49, 0, "air");
    for (const [x, y, z] of [[1, 48, 0], [1, 49, 0]]) w.set(x, y, z, "air");
    const iron = item("iron_pickaxe");
    const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, [iron]);
    const state = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, dir: 0, bans: {} } };
    const stats = newStats();
    const r = await runAsc(bot, state, makeExec(bot, w, stats), { maxSteps: 1, maxGoto: 2 });
    assert.equal(stats.digs.length, 0, `2B no stone_pickaxe: refuses to dig: ${JSON.stringify(stats.digs)}`);
    assert.equal(stats.ironDigs, 0, "2B iron_pickaxe never strikes");
    assert.equal(Number(iron.durabilityUsed), 0, "2B iron_pickaxe wear 0");
    assert.equal(r.res.blockedBy, "pick", `2B step-down refused for missing stone pick: ${JSON.stringify(r.res)}`);
    assert.equal(w.blockAt({ x: 2, y: 48, z: 0 })?.name, "stone", "2B corridor rock stays untouched");
  }
  for (const initial of [false, true]) {
    const w = makeWorld();
    w.fill(-2, 44, -2, 2, 52, 2, "stone");
    w.set(0, 48, 0, "air"); w.set(0, 49, 0, "air");
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { w.set(dx, 48, dz, "water"); w.set(dx, 49, dz, "water"); }
    const stone = item("stone_pickaxe");
    const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, [stone, item("iron_pickaxe")], { held: stone, toolLock: initial });
    const state = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, dir: 0, bans: {} } };
    const stats = newStats();
    const control = new MotionControl({ generation: 1 });
    const token = control.acquire("m2b22qa");
    const raw = makeExec(bot, w, stats);
    let lockDuringDig = null;
    const exec = async (b, action) => {
      if (action.type === "dig") { lockDuringDig = b._toolLock; control.release(token); return { ok: true, message: "dug" }; }
      return raw(b, action);
    };
    let caught = null;
    try { await runAsc(bot, state, exec, { maxSteps: 1, maxGoto: 2, control, token }); } catch (err) { caught = err; }
    assert.ok(caught instanceof Error, `2B lock=${initial}: exception propagates from dig/equip`);
    assert.equal(lockDuringDig, true, `2B lock=${initial}: _toolLock was held during dig`);
    assert.equal(bot._toolLock, initial, `2B lock=${initial}: _toolLock restored in finally`);
  }
});
test("[QA-3] bounded dry step-down 1..3, down ceiling, hazard refusals and active m2b5 aquifer zone", async () => {
  {
    const w = makeWorld();
    w.fill(-3, 44, -3, 5, 56, 3, "stone");
    for (const [x, y, z] of [[0, 48, 0], [0, 49, 0], [0, 50, 0], [1, 47, 0], [-1, 47, 0], [0, 47, 1], [0, 47, -1]]) w.set(x, y, z, "air");
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      w.set(dx, 48, dz, "air"); w.set(dx, 49, dz, "air"); w.set(dx, 50, dz, "water");
    }
    w.set(2, 48, 0, "stone"); w.set(2, 47, 0, "stone");
    for (let y = 49; y <= 58; y += 1) w.set(2, y, 0, "air");
    w.set(2, 47, 1, "stone");
    const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
    const state = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
    const stats = newStats();
    const exec = makeExec(bot, w, stats);
    await runAsc(bot, state, exec, { maxSteps: 1, maxGoto: 2 });
    assert.equal(Math.floor(bot.entity.position.y), 47, `3A step-down lands on y=47: ${JSON.stringify(bot.entity.position)}`);
    assert.equal(state._portalAscentDryBypass?.active, true, "3A bypass stays active right after step-down");
    assert.equal(state._portalAscentDryBypass?.down, 1, "3A down=1 after step-down");
    assert.equal(stats.digs.length, 1, `3A step-down digs one cell: ${JSON.stringify(stats.digs)}`);
    assert.equal(stats.digs[0].pick, "stone_pickaxe", "3A step-down dig is stoneOnly/stone_pickaxe");
    const stats2 = newStats();
    const b2 = await runAsc(bot, state, makeExec(bot, w, stats2), { maxSteps: 1, maxGoto: 2 });
    assert.equal(Math.floor(bot.entity.position.y), 47, "3A lateral move stays at y=47");
    assert.ok(Math.floor(bot.entity.position.x) >= 2, `3A bypass moves sideways at y=47 to dry column: ${JSON.stringify(bot.entity.position)} (${JSON.stringify(b2.res)})`);
    assert.equal(state._portalAscentDryBypass, undefined, "3A bypass exits under dry column + solid stone");
    assert.equal(stats2.ironDigs, 0, "3A iron_pickaxe never used");
    assert.equal(stats2.breaches.length + stats.breaches.length, 0, "3A no wet dig");
  }
  {
    const w = makeWorld();
    w.fill(-3, 40, -3, 3, 52, 3, "stone");
    for (let y = 44; y <= 48; y += 1) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) w.set(dx, y, dz, "air");
    for (const [x, y, z] of [[0, 48, 0], [0, 49, 0], [0, 50, 0]]) w.set(x, y, z, "air");
    const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
    const state = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
    const stats = newStats();
    const exec = makeExec(bot, w, stats);
    await runAsc(bot, state, exec, { maxSteps: 8, maxGoto: 2 });
    assert.equal(state._portalAscentDryBypass?.down, 2, "3A cap: two step-downs per 2-goto beat");
    assert.equal(Math.floor(bot.entity.position.y), 46, `3A y=46 after beat1: ${JSON.stringify(bot.entity.position)}`);
    stats.beatGotos = 0;
    const b2 = await runAsc(bot, state, exec, { maxSteps: 8, maxGoto: 2 });
    assert.equal(state._portalAscentDryBypass?.down, 3, "3A cap: down reaches 3");
    assert.equal(Math.floor(bot.entity.position.y), 45, `3A stopped at 48-3=45: ${JSON.stringify(bot.entity.position)}`);
    assert.ok(stats.digs.every((d) => d.y >= 45 && d.pick === "stone_pickaxe"), `3A only 3 dry step-down cells dug with stone_pickaxe: ${JSON.stringify(stats.digs)}`);
    const stats3 = newStats();
    const b3 = await runAsc(bot, state, makeExec(bot, w, stats3), { maxSteps: 4, maxGoto: 2 });
    assert.equal(stats3.digs.length + stats3.gotos.length, 0, "3A fourth level down is refused with 0 digs/gotos");
    assert.equal(Math.floor(bot.entity.position.y), 45, "3A bot never descends below y=45");
    assert.equal(state._portalAscentDryBypass?.down, 3, "3A down never exceeds 3");
    assert.match(String(b3.res.message), /step-down refused/, `3A refusal reason: ${JSON.stringify(b3.res)}`);
    assert.equal(stats3.ironDigs, 0, "3A iron_pickaxe wear 0");
    assert.equal(stats3.breaches.length, 0, "3A no water dig");
  }
  {
    const w = makeWorld();
    const base = () => {
      for (const [x, y, z] of [[0, 48, 0], [0, 49, 0], [0, 50, 0], [0, 47, 0], [0, 46, 0]]) w.set(x, y, z, x === 0 && y <= 47 ? "stone" : "air");
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        w.set(dx, 48, dz, "air"); w.set(dx, 49, dz, "air"); w.set(dx, 50, dz, "water"); w.set(dx, 47, dz, "air");
      }
    };
    const cases = [
      ["water target", () => w.set(0, 47, 0, "water"), "water"],
      ["waterlogged target", () => w.waterlogged(0, 47, 0), "water"],
      ["lava target", () => w.set(0, 47, 0, "lava"), "water"],
      ["water floor", () => w.set(0, 46, 0, "water"), "water"],
      ["waterlogged floor", () => w.waterlogged(0, 46, 0), "water"],
      ["lava floor", () => w.set(0, 46, 0, "lava"), "water"],
      ["water lateral", () => w.set(1, 47, 0, "water"), "water"],
      ["waterlogged lateral", () => w.waterlogged(0, 47, 1), "water"],
      ["lava lateral", () => w.set(-1, 47, 0, "lava"), "water"],
      ["gravel lateral", () => w.set(0, 47, -1, "gravel"), "banned"],
      ["gravel target", () => w.set(0, 47, 0, "gravel"), "banned"],
      ["gravel floor", () => w.set(0, 46, 0, "gravel"), "banned"],
      ["obsidian target", () => w.set(0, 47, 0, "obsidian"), "banned"],
      ["bedrock lateral", () => w.set(1, 47, 0, "bedrock"), "banned"],
    ];
    for (const [label, mutate, expected] of cases) {
      base(); mutate();
      const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
      const state = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
      const stats = newStats();
      const r = await runAsc(bot, state, makeExec(bot, w, stats), { maxSteps: 1, maxGoto: 2 });
      assert.equal(stats.digs.length + stats.gotos.length, 0, `3B hazard ${label}: step-down blocked with 0 digs/gotos: ${JSON.stringify(stats)}`);
      assert.equal(r.res.blockedBy, expected, `3B hazard ${label}: blockedBy=${expected}: ${JSON.stringify(r.res)}`);
      assert.match(String(r.res.message), /step-down refused/, `3B hazard ${label}: refuses step-down: ${r.res.message}`);
      assert.equal(Math.floor(bot.entity.position.y), 48, `3B hazard ${label}: bot stays dry at y=48`);
    }
    base();
    const voidBot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit(), { blockAt: (p) => (Math.floor(p.y) === 47 && Math.floor(p.x) === 0 && Math.floor(p.z) === 0 ? null : w.blockAt(p)) });
    const voidState = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
    const voidStats = newStats();
    const vr = await runAsc(voidBot, voidState, makeExec(voidBot, w, voidStats), { maxSteps: 1, maxGoto: 2 });
    assert.equal(voidStats.digs.length + voidStats.gotos.length, 0, "3B void target: no dig/goto");
    assert.equal(vr.res.blockedBy, "void", `3B void target: blockedBy void: ${JSON.stringify(vr.res)}`);
    base();
    const wet = makeWorld();
    wet.set(0, 48, 0, "air"); wet.set(0, 49, 0, "air"); wet.set(0, 47, 0, "water"); wet.set(0, 46, 0, "water");
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let y = 47; y <= 50; y += 1) wet.set(dx, y, dz, "water");
    const wetBot = makeBot(wet, { x: 0.5, y: 48, z: 0.5 }, kit());
    const wetState = { _portalAscentDir: 0, memory: {}, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
    const wetStats = newStats();
    await runAsc(wetBot, wetState, makeExec(wetBot, wet, wetStats), { maxSteps: 2, maxGoto: 2 });
    assert.equal(wetStats.digs.length, 0, `3B surrounded by water: 0 digs: ${JSON.stringify(wetStats.digs)}`);
    assert.equal(wetStats.gotos.length, 0, "3B surrounded by water: 0 gotos/water entries");
    assert.equal(wetStats.waterEntries, 0, "3B surrounded by water: 0 water entries");
    assert.equal(wetStats.breaches.length, 0, "3B surrounded by water: no fluid dig breach");
    const wetIron = wetBot.inventory.items().find((it) => it.name === "iron_pickaxe");
    assert.equal(Number(wetIron?.durabilityUsed) || 0, 0, "3B surrounded by water: iron_pickaxe wear 0");
    assert.equal(Math.floor(wetBot.entity.position.y), 48, "3B surrounded by water: bot stays at y=48");
    // Direct-memory shape (sanity): only this shape is currently honoured by ascentAquiferBlocked.
    const now = Date.now();
    const zone = () => ({ center: { x: 0, y: 47, z: 0, at: now }, radius: 16, until: now + 300000, lowAir: 0, banned: 0, relocations: 0, escalatedAt: now, x: 0, y: 47, z: 0, oldCells: {}, bannedSeen: {}, escapeY: 48 });
    base();
    const directBot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
    const directState = { _portalAscentDir: 0, memory: { _aquiferEscalate: zone() }, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
    const directStats = newStats();
    const dr = await runAsc(directBot, directState, makeExec(directBot, w, directStats), { maxSteps: 1, maxGoto: 2 });
    assert.equal(directStats.digs.length + directStats.gotos.length, 0, `3B active aquifer zone on state.memory._aquiferEscalate blocks step-down: ${JSON.stringify(directStats)}`);
    assert.equal(dr.res.blockedBy, "banned", "3B aquifer refusal blockedBy banned");
    // Production m2b5 shape: aquifer escalation lives at state.memory.ironTunnel._aquiferEscalate.
    base();
    const zprod = zone();
    assert.ok(Number(zprod.until) > Date.now() && zprod.escapeY === 48, "3B production aquifer zone is active with escapeY=48");
    const prodBot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
    const prodState = { _portalAscentDir: 0, memory: { ironTunnel: { _aquiferEscalate: zprod } }, _portalAscentDryBypass: { active: true, down: 0, bans: {} } };
    const prodStats = newStats();
    const pr = await runAsc(prodBot, prodState, makeExec(prodBot, w, prodStats), { maxSteps: 1, maxGoto: 2 });
    assert.equal(prodStats.digs.length + prodStats.gotos.length, 0, `3B active m2b5 aquifer zone (state.memory.ironTunnel._aquiferEscalate, escapeY=48) must forbid dry step-down; got digs=${JSON.stringify(prodStats.digs)} gotos=${JSON.stringify(prodStats.gotos)} pos=${JSON.stringify(prodBot.entity.position)} res=${JSON.stringify(pr.res)}`);
    assert.equal(pr.res.blockedBy, "banned", "3B production aquifer refusal blockedBy banned");
    assert.equal(Math.floor(prodBot.entity.position.y), 48, "3B production aquifer zone keeps the bot out of y=47");
  }
});
test("[QA-4] cross-run state isolation and m2b12/m2b7 non-regression", async () => {
  {
    const w = makeWorld();
    w.set(0, 48, 0, "air"); w.set(0, 49, 0, "air"); w.set(0, 47, 0, "water");
    w.set(1, 48, 0, "water"); w.set(1, 49, 0, "water");
    w.set(-1, 48, 0, "water"); w.set(-1, 49, 0, "water");
    w.set(0, 48, 1, "water"); w.set(0, 49, 1, "water");
    for (const z of [-1, -2]) {
      w.set(0, 48, z, "stone"); w.set(0, 49, z, "stone"); w.set(0, 50, z, "stone"); w.set(0, 47, z, "stone");
      for (const x of [-1, 1]) { w.set(x, 48, z, "stone"); w.set(x, 49, z, "stone"); }
    }
    const bot = makeBot(w, { x: 0.5, y: 48, z: 0.5 }, kit());
    const future = Date.now() + 15000;
    const stateA = { _portalAscentDir: 3, _portalAscentEscapeDir: 3, memory: {}, _portalAscentDryBypass: { active: true, dir: 3, bans: { 3: future }, key: "0,48,0" } };
    const statsA = newStats();
    const ra = await runAsc(bot, stateA, makeExec(bot, w, statsA), { maxSteps: 1, maxGoto: 2 });
    assert.equal(statsA.gotos.length + statsA.digs.length, 0, `4A state A north ban blocks escape: ${JSON.stringify(statsA)}`);
    assert.equal(ra.res.blockedBy, "water", "4A state A refuses step-down on water below");
    const stateB = { _portalAscentDir: 3, _portalAscentEscapeDir: 3, memory: {}, _portalAscentDryBypass: { active: true, dir: 3, bans: {}, key: "0,48,0" } };
    assert.notEqual(stateA._portalAscentDryBypass, stateB._portalAscentDryBypass, "4A bypass objects are not shared");
    const statsB = newStats();
    await runAsc(bot, stateB, makeExec(bot, w, statsB), { maxSteps: 1, maxGoto: 2 });
    assert.equal(statsB.gotos.length, 2, `4A state B has no inherited north ban and moves north: ${JSON.stringify(statsB.gotos)}`);
    assert.equal(Math.floor(bot.entity.position.z), -2, `4A state B reaches dry column: ${JSON.stringify(bot.entity.position)}`);
    assert.equal(stateB._portalAscentDryBypass, undefined, "4A state B exits bypass at dry column");
    assert.equal(Number(stateA._portalAscentDryBypass?.bans?.[3]), future, "4A state A ban object is untouched by run B");
    assert.equal(stateA._portalAscentDryBypass?.active, true, "4A state A bypass remains active");
  }
  {
    const w = makeWorld();
    w.set(0, 61, 0, "stone"); w.set(0, 63, 0, "water"); w.set(4, 61, 0, "stone");
    const bot = makeBot(w, { x: 0.5, y: 62, z: 0.5 }, kit());
    const state = { memory: {} };
    const stats = newStats();
    const r = await runAsc(bot, state, makeExec(bot, w, stats), { maxSteps: 1, maxGoto: 2 });
    assert.ok(stats.gotos.length === 1 && stats.beatGotos <= 2, `4B m2b12 water-ceiling one goto: ${JSON.stringify(stats.gotos)}`);
    assert.equal(Math.floor(bot.entity.position.x), 4, `4B m2b12 dry shore x=4: ${JSON.stringify(bot.entity.position)} (${JSON.stringify(r.res)})`);
    assert.equal(Math.floor(bot.entity.position.y), 62, "4B m2b12 shore stand y=62");
    assert.equal(stats.digs.length, 0, "4B m2b12 water-ceiling escape digs nothing");
    assert.equal(stats.breaches.length + stats.waterEntries, 0, "4B m2b12 no water dig/entry");
    assert.equal(stats.ironDigs, 0, "4B m2b12 iron_pickaxe wear 0");
    const bans = state._portalWaterCeilingBans || {};
    assert.ok(Number(bans["0,0"]) > Date.now() + 55000, `4B m2b12 60s water-ceiling ban: ${JSON.stringify(bans)}`);
    assert.equal(state._portalAscentDryBypass, undefined, "4B m2b12 does not engage m2b22 dry bypass");
  }
  {
    const w = makeWorld();
    for (let x = 0; x <= 2; x += 1) { w.set(x, 19, 0, "stone"); w.set(x, 20, 0, "air"); w.set(x, 21, 0, "air"); w.set(x, 22, 0, "air"); }
    w.set(-1, 20, 0, "stone"); w.set(-1, 21, 0, "air"); w.set(-1, 22, 0, "air"); w.set(-1, 23, 0, "air");
    const trail = [{ x: 0, y: 20, z: 0 }, { x: 1, y: 20, z: 0 }, { x: 2, y: 20, z: 0 }];
    const bot = makeBot(w, { x: 2.5, y: 20, z: 0.5 }, kit());
    const state = {
      memory: { ironTunnel: { trail } }, _portalAscentDir: 2, _portalAscentColumn: { x: -5, y: 20, z: 0 },
      _portalAscentMemory: { planIndex: 0, plan: "trail" },
    };
    const stats = newStats();
    const r = await runAsc(bot, state, makeExec(bot, w, stats), { maxSteps: 8, maxGoto: 2 });
    const mem = state._portalAscentMemory;
    assert.equal(mem.plan, "stair", `4C m2b7 flat trail collapses to stair plan: ${JSON.stringify(mem)}`);
    assert.ok(stats.gotos.length >= 1 && stats.gotos.length <= 2, `4C m2b7 gotoBudget <= 2: ${JSON.stringify(stats.gotos)}`);
    assert.ok(stats.gotos.some((g) => Math.floor(g.y) >= 21), `4C m2b7 same-tick stair goto after flat trail: ${JSON.stringify(stats.gotos)} (${JSON.stringify(r.res)})`);
    assert.ok(Math.floor(bot.entity.position.y) >= 21, `4C m2b7 climbed to y>=21: ${JSON.stringify(bot.entity.position)}`);
    assert.equal(stats.breaches.length + stats.waterEntries, 0, "4C m2b7 no water dig/entry");
    assert.equal(stats.ironDigs, 0, "4C m2b7 iron_pickaxe wear 0");
  }
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
});
test("[QA-5] immutable git audit 9988baf..b35d897, frozen files, coord literals and hygiene", () => { try { process.on("warning", onWarn);
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "9988baf", "b35d897", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  assert.equal(rows.length, 1, "only portal.js changed in 9988baf..b35d897");
  assert.equal(rows[0][2], "agent/src/stages/overworld/portal.js");
  const add = Number(rows[0][0]), del = Number(rows[0][1]);
  assert.ok(add > 0 && add - del <= 55, `portal.js net <= +55 (${add}/-${del})`);
  assert.equal(git("diff", "--name-only", "9988baf", "b35d897", "--", "agent/test/").trim(), "", "agent/test/ untouched in immutable range");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "b35d897", "--", ...frozen).trim(), "", "frozen 875ed33..b35d897 = 0");
  assert.equal(git("diff", "9988baf", "b35d897", "--", ...frozen).trim(), "", "frozen 9988baf..b35d897 = 0");
  const commitFiles = git("show", "--name-only", "--format=", "b35d897").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/stages/overworld/portal.js"]);
  const added = git("diff", "9988baf", "b35d897", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(git("diff", "--check", "9988baf", "b35d897").trim(), "", "git diff --check clean for immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  const tok = "HE" + "AD";
  assert.equal(self.includes(tok), false, "no floating head reference");
  assert.equal(/git\(\s*["']diff["']\s*,\s*["']b35d897["']/.test(self), false, "no one-arg git diff b35d897");
  assert.equal(/\bsetTimeout\s*\(/.test(self), false, "no real timer calls in test file");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
} finally { process.off("warning", onWarn); } }); });
