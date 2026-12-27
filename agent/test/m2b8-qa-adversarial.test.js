// m2b8 independent adversarial QA for commit 6e90316 (lava-mold.js + portal.js).
// Real engine exports on a prismarine-world 1.21.1; no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { Vec3 } from "vec3";
import { createMoldState, executeLavaMoldStep, MOLD_INTERIOR_UV, MOLD_RING_UV } from "../src/stages/overworld/lava-mold.js";
import { createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";

const requireFromTest = createRequire(import.meta.url);
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const { RaycastIterator } = prismarineWorldFactory.iterators;
const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const STONE = registry.blocksByName.stone.defaultState;
const LAVA = registry.blocksByName.lava.defaultState;
const WATER = registry.blocksByName.water.defaultState;
const OBSIDIAN = registry.blocksByName.obsidian.defaultState;
const COBBLESTONE = registry.blocksByName.cobblestone.defaultState;
const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
const BASE_KIT = { cobblestone: 64, bucket: 1, water_bucket: 1, flint_and_steel: 1, stone_pickaxe: 1, iron_pickaxe: 1, cooked_beef: 4, oak_log: 3, stick: 4, crafting_table: 1 };
const MOLD_MC = { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName, itemsByName: registry.itemsByName };
const STAGE_MC = { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName };
let q1 = null;

function SB(world, x, y, z, value) {
  const state = typeof value === "string" ? registry.blocksByName[value].defaultState : value;
  world.setBlockStateId(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), state);
}
function mw(x0, x1, z0, z1, gy = 63, filler = "stone") {
  const aw = new World(null, null);
  const world = aw.sync;
  const state = filler ? registry.blocksByName[filler].defaultState : 0;
  for (let cx = Math.floor(x0 / 16); cx <= Math.floor(x1 / 16); cx += 1) {
    for (let cz = Math.floor(z0 / 16); cz <= Math.floor(z1 / 16); cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      if (filler) for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId({ x, y: gy, z }, state);
      aw.setLoadedColumn(cx, cz, chunk);
    }
  }
  return world;
}
function lakeSources(x0, z0, w, d, y) {
  const out = [];
  for (let x = x0; x < x0 + w; x += 1) for (let z = z0; z < z0 + d; z += 1) out.push({ x, y, z });
  return out;
}
function makeMoldBot(world, pos, kit = BASE_KIT) {
  const counts = new Map(Object.entries(kit));
  const events = { place: [], dig: [], activate: [], goto: [], scooped: [], ironUses: 0, axes: [] };
  const controls = { forward: false, jump: false };
  const bot = { entity: { position: new Vec3(...pos), eyeHeight: 1.62, height: 1.8 }, world, registry, game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, health: 20, food: 20, held: null, lookDir: new Vec3(0, 0, 1), state: null, __events: events, __stats: { hazards: [], sleeps: [] } };
  bot.inventory = {
    items() { return [...counts.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, type: registry.itemsByName[name]?.id ?? 0, metadata: 0, nbt: null, durabilityUsed: 0 })); },
    count(name) { return Number(counts.get(name) || 0); },
    remove(name, n) { let left = n; for (const [key, c] of counts) { if (key !== name || left <= 0) continue; const take = Math.min(left, c); counts.set(key, c - take); left -= take; } return n - left; },
  };
  Object.defineProperty(bot, "heldItem", { get() { if (!bot.held || (counts.get(bot.held) || 0) <= 0) return null; return { name: bot.held, count: counts.get(bot.held), type: registry.itemsByName[bot.held]?.id ?? 0 }; } });
  const eye = () => new Vec3(Number(bot.entity.position.x), Number(bot.entity.position.y) + 1.62, Number(bot.entity.position.z));
  bot.blockAt = (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  bot.equip = async (it) => { if ((counts.get(it.name) || 0) <= 0) throw new Error(`missing ${it.name}`); bot.held = it.name; };
  bot.lookAt = async (point) => { const f = eye(); const d = new Vec3(Number(point.x) - f.x, Number(point.y) - f.y, Number(point.z) - f.z); if (d.norm() < 1e-6) return; bot.lookDir = d.normalize(); };
  bot.look = async (yaw) => { bot.lookDir = new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw)); };
  bot.setControlState = (k, v) => { if (k in controls) controls[k] = !!v; };
  bot.clearControlStates = () => { controls.forward = false; controls.jump = false; };
  bot.__advance = (ms) => {
    bot.__stats.sleeps.push(Number(ms) || 0);
    if (!controls.forward) return;
    const p = bot.entity.position;
    let dist = 4.317 * (Number(ms) || 0) / 1000;
    const solid = (b) => !!b && b.boundingBox === "block" && !FLUID_RE.test(b.name) && !HOT_RE.test(b.name);
    while (dist > 1e-6) {
      const step = Math.min(0.05, dist); dist -= step;
      const nx = p.x + bot.lookDir.x * step, nz = p.z + bot.lookDir.z * step;
      const fy = Math.floor(p.y + 1e-6), cx = Math.floor(nx), cz = Math.floor(nz);
      const foot = bot.blockAt({ x: cx, y: fy, z: cz }), head = bot.blockAt({ x: cx, y: fy + 1, z: cz });
      if (solid(foot) || solid(head)) { if (controls.jump && solid(foot) && !solid(head) && !solid(bot.blockAt({ x: cx, y: fy + 2, z: cz }))) p.y = fy + 1; else break; }
      const floor = bot.blockAt({ x: cx, y: fy - 1, z: cz });
      if (!solid(floor)) { let drop = 0; while (drop < 6 && !solid(bot.blockAt({ x: cx, y: fy - 1 - drop, z: cz }))) drop += 1; if (drop >= 2) bot.__stats.hazards.push({ type: "pit", x: cx, y: fy, z: cz }); if (drop >= 6) break; p.x = nx; p.z = nz; p.y = fy - drop; continue; }
      for (const nm of [foot?.name, head?.name]) { const type = FLUID_RE.test(nm || "") ? (/lava/.test(nm) ? "lava" : "water") : HOT_RE.test(nm || "") ? "hot" : null; if (type) bot.__stats.hazards.push({ type, x: cx, y: fy, z: cz }); }
      p.x = nx; p.z = nz;
    }
  };
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position, max = Number(opts.maxDistance ?? 16), out = [];
    for (let x = Math.floor(me.x) - 10; x <= Math.floor(me.x) + 10; x += 1) for (let z = Math.floor(me.z) - 10; z <= Math.floor(me.z) + 10; z += 1) for (let y = Math.floor(me.y) - 4; y <= Math.floor(me.y) + 8; y += 1) {
      const b = bot.blockAt(new Vec3(x, y, z)); if (!b) continue; if (b.position.distanceTo(me) > max) continue; if (opts.matching && !opts.matching(b)) continue; out.push(b.position); if (out.length >= (opts.count || 64)) return out;
    }
    return out;
  };
  bot.findBlock = (opts = {}) => { const p = bot.findBlocks({ ...opts, count: 1 })[0]; return p ? bot.blockAt(p) : null; };
  const replaceable = (b) => !b || AIR_RE.test(b.name) || /^(short_grass|tall_grass|fern|large_fern|snow|snow_layer)$/.test(b.name);
  const isLava = (b) => b?.name === "lava" && Number(b?.getProperties?.().level ?? 0) === 0;
  const isWater = (b) => b?.name === "water" && Number(b?.getProperties?.().level ?? 0) === 0;
  const swap = (from, to) => { counts.set(from, (counts.get(from) || 0) - 1); counts.set(to, (counts.get(to) || 0) + 1); bot.held = to; };
  const convertAdjacentLava = (cell) => { for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) { const b = bot.blockAt(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz)); if (isLava(b)) SB(world, cell.x + dx, cell.y + dy, cell.z + dz, OBSIDIAN); } };
  const raycastSource = (from, dir, range) => { const iter = new RaycastIterator(from, dir, range); let pos = from; while (pos) { const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)); const b = world.getBlock(cell); if (b) { if (isLava(b) || isWater(b)) return b; if (b.boundingBox === "block" && b.name !== "nether_portal") return null; } pos = iter.next(); } return null; };
  bot.activateItem = async () => {
    const held = bot.held; if (!held) return; const from = eye(); const dir = bot.lookDir || new Vec3(0, 0, 1);
    events.activate.push({ item: held, at: { x: from.x, y: from.y, z: from.z }, dir: { x: dir.x, y: dir.y, z: dir.z } });
    if (held === "bucket") { const src = raycastSource(from, dir, 4.5); if (!src) return; world.setBlockStateId(src.position, 0); swap("bucket", src.name === "lava" ? "lava_bucket" : "water_bucket"); events.scooped.push({ x: src.position.x, y: src.position.y, z: src.position.z, fluid: src.name }); return; }
    if (held === "lava_bucket" || held === "water_bucket") {
      const hit = world.raycast(from, dir, 4.5); if (!hit) return;
      const fv = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]][hit.face] || [0, 1, 0];
      const place = hit.position.plus(new Vec3(fv[0], fv[1], fv[2]));
      if (!replaceable(world.getBlock(place))) return;
      SB(world, place.x, place.y, place.z, held === "lava_bucket" ? LAVA : WATER); swap(held, "bucket"); if (held === "water_bucket") convertAdjacentLava(place); return;
    }
    if (held === "flint_and_steel") {
      const hit = world.raycast(from, dir, 4.5); if (!hit || hit.name !== "obsidian" || hit.face !== 1) return;
      const mold = bot.state?._lavaMold; if (!mold) return;
      const target = hit.position.plus(new Vec3(0, 1, 0));
      const axisX = mold.axis !== "z"; const u = axisX ? Math.floor(target.x) - mold.ox : Math.floor(target.z) - mold.oz; const v = Math.floor(target.y) - mold.oy;
      if (!(v === 1 && (u === 1 || u === 2))) return;
      const st = registry.blocksByName.nether_portal.defaultState; const stateId = mold.axis === "z" ? registry.blocksByName.nether_portal.maxStateId : st;
      for (const [cu, cv] of MOLD_INTERIOR_UV) { const p = axisX ? new Vec3(mold.ox + cu, mold.oy + cv, mold.oz) : new Vec3(mold.ox, mold.oy + cv, mold.oz + cu); SB(world, p.x, p.y, p.z, stateId); }
      events.axes.push(mold.axis);
    }
  };
  bot.placeBlock = async (ref, faceVec) => {
    const target = ref.position.plus(faceVec); const existing = world.getBlock(target);
    if (!replaceable(existing)) throw new Error(`occupied ${existing?.name}`);
    const held = bot.held; if (!held || !registry.blocksByName[held]) throw new Error(`no placeable ${held}`);
    const faceCenter = ref.position.offset(0.5, 0.5, 0.5).add(new Vec3(faceVec.x * 0.5, faceVec.y * 0.5, faceVec.z * 0.5));
    if (eye().distanceTo(faceCenter) > 4.5 + 1e-6) throw new Error("out of reach");
    SB(world, target.x, target.y, target.z, registry.blocksByName[held].defaultState);
    events.place.push({ x: target.x, y: target.y, z: target.z, item: held });
    counts.set(held, (counts.get(held) || 0) - 1); if ((counts.get(held) || 0) <= 0) bot.held = null;
  };
  bot.dig = async (block) => { const held = bot.held; events.dig.push({ x: block.position.x, y: block.position.y, z: block.position.z, name: block.name, held }); if (held === "iron_pickaxe") events.ironUses += 1; world.setBlockStateId(block.position, 0); };
  const executeAction = async (_b, a) => {
    if (a.type !== "goto") throw new Error(`unexpected action ${a.type}`);
    events.goto.push({ x: a.x, y: a.y, z: a.z }); bot.entity.position.set(a.x, a.y, a.z); return { ok: true, message: "went" };
  };
  return { bot, world, events, executeAction };
}
function buildCastSite(world, state, pool, { ox = 8, oy = 64, oz = 9, castIndex = 5, obsidian = true } = {}) {
  for (let u = 0; u <= 3; u += 1) for (let v = 0; v <= 4; v += 1) SB(world, ox + u, oy + v, oz - 1, COBBLESTONE);
  for (let u = 0; u <= 3; u += 1) { const h = u <= 0 ? 1 : u === 1 ? 2 : 3; for (let v = 0; v < h; v += 1) SB(world, ox + u, oy + v, oz + 2, COBBLESTONE); }
  if (obsidian) { SB(world, ox + 1, oy, oz, OBSIDIAN); SB(world, ox + 2, oy, oz, OBSIDIAN); }
  const mold = createMoldState({ ox, oy, oz, axis: "x", front: 1 }, pool);
  mold.i = castIndex; state._lavaMold = mold; return mold;
}
function moldCtx(state, executeAction, sleep) {
  return { state, mcData: MOLD_MC, log: () => {}, gotoBudget: { count: 0, max: 2 }, moldSleep: sleep, executeAction };
}
function makeStageWorld() {
  const world = mw(-32, 63, -32, 63, 63, "stone");
  const col = world.getColumn?.(0, 0);
  if (col?.setSkyLight) for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 64; y <= 70; y += 1) col.setSkyLight(new Vec3(x, y, z), 15);
  return world;
}
function makeStageBot(world) {
  const slots = new Array(46).fill(null); let s = 9;
  for (const name of ["iron_pickaxe", "stone_pickaxe", "stone_pickaxe", "bucket", "water_bucket", "flint_and_steel", "oak_log", "stick", "crafting_table", "cobblestone", "coal", "cooked_beef"]) {
    slots[s] = { name, count: name === "cobblestone" ? 64 : name === "coal" ? 5 : name === "cooked_beef" ? 2 : name === "oak_log" ? 3 : name === "stick" ? 4 : 1, type: registry.itemsByName[name]?.id ?? 1, slot: s, metadata: 0, nbt: null, enchants: [], durabilityUsed: 0, maxDurability: registry.itemsByName[name]?.maxDurability }; s += 1;
  }
  const bot = new EventEmitter(); bot.username = "qa"; bot.registry = registry;
  bot.entity = { id: 0, position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0, height: 1.8, width: 0.6, eyeHeight: 1.62, onGround: true, effects: {}, attributes: {}, control: {}, isValid: true };
  bot.entities = {}; bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 }; bot.players = {};
  bot.inventory = { slots, items() { return slots.filter((e, i) => e && ![5, 6, 7, 8, 45].includes(i)); }, count(n) { return this.items().reduce((a, e) => a + (e.name === n ? Number(e.count) || 0 : 0), 0); }, remove(n, c) { let l = c; for (let i = 9; i < 45 && l > 0; i += 1) { const e = slots[i]; if (!e || e.name !== n) continue; const t = Math.min(l, Number(e.count) || 0); e.count -= t; l -= t; if (e.count <= 0) slots[i] = null; } return c - l; } };
  bot.blockAt = (p) => world.getBlock(new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)));
  bot.findBlocks = () => []; bot.findBlock = () => null;
  bot.placeBlock = async () => { throw new Error("no place"); }; bot.equip = async () => true;
  bot.look = async (y, p) => { bot.entity.yaw = y; bot.entity.pitch = p; }; bot.lookAt = async () => {};
  bot.setControlState = () => {}; bot.clearControlStates = () => {};
  const goalArgs = []; bot.pathfinder = { goal: null, goto() { return Promise.resolve(); }, setGoal(g) { goalArgs.push(g); this.goal = g; }, stop() { this.goal = null; } };
  bot.world = world; bot.__goalArgs = goalArgs; return bot;
}
async function runStage(world, state, exec) {
  const stage = createOverworldPortalStage(); const bot = makeStageBot(world);
  const control = new MotionControl({ generation: 1 }); const token = control.acquire("qa");
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [], actions = [];
  try {
    const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
    const res = await stage.step(bot, {
      bot, state, control, token, snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }), mcData: STAGE_MC,
      log: (l) => logs.push(String(l)),
      executeAction: async (b, a) => { actions.push({ ...a, pfGoal: bot.pathfinder.goal }); return await exec(b, a, actions); },
    });
    return { res, actions, logs, bot };
  } finally { tracker.detach(); control.release(token); }
}

