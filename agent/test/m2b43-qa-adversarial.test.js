// m2b43-qa independent adversarial suite for pinned author range a71451c..bb986b9 (TEMP_SAME_FAMILY_QA)
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import Registry from "prismarine-registry";
import ChunkFactory from "prismarine-chunk";
import WorldFactory from "prismarine-world";
import BlockFactory from "prismarine-block";
import { Vec3 } from "vec3";
const req = createRequire(import.meta.url);
const mcData = req("minecraft-data")("1.21.1");
const { Movements } = req("mineflayer-pathfinder");
const Move = req("mineflayer-pathfinder/lib/move");
const BlockOf = BlockFactory(mcData);
const REAL_BASE = {};
for (const n of ["air", "stone", "grass_block", "dirt", "lava", "water"]) REAL_BASE[n] = BlockOf.fromStateId(mcData.blocksByName[n].defaultState, 0);
const reg = Registry("1.21.1"), ChunkColumn = ChunkFactory(reg), World = WorldFactory(reg);
const MOLD_EXPORTS = `\nexport { shoreSkyOpen, assessShore, withSafeMoldMovements, moldGuardedGoto };`;
const PORTAL_EXPORTS = `\nexport { lavaPoolNear, banPool, handleMoldOutcome, runLavaMold, poolBanNear, scoutGoto };`;
const moldUrl = new URL("../src/stages/overworld/lava-mold.js?m2b43qa", import.meta.url);
const portalUrl = new URL("../src/stages/overworld/portal.js?m2b43qa", import.meta.url);
const hook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id === moldUrl.href) return { ...mod, source: mod.source + MOLD_EXPORTS };
  if (id === portalUrl.href) return { ...mod, source: mod.source + PORTAL_EXPORTS };
  return mod;
} });
let M, Q;
try { M = await import(moldUrl); Q = await import(portalUrl); } finally { hook.deregister(); }
const negUrl = new URL("../src/stages/overworld/portal.js?m2b43qa-neg", import.meta.url);
const negHook = registerHooks({ load(id, context, next) {
  const mod = next(id, context);
  if (id !== negUrl.href) return mod;
  let source = String(mod.source);
  const needle = "    if (Number(state?._portalPoolApproachBans?.[key]) > now) continue;\n";
  if (!source.includes(needle)) throw new Error("negative hook anchor missing");
  source = source.replace(needle, "");
  return { ...mod, source: source + PORTAL_EXPORTS };
} });
const NEG = await import(negUrl).finally(() => negHook.deregister());
const v = (x, y, z) => new Vec3(x, y, z);
const eq = assert.deepEqual;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const settle = async (n = 8) => { for (let i = 0; i < n; i += 1) await flush(); };
const warnings = [], ledger = [];
const onWarn = (w) => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
const pick = () => ({ name: "iron_pickaxe", count: 1, maxDurability: 250, used: 0, durabilityUsed: 0 });
const pickClean = (p) => eq([p.name, p.used, p.durabilityUsed], ["iron_pickaxe", 0, 0]);
const noteRun = (p, budget, wet = 0) => {
  const e = { max: Number(budget?.max ?? 2), count: Number(budget?.count ?? 0), wet: Number(wet), pick: p ? [p.name, Number(p.used) || 0, Number(p.durabilityUsed) || 0] : ["iron_pickaxe", 0, 0] };
  ledger.push(e);
  eq([e.max <= 2, e.count <= 2, e.wet, e.pick], [true, true, 0, ["iron_pickaxe", 0, 0]]);
  return e;
};
function suite(name, run) {
  test(name, async () => {
    const fails = [];
    const check = async (label, probe) => { try { await probe(); } catch (e) { fails.push(`${label} -> ${e.message}`); } };
    await run(check); await settle();
    if (fails.length) assert.fail(fails.join("\n"));
  });
}
async function noUnhandled(fn) {
  const seen = []; const h = (e) => seen.push(e); process.on("unhandledRejection", h);
  let out; try { out = await fn(); await settle(); } finally { process.off("unhandledRejection", h); }
  eq(seen.map((e) => e?.message || String(e)), []); return out;
}
class ProtoMovements {
  constructor(opts = {}) {
    this.canDig = opts.canDig ?? true;
    this.allow1by1towers = opts.allow1by1towers ?? true;
    this.allowParkour = opts.allowParkour ?? true;
    this.allowSprinting = opts.allowSprinting ?? true;
    this.maxDropDown = opts.maxDropDown ?? 4;
    this.scafoldingBlocks = opts.scafoldingBlocks ?? [3, 4];
  }
  getMoveDiagonal() { return [[1, 1]]; }
}
class ProtoPathfinder {
  constructor(m0) { this.movements = m0; this.goals = []; }
  setMovements(m) { this.movements = m; return "set"; }
  setGoal(g) { this.goals.push(g); }
}
function pBot(pf, blockAt = () => null, pos = v(300.5, 70, 200.5)) {
  const bot = new EventEmitter();
  Object.assign(bot, {
    pathfinder: pf, blockAt, health: 20, game: { dimension: "minecraft:overworld" },
    entity: { position: pos, velocity: v(0, 0, 0), height: 1.8, onGround: true }, entities: {},
    heldItem: pick(), inventory: { items: () => [pick()], slots: [] },
    dig: async () => { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; },
    setControlState: () => {}, clearControlStates: () => {},
  });
  return bot;
}
const snap = (m) => ({ canDig: m.canDig, towers: m.allow1by1towers, parkour: m.allowParkour, sprint: m.allowSprinting, drop: m.maxDropDown, diag: m.getMoveDiagonal(), scaff: [Object.isFrozen(m.scafoldingBlocks), m.scafoldingBlocks.length] });
const LOCKED = (drop) => ({ canDig: false, towers: false, parkour: false, sprint: false, drop: Math.min(drop, 2), diag: undefined, scaff: [true, 0] });
const LOCKED_G = (guard, drop) => ({ ...LOCKED(drop), sprint: guard === "mold" });
const dataProp = (o, k, want) => { const d = Object.getOwnPropertyDescriptor(o, k); assert.ok(d, `${k} missing`); eq([d.get, d.writable, o[k]], [undefined, true, want], `${k} descriptor`); };
function tuneFragile(bot) { const m = bot.pathfinder?.movements; if (!m) return; const fragile = (bot.health ?? 20) <= 6; const inNether = /nether/i.test(String(bot.game?.dimension || "")); m.maxDropDown = fragile ? 1 : inNether ? 2 : 4; m.allowParkour = !fragile && !inNether; m.allow1by1towers = !fragile && !inNether; m.liquidCost = inNether ? 10000 : 1000; }
const AIR0 = { name: "air", boundingBox: "empty", waterlogged: false, skyLight: 0 };
const AIR15 = { name: "air", boundingBox: "empty", waterlogged: false, skyLight: 15 };
const STONE = { name: "stone", boundingBox: "block", waterlogged: false };
const GRASS = { name: "grass_block", boundingBox: "block", waterlogged: false };
const LAVA = { name: "lava", boundingBox: "empty", waterlogged: false, stateProperties: { level: 0 }, getProperties: () => ({ level: 0 }) };
const mkB = (name, over = {}) => ({ name, boundingBox: /^(air|cave_air|void_air|oak_leaves|birch_leaves|short_grass)$/.test(name) ? "empty" : "block", waterlogged: false, ...over });
const kitItems = () => [pick(), { name: "water_bucket", count: 1 }, { name: "bucket", count: 1 }, { name: "flint_and_steel", count: 1 }, { name: "cobblestone", count: 64 }];
function realAt(base, x, y, z) { const o = Object.create(base); o.position = v(x, y, z); return o; }
function mkReal(world, { maxDropDown = 4, scafoldingBlocks = null } = {}) {
  const inv = [{ type: mcData.itemsByName.cobblestone.id, count: 128, name: "cobblestone" }];
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry: mcData, game: { minY: -64, dimension: "minecraft:overworld" }, entities: {}, players: {},
    health: 20, food: 20, heldItem: pick(), inventory: { items: () => inv, slots: [] },
    entity: { position: v(0, 64, 0), velocity: v(0, 0, 0), height: 1.8, onGround: true },
    blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return realAt(world?.get(x, y, z) || REAL_BASE.air, x, y, z); },
    dig: async () => { bot.heldItem.used += 1; bot.heldItem.durabilityUsed += 1; }, setControlState: () => {}, clearControlStates: () => {},
  });
  const m = new Movements(bot); m.bot = bot;
  if (maxDropDown !== 4) m.maxDropDown = maxDropDown;
  if (scafoldingBlocks) m.scafoldingBlocks = scafoldingBlocks;
  const pf = { movements: m, goals: [], setMovements(nm) { this.movements = nm; }, setGoal(g) { this.goals.push(g); } };
  bot.pathfinder = pf;
  return { bot, m, pf, inv };
}
const worldFn = (solid) => ({ get: (x, y, z) => solid(x, y, z) ? REAL_BASE.stone : REAL_BASE.air });
const geoWorlds = () => ({
  flat: worldFn((x, y, z) => y <= 63),
  drop1: worldFn((x, y, z) => y <= (x === 1 ? 62 : 63)),
  drop2: worldFn((x, y, z) => y <= (x === 1 ? 61 : 63)),
  gap: worldFn((x, y, z) => y <= (x === 1 && y === 63 ? 62 : 63) && !(x === 1 && y === 63)),
});
function neighborsFor(m, world) {
  m.bot.blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return realAt(world?.get(x, y, z) || REAL_BASE.air, x, y, z); };
  const start = new Move(0, 64, 0, m.countScaffoldingItems(), 0);
  return m.getNeighbors(start);
}
function skyBot(rows) {
  const s = { x: 11, y: 63, z: 11 };
  return { entity: { position: v(11.5, 63, 11.5) }, blockAt: (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); if (x !== s.x || z !== s.z) return AIR15; return rows(y - (s.y + 2)); } };
}
const skyOpenCase = (atOffset, name, over = {}) => skyBot((d) => (d === atOffset - 2 ? mkB(name, over) : d < atOffset - 2 ? AIR0 : AIR15));
const skyRoofCase = (name, atOffset) => skyBot((d) => { const k = atOffset - 2; if (d < k) return AIR0; if (d === k) return mkB(name); return AIR15; });
function shoreWorld({ roofP = true, roofO = false, openO = "air", nullAbove = false } = {}) {
  const sources = []; for (let x = 10; x <= 12; x += 1) for (let z = 10; z <= 12; z += 1) sources.push({ x, y: 61, z });
  const P = { x: 13, y: 62, z: 11 }, O = { x: 7, y: 62, z: 11 };
  const floors = new Set([`${P.x},${P.z}`, `${O.x},${O.z}`]), supports = new Set(), lava = new Set(sources.map((s) => `${s.x},${s.z}`));
  for (const c of [P, O]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) supports.add(`${c.x + dx},${c.z + dz}`);
  const roofs = new Map();
  if (roofP) { roofs.set(`${P.x},64,${P.z}`, AIR0); roofs.set(`${P.x},65,${P.z}`, GRASS); }
  if (roofO) { roofs.set(`${O.x},64,${O.z}`, AIR0); roofs.set(`${O.x},65,${O.z}`, GRASS); }
  else if (openO === "oak_leaves") roofs.set(`${O.x},64,${O.z}`, mkB("oak_leaves"));
  else if (openO === "cave_air") roofs.set(`${O.x},64,${O.z}`, mkB("cave_air", { skyLight: 15 }));
  const blockAt = (p) => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
    if (nullAbove && y >= 64) return null;
    const rk = `${x},${y},${z}`; if (roofs.has(rk)) return roofs.get(rk);
    if (y === 61) { if (lava.has(`${x},${z}`)) return LAVA; if (floors.has(`${x},${z}`)) return STONE; }
    if (y === 60 && supports.has(`${x},${z}`)) return STONE;
    return AIR15;
  };
  return { sources, P, O, blockAt };
}
function shoreBot(w, pos = { x: 14.5, y: 64, z: 11.5 }) {
  const bot = pBot(new ProtoPathfinder(new ProtoMovements()), w.blockAt, v(pos.x, pos.y, pos.z));
  bot.findBlocks = () => w.sources.map((s) => v(s.x, s.y, s.z));
  return bot;
}
function lakeBot(pos, items = kitItems()) {
  const sources = []; for (let x = 10; x <= 14; x += 1) for (let z = 10; z <= 14; z += 1) sources.push({ x, y: 61, z });
  const lake = new Set(sources.map((s) => `${s.x},${s.z}`)), ring = new Set();
  for (let x = 9; x <= 15; x += 1) for (let z = 9; z <= 15; z += 1) if (!lake.has(`${x},${z}`)) ring.add(`${x},${z}`);
  const blockAt = (p) => { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); if (y === 61) { if (lake.has(`${x},${z}`)) return LAVA; if (ring.has(`${x},${z}`)) return STONE; } return AIR15; };
  const bot = pBot(new ProtoPathfinder(new ProtoMovements()), blockAt, pos);
  bot.findBlocks = () => sources.map((s) => v(s.x, s.y, s.z));
  bot.inventory = { items: () => items, slots: [] };
  bot.heldItem = items.find((it) => it.name === "iron_pickaxe");
  return { bot, sources };
}
function openBot(pos, items = kitItems()) {
  const bot = pBot(new ProtoPathfinder(new ProtoMovements()), (p) => (Math.floor(p.y) <= 63 ? STONE : AIR15), pos);
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 }; bot.food = 20;
  bot.inventory = { items: () => items, slots: [] };
  bot.heldItem = items.find((it) => it.name === "iron_pickaxe");
  bot.findBlocks = () => []; bot.equip = async () => {};
  return bot;
}
function freezeLakeBot(bot) { bot._lastHurtAt = Date.now(); return bot; }
function chunkScene(sources, me, iron) {
  const world = new World(null, null).sync, col = new ChunkColumn({ minY: -64, worldHeight: 384 });
  const ST = reg.blocksByName.stone.defaultState, LV = reg.blocksByName.lava.defaultState, CV = reg.blocksByName.cave_air.defaultState;
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) col.setBlockStateId(v(x, 60, z), ST);
  for (const [x, z] of sources) { col.setBlockStateId(v(x, 61, z), LV); col.setBlockStateId(v(x, 62, z), CV); col.setBlockStateId(v(x, 63, z), CV); }
  for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) for (let y = 61; y <= 72; y += 1) col.setSkyLight(v(x, y, z), 15);
  world.setColumn(0, 0, col);
  const bot = new EventEmitter();
  Object.assign(bot, {
    world, registry: reg, entities: {}, players: {}, health: 20, food: 20, heldItem: iron,
    entity: { position: me.clone(), velocity: v(0, 0, 0), height: 1.8, effects: {}, onGround: true },
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 }, time: { timeOfDay: 6000 },
    inventory: { items: () => [iron], slots: [] }, blockAt: (p) => world.getBlock(p.floored()),
    pathfinder: { movements: { canDig: true }, setGoal() {} }, dig: async () => {}, clearControlStates() {},
  });
  return bot;
}
describe("m2b43-qa", () => { before(() => process.on("warning", onWarn)); after(() => { process.off("warning", onWarn); assert.equal(warnings.length, 0, warnings.join("\n")); });
suite("[QA-1] real Movements guards, strict tuneFragile/setupMovements, scaffold/maxDropDown lock and restore", async (check) => {
  for (const guard of ["mold", "scout"]) await check(`${guard}: real Movements lock, 3 geometries, 0/1 preserved, restore`, async () => {
    const geo = geoWorlds(), ref = mkReal(geo.flat), origScaff = ref.m.scafoldingBlocks;
    const origCopy = origScaff.slice();
    const budget = { count: 0, max: 2 }, during = {};
    const probe = async () => {
      const m = ref.bot.pathfinder.movements;
      tuneFragile(ref.bot);
      m.scafoldingBlocks = [4, 3];
      Object.assign(during, {
        drop: m.maxDropDown, frozen: Object.isFrozen(m.scafoldingBlocks), len: m.scafoldingBlocks.length,
        count: m.countScaffoldingItems(), diag: m.getMoveDiagonal(), canDig: m.canDig, parkour: m.allowParkour, towers: m.allow1by1towers,
      });
      for (const key of ["flat", "drop1", "drop2", "gap"]) {
        const ns = neighborsFor(m, geo[key]);
        const dy = ns.filter((n) => n.y === 63);
        const bridges = ns.filter((n) => n.toPlace.length > 0);
        const wet = ns.filter((n) => [geo[key].get(n.x, n.y - 1, n.z), geo[key].get(n.x, n.y, n.z)].some((b) => b?.name === "water" || b?.name === "lava")).length;
        if (key === "flat") during.flat = { dry: wet, drop: ns.filter((n) => n.y < 64).length, bridge: bridges.length };
        if (key === "drop1") during.drop1 = { steps: dy.length, x: dy[0]?.x, z: dy[0]?.z, toPlace: dy[0]?.toPlace.length, toBreak: dy[0]?.toBreak.length, diag: ns.some((n) => n.x !== 0 && n.z !== 0) };
        if (key === "drop2") during.drop2 = { drops: ns.filter((n) => n.y < 64).length };
        if (key === "gap") during.gap = { toPlace: bridges.length };
      }
      noteRun(ref.bot.heldItem, budget, 0);
      return { ok: true, message: "arrived" };
    };
    const res = guard === "mold"
      ? await M.moldGuardedGoto(ref.bot, { gotoBudget: budget }, () => probe(), { type: "goto" })
      : await Q.scoutGoto(ref.bot, { executeAction: (_b, cmd) => { eq([cmd.type], ["goto"]); return probe(); }, gotoBudget: budget }, { x: 1, y: 64, z: 0, timeoutMs: 1000 });
    eq([res.ok, res.message], [true, "arrived"]);
    eq(during, {
      drop: 2, frozen: true, len: 0, count: 0, diag: undefined, canDig: false, parkour: false, towers: false,
      flat: { dry: 0, drop: 0, bridge: 0 },
      drop1: { steps: 1, x: 1, z: 0, toPlace: 0, toBreak: 0, diag: false },
      drop2: { drops: 0 }, gap: { toPlace: 0 },
    });
    pickClean(ref.bot.heldItem);
    eq([dataPropOK(ref.m, "scafoldingBlocks", origScaff), dataPropOK(ref.m, "maxDropDown", 4), origScaff.slice()], [true, true, origCopy]);
    ref.bot.health = 5; tuneFragile(ref.bot); eq([ref.m.maxDropDown, ref.m.allowParkour], [1, false]);
    ref.bot.health = 20; tuneFragile(ref.bot); eq([ref.m.maxDropDown, ref.m.allowParkour], [4, true]);
    ref.m.scafoldingBlocks = [mcData.itemsByName.cobblestone.id]; eq(ref.m.scafoldingBlocks, [mcData.itemsByName.cobblestone.id]);
    ref.m.scafoldingBlocks = origScaff;
    const { setupMovements } = await import("../src/actions.js");
    setupMovements(ref.bot, mcData);
    assert.ok(ref.pf.movements && ref.pf.movements !== ref.m && ref.pf.movements._ours === true, "setupMovements did not install fresh movements");
    eq([ref.m.maxDropDown, ref.m.scafoldingBlocks === origScaff, ref.bot.listenerCount("path_update")], [4, true, 0]);
  });
  for (const drop of [0, 1]) await check(`real Movements original maxDropDown=${drop} stays ${drop}`, async () => {
    const world = geoWorlds().flat, ref = mkReal(world, { maxDropDown: drop });
    let seen = null;
    const res = await M.moldGuardedGoto(ref.bot, {}, async () => { seen = ref.m.maxDropDown; return { ok: true, message: "ok" }; }, { type: "goto" });
    eq([res.ok, seen, ref.m.maxDropDown], [true, drop, drop]);
  });
});
suite("[QA-2] approachOnly decoupling, real-ban promotion, runLavaMold ownership, far beacon logs", async (check) => {
  const near = v(17.5, 64, 12.5), far = v(40.5, 64, 12.5), meFar = { x: far.x, y: 64, z: far.z };
  const beaconAt = (pool, extra = {}) => { const [bx, bz] = String(pool.key).split(",").map(Number); return { key: pool.key, x: bx * 8, y: 64, z: bz * 8, count: 12, at: Date.now(), fails: 0, lateralStreak: 0, ...extra }; };
  await check("approachOnly ban: poolBanNear false, beacon kept, near accept <=20 and reject >20", async () => {
    const lk = lakeBot(near); const pool = Q.lavaPoolNear(lk.bot, {}, 48, { minSources: 10 });
    assert.ok(pool && pool.accessible >= 10 && pool.shore, "synthetic accessible lake not found");
    const st = {}; Q.banPool(st, pool, 60000, { approachOnly: true });
    eq([Q.poolBanNear(st, beaconAt(pool)) === false, Number(st._portalPoolBans[pool.key]) > Date.now(), Number(st._portalPoolApproachBans?.[pool.key]) > Date.now()], [true, true, true]);
    eq([Q.lavaPoolNear(lk.bot, st, 48, { minSources: 10 })?.key, Q.lavaPoolNear(lk.bot, { ...st, _portalPoolApproachBans: undefined }, 48, { minSources: 10 })], [pool.key, null]);
    lk.bot.entity.position = far.clone();
    eq(Q.lavaPoolNear(lk.bot, st, 48, { minSources: 10 }), null);
    lk.bot.entity.position = near.clone();
    const beacon = beaconAt(pool); st._portalLavaBeacon = beacon; st._portalLavaScan = { at: Date.now(), pos: { x: meFar.x, y: meFar.y, z: meFar.z } };
    const logs = []; const kept = Q.farLavaBeacon(lk.bot, st, meFar, (l) => logs.push(String(l)));
    eq([kept === beacon, st._portalLavaBeacon === beacon, logs.filter((l) => /dropped/.test(l))], [true, true, []]);
    pickClean(lk.bot.heldItem); noteRun(lk.bot.heldItem, { max: 2, count: 0 }, 0);
  });
  await check("handleMoldOutcome real cast ban clears approachOnly and suppresses far beacon", async () => {
    const lk = lakeBot(near); const pool = Q.lavaPoolNear(lk.bot, {}, 48, { minSources: 10 });
    const st = {}; Q.banPool(st, pool, 60000, { approachOnly: true });
    eq(Q.lavaPoolNear(lk.bot, st, 48, { minSources: 10 })?.key, pool.key);
    const res = await Q.handleMoldOutcome(lk.bot, { state: st }, { declined: true, banned: true, message: "no valid raycast-proven site" }, null, { active: false, pool });
    eq([res.status, res.reason, st._portalPoolApproachBans?.[pool.key], Number(st._portalPoolBans?.[pool.key]) > Date.now()], ["acted", "cast-lava-portal-resite", undefined, true]);
    eq(Q.lavaPoolNear(lk.bot, st, 48, { minSources: 10 }), null);
    const beacon = beaconAt(pool);
    eq(Q.poolBanNear(st, beacon), true);
    st._portalLavaBeacon = beacon; st._portalLavaScan = { at: Date.now(), pos: { x: meFar.x, y: meFar.y, z: meFar.z } };
    const logs = []; const out = Q.farLavaBeacon(lk.bot, st, meFar, (l) => logs.push(String(l)));
    eq([out, st._portalLavaBeacon, logs.some((l) => /dropped \(pool banned\)/.test(l))], [null, null, true]);
    pickClean(lk.bot.heldItem); noteRun(lk.bot.heldItem, { max: 2, count: 0 }, 0);
  });
  await check("handleMoldOutcome active 3x decline direct-write clears approachOnly", async () => {
    const lk = lakeBot(near); const pool = Q.lavaPoolNear(lk.bot, {}, 48, { minSources: 10 }); const st = {};
    Q.banPool(st, pool, 60000, { approachOnly: true }); st._lavaMoldDeclines = 2; st._lavaMold = { i: 0 };
    const res = await Q.handleMoldOutcome(lk.bot, { state: st }, null, { i: 0 }, { active: true, pool });
    eq([res.status, res.reason, st._portalPoolApproachBans?.[pool.key], Number(st._portalPoolBans?.[pool.key]) > Date.now()], ["acted", "cast-lava-portal-resite", undefined, true]);
    const beacon = beaconAt(pool);
    eq(Q.poolBanNear(st, beacon), true);
    pickClean(lk.bot.heldItem); noteRun(lk.bot.heldItem, { max: 2, count: 0 }, 0);
  });
  await check("botA/botB state isolation for pool bans and approachOnly", async () => {
    const a = lakeBot(near), b = lakeBot(near); const pool = Q.lavaPoolNear(a.bot, {}, 48, { minSources: 10 });
    const stA = {}, stB = {}; Q.banPool(stA, pool, 60000, { approachOnly: true });
    eq([own(stB, "_portalPoolBans"), own(stB, "_portalPoolApproachBans")], [false, false]);
    const [pa, pb] = await Promise.all([Promise.resolve().then(() => Q.lavaPoolNear(a.bot, stA, 48, { minSources: 10 })), Promise.resolve().then(() => Q.lavaPoolNear(b.bot, stB, 48, { minSources: 10 }))]);
    eq([pa?.key, pb?.key], [pool.key, pool.key]);
    await Q.handleMoldOutcome(a.bot, { state: stA }, { declined: true, banned: true, message: "no site" }, null, { active: false, pool });
    eq([Q.lavaPoolNear(a.bot, stA, 48, { minSources: 10 }), Q.lavaPoolNear(b.bot, stB, 48, { minSources: 10 })?.key, own(stB, "_portalPoolApproachBans")], [null, pool.key, false]);
    pickClean(a.bot.heldItem); pickClean(b.bot.heldItem); noteRun(a.bot.heldItem, { max: 2, count: 0 }, 0); noteRun(b.bot.heldItem, { max: 2, count: 0 }, 0);
  });
  await check("runLavaMold same-lake beacon owns approach, different lake does not hijack", async () => {
    const pool = { key: "3,3", pos: { x: 24, y: 64, z: 24 }, shore: { x: 28, y: 64, z: 24 }, count: 12, accessible: 12, sources: [] };
    const mkCtx = (st, budget, logs, cmds, cast) => ({ state: st, mcData, gotoBudget: budget, log: (l) => logs.push(String(l)), castPortalLavaMold: () => { cast.calls += 1; return { ok: true, selected: true, message: "injected" }; }, executeAction: async (_b, cmd) => { cmds.push({ ...cmd }); return { ok: false, message: "no progress" }; } });
    for (const [label, pos, bcfg] of [["key", v(30.5, 64, 24.5), { key: "3,3", x: 0, y: 64, z: 24 }], ["proximity<=16", v(45.5, 64, 24.5), { key: "4,3", x: 12, y: 64, z: 24 }]]) await check(`same-lake ${label} before<=20 yields to beacon`, async () => {
      const bot = freezeLakeBot(openBot(pos)); const st = {}; const beacon = { ...bcfg, count: 12, at: Date.now(), fails: 0, lateralStreak: 0 };
      st._portalLavaBeacon = beacon; st._portalLavaScan = { at: Date.now(), pos: { x: pos.x, y: pos.y, z: pos.z } };
      const budget = { count: 0, max: 2 }, logs = [], cmds = [], cast = { calls: 0 };
      const res = await Q.runLavaMold(bot, mkCtx(st, budget, logs, cmds, cast), pool, { active: false, gotoBudget: budget });
      eq([res.reason, cast.calls, st._portalLavaBeacon === beacon, st._portalPoolApproachBans], ["seek-lava-pool-defense", 0, true, undefined]);
      eq([cmds.filter((c) => ["water", "lava"].includes(bot.blockAt(v(Math.floor(c.x), Math.floor(c.y), Math.floor(c.z)))?.name)).length], [0]);
      pickClean(bot.heldItem); noteRun(bot.heldItem, budget, 0);
    });
    await check("same-lake before>20 approach failure bans approachOnly without dropping beacon", async () => {
      const pos = v(50.5, 64, 24.5), bot = freezeLakeBot(openBot(pos)), st = {};
      const beacon = { key: "3,3", x: 24, y: 64, z: 24, count: 12, at: Date.now(), fails: 0, lateralStreak: 0 };
      st._portalLavaBeacon = beacon; st._portalLavaScan = { at: Date.now(), pos: { x: pos.x, y: pos.y, z: pos.z } }; st._portalPoolApproach = { [pool.key]: 1 };
      const budget = { count: 0, max: 2 }, logs = [], cmds = [], cast = { calls: 0 };
      const res = await Q.runLavaMold(bot, mkCtx(st, budget, logs, cmds, cast), pool, { active: false, gotoBudget: budget });
      assert.ok(Number(st._portalPoolApproachBans?.[pool.key]) > Date.now(), "approachOnly ban not written");
      eq([st._portalLavaBeacon === beacon, Q.poolBanNear(st, beacon, Date.now()), cast.calls, res.reason, budget.count <= 2], [true, false, 0, "seek-lava-pool-defense", true]);
      assert.ok(logs.some((l) => /\[pool\] approach 3,3 failed 2\/2 — banned/.test(l)), "missing approach ban log");
      const wet = cmds.filter((c) => ["water", "flowing_water", "lava", "flowing_lava"].includes(bot.blockAt(v(Math.floor(c.x), Math.floor(c.y), Math.floor(c.z)))?.name)).length;
      pickClean(bot.heldItem); noteRun(bot.heldItem, budget, wet);
    });
    await check("different-lake beacon (>16m) does not hijack the cast path", async () => {
      const pos = v(30.5, 64, 24.5), bot = freezeLakeBot(openBot(pos)), st = {};
      const beacon = { key: "9,9", x: 60, y: 64, z: 24, count: 12, at: Date.now(), fails: 0, lateralStreak: 0 };
      st._portalLavaBeacon = beacon; st._portalLavaScan = { at: Date.now(), pos: { x: pos.x, y: pos.y, z: pos.z } };
      const budget = { count: 0, max: 2 }, logs = [], cmds = [], cast = { calls: 0 };
      const res = await Q.runLavaMold(bot, mkCtx(st, budget, logs, cmds, cast), pool, { active: false, gotoBudget: budget });
      eq([cast.calls, res.reason, st._portalLavaBeacon === beacon, st._portalPoolApproachBans, budget.max <= 2, budget.count <= 2], [1, "cast-lava-portal", true, undefined, true, true]);
      pickClean(bot.heldItem); noteRun(bot.heldItem, budget, 0);
    });
  });
  await check("farLavaBeacon suppressed (big>0, filtered) vs none strictly at big===0", async () => {
    const iron = pick(), me = v(30, 64, 30), src = [];
    for (let x = 5; x <= 8; x += 1) for (let z = 5; z <= 8; z += 1) src.push([x, z]);
    const bot = chunkScene(src, me, iron), st = { _portalPoolBans: { "1,1": Date.now() + 60000 } }, logs = [];
    for (let i = 0; i < 40; i += 1) { Q.farLavaBeacon(bot, st, me, (l) => logs.push(String(l))); if (logs.some((l) => l.includes("far beacon suppressed") && l.includes("filtered by pool"))) break; }
    const line = logs.find((l) => l.includes("far beacon suppressed") && l.includes("filtered by pool/beacon/shore ban"));
    assert.ok(line, `missing suppressed log: ${logs.join(" | ")}`);
    assert.match(line, /\(([1-9]\d*) filtered by pool\/beacon\/shore ban, clusters=([1-9]\d*)\)/);
    assert.equal(logs.some((l) => l.includes("far beacon none")), false, "none logged despite big>0");
    pickClean(iron); noteRun(iron, { max: 2, count: 0 }, 0);
    const iron2 = pick(), bot2 = chunkScene([], v(30, 64, 30), iron2), st2 = {}, logs2 = [];
    for (let i = 0; i < 40; i += 1) { Q.farLavaBeacon(bot2, st2, v(30, 64, 30), (l) => logs2.push(String(l))); if (logs2.some((l) => l.includes("far beacon none"))) break; }
    const none = logs2.find((l) => l.includes("far beacon none"));
    assert.ok(none, `missing none log: ${logs2.join(" | ")}`); assert.match(none, /clusters=0\b/);
    assert.equal(logs2.some((l) => l.includes("far beacon suppressed")), false, "suppressed logged with big=0");
    pickClean(iron2); noteRun(iron2, { max: 2, count: 0 }, 0);
  });
});
suite("[QA-3] shoreSkyOpen matrix and assessShore open-sky preference / fallback", async (check) => {
  const s = { x: 11, y: 63, z: 11 };
  await check("shoreSkyOpen: open classes true, solid roofs strictly false, null safe, +50 bound", async () => {
    for (const name of ["air", "cave_air", "void_air"]) eq([name, M.shoreSkyOpen(skyOpenCase(2, name, { skyLight: 15 }), s)], [name, true]);
    for (const name of ["oak_leaves", "birch_leaves"]) eq([name + "@2", M.shoreSkyOpen(skyOpenCase(2, name), s)], [name + "@2", true]);
    eq(["oak_leaves@4", M.shoreSkyOpen(skyBot((d) => { const k = 4 - 2; if (d < k) return AIR0; if (d === k) return mkB("oak_leaves"); return AIR15; }), s)], ["oak_leaves@4", true]);
    const roofSet = [];
    for (const name of ["stone", "grass_block", "oak_log"]) for (const off of [2, 4, 10]) roofSet.push([name + "@" + off, M.shoreSkyOpen(skyRoofCase(name, off), s)]);
    const wrong = roofSet.filter(([, val]) => val !== false).map(([k]) => k);
    eq(["solid roofs returning open-sky", wrong], ["solid roofs returning open-sky", []]);
    eq(["null above +2", M.shoreSkyOpen(skyBot((d) => (d === 0 ? null : AIR15)), s)], ["null above +2", false]);
    eq(["skyLight15 at +50", M.shoreSkyOpen(skyBot((d) => (d < 48 ? AIR0 : AIR15)), s)], ["skyLight15 at +50", true]);
    eq(["skyLight15 at +51", M.shoreSkyOpen(skyBot((d) => (d < 49 ? AIR0 : AIR15)), s)], ["skyLight15 at +51", false]);
    noteRun(null, { max: 2, count: 0 }, 0);
  });
  await check("assessShore prefers open rim over closer/more accessible roofed pocket", async () => {
    const me = { x: 14.5, y: 64, z: 11.5 };
    for (const open of ["air", "cave_air", "oak_leaves"]) await check(`open=${open}`, async () => {
      const w = shoreWorld({ roofP: true, openO: open }), bot = shoreBot(w);
      const shore = M.assessShore(bot, w.sources, me, 4);
      const pools = M.findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 4 });
      eq([open + " open rim", shore?.x, shore?.z, shore?.accessible >= 4, pools[0]?.shore?.x, pools[0]?.shore?.z], [open + " open rim", w.O.x, w.O.z, true, w.O.x, w.O.z]);
      const bothOpen = M.assessShore(shoreBot(shoreWorld({ roofP: false, openO: open })), w.sources, me, 4);
      eq(["both open prefers closer pocket column", bothOpen?.x, bothOpen?.z], ["both open prefers closer pocket column", w.P.x, w.P.z]);
      pickClean(bot.heldItem); noteRun(bot.heldItem, { max: 2, count: 0 }, 0);
    });
  });
  await check("all-covered lake and null-above mock fallback without TypeError or pool loss", async () => {
    const me = { x: 14.5, y: 64, z: 11.5 };
    const w = shoreWorld({ roofP: true, roofO: true }), bot = shoreBot(w);
    const shore = M.assessShore(bot, w.sources, me, 4), pools = M.findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 4 });
    eq(["covered fallback", !!shore, shore?.accessible >= 4, pools.length >= 1, [w.P.x, w.O.x].includes(pools[0]?.shore?.x)], ["covered fallback", true, true, true, true]);
    const w2 = shoreWorld({ roofP: true, openO: "air", nullAbove: true }), bot2 = shoreBot(w2);
    eq(["null-above shoreSkyOpen", M.shoreSkyOpen(bot2, { x: w2.O.x, y: w2.O.y, z: w2.O.z })], ["null-above shoreSkyOpen", false]);
    const shore2 = M.assessShore(bot2, w2.sources, me, 4), pools2 = M.findAccessibleLavaPools(bot2, { maxDistance: 48, minSources: 4 });
    eq(["null-above fallback", !!shore2, shore2?.accessible >= 4, pools2.length >= 1, [w2.P.x, w2.O.x].includes(pools2[0]?.shore?.x)], ["null-above fallback", true, true, true, true]);
    pickClean(bot.heldItem); pickClean(bot2.heldItem); noteRun(bot.heldItem, { max: 2, count: 0 }, 0); noteRun(bot2.heldItem, { max: 2, count: 0 }, 0);
  });
});
suite("[QA-4] overlapping hops, freeze/seal/minimal mocks, negative control", async (check) => {
  const args = { x: 1, y: 2, z: 3, timeoutMs: 1000 };
  const invoke = (guard, bot, exec) => (guard === "mold"
    ? M.moldGuardedGoto(bot, { gotoBudget: { count: 0, max: 2 } }, (b) => exec(b), { type: "goto" })
    : Q.scoutGoto(bot, { gotoBudget: { count: 0, max: 2 }, executeAction: (_b, cmd) => exec(bot, cmd) }, args));
  for (const guard of ["mold", "scout"]) await check(`${guard} overlapping hops count 2->1->0`, async () => {
    const m0 = new ProtoMovements({ maxDropDown: 4 }), pf = new ProtoPathfinder(m0), bot = pBot(pf), orig = m0.scafoldingBlocks;
    const mk = () => { const c = { res: null }; c.p = new Promise((r) => { c.res = r; }); return c; };
    const c1 = mk(), c2 = mk();
    const exec = (c) => () => { tuneFragile(bot); const m = bot.pathfinder.movements; m.scafoldingBlocks = [4]; c.snap = snap(m); return c.p; };
    const go = (c) => (guard === "mold" ? M.moldGuardedGoto(bot, {}, exec(c), { type: "goto" }) : Q.scoutGoto(bot, { gotoBudget: { count: 0, max: 2 }, executeAction: () => exec(c)() }, args));
    const p1 = go(c1); await settle(); const p2 = go(c2); await settle();
    eq([c1.snap, c2.snap], [LOCKED_G(guard, 4), LOCKED_G(guard, 4)]);
    c1.res({ ok: true, message: "h1" }); eq((await p1).ok, true);
    const mid = snap(m0), d = Object.getOwnPropertyDescriptor(m0, "scafoldingBlocks");
    eq([mid.canDig, mid.drop, mid.scaff, !!d && typeof d.get === "function" && d.writable !== true], [false, 2, [true, 0], true]);
    c2.res({ ok: true, message: "h2" }); eq((await p2).ok, true);
    eq([m0.canDig, m0.allow1by1towers, m0.allowParkour, m0.allowSprinting, m0.maxDropDown, m0.scafoldingBlocks === orig, orig.slice()], [true, true, true, true, 4, true, [3, 4]]);
    eq([m0.getMoveDiagonal === ProtoMovements.prototype.getMoveDiagonal, dataPropOK(m0, "maxDropDown", 4), dataPropOK(m0, "scafoldingBlocks", orig), bot.listenerCount("path_update")], [true, true, true, 0]);
    pickClean(bot.heldItem); noteRun(bot.heldItem, { max: 2, count: 0 }, 0);
  });
  await check("Promise.all botA/botB independent movements isolate locks", async () => {
    const a0 = new ProtoMovements({ maxDropDown: 4 }), b0 = new ProtoMovements({ maxDropDown: 2, scafoldingBlocks: [9] });
    const pfA = new ProtoPathfinder(a0), pfB = new ProtoPathfinder(b0), botA = pBot(pfA), botB = pBot(pfB), sa = [], sb = [];
    let ra, rb;
    const pA = Q.scoutGoto(botA, { executeAction: () => { tuneFragile(botA); const m = pfA.movements; m.scafoldingBlocks = [4]; sa.push(snap(m)); return new Promise((r) => { ra = r; }); } }, args);
    const pB = Q.scoutGoto(botB, { executeAction: () => { tuneFragile(botB); const m = pfB.movements; m.scafoldingBlocks = [4]; sb.push(snap(m)); return new Promise((r) => { rb = r; }); } }, args);
    await settle(); eq([sa, sb], [[LOCKED(4)], [LOCKED(2)]]);
    ra({ ok: true, message: "A" }); rb({ ok: true, message: "B" });
    const [rA, rB] = await Promise.all([pA, pB]); eq([rA.ok, rB.ok], [true, true]);
    eq([a0.maxDropDown, b0.maxDropDown, a0.scafoldingBlocks.slice(), b0.scafoldingBlocks.slice(), !Object.isFrozen(a0.scafoldingBlocks), dataPropOK(a0, "maxDropDown", 4), dataPropOK(b0, "maxDropDown", 2), own(a0, "getMoveDiagonal"), own(b0, "getMoveDiagonal"), pfA.movements === a0, pfB.movements === b0], [4, 2, [3, 4], [9], true, true, true, false, false, true, true]);
    pickClean(botA.heldItem); pickClean(botB.heldItem); noteRun(botA.heldItem, { max: 2, count: 0 }, 0); noteRun(botB.heldItem, { max: 2, count: 0 }, 0);
  });
  for (const guard of ["mold", "scout"]) await check(`${guard} frozen/sealed canDig true/false and minimal mocks`, async () => {
    for (const [label, m, wantRuns] of [
      ["frozen canDig=true", Object.freeze({ canDig: true, allowParkour: true, maxDropDown: 4 }), 0],
      ["sealed canDig=true", Object.seal({ canDig: true, allowParkour: true, maxDropDown: 4 }), 0],
      ["frozen canDig=false", Object.freeze({ canDig: false, allowParkour: false, maxDropDown: 4 }), 1],
      ["sealed canDig=false", Object.seal({ canDig: false, allowParkour: false, maxDropDown: 4 }), 1],
    ]) {
      let runs = 0, err = null, res = null; const bot = pBot(new ProtoPathfinder(m));
      try { res = await invoke(guard, bot, async () => { runs += 1; return { ok: true, message: "arrived" }; }); } catch (e) { err = e; }
      eq([guard, label, err, runs, res?.ok], [guard, label, null, wantRuns, guard === "mold" && /true/.test(label) ? false : true]);
      eq([Object.isFrozen(m) === /frozen/.test(label), m.canDig, bot.listenerCount("path_update")], [true, /true/.test(label), 0]);
    }
    for (const mInit of [{ canDig: true }, { allowParkour: true }]) {
      const m = { ...mInit }, keys = Object.keys(m), bot = pBot(new ProtoPathfinder(m));
      let during = null, err = null, res = null;
      try { res = await invoke(guard, bot, async () => { during = { keys: Object.keys(m), values: { ...m }, scaff: own(m, "scafoldingBlocks"), drop: own(m, "maxDropDown") }; return { ok: true, message: "arrived" }; }); } catch (e) { err = e; }
      eq([guard, err, res?.ok, during.keys, during.values, during.scaff, during.drop, Object.keys(m), m], [guard, null, true, keys, Object.fromEntries(keys.map((k) => [k, false])), false, false, keys, mInit]);
      pickClean(bot.heldItem); noteRun(bot.heldItem, { max: 2, count: 0 }, 0);
    }
  });
  await check("negative control: raw Movements maxDropDown=1 drop0; unlocked scaffold bridges", async () => {
    const geo = geoWorlds(), raw = mkReal(geo.drop1, { maxDropDown: 1 });
    raw.m.canDig = false; raw.m.allowParkour = false; raw.m.allow1by1towers = false; raw.m.getMoveDiagonal = () => undefined; raw.m.scafoldingBlocks = [];
    const ns1 = neighborsFor(raw.m, geo.drop1), down1 = ns1.filter((n) => n.y < 64);
    eq([down1.length, raw.m.countScaffoldingItems()], [0, 0]);
    const bridge = mkReal(geo.gap, { maxDropDown: 2 });
    bridge.m.canDig = false; bridge.m.allowParkour = false; bridge.m.allow1by1towers = false; bridge.m.getMoveDiagonal = () => undefined;
    bridge.m.scafoldingBlocks = [mcData.itemsByName.cobblestone.id];
    const ns2 = neighborsFor(bridge.m, geo.gap), fwd = ns2.filter((n) => n.y === 64 && n.toPlace.length === 1 && Math.abs(n.x) + Math.abs(n.z) === 1);
    eq([bridge.m.countScaffoldingItems(), fwd.length > 0, fwd.every((n) => n.toBreak.length === 0)], [128, true, true]);
    pickClean(raw.bot.heldItem); pickClean(bridge.bot.heldItem); noteRun(raw.bot.heldItem, { max: 2, count: 0 }, 0); noteRun(bridge.bot.heldItem, { max: 2, count: 0 }, 0);
  });
  await check("negative control: disabling approachOnly skip drops the far beacon", async () => {
    const far = v(40.5, 64, 12.5), { bot } = lakeBot(far), pool = Q.lavaPoolNear(bot, {}, 48, { minSources: 10 });
    const [bx, bz] = String(pool.key).split(",").map(Number), me = { x: far.x, y: 64, z: far.z };
    const beacon = { key: pool.key, x: bx * 8, y: 64, z: bz * 8, count: 12, at: Date.now(), fails: 0, lateralStreak: 0 };
    const stQ = {}, stN = {}; Q.banPool(stQ, pool, 60000, { approachOnly: true }); NEG.banPool(stN, pool, 60000, { approachOnly: true });
    for (const st of [stQ, stN]) { st._portalLavaBeacon = { ...beacon }; st._portalLavaScan = { at: Date.now(), pos: { x: me.x, y: me.y, z: me.z } }; }
    const kept = Q.farLavaBeacon(bot, stQ, me, () => {}), logs = [], dropped = NEG.farLavaBeacon(bot, stN, me, (l) => logs.push(String(l)));
    eq([kept?.key, dropped, stQ._portalLavaBeacon?.key, stN._portalLavaBeacon, logs.some((l) => /dropped \(pool banned\)/.test(l))], [pool.key, null, pool.key, null, true]);
    pickClean(bot.heldItem); noteRun(bot.heldItem, { max: 2, count: 0 }, 0);
  });
});
function dataPropOK(o, k, want) { const d = Object.getOwnPropertyDescriptor(o, k); return !!(d && d.writable === true && !d.get && d.value === want); }
suite("[QA-5] immutable git audit a71451c..bb986b9, invariants and hygiene", async (check) => {
  const repo = new URL("../../", import.meta.url);
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  const base = "a71451c", author = "bb986b9", src = "agent/src/", mold = src + "stages/overworld/lava-mold.js", portal = src + "stages/overworld/portal.js";
  await check("numstat, frozen, protected funcs, imports, literals", async () => {
    const rows = git("diff", "--numstat", base, author, "--", src).trim().split("\n").map((l) => l.split("\t"));
    eq(rows, [["11", "7", mold], ["21", "10", portal]]);
    const [mp, mm] = rows[0].slice(0, 2).map(Number), [pp, pm] = rows[1].slice(0, 2).map(Number);
    eq([mp - mm, mp - mm <= 8, pp - pm, pp - pm <= 42, mp + pp, mm + pm], [4, true, 11, true, 32, 17]);
    eq([git("diff", "--name-only", base, author, "--", src).trim(), git("diff", "--numstat", base, author, "--", src, ":(exclude)" + mold, ":(exclude)" + portal), git("diff", base, author, "--", "agent/test/")], [mold + "\n" + portal, "", ""]);
    for (const file of [src + "stages/overworld/shoreline.js", src + "stages/nether/equipment.js", src + "stages/nether/economy-turbo.js"]) eq(git("diff", base, author, "--", file), "", file);
    const lines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
    eq([lines(git("show", `${base}:` + src + "stages/nether/economy-turbo.js")), lines(git("show", `${author}:` + src + "stages/nether/economy-turbo.js"))], [350, 350]);
    const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map((n) => src + n + ".js");
    for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "", "frozen " + from);
    const diff = (file) => git("diff", base, author, "--", file).split("\n");
    const pickLines = (file, re) => diff(file).filter((l) => re.test(l)).map((l) => l.slice(1));
    const addM = pickLines(mold, /^\+(?!\+\+)/), remM = pickLines(mold, /^-(?!--)/), addP = pickLines(portal, /^\+(?!\+\+)/), remP = pickLines(portal, /^-(?!--)/);
    eq([addM.length, remM.length, addP.length, remP.length], [11, 7, 21, 10]);
    for (const [list, names] of [[[addM, remM], ["moldLocalFootingSafe", "moldLavaEdgeUnsafe", "moldStepCellBad", "moldPathCellBad", "moldPathUnsafeEdge", "onPath"]], [[addP, remP], ["skyExit", "nearestDryScoutCell", "pitTrapped", "findDryPitRim", "pitEscapeStep", "columnSkyOpen", "darkSkySection", "farScanDeadline", "maxWidth", "scoutStartStraddleSafe", "onPath"]]]) {
      for (const name of names) { const re = new RegExp("\\b" + name + "\\b"); eq([name, list[0].filter((l) => re.test(l)), list[1].filter((l) => re.test(l))], [name, [], []]); }
    }
    const srcMold = git("show", `${author}:${mold}`), srcPortal = git("show", `${author}:${portal}`);
    assert.ok(srcPortal.includes("maxWidth: 28"), "maxWidth: 28 missing");
    eq(addM.filter((l) => /^\s*import\b|portal\.js/.test(l)), []); eq(srcMold.split("\n").filter((l) => /^\s*import\b.*portal/.test(l)), []);
    eq(addM.concat(addP).filter((l) => /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
    eq(git("diff", "--check", base, author, "--", src), "");
  });
  await check("ledger invariants and test hygiene", async () => {
    assert.ok(ledger.length >= 10, `ledger too small ${ledger.length}`);
    for (const e of ledger) eq([e.max <= 2, e.count <= 2, e.wet, e.pick], [true, true, 0, ["iron_pickaxe", 0, 0]]);
    const self = readFileSync(new URL(import.meta.url), "utf8"), n = self.split("\n").length - 1;
    assert.ok(n <= 540, `lines ${n} <= 540`);
    assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"));
    assert.doesNotMatch(self, /[ \t]+\n/); assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
    assert.ok(!self.includes(["H", "E", "A", "D"].join("")), "floating revision");
    assert.ok(!/["'`]diff["'`]\s*,\s*["'`]bb986b9["'`]/.test(self), "one-arg bb986b9 diff");
    assert.ok(self.includes('"a71451c"') && self.includes('"bb986b9"'));
    eq(warnings, []);
  });
}); });
