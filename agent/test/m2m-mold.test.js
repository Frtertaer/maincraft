import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const { RaycastIterator } = prismarineWorldFactory.iterators;

import {
  chooseLavaMoldSite,
  createMoldState,
  executeLavaMoldStep,
  moldCellIsSolid,
  moldPadPlan,
  moldPortalInsideFrame,
  MOLD_INTERIOR_UV,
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
