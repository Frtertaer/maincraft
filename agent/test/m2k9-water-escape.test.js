// m2k9 water-escape contract — one mutable 1.21.1 prismarine world per test.
//
// #18M: a flooded 1x2 tunnel under a stone cap (164,15,107) was escaped only by
// a blind swim-up. The bot bobbed y=13..16 for 150 low-air bits, then drowned
// the step loop in 15 STEP_CRASH watchdog cancellations. These fixtures rebuild
// that pocket, a fully walled flooded chamber, and a wet ascent start. Every
// move is the production escape's own look/forward/jump or goto action executed
// against the same chunk column the next blockAt reads back — no teleports.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineWorldFactory = requireFromTest("prismarine-world");

import { MotionControl } from "../src/planner/control.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";
import { ascendIronBandStep, ironTunnelBandStep } from "../src/stages/nether/equipment.js";

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const AIR_RE = /^(air|cave_air|void_air)$/;
const WATER_RE = /^(water|flowing_water|bubble_column)$/;
const LAVA_RE = /^(lava|flowing_lava)$/;

function makeWorld(bounds) {
  const asyncWorld = new World(null, null);
  const columns = new Map();
  const column = (cx, cz) => {
    const key = `${cx},${cz}`;
    let col = columns.get(key);
    if (!col) {
      col = new Chunk({ minY: -64, worldHeight: 384 });
      asyncWorld.setLoadedColumn(cx, cz, col);
      columns.set(key, col);
    }
    return col;
  };
  const set = (x, y, z, name) => {
    const bx = Math.floor(x);
    const by = Math.floor(y);
    const bz = Math.floor(z);
    const cx = Math.floor(bx / 16);
    const cz = Math.floor(bz / 16);
    const col = column(cx, cz);
    col.setBlockStateId(new Vec3(bx - cx * 16, by, bz - cz * 16), registry.blocksByName[name].defaultState);
  };
  const fill = (x0, y0, z0, x1, y1, z1, name) => {
    for (let x = Math.floor(x0); x <= Math.floor(x1); x += 1) {
      for (let y = Math.floor(y0); y <= Math.floor(y1); y += 1) {
        for (let z = Math.floor(z0); z <= Math.floor(z1); z += 1) set(x, y, z, name);
      }
    }
  };
  const blockAt = (position) => {
    const x = Math.floor(position.x);
    const y = Math.floor(position.y);
    const z = Math.floor(position.z);
    const cx = Math.floor(x / 16);
    const cz = Math.floor(z / 16);
    const col = columns.get(`${cx},${cz}`);
    if (!col) return null;
    const block = col.getBlock(new Vec3(x - cx * 16, y, z - cz * 16));
    if (block) block.position = new Vec3(x, y, z);
    return block;
  };
  for (let cx = Math.floor(bounds.min / 16); cx <= Math.floor(bounds.max / 16); cx += 1) {
    for (let cz = Math.floor(bounds.min / 16); cz <= Math.floor(bounds.max / 16); cz += 1) column(cx, cz);
  }
  fill(bounds.min, -63, bounds.min, bounds.max, bounds.ground, bounds.max, "stone");
  fill(bounds.min, bounds.ground + 1, bounds.min, bounds.max, bounds.ground + 24, bounds.max, "air");
  return { asyncWorld, world: asyncWorld.sync, set, fill, blockAt };
}

function item(name, count = 1) {
  return {
    name,
    count,
    type: registry.itemsByName[name]?.id ?? 1,
    slot: -1,
    metadata: 0,
    nbt: null,
    maxDurability: registry.itemsByName[name]?.maxDurability,
    durabilityUsed: 0,
  };
}