describe("m2b8-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] #19I wet goal rejected (route) in scoop reposition keeps 2-obsidian site, bans stand 60s, finishes cast with 0 water", async () => {
  const world = mw(-16, 48, -16, 48, 63);
  const sources = lakeSources(8, 12, 5, 2, 63);
  for (const s of sources) SB(world, s.x, s.y, s.z, LAVA);
  const pool = { key: "8,12", pos: { x: 10, y: 63, z: 12 }, count: sources.length, sources };
  const h = makeMoldBot(world, [8.5, 64, 4.5], BASE_KIT);
  const state = {}; h.bot.state = state;
  buildCastSite(world, state, pool, { castIndex: 5, obsidian: true });
  let wetOnce = true, wetTarget = null, waterHits = 0, budgetMax = 0;
  const checkWater = () => { const p = h.bot.entity.position; for (const dy of [0, 1]) { const b = h.bot.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) + dy, Math.floor(p.z))); if (/^water$/.test(b?.name || "")) waterHits += 1; } };
  const ctx = moldCtx(state, async (b, a) => {
    if (a.type === "goto" && wetOnce) { wetOnce = false; wetTarget = { x: a.x, y: a.y, z: a.z }; return { ok: false, reason: "wet_goal", message: "wet goal rejected (route)" }; }
    const r = await h.executeAction(b, a);
    if (a.type === "goto") checkWater();
    return r;
  }, h.bot.__advance);
  checkWater();
  const t0 = Date.now();
  let last = null, first = null, firstState = null; const calls = [];
  let afterFirst = 0;
  for (let i = 0; i < 120 && !last?.lit; i += 1) {
    ctx.gotoBudget = { count: 0, max: 2 };
    last = await executeLavaMoldStep(h.bot, ctx, { pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
    calls.push(last); budgetMax = Math.max(budgetMax, ctx.gotoBudget.count);
    assert.notEqual(last?.ok, false, `QA-1 cast call ${i} failed: ${last?.message}`);
    assert.ok(ctx.gotoBudget.count <= 2, `QA-1 gotoBudget ${ctx.gotoBudget.count} > 2 (call ${i})`);
    checkWater();
    if (i === 0) {
      first = last; afterFirst = Date.now();
      firstState = {
        idle: state._lavaMoldIdle !== undefined,
        siteBan: state._moldSiteBans?.["8,64,9"] !== undefined,
        moldAlive: !!state._lavaMold,
        ox: state._lavaMold?.ox, oy: state._lavaMold?.oy, oz: state._lavaMold?.oz,
        poolBans: state._portalPoolBans !== undefined,
        bans: JSON.parse(JSON.stringify(state._lavaScoopBan || {})),
      };
    }
  }
  assert.equal(wetOnce, false, "QA-1 the first shore goto really returned wet goal rejected (route)");
  assert.ok(wetTarget, "QA-1 first wet goto target recorded");
  assert.equal(first?.deferred, true, `QA-1 first beat deferred: ${JSON.stringify(first)}`);
  assert.match(String(first?.message), /wet goal rejected \(route\)/, "QA-1 reason preserved on the first beat");
  const standKey = `${Math.floor(wetTarget.x)},${Math.floor(wetTarget.y)},${Math.floor(wetTarget.z)}`;
  assert.ok(firstState, "QA-1 first-beat state captured");
  const bans = firstState.bans;
  const standUntil = Number(bans[`stand:${standKey}`]);
  const pairEntry = Object.entries(bans).find(([k, v]) => k.startsWith("pair:") && k.endsWith(`>${standKey}`) && Number(v) > 0);
  assert.ok(standUntil > 0, `QA-1 wet stand ${standKey} banned: ${JSON.stringify(bans)}`);
  assert.ok(pairEntry, `QA-1 wet pair src>${standKey} banned: ${JSON.stringify(bans)}`);
  assert.ok(Math.abs((standUntil - afterFirst) - 60000) <= 5000, `QA-1 wet stand TTL ~60s: ${standUntil - afterFirst}`);
  assert.equal(firstState.idle, false, "QA-1 wet-route gave no idle strike");
  assert.equal(firstState.siteBan, false, "QA-1 site 8,64,9 not banned");
  assert.ok(firstState.moldAlive, "QA-1 active _lavaMold preserved");
  assert.deepEqual([firstState.ox, firstState.oy, firstState.oz], [8, 64, 9], "QA-1 same active site kept");
  assert.equal(firstState.poolBans, false, "QA-1 banPool not called");
  assert.match(String(calls[1]?.message), /repositioned for a lava scoop/, `QA-1 alternative dry stand chosen: ${calls[1]?.message}`);
  assert.match(String(calls[2]?.message), /scooped lava/, `QA-1 lava coaxed from the alternative stand: ${calls[2]?.message}`);
  assert.ok(h.events.goto.length >= 1 && (h.events.goto[0].x !== wetTarget.x || h.events.goto[0].z !== wetTarget.z), "QA-1 moved to an alternative dry stand");
  assert.ok(last?.lit, `QA-1 cast completed/lighted: ${JSON.stringify(last)}`);
  assert.equal(waterHits, 0, "QA-1 zero water entries");
  assert.equal(h.events.ironUses, 0, "QA-1 iron_pickaxe wear 0");
  assert.ok(budgetMax <= 2, `QA-1 max gotoBudget <= 2: ${budgetMax}`);
  q1 = { events: h.events, site: { ox: 8, oy: 64, oz: 9, front: 1 }, ironUses: h.events.ironUses, ironDurability: h.bot.inventory.items().find((i) => i.name === "iron_pickaxe")?.durabilityUsed ?? 0, durationMs: Date.now() - t0 };
});

