// m2b4-fix contract: B1-B3 fluid/reach/tool guards, M1-M4 trail/stair guards.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  gravityColumnPlan,
  clearDryGravityColumn,
  mineOreStep,
  findSafeCoalOre,
  rotateSupplyClimb,
} from "../src/stages/nether/equipment.js";
import { ascendToSurface } from "../src/stages/overworld/portal.js";

const AIR_RE = /^(air|cave_air|void_air)$/;

function makeWorld(defaultName = "air", defaultExtra = {}) {
  const map = new Map();
  const mkBlock = (name, x, y, z, extra = {}) => ({
    name,
    boundingBox: AIR_RE.test(name) ? "empty" : "block",
    skyLight: Number(extra.skyLight) || 0,
    position: { x, y, z },
    getProperties: extra.getProperties,
    _properties: extra._properties,
    stateProperties: extra.stateProperties,
  });
  const world = {
    map,
    set(x, y, z, name, extra = {}) {
      const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
      map.set(`${bx},${by},${bz}`, name === null ? null : mkBlock(name, bx, by, bz, extra));
      return world;
    },
    get(x, y, z) {
      const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z);
      const key = `${bx},${by},${bz}`;
      if (map.has(key)) return map.get(key);
      return defaultName === null ? null : mkBlock(defaultName, bx, by, bz, defaultExtra);
    },
    blockAt(pos) { return world.get(pos.x, pos.y, pos.z); },
  };
  return world;
}

function item(name, extra = {}) { return { name, count: 1, ...extra }; }

function makeBot(world, pos, items = [], opts = {}) {
  const bot = new EventEmitter();
  const slots = opts.slots || Array(46).fill(null);
  bot.entity = { position: { x: pos.x, y: pos.y, z: pos.z }, eyeHeight: 1.62, isValid: true };
  bot.entities = opts.entities || {};
  bot.heldItem = opts.heldItem || null;
  bot.inventory = {
    slots,
    items() { return items; },
    count(name) { return items.reduce((n, it) => n + (it.name === name ? Number(it.count) || 0 : 0), 0); },
    remove(name, n) {
      let left = n;
      for (const it of items) {
        if (it.name === name && left > 0) {
          const take = Math.min(left, Number(it.count) || 0);
          it.count -= take;
          left -= take;
        }
      }
      return n - left;
    },
  };
  bot.blockAt = (p) => world.blockAt(p);
  bot.registry = { blocksByName: {}, itemsByName: { coal: { stackSize: 64 }, raw_iron: { stackSize: 64 } } };
  return bot;
}

function makeCtx(state, executeAction, extra = {}) {
  return {
    state,
    executeAction,
    control: null,
    token: null,
    log: () => {},
    mcData: { blocksByName: {}, itemsByName: {} },
    ...extra,
  };
}

function gravityRig({ pos = { x: 1.5, y: 10, z: 0.5 }, heldItem = null, items, dig, entities, floorY = null } = {}) {
  const world = makeWorld("air");
  const bx = Math.floor(pos.x), by = Math.floor(pos.y), bz = Math.floor(pos.z);
  world.set(bx, floorY ?? by - 1, bz, "stone");
  for (let y = 10; y <= 12; y += 1) world.set(0, y, 0, "gravel");
  const digs = [], equips = [];
  const inv = items || [item("stone_pickaxe", { maxDurability: 131, durabilityUsed: 0 })];
  const bot = makeBot(world, pos, inv, { heldItem, entities });
  bot.dig = dig || (async (block) => {
    digs.push({ x: block.position.x, y: block.position.y, z: block.position.z, held: bot.heldItem?.name, lock: bot._toolLock === true });
    world.set(block.position.x, block.position.y, block.position.z, "air");
  });
  const ctx = makeCtx({}, async (_b, action) => {
    if (action.type === "equip") {
      const found = inv.find((it) => it.name === action.item);
      if (!found) return { ok: false, message: `no ${action.item}` };
      bot.heldItem = found;
      equips.push(action.item);
      return { ok: true, message: "equipped" };
    }
    return { ok: true };
  });
  return { world, bot, ctx, digs, equips, inv };
}

