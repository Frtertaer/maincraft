import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const prismarineNbtFactory = requireFromTest("prismarine-nbt");
const { RaycastIterator } = prismarineWorldFactory.iterators;

import {
  chooseLavaMoldSite,
  createMoldState,
  executeLavaMoldStep,
  findAccessibleLavaPools,
  moldCellIsSolid,
  moldGradePlan,
  moldPadPlan,
  moldPortalInsideFrame,
  moldSiteMaxDrop,
  MOLD_GRADE_MAX_BLOCKS,
  MOLD_INTERIOR_UV,
  MOLD_SCAFFOLD_BLOCKS,
  MOLD_SITE_MAX_DIST,
  MOLD_TERRACE_MAX,
} from "../src/stages/overworld/lava-mold.js";
import { castKitStatus, createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import { MotionControl } from "../src/planner/control.js";
import { collectSnapshot, FireResistanceTracker } from "../src/planner/snapshot.js";

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const AIR = "air";
const STONE = registry.blocksByName.stone.defaultState;
const SHORT_GRASS = registry.blocksByName.short_grass.defaultState;
const LAVA = registry.blocksByName.lava.defaultState;
const WATER = registry.blocksByName.water.defaultState;
const OBSIDIAN = registry.blocksByName.obsidian.defaultState;
const COBBLESTONE = registry.blocksByName.cobblestone.defaultState;

function portalState(axis) {
  // 1.21.1 nether_portal has exactly two states: x then z.
  const block = registry.blocksByName.nether_portal;
  return axis === "z" ? block.maxStateId : block.minStateId;
}

function blockName(world, x, y, z) {
  return world.getBlock(new Vec3(x, y, z))?.name || null;
}

function blockProps(world, x, y, z) {
  const b = world.getBlock(new Vec3(x, y, z));
  try {
    return b?.getProperties?.() || b?.stateProperties || {};
  } catch {
    return {};
  }
}

function makeWorld({ min = -16, max = 48, groundY = 63, filler = "stone" } = {}) {
  // No storage provider: a real prismarine-world with chunks created from the
  // 1.21.1 registry, and no background saving interval keeping the test alive.
  const asyncWorld = new World(null, null);
  const world = asyncWorld.sync;
  const lo = Math.floor(min / 16);
  const hi = Math.floor(max / 16);
  const state = registry.blocksByName[filler].defaultState;
  for (let cx = lo; cx <= hi; cx += 1) {
    for (let cz = lo; cz <= hi; cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      for (let x = 0; x < 16; x += 1) {
        for (let z = 0; z < 16; z += 1) {
          chunk.setBlockStateId({ x, y: groundY, z }, state);
        }
      }
      asyncWorld.setLoadedColumn(cx, cz, chunk);
    }
  }
  return { world, asyncWorld };
}

function setBlock(world, x, y, z, state) {
  world.setBlockStateId(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), state);
}

function setAir(world, x, y, z) {
  setBlock(world, x, y, z, 0);
}

function isLavaSourceBlock(block) {
  return block?.name === "lava" && Number(block?.getProperties?.().level ?? block?.stateProperties?.level ?? 0) === 0;
}

function isWaterSourceBlock(block) {
  return block?.name === "water" && Number(block?.getProperties?.().level ?? block?.stateProperties?.level ?? 0) === 0;
}

function faceVector(face) {
  switch (face) {
    case 0:
      return new Vec3(0, -1, 0);
    case 1:
      return new Vec3(0, 1, 0);
    case 2:
      return new Vec3(0, 0, -1);
    case 3:
      return new Vec3(0, 0, 1);
    case 4:
      return new Vec3(-1, 0, 0);
    case 5:
      return new Vec3(1, 0, 0);
    default:
      return new Vec3(0, 1, 0);
  }
}

function countOf(counts, name) {
  return Number(counts.get(name) || 0);
}

function makeHarness({ position, inventory = {}, groundY = 63, min = -16, max = 48, world: existingWorld = null } = {}) {
  const { world } = existingWorld ? { world: existingWorld } : makeWorld({ min, max, groundY });
  const counts = new Map(Object.entries(inventory));
  const events = {
    place: [],
    dig: [],
    activate: [],
    goto: [],
    look: [],
    scooped: [],
    ironUses: 0,
    axes: [],
  };
  const bot = {
    entity: { position: new Vec3(...position), eyeHeight: 1.62, height: 1.8 },
    world,
    registry,
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    health: 20,
    food: 20,
    held: null,
    lookDir: null,
    state: null,
  };
  bot.inventory = {
    items() {
      return [...counts.entries()]
        .filter(([, count]) => count > 0)
        .map(([name, count]) => ({
          name,
          count,
          type: registry.itemsByName[name]?.id ?? 0,
          metadata: 0,
          nbt: null,
          durabilityUsed: 0,
        }));
    },
  };
  Object.defineProperty(bot, "heldItem", {
    get() {
      if (!bot.held || countOf(counts, bot.held) <= 0) return null;
      return { name: bot.held, count: countOf(counts, bot.held), type: registry.itemsByName[bot.held]?.id ?? 0 };
    },
  });
  const eye = () => new Vec3(Number(bot.entity.position.x), Number(bot.entity.position.y) + 1.62, Number(bot.entity.position.z));
  bot.blockAt = (pos) => world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
  bot.equip = async (item) => {
    if (countOf(counts, item.name) <= 0) throw new Error(`missing ${item.name}`);
    bot.held = item.name;
  };
  bot.lookAt = async (point) => {
    const from = eye();
    const dir = new Vec3(Number(point.x) - from.x, Number(point.y) - from.y, Number(point.z) - from.z);
    if (dir.norm() < 1e-6) return;
    bot.lookDir = dir.normalize();
    events.look.push({ x: point.x, y: point.y, z: point.z });
  };
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const out = [];
    for (let x = Math.floor(me.x) - 10; x <= Math.floor(me.x) + 10; x += 1) {
      for (let z = Math.floor(me.z) - 10; z <= Math.floor(me.z) + 10; z += 1) {
        for (let y = Math.floor(me.y) - 4; y <= Math.floor(me.y) + 8; y += 1) {
          const block = bot.blockAt(new Vec3(x, y, z));
          if (!block) continue;
          if (block.position.distanceTo(me) > maxDistance) continue;
          if (opts.matching && !opts.matching(block)) continue;
          out.push(block.position);
          if (out.length >= (opts.count || 64)) return out;
        }
      }
    }
    return out;
  };
  bot.findBlock = (opts = {}) => {
    const p = bot.findBlocks({ ...opts, count: 1 })[0];
    return p ? bot.blockAt(p) : null;
  };
  const replaceable = (block) =>
    !block || /^(air|cave_air|void_air)$/.test(block.name) || /^(short_grass|tall_grass|fern|large_fern|snow|snow_layer)$/.test(block.name);
  const swap = (from, to) => {
    counts.set(from, countOf(counts, from) - 1);
    counts.set(to, countOf(counts, to) + 1);
    bot.held = to;
  };
  const convertAdjacentLava = (cell) => {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const b = bot.blockAt(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz));
      if (isLavaSourceBlock(b)) setBlock(world, cell.x + dx, cell.y + dy, cell.z + dz, OBSIDIAN);
    }
  };
  const raycastSource = (from, dir, range) => {
    const iter = new RaycastIterator(from, dir, range);
    let pos = from;
    while (pos) {
      const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
      const block = world.getBlock(cell);
      if (block) {
        if (isLavaSourceBlock(block) || isWaterSourceBlock(block)) return block;
        if (block.boundingBox === "block" && block.name !== "nether_portal") return null;
      }
      pos = iter.next();
    }
    return null;
  };
  bot.activateItem = async () => {
    const held = bot.held;
    if (!held) return;
    const from = eye();
    const dir = bot.lookDir || new Vec3(0, 0, 1);
    events.activate.push({ item: held, at: { x: from.x, y: from.y, z: from.z }, dir: { x: dir.x, y: dir.y, z: dir.z } });
    if (held === "bucket") {
      const source = raycastSource(from, dir, 4.5);
      if (!source) return;
      setAir(world, source.position.x, source.position.y, source.position.z);
      swap("bucket", source.name === "lava" ? "lava_bucket" : "water_bucket");
      events.scooped.push({ x: source.position.x, y: source.position.y, z: source.position.z, fluid: source.name });
      return;
    }
    if (held === "lava_bucket" || held === "water_bucket") {
      const hit = world.raycast(from, dir, 4.5);
      if (!hit) return;
      const target = hit.position.plus(faceVector(hit.face));
      if (!replaceable(world.getBlock(target))) return;
      setBlock(world, target.x, target.y, target.z, held === "lava_bucket" ? LAVA : WATER);
      swap(held, "bucket");
      if (held === "water_bucket") convertAdjacentLava(target);
      return;
    }
    if (held === "flint_and_steel") {
      const hit = world.raycast(from, dir, 4.5);
      if (!hit || hit.name !== "obsidian" || hit.face !== 1) return;
      const mold = bot.state?._lavaMold;
      if (!mold) return;
      const target = hit.position.plus(new Vec3(0, 1, 0));
      const axisX = mold.axis !== "z";
      const u = axisX ? Math.floor(target.x) - mold.ox : Math.floor(target.z) - mold.oz;
      const v = Math.floor(target.y) - mold.oy;
      if (!(v === 1 && (u === 1 || u === 2))) return;
      const stateId = portalState(mold.axis);
      const cell = (cu, cv) => (axisX
        ? new Vec3(mold.ox + cu, mold.oy + cv, mold.oz)
        : new Vec3(mold.ox, mold.oy + cv, mold.oz + cu));
      for (const [cu, cv] of MOLD_INTERIOR_UV) {
        const p = cell(cu, cv);
        setBlock(world, p.x, p.y, p.z, stateId);
      }
      events.axes.push(mold.axis);
    }
  };
  bot.placeBlock = async (ref, faceVec) => {
    const target = ref.position.plus(faceVec);
    const existing = world.getBlock(target);
    if (!replaceable(existing)) throw new Error(`placement target occupied by ${existing?.name}`);
    const held = bot.held;
    if (!held || !registry.blocksByName[held]) throw new Error(`no placeable held item (${held})`);
    const faceCenter = ref.position.offset(0.5, 0.5, 0.5).add(new Vec3(faceVec.x * 0.5, faceVec.y * 0.5, faceVec.z * 0.5));
    if (eye().distanceTo(faceCenter) > 4.5 + 1e-6) throw new Error("placement out of reach");
    setBlock(world, target.x, target.y, target.z, registry.blocksByName[held].defaultState);
    events.place.push({ x: target.x, y: target.y, z: target.z, item: held, face: { x: faceVec.x, y: faceVec.y, z: faceVec.z } });
    counts.set(held, countOf(counts, held) - 1);
    if (countOf(counts, held) <= 0) bot.held = null;
  };
  bot.dig = async (block) => {
    const held = bot.held;
    events.dig.push({ x: block.position.x, y: block.position.y, z: block.position.z, name: block.name, held });
    if (held === "iron_pickaxe") events.ironUses += 1;
    setAir(world, block.position.x, block.position.y, block.position.z);
  };
  const executeAction = async (_bot, action) => {
    if (action.type === "goto") {
      events.goto.push({ x: action.x, y: action.y, z: action.z });
      bot.entity.position.set(action.x, action.y, action.z);
      return { ok: true, message: "went" };
    }
    throw new Error(`unexpected action ${action.type}`);
  };
  return { bot, world, counts, events, executeAction, eye };
}

function lakeSources(x0, z0, w, d, y) {
  const sources = [];
  for (let x = x0; x < x0 + w; x += 1) {
    for (let z = z0; z < z0 + d; z += 1) sources.push({ x, y, z });
  }
  return sources;
}

function setLake(world, sources) {
  for (const s of sources) setBlock(world, s.x, s.y, s.z, LAVA);
}

const BASE_KIT = {
  cobblestone: 64,
  bucket: 1,
  water_bucket: 1,
  flint_and_steel: 1,
  stone_pickaxe: 1,
  iron_pickaxe: 1,
  cooked_beef: 4,
  oak_log: 3,
  stick: 4,
  crafting_table: 1,
};

function defaultSiteHarness({ positionZ = 10.5 } = {}) {
  const harness = makeHarness({ position: [8.5, 64, positionZ], inventory: BASE_KIT });
  const sources = lakeSources(8, 12, 5, 2, 63);
  setLake(harness.world, sources);
  const pool = { key: "8,12", pos: { x: 10, y: 63, z: 12 }, count: sources.length, sources };
  const state = {};
  harness.bot.state = state;
  const ctx = {
    state,
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName },
    log: () => {},
    executeAction: harness.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
  return { ...harness, sources, pool, state, ctx };
}

function runOptions(pool, extra = {}) {
  return {
    pool,
    sleep: async () => {},
    bucketSettleMs: 0,
    lightWaitMs: 0,
    ...extra,
  };
}

async function drive(env, { until = null, maxCalls = 400, options = {} } = {}) {
  let last = null;
  const calls = [];
  for (let i = 0; i < maxCalls; i += 1) {
    env.ctx.gotoBudget = { count: 0, max: 2 };
    last = await executeLavaMoldStep(env.bot, env.ctx, runOptions(env.pool, options));
    calls.push(last);
    assert.ok(env.ctx.gotoBudget.count <= 2, `a stage call spent ${env.ctx.gotoBudget.count} gotos`);
    assert.notEqual(last?.ok, false, `engine failed at call ${i}: ${last?.message}`);
    if (await until?.(last, env)) return { last, calls, stopped: true };
    if (last?.lit) return { last, calls, stopped: false };
    if (last?.declined) return { last, calls, stopped: true };
  }
  return { last, calls, stopped: true };
}

function ringObsidian(world, mold) {
  const cell = (u, v) => (mold.axis === "z"
    ? { x: mold.ox, y: mold.oy + v, z: mold.oz + u }
    : { x: mold.ox + u, y: mold.oy + v, z: mold.oz });
  let n = 0;
  for (const [u, v] of [[1, 0], [2, 0], [0, 1], [3, 1], [0, 2], [3, 2], [0, 3], [3, 3], [1, 4], [2, 4]]) {
    const p = cell(u, v);
    if (blockName(world, p.x, p.y, p.z) === "obsidian") n += 1;
  }
  return n;
}