test("[QA-2] hostile dead-end: every shore stand wet goal rejected re-sites to dry site B within <=8 beats without banPool", async () => {
  const world = mw(-16, 48, -16, 48, 63);
  const sources = lakeSources(8, 12, 5, 2, 63);
  for (const s of sources) SB(world, s.x, s.y, s.z, LAVA);
  const pool = { key: "8,12", pos: { x: 10, y: 63, z: 12 }, count: sources.length, sources };
  const h = makeMoldBot(world, [10.5, 64, 5.5], BASE_KIT);
  const state = {}; h.bot.state = state;
  buildCastSite(world, state, pool, { castIndex: 5, obsidian: true });
  const keep = new Set(["10,64,14"]);
  for (let x = 6; x <= 14; x += 1) for (let z = 10; z <= 15; z += 1) {
    if (keep.has(`${x},64,${z}`)) continue;
    if (x >= 8 && x <= 12 && z >= 12 && z <= 13) continue;
    const b = h.bot.blockAt(new Vec3(x, 64, z));
    if (b && AIR_RE.test(b.name)) SB(world, x, 64, z, WATER);
  }
  const gotos = [];
  const ctx = moldCtx(state, async (_b, a) => {
    if (a.type !== "goto") throw new Error(`unexpected action ${a.type}`);
    gotos.push({ x: a.x, y: a.y, z: a.z });
    return { ok: false, reason: "wet_goal", message: "wet goal rejected (route)" };
  }, h.bot.__advance);
  const res = []; let selected = null;
  for (let i = 0; i < 8; i += 1) {
    ctx.gotoBudget = { count: 0, max: 2 };
    const r = await executeLavaMoldStep(h.bot, ctx, { pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
    res.push(r);
    if (r.selected) { selected = { r, i }; break; }
  }
  const unique = [...new Set(gotos.map((g) => `${g.x},${g.y},${g.z}`))];
  assert.ok(gotos.length > unique.length, `QA-2 repeated the same wet ban stance (${gotos.length} gotos, ${unique.length} unique targets: ${JSON.stringify(gotos.slice(0, 8))})`);
  assert.ok(selected && selected.r.selected === true && state._lavaMold, `QA-2 no re-site within 8 beats: gotos=${JSON.stringify(gotos)} calls=${res.map((r) => r.message).join(" | ")}`);
  const next = state._lavaMold;
  assert.ok(!(next.ox === 8 && next.oy === 64 && next.oz === 9), "QA-2 re-sited to a different dry plane at the same lake");
  assert.ok(Math.hypot(next.ox + 1.5 - 10, next.oz + 0.5 - 12) <= 20, "QA-2 site B stays near the same lake");
  assert.equal(state._portalPoolBans, undefined, "QA-2 banPool not called");
  assert.equal(state._portalLavaCourse, undefined, "QA-2 no lava scout takeover");
  const portalSrc = fs.readFileSync(new URL("../src/stages/overworld/portal.js", import.meta.url), "utf8");
  assert.match(portalSrc, /cast\.selected === true \|\|/, "QA-2 cast.selected counts as portal progress");
});

test("[QA-3] deferred body drift >=2m: 3A real 5m+ approach keeps fresh site; 3B 2.5m A<->B oscillation escalates", async () => {
  // 3A: 2 consecutive pathfinder timeouts with >=5m real progress toward the goal.
  {
    const world = mw(96, 132, 155, 192, 64);
    const sources = []; for (let x = 115; x <= 119; x += 1) for (let z = 176; z <= 177; z += 1) { SB(world, x, 64, z, LAVA); sources.push({ x, y: 64, z }); }
    const pool = { key: "117,176", pos: { x: 117, y: 64, z: 176 }, count: sources.length, sources };
    const state = {}; const mold = createMoldState({ ox: 115, oy: 65, oz: 171, axis: "x", front: 1 }, pool); mold.i = 3; state._lavaMold = mold;
    const h = makeMoldBot(world, [115.5, 65, 160.5], BASE_KIT); h.bot.state = state;
    const ctx = moldCtx(state, async (_b, a) => {
      if (a.type !== "goto") throw new Error(`unexpected action ${a.type}`);
      const p = h.bot.entity.position; const dx = a.x - p.x, dz = a.z - p.z, len = Math.hypot(dx, dz) || 1; const step = Math.min(6, len);
      p.x += (dx / len) * step; p.z += (dz / len) * step;
      return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
    }, h.bot.__advance);
    for (let i = 0; i < 2; i += 1) {
      const start = { x: h.bot.entity.position.x, z: h.bot.entity.position.z };
      ctx.gotoBudget = { count: 0, max: 2 };
      const r = await executeLavaMoldStep(h.bot, ctx, { pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
      const drift = Math.hypot(h.bot.entity.position.x - start.x, h.bot.entity.position.z - start.z);
      assert.ok(drift >= 5, `QA-3A real approach drift >=5m on beat ${i}: ${drift}`);
      assert.equal(r.ok, true, `QA-3A beat ${i} ok: ${r.message}`);
      assert.equal(r.deferred, true, `QA-3A beat ${i} deferred: ${JSON.stringify(r)}`);
      assert.match(String(r.message), /pathfinder timeout/, "QA-3A timeout reason preserved");
    }
    assert.equal(state._moldSiteBans?.["115,65,171"], undefined, "QA-3A 2 real timeouts do NOT ban the fresh site");
    assert.ok(state._lavaMold, "QA-3A active site preserved");
    assert.equal(state._lavaMoldIdle, undefined, "QA-3A idle counter stays clean");
  }
  // 3B: 6 consecutive timeouts oscillating A <-> B on 2.5m around one point.
  {
    const world = mw(96, 132, 155, 192, 64);
    const pool = { key: "far", pos: { x: 0, y: 0, z: 0 }, count: 0, sources: [] };
    for (const [u, v] of MOLD_RING_UV) SB(world, 115 + u, 65 + v, 171, OBSIDIAN);
    const state = {}; const mold = createMoldState({ ox: 115, oy: 65, oz: 171, axis: "x", front: 1 }, pool);
    mold.i = mold.steps.findIndex((s) => s.t === "ready"); state._lavaMold = mold;
    const A = { x: 116.5, y: 65, z: 177.5 }, B = { x: 119.0, y: 65, z: 177.5 };
    const h = makeMoldBot(world, [A.x, A.y, A.z], BASE_KIT); h.bot.state = state;
    let toggle = false; let sawEscalation = false; const gotos = [];
    const ctx = moldCtx(state, async (_b, a) => {
      if (a.type !== "goto") throw new Error(`unexpected action ${a.type}`);
      gotos.push({ x: a.x, y: a.y, z: a.z });
      toggle = !toggle; const p = toggle ? B : A; h.bot.entity.position.set(p.x, p.y, p.z);
      return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
    }, h.bot.__advance);
    const beats = [];
    for (let i = 0; i < 6; i += 1) {
      const start = { x: h.bot.entity.position.x, z: h.bot.entity.position.z };
      ctx.gotoBudget = { count: 0, max: 2 };
      const r = await executeLavaMoldStep(h.bot, ctx, { pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
      const drift = Math.hypot(h.bot.entity.position.x - start.x, h.bot.entity.position.z - start.z);
      assert.ok(drift >= 2, `QA-3B oscillation drift >=2m on beat ${i}: ${drift}`);
      assert.equal(r.ok, true, `QA-3B beat ${i} ok: ${r.message}`);
      assert.equal(r.deferred, true, `QA-3B beat ${i} deferred: ${JSON.stringify(r)}`);
      beats.push({ drift, idle: state._lavaMoldIdle?.n, banned: !!state._moldSiteBans?.["115,65,171"] });
      if (r.escalated || r.banned || state._moldSiteBans?.["115,65,171"]) sawEscalation = true;
    }
    assert.ok(sawEscalation || !state._lavaMold, `QA-3B 6 oscillating 2.5m timeouts must escalate/ban site; beats=${JSON.stringify(beats)} gotos=${JSON.stringify(gotos)}`);
  }
});

test("[QA-4] lava scout wet goal rejected + scoutGoto <=4500ms + finally setGoal(null) + watchdog + approach/retreat", async () => {
  // 4A: ring-sweep wet reject bans the ray/sector, next dry front is not the same wet ray.
  {
    const world = makeStageWorld(); const state = {}; const gotos = [];
    const run = await runStage(world, state, async (_b, a) => {
      if (a.type !== "goto") return { ok: true, message: `${a.type} ok` };
      gotos.push(a); return { ok: false, reason: "wet_goal", message: "wet goal rejected (route)" };
    });
    assert.ok(gotos.length >= 2, `QA-4 ring wet reject attempted a dry reroute: ${gotos.length}`);
    assert.equal(new Set(gotos.map((g) => `${g.x},${g.y},${g.z}`)).size, gotos.length, `QA-4 zero repeat throws into the same wet ray: ${JSON.stringify(gotos.map((g) => [g.x, g.y, g.z]))}`);
    assert.ok(run.actions.every((a) => a.pfGoal === null), "QA-4 pathfinder goal cleared before every action");
    assert.ok(run.bot.__goalArgs.length === gotos.length && run.bot.__goalArgs.every((g) => g === null), `QA-4 setGoal(null) in finally for every scoutGoto: ${JSON.stringify(run.bot.__goalArgs)}`);
    assert.equal(run.bot.pathfinder.goal, null, "QA-4 pathfinder goal null after the beat");
    assert.ok(gotos.every((g) => Number(g.timeoutMs) <= 4500 && Number(g.timeoutMs) > 0), `QA-4 scoutGoto timeoutMs <= 4500: ${gotos.map((g) => g.timeoutMs)}`);
    assert.ok(run.logs.some((l) => /\[scout\] wet goal rejected at .* banned/.test(l)), `QA-4 wet reject logged as banned: ${run.logs.join(" | ")}`);
    const course = state._portalLavaCourse || {};
    assert.ok(Number(course.hopAreas?.length) >= 1, "QA-4 wet hop area banned immediately");
    assert.ok(Object.keys(course.failed || {}).some((k) => k.startsWith("t:") || k.startsWith("b:")), "QA-4 wet sector/bearing banned");
    assert.equal(state._portalPoolBans, undefined, "QA-4 no pool ban on wet reject");
    assert.equal(typeof run.res?.status, "string", "QA-4 beat returned a normal stage result");
  }
  // 4B: beacon wet reject bans the beacon ray at once, hands off to the shoreline flank.
  {
    const world = makeStageWorld();
    const lavaCells = [];
    for (let x = 32; x <= 36; x += 1) for (let z = 0; z <= 1; z += 1) { SB(world, x, 63, z, LAVA); lavaCells.push([x, 63, z]); }
    const state = { _portalLavaBeacon: { key: "beacon:34,1", x: 34, y: 63, z: 1, count: 10, sources: lavaCells.flat(), truncated: false }, _portalLavaScan: { at: Date.now(), pos: { x: 0.5, y: 64, z: 0.5 } } };
    const gotos = [];
    const run = await runStage(world, state, async (_b, a) => {
      if (a.type !== "goto") return { ok: true, message: `${a.type} ok` };
      gotos.push(a); return { ok: false, reason: "wet_goal", message: "wet goal rejected (route)" };
    });
    assert.ok(gotos.length >= 2, `QA-4 beacon wet reject attempted a flank: ${gotos.length}`);
    assert.equal(new Set(gotos.map((g) => `${g.x},${g.y},${g.z}`)).size, gotos.length, "QA-4 beacon wet ray not repeated");
    assert.ok(gotos.every((g) => Number(g.timeoutMs) <= 4500), "QA-4 beacon scoutGoto timeoutMs <= 4500");
    assert.ok(run.bot.__goalArgs.length === gotos.length && run.bot.__goalArgs.every((g) => g === null), "QA-4 beacon setGoal(null) in finally");
    const course = state._portalLavaCourse || {};
    assert.equal(course.shoreHandoff, "beacon:34,1", "QA-4 beacon wet reject sets shoreline handoff");
    assert.ok(Number(course.beaconRays?.length) >= 1 && course.beaconRays.some((r) => r.key === "beacon:34,1"), "QA-4 beacon ray banned immediately");
    assert.ok(run.logs.some((l) => /wet goal rejected on beacon hop/.test(l)), `QA-4 beacon wet log present: ${run.logs.join(" | ")}`);
    assert.ok(Number(state._portalLavaBeacon?.fails) >= 1 || Number(state._portalLavaBeaconBans?.["beacon:34,1"]) > 0, "QA-4 beacon fail counted");
    assert.equal(state._portalPoolBans, undefined, "QA-4 beacon path does not ban the pool");
  }
  // 4C: step cancelled (watchdog) maps cleanly; thrown goto still clears the goal in finally.
  {
    const world = makeStageWorld(); const gotos = [];
    const wd = await runStage(world, {}, async (_b, a) => {
      if (a.type !== "goto") return { ok: true, message: `${a.type} ok` };
      gotos.push(a); return { ok: false, message: "step cancelled (watchdog)" };
    });
    assert.match(String(wd.res?.message), /scout hop stopped \(step abandoned\)/, `QA-4 watchdog mapped cleanly: ${wd.res?.message}`);
    assert.equal(/watchdog/i.test(String(wd.res?.message)), false, "QA-4 watchdog text does not leak into the stage result");
    assert.ok(gotos.every((g) => Number(g.timeoutMs) <= 4500), "QA-4 watchdog goto timeoutMs <= 4500");
    assert.equal(wd.bot.pathfinder.goal, null, "QA-4 watchdog goal cleared");
    const thr = await runStage(world, {}, async (_b, a) => { if (a.type !== "goto") return { ok: true, message: `${a.type} ok` }; throw new Error("goto boom"); });
    assert.equal(thr.res?.status, "blocked", "QA-4 thrown goto handled without crash");
    assert.match(String(thr.res?.message), /goto boom/, `QA-4 throw message preserved: ${thr.res?.message}`);
    assert.ok(thr.bot.__goalArgs.length > 0 && thr.bot.__goalArgs.every((g) => g === null), `QA-4 finally setGoal(null) on error: ${JSON.stringify(thr.bot.__goalArgs)}`);
    assert.equal(thr.bot.pathfinder.goal, null, "QA-4 throw goal null after finally");
  }
  // 4D: source contract for all scoutGoto call sites (approach + retreat) and cap <= 4500.
  {
    const src = fs.readFileSync(new URL("../src/stages/overworld/portal.js", import.meta.url), "utf8");
    assert.match(src, /const SCOUT_TIMEOUT_MS = 4500/);
    assert.match(src, /const SCOUT_RETREAT_TIMEOUT_MS = 4500/);
    assert.match(src, /const bound = Math\.max\(1000, Math\.min\(SCOUT_TIMEOUT_MS, Number\(timeoutMs\)/);
    assert.match(src, /await scoutGoto\(bot, ctx, \{ x: hop\.x, y: hop\.y, z: hop\.z, range: 2, timeoutMs: SCOUT_TIMEOUT_MS \}\)/);
    assert.match(src, /await scoutGoto\(bot, ctx, \{ x: target\.x, y: target\.y, z: target\.z, range: 2, timeoutMs: SCOUT_RETREAT_TIMEOUT_MS \}\)/);
    const sites = src.split("\n").filter((l) => l.includes("scoutGoto(bot, ctx"));
    assert.ok(sites.length >= 4, `QA-4 scoutGoto call sites: ${sites.length}`);
    for (const line of sites) { const m = line.match(/timeoutMs:\s*([0-9]+)/); if (m) assert.ok(Number(m[1]) <= 4500, `QA-4 literal timeout >4500: ${line.trim()}`); }
  }
});

test("[QA-5] wet-route manual fallback trace safety + hygiene (warnings, iron wear, protected aux, seed coords)", async () => {
  async function runTrap(trap) {
    const world = mw(-16, 15, -16, 15, 19, null);
    for (let x = -4; x <= 7; x += 1) for (let z = 0; z <= 2; z += 1) SB(world, x, 19, z, STONE);
    SB(world, 0, 20, -2, STONE);
    if (trap) trap(world);
    const h = makeMoldBot(world, [4.5, 20, 0.5], BASE_KIT);
    const state = {}; h.bot.state = state;
    const pool = { key: "qa", pos: { x: 2, y: 19, z: 1 }, count: 0, sources: [] };
    const mold = createMoldState({ ox: 0, oy: 20, oz: 0, axis: "x", front: 1 }, pool); mold.i = 2; state._lavaMold = mold;
    const actions = [];
    const ctx = moldCtx(state, async (_b, a) => { actions.push(a); if (a.type === "goto") return { ok: false, reason: "wet_goal", message: "wet goal rejected (route)" }; throw new Error(`unexpected action ${a.type}`); }, h.bot.__advance);
    const r = await executeLavaMoldStep(h.bot, ctx, { pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
    return { h, world, actions, r, state };
  }
  const water = await runTrap((w) => { SB(w, 2, 20, 0, WATER); SB(w, 2, 21, 0, WATER); });
  assert.ok(water.actions.some((a) => a.type === "goto" && a.x === 0.5 && a.y === 20 && a.z === 0.5), "QA-5 wet-route goto reached the manual fallback decision");
  assert.equal(water.h.bot.entity.position.x, 4.5, "QA-5 water trap blocks manual step (no move)");
  assert.equal(water.h.bot.__stats.hazards.length, 0, "QA-5 0 water entries through the trace check");
  assert.equal(water.h.bot.blockAt(new Vec3(2, 20, 0))?.name, "water", "QA-5 water cell untouched");
  const lava = await runTrap((w) => { SB(w, 2, 20, 0, LAVA); });
  assert.equal(lava.h.bot.entity.position.x, 4.5, "QA-5 lava trap blocks manual step");
  assert.equal(lava.h.bot.__stats.hazards.length, 0, "QA-5 0 lava entries");
  const pit = await runTrap((w) => { w.setBlockStateId(new Vec3(2, 19, 0), 0); w.setBlockStateId(new Vec3(2, 18, 0), 0); SB(w, 2, 17, 0, STONE); });
  assert.equal(pit.h.bot.entity.position.x, 4.5, "QA-5 pit >=2 trap blocks manual step");
  assert.equal(pit.h.bot.__stats.hazards.length, 0, "QA-5 0 pit entries");
  const wall = await runTrap((w) => { SB(w, 2, 20, 0, STONE); SB(w, 2, 21, 0, STONE); });
  assert.equal(wall.h.bot.entity.position.x, 4.5, "QA-5 wall >=2 trap blocks manual step");
  assert.equal(wall.h.bot.__stats.hazards.length, 0, "QA-5 0 wall entries");
  const clean = await runTrap(null);
  assert.ok(clean.h.bot.__stats.sleeps.length > 0, "QA-5 clean wet-route path actually invokes moldManualLocalStep pulses");
  assert.equal(clean.h.bot.__stats.hazards.length, 0, "QA-5 clean manual step crosses no hazard");
  assert.notEqual(clean.h.bot.entity.position.x, 4.5, "QA-5 clean manual step moves toward the stance");
  // Hygiene: QA-1 cast events + warnings + protected aux + iron wear + seed-coord diff.
  assert.ok(q1, "QA-1 cast telemetry available");
  const ring = new Set(MOLD_RING_UV.map(([u, v]) => `${u},${v}`));
  const inner = new Set(MOLD_INTERIOR_UV.map(([u, v]) => `${u},${v}`));
  const auxViolations = q1.events.place.filter((pl) => {
    const dx = pl.x - q1.site.ox, dy = pl.y - q1.site.oy, dz = pl.z - q1.site.oz;
    if (dz !== 0) return false;
    return ring.has(`${dx},${dy}`) || inner.has(`${dx},${dy}`);
  });
  assert.equal(auxViolations.length, 0, `QA-5 0 aux blocks in POUR_SET/INTERIOR_SET/WATER_CHANNEL: ${JSON.stringify(auxViolations)}`);
  assert.equal(q1.ironUses, 0, "QA-5 iron_pickaxe wear 0");
  assert.equal(q1.ironDurability, 0, "QA-5 iron_pickaxe durabilityUsed 0");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `QA-5 MaxListenersExceededWarning must be 0: ${warnings.join(",")}`);
  const diff = spawnSync("git", ["diff", "cffcfaf", "6e90316", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(diff.status, 0, "QA-5 git diff cffcfaf 6e90316 readable");
  const added = diff.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "QA-5 0 hardcoded seed coordinates in the m2b8 src diff");
  const dirty = spawnSync("git", ["diff", "--name-only", "f000a30", "--", "agent/src/"], { cwd: REPO_ROOT, encoding: "utf8" });
  assert.equal(dirty.stdout.trim(), "", "QA-5 agent/src unchanged vs f000a30-pin");
}); });