test("B1 gravityColumnPlan: live fluids, waterlogged/bubble columns, unloaded neighbors", () => {
  const plan = (w) => gravityColumnPlan(makeBot(w, { x: 0.5, y: 10, z: 0.5 }), [{ x: 0, y: 10, z: 0 }]);
  const w6 = makeWorld("air");
  for (let y = 10; y <= 15; y += 1) w6.set(0, y, 0, "gravel");
  assert.equal(plan(w6).ok, true, "6 dry gravels are clearable");
  w6.set(0, 16, 0, "gravel");
  assert.equal(plan(w6).ok, false, "7 gravels exceed the 6 block cap");
  const wl = makeWorld("air");
  for (let y = 10; y <= 13; y += 1) wl.set(0, y, 0, "gravel");
  wl.set(1, 13, 0, "lava");
  assert.equal(plan(wl).ok, false, "lava beside the column at +3 refuses");
  const wt = makeWorld("air");
  for (let y = 10; y <= 15; y += 1) wt.set(0, y, 0, "gravel");
  wt.set(0, 16, 0, "water");
  assert.equal(plan(wt).ok, false, "water directly above the column refuses");
  for (const extra of [
    { getProperties: () => ({ waterlogged: true }) },
    { _properties: { waterlogged: true } },
    { stateProperties: { waterlogged: true } },
  ]) {
    const ww = makeWorld("air");
    for (let y = 10; y <= 12; y += 1) ww.set(0, y, 0, "gravel");
    ww.set(1, 11, 0, "stone", extra);
    assert.equal(plan(ww).ok, false, "waterlogged side block refuses");
  }
  const wb = makeWorld("air");
  for (let y = 10; y <= 12; y += 1) wb.set(0, y, 0, "gravel");
  wb.set(1, 11, 0, "bubble_column");
  assert.equal(plan(wb).ok, false, "bubble_column beside the column refuses");
  const wu = makeWorld("air");
  for (let y = 10; y <= 12; y += 1) wu.set(0, y, 0, "gravel");
  wu.set(1, 11, 0, null);
  assert.equal(plan(wu).ok, false, "unloaded neighbor refuses");
});

test("B2 clearDryGravityColumn: out-of-reach and inside-column refuse before any dig", async () => {
  const far = gravityRig({ pos: { x: 2.5, y: 15.44, z: 0.5 }, floorY: 14 });
  const farRes = await clearDryGravityColumn(far.bot, far.ctx, { x: 0, y: 10, z: 0 }, 0, { settleMs: 5 });
  assert.equal(farRes.ok, false);
  assert.equal(farRes.reason, "out-of-reach");
  assert.equal(far.digs.length, 0, "no dig past MINE_REACH");
  const inside = gravityRig({ pos: { x: 0.5, y: 10, z: 0.5 } });
  const insideRes = await clearDryGravityColumn(inside.bot, inside.ctx, { x: 0, y: 10, z: 0 }, 0, { settleMs: 5 });
  assert.equal(insideRes.ok, false);
  assert.equal(inside.digs.length, 0, "no dig while standing inside the column");
});