function verifyFullFrame(env, mold) {
  assert.equal(ringObsidian(env.world, mold), 10, "10/10 ring obsidian");
  assert.equal(moldPortalInsideFrame(env.bot, mold), true, "6/6 nether_portal with the frame axis");
  for (const [u, v] of MOLD_INTERIOR_UV) {
    const p = mold.axis === "z"
      ? { x: mold.ox, y: mold.oy + v, z: mold.oz + u }
      : { x: mold.ox + u, y: mold.oy + v, z: mold.oz };
    assert.equal(blockName(env.world, p.x, p.y, p.z), "nether_portal");
    assert.equal(blockProps(env.world, p.x, p.y, p.z).axis, mold.axis);
  }
}

test("m2m full offline cast: 10/10 obsidian, 6/6 portal, 10 sources, raycast back wall", async () => {
  const env = defaultSiteHarness();
  const { last, calls } = await drive(env);
  assert.ok(last.lit, `the mold must light the frame: ${JSON.stringify(last)}`);
  const mold = last.mold || env.lastMold || env.selectedMold;
  assert.ok(mold, "the final call exposes the mold geometry");
  assert.equal(mold.oz, 8, "the stair stays two blocks off the shore so it cannot occlude the lake rays");
  verifyFullFrame(env, mold);
  assert.equal(last.pit, 10, "10 lava sources were scooped");
  assert.equal(last.wet, 10, "10 water caps were placed");
  assert.equal(last.scooped.length, 10, "the scoop log has 10 source cells");

  // The back wall is real and every pour clicked its face.
  for (let v = 0; v <= 4; v += 1) {
    for (let u = 0; u <= 3; u += 1) {
      const p = moldCellAtForTest(mold, u, v, -1);
      assert.equal(blockName(env.world, p.x, p.y, p.z), "cobblestone", `back wall ${u},${v}`);
    }
  }
  const lavaPours = env.events.activate.filter((e) => e.item === "lava_bucket");
  const waterPours = env.events.activate.filter((e) => e.item === "water_bucket");
  const emptyScoops = env.events.activate.filter((e) => e.item === "bucket");
  assert.equal(lavaPours.length, 10, "10 lava bucket clicks");
  assert.equal(waterPours.length, 10, "10 water bucket clicks");
  assert.equal(emptyScoops.length, 20, "10 lava scoops + 10 water-cap scoops");
  assert.equal(env.events.activate.filter((e) => e.item === "flint_and_steel").length, 1, "one ignition click");

  // No source cell ever received a block, and every source not scooped is
  // still a natural lava source.
  const sourceKeys = new Set(env.sources.map((s) => `${s.x},${s.y},${s.z}`));
  for (const place of env.events.place) {
    assert.ok(!sourceKeys.has(`${place.x},${place.y},${place.z}`), `a block was placed into source ${place.x},${place.y},${place.z}`);
  }
  const scoopedKeys = new Set(last.scooped);
  for (const source of env.sources) {
    const key = `${source.x},${source.y},${source.z}`;
    const block = env.bot.blockAt(new Vec3(source.x, source.y, source.z));
    if (scoopedKeys.has(key)) assert.notEqual(block?.name, "lava", `scooped source ${key} is gone`);
    else assert.equal(block?.name, "lava", `untouched source ${key} must remain lava`);
  }
  assert.equal(env.events.ironUses, 0, "iron pickaxe was never used");
  for (const dig of env.events.dig) {
    assert.notEqual(dig.held, "iron_pickaxe", `iron pickaxe dug ${dig.x},${dig.y},${dig.z}`);
  }
  assert.ok(calls.length > 0);
});

function moldCellAtForTest(mold, u, v, w) {
  return mold.axis === "z"
    ? { x: mold.ox + mold.front * w, y: mold.oy + v, z: mold.oz + u }
    : { x: mold.ox + u, y: mold.oy + v, z: mold.oz + mold.front * w };
}

test("m2m site selection keeps the chosen plane and filters _moldSiteBans before scoring", async () => {
  const env = defaultSiteHarness({ positionZ: 11.5 });
  const site = await chooseLavaMoldSite(env.bot, { state: {} }, env.pool, {});
  assert.ok(site, "a site is selected on the flat shore");
  assert.deepEqual({ ox: site.ox, oy: site.oy, oz: site.oz }, { ox: 8, oy: 64, oz: 9 }, "the natural best plane is (8,64,9)");
  const bannedState = { _moldSiteBans: { "8,64,9": Date.now() + 5 * 60 * 1000 } };
  const banned = await chooseLavaMoldSite(env.bot, { state: bannedState }, env.pool, {});
  assert.ok(!banned || !(banned.ox === 8 && banned.oy === 64 && banned.oz === 9), `the banned plane was re-picked: ${JSON.stringify(banned)}`);
});

test("m2m moldPadPlan never fills a lake source cell or lava at the lake level", async () => {
  const env = defaultSiteHarness();
  // Put a source directly under a frame corner: the old plan would "ground"
  // the corner by filling that very cell.
  setBlock(env.world, 8, 63, 9, LAVA);
  const pool = {
    key: "8,12",
    pos: env.pool.pos,
    count: env.sources.length + 1,
    sources: [...env.sources, { x: 8, y: 63, z: 9 }],
  };
  const plan = moldPadPlan(env.bot, { ox: 8, oy: 64, oz: 9, axis: "x", front: 1 }, pool);
  assert.equal(plan.fills.some((fill) => fill.x === 8 && fill.y === 63 && fill.z === 9), false, `plan filled a source cell: ${JSON.stringify(plan.fills)}`);
  assert.ok(plan.bad.some((bad) => /lake source|bury/.test(bad.why)), `the source must be reported: ${JSON.stringify(plan.bad)}`);
});

test("m2m short_grass is not a support: dig first and place until boundingBox === 'block'", async () => {
  const harness = makeHarness({ position: [111.5, 65, 181.5], inventory: BASE_KIT, groundY: 64, min: 96, max: 192 });
  setBlock(harness.world, 111, 65, 180, SHORT_GRASS);
  const mold = createMoldState({ ox: 111, oy: 65, oz: 178, axis: "x", front: 1 }, { sources: lakeSources(108, 184, 2, 1, 64) });
  const state = { _lavaMold: mold };
  harness.bot.state = state;
  const ctx = {
    state,
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName },
    log: () => {},
    executeAction: harness.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
  assert.equal(moldCellIsSolid(harness.bot.blockAt(new Vec3(111, 65, 180))), false, "grass is not a solid support");
  let call = null;
  for (let i = 0; i < 30 && (state._lavaMold?.i ?? 99) < 2; i += 1) {
    ctx.gotoBudget = { count: 0, max: 2 };
    call = await executeLavaMoldStep(harness.bot, ctx, { sleep: async () => {}, bucketSettleMs: 0 });
    assert.notEqual(call?.ok, false, call?.message);
  }
  assert.ok(harness.events.dig.some((d) => d.x === 111 && d.y === 65 && d.z === 180 && d.name === "short_grass"), `grass was not dug: ${JSON.stringify(harness.events.dig)}`);
  assert.equal(blockName(harness.world, 111, 65, 180), "cobblestone", `the stair cell is not a solid block: ${blockName(harness.world, 111, 65, 180)}`);
  assert.equal(moldCellIsSolid(harness.bot.blockAt(new Vec3(111, 65, 180))), true);
});

test("m2m a complete frame above a lake (oy-1) cleans only INTERIOR_SET and lights immediately", async () => {
  const harness = makeHarness({ position: [8.5, 64, 10.5], inventory: BASE_KIT });
  const mold = createMoldState({ ox: 8, oy: 64, oz: 9, axis: "x", front: 1 }, { sources: lakeSources(8, 12, 5, 2, 63) });
  const cell = (u, v) => ({ x: mold.ox + u, y: mold.oy + v, z: mold.oz });
  for (const [u, v] of [[0, 0], [1, 0], [2, 0], [3, 0], [0, 1], [3, 1], [0, 2], [3, 2], [0, 3], [3, 3], [0, 4], [1, 4], [2, 4], [3, 4]]) {
    const p = cell(u, v);
    setBlock(harness.world, p.x, p.y, p.z, OBSIDIAN);
  }
  // A lake source directly under the frame must never be touched by cleanup.
  setBlock(harness.world, 9, 63, 9, LAVA);
  mold.i = 13;
  const state = { _lavaMold: mold };
  harness.bot.state = state;
  const ctx = {
    state,
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName },
    log: () => {},
    executeAction: harness.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
  let call = null;
  for (let i = 0; i < 20 && !call?.lit; i += 1) {
    ctx.gotoBudget = { count: 0, max: 2 };
    call = await executeLavaMoldStep(harness.bot, ctx, { sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 });
    assert.notEqual(call?.ok, false, call?.message);
  }
  assert.ok(call?.lit, `the ready frame did not light: ${JSON.stringify(call)}`);
  assert.equal(blockName(harness.world, 9, 63, 9), "lava", "cleanup touched the lake below the frame");
  verifyFullFrame(harness, mold);
  for (const dig of harness.events.dig) {
    const v = dig.y - mold.oy;
    const u = dig.x - mold.ox;
    assert.ok(v >= 1 && v <= 3 && (u === 1 || u === 2), `cleanup dug outside INTERIOR_SET: ${dig.x},${dig.y},${dig.z}`);
  }
});

test("m2m strict portal check rejects one block and a 90-degree axis", () => {
  const harness = makeHarness({ position: [8.5, 64, 11.5], inventory: BASE_KIT });
  const mold = { ox: 8, oy: 64, oz: 9, axis: "x", front: 1 };
  const cell = (u, v) => ({ x: 8 + u, y: 64 + v, z: 9 });
  const all = (stateId) => {
    for (const [u, v] of MOLD_INTERIOR_UV) {
      const p = cell(u, v);
      setBlock(harness.world, p.x, p.y, p.z, stateId);
    }
  };
  all(portalState("x"));
  assert.equal(moldPortalInsideFrame(harness.bot, mold), true, "6/6 x-axis portal verifies");
  const p = cell(1, 1);
  setBlock(harness.world, p.x, p.y, p.z, portalState("z"));
  assert.equal(moldPortalInsideFrame(harness.bot, mold), false, "a z-axis block inside an x frame is rejected");
  for (const [u, v] of MOLD_INTERIOR_UV) setAir(harness.world, 8 + u, 64 + v, 9);
  setBlock(harness.world, 9, 65, 9, portalState("x"));
  assert.equal(moldPortalInsideFrame(harness.bot, mold), false, "a single portal block is rejected");
});

test("m2m interruption after the first lava scoop: kit valid and the cast resumes to 10/10", async () => {
  const env = defaultSiteHarness();
  const first = await drive(env, {
    until: () => env.state._lavaMold?.pit === 1 && countOf(env.counts, "lava_bucket") === 1,
  });
  assert.ok(first.stopped, "the run stopped at the first scoop");
  assert.equal(env.state._lavaMold.pit, 1);
  assert.equal(env.state._lavaMold.scooped.length, 1);
  assert.equal(countOf(env.counts, "lava_bucket"), 1);
  assert.equal(countOf(env.counts, "water_bucket"), 1);
  assert.equal(countOf(env.counts, "bucket"), 0);
  const remaining = env.sources.filter((s) => blockName(env.world, s.x, s.y, s.z) === "lava").length;
  assert.equal(remaining, 9, "nine sources remain in the lake");
  const kit = castKitStatus(env.bot);
  assert.equal(kit.ready, true, `lava_bucket + water_bucket is a complete kit: ${JSON.stringify(kit.missing)}`);

  // Simulate a restart: fresh state object, same world and inventory. The
  // atomic mold draft must carry the site, i/sub and the first scoop.
  const resumedState = { _lavaMold: JSON.parse(JSON.stringify(env.state._lavaMold)) };
  const resumedBot = makeHarness({
    world: env.world,
    position: [env.bot.entity.position.x, env.bot.entity.position.y, env.bot.entity.position.z],
    inventory: Object.fromEntries(env.counts.entries()),
  });
  resumedBot.bot.state = resumedState;
  const resumedCtx = {
    state: resumedState,
    mcData: env.ctx.mcData,
    log: () => {},
    executeAction: resumedBot.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
  const resumed = { ...resumedBot, ctx: resumedCtx };
  const second = await drive({ ...resumed, pool: env.pool, state: resumedState, counts: resumedBot.counts, events: resumedBot.events, world: env.world }, { maxCalls: 400 });
  assert.ok(second.last.lit, `the resumed cast must finish: ${JSON.stringify(second.last)}`);
  const finalMold = second.last.mold;
  assert.ok(finalMold, "resumed geometry");
  assert.equal(ringObsidian(env.world, finalMold), 10);
  assert.equal(second.last.pit, 10, "9 lake sources + the held bucket = 10");
  verifyFullFrame({ world: env.world, bot: resumedBot.bot, events: resumedBot.events }, finalMold);
});

// ---------------------------------------------------------------------------
// m2m2: the real split3 checkpoint around the #18G lake (107,61,188). The
// hostile terrain is a wild slope with grass/dirt/short_grass, six natural
// backboard cells and a v=-1 row one block below the terrace. The site must be
// graded, never rejected for the raw slope, and every scoop must come from the
// real lake.
// ---------------------------------------------------------------------------

const CHECKPOINT_REGION = fileURLToPath(
  new URL("../../checkpoints/split3_surface_ready/speedrun1/region/r.0.0.mca", import.meta.url)
);

function realStateIdFor(entry) {
  const name = String(entry?.Name || "").replace(/^minecraft:/, "");
  const def = registry.blocksByName[name];
  if (!def) return 0;
  const props = entry?.Properties || {};
  if (name === "lava" || name === "water") return def.minStateId + Number(props.level || 0);
  if (name === "nether_portal") return def.minStateId + (props.axis === "z" ? 1 : 0);
  if (name === "grass_block") return def.minStateId + (props.snowy === "true" ? 1 : 0);
  if (/_(log|wood|stem|hyphae)$/.test(name) && props.axis) {
    const ix = { x: 0, y: 1, z: 2 }[props.axis] ?? 1;
    if (def.maxStateId - def.minStateId === 2) return def.minStateId + ix;
  }
  return def.defaultState;
}

async function buildCheckpointWorld({ light = false } = {}) {
  assert.ok(fs.existsSync(CHECKPOINT_REGION), `missing real checkpoint region ${CHECKPOINT_REGION}`);
  const nbt = prismarineNbtFactory;
  const buf = fs.readFileSync(CHECKPOINT_REGION);
  const sectors = Math.floor(buf.length / 4096);
  const asyncWorld = new World(null, null);
  for (let sec = 2; sec < sectors; sec += 1) {
    const off = sec * 4096;
    const len = buf.readUInt32BE(off);
    const comp = buf[off + 4];
    if (len <= 0 || off + 4 + len > buf.length || (comp !== 1 && comp !== 2)) continue;
    let raw;
    try {
      raw = comp === 2
        ? zlib.inflateSync(buf.subarray(off + 5, off + 4 + len))
        : zlib.gunzipSync(buf.subarray(off + 5, off + 4 + len));
    } catch {
      continue;
    }
    let json;
    try {
      json = nbt.simplify((await nbt.parse(raw)).parsed);
    } catch {
      continue;
    }
    if (!Number.isFinite(json.xPos) || !Number.isFinite(json.zPos) || json.Status !== "minecraft:full") continue;
    if (json.xPos < 3 || json.xPos > 10 || json.zPos < 8 || json.zPos > 15) continue;
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (const section of json.sections || []) {
      // The runtime shape needs the real sky: portal.js:skyExit reads
      // block.skyLight on the air column above the feet, and a chunk without
      // light data would send the stage into the surface ascent instead.
      if (light && section.SkyLight) {
        try {
          chunk._loadSkyLightNibbles(Number(section.Y), Buffer.from(section.SkyLight));
        } catch {
          /* a section without light data stays dark; the sky test decides */
        }
      }
      const states = section.block_states;
      if (!states || !Array.isArray(states.palette)) continue;
      const ids = states.palette.map(realStateIdFor);
      if (!states.data) {
        const sid = ids[0] ?? 0;
        if (sid !== 0) {
          for (let y = 0; y < 16; y += 1) for (let z = 0; z < 16; z += 1) for (let x = 0; x < 16; x += 1) {
            chunk.setBlockStateId({ x, y: Number(section.Y) * 16 + y, z }, sid);
          }
        }
        continue;
      }
      const bits = Math.max(4, Math.ceil(Math.log2(Math.max(1, states.palette.length))));
      const perLong = Math.floor(64 / bits);
      const mask = (1n << BigInt(bits)) - 1n;
      const y0 = Number(section.Y) * 16;
      let idx = 0;
      for (let y = 0; y < 16; y += 1) for (let z = 0; z < 16; z += 1) for (let x = 0; x < 16; x += 1) {
        const li = Math.floor(idx / perLong);
        const shift = BigInt((idx % perLong) * bits);
        const word = states.data[li];
        const packed = (BigInt(word[0] >>> 0) << 32n) | BigInt(word[1] >>> 0);
        const sid = ids[Number((packed >> shift) & mask)] ?? 0;
        if (sid !== 0) chunk.setBlockStateId({ x, y: y0 + y, z }, sid);
        idx += 1;
      }
    }
    asyncWorld.setLoadedColumn(json.xPos, json.zPos, chunk);
  }
  return asyncWorld.sync;
}

let checkpointWorldPromise = null;
function loadCheckpointWorld() {
  if (!checkpointWorldPromise) checkpointWorldPromise = buildCheckpointWorld();
  return checkpointWorldPromise;
}

function installWideFindBlocks(bot) {
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const radius = Math.min(56, Math.ceil(maxDistance));
    const out = [];
    for (let x = Math.floor(me.x) - radius; x <= Math.floor(me.x) + radius; x += 1) {
      for (let z = Math.floor(me.z) - radius; z <= Math.floor(me.z) + radius; z += 1) {
        for (let y = Math.floor(me.y) - 12; y <= Math.floor(me.y) + 8; y += 1) {
          const block = bot.blockAt(new Vec3(x, y, z));
          if (!block) continue;
          if (block.position.distanceTo(me) > maxDistance) continue;
          if (opts.matching && !opts.matching(block)) continue;
          out.push(block.position);
          if (out.length >= (opts.count || 64)) return out;
        }
      }
    }
    return out;
  };
}