function makeBot(world, position, inventory) {
  const slots = Array(46).fill(null);
  let slot = 9;
  for (const stack of inventory) {
    slots[slot] = { ...stack, slot };
    slot += 1;
  }
  const bot = new EventEmitter();
  bot.username = "m2k9";
  bot.entity = {
    id: 0,
    position: new Vec3(position.x, position.y, position.z),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    eyeHeight: 1.62,
    height: 1.8,
    width: 0.6,
    effects: {},
    control: { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false },
    isValid: true,
  };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20;
  bot.food = 20;
  bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.heldItem = null;
  bot.inventory = {
    slots,
    items() { return slots.filter((entry, index) => entry && ![5, 6, 7, 8, 45].includes(index)); },
    count(name) { return this.items().reduce((sum, entry) => sum + (entry.name === name ? Number(entry.count) || 0 : 0), 0); },
    remove(name, count) {
      let left = count;
      for (let index = 9; index < 45 && left > 0; index += 1) {
        const entry = slots[index];
        if (!entry || entry.name !== name) continue;
        const take = Math.min(left, Number(entry.count) || 0);
        entry.count -= take;
        left -= take;
        if (entry.count <= 0) slots[index] = null;
      }
      return count - left;
    },
  };
  bot.blockAt = (pos) => world.blockAt(pos);
  bot.findBlocks = () => [];
  bot.findBlock = () => null;
  bot.equip = async (stack) => { bot.heldItem = stack; };
  bot.look = async (yaw, pitch = 0) => { bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
  bot.lookAt = async () => {};
  bot.setControlState = (key, value) => {
    if (key in bot.entity.control) bot.entity.control[key] = value;
  };
  bot.clearControlStates = () => {
    for (const key of Object.keys(bot.entity.control)) bot.entity.control[key] = false;
  };
  bot.dig = async (block) => {
    const name = String(block?.name || "").replace(/^minecraft:/, "");
    if (WATER_RE.test(name) || LAVA_RE.test(name)) throw new Error(`refused to dig fluid ${name}`);
    const pos = block.position;
    world.set(pos.x, pos.y, pos.z, "air");
    if (bot.heldItem?.name === "iron_pickaxe") bot.heldItem.durabilityUsed = (Number(bot.heldItem.durabilityUsed) || 0) + 1;
  };
  bot.placeBlock = async (reference, face) => {
    const p = reference.position || reference;
    const target = { x: Math.floor(p.x + face.x), y: Math.floor(p.y + face.y), z: Math.floor(p.z + face.z) };
    world.set(target.x, target.y, target.z, bot.heldItem?.name || "cobblestone");
  };
  bot.pathfinder = {
    movements: { canDig: false },
    goal: null,
    setGoal(goal) { this.goal = goal; },
    goto() { return Promise.resolve(); },
    stop() { this.goal = null; },
  };
  bot.registry = registry;
  bot.world = { getColumn: (cx, cz) => world.world.getColumn(cx, cz) };
  return bot;
}

// Control-driven, collision-checked movement: no position assignment to a
// destination. forward walks along yaw one 0.16m step only when both body cells
// are air/water; jump lifts while the feet cell is water; gravity settles a dry
// body onto its support. This is the only "physics" the fixtures need.
function attachPhysics(bot, world, opts = {}) {
  const swimStep = Number(opts.swimStep ?? 0.12);
  const currentZ = Number(opts.currentZ ?? 0);
  const solid = (block) => !!block && block.boundingBox === "block" && !WATER_RE.test(String(block.name));
  const passable = (block) => !!block && (AIR_RE.test(String(block.name)) || WATER_RE.test(String(block.name)));
  let lastTick = Date.now();
  let jumpWas = false;
  let currentTravel = 0;
  const timer = setInterval(() => {
    const now = Date.now();
    const dtMs = Math.max(0, now - lastTick);
    lastTick = now;
    const p = bot.entity.position;
    const control = bot.entity.control;
    const feet = world.blockAt({ x: p.x, y: p.y, z: p.z });
    const feetWater = !!feet && WATER_RE.test(String(feet.name));
    if (feetWater && control.jump) {
      if (!jumpWas) {
        jumpWas = true;
        currentTravel = 0;
      }
      // Swim up only as far as the real headroom allows: the body top may not
      // enter the first solid block above (the stone cap of the pocket).
      let capY = Math.floor(p.y) + 12;
      for (let y = Math.floor(p.y) + 1; y <= capY; y += 1) {
        const above = world.blockAt({ x: p.x, y, z: p.z });
        if (solid(above)) {
          capY = y - 1.8;
          break;
        }
      }
      if (p.y + swimStep <= capY + 1e-6) p.y += swimStep;
      if (currentZ) {
        const step = Math.min(currentZ * (dtMs / 10), Math.max(0, 2.0 - currentTravel));
        if (step > 0) {
          const nz = p.z + step;
          const nextFeet = world.blockAt({ x: p.x, y: p.y, z: nz });
          const nextHead = world.blockAt({ x: p.x, y: p.y + 1, z: nz });
          if (passable(nextFeet) && passable(nextHead)) {
            p.z = nz;
            currentTravel += step;
          }
        }
      }
    } else {
      jumpWas = false;
      currentTravel = 0;
      // Gravity may not overstep the support: a drop that would enter a solid
      // cell lands on its top face instead of ending inside the block.
      const nextY = p.y - 0.16;
      const below = world.blockAt({ x: p.x, y: nextY, z: p.z });
      if (solid(below)) p.y = Math.floor(nextY) + 1;
      else p.y = Math.max(-60, nextY);
    }
    if (control.forward) {
      const dx = -Math.sin(bot.entity.yaw) * 0.16;
      const dz = -Math.cos(bot.entity.yaw) * 0.16;
      const nx = p.x + dx;
      const nz = p.z + dz;
      const nextFeet = world.blockAt({ x: nx, y: p.y, z: nz });
      const nextHead = world.blockAt({ x: nx, y: p.y + 1, z: nz });
      if (passable(nextFeet) && passable(nextHead)) {
        p.x = nx;
        p.z = nz;
      }
    }
  }, 10);
  return () => clearInterval(timer);
}

function makePlanner(bot, state) {
  const control = new MotionControl({ generation: 1 });
  const planner = createUtilityPlanner({
    progressionStep: async () => ({ ok: true, message: "legacy" }),
    modules: [],
    control,
  });
  planner.attach({ bot, mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName }, state, generation: 1 });
  const token = control.acquire("m2k9-test");
  return { planner, control, token };
}