test("B2 clearDryGravityColumn: falling entity at foot+6 and server rollback refuse", async () => {
  const ent = gravityRig({ entities: { "1": { name: "falling_block", position: { x: 0.5, y: 16, z: 0.5 } } } });
  const entRes = await clearDryGravityColumn(ent.bot, ent.ctx, { x: 0, y: 10, z: 0 }, 0, { settleMs: 5 });
  assert.equal(entRes.ok, false, "an entity at foot+6 is not skipped");

  const world = makeWorld("air");
  world.set(1, 9, 0, "stone");
  for (let y = 10; y <= 12; y += 1) world.set(0, y, 0, "gravel");
  const bot = makeBot(world, { x: 1.5, y: 10, z: 0.5 }, [item("stone_pickaxe", { maxDurability: 131, durabilityUsed: 0 })]);
  const digs = [];
  bot.dig = async (block) => {
    const { x, y, z } = block.position;
    digs.push({ x, y, z, held: bot.heldItem?.name, lock: bot._toolLock === true });
    world.set(x, y, z, "air");
    setTimeout(() => {
      world.set(x, y, z, "gravel");
      bot.emit("blockUpdate", { x, y, z }, world.get(x, y, z));
    }, 1);
  };
  const ctx = makeCtx({}, async (_b, action) => {
    if (action.type === "equip") {
      bot.heldItem = bot.inventory.items().find((it) => it.name === action.item);
      return { ok: true };
    }
    return { ok: true };
  });
  const res = await clearDryGravityColumn(bot, ctx, { x: 0, y: 10, z: 0 }, 0, { settleMs: 5 });
  assert.equal(res.ok, false, "server rollback after local air is not clean");
  assert.ok(digs.length >= 1, "the dig was attempted before the rollback check");
});

test("B3 clearDryGravityColumn: tool invariant, swap recovery, tool lock, no iron use", async () => {
  const brokenShovel = item("stone_shovel", { maxDurability: 131, durability: 0 });
  const goodPick = item("stone_pickaxe", { maxDurability: 131, durabilityUsed: 0 });
  const ironPick = item("iron_pickaxe", { maxDurability: 250, durabilityUsed: 0 });
  const items = [brokenShovel, goodPick, ironPick];
  let digCount = 0;
  const rig = gravityRig({
    items,
    heldItem: null,
    dig: async (block) => {
      digCount += 1;
      rig.digs.push({ x: block.position.x, y: block.position.y, z: block.position.z, held: rig.bot.heldItem?.name, lock: rig.bot._toolLock === true });
      rig.world.set(block.position.x, block.position.y, block.position.z, "air");
      if (digCount === 1) rig.bot.heldItem = ironPick;
    },
  });
  const res = await clearDryGravityColumn(rig.bot, rig.ctx, { x: 0, y: 10, z: 0 }, 0, { settleMs: 5 });
  assert.equal(res.ok, true, "column clears with valid stone tool");
  assert.ok(rig.equips.length >= 2, `re-equips a valid stone tool after the swap: ${JSON.stringify(rig.equips)}`);
  assert.ok(rig.digs.every((d) => d.held === "stone_pickaxe" || d.held === "stone_shovel"), `never iron_pickaxe: ${JSON.stringify(rig.digs)}`);
  assert.ok(rig.digs.every((d) => d.lock === true), "bot._toolLock is held during every bot.dig");
  assert.equal(ironPick.durabilityUsed, 0, "iron_pickaxe wear stays 0");
  assert.ok(!rig.equips.includes("stone_shovel"), "broken stone_shovel durability=0 is filtered out");
});

test("M3 coal: unreachable vein gets 1 refusal and 26-connected ban with TTL > 290s", async () => {
  const world = makeWorld("air");
  const vein = [[12, 20, 0], [11, 20, 0], [11, 19, 0]];
  for (let x = 9; x <= 15; x += 1) for (let y = 18; y <= 25; y += 1) for (let z = -2; z <= 3; z += 1) world.set(x, y, z, "stone");
  for (const [x, y, z] of vein) world.set(x, y, z, "coal_ore");
  world.set(2, 20, 0, "coal_ore");
  const ironPick = item("iron_pickaxe", { maxDurability: 250, durabilityUsed: 0 });
  const bot = makeBot(world, { x: 0.5, y: 20, z: 0.5 }, [ironPick], { heldItem: ironPick });
  bot.findBlocks = ({ matching, maxDistance }) =>
    [...world.map.values()]
      .filter((b) => b && matching(b) && Math.hypot(b.position.x - bot.entity.position.x, b.position.y - bot.entity.position.y, b.position.z - bot.entity.position.z) <= maxDistance)
      .map((b) => b.position);
  bot.findBlock = ({ matching }) => [...world.map.values()].find((b) => b && matching(b)) || null;
  const state = {};
  let actions = 0;
  const ctx = makeCtx(state, async (_b, action) => { actions += 1; return { ok: true }; });
  const ore = { name: "coal_ore", position: { x: 12, y: 20, z: 0 } };
  const res = await mineOreStep(bot, ctx, ore, "coal-ore");
  assert.equal(res.status, "blocked");
  assert.equal(res.reason, "coal-ore-unreachable");
  assert.equal(actions, 0, "no dig or action is issued for an unreachable vein");
  const mem = state.memory.unreachableIronOres;
  const now = Date.now();
  for (const [x, y, z] of vein) {
    const until = Number(mem?.[`${x},${y},${z}`]) || 0;
    assert.ok(until - now > 290000, `vein cell ${x},${y},${z} banned with 5-minute TTL`);
  }
  assert.ok(Number(state._oreFailBan?.["12,20,0"]) > now, "failed coal cell is recorded");
  const isolated = findSafeCoalOre(bot, 32, state);
  assert.ok(isolated && isolated.position.x === 2 && isolated.position.y === 20 && isolated.position.z === 0, `isolated vein remains selectable: ${JSON.stringify(isolated?.position)}`);
  assert.equal(ironPick.durabilityUsed, 0, "iron_pickaxe wear stays 0");
});