const KIT_18G = {
  water_bucket: 1,
  bucket: 1,
  flint_and_steel: 1,
  cobblestone: 256,
  stone_pickaxe: 1,
  iron_pickaxe: 1,
  stone_axe: 1,
};

test("m2m2 run #18G real split3 terrain: graded terrace, 10/10 obsidian, 6/6 portal, 10 lake scoops", async () => {
  const realWorld = await loadCheckpointWorld();
  const env = makeHarness({ position: [114, 66, 177], inventory: KIT_18G, world: realWorld });
  installWideFindBlocks(env.bot);
  const state = {};
  env.bot.state = state;
  const logs = [];
  const ctx = {
    state,
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName },
    log: (line) => logs.push(line),
    executeAction: env.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
  env.ctx = ctx;
  const pools = findAccessibleLavaPools(env.bot, { maxDistance: 48, minSources: 10 });
  assert.ok(pools.length >= 1, "the checkpoint must hold the accessible #18G lava lake");
  const pool = pools[0];
  assert.ok(
    Math.hypot(Number(pool.pos.x) - 107, Number(pool.pos.z) - 188) <= 8,
    `the #18G lake must be found near 107,61,188: ${JSON.stringify(pool.pos)}`
  );
  assert.ok(pool.sources.length >= 10, `the real lake has enough sources: ${pool.sources.length}`);
  env.pool = pool;
  ctx.gotoBudget = { count: 0, max: 2 };
  const first = await executeLavaMoldStep(env.bot, ctx, runOptions(pool));
  assert.ok(first.selected, `the engine must select a real terrace site: ${first.message}`);
  assert.equal(first.declined, undefined, `the real lake must not decline: ${first.message}`);
  assert.ok(ctx.gotoBudget.count <= 2, `site selection spent ${ctx.gotoBudget.count} gotos`);
  const selected = JSON.parse(JSON.stringify(state._lavaMold));
  assert.ok(selected && selected.grade, "the selected mold carries its Phase A grade plan");
  assert.ok(selected.grade.cost <= MOLD_GRADE_MAX_BLOCKS, `bounded grading: ${selected.grade.cost} blocks`);
  assert.equal(
    selected.grade.digs.length + selected.grade.fills.length,
    selected.grade.cost,
    "the grade plan is exactly its digs and fills"
  );
  const poolY = Math.max(...pool.sources.map((source) => Number(source.y)));
  assert.ok(selected.oy >= poolY && selected.oy <= poolY + MOLD_TERRACE_MAX, `terrace oy ${selected.oy} in ${poolY}..${poolY + MOLD_TERRACE_MAX}`);
  const centroid = {
    x: pool.sources.reduce((sum, source) => sum + Number(source.x), 0) / pool.sources.length,
    z: pool.sources.reduce((sum, source) => sum + Number(source.z), 0) / pool.sources.length,
  };
  const frameCenter = {
    x: selected.axis === "x" ? selected.ox + 1.5 : selected.ox + 0.5,
    z: selected.axis === "x" ? selected.oz + 0.5 : selected.oz + 1.5,
  };
  const lakeDistance = Math.hypot(frameCenter.x - centroid.x, frameCenter.z - centroid.z);
  assert.ok(lakeDistance >= 4 && lakeDistance <= MOLD_SITE_MAX_DIST, `site ${lakeDistance.toFixed(1)}m from the lake in 4..${MOLD_SITE_MAX_DIST}`);
  assert.equal(logs.some((line) => /\[mold\] no site/.test(line)), false, `the real lake must not log no-site: ${logs.join(" | ")}`);

  const rest = await drive(env, { maxCalls: 800 });
  const calls = [first, ...rest.calls];
  assert.ok(rest.last.lit, `the real cast must light the frame: ${JSON.stringify(rest.last)}`);
  assert.equal(calls.some((call) => call.declined), false, "no no-site declines on the real terrain");
  assert.equal(rest.last.pit, 10, "10 lava sources were scooped from the real lake");
  assert.equal(rest.last.wet, 10, "10 water caps were placed");
  assert.equal(rest.last.scooped.length, 10, "the scoop log has 10 real source cells");
  const finalMold = rest.last.mold;
  assert.ok(finalMold, "the final call exposes the mold geometry");
  verifyFullFrame(env, finalMold);

  const lavaPours = env.events.activate.filter((event) => event.item === "lava_bucket");
  const waterPours = env.events.activate.filter((event) => event.item === "water_bucket");
  const emptyScoops = env.events.activate.filter((event) => event.item === "bucket");
  assert.equal(lavaPours.length, 10, "10 lava bucket clicks");
  assert.equal(waterPours.length, 10, "10 water bucket clicks");
  assert.equal(emptyScoops.length, 20, "10 lava scoops + 10 water-cap scoops");
  assert.equal(env.events.activate.filter((event) => event.item === "flint_and_steel").length, 1, "one ignition click");
  assert.equal(env.events.ironUses, 0, "the iron pickaxe was never worn");
  for (const dig of env.events.dig) {
    assert.notEqual(dig.held, "iron_pickaxe", `iron pickaxe dug ${dig.x},${dig.y},${dig.z}`);
  }
  assert.ok(
    env.events.dig.some((dig) => /^(grass_block|dirt|stone)$/.test(dig.name) && dig.held === "stone_pickaxe"),
    `Phase A must clear real terrain with the stone pickaxe: ${JSON.stringify(env.events.dig)}`
  );

  const sourceKeys = new Set(pool.sources.map((source) => `${source.x},${source.y},${source.z}`));
  for (const place of env.events.place) {
    assert.ok(!sourceKeys.has(`${place.x},${place.y},${place.z}`), `a block was placed into source ${place.x},${place.y},${place.z}`);
  }
  const scoopedKeys = new Set(rest.last.scooped);
  for (const source of pool.sources) {
    const key = `${source.x},${source.y},${source.z}`;
    const block = env.bot.blockAt(new Vec3(source.x, source.y, source.z));
    if (scoopedKeys.has(key)) assert.notEqual(block?.name, "lava", `scooped source ${key} must be gone`);
    else assert.equal(block?.name, "lava", `untouched source ${key} must remain lava`);
  }
  assert.equal(env.bot.health, 20, "no damage or death on the real terrain");
  assert.equal(typeof ctx.castPortalLavaMold, "undefined", "progression.js:castPortalLavaMold is never used");
});

test("m2m2 water-locked lake: three failed searches ban the portal pool, no blind retry loop", async () => {
  const harness = makeHarness({ position: [0, 64, 60], inventory: KIT_18G, groundY: 63, min: -48, max: 80 });
  const sources = [];
  for (let x = -9; x <= 13; x += 1) {
    for (let z = 11; z <= 33; z += 1) setBlock(harness.world, x, 63, z, WATER);
  }
  for (let x = 0; x < 5; x += 1) {
    for (let z = 20; z < 25; z += 1) {
      setBlock(harness.world, x, 63, z, LAVA);
      sources.push({ x, y: 63, z });
    }
  }
  const pool = { key: "0,3", pos: { x: 2, y: 63, z: 22 }, count: sources.length, sources };
  const state = {};
  harness.bot.state = state;
  const logs = [];
  const ctx = {
    state,
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName },
    log: (line) => logs.push(line),
    executeAction: harness.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
  const results = [];
  for (let i = 0; i < 3; i += 1) {
    ctx.gotoBudget = { count: 0, max: 2 };
    results.push(await executeLavaMoldStep(harness.bot, ctx, runOptions(pool)));
  }
  assert.equal(results[0].banned, undefined, `first search must be a plain decline: ${results[0].message}`);
  assert.equal(results[1].banned, undefined, `second search must still decline: ${results[1].message}`);
  assert.equal(results[2].banned, true, `the third failed search must ban the lake: ${results[2].message}`);
  assert.equal(results[2].declined, true);
  // _portalPoolBans is the map lavaPoolNear/tryLavaCast filter, so the portal
  // skips this lake and seekLavaStep owns the next beat.
  assert.ok(Number(state._portalPoolBans?.["0,3"]) > Date.now(), "the lake is banned in the portal pool map");
  assert.equal(state._lavaMold, undefined, "no mold may be created on a water-locked lake");
  assert.equal(harness.events.goto.length, 0, "no dry approach target exists, so no goto is spent");
  assert.equal(state._lavaMoldLastNoSite.fails, 3, "exactly three failed searches");
  assert.ok(logs.filter((line) => /\[mold\] no site/.test(line)).length >= 3, `each failed search is diagnosed: ${logs.join(" | ")}`);
  assert.match(results[2].message, /banned after 3 searches/);

  ctx.gotoBudget = { count: 0, max: 2 };
  const fourth = await executeLavaMoldStep(harness.bot, ctx, runOptions(pool));
  assert.equal(fourth.banned, true, "a banned lake is not searched again");
  assert.match(fourth.message, /is banned — scouting another shore/);
  assert.equal(state._lavaMoldLastNoSite.fails, 3, "the banned lake is never retried");
});

// ---------------------------------------------------------------------------
// m2m3: the honest runtime shape. goal-planner.js:baseCtx carries NO
// executeAction (or goto) key, so portal.js itself must hand lava-mold.js the
// live helper (actions.js:executeAction through runAction). The test drives the
// real portal stage with that exact ctx from the #18K end point (114,67,172)
// on the split3 checkpoint chunks and lets the real goto land the body.
// ---------------------------------------------------------------------------
const START_18K = { x: 114.5, y: 67, z: 172.5 };
const KIT_18K = {
  water_bucket: 1,
  bucket: 1,
  flint_and_steel: 1,
  cobblestone: 256,
  stone_pickaxe: 1,
  iron_pickaxe: 1,
  stone_axe: 1,
  oak_log: 5,
};

function runtimeFluidCells(world) {
  const lava = [];
  const water = [];
  const raw = world.getColumns?.() || [];
  const columns = Array.isArray(raw)
    ? raw.map((entry) => ({ cx: Number(entry.chunkX), cz: Number(entry.chunkZ), column: entry.column }))
    : Object.entries(raw).map(([key, column]) => {
      const [cx, cz] = String(key).split(",").map(Number);
      return { cx, cz, column };
    });
  const lavaState = registry.blocksByName.lava.defaultState;
  const waterState = registry.blocksByName.water.defaultState;
  for (const { cx, cz, column } of columns) {
    if (!column?.sections) continue;
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
    for (const [sy, section] of column.sections.entries()) {
      if (!section || typeof section.get !== "function") continue;
      const baseY = -64 + sy * 16;
      if (baseY < 30 || baseY > 96) continue;
      const palette = Array.isArray(section.palette) ? section.palette : [];
      if (!palette.includes(lavaState) && !palette.includes(waterState)) continue;
      for (let ly = 0; ly < 16; ly += 1) {
        for (let lz = 0; lz < 16; lz += 1) {
          for (let lx = 0; lx < 16; lx += 1) {
            const state = section.get({ x: lx, y: ly, z: lz });
            if (state !== lavaState && state !== waterState) continue;
            const cell = { x: cx * 16 + lx, y: baseY + ly, z: cz * 16 + lz };
            if (state === lavaState) lava.push(cell);
            else water.push(cell);
          }
        }
      }
    }
  }
  return { lava, water };
}