function makeEquipmentCtx(bot, state, executeAction) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2k9-equipment");
  const tracker = new FireResistanceTracker().attach(bot);
  return {
    control,
    token,
    tracker,
    ctx: {
      bot,
      state,
      control,
      token,
      snapshot: collectSnapshot(bot, state, { fireTracker: tracker }),
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
      mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
      log: () => {},
      executeAction,
    },
  };
}

function makeExecutor(bot, world, stats) {
  return async (_bot, action) => {
    if (action.type === "equip") {
      const found = bot.inventory.items().find((entry) => entry.name === action.item);
      if (!found) return { ok: false, message: `no ${action.item}` };
      bot.heldItem = found;
      stats.equips.push(action.item);
      return { ok: true };
    }
    if (action.type === "dig" || action.type === "mine") {
      const block = world.blockAt({ x: action.x, y: action.y, z: action.z });
      if (!block) return { ok: false, message: "unloaded dig cell" };
      const name = String(block.name || "").replace(/^minecraft:/, "");
      if (WATER_RE.test(name) || LAVA_RE.test(name)) {
        stats.breaches.push({ x: action.x, y: action.y, z: action.z, name });
        return { ok: false, message: "fluid breach" };
      }
      world.set(action.x, action.y, action.z, "air");
      if (bot.heldItem?.name === "iron_pickaxe") bot.heldItem.durabilityUsed = (Number(bot.heldItem.durabilityUsed) || 0) + 1;
      stats.digs.push({ x: action.x, y: action.y, z: action.z, pick: bot.heldItem?.name || "hand" });
      return { ok: true };
    }
    if (action.type === "goto") {
      const tx = Number(action.x) + 0.5;
      const tz = Number(action.z) + 0.5;
      const ty = Number(action.y);
      let steps = 0;
      while (steps < 400) {
        const p = bot.entity.position;
        if (Math.hypot(tx - p.x, tz - p.z) <= 0.55 && Math.abs(ty - p.y) <= 0.6) {
          stats.gotos.push({ x: action.x, y: action.y, z: action.z });
          return { ok: true };
        }
        const yaw = Math.atan2(-(tx - p.x), -(tz - p.z));
        bot.entity.yaw = yaw;
        const nx = p.x + -Math.sin(yaw) * 0.18;
        const nz = p.z + -Math.cos(yaw) * 0.18;
        const feet = world.blockAt({ x: nx, y: p.y, z: nz });
        const head = world.blockAt({ x: nx, y: p.y + 1, z: nz });
        const open = (block) => !!block && (AIR_RE.test(String(block.name)) || WATER_RE.test(String(block.name)));
        if (!open(feet) || !open(head)) {
          stats.blockedMoves.push({ x: nx, y: p.y, z: nz, feet: feet?.name, head: head?.name });
          return { ok: false, message: "goto body is solid" };
        }
        p.x = nx;
        p.z = nz;
        steps += 1;
      }
      return { ok: false, message: "goto timeout" };
    }
    if (action.type === "place") {
      world.set(action.x, action.y, action.z, action.item || "cobblestone");
      return { ok: true };
    }
    return { ok: true, message: `${action.type} ok` };
  };
}