test("M1 trail: monotonic 18->13->8->4 decreases without false rollback", async () => {
  const points = Array.from({ length: 19 }, (_, i) => ({ x: i, y: 20, z: 0 }));
  const world = makeWorld("air");
  for (const p of points) {
    world.set(p.x, 19, 0, "stone");
    world.set(p.x, 22, 0, "stone");
  }
  const bot = makeBot(world, { x: 18, y: 20, z: 0 });
  const state = {
    memory: { ironTunnel: { trail: points } },
    _portalAscentMemory: { planIndex: 0, plan: "trail" },
    _portalAscentColumn: { x: 0, y: 20, z: 0 },
  };
  let calls = 0;
  const executeAction = async (_b, action) => {
    if (action.type !== "goto") return { ok: true };
    calls += 1;
    if (calls === 1) {
      bot.entity.position = { x: action.x, y: action.y, z: action.z };
      return { ok: true };
    }
    return { ok: false, message: "one step per tick" };
  };
  const ctx = makeCtx(state, executeAction);
  for (const idx of [18, 13, 8, 4]) {
    calls = 0;
    bot.entity.position = { x: points[idx].x, y: 20, z: 0 };
    const res = await ascendToSurface(bot, ctx, 1);
    assert.equal(res.moved, true, `trail tick from index ${idx} moves`);
    const mem = state._portalAscentMemory;
    assert.equal(mem.trailAbandoned, false, `no abandonment on decrease ${idx}`);
    assert.equal(mem.trailRollbacks, 0, `trailRollbacks stays 0 from index ${idx}`);
    assert.equal(mem.trailLastIndex, idx, `pre-walk index ${idx} is stored`);
  }
});

test("M1 trail: ping-pong 86<->85 is caught before early return and switches to stair", async () => {
  const points = Array.from({ length: 87 }, (_, i) => ({ x: i, y: 20, z: 0 }));
  const world = makeWorld("air");
  for (const p of points) {
    world.set(p.x, 19, 0, "stone");
    world.set(p.x, 22, 0, "stone");
  }
  const bot = makeBot(world, { x: 86, y: 20, z: 0 });
  const state = {
    memory: { ironTunnel: { trail: points } },
    _portalAscentMemory: { planIndex: 0, plan: "trail", exhausted: true },
    _portalAscentColumn: { x: 86, y: 20, z: 0 },
  };
  let gotos = 0;
  const ctx = makeCtx(state, async (_b, action) => {
    if (action.type === "goto") gotos += 1;
    return { ok: false, message: "blocked" };
  });
  const at = async (idx) => {
    bot.entity.position = { x: points[idx].x, y: 20, z: 0 };
    return await ascendToSurface(bot, ctx, 0);
  };
  await at(86);
  assert.equal(state._portalAscentMemory.trailAbandoned, false, "first 86 is not an oscillation");
  await at(85);
  assert.equal(state._portalAscentMemory.trailAbandoned, false, "85 < 86 is monotonic for now");
  const before = gotos;
  await at(86);
  assert.equal(gotos, before, "oscillation is caught before the trail walk/early return");
  const mem = state._portalAscentMemory;
  assert.equal(mem.trailAbandoned, true);
  assert.equal(mem.plan, "stair");
  assert.equal(mem.planIndex, 2);
});