function itemStack(name, count) {
  return { name, count, type: registry.itemsByName[name]?.id ?? 0, metadata: 0, nbt: null, slot: -1, durabilityUsed: 0 };
}

function makeRuntimeHarness(world) {
  const counts = new Map(Object.entries(KIT_18K));
  const fluids = runtimeFluidCells(world);
  const events = { goto: [], place: [], dig: [], activate: [], ironUses: 0 };
  const bot = new EventEmitter();
  bot.username = "m2m3";
  bot.entity = {
    id: 0,
    position: new Vec3(START_18K.x, START_18K.y, START_18K.z),
    velocity: new Vec3(0, 0, 0),
    effects: {},
    isValid: true,
    eyeHeight: 1.62,
    height: 1.8,
  };
  bot.entities = {};
  bot.players = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.registry = registry;
  bot.world = world;
  bot.health = 20;
  bot.food = 20;
  bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.held = null;
  bot.lookDir = new Vec3(0, 0, 1);
  bot.inventory = {
    slots: [],
    items() {
      return [...counts.entries()].filter(([, n]) => n > 0).map(([name]) => itemStack(name, counts.get(name)));
    },
    count(name) {
      return counts.get(name) || 0;
    },
    remove(name, n) {
      const have = counts.get(name) || 0;
      const take = Math.min(have, n);
      counts.set(name, have - take);
      return take;
    },
  };
  Object.defineProperty(bot, "heldItem", {
    get() {
      return bot.held && (counts.get(bot.held) || 0) > 0 ? itemStack(bot.held, counts.get(bot.held)) : null;
    },
  });
  bot.blockAt = (pos) => world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
  bot.equip = async (item) => {
    if ((counts.get(item.name) || 0) <= 0) throw new Error(`missing ${item.name}`);
    bot.held = item.name;
  };
  const eye = () => new Vec3(bot.entity.position.x, bot.entity.position.y + 1.62, bot.entity.position.z);
  bot.lookAt = async (point) => {
    const from = eye();
    const dir = new Vec3(Number(point.x) - from.x, Number(point.y) - from.y, Number(point.z) - from.z);
    if (dir.norm() < 1e-6) return;
    bot.lookDir = dir.normalize();
  };
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const out = [];
    for (const cell of [...fluids.lava, ...fluids.water]) {
      const pos = new Vec3(cell.x, cell.y, cell.z);
      if (pos.distanceTo(me) > maxDistance) continue;
      const block = bot.blockAt(pos);
      if (!block) continue;
      if (opts.matching && !opts.matching(block)) continue;
      out.push(pos);
      if (out.length >= (opts.count || 64)) break;
    }
    return out;
  };
  bot.findBlock = (opts = {}) => bot.findBlocks({ ...opts, count: 1 })[0] || null;
  bot.placeBlock = async (ref, faceVec) => {
    const target = ref.position.plus(faceVec).floored();
    const existing = bot.blockAt(target);
    if (existing && !/^(air|cave_air|void_air|short_grass|tall_grass|fern)$/.test(existing.name)) {
      throw new Error(`placement target occupied by ${existing.name}`);
    }
    if (eye().distanceTo(new Vec3(target.x + 0.5, target.y + 0.5, target.z + 0.5)) > 5) throw new Error("placement out of reach");
    const held = bot.held;
    world.setBlockStateId(target, registry.blocksByName[held].defaultState);
    counts.set(held, (counts.get(held) || 0) - 1);
    if (counts.get(held) <= 0) bot.held = null;
    events.place.push({ x: target.x, y: target.y, z: target.z, item: held });
  };
  bot.dig = async (block) => {
    if (bot.held === "iron_pickaxe") events.ironUses += 1;
    events.dig.push({ x: block.position.x, y: block.position.y, z: block.position.z, name: block.name, held: bot.held });
    world.setBlockStateId(block.position, 0);
  };
  const raycastSource = (from, dir, range) => {
    const iter = new RaycastIterator(from, dir, range);
    let pos = from;
    while (pos) {
      const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
      const block = world.getBlock(cell);
      if (block) {
        const level = Number(block.getProperties?.().level ?? block.stateProperties?.level ?? 0);
        if ((block.name === "lava" || block.name === "water") && level === 0) return block;
        if (block.boundingBox === "block" && block.name !== "nether_portal") return null;
      }
      pos = iter.next();
    }
    return null;
  };
  bot.activateItem = async () => {
    const held = bot.held;
    if (!held) return;
    const from = eye();
    const dir = bot.lookDir;
    events.activate.push({ item: held });
    if (held === "bucket") {
      const source = raycastSource(from, dir, 4.5);
      if (!source) return;
      world.setBlockStateId(source.position, 0);
      counts.set("bucket", (counts.get("bucket") || 0) - 1);
      const next = source.name === "lava" ? "lava_bucket" : "water_bucket";
      counts.set(next, (counts.get(next) || 0) + 1);
      bot.held = next;
      return;
    }
    if (held === "lava_bucket" || held === "water_bucket") {
      const hit = world.raycast(from, dir, 4.5);
      if (!hit) return;
      const normal = faceVector(hit.face);
      const cell = hit.position.plus(normal).floored();
      const existing = bot.blockAt(cell);
      if (existing && !/^(air|cave_air|void_air|short_grass|tall_grass|fern)$/.test(existing.name)) return;
      world.setBlockStateId(cell, registry.blocksByName[held === "lava_bucket" ? "lava" : "water"].defaultState);
      counts.set(held, (counts.get(held) || 0) - 1);
      counts.set("bucket", (counts.get("bucket") || 0) + 1);
      bot.held = "bucket";
      if (held === "water_bucket") {
        for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
          const neighbour = bot.blockAt({ x: cell.x + dx, y: cell.y + dy, z: cell.z + dz });
          if (neighbour?.name === "lava") {
            world.setBlockStateId(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz), OBSIDIAN);
          }
        }
      }
      return;
    }
    if (held === "flint_and_steel") {
      const hit = world.raycast(from, dir, 4.5);
      if (!hit || hit.name !== "obsidian" || hit.face !== 1) return;
      const mold = bot.state?._lavaMold;
      if (!mold) return;
      const target = hit.position.plus(new Vec3(0, 1, 0));
      const axisX = mold.axis !== "z";
      const u = axisX ? Math.floor(target.x) - mold.ox : Math.floor(target.z) - mold.oz;
      const v = Math.floor(target.y) - mold.oy;
      if (!(v === 1 && (u === 1 || u === 2))) return;
      const stateId = portalState(mold.axis);
      for (const [cu, cv] of MOLD_INTERIOR_UV) {
        const cell = axisX
          ? new Vec3(mold.ox + cu, mold.oy + cv, mold.oz)
          : new Vec3(mold.ox, mold.oy + cv, mold.oz + cu);
        world.setBlockStateId(cell, stateId);
      }
    }
  };
  // mineflayer-pathfinder GoalNear floors the target and ends the walk in the
  // goal node, so the body settles at that cell's center. The fake lands the
  // entity exactly there and reports goal_reached, which is what actions.js
  // awaits on the live server.
  bot.pathfinder = {
    goal: null,
    movements: { _ours: true, canDig: true, scafoldingBlocks: [] },
    setGoal(goal) {
      this.goal = goal;
      if (!goal) return;
      events.goto.push({ x: goal.x, y: goal.y, z: goal.z });
      setImmediate(() => {
        bot.entity.position.set(goal.x + 0.5, goal.y, goal.z + 0.5);
        bot.emit("goal_reached", goal);
      });
    },
    goto() {
      return Promise.resolve();
    },
    stop() {
      this.goal = null;
    },
    isBuilding() {
      return false;
    },
  };
  bot.recipesFor = () => [];
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  return { bot, world, counts, events, fluids };
}

test("m2m3 live runtime ctx: portal.js drives the mold with the actions.js goto from #18K to 10/10 + 6/6", async () => {
  // A fresh world per test: the #18G tests above mutate the shared copy.
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  // The #18K stance is real dry surface with open sky; a missing light layer
  // would hand the beat to the surface ascent.
  assert.equal(["air", "short_grass", "grass"].includes(bot.blockAt(new Vec3(114, 68, 172))?.name ?? "air"), true);
  assert.equal([15, 16].includes(Number(bot.blockAt(new Vec3(114, 69, 172))?.skyLight)), true, "the start column has real sky");

  const stage = createOverworldPortalStage();
  const state = {};
  bot.state = state;
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const mcData = { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName, itemsByName: registry.itemsByName };
  let lastMold = null;
  let sawMoldV2 = false;
  let sawMoldSite = false;
  let noGotoAction = 0;
  let idleBeats = 0;
  let maxBeatGotos = 0;
  let lit = false;
  let beats = 0;
  try {
    for (beats = 0; beats < 120; beats += 1) {
      const token = control.acquire("planner:overworld.portal");
      env.events.goto.length = 0;
      let result;
      try {
        // Exactly goal-planner.js:baseCtx plus the module/token/estimate the
        // planner adds before stage.step. No executeAction, no castPortalLavaMold.
        const ctx = {
          planner: { id: "goal-planner" },
          bot,
          control,
          fireTracker: tracker,
          legacyAdapter: null,
          combat: undefined,
          mcData,
          state,
          log: (line) => logs.push(line),
          phase: "diamond",
          snapshot: collectSnapshot(bot, state, { fireTracker: tracker }),
          refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
          now: Date.now(),
          token,
          module: stage,
          estimate: { deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" },
        };
        assert.equal("executeAction" in ctx, false, "the live planner ctx has no executeAction key");
        assert.equal("goto" in ctx, false, "the live planner ctx has no goto helper");
        assert.equal("castPortalLavaMold" in ctx, false, "no progression.js cast hook is passed");
        result = await stage.step(bot, ctx);
      } finally {
        control.release(token);
      }
      assert.ok(result && typeof result === "object", `stage step ${beats} returned nothing`);
      if (state._lavaMold) {
        lastMold = {
          ox: state._lavaMold.ox, oy: state._lavaMold.oy, oz: state._lavaMold.oz,
          axis: state._lavaMold.axis, front: state._lavaMold.front,
          i: state._lavaMold.i, wet: state._lavaMold.wet, pit: state._lavaMold.pit,
          scooped: [...(state._lavaMold.scooped || [])],
          built: state._lavaMold.built, dug: state._lavaMold.dug,
        };
        sawMoldV2 = sawMoldV2 || state._lavaMold.v === 2;
      }
      const message = String(result?.message || "");
      sawMoldSite = sawMoldSite || /lava mold: site \d+,\d+,\d+/.test(message);
      if (/no goto action/.test(message)) noGotoAction += 1;
      if (result?.reason === "cast-lava-portal-idle") idleBeats += 1;
      maxBeatGotos = Math.max(maxBeatGotos, env.events.goto.length);
      if (lastMold && moldPortalInsideFrame(bot, lastMold)) {
        lit = true;
        break;
      }
    }
  } finally {
    tracker.detach();
  }

  // Check the contract failures first: a reverted goto wiring must fail here
  // with the exact live evidence, not only on the missing portal.
  assert.equal(noGotoAction, 0, `no beat may report "no goto action" (saw ${noGotoAction})`);
  assert.equal(idleBeats, 0, `no cast beat may be reported as cast-lava-portal-idle (saw ${idleBeats})`);
  assert.equal(lit, true, `the runtime cast must light 6/6 inside its own frame in ${beats + 1} beats`);
  assert.equal(logs.some((line) => /\[mold\] idle/.test(line)), false, `no idle diagnostics: ${logs.join(" | ")}`);
  assert.equal(sawMoldV2, true, "lava-mold.js:executeLavaMoldStep owns the cast");
  assert.equal(sawMoldSite, true, "the engine selected its own site from the real lake");
  assert.equal(maxBeatGotos <= 2, true, `gotoBudget stays <=2 per stage step, saw ${maxBeatGotos}`);

  assert.ok(lastMold, "the final mold geometry is known");
  assert.equal(Number(lastMold.wet), 10, "10 water caps");
  assert.equal(Number(lastMold.pit), 10, "10 real lava scoops");
  assert.equal(lastMold.scooped.length, 10, "10 distinct source cells");
  verifyFullFrame({ world, bot, events: env.events }, lastMold);

  // The site must belong to the real #18K lake, not to a hardcoded pad.
  const frameCenter = lastMold.axis === "x"
    ? { x: lastMold.ox + 1.5, z: lastMold.oz + 0.5 }
    : { x: lastMold.ox + 0.5, z: lastMold.oz + 1.5 };
  assert.ok(
    Math.hypot(frameCenter.x - 107, frameCenter.z - 188) <= MOLD_SITE_MAX_DIST,
    `the frame stands by the real lake: ${JSON.stringify(frameCenter)}`
  );

  assert.equal(bot.health, 20, "no damage or death during the cast");
  assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
  assert.equal(env.events.activate.filter((event) => event.item === "flint_and_steel").length, 1, "one ignition click");
  assert.equal(
    env.events.dig.some((dig) => dig.held === "stone_pickaxe" && /^(grass_block|dirt|short_grass|stone)$/.test(dig.name)),
    true,
    `Phase A clears the real terrain with the stone pickaxe: ${JSON.stringify(env.events.dig.slice(0, 8))}`
  );
});

// ---------------------------------------------------------------------------
// m2m4: clear-run.js -> goal-planner.js:baseCtx -> portal.js -> lava-mold.js.
// The live planner ctx carries no executeAction / goto / castPortalLavaMold
// key. lava-mold.js must walk with its own live primitive
// (actions.js:executeAction -> pathfinder GoalNear), so both the direct engine
// and the real portal stage cast from the #18L position (110,69,174).
// Re-adding the "ctx.executeAction is required" contract must fail here.
// ---------------------------------------------------------------------------
const CLEAR_RUN_MC_DATA = {
  version: { minecraftVersion: "1.21.1" },
  blocksByName: registry.blocksByName,
  itemsByName: registry.itemsByName,
};
// Exactly the keys goal-planner.js:baseCtx hands to a module step (plus the
// token/module/estimate it adds). clear-run.js itself passes none of these
// adapters, so a stage must never require them.
const CLEAR_RUN_CTX_KEYS = [
  "bot", "combat", "control", "fireTracker", "legacyAdapter", "log", "mcData",
  "now", "phase", "planner", "refreshSnapshot", "snapshot", "state",
];

function clearRunCtx(bot, state, { control, fireTracker } = {}) {
  const ctx = {
    planner: { id: "goal-planner" },
    bot,
    control,
    fireTracker,
    legacyAdapter: null,
    combat: undefined,
    mcData: CLEAR_RUN_MC_DATA,
    state,
    log: () => {},
    phase: "diamond",
    snapshot: collectSnapshot(bot, state, { fireTracker }),
    refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker }),
    now: Date.now(),
  };
  assert.deepEqual(Object.keys(ctx).sort(), CLEAR_RUN_CTX_KEYS, "the ctx mirrors goal-planner.js:baseCtx exactly");
  assert.equal("executeAction" in ctx, false, "the live planner ctx has no executeAction key");
  assert.equal("goto" in ctx, false, "the live planner ctx has no goto helper");
  assert.equal("castPortalLavaMold" in ctx, false, "no progression.js cast hook is passed");
  return ctx;
}