function newStats() {
  return { gotos: [], digs: [], equips: [], breaches: [], blockedMoves: [] };
}

function ironKit() {
  return [
    item("stone_pickaxe"),
    item("stone_pickaxe"),
    item("iron_pickaxe"),
    item("cobblestone", 64),
    item("cooked_beef", 4),
  ];
}

// ---------------------------------------------------------------------------
// #18M trap: flooded y=15..16 tunnel at x=163..165 with a stone cap at y=17 and
// the dry tunnel x<=162 behind it. The escape must go sideways, not swim up.
// ---------------------------------------------------------------------------
test("m2k9 #18M capped flooded tunnel: lateral dry exit, hazard ban, equipment never re-enters 164/165", async () => {
  const world = makeWorld({ min: 150, max: 175, ground: 40 });
  world.fill(155, 10, 100, 175, 20, 115, "stone");
  world.fill(160, 15, 107, 162, 16, 107, "air");
  world.fill(163, 13, 107, 166, 16, 107, "water");
  world.set(165, 15, 107, "water");
  world.fill(160, 17, 107, 166, 17, 107, "stone");
  const bot = makeBot(world, { x: 164.5, y: 14.4, z: 107.5 }, ironKit());
  const state = { phase: "diamond" };
  const { planner, control, token } = makePlanner(bot, state);
  const stopPhysics = attachPhysics(bot, world);
  const messages = [];
  const t0 = Date.now();
  try {
    for (let beat = 0; beat < 6; beat += 1) {
      if (!planner._headSubmerged(bot) && Math.floor(bot.entity.position.x) <= 162) break;
      const out = await planner._activeLowAirEscape(bot, token);
      messages.push(out.message);
    }
  } finally {
    stopPhysics();
    control.release(token);
  }
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 12000, `water escape stays inside the low-air budget, took ${elapsed}ms`);
  assert.ok(Math.floor(bot.entity.position.x) <= 162, `reached the dry tunnel x<=162, at x=${bot.entity.position.x.toFixed(2)}`);
  assert.equal(planner._headSubmerged(bot), false, "eyes are out of the water");
  const head = world.blockAt({ x: bot.entity.position.x, y: bot.entity.position.y + 1, z: bot.entity.position.z });
  assert.ok(head && AIR_RE.test(String(head.name)), `head cell is air, got ${head?.name}`);
  assert.ok(!messages.some((line) => /swimming up toward air/.test(line)), `no blind swim loop: ${messages.join(" | ")}`);
  assert.ok(state._waterHazardCols && Object.keys(state._waterHazardCols).length > 0, "flooded columns are recorded");
  assert.equal(state._forceTunnelRelocate, true, "the miner is ordered to relocate");
  assert.ok(state.memory?.ironTunnel?.hazardCells && Object.keys(state.memory.ironTunnel.hazardCells).length > 0, "the hazard cell reaches memory.ironTunnel");

  // Three equipment beats must stay on the dry bearing; the banned water face
  // is never probed and the reserved iron pick touches nothing.
  const stats = newStats();
  state.memory.ironTunnel = state.memory.ironTunnel || {};
  state.memory.ironTunnel.descending = true;
  state.memory.ironTunnel.dirIndex = 0;
  state.memory.ironTunnel.lastDirIndex = 0;
  state.memory.ironTunnel.trail = [
    { x: 162, y: 15, z: 107 }, { x: 161, y: 15, z: 107 }, { x: 160, y: 15, z: 107 },
  ];
  state.memory.ironTunnel.hazardCells = state.memory.ironTunnel.hazardCells || {};
  const run = makeEquipmentCtx(bot, state, makeExecutor(bot, world, stats));
  try {
    for (let beat = 0; beat < 3; beat += 1) {
      const out = await ironTunnelBandStep(bot, run.ctx);
      assert.ok(!/165,15,107|164,15,107|164,16,107/.test(String(out?.message || "")), `equipment stays off the flooded cell: ${out?.message}`);
      const feet = world.blockAt({ x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z });
      assert.ok(feet && !WATER_RE.test(String(feet.name)), "equipment never stands in water");
    }
  } finally {
    run.tracker.detach();
    run.control.release(run.token);
  }
  const wetVisits = [...stats.digs, ...stats.gotos].filter((cell) => Math.floor(cell.z) === 107 && cell.x >= 163 && cell.x <= 165);
  assert.deepEqual(wetVisits, [], `equipment never digs/walks into 163..165,107: ${JSON.stringify(wetVisits)}`);
  assert.equal(stats.breaches.length, 0, "no water cell is ever dug");
  assert.equal(bot.inventory.items().find((entry) => entry.name === "iron_pickaxe")?.durabilityUsed || 0, 0, "iron_pickaxe wear stays 0");
});

