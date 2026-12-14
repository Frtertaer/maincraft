import test from "node:test";
import assert from "node:assert/strict";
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
  moldPadPlan,
  moldPortalInsideFrame,
  MOLD_GRADE_MAX_BLOCKS,
  MOLD_INTERIOR_UV,
  MOLD_SITE_MAX_DIST,
  MOLD_TERRACE_MAX,
} from "../src/stages/overworld/lava-mold.js";
import { castKitStatus } from "../src/stages/overworld/portal.js";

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

async function buildCheckpointWorld() {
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