// #18L final position from the live log: dry shore 14m from the 107,61,188 lake.
function placeAt18L(bot) {
  bot.entity.position.set(110, 69, 174);
  return bot.entity.position;
}

test("m2m4 real clear-run ctx (no executeAction): lava-mold binds its own live goto to 10/10 + 6/6 via the direct engine and portal.js", async () => {
  // ---- Phase 1: the lava-mold boundary itself, with the plain planner ctx ----
  const world1 = await buildCheckpointWorld({ light: true });
  const env1 = makeRuntimeHarness(world1);
  const { bot: bot1 } = env1;
  const state1 = {};
  bot1.state = state1;
  placeAt18L(bot1);
  const control1 = new MotionControl({ generation: 1 });
  const tracker1 = new FireResistanceTracker().attach(bot1);
  const directCtx = clearRunCtx(bot1, state1, { control: control1, fireTracker: tracker1 });

  const pools1 = findAccessibleLavaPools(bot1, { maxDistance: 48, minSources: 10 });
  assert.ok(pools1.length >= 1, "the checkpoint must hold the accessible #18L lava lake");
  const pool1 = pools1.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools1[0];
  assert.ok(Math.hypot(Number(pool1.pos.x) - 107, Number(pool1.pos.z) - 188) <= 8, `#18L lake near 107,188: ${JSON.stringify(pool1.pos)}`);

  let final1 = null;
  let noGoto1 = 0;
  let idle1 = 0;
  const logs1 = [];
  try {
    for (let beat = 0; beat < 800; beat += 1) {
      env1.events.goto.length = 0;
      // portal.js:step hands its own two-goto budget into the cast; the planner
      // ctx has none, so the budget is a stage input, never a ctx requirement.
      directCtx.gotoBudget = { count: 0, max: 2 };
      directCtx.log = (line) => logs1.push(line);
      const call = await executeLavaMoldStep(bot1, directCtx, runOptions(pool1));
      assert.notEqual(call?.ok, false, `direct engine failed at beat ${beat}: ${call?.message}`);
      const message = String(call?.message || "");
      if (/no goto action|ctx\.executeAction is missing/.test(message)) noGoto1 += 1;
      if (call?.reason === "cast-lava-portal-idle") idle1 += 1;
      assert.ok(directCtx.gotoBudget.count <= 2, `direct beat spent ${directCtx.gotoBudget.count} gotos`);
      assert.ok(env1.events.goto.length <= 2, `direct beat issued ${env1.events.goto.length} gotos`);
      if (call?.lit) {
        final1 = { mold: call.mold, wet: call.wet, pit: call.pit, scooped: call.scooped };
        break;
      }
    }
  } finally {
    tracker1.detach();
  }
  assert.equal(noGoto1, 0, `no beat may report "no goto action" (saw ${noGoto1})`);
  assert.equal(idle1, 0, `no cast beat may be reported as cast-lava-portal-idle (saw ${idle1})`);
  assert.equal(logs1.some((line) => /\[mold\] idle/.test(line)), false, `no idle diagnostics: ${logs1.join(" | ")}`);
  assert.ok(final1?.mold, "the direct engine must light its frame with the plain planner ctx");
  assert.equal(Number(final1.wet), 10, "10 water caps");
  assert.equal(Number(final1.pit), 10, "10 real lava scoops");
  assert.equal(final1.scooped.length, 10, "10 distinct source cells");
  verifyFullFrame({ world: world1, bot: bot1, events: env1.events }, final1.mold);
  assert.equal(bot1.health, 20, "no damage or death on the direct cast");
  assert.equal(env1.events.ironUses, 0, "the iron pickaxe was never used");
  const iron1 = bot1.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron1?.durabilityUsed), 0, "iron_pickaxe wear is 0");

  // ---- Phase 2: the same live ctx through the real portal stage ----
  const world2 = await buildCheckpointWorld({ light: true });
  const env2 = makeRuntimeHarness(world2);
  const { bot: bot2 } = env2;
  const state2 = {};
  bot2.state = state2;
  placeAt18L(bot2);
  const stage = createOverworldPortalStage();
  const control2 = new MotionControl({ generation: 1 });
  const tracker2 = new FireResistanceTracker().attach(bot2);
  let final2 = null;
  let lastMold2 = null;
  let noGoto2 = 0;
  let idle2 = 0;
  const idle2Details = [];
  const logs2 = [];
  try {
    for (let beat = 0; beat < 120; beat += 1) {
      const token = control2.acquire("planner:overworld.portal");
      env2.events.goto.length = 0;
      try {
        const ctx = {
          ...clearRunCtx(bot2, state2, { control: control2, fireTracker: tracker2 }),
          log: (line) => logs2.push(line),
          token,
          module: stage,
          estimate: { deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" },
        };
        assert.equal("executeAction" in ctx, false, "the live planner ctx has no executeAction key");
        const result = await stage.step(bot2, ctx);
        const message = String(result?.message || "");
        if (/no goto action|ctx\.executeAction is missing/.test(message)) noGoto2 += 1;
        if (result?.reason === "cast-lava-portal-idle") {
          idle2 += 1;
          idle2Details.push({
            beat,
            message,
            pos: [Math.floor(bot2.entity.position.x), Math.floor(bot2.entity.position.y), Math.floor(bot2.entity.position.z)],
            i: state2._lavaMold?.i,
            sub: state2._lavaMold?.sub,
            wet: state2._lavaMold?.wet,
            pit: state2._lavaMold?.pit,
            gotos: env2.events.goto.length,
          });
        }
        assert.ok(env2.events.goto.length <= 2, `portal beat issued ${env2.events.goto.length} gotos`);
        if (state2._lavaMold) {
          lastMold2 = {
            ox: state2._lavaMold.ox, oy: state2._lavaMold.oy, oz: state2._lavaMold.oz,
            axis: state2._lavaMold.axis, front: state2._lavaMold.front,
            wet: state2._lavaMold.wet, pit: state2._lavaMold.pit, scooped: [...(state2._lavaMold.scooped || [])],
          };
        }
        if (lastMold2 && moldPortalInsideFrame(bot2, lastMold2)) {
          final2 = { mold: lastMold2, wet: lastMold2.wet, pit: lastMold2.pit, scooped: lastMold2.scooped };
          break;
        }
      } finally {
        control2.release(token);
      }
    }
  } finally {
    tracker2.detach();
  }
  assert.equal(noGoto2, 0, `portal path may not report "no goto action" (saw ${noGoto2})`);
  assert.equal(idle2, 0, `portal path may not report cast-lava-portal-idle (saw ${idle2}): ${JSON.stringify(idle2Details)} | ${logs2.join(" | ")}`);
  assert.equal(logs2.some((line) => /\[mold\] idle/.test(line)), false, `no idle diagnostics through portal.js: ${logs2.join(" | ")}`);
  assert.ok(final2?.mold, "portal.js must cast end to end with the plain planner ctx");
  assert.equal(Number(final2.wet), 10, "10 water caps through portal.js");
  assert.equal(Number(final2.pit), 10, "10 real lava scoops through portal.js");
  verifyFullFrame({ world: world2, bot: bot2, events: env2.events }, final2.mold);
  assert.equal(bot2.health, 20, "no damage or death through portal.js");
  assert.equal(env2.events.ironUses, 0, "the iron pickaxe was never used through portal.js");
});

test("m2m5 hand-swap guard: iron_sword in hand at Phase B and mid-stair swap re-equips cobblestone, 0 bad placements, 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  env.counts.set("iron_sword", 1);
  const state = {};
  bot.state = state;
  placeAt18L(bot);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
  assert.ok(pool, "the checkpoint must hold the accessible #18G lava lake");
  const allowed = new Set(MOLD_SCAFFOLD_BLOCKS);
  const badPlacements = [];
  let phaseBArmed = false;
  let forcedSwap = false;
  let maxGotos = 0;
  let maxBudget = 0;
  let finalMold = null;
  const origPlace = bot.placeBlock;
  bot.placeBlock = async (ref, faceVec) => {
    if (!allowed.has(bot.held)) badPlacements.push(bot.held || "empty");
    return origPlace(ref, faceVec);
  };
  const origEquip = bot.equip;
  bot.equip = async (item) => {
    await origEquip(item);
    if (!forcedSwap && state._lavaMold?.i === 1 && item?.name === "cobblestone") {
      forcedSwap = true;
      bot.held = "iron_sword";
    }
  };
  try {
    for (let beat = 0; beat < 800; beat += 1) {
      if (!phaseBArmed && state._lavaMold?.i === 1) {
        phaseBArmed = true;
        bot.held = "iron_sword";
      }
      ctx.gotoBudget = { count: 0, max: 2 };
      env.events.goto.length = 0;
      const call = await executeLavaMoldStep(bot, ctx, runOptions(pool));
      assert.notEqual(call?.ok, false, `beat ${beat} failed: ${call?.message}`);
      maxGotos = Math.max(maxGotos, env.events.goto.length);
      maxBudget = Math.max(maxBudget, ctx.gotoBudget.count);
      assert.ok(ctx.gotoBudget.count <= 2, `beat ${beat} spent ${ctx.gotoBudget.count} gotos`);
      if (call?.lit) {
        finalMold = call.mold;
        break;
      }
    }
  } finally {
    tracker.detach();
  }
  assert.equal(phaseBArmed, true, "the run reached Phase B with iron_sword in hand");
  assert.equal(forcedSwap, true, "the one-time mid-stair hand swap fired");
  assert.equal(badPlacements.length, 0, `placeBlock was attempted with a non-scaffold item: ${JSON.stringify(badPlacements)}`);
  assert.ok(maxGotos <= 2 && maxBudget <= 2, `goto budget stayed <=2 per beat (events=${maxGotos}, budget=${maxBudget})`);
  assert.ok(finalMold, "the guard must not prevent the cast from finishing");
  assert.equal(Number(finalMold.wet), 10, "10 water caps");
  assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
  verifyFullFrame({ world, bot, events: env.events }, finalMold);
  assert.equal(bot.health, 20, "no damage or death");
  assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
});

test("m2m5 damage interruption at Phase B keeps the graded site and resumes on the same ox,oy,oz to 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  placeAt18L(bot);
  const stage = createOverworldPortalStage();
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  let siteAfterGrade = null;
  let hurtInjected = false;
  let hurtSeen = false;
  let selectionAfterHurt = 0;
  let lastMold = null;
  let lit = false;
  const origPlace = bot.placeBlock;
  bot.placeBlock = async (ref, faceVec) => {
    if (!hurtInjected && state._lavaMold?.i === 1) {
      hurtInjected = true;
      bot.health = Math.max(1, Number(bot.health) - 1);
      await new Promise((resolve) => setTimeout(resolve, 320));
      throw new Error("lava mold interrupted by damage (test)");
    }
    return origPlace(ref, faceVec);
  };
  try {
    for (let beat = 0; beat < 160; beat += 1) {
      const token = control.acquire("planner:overworld.portal");
      env.events.goto.length = 0;
      let result;
      try {
        const ctx = {
          planner: { id: "goal-planner" },
          bot,
          control,
          fireTracker: tracker,
          legacyAdapter: null,
          combat: undefined,
          mcData: CLEAR_RUN_MC_DATA,
          state,
          log: (line) => {
            logs.push(line);
            if (hurtSeen && /lava mold: site \d+,\d+,\d+/.test(line)) selectionAfterHurt += 1;
          },
          phase: "diamond",
          snapshot: collectSnapshot(bot, state, { fireTracker: tracker }),
          refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
          now: Date.now(),
          token,
          module: stage,
          estimate: { deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" },
        };
        result = await stage.step(bot, ctx);
      } finally {
        control.release(token);
      }
      const message = String(result?.message || "");
      if (state._lavaMold) {
        lastMold = {
          ox: state._lavaMold.ox, oy: state._lavaMold.oy, oz: state._lavaMold.oz,
          axis: state._lavaMold.axis, front: state._lavaMold.front,
          i: state._lavaMold.i, grade: state._lavaMold.grade,
          wet: state._lavaMold.wet, pit: state._lavaMold.pit,
        };
        if (!siteAfterGrade && state._lavaMold.i === 1 && state._lavaMold.grade) {
          siteAfterGrade = {
            ox: lastMold.ox, oy: lastMold.oy, oz: lastMold.oz,
            axis: lastMold.axis, front: lastMold.front,
          };
        }
        if (hurtSeen && siteAfterGrade) {
          assert.deepEqual(
            { ox: lastMold.ox, oy: lastMold.oy, oz: lastMold.oz, axis: lastMold.axis, front: lastMold.front },
            siteAfterGrade,
            `the resumed mold changed site after damage: ${JSON.stringify(lastMold)}`
          );
        }
      }
      if (!hurtSeen && result?.reason === "cast-lava-portal-hurt") {
        hurtSeen = true;
        assert.match(message, /interrupted by damage/, `damage interruption message: ${message}`);
        assert.ok(siteAfterGrade, "Phase A was completed before the damage interruption");
        assert.ok(state._lavaMold, "the graded site must survive the damage interruption");
        assert.deepEqual(
          {
            ox: state._lavaMold.ox, oy: state._lavaMold.oy, oz: state._lavaMold.oz,
            axis: state._lavaMold.axis, front: state._lavaMold.front,
          },
          siteAfterGrade,
          "the mold keeps the same graded site coordinates/axis after hurt"
        );
        assert.equal(state._moldSiteBans?.[`${siteAfterGrade.ox},${siteAfterGrade.oy},${siteAfterGrade.oz}`], undefined, "the interruption did not ban the site");
        bot.health = 20;
        state._lavaMoldPausedUntil = 0;
      } else if (hurtSeen && /lava mold: site \d+,\d+,\d+/.test(message)) {
        selectionAfterHurt += 1;
      }
      if (siteAfterGrade && moldPortalInsideFrame(bot, siteAfterGrade)) {
        lit = true;
        break;
      }
    }
  } finally {
    tracker.detach();
  }
  assert.equal(hurtInjected, true, "damage interruption fired at the start of Phase B");
  assert.equal(hurtSeen, true, "portal.js reported the damage interruption");
  assert.equal(selectionAfterHurt, 0, "no new site was selected after the interruption");
  assert.equal(lit, true, "the cast resumed on the preserved site and lit the portal");
  assert.ok(siteAfterGrade && lastMold, "the preserved geometry is known");
  assert.deepEqual(
    { ox: lastMold.ox, oy: lastMold.oy, oz: lastMold.oz, axis: lastMold.axis, front: lastMold.front },
    siteAfterGrade,
    "the final frame sits on the same graded site"
  );
  assert.equal(ringObsidian(env.world, siteAfterGrade), 10, "10/10 ring obsidian");
  verifyFullFrame({ world, bot, events: env.events }, siteAfterGrade);
  assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
});