// ---------------------------------------------------------------------------
// Fully walled flooded chamber: no dry stand exists, so Step C must carve a
// guarded 1x2 niche into the one stone wall and put the eyes in air.
// ---------------------------------------------------------------------------
test("m2k9 walled flooded chamber: stone-pick 1x2 dry niche, iron_pickaxe wear 0", async () => {
  const world = makeWorld({ min: -8, max: 8, ground: 40 });
  world.fill(-8, 39, -8, 8, 44, 8, "stone");
  for (const [x, z] of [[0, 0], [1, 0], [-1, 0], [0, 1]]) {
    world.fill(x, 39, z, x, 40, z, "water");
  }
  const bot = makeBot(world, { x: 0.5, y: 39.05, z: 0.5 }, [
    item("stone_pickaxe"),
    item("iron_pickaxe"),
    item("cobblestone", 16),
  ]);
  const state = { phase: "diamond" };
  const { planner, control, token } = makePlanner(bot, state);
  const stopPhysics = attachPhysics(bot, world);
  const digPicks = [];
  const originalDig = bot.dig;
  bot.dig = async (block) => {
    digPicks.push(bot.heldItem?.name || "hand");
    return originalDig(block);
  };
  try {
    for (let beat = 0; beat < 4; beat += 1) {
      if (!planner._headSubmerged(bot)) break;
      await planner._activeLowAirEscape(bot, token);
    }
  } finally {
    stopPhysics();
    control.release(token);
  }
  assert.equal(planner._headSubmerged(bot), false, "the carved niche puts the eyes in air");
  assert.ok(Math.floor(bot.entity.position.z) === -1, `the body stands inside the z=-1 niche, z=${bot.entity.position.z.toFixed(2)}`);
  const head = world.blockAt({ x: bot.entity.position.x, y: bot.entity.position.y + 1, z: bot.entity.position.z });
  assert.ok(head && AIR_RE.test(String(head.name)), `niche head cell is air, got ${head?.name}`);
  const nicheDigs = digPicks.length;
  assert.ok(nicheDigs >= 2, `the 1x2 niche is really carved: ${nicheDigs} dig(s)`);
  assert.ok(
    digPicks.every((pick) => !/iron_pickaxe/.test(String(pick))),
    `niche digs use only cheap picks/hand: ${digPicks.join(",")}`
  );
  assert.equal(bot.inventory.items().find((entry) => entry.name === "iron_pickaxe")?.durabilityUsed || 0, 0, "iron_pickaxe wear stays 0");
  assert.ok(state._waterHazardCols && Object.keys(state._waterHazardCols).length > 0, "the flooded chamber is banned");
});