test("M2 reset: skyExit and rotateSupplyClimb clear all trail/dig guard fields", async () => {
  const poison = () => ({
    planIndex: 2, plan: "stair", trailAbandoned: true, trailRollbacks: 3, trailLastIndex: 7,
    trailSeen: [1, 2], trailAnchorY: 10, stuckDigY: 12, stuckDigCount: 2,
    exhausted: true, noProgress: 5, blockedStreak: 3,
  });
  const assertClean = (mem, anchorY) => {
    assert.equal(mem.trailAbandoned, false);
    assert.equal(mem.trailRollbacks, 0);
    assert.equal(mem.trailLastIndex, null);
    assert.deepEqual(mem.trailSeen, []);
    assert.equal(mem.trailAnchorY, anchorY);
    assert.equal(mem.stuckDigY, null);
    assert.equal(mem.stuckDigCount, 0);
    assert.equal(mem.exhausted, false);
    assert.equal(mem.noProgress, 0);
    assert.equal(mem.blockedStreak, 0);
  };
  const skyWorld = makeWorld("air");
  skyWorld.set(0, 42, 0, "air", { skyLight: 15 });
  const skyBot = makeBot(skyWorld, { x: 0.5, y: 40, z: 0.5 });
  const skyState = { _portalAscentMemory: poison() };
  const skyRes = await ascendToSurface(skyBot, makeCtx(skyState, async () => ({ ok: true })));
  assert.equal(skyRes.ok, true);
  assertClean(skyState._portalAscentMemory, 40);
  assert.equal(skyState._portalAscentMemory.plan, "trail", "next climb restarts on the trail plan");
  assert.equal(skyState._portalAscentMemory.planIndex, 0);

  const rotBot = makeBot(makeWorld("air"), { x: 0.5, y: 30, z: 0.5 });
  const rotState = { _portalAscentMemory: poison(), _supplyClimbDir: 0 };
  rotateSupplyClimb(rotState, rotBot);
  assertClean(rotState._portalAscentMemory, 30);
  assert.equal(rotState._portalAscentMemory.plan, "column");
  assert.equal(rotState._portalAscentMemory.planIndex, 1);
});

test("M4 stair: stone lid at feet.y+3 with gravel at feet.y+4..5 rejects and never digs", async () => {
  const world = makeWorld("air");
  world.set(0, 30, 0, "stone");
  for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
    world.set(dx, 21, dz, "air");
    world.set(dx, 22, dz, "air");
    world.set(dx, 23, dz, "stone");
    world.set(dx, 24, dz, "gravel");
    world.set(dx, 25, dz, "gravel");
  }
  const pick = item("stone_pickaxe", { maxDurability: 131, durabilityUsed: 0 });
  const bot = makeBot(world, { x: 0.5, y: 20, z: 0.5 }, [pick], { heldItem: pick });
  const state = {
    _portalAscentDir: 0,
    _portalAscentMemory: { planIndex: 2, plan: "stair" },
    _portalAscentColumn: { x: 0, y: 20, z: 0 },
    _portalAscentDryEdge: { at: Date.now(), x: 0, z: 0, target: null },
  };
  const actions = [];
  const ctx = makeCtx(state, async (_b, action) => { actions.push(action); return { ok: false, message: "no action expected" }; });
  await ascendToSurface(bot, ctx, 1, { gotoBudget: { max: 0, count: 0 } });
  assert.equal(actions.length, 0, `rejected overhead-gravel sector performs no action: ${JSON.stringify(actions)}`);
  assert.equal(state._portalAscentMemory.trailAbandoned === false || state._portalAscentMemory.trailAbandoned === undefined, true);
});