// ---------------------------------------------------------------------------
// m2m6: run #18Q evidence — 34 equip-guard lines (held=iron_sword,
// expected=undefined) and 29 pathfinder timeouts. The first test reproduces
// the iron_sword hand race with cobblestone in the backpack and a real hotbar
// slot path for the tools/buckets; the second reproduces the stuck shore cell
// and the local stair hop timeout.
// ---------------------------------------------------------------------------

test("m2m6 equip-guard: iron_sword swaps via equip/hotbar never reach placeBlock, 0 expected=undefined, 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  env.counts.set("iron_sword", 1);
  const hotbarNames = new Set(["water_bucket", "bucket", "flint_and_steel", "stone_pickaxe", "iron_pickaxe", "stone_axe", "iron_sword", "log"]);
  let hotbarSelects = 0;
  let equipCalls = 0;
  bot.inventory.items = () => {
    let hot = 0;
    let back = 9;
    const stacks = [...env.counts.entries()]
      .filter(([, n]) => n > 0)
      .map(([name, n]) => {
        const slot = hotbarNames.has(name) && hot < 9 ? 36 + hot++ : back++;
        return { ...itemStack(name, n), slot };
      });
    bot.inventory.slots = stacks;
    return stacks;
  };
  bot.quickBarSlot = 8;
  bot.setQuickBarSlot = (slot) => {
    const name = bot.inventory.slots?.find((it) => it.slot === 36 + Number(slot))?.name || null;
    bot.quickBarSlot = Number(slot);
    bot.held = name;
    hotbarSelects += 1;
  };
  const state = {};
  bot.state = state;
  placeAt18L(bot);
  bot.held = "iron_sword";
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
  assert.ok(pool, "the checkpoint must hold the accessible #18G lava lake");
  const allowed = new Set(MOLD_SCAFFOLD_BLOCKS);
  const badPlacements = [];
  let markerSeen = 0;
  let midEquipSwaps = 0;
  let betweenStepSwaps = 0;
  const origPlace = bot.placeBlock;
  bot.placeBlock = async (ref, faceVec) => {
    if (!bot.held || !allowed.has(bot.held)) {
      badPlacements.push(bot.held || "empty");
      throw new Error(`non-scaffold placeBlock with ${bot.held || "empty"}`);
    }
    if (Number(state._moldPlacingUntil) > Date.now() || Number(bot._moldPlacingUntil) > Date.now()) markerSeen += 1;
    return origPlace(ref, faceVec);
  };
  const origEquip = bot.equip;
  let swapTick = 0;
  const maybeSwap = (name) => {
    if (name !== "cobblestone") return;
    swapTick += 1;
    if (swapTick % 3 === 0) {
      midEquipSwaps += 1;
      bot.held = "iron_sword";
    }
  };
  bot.equip = async (item) => {
    equipCalls += 1;
    await origEquip(item);
    maybeSwap(item?.name);
  };
  const origQuick = bot.setQuickBarSlot;
  bot.setQuickBarSlot = (slot) => {
    origQuick(slot);
    maybeSwap(bot.held);
  };
  let maxGotos = 0;
  let maxBudget = 0;
  let finalMold = null;
  let armedPhaseB = false;
  try {
    for (let beat = 0; beat < 800; beat += 1) {
      if (!armedPhaseB && state._lavaMold?.i === 1) {
        armedPhaseB = true;
        bot.held = "iron_sword";
        betweenStepSwaps += 1;
      } else if (state._lavaMold && beat % 5 === 0 && bot.held !== "iron_sword") {
        bot.held = "iron_sword";
        betweenStepSwaps += 1;
      }
      ctx.gotoBudget = { count: 0, max: 2 };
      env.events.goto.length = 0;
      const call = await executeLavaMoldStep(bot, ctx, runOptions(pool));
      assert.notEqual(call?.ok, false, `beat ${beat} failed: ${call?.message}`);
      maxGotos = Math.max(maxGotos, env.events.goto.length);
      maxBudget = Math.max(maxBudget, ctx.gotoBudget.count);
      assert.ok(ctx.gotoBudget.count <= 2, `beat ${beat} spent ${ctx.gotoBudget.count} gotos`);
      if (call?.lit) {
        finalMold = call.mold;
        break;
      }
    }
  } finally {
    tracker.detach();
  }
  assert.equal(armedPhaseB, true, "the cast reached Phase B with iron_sword in hand");
  assert.ok(betweenStepSwaps >= 2, `forced between-step swaps fired (${betweenStepSwaps})`);
  assert.ok(midEquipSwaps >= 1, `forced mid-equip swaps fired (${midEquipSwaps})`);
  assert.ok(equipCalls >= 1, "the backpack cobblestone path used bot.equip");
  assert.ok(hotbarSelects >= 1, "the hotbar bucket/lighter path used setQuickBarSlot");
  assert.equal(badPlacements.length, 0, `placeBlock was called with a non-scaffold item: ${JSON.stringify(badPlacements)}`);
  assert.ok(markerSeen >= 1, "state._moldPlacingUntil was armed during placement");
  assert.equal(logs.some((line) => /expected=undefined/.test(line)), false, `expected=undefined must never be logged: ${logs.join(" | ")}`);
  assert.ok(finalMold, "the guard must not prevent the cast from finishing");
  assert.equal(Number(finalMold.wet), 10, "10 water caps");
  assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
  verifyFullFrame({ world, bot, events: env.events }, finalMold);
  assert.equal(bot.health, 20, "no damage or death");
  assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
  assert.ok(maxGotos <= 2 && maxBudget <= 2, `goto budget stayed <=2 per beat (events=${maxGotos}, budget=${maxBudget})`);
});

// ---------------------------------------------------------------------------
// m2m7: run #18T forensics — false "water recovered", lost water_bucket after
// the first obsidian, and the back wall at 115,64,179 refused from a centre
// stance. All three tests run on the real split3 chunks (r.0.0.mca).
// ---------------------------------------------------------------------------

function aimedFluidSourceCell(bot, world) {
  const from = new Vec3(Number(bot.entity.position.x), Number(bot.entity.position.y) + 1.62, Number(bot.entity.position.z));
  const dir = bot.lookDir;
  if (!dir) return null;
  const iter = new RaycastIterator(from, dir, 4.5);
  let pos = from;
  while (pos) {
    const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const block = world.getBlock(cell);
    if (block) {
      const level = Number(block.getProperties?.().level ?? block.stateProperties?.level ?? 0);
      if ((block.name === "lava" || block.name === "water") && level === 0) {
        return { name: block.name, x: cell.x, y: cell.y, z: cell.z };
      }
      if (block.boundingBox === "block" && block.name !== "nether_portal") return null;
    }
    pos = iter.next();
  }
  return null;
}

function aimedFluidSourceName(bot, world) {
  return aimedFluidSourceCell(bot, world)?.name ?? null;
}