// ---------------------------------------------------------------------------
// Wet cell in front of a flooded ascent: equipment must retreat >= 4m to a dry
// stand, ban the column and turn, instead of looping no-safe-iron-tunnel.
// ---------------------------------------------------------------------------
test("m2k9 equipment wet ascent start: retreat >=4m to dry corridor, ban and turn", async () => {
  const world = makeWorld({ min: -2, max: 16, ground: 40 });
  world.fill(0, 15, 0, 12, 16, 0, "air");
  world.fill(8, 15, 0, 10, 16, 0, "water");
  world.set(8, 15, 0, "water");
  world.set(8, 16, 0, "air");
  for (const [x, z] of [[9, 0], [7, 0], [8, 1], [8, -1]]) world.set(x, 16, z, "water");
  const bot = makeBot(world, { x: 8.5, y: 15.05, z: 0.5 }, ironKit());
  const state = {
    phase: "diamond",
    memory: {
      ironTunnel: {
        descending: true,
        dirIndex: 1,
        lastDirIndex: 1,
        trail: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((x) => ({ x, y: 15, z: 0 })),
        hazardCells: {},
        visited: {},
      },
    },
  };
  const stopPhysics = attachPhysics(bot, world);
  const stats = newStats();
  const run = makeEquipmentCtx(bot, state, makeExecutor(bot, world, stats));
  const startX = bot.entity.position.x;
  let out;
  try {
    out = await ascendIronBandStep(bot, run.ctx, { x: 8, y: 15, z: 0 }, state.memory.ironTunnel, { targetY: 20 });
  } finally {
    stopPhysics();
    run.tracker.detach();
    run.control.release(run.token);
  }
  const traveledCells = Math.abs(Math.round(startX) - Math.round(bot.entity.position.x));
  assert.equal(out?.reason, "water-retreat", `equipment answers the wet start with a retreat, not no-safe: ${out?.message}`);
  assert.match(String(out?.message || ""), /retreated from water/);
  assert.ok(traveledCells >= 4, `retreats at least 4m back, moved ${traveledCells} cell(s)`);
  assert.ok(state._waterHazardCols && state._waterHazardCols["8,0"], "the flooded column is banned");
  assert.ok(state.memory.ironTunnel.hazardCells["8,15,0"], "the flooded foot cell is banned for the miner");
  assert.equal(state.memory.ironTunnel.dirIndex !== 1, true, "the tunnel heading changes after the retreat");
  assert.equal(state.memory.ironTunnel.waterRetreats, 1, "the retreat is recorded once");
  assert.equal(bot.inventory.items().find((entry) => entry.name === "iron_pickaxe")?.durabilityUsed || 0, 0, "iron_pickaxe wear stays 0");
  assert.equal(stats.breaches.length, 0, "no water cell is ever dug");
});

// ---------------------------------------------------------------------------
// #18U trap: a flooded bay pocket at y=57..60 with a stone cap at y=61. A swim
// up moves the feet ~2.0m (above the old 1.5m stagnation threshold) yet the
// eyes stay under water. After <=3 low-air bits the evacuator must switch to
// the forced dry exit and put the eyes in air, inside the 4s hard budget.
// ---------------------------------------------------------------------------
test("m2j11 #18U flooded y=58 pocket: 2.0m swim bob without air triggers forced dry evac within 3 bits", async () => {
  const world = makeWorld({ min: -8, max: 8, ground: 63 });
  // Bay pocket: water fills y=57..62, an air layer at y=63 and a stone roof at
  // y=64 (a bay overhang), so openWaterColumn sees air while the eye stays
  // submerged. The dry 1x2 stand at x=4,z=4 is 4m from the bot.
  world.fill(-6, 57, -6, 3, 62, 6, "water");
  world.fill(-6, 63, -6, 3, 63, 6, "air");
  world.fill(-6, 64, -6, 3, 64, 6, "stone");
  world.fill(4, 57, 2, 4, 58, 6, "air");
  const bot = makeBot(world, { x: 0.5, y: 57.2, z: 0.5 }, [
    item("stone_pickaxe"),
    item("iron_pickaxe"),
    item("cobblestone", 16),
  ]);
  const state = { phase: "diamond" };
  const { planner, control, token } = makePlanner(bot, state);
  const stopPhysics = attachPhysics(bot, world, { swimStep: 0.003, currentZ: 0.032 });
  const messages = [];
  const beats = [];
  try {
    for (let beat = 0; beat < 3; beat += 1) {
      if (!planner._headSubmerged(bot) && bot.entity.position.x >= 4) break;
      const t0 = Date.now();
      const before = { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z };
      const out = await planner._activeLowAirEscape(bot, token);
      const dt = Date.now() - t0;
      const moved = Math.hypot(
        bot.entity.position.x - before.x,
        bot.entity.position.y - before.y,
        bot.entity.position.z - before.z
      );
      beats.push({ dt, moved, message: out.message });
      messages.push(out.message);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  } finally {
    stopPhysics();
    control.release(token);
  }
  assert.ok(beats.length <= 3, `decides inside <=3 low-air bits, used ${beats.length}: ${messages.join(" | ")}`);
  assert.ok(beats[0].moved >= 1.8 && beats[0].moved <= 2.3, `the first swim bob moves ~2.0m without surfacing, moved=${beats[0].moved.toFixed(2)}`);
  assert.equal(planner._headSubmerged(bot), false, `the eyes are out of the water after <=3 bits: ${messages.join(" | ")}`);
  const head = world.blockAt({ x: bot.entity.position.x, y: bot.entity.position.y + 1, z: bot.entity.position.z });
  assert.ok(head && AIR_RE.test(String(head.name)), `head cell is air, got ${head?.name}`);
  assert.ok(bot.entity.position.x >= 4, `reached the dry stand at x=4, at x=${bot.entity.position.x.toFixed(2)}`);
  assert.ok(beats.every((beat) => beat.dt <= 4100), `every low-air bit stays inside 4.0s: ${JSON.stringify(beats.map((b) => b.dt))}`);
  assert.ok(beats.every((beat) => !/timeout|watchdog/i.test(String(beat.message || ""))), `no timeout/watchdog in the escape path: ${messages.join(" | ")}`);
  assert.ok(messages.some((line) => /forced dry exit|forced dry niche|opened water ceiling/.test(line)), `the forced m2k9 evacuator owns the escape: ${messages.join(" | ")}`);
  assert.equal(bot.inventory.items().find((entry) => entry.name === "iron_pickaxe")?.durabilityUsed || 0, 0, "iron_pickaxe wear stays 0");
});