function footprintKeySet(mold) {
  const out = new Set();
  for (let u = 0; u <= 3; u += 1) {
    for (let v = -1; v <= 4; v += 1) {
      for (let w = -1; w <= 2; w += 1) {
        const p = moldCellAtForTest(mold, u, v, w);
        out.add(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`);
      }
    }
  }
  return out;
}

function placeNearbyWaterSource(world, bot, mold) {
  const footprint = footprintKeySet(mold);
  const isFluid = (b) => b && /^(water|lava|flowing_water|flowing_lava)$/.test(b.name);
  const free = (b) => !b || /^(air|cave_air|void_air|short_grass|tall_grass|fern)$/.test(b.name);
  const standable = (x, y, z) => {
    const floor = world.getBlock(new Vec3(x, y - 1, z));
    const foot = world.getBlock(new Vec3(x, y, z));
    const head = world.getBlock(new Vec3(x, y + 1, z));
    if (!floor || floor.boundingBox !== "block" || isFluid(floor)) return false;
    return free(foot) && free(head);
  };
  const cx = mold.axis === "x" ? mold.ox + 1.5 : mold.ox + 0.5;
  const cz = mold.axis === "x" ? mold.oz + 0.5 : mold.oz + 1.5;
  const candidates = [];
  for (let dx = -7; dx <= 7; dx += 1) {
    for (let dz = -7; dz <= 7; dz += 1) {
      for (let dy = -2; dy <= 3; dy += 1) {
        const x = Math.floor(cx) + dx;
        const y = mold.oy + dy;
        const z = Math.floor(cz) + dz;
        const key = `${x},${y},${z}`;
        if (footprint.has(key)) continue;
        if (!standable(x, y, z)) continue;
        let fluidNeighbour = false;
        for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nb = world.getBlock(new Vec3(x + ox, y, z + oz));
          if (isFluid(nb)) fluidNeighbour = true;
        }
        if (fluidNeighbour) continue;
        const stance = [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([ox, oz]) => standable(x + ox, y, z + oz));
        if (!stance) continue;
        const bx = bot.entity.position;
        const d = Math.hypot(x + 0.5 - Number(bx.x), y - Number(bx.y), z + 0.5 - Number(bx.z));
        candidates.push({ x, y, z, d });
      }
    }
  }
  candidates.sort((a, b) => a.d - b.d);
  const pick = candidates[0];
  if (!pick) return null;
  setBlock(world, pick.x, pick.y, pick.z, WATER);
  return { x: pick.x, y: pick.y, z: pick.z };
}

function moldSiteOf(mold) {
  return { ox: mold.ox, oy: mold.oy, oz: mold.oz, axis: mold.axis, front: mold.front };
}

async function driveRealChunkMold(env, ctx, pool, { maxCalls = 800, onCall = null } = {}) {
  const calls = [];
  let last = null;
  for (let beat = 0; beat < maxCalls; beat += 1) {
    ctx.gotoBudget = { count: 0, max: 2 };
    env.events.goto.length = 0;
    const call = await executeLavaMoldStep(env.bot, ctx, runOptions(pool));
    calls.push(call);
    last = call;
    assert.notEqual(call?.ok, false, `beat ${beat} failed: ${call?.message}`);
    assert.ok(ctx.gotoBudget.count <= 2, `beat ${beat} spent ${ctx.gotoBudget.count} gotos`);
    assert.ok(env.events.goto.length <= 2, `beat ${beat} issued ${env.events.goto.length} gotos`);
    if (onCall) {
      const stop = await onCall(call, beat);
      if (stop) break;
    }
    if (call?.lit) break;
  }
  return { calls, last };
}

test("m2m7 false water recovered: first water scoop silently yields no water_bucket, retry confirms inventory and finishes 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  placeAt18L(bot);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = () => {};
  const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
  assert.ok(pool, "the checkpoint must hold the accessible #18G lava lake");

  let dropped = false;
  let waterScoopClicks = 0;
  const origActivate = bot.activateItem;
  bot.activateItem = async () => {
    const aimed = bot.held === "bucket" ? aimedFluidSourceCell(bot, world) : null;
    if (aimed?.name === "water") {
      waterScoopClicks += 1;
      if (!dropped) {
        dropped = true;
        // Paper can deliver the block update (the source vanishes) before the
        // window update that would carry water_bucket. Leave the bucket empty
        // and expose an adjacent source so the honest retry has real water.
        setBlock(world, aimed.x, aimed.y, aimed.z, 0);
        const mold = state._lavaMold;
        if (mold) {
          const front = mold.axis === "z" ? { x: mold.front, z: 0 } : { x: 0, z: mold.front };
          const neighbours = [
            { x: aimed.x + front.x, y: aimed.y, z: aimed.z + front.z },
            { x: aimed.x, y: aimed.y + 1, z: aimed.z },
            { x: aimed.x, y: aimed.y, z: aimed.z - front.z },
            { x: aimed.x - front.x, y: aimed.y, z: aimed.z },
          ];
          for (const n of neighbours) {
            const b = world.getBlock(new Vec3(n.x, n.y, n.z));
            if (!b || /^(air|cave_air|void_air)$/.test(b.name)) {
              setBlock(world, n.x, n.y, n.z, WATER);
              break;
            }
          }
        }
        return;
      }
    }
    return origActivate();
  };

  let recoveredMessages = 0;
  let recoveredWithoutBucket = 0;
  let finalMold = null;
  try {
    const { last } = await driveRealChunkMold(env, ctx, pool, {
      onCall: (call) => {
        const message = String(call?.message || "");
        if (/water recovered/.test(message)) {
          recoveredMessages += 1;
          if (countOf(env.counts, "water_bucket") <= 0) recoveredWithoutBucket += 1;
        }
        if (call?.lit) finalMold = call.mold;
      },
    });
    assert.ok(last?.lit, `the cast must still light the frame: ${last?.message}`);
    assert.ok(finalMold, "final mold geometry");
    assert.equal(dropped, true, "the first water bucket click was silently dropped");
    assert.ok(waterScoopClicks >= 11, `the water scoop was retried (clicks=${waterScoopClicks})`);
    assert.equal(recoveredWithoutBucket, 0, "no 'water recovered' may be logged while water_bucket is absent");
    assert.equal(recoveredMessages, 10, "exactly ten honest water recoveries");
    assert.equal(Number(finalMold.wet), 10, "10 water caps");
    assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
    assert.equal(countOf(env.counts, "water_bucket"), 1, "the water_bucket was really confirmed in inventory");
    verifyFullFrame(env, finalMold);
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
  } finally {
    tracker.detach();
  }
});

test("m2m7 water_bucket lost after the 1st obsidian: refill from the nearest source keeps the same site to 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  placeAt18L(bot);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = () => {};
  const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
  assert.ok(pool, "the checkpoint must hold the accessible #18G lava lake");

  let placedWater = null;
  let originalSite = null;
  let lostWater = false;
  let injected = false;
  let finalMold = null;
  let refillSeen = false;
  let lastProgressI = -1;
  let waterRestored = false;
  try {
    const { last } = await driveRealChunkMold(env, ctx, pool, {
      onCall: (call, beat) => {
        const message = String(call?.message || "");
        if (!originalSite && state._lavaMold) {
          originalSite = moldSiteOf(state._lavaMold);
          placedWater = placeNearbyWaterSource(world, bot, state._lavaMold);
          assert.ok(placedWater, "a nearby real water source must exist for the refill");
        }
        if (!injected && state._lavaMold && /obsidian at /.test(message)) {
          injected = true;
          env.counts.set("water_bucket", 0);
          env.counts.set("bucket", countOf(env.counts, "bucket") + 1);
          if (bot.held === "water_bucket") bot.held = "bucket";
          lostWater = true;
        }
        if (lostWater && state._lavaMold) {
          assert.deepEqual(moldSiteOf(state._lavaMold), originalSite, `beat ${beat} changed the site after water loss`);
          const iNow = Number(state._lavaMold.i) || 0;
          if (lastProgressI >= 0) {
            assert.ok(iNow >= lastProgressI, `beat ${beat} reset the mold progress from ${lastProgressI} to ${iNow}`);
          }
          lastProgressI = iNow;
        }
        if (lostWater && countOf(env.counts, "water_bucket") >= 1) waterRestored = true;
        if (/refilled water_bucket|water cap placed|obsidian at /.test(message) && lostWater) refillSeen = true;
        assert.equal(/site \d+,\d+,\d+ .*failed|— banned/.test(message), false, `site was banned after water loss: ${message}`);
        if (call?.lit) finalMold = call.mold;
      },
    });
    assert.ok(last?.lit, `the cast must finish on the preserved site: ${last?.message}`);
    assert.ok(finalMold, "final mold geometry");
    assert.equal(injected, true, "water_bucket loss was injected after the first obsidian");
    assert.deepEqual(moldSiteOf(finalMold), originalSite, "the final frame sits on the original site");
    assert.equal(lostWater, true);
    assert.equal(waterRestored, true, "water_bucket was restored after the loss");
    assert.equal(refillSeen, true, "the cast continued after the water refill");
    assert.ok(countOf(env.counts, "water_bucket") >= 1, "water_bucket was refilled from the nearest water source");
    assert.equal(Number(finalMold.wet), 10, "10 water caps");
    assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
    verifyFullFrame(env, finalMold);
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
  } finally {
    tracker.detach();
  }
});

test("m2m7 #18T site 112,64,180 axis=x: back wall built from front terrace before stair, 0 reach errors, 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  bot.entity.position.set(112.5, 64, 182.5);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = () => {};
  const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
  assert.ok(pool, "the checkpoint must hold the accessible #18G lava lake");
  const site = { ox: 112, oy: 64, oz: 180, axis: "x", front: 1 };
  state._lavaMold = createMoldState(site, pool);
  assert.ok(state._lavaMold, "explicit #18T platform state");

  const reachErrors = [];
  const gotoBehind = [];
  let finalMold = null;
  try {
    const { last } = await driveRealChunkMold(env, ctx, pool, {
      onCall: (call) => {
        const message = String(call?.message || "");
        if (/no reachable reference face|unreachable from the front terrace|no stance sees the back-wall/i.test(message)) reachErrors.push(message);
        for (const g of env.events.goto) {
          if (Number(g.z) < 180) gotoBehind.push({ ...g });
        }
        if (call?.lit) finalMold = call.mold;
      },
    });
    assert.ok(last?.lit, `the #18T platform must light: ${last?.message}`);
    assert.equal(reachErrors.length, 0, `back wall reach errors: ${JSON.stringify(reachErrors)}`);
    assert.equal(gotoBehind.length, 0, `the solver walked behind the wall (w<=-1): ${JSON.stringify(gotoBehind)}`);

    const backWallBase = env.events.place.filter((p) => p.z === 179 && (p.y === 64 || p.y === 65) && p.x >= 112 && p.x <= 115);
    const stairPlaces = env.events.place.filter((p) => p.z === 182 && p.y >= 64 && p.y <= 66 && p.x >= 112 && p.x <= 115);
    assert.ok(stairPlaces.length >= 9, `the stair was built (${stairPlaces.length} blocks)`);
    assert.ok(backWallBase.length >= 4, `the lower back wall was built (${backWallBase.length} blocks)`);
    const firstStairIndex = env.events.place.findIndex((p) => p.z === 182 && p.y >= 64 && p.y <= 66 && p.x >= 112 && p.x <= 115);
    for (const cell of backWallBase) {
      const idx = env.events.place.indexOf(cell);
      assert.ok(idx < firstStairIndex, `back wall base ${cell.x},${cell.y},${cell.z} was placed after the stair (${idx} vs ${firstStairIndex})`);
    }
    assert.ok(
      env.events.place.some((p) => p.x === 115 && p.y === 64 && p.z === 179),
      "the 115,64,179 back wall cell was placed from the front terrace"
    );
    assert.ok(finalMold, "final mold geometry");
    assert.equal(Number(finalMold.wet), 10, "10 water caps");
    assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
    verifyFullFrame(env, site);
    assert.equal(bot.health, 20, "no damage or death on the real #18T terrain");
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
  } finally {
    tracker.detach();
  }
});

test("m2m6 pathfinder timeout: stair local fallback and alternate shore stand complete 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  placeAt18L(bot);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
  const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
  assert.ok(pool, "the checkpoint must hold the accessible #18G lava lake");
  const controls = { forward: false, jump: false };
  bot.setControlState = (name, value) => {
    controls[name] = !!value;
  };
  bot.clearControlStates = () => {
    controls.forward = false;
    controls.jump = false;
  };
  const origLookAt = bot.lookAt;
  let lookTarget = null;
  bot.lookAt = async (point) => {
    lookTarget = { x: Number(point.x), y: Number(point.y), z: Number(point.z) };
    return origLookAt(point);
  };
  ctx.moldSleep = async (ms) => {
    if (!controls.forward) return;
    const dir = bot.lookDir;
    const p = bot.entity.position;
    if (!dir) return;
    const h = Math.hypot(dir.x, dir.z) || 1;
    let step = Math.min(0.75, 0.0043 * Number(ms || 350) * 0.5);
    if (lookTarget && Number.isFinite(lookTarget.x) && Number.isFinite(lookTarget.z)) {
      const rem = Math.hypot(lookTarget.x - p.x, lookTarget.z - p.z);
      step = rem > 0.18 ? Math.min(step, rem - 0.15) : 0;
    }
    p.x += (dir.x / h) * step;
    p.z += (dir.z / h) * step;
    if (controls.jump) p.y = Math.round(p.y) + 1;
    await new Promise((resolve) => setImmediate(resolve));
  };
  let blockedShoreKey = null;
  let stairTargetKey = null;
  let stairTimeoutCount = 0;
  let shoreTimeoutCount = 0;
  const shoreTargets = new Set();
  const liveGoto = async (_bot, action) => {
    env.events.goto.push({ x: action.x, y: action.y, z: action.z, range: action.range, timeoutMs: action.timeoutMs });
    bot.entity.position.set(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };
  ctx.executeAction = async (_bot, action) => {
    if (action.type !== "goto") throw new Error(`unexpected action ${action.type}`);
    const key = `${Math.floor(action.x)},${Math.floor(action.y)},${Math.floor(action.z)}`;
    const p = bot.entity.position;
    const flat = Math.hypot(action.x - p.x, action.z - p.z);
    const dy = action.y - p.y;
    if (!stairTargetKey && state._lavaMold?.i === 1 && flat <= 2.5 && dy > 0.5 && dy <= 1.5) {
      stairTargetKey = key;
    }
    if (stairTargetKey && state._lavaMold?.i === 1 && key === stairTargetKey && !(Math.abs(bot.entity.position.y - action.y) <= 0.8)) {
      stairTimeoutCount += 1;
      return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
    }
    const shoreish = pool.sources.some((s) => Math.hypot(Number(s.x) - action.x, Number(s.z) - action.z) <= 5.5 && action.y >= Number(s.y) && action.y <= Number(s.y) + 3);
    if (shoreish) {
      shoreTargets.add(key);
      if (!blockedShoreKey) blockedShoreKey = key;
      if (key === blockedShoreKey) {
        shoreTimeoutCount += 1;
        return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
      }
    }
    return liveGoto(_bot, action);
  };
  let maxGotos = 0;
  let maxBudget = 0;
  let timeoutMessages = 0;
  let finalMold = null;
  try {
    for (let beat = 0; beat < 800; beat += 1) {
      ctx.gotoBudget = { count: 0, max: 2 };
      env.events.goto.length = 0;
      const call = await executeLavaMoldStep(bot, ctx, runOptions(pool));
      assert.notEqual(call?.ok, false, `beat ${beat} failed: ${call?.message}`);
      if (/pathfinder timeout/.test(String(call?.message || ""))) timeoutMessages += 1;
      maxGotos = Math.max(maxGotos, env.events.goto.length);
      maxBudget = Math.max(maxBudget, ctx.gotoBudget.count);
      assert.ok(ctx.gotoBudget.count <= 2, `beat ${beat} spent ${ctx.gotoBudget.count} gotos`);
      if (call?.lit) {
        finalMold = call.mold;
        break;
      }
    }
  } finally {
    tracker.detach();
  }
  assert.ok(blockedShoreKey, `a shore stand timeout was injected (${blockedShoreKey})`);
  assert.equal(shoreTimeoutCount, 2, `the blocked shore stand failed exactly twice before switching (${shoreTimeoutCount})`);
  assert.ok(shoreTargets.size >= 2, `the engine switched to another dry shore cell: ${JSON.stringify([...shoreTargets])}`);
  assert.ok(stairTargetKey, "a local stair hop timeout was injected");
  assert.ok(stairTimeoutCount >= 1, `the stair hop timed out (${stairTimeoutCount})`);
  assert.ok(shoreTimeoutCount + stairTimeoutCount <= 4, `injected timeout cycles stayed bounded (${shoreTimeoutCount + stairTimeoutCount})`);
  assert.ok(timeoutMessages >= 2 && timeoutMessages <= 3, `timeout beats stayed bounded (${timeoutMessages})`);
  assert.ok(finalMold, `the cast must finish despite the injected timeouts: ${logs.join(" | ")}`);
  assert.equal(Number(finalMold.wet), 10, "10 water caps");
  assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
  verifyFullFrame({ world, bot, events: env.events }, finalMold);
  assert.equal(bot.health, 20, "no damage or death");
  assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
  assert.equal(logs.some((line) => /expected=undefined/.test(line)), false, `expected=undefined must never be logged: ${logs.join(" | ")}`);
  assert.ok(maxGotos <= 2 && maxBudget <= 2, `goto budget stayed <=2 per beat (events=${maxGotos}, budget=${maxBudget})`);
});

// ---------------------------------------------------------------------------
// m2m8: run #18V forensics — two crafted obsidians then an endless
// "repositioned for a lava scoop" at (107,62,189). Scooping must select the
// live source + dry shore pair dynamically, ban a stationary pair within two
// beats, and never scoop the flowing-lava / brow-blocked decoys.
// ---------------------------------------------------------------------------

const LAVA_FLOW_STATE = registry.blocksByName.lava.minStateId + 1;

function liveLakeSources(world) {
  const out = [];
  for (let x = 96; x <= 114; x += 1) {
    for (let z = 178; z <= 196; z += 1) {
      for (let y = 58; y <= 63; y += 1) {
        const b = world.getBlock(new Vec3(x, y, z));
        if (!b) continue;
        const level = Number(b.getProperties?.().level ?? b.metadata ?? 1);
        if (b.name === "lava" && level === 0) out.push({ x, y, z });
      }
    }
  }
  return out;
}

test("m2m8 #18V: two nearest sources at 107,62,189 gone/flowing — no stationary scoop loop, switches dry shore, 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  // #18V staging: dry stand cell (107,62,189) with the floor surfaced,
  // the two nearest sources gone (air) / flowing lava (metadata > 0), and
  // the depleted shore converted to flowing lava so only live sources out of
  // direct reach remain near the stuck spot.
  setBlock(world, 107, 61, 189, registry.blocksByName.stone.defaultState);
  setAir(world, 106, 61, 189);
  setBlock(world, 107, 61, 188, LAVA_FLOW_STATE);
  const stuckEye = new Vec3(107.92, 63.62, 189.92);
  for (const s of liveLakeSources(world)) {
    const d = new Vec3(s.x + 0.5, s.y + 0.5, s.z + 0.5).distanceTo(stuckEye);
    if (d <= 4.01) setBlock(world, s.x, s.y, s.z, LAVA_FLOW_STATE);
  }
  setBlock(world, 105, 61, 187, LAVA);
  assert.equal(blockName(world, 106, 61, 189), "air", "first nearest source is gone");
  assert.equal(blockProps(world, 107, 61, 188).level, "1", "second nearest source is flowing lava (metadata > 0)");
  const live = liveLakeSources(world);
  assert.ok(live.length >= 25, `the real lake still has live sources: ${live.length}`);
  const pool = { key: "13,24", pos: { x: 107, y: 61, z: 188 }, count: live.length, sources: live };
  const site = { ox: 108, oy: 67, oz: 178, axis: "z", front: 1 };
  state._lavaMold = createMoldState(site, pool);
  assert.ok(state._lavaMold, "the #18V platform state exists");

  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  let staged = false;
  let repositions = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  let finalMold = null;
  try {
    const { last } = await driveRealChunkMold(env, ctx, pool, {
      onCall: (call) => {
        const message = String(call?.message || "");
        if (/repositioned for a lava scoop/.test(message)) {
          repositions += 1;
          consecutive += 1;
          maxConsecutive = Math.max(maxConsecutive, consecutive);
        } else if (/scooped lava/.test(message)) {
          consecutive = 0;
        }
        if (!staged && state._lavaMold?.i === 3 && (state._lavaMold?.pit || 0) === 0) {
          staged = true;
          bot.entity.position.set(107.92, 62, 189.92);
        }
        if (call?.lit) finalMold = call.mold;
      },
    });
    assert.ok(staged, "the cast reached the first scoop with the #18V trap armed at 107,62,189");
    assert.ok(last?.lit, `the #18V cast must finish: ${last?.message}`);
    assert.ok(repositions >= 1, "the engine repositioned for a lava scoop along the dry shore");
    assert.ok(maxConsecutive <= 2, `no more than 2 consecutive 'repositioned' steps: saw ${maxConsecutive}`);
    assert.ok(
      Object.keys(state._lavaScoopBan || {}).some((k) => k === "stand:107,62,189" || k.endsWith(">107,62,189")),
      `the stationary stand at 107,62,189 was banned: ${JSON.stringify(state._lavaScoopBan || {})}`
    );
    assert.equal(Number(finalMold?.wet), 10, "10 water caps");
    assert.equal(Number(finalMold?.pit), 10, "10 real lava scoops");
    assert.ok(finalMold?.scooped?.length === 10, "10 distinct source cells scooped");
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
    assert.equal(bot.health, 20, "no damage or death on the real terrain");
    assert.equal(blockName(world, 107, 61, 188), "lava", "the flowing decoy stays");
    assert.equal(blockProps(world, 107, 61, 188).level, "1", "the flowing decoy is still metadata > 0");
    verifyFullFrame(env, finalMold);
    assert.equal(logs.some((line) => /\[mold\] idle/.test(line)), false, `no idle diagnostics: ${logs.join(" | ")}`);
  } finally {
    tracker.detach();
  }
});

test("m2m8 brow-blocked shore + flowing decoy + missed lava_bucket: ban within 2 attempts, switch shore, cast obsidian, 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  // Real west shore cells: A=(100,62,185) is brow-blocked, B=(100,62,184)
  // is the good stand, START=(100,62,186). A solid brow at (101,62,185) blocks
  // the ray from A/START to S1=(101,61,184); B still sees S1 and S2.
  // D=(100,61,183) is flowing lava (metadata > 0) and must never be scooped.
  const A = { x: 100, y: 62, z: 185 };
  const B = { x: 100, y: 62, z: 184 };
  const START = { x: 100, y: 62, z: 186 };
  const S1 = "101,61,184";
  const S2 = "102,61,182";
  const D = "100,61,183";
  setBlock(world, 101, 62, 185, registry.blocksByName.stone.defaultState);
  setBlock(world, 100, 61, 183, LAVA_FLOW_STATE);
  const eyes = [A, B, START].map((c) => new Vec3(c.x + 0.5, c.y + 1.62, c.z + 0.5));
  for (const s of liveLakeSources(world)) {
    const key = `${s.x},${s.y},${s.z}`;
    if (key === S1 || key === S2) continue;
    const c = new Vec3(s.x + 0.5, s.y + 0.5, s.z + 0.5);
    if (eyes.some((eye) => eye.distanceTo(c) <= 4.2)) setBlock(world, s.x, s.y, s.z, LAVA_FLOW_STATE);
  }
  assert.equal(blockName(world, 101, 61, 184), "lava", "S1 is a real live source");
  assert.equal(blockProps(world, 101, 61, 184).level, "0", "S1 metadata is 0");
  assert.equal(blockName(world, 102, 61, 182), "lava", "S2 is a real live source");
  assert.equal(blockProps(world, 102, 61, 182).level, "0", "S2 metadata is 0");
  assert.equal(blockName(world, 100, 61, 183), "lava", "decoy is lava");
  assert.equal(blockProps(world, 100, 61, 183).level, "1", "decoy metadata > 0");
  const live = liveLakeSources(world);
  const pool = { key: "13,23", pos: { x: 105, y: 61, z: 184 }, count: live.length, sources: live };
  const site = { ox: 108, oy: 67, oz: 178, axis: "z", front: 1 };
  state._lavaMold = createMoldState(site, pool);

  const looks = [];
  const origLook = bot.lookAt;
  bot.lookAt = async (point, force) => {
    looks.push({ x: Number(point.x), y: Number(point.y), z: Number(point.z) });
    return origLook(point, force);
  };
  let aimedDecoy = 0;
  let badSourceAttempts = 0;
  const origActivate = bot.activateItem;
  bot.activateItem = async () => {
    if (bot.held === "bucket") {
      const last = looks[looks.length - 1];
      if (last) {
        const cx = Math.floor(last.x), cy = Math.floor(last.y), cz = Math.floor(last.z);
        if (`${cx},${cy},${cz}` === D) aimedDecoy += 1;
        if (`${cx},${cy},${cz}` === S1) {
          badSourceAttempts += 1;
          return; // Paper window update lost: no lava_bucket, no block change
        }
      }
    }
    return origActivate();
  };

  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  let staged = false;
  let finalMold = null;
  let finalScooped = [];
  try {
    const { last } = await driveRealChunkMold(env, ctx, pool, {
      onCall: (call) => {
        if (!staged && state._lavaMold?.i === 3 && (state._lavaMold?.pit || 0) === 0) {
          staged = true;
          bot.entity.position.set(START.x + 0.5, START.y, START.z + 0.5);
        }
        if (call?.lit) {
          finalMold = call.mold;
          finalScooped = [...(call.scooped || [])];
        }
      },
    });
    assert.ok(staged, "the cast reached the first scoop on the west shore");
    assert.ok(last?.lit, `the hostile-shore cast must finish: ${last?.message}`);
    assert.ok(badSourceAttempts >= 1 && badSourceAttempts <= 2, `bad source activate attempts stayed within 2: ${badSourceAttempts}`);
    assert.equal(blockName(world, 101, 61, 184), "lava", "S1 was never scooped");
    assert.equal(blockProps(world, 101, 61, 184).level, "0", "S1 remains a live source");
    assert.equal(finalScooped.includes(S1), false, "S1 is not in the scoop log");
    assert.ok(finalScooped.includes(S2), `the engine switched to S2 and got lava_bucket: ${JSON.stringify(finalScooped)}`);
    assert.equal(aimedDecoy, 0, "the flowing-lava decoy (metadata > 0) was never aimed");
    assert.equal(blockName(world, 100, 61, 183), "lava", "decoy block untouched");
    assert.equal(blockProps(world, 100, 61, 183).level, "1", "decoy stays metadata > 0");
    assert.equal(
      env.events.goto.some((g) => Number(g.x) === A.x && Number(g.y) === A.y && Number(g.z) === A.z),
      false,
      `the brow-blocked stand A was never targeted: ${JSON.stringify(env.events.goto.filter((g) => Number(g.y) === A.y))}`
    );
    assert.equal(
      Object.keys(state._lavaScoopBan || {}).some((k) => k.includes("100,62,185")),
      false,
      `no ban was needed for the brow-blocked stand A: ${JSON.stringify(state._lavaScoopBan || {})}`
    );
    assert.ok(
      Number(state._lavaScoopBan?.[`src:${S1}`]) > Date.now() || Object.keys(state._lavaScoopBan || {}).some((k) => k.startsWith(`pair:${S1}>`)),
      `S1 was banned after the missed lava_bucket: ${JSON.stringify(state._lavaScoopBan || {})}`
    );
    assert.equal(Number(finalMold?.wet), 10, "10 water caps");
    assert.equal(Number(finalMold?.pit), 10, "10 real lava scoops");
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
    assert.equal(bot.health, 20, "no damage or death on the real terrain");
    verifyFullFrame(env, finalMold);
    assert.equal(logs.some((line) => /\[mold\] idle/.test(line)), false, `no idle diagnostics: ${logs.join(" | ")}`);
  } finally {
    tracker.detach();
  }
});

// ---------------------------------------------------------------------------
// m2m9: run #18X forensics on the real split3 chunks. A deep-pit site whose
// support row drops >=2 under the frame/terrace must lose to a flat neighbour
// around the same lake; and a forced unfulfillable support-fill site must be
// banned after <=2 no-progress beats, release _moldPlacingUntil, and switch to
// the next flat candidate without hanging.
// ---------------------------------------------------------------------------
test("m2m9 #18X deep-pit site rejected for a flat lake neighbour, 10/10 + 6/6, 0 support-fill loops", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  bot.entity.position.set(112.5, 68, 174.5);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  try {
    const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
    const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
    assert.ok(pool, "the checkpoint must hold the accessible #18X lake");
    const pitA = moldSiteMaxDrop(bot, { ox: 112, oy: 67, oz: 172, axis: "x", front: 1 });
    const pitB = moldSiteMaxDrop(bot, { ox: 111, oy: 67, oz: 175, axis: "x", front: 1 });
    assert.ok(pitA >= 2 && pitB >= 2, `real #18X pit candidates must have maxDrop >= 2: ${pitA}/${pitB}`);
    ctx.gotoBudget = { count: 0, max: 2 };
    const first = await executeLavaMoldStep(bot, ctx, runOptions(pool));
    assert.equal(first.selected, true, `the engine must select a flat site: ${first.message}`);
    const chosen = state._lavaMold;
    assert.ok(chosen, "the selected mold carries its geometry");
    const drop = moldSiteMaxDrop(bot, chosen);
    assert.ok(drop <= 1, `flat site must outrank the #18X deep pit: selected ${chosen.ox},${chosen.oy},${chosen.oz} maxDrop=${drop}`);
    assert.notEqual(`${chosen.ox},${chosen.oy},${chosen.oz}`, "112,67,172", "the #18X pit site must not be chosen");
    const { last } = await driveRealChunkMold(env, ctx, pool, { maxCalls: 800 });
    assert.ok(last?.lit, `the real flat site cast must light 6/6: ${last?.message}`);
    assert.equal(Number(last.pit), 10, "10 real lava scoops");
    assert.equal(Number(last.wet), 10, "10 water caps");
    assert.equal(logs.some((line) => /support fill/i.test(line)), false, `no support-fill loop: ${logs.filter((l) => /support fill/i.test(l)).join(" | ")}`);
    assert.equal(Object.keys(state._moldFillFails || {}).length, 0, "no support-fill failures were recorded");
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
    assert.equal(bot.health, 20, "no damage or death on the real terrain");
    verifyFullFrame(env, last.mold);
    assert.equal(typeof ctx.castPortalLavaMold, "undefined", "progression.js:castPortalLavaMold is never used");
  } finally {
    tracker.detach();
  }
});

test("m2m9 forced unfulfillable support fill (114,66,175): ban after <=2 attempts, _moldPlacingUntil=0, switch and finish 10/10 + 6/6", async () => {
  const world = await buildCheckpointWorld({ light: true });
  const env = makeRuntimeHarness(world);
  const { bot } = env;
  const state = {};
  bot.state = state;
  bot.entity.position.set(112.5, 68, 174.5);
  const control = new MotionControl({ generation: 1 });
  const tracker = new FireResistanceTracker().attach(bot);
  const logs = [];
  const ctx = clearRunCtx(bot, state, { control, fireTracker: tracker });
  ctx.log = (line) => logs.push(line);
  const origPlace = bot.placeBlock;
  let attempts = 0;
  let armedAfterFailure = 0;
  try {
    const pools = findAccessibleLavaPools(bot, { maxDistance: 48, minSources: 10 });
    const pool = pools.find((p) => Math.hypot(Number(p.pos.x) - 107, Number(p.pos.z) - 188) <= 8) || pools[0];
    assert.ok(pool, "the checkpoint must hold the accessible #18X lake");
    const forced = { ox: 111, oy: 67, oz: 175, axis: "x", front: 1 };
    const grade = moldGradePlan(bot, forced, pool);
    assert.equal(grade.ok, true, `the forced #18X site must be gradable: ${grade.why}`);
    assert.ok(grade.fills.some((f) => f.x === 114 && f.y === 66 && f.z === 175), "the forced site needs the real support fill at 114,66,175");
    state._lavaMold = createMoldState({ ...forced, grade }, pool);
    assert.ok(state._lavaMold, "the forced site state exists");
    bot.placeBlock = async (ref, faceVec) => {
      const target = ref.position.plus(faceVec).floored();
      if (target.x === 114 && target.y === 66 && target.z === 175) {
        attempts += 1;
        throw new Error(`Server refused to place cobblestone at (114, 66, 175)`);
      }
      return origPlace(ref, faceVec);
    };
    let banCall = null;
    for (let beat = 0; beat < 400; beat += 1) {
      ctx.gotoBudget = { count: 0, max: 2 };
      env.events.goto.length = 0;
      const call = await executeLavaMoldStep(bot, ctx, runOptions(pool));
      assert.notEqual(call?.ok, false, `beat ${beat} failed: ${call?.message}`);
      if (attempts > 0 && !banCall) {
        if (Number(state._moldPlacingUntil || 0) > Date.now()) armedAfterFailure += 1;
        assert.equal(Number(state._moldPlacingUntil || 0), 0, `state._moldPlacingUntil must be cleared in finally after refusal (beat ${beat})`);
      }
      if (call?.banned && call?.selected) {
        banCall = call;
        break;
      }
      assert.ok(attempts <= 2, `support fill must not exceed 2 no-progress attempts (saw ${attempts}, beat ${beat})`);
    }
    assert.equal(attempts, 2, `exactly two support-fill attempts before the site ban (saw ${attempts})`);
    assert.equal(armedAfterFailure, 0, "no _moldPlacingUntil lock survived a refused placement");
    assert.ok(banCall?.banned && banCall?.selected, `the broken site must be banned and switched: ${JSON.stringify(banCall)}`);
    assert.ok(Number(state._moldSiteBans?.[`${forced.ox},${forced.oy},${forced.oz}`]) > Date.now(), "the broken site is banned for 180s");
    assert.ok(state._lavaMold, "the next flat site is active");
    const nextDrop = moldSiteMaxDrop(bot, state._lavaMold);
    assert.ok(nextDrop <= 1, `the switched site must be flat: ${state._lavaMold.ox},${state._lavaMold.oy},${state._lavaMold.oz} maxDrop=${nextDrop}`);
    bot.placeBlock = origPlace;
    const { last } = await driveRealChunkMold(env, ctx, pool, { maxCalls: 800 });
    assert.ok(last?.lit, `the switched flat site must finish 6/6: ${last?.message}`);
    assert.equal(Number(last.pit), 10, "10 real lava scoops");
    assert.equal(Number(last.wet), 10, "10 water caps");
    assert.equal(logs.some((line) => /support fill at 114,66,175 from .*: .*Server refused/.test(line) && attempts > 2), false, "no support-fill hang");
    assert.equal(env.events.ironUses, 0, "the iron pickaxe was never used");
    const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed), 0, "iron_pickaxe wear is 0");
    assert.equal(bot.health, 20, "no damage or death on the real terrain");
    verifyFullFrame(env, last.mold);
  } finally {
    bot.placeBlock = origPlace;
    tracker.detach();
  }
});
