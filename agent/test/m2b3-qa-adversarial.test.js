// m2b3 independent adversarial QA for commit 2ba7225.
//
// Strictly additive: this file never edits src/ or any existing test. Every
// case exercises real 1.21.1 prismarine-world / registry / split3 r.0.0.mca
// state and asserts end states (inventory, world blocks, coordinates, stats),
// not only return values.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { Vec3 } from "vec3";

const requireFromTest = createRequire(import.meta.url);
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");
const prismarineNbt = requireFromTest("prismarine-nbt");
const prismarineBlockFactory = requireFromTest("prismarine-block");
const bitArrayFactory = requireFromTest("prismarine-chunk/src/pc/common/BitArrayNoSpan");

import { CombatReflex } from "../src/combat-reflex.js";
import { MotionControl } from "../src/planner/control.js";
import {
  equipmentStep,
  portalSupplyDeficits,
  PORTAL_SUPPLY_MIN,
} from "../src/stages/nether/equipment.js";
import {
  executeLavaMoldStep,
  findAccessibleLavaPools,
  moldPortalInsideFrame,
  MOLD_INTERIOR_UV,
  MOLD_RING_UV,
  remainingMoldCasts,
  safeSurfaceScoutCell,
} from "../src/stages/overworld/lava-mold.js";
import {
  createOverworldPortalStage,
  farLavaBeacon,
  nextScoutTarget,
} from "../src/stages/overworld/portal.js";
import { surfaceColumn, SHORELINE_HILL_STEPS } from "../src/stages/overworld/shoreline.js";

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const Block = prismarineBlockFactory(registry);
const STONE = registry.blocksByName.stone.defaultState;
const LAVA = registry.blocksByName.lava.defaultState;
const WATER = registry.blocksByName.water.defaultState;
const OBSIDIAN = registry.blocksByName.obsidian.defaultState;
const MAGMA = registry.blocksByName.magma_block.defaultState;

const TEST_DIR = fileURLToPath(new URL(".", import.meta.url));
const CHECKPOINT_REGION = fileURLToPath(
  new URL("../../checkpoints/split3_surface_ready/speedrun1/region/r.0.0.mca", import.meta.url)
);

function item(name, count = 1, extra = {}) {
  return {
    name, count, type: registry.itemsByName[name]?.id ?? 1, slot: -1, metadata: 0, nbt: null,
    enchants: [], maxDurability: registry.itemsByName[name]?.maxDurability, durabilityUsed: 0, ...extra,
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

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
      raw = comp === 2 ? zlib.inflateSync(buf.subarray(off + 5, off + 4 + len)) : zlib.gunzipSync(buf.subarray(off + 5, off + 4 + len));
    } catch { continue; }
    let json;
    try { json = prismarineNbt.simplify((await prismarineNbt.parse(raw)).parsed); } catch { continue; }
    if (!Number.isFinite(json.xPos) || !Number.isFinite(json.zPos) || json.Status !== "minecraft:full") continue;
    if (json.xPos < 3 || json.xPos > 10 || json.zPos < 8 || json.zPos > 15) continue;
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (const section of json.sections || []) {
      if (section.SkyLight) {
        try { chunk._loadSkyLightNibbles(Number(section.Y), Buffer.from(section.SkyLight)); } catch { /* light best-effort */ }
      }
      const states = section.block_states;
      if (!states || !Array.isArray(states.palette)) continue;
      const ids = states.palette.map(realStateIdFor);
      if (!states.data) {
        const sid = ids[0] ?? 0;
        if (sid !== 0) for (let y = 0; y < 16; y += 1) for (let z = 0; z < 16; z += 1) for (let x = 0; x < 16; x += 1) chunk.setBlockStateId({ x, y: Number(section.Y) * 16 + y, z }, sid);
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

function runtimeFluidCells(world) {
  const lava = [];
  const water = [];
  const raw = world.getColumns?.() || [];
  const columns = Array.isArray(raw)
    ? raw.map((entry) => ({ cx: Number(entry.chunkX ?? entry.cx), cz: Number(entry.chunkZ ?? entry.cz), column: entry.column || entry.chunk }))
    : Object.entries(raw).map(([key, column]) => {
      const [cx, cz] = String(key).split(",").map(Number);
      return { cx, cz, column };
    });
  const lavaDef = registry.blocksByName.lava;
  const waterDef = registry.blocksByName.water;
  for (const { cx, cz, column } of columns) {
    if (!column?.sections) continue;
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;
    for (const [sy, section] of column.sections.entries()) {
      if (!section || typeof section.get !== "function") continue;
      const baseY = -64 + sy * 16;
      if (baseY < 30 || baseY > 96) continue;
      const palette = Array.isArray(section.palette) ? section.palette : [];
      const hasLava = palette.some((state) => state >= lavaDef.minStateId && state <= lavaDef.maxStateId);
      const hasWater = palette.some((state) => state >= waterDef.minStateId && state <= waterDef.maxStateId);
      if (!hasLava && !hasWater) continue;
      for (let ly = 0; ly < 16; ly += 1) {
        for (let lz = 0; lz < 16; lz += 1) {
          for (let lx = 0; lx < 16; lx += 1) {
            const state = section.get({ x: lx, y: ly, z: lz });
            if (state !== lavaDef.defaultState && state !== waterDef.defaultState) continue;
            const position = new Vec3(cx * 16 + lx, baseY + ly, cz * 16 + lz);
            if (state === lavaDef.defaultState) lava.push(position);
            else water.push(position);
          }
        }
      }
    }
  }
  return { lava, water };
}

function worldBlockAt(world, x, y, z) {
  return world.getBlock(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null;
}

function worldSurfaceStandable(world, x, y, z) {
  const foot = worldBlockAt(world, x, y, z);
  const head = worldBlockAt(world, x, y + 1, z);
  const floor = worldBlockAt(world, x, y - 1, z);
  if (!foot || !head || !floor) return false;
  const fluid = /^(water|flowing_water|lava|flowing_lava|bubble_column|fire|soul_fire|magma_block)$/;
  if (foot.boundingBox === "block" || fluid.test(String(foot.name))) return false;
  if (head.boundingBox === "block" || fluid.test(String(head.name))) return false;
  if (floor.boundingBox !== "block" || fluid.test(String(floor.name))) return false;
  return true;
}

function lakeGroups(cells) {
  const key = (p) => `${p.x},${p.y},${p.z}`;
  const set = new Map(cells.map((p) => [key(p), p]));
  const seen = new Set();
  const groups = [];
  for (const cell of cells) {
    const start = key(cell);
    if (seen.has(start)) continue;
    const group = [];
    const queue = [cell];
    seen.add(start);
    while (queue.length) {
      const p = queue.shift();
      group.push({ x: p.x, y: p.y, z: p.z });
      for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
        if (!dx && !dy && !dz) continue;
        const nk = `${p.x + dx},${p.y + dy},${p.z + dz}`;
        if (seen.has(nk) || !set.has(nk)) continue;
        seen.add(nk);
        queue.push(set.get(nk));
      }
    }
    if (group.length >= 10) groups.push(group);
  }
  groups.sort((a, b) => b.length - a.length);
  return groups;
}

function probeBotAt(world, fluids, position, findBlocksImpl = null) {
  const pos = new Vec3(position.x, position.y, position.z);
  const bot = {
    entity: { position: pos },
    blockAt: (p) => worldBlockAt(world, p.x, p.y, p.z),
    findBlocks: findBlocksImpl || ((opts = {}) => {
      const maxDistance = Number(opts.maxDistance ?? 16);
      const out = [];
      for (const cell of [...fluids.lava, ...fluids.water]) {
        if (cell.distanceTo(pos) > maxDistance) continue;
        const block = worldBlockAt(world, cell.x, cell.y, cell.z);
        if (!block) continue;
        if (opts.matching && !opts.matching(block)) continue;
        out.push(new Vec3(cell.x, cell.y, cell.z));
        if (out.length >= (opts.count || 64)) break;
      }
      return out;
    }),
  };
  return bot;
}

function locateRealLake(world, fluids) {
  const groups = lakeGroups(fluids.lava);
  assert.ok(groups.length >= 1, "the real split3 region holds at least one contiguous lava lake");
  for (const group of groups) {
    const xs = group.map((c) => c.x), ys = group.map((c) => c.y), zs = group.map((c) => c.z);
    const minX = Math.min(...xs) - 8, maxX = Math.max(...xs) + 8;
    const minY = Math.min(...ys) - 2, maxY = Math.max(...ys) + 8;
    const minZ = Math.min(...zs) - 8, maxZ = Math.max(...zs) + 8;
    const candidates = [];
    for (let x = minX; x <= maxX; x += 1) for (let z = minZ; z <= maxZ; z += 1) for (let y = minY; y <= maxY; y += 1) {
      if (!worldSurfaceStandable(world, x, y, z)) continue;
      const block = worldBlockAt(world, x, y, z);
      if (block?.name !== "air" && block?.name !== "short_grass" && block?.name !== "grass") continue;
      const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
      candidates.push({ x, y, z, d: Math.hypot(x - cx, z - cz) });
    }
    candidates.sort((a, b) => a.d - b.d);
    for (const candidate of candidates.slice(0, 80)) {
      const probe = probeBotAt(world, fluids, { x: candidate.x + 0.5, y: candidate.y, z: candidate.z + 0.5 });
      let pools = [];
      try { pools = findAccessibleLavaPools(probe, { maxDistance: 48, minSources: 10 }); } catch { pools = []; }
      const pool = pools.find((entry) => entry.shore && Math.hypot(Number(entry.pos.x) - (minX + maxX) / 2, Number(entry.pos.z) - (minZ + maxZ) / 2) <= 18);
      if (pool) return { pool, start: candidate, group };
    }
  }
  assert.fail("no dry stand near a real 10+ source lava lake was found in the checkpoint region");
}

function countOf(counts, name) {
  return Number(counts.get(name) || 0);
}

function isLavaSourceBlock(block) {
  return block?.name === "lava" && Number(block?.getProperties?.().level ?? block?.stateProperties?.level ?? 0) === 0;
}
function isWaterSourceBlock(block) {
  return block?.name === "water" && Number(block?.getProperties?.().level ?? block?.stateProperties?.level ?? 0) === 0;
}
function faceVector(face) {
  return { 0: new Vec3(0, -1, 0), 1: new Vec3(0, 1, 0), 2: new Vec3(0, 0, -1), 3: new Vec3(0, 0, 1), 4: new Vec3(-1, 0, 0), 5: new Vec3(1, 0, 0) }[face] || new Vec3(0, 1, 0);
}
function setBlockOnWorld(world, x, y, z, state) {
  world.setBlockStateId(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)), state);
}

function makeMoldHarness({ world, fluids, position, inventory = {} }) {
  const counts = new Map(Object.entries(inventory));
  const events = {
    place: [], dig: [], activate: [], goto: [], look: [], scooped: [],
    ironUses: 0, axes: [], equip: [],
  };
  const env = { world, fluids, counts, events, logs: [], gotoHook: null, activateHook: null };
  const bot = new EventEmitter();
  bot.username = "m2b3-qa";
  bot.registry = registry;
  bot.world = world;
  bot.entity = {
    id: 1, name: "player", type: "player", position: new Vec3(...position), velocity: new Vec3(0, 0, 0),
    eyeHeight: 1.62, height: 1.8, onGround: true, effects: {}, isValid: true, yaw: 0, pitch: 0,
  };
  bot.entities = {};
  bot.players = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 4000, age: 1 };
  bot.held = null;
  bot.lookDir = new Vec3(0, 0, 1);
  bot.state = null;
  const stack = (name, count = 1, extra = {}) => item(name, count, extra);
  bot.inventory = {
    slots: [],
    items() {
      return [...counts.entries()].filter(([, n]) => n > 0).map(([name, n]) => stack(name, n));
    },
    count(name) { return counts.get(name) || 0; },
    remove(name, n) {
      const have = counts.get(name) || 0;
      const take = Math.min(have, n);
      counts.set(name, have - take);
      return take;
    },
  };
  Object.defineProperty(bot, "heldItem", {
    get() {
      return bot.held && countOf(counts, bot.held) > 0 ? stack(bot.held, countOf(counts, bot.held)) : null;
    },
  });
  bot.blockAt = (pos) => worldBlockAt(world, pos.x, pos.y, pos.z);
  const eye = () => new Vec3(Number(bot.entity.position.x), Number(bot.entity.position.y) + 1.62, Number(bot.entity.position.z));
  bot.equip = async (equipItem, dest = "hand") => {
    if (countOf(counts, equipItem?.name) <= 0) throw new Error(`missing ${equipItem?.name}`);
    bot.held = equipItem.name;
    events.equip.push({ name: equipItem.name, dest, at: Date.now() });
  };
  bot.lookAt = async (point) => {
    const from = eye();
    const dir = new Vec3(Number(point.x) - from.x, Number(point.y) - from.y, Number(point.z) - from.z);
    if (dir.norm() < 1e-6) return;
    bot.lookDir = dir.normalize();
    events.look.push({ x: point.x, y: point.y, z: point.z });
    if (typeof bot.onLookAt === "function") await bot.onLookAt(point);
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
  const replaceable = (block) => !block || /^(air|cave_air|void_air)$/.test(block.name) || /^(short_grass|tall_grass|fern|large_fern|snow|snow_layer)$/.test(block.name);
  const swap = (from, to) => {
    counts.set(from, countOf(counts, from) - 1);
    counts.set(to, countOf(counts, to) + 1);
    bot.held = to;
  };
  const convertAdjacentLava = (cell) => {
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
      const b = bot.blockAt(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz));
      if (isLavaSourceBlock(b)) setBlockOnWorld(world, cell.x + dx, cell.y + dy, cell.z + dz, OBSIDIAN);
    }
  };
  const { RaycastIterator } = prismarineWorldFactory.iterators;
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
    const feet = bot.blockAt(bot.entity.position);
    const below = bot.blockAt(new Vec3(bot.entity.position.x, bot.entity.position.y - 1, bot.entity.position.z));
    events.activate.push({
      item: held, at: { x: from.x, y: from.y, z: from.z }, dir: { x: dir.x, y: dir.y, z: dir.z },
      feet: feet?.name || null, under: below?.name || null,
      feetPos: { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
    });
    if (env.activateHook) {
      const custom = await env.activateHook({ held, from, dir, feet });
      if (custom === false || custom?.handled) return;
    }
    if (held === "bucket") {
      const source = raycastSource(from, dir, 4.5);
      if (!source) return;
      setBlockOnWorld(world, source.position.x, source.position.y, source.position.z, 0);
      swap("bucket", source.name === "lava" ? "lava_bucket" : "water_bucket");
      events.scooped.push({ x: source.position.x, y: source.position.y, z: source.position.z, fluid: source.name, feet: feet?.name || null });
      return;
    }
    if (held === "lava_bucket" || held === "water_bucket") {
      const hit = world.raycast(from, dir, 4.5);
      if (!hit) return;
      const target = hit.position.plus(faceVector(hit.face));
      if (!replaceable(world.getBlock(target))) return;
      setBlockOnWorld(world, target.x, target.y, target.z, held === "lava_bucket" ? LAVA : WATER);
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
      const stateId = mold.axis === "z" ? registry.blocksByName.nether_portal.maxStateId : registry.blocksByName.nether_portal.minStateId;
      const cell = (cu, cv) => (axisX ? new Vec3(mold.ox + cu, mold.oy + cv, mold.oz) : new Vec3(mold.ox, mold.oy + cv, mold.oz + cu));
      for (const [cu, cv] of MOLD_INTERIOR_UV) {
        const p = cell(cu, cv);
        setBlockOnWorld(world, p.x, p.y, p.z, stateId);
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
    setBlockOnWorld(world, target.x, target.y, target.z, registry.blocksByName[held].defaultState);
    events.place.push({ x: target.x, y: target.y, z: target.z, item: held, face: { x: faceVec.x, y: faceVec.y, z: faceVec.z } });
    counts.set(held, countOf(counts, held) - 1);
    if (countOf(counts, held) <= 0) bot.held = null;
  };
  bot.dig = async (block) => {
    const held = bot.held;
    events.dig.push({ x: block.position.x, y: block.position.y, z: block.position.z, name: block.name, held });
    if (held === "iron_pickaxe") events.ironUses += 1;
    setBlockOnWorld(world, block.position.x, block.position.y, block.position.z, 0);
  };
  bot.pathfinder = {
    goal: null, movements: { _ours: true, canDig: true, scafoldingBlocks: [] },
    setGoal(goal) { this.goal = goal; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; },
    isBuilding() { return false; },
  };
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.recipesFor = () => [];
  env.executeAction = async (_bot, action) => {
    if (action.type !== "goto") throw new Error(`unexpected action ${action.type}`);
    events.goto.push({ x: action.x, y: action.y, z: action.z, timeoutMs: action.timeoutMs, at: Date.now(), waterMissing: countOf(counts, "water_bucket") <= 0 });
    if (env.gotoHook) {
      const result = await env.gotoHook(action);
      if (result) {
        if (result.ok) bot.entity.position.set(action.x, action.y, action.z);
        return result;
      }
    }
    bot.entity.position.set(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };
  env.bot = bot;
  return env;
}

function moldCtx(env, state) {
  return {
    state,
    mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName, itemsByName: registry.itemsByName },
    log: (line) => env.logs.push(String(line)),
    executeAction: env.executeAction,
    gotoBudget: { count: 0, max: 2 },
  };
}

const KIT_MOLD = {
  water_bucket: 1, bucket: 1, flint_and_steel: 1, cobblestone: 320,
  stone_pickaxe: 1, iron_pickaxe: 1, stone_axe: 1,
};

function addToolDurability(env, name) {
  const max = registry.itemsByName[name]?.maxDurability;
  env.bot.inventory.items; // keep lint quiet
  env.toolDurability = env.toolDurability || {};
  env.toolDurability[name] = { maxDurability: max, durabilityUsed: 0 };
}

async function setupRealMoldRun(inventory = KIT_MOLD) {
  const world = await buildCheckpointWorld();
  const fluids = runtimeFluidCells(world);
  const lake = locateRealLake(world, fluids);
  const env = makeMoldHarness({
    world, fluids,
    position: [lake.start.x + 0.5, lake.start.y, lake.start.z + 0.5],
    inventory,
  });
  addToolDurability(env, "iron_pickaxe");
  const state = {};
  env.bot.state = state;
  const ctx = moldCtx(env, state);
  env.ctx = ctx;
  env.pool = lake.pool;
  env.state = state;
  env.opts = { pool: lake.pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0, aimSettleMs: 0 };
  return env;
}

function moldCellAtForTest(mold, u, v, w) {
  return mold.axis === "z" ? { x: mold.ox + mold.front * w, y: mold.oy + v, z: mold.oz + u } : { x: mold.ox + u, y: mold.oy + v, z: mold.oz + mold.front * w };
}

function ringObsidian(world, mold) {
  let n = 0;
  for (const [u, v] of MOLD_RING_UV) {
    const p = moldCellAtForTest(mold, u, v, 0);
    if (worldBlockAt(world, p.x, p.y, p.z)?.name === "obsidian") n += 1;
  }
  return n;
}

function verifyFullFrame(env, mold, label) {
  assert.equal(ringObsidian(env.world, mold), 10, `${label}: 10/10 ring obsidian`);
  assert.equal(moldPortalInsideFrame(env.bot, mold), true, `${label}: 6/6 nether_portal with frame axis`);
}

async function moldCall(env, extra = {}) {
  env.ctx.gotoBudget = { count: 0, max: 2 };
  const call = await executeLavaMoldStep(env.bot, env.ctx, { ...env.opts, ...extra });
  assert.ok(env.ctx.gotoBudget.count <= 2, `a mold beat spent ${env.ctx.gotoBudget.count} gotos`);
  assert.notEqual(call?.ok, false, `mold engine failed: ${call?.message || JSON.stringify(call)}`);
  return call;
}

function interiorPlaceViolations(env, mold) {
  const violations = [];
  for (const p of env.events.place) {
    if (!mold) continue;
    const geom = { ox: mold.ox, oy: mold.oy, oz: mold.oz, axis: mold.axis, front: mold.front };
    const dx = Math.floor(p.x) - geom.ox, dy = Math.floor(p.y) - geom.oy, dz = Math.floor(p.z) - geom.oz;
    const uv = geom.axis === "z" ? { u: dz, v: dy, w: dx * geom.front } : { u: dx, v: dy, w: dz * geom.front };
    if (uv.w !== 0) continue;
    if (MOLD_INTERIOR_UV.some(([cu, cv]) => cu === uv.u && cv === uv.v)) violations.push({ ...p, uv });
  }
  return violations;
}

// ---------------------------------------------------------------------------
// [QA-1] 2-bucket cycle, hostile second-scoop refusal, second-bucket craft gate
// ---------------------------------------------------------------------------
async function driveMoldToCast(env, { maxCalls = 1600 } = {}) {
  const perCall = [];
  let litCall = null;
  for (let beat = 0; beat < maxCalls; beat += 1) {
    const scoopedBefore = env.events.scooped.length;
    const lavaScoopedBefore = env.events.scooped.filter((e) => e.fluid === "lava").length;
    const waterScoopedBefore = env.events.scooped.filter((e) => e.fluid === "water").length;
    const lavaBefore = env.events.activate.filter((e) => e.item === "bucket").length;
    const call = await moldCall(env);
    const mold = env.state._lavaMold || call.mold || null;
    perCall.push({
      beat,
      message: String(call.message || ""),
      pit: Number(call.pit) || 0,
      wet: Number(call.wet) || 0,
      i: Number(call.i) || 0,
      lit: !!call.lit,
      mold: mold ? { ox: mold.ox, oy: mold.oy, oz: mold.oz, axis: mold.axis, front: mold.front } : null,
      ring: mold ? ringObsidian(env.world, mold) : 0,
      waterBucket: countOf(env.counts, "water_bucket"),
      bucket: countOf(env.counts, "bucket"),
      lavaBucket: countOf(env.counts, "lava_bucket"),
      scoopedDelta: env.events.scooped.length - scoopedBefore,
      lavaScoopedDelta: env.events.scooped.filter((e) => e.fluid === "lava").length - lavaScoopedBefore,
      waterScoopedDelta: env.events.scooped.filter((e) => e.fluid === "water").length - waterScoopedBefore,
      lavaClicks: env.events.activate.filter((e) => e.item === "bucket").length - lavaBefore,
    });
    assert.ok(env.ctx.gotoBudget.count <= 2, `beat ${beat}: gotoBudget ${env.ctx.gotoBudget.count} > 2`);
    if (call.lit) { litCall = call; break; }
    assert.equal(call.declined, undefined, `real lake declined: ${call.message}`);
  }
  return { litCall, perCall };
}

test("[QA-1A] 2-bucket cycle takes two lava buckets per shore approach, pours two obsidians back-to-back and finishes 10/10 + 6/6", async () => {
  const double = await setupRealMoldRun({ ...KIT_MOLD, bucket: 2 });
  const doubleRun = await driveMoldToCast(double);
  assert.ok(doubleRun.litCall, `2-bucket cast must light on the real chunks: ${doubleRun.perCall.slice(-3).map((c) => c.message).join(" | ")}`);
  const finalDouble = doubleRun.litCall.mold;
  verifyFullFrame(double, finalDouble, "QA-1A-2bucket");
  assert.equal(Number(finalDouble.pit), 10, "10 lava sources scooped");
  assert.equal(Number(finalDouble.wet), 10, "10 water caps placed");
  assert.equal(double.events.ironUses, 0, "iron_pickaxe never dug");
  assert.equal(interiorPlaceViolations(double, finalDouble).length, 0, `no aux block may enter INTERIOR_SET: ${JSON.stringify(interiorPlaceViolations(double, finalDouble))}`);
  assert.equal(double.events.activate.filter((e) => e.item === "water_bucket").length, 10, "10 water cap clicks");
  assert.equal(double.events.activate.filter((e) => e.item === "lava_bucket").length, 10, "10 lava pours");
  // Double-scoop beats each produce exactly two lava_bucket items from one shore approach.
  const lavaScoopBeats = doubleRun.perCall.filter((c) => c.lavaScoopedDelta > 0);
  const doubleScoopBeats = lavaScoopBeats.filter((c) => c.lavaScoopedDelta === 2);
  assert.ok(lavaScoopBeats.length === 5, `2-bucket mode visits the shore 5 times for 10 casts: ${lavaScoopBeats.map((c) => c.lavaScoopedDelta)}`);
  assert.ok(doubleScoopBeats.length === 5, `2-bucket shore approaches scoop two sources in one beat: ${lavaScoopBeats.map((c) => c.lavaScoopedDelta)}`);
  assert.ok(lavaScoopBeats.every((c) => c.lavaScoopedDelta <= 2), "no shore approach scoops more than 2 lava sources");
  assert.equal(double.events.scooped.filter((e) => e.fluid === "lava").length, 10, "10 lava scoops total");
  // Two consecutive casts without a new shore visit: pit only rises on paired approaches.
  let maxPitStep = 0;
  let prevPit = 0;
  for (const call of doubleRun.perCall) {
    maxPitStep = Math.max(maxPitStep, call.pit - prevPit);
    prevPit = call.pit;
  }
  assert.equal(maxPitStep, 2, `a single shore approach may scoop exactly two lava buckets, saw pit jump ${maxPitStep}`);
  const pitJumps = doubleRun.perCall.filter((c, i) => i > 0 && c.pit > doubleRun.perCall[i - 1].pit).length;
  assert.ok(pitJumps <= 5, `2-bucket mode visits the lake <=5 times for 10 casts, saw ${pitJumps}`);
  // Between two scoops the engine pours two obsidians: count the maximum run
  // of cast steps with no new lava scoop between paired pit jumps.
  const castEvents = doubleRun.perCall.filter((c) => /obsidian at /.test(c.message));
  assert.equal(castEvents.length, 10, `10 individual obsidian casts: ${castEvents.length}`);
  // Honest water_bucket recovery after every finished cap: a lost water_bucket
  // must never be confused with the empty bucket left after the lava pour.
  const obsidianBeats = doubleRun.perCall.filter((c) => /obsidian at /.test(c.message));
  assert.ok(obsidianBeats.length >= 10, `10 obsidian beats: ${obsidianBeats.length}`);
  for (const call of obsidianBeats) {
    assert.equal(call.waterBucket, 1, `beat ${call.beat} finished obsidian without a confirmed water_bucket (water=${call.waterBucket}, bucket=${call.bucket})`);
  }

  // Control: 1-bucket mode needs a strictly larger number of shore approaches.
  const single = await setupRealMoldRun({ ...KIT_MOLD, bucket: 1 });
  const singleRun = await driveMoldToCast(single);
  assert.ok(singleRun.litCall, `1-bucket control cast must light: ${singleRun.perCall.slice(-3).map((c) => c.message).join(" | ")}`);
  verifyFullFrame(single, singleRun.litCall.mold, "QA-1A-1bucket");
  const singleScoopBeats = singleRun.perCall.filter((c) => c.lavaScoopedDelta > 0).length;
  const singleScoopTotal = single.events.scooped.filter((e) => e.fluid === "lava").length;
  const doubleScoopVisits = lavaScoopBeats.length;
  assert.equal(singleScoopTotal, 10, `1-bucket control scoops 10 lava sources, saw ${singleScoopTotal}`);
  assert.equal(singleScoopBeats, 10, `1-bucket control visits the shore 10 times, saw ${singleScoopBeats}`);
  assert.ok(doubleScoopVisits < singleScoopBeats, `2-bucket mode strictly fewer shore visits: ${doubleScoopVisits} < ${singleScoopBeats}`);
  assert.equal(single.events.ironUses, 0, "control iron_pickaxe wear === 0");
});

test("[QA-1B] a failing second lava scoop does not hang the shore; the first held lava_bucket is poured and the cast continues", async () => {
  const env = await setupRealMoldRun({ ...KIT_MOLD, bucket: 2 });
  let secondScoopAttempts = 0;
  env.activateHook = async ({ held }) => {
    if (held !== "bucket") return null;
    if (countOf(env.counts, "lava_bucket") >= 1) {
      secondScoopAttempts += 1;
      assert.ok(secondScoopAttempts <= 400, "the engine must not spin forever on a failing second scoop");
      return false; // hostile Paper: the empty-bucket click silently produces no lava_bucket
    }
    return null;
  };
  const run = await driveMoldToCast(env, { maxCalls: 1600 });
  assert.ok(secondScoopAttempts >= 1, `the hostile second-scoop failure was exercised: attempts=${secondScoopAttempts}`);
  assert.ok(run.litCall, `the cast must still light: ${run.perCall.slice(-4).map((c) => c.message).join(" | ")}`);
  verifyFullFrame(env, run.litCall.mold, "QA-1B");
  assert.equal(Number(run.litCall.mold.pit), 10, "10 sources eventually scooped one at a time");
  assert.equal(env.events.ironUses, 0, "iron_pickaxe wear === 0");
  const messages = run.perCall.map((c) => c.message);
  assert.equal(messages.some((line) => /site \d+,\d+,\d+ .*banned|idle beats at site/.test(line)), false, `site must not be banned by the second-scoop failure: ${messages.filter((m) => /banned|idle/.test(m)).join(" | ")}`);
  assert.ok(run.perCall.every((c) => c.lavaBucket <= 1), "the hostile failure must never fabricate a second lava_bucket");
});

// ---------------------------------------------------------------------------
// [QA-1C] equipment.js second-bucket craft gate
// ---------------------------------------------------------------------------
function makeEquipmentFixture({ iron = 6, shield = true, armor = true, lighter = true } = {}) {
  const stacks = [
    item("oak_planks", 6),
    item("stick", 4),
    item("crafting_table", 1),
    item("cobblestone", 64),
    item("stone_pickaxe", 1),
    item("iron_pickaxe", 1),
    item("water_bucket", 1),
    item("bucket", 1),
    item("iron_ingot", iron),
  ];
  if (lighter) stacks.push(item("flint_and_steel", 1));
  else stacks.push(item("flint", 1));
  const slots = Array(46).fill(null);
  let cursor = 9;
  for (const stack of stacks) {
    if (stack.count <= 0) continue;
    slots[cursor] = { ...stack, slot: cursor };
    cursor += 1;
  }
  slots[5] = item("golden_helmet", 1, { slot: 5 });
  if (armor) {
    slots[6] = item("iron_chestplate", 1, { slot: 6 });
    slots[7] = item("iron_leggings", 1, { slot: 7 });
  } else {
    slots[6] = item("iron_chestplate", 1, { slot: 6 });
  }
  if (shield) slots[45] = item("shield", 1, { slot: 45 });
  const bot = new EventEmitter();
  bot.username = "m2b3-qa-equip";
  bot.registry = registry;
  bot.version = "1.21.1";
  bot.entity = { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), effects: {}, isValid: true };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld" };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 4000, age: 1 };
  bot.inventory = {
    slots,
    items() { return slots.filter((entry, idx) => entry && ![5, 6, 7, 8, 45].includes(idx)); },
    count(name) { return this.items().reduce((sum, entry) => sum + (entry.name === name ? Number(entry.count) || 0 : 0), 0); },
    remove(name, count) {
      let left = count;
      for (let idx = 9; idx < 45 && left > 0; idx += 1) {
        const entry = slots[idx];
        if (!entry || entry.name !== name) continue;
        const take = Math.min(left, Number(entry.count) || 0);
        entry.count -= take;
        left -= take;
        if (entry.count <= 0) slots[idx] = null;
      }
      return count - left;
    },
  };
  bot.blockAt = () => ({ name: "air", boundingBox: "empty", skyLight: 15 });
  bot.heldItem = null;
  bot.equip = async (entry, dest) => { if (dest === "hand") bot.heldItem = entry; return true; };
  const items = stacks.filter((s) => s.count > 0).map((s) => ({ ...s, maxDurability: registry.itemsByName[s.name]?.maxDurability ?? 0, durabilityUsed: 0 }));
  const snapshot = {
    hp: 20,
    dimension: "minecraft:overworld",
    armor: {
      points: armor ? 14 : 9,
      slots: {
        head: slots[5], torso: slots[6], legs: slots[7] || null, feet: null,
      },
      shieldOffhand: shield,
      hasGoldHelmet: true,
    },
    inventory: { foodPoints: 18, items },
  };
  const actions = [];
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b3-qa-equip");
  const ctx = {
    bot, state: {}, control, token, snapshot,
    mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
    log: () => {},
    executeAction: async (_b, action) => {
      actions.push(action);
      if (action.type === "craft") {
        const cost = action.item === "bucket" ? 3 : 0;
        if (cost > 0 && bot.inventory.count("iron_ingot") >= cost) {
          bot.inventory.remove("iron_ingot", cost);
          const remain = bot.inventory.count("bucket");
          const existing = slots.find((s) => s && s.name === "bucket");
          if (existing) existing.count += action.count || 1;
          else {
            const free = slots.findIndex((s, i) => !s && i >= 9 && i < 45);
            slots[free] = item("bucket", action.count || 1, { slot: free });
          }
          void remain;
        }
        return { ok: true, message: `crafted ${action.item}` };
      }
      if (action.type === "equip") return { ok: true, message: "equipped" };
      return { ok: true, message: `${action.type} ok` };
    },
  };
  return { bot, ctx, actions, snapshot, control, token };
}

test("[QA-1C] the second bucket is crafted only when the full kit is ready and >=3 iron remain; otherwise no bucket craft and no iron theft/mining", async () => {
  {
    const fx = makeEquipmentFixture({ iron: 5 });
    const result = await equipmentStep(fx.bot, fx.ctx);
    fx.control.release(fx.token);
    assert.equal(result.reason, "supply-bucket", `ready kit + 5 iron crafts the second bucket: ${result.reason}: ${result.message}`);
    assert.equal(fx.bot.inventory.count("bucket"), 2, "a second empty bucket entered the bag");
    assert.equal(fx.bot.inventory.count("iron_ingot"), 2, "exactly 3 iron spent on the bucket");
    assert.equal(fx.actions.some((a) => a.type === "craft" && a.item === "bucket"), true, "one bucket craft action");
    assert.equal(fx.actions.some((a) => a.type === "mine" || a.type === "collect"), false, "no mining launched for a present second bucket");
  }
  {
    const fx = makeEquipmentFixture({ iron: 2 });
    const beforeCount = fx.bot.inventory.items().length;
    const result = await equipmentStep(fx.bot, fx.ctx);
    fx.control.release(fx.token);
    assert.equal(result.reason, "equipment-ready", `with 2 iron the kit is ready without a second bucket: ${result.reason}: ${result.message}`);
    assert.equal(fx.actions.length, 0, `no craft/mine action may run with <3 spare iron: ${JSON.stringify(fx.actions)}`);
    assert.equal(fx.bot.inventory.count("iron_ingot"), 2, "iron is not stolen");
    assert.equal(fx.bot.inventory.count("bucket"), 1, "the extra bucket is not crafted");
    assert.ok(fx.bot.inventory.items().length === beforeCount);
  }
  for (const [label, opts] of [["shield missing", { shield: false, iron: 8 }], ["armor missing", { armor: false, iron: 8 }], ["lighter missing", { lighter: false, iron: 8 }]]) {
    const fx = makeEquipmentFixture(opts);
    const result = await equipmentStep(fx.bot, fx.ctx);
    fx.control.release(fx.token);
    assert.ok(result && typeof result === "object", `${label}: equipmentStep returns a stage result`);
    assert.equal(fx.actions.some((a) => a.type === "craft" && a.item === "bucket"), false, `${label}: the extra bucket must not be crafted: ${JSON.stringify(fx.actions)}`);
    assert.equal(fx.bot.inventory.count("bucket"), 1, `${label}: bucket count stays 1`);
    assert.equal(fx.bot.inventory.count("iron_ingot"), opts.iron, `${label}: spare iron is not spent on a bucket`);
  }
});

// ---------------------------------------------------------------------------
// [QA-2] water_bucket lost on the 2nd cap + three deep-water/unsafe-footing
// refusals on the real chunks; honest inventory retry; dry-shore refill; same
// site; then the water dead-end and hot-footing subcases.
// ---------------------------------------------------------------------------
function aimedFluidCell(from, dir, range, world) {
  if (!dir) return null;
  const { RaycastIterator } = prismarineWorldFactory.iterators;
  const iter = new RaycastIterator(from, dir, range);
  let pos = from;
  while (pos) {
    const cell = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const block = world.getBlock(cell);
    if (block) {
      if (isLavaSourceBlock(block) || isWaterSourceBlock(block)) return { name: block.name, x: cell.x, y: cell.y, z: cell.z };
      if (block.boundingBox === "block" && block.name !== "nether_portal") return null;
    }
    pos = iter.next();
  }
  return null;
}

function siteOf(mold) {
  return { ox: mold.ox, oy: mold.oy, oz: mold.oz, axis: mold.axis, front: mold.front };
}

function placeWaterForDistantRefill(env, mold) {
  const bot = env.bot;
  const me = bot.entity.position;
  const bx = Math.floor(me.x), by = Math.floor(me.y), bz = Math.floor(me.z);
  const candidates = [];
  for (let dx = -12; dx <= 12; dx += 1) for (let dz = -12; dz <= 12; dz += 1) for (let dy = -2; dy <= 3; dy += 1) {
    const x = bx + dx, y = by + dy, z = bz + dz;
    const dist = Math.hypot(x + 0.5 - me.x, z + 0.5 - me.z);
    if (dist < 6 || dist > 9.5) continue;
    const at = worldBlockAt(env.world, x, y, z);
    const below = worldBlockAt(env.world, x, y - 1, z);
    if (!at || !/^(air|cave_air|short_grass|tall_grass)$/.test(at.name)) continue;
    if (!below || below.boundingBox !== "block" || /^(water|lava|flowing_water|flowing_lava)$/.test(below.name)) continue;
    let hasStance = false;
    for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (worldSurfaceStandable(env.world, x + ox, y, z + oz)) { hasStance = true; break; }
    }
    if (!hasStance) continue;
    candidates.push({ x, y, z, dist });
  }
  candidates.sort((a, b) => a.dist - b.dist);
  const pick = candidates[0];
  if (!pick) return null;
  setBlockOnWorld(env.world, pick.x, pick.y, pick.z, WATER);
  env.fluids.water.push(new Vec3(pick.x, pick.y, pick.z));
  return pick;
}

function assertDryFooting(env, event, label) {
  const wet = (name) => /^(water|flowing_water|lava|flowing_lava|magma_block|fire|soul_fire)$/.test(String(name || ""));
  assert.equal(wet(event.feet), false, `${label}: bot must never stand in water/hot fluid (feet=${event.feet})`);
  assert.equal(wet(event.under), false, `${label}: bot must never stand over water/hot fluid (under=${event.under})`);
}

test("[QA-2] water_bucket lost on the 2nd cap + 3 deep-water refusals keeps the site, refills only from dry shore with honest inventory retry and completes 10/10 + 6/6", async () => {
  const env = await setupRealMoldRun({ ...KIT_MOLD, bucket: 1, water_bucket: 1 });
  let firstObsidian = null;
  for (let beat = 0; beat < 900; beat += 1) {
    const call = await moldCall(env);
    if (/obsidian at /.test(String(call.message || ""))) { firstObsidian = call; break; }
    assert.equal(call.declined, undefined, `real lake must not decline before first cast: ${call.message}`);
  }
  assert.ok(firstObsidian, "the first obsidian must be cast before the hostile injection");
  assert.ok(env.state._lavaMold, "active mold exists after the first obsidian");
  const original = siteOf(env.state._lavaMold);
  const originalObsidianCells = [];
  for (const [u, v] of MOLD_RING_UV) {
    const p = moldCellAtForTest(env.state._lavaMold, u, v, 0);
    if (worldBlockAt(env.world, p.x, p.y, p.z)?.name === "obsidian") originalObsidianCells.push({ x: p.x, y: p.y, z: p.z });
  }
  assert.ok(originalObsidianCells.length >= 1, "at least one cast obsidian must exist before the water loss");

  // Hostile #19B Attempt #2: the cap consumed the water_bucket and left only
  // the empty bucket in the bag.
  env.counts.set("water_bucket", 0);
  env.counts.set("bucket", countOf(env.counts, "bucket") + 1);
  if (env.bot.held === "water_bucket") env.bot.held = "bucket";
  assert.equal(countOf(env.counts, "bucket") >= 1, true, "an empty bucket remains for refill");
  const placedWater = placeWaterForDistantRefill(env, env.state._lavaMold);
  assert.ok(placedWater, "a real water source must exist beyond direct reach for the refill approach");

  let refusals = 0;
  const refusalLog = [];
  const refusalMessages = ["deep water", "deep water — unsafe footing", "deep water"];
  let silentWaterDrops = 0;
  let waterScoopAttempts = 0;
  const badReports = [];
  env.gotoHook = async (action) => {
    if (!env.state._lavaMold || countOf(env.counts, "water_bucket") > 0) return null;
    const foot = worldBlockAt(env.world, action.x, action.y, action.z);
    const head = worldBlockAt(env.world, action.x, action.y + 1, action.z);
    const under = worldBlockAt(env.world, action.x, action.y - 1, action.z);
    const wet = (name) => /^(water|flowing_water|lava|flowing_lava|magma_block|fire|soul_fire)$/.test(String(name || ""));
    assert.equal(wet(foot?.name), false, `refill goto target must be dry, got ${foot?.name} at ${action.x},${action.y},${action.z}`);
    assert.equal(wet(head?.name), false, `refill goto head cell must be dry, got ${head?.name}`);
    assert.equal(wet(under?.name), false, `refill goto floor must be dry, got ${under?.name}`);
    if (refusals < 3) {
      const message = refusalMessages[refusals];
      refusalLog.push({ message, x: action.x, y: action.y, z: action.z, timeoutMs: action.timeoutMs });
      refusals += 1;
      return { ok: false, message };
    }
    return null;
  };
  env.activateHook = async ({ held, from, dir }) => {
    if (held !== "bucket") return null;
    const aimed = aimedFluidCell(from, dir, 4.5, env.world);
    if (aimed?.name === "water") {
      waterScoopAttempts += 1;
      if (silentWaterDrops < 1) {
        silentWaterDrops += 1;
        return false; // Paper delivered no water_bucket on the first click
      }
    }
    return null;
  };

  let finalLit = null;
  let maxGotoBudget = 0;
  let beatsAfterLoss = 0;
  let siteChanged = 0;
  try {
    for (let beat = 0; beat < 900; beat += 1) {
      const call = await moldCall(env);
      beatsAfterLoss += 1;
      maxGotoBudget = Math.max(maxGotoBudget, env.ctx.gotoBudget.count);
      const message = String(call.message || "");
      if (countOf(env.counts, "water_bucket") === 0 && /refilled water_bucket|water recovered|water cap placed|obsidian at /.test(message)) {
        badReports.push({ beat, message, water: countOf(env.counts, "water_bucket") });
      }
      if (env.state._lavaMold) {
        if (JSON.stringify(siteOf(env.state._lavaMold)) !== JSON.stringify(original)) {
          siteChanged += 1;
          assert.fail(`beat ${beat}: site changed after water loss: ${JSON.stringify(siteOf(env.state._lavaMold))} vs ${JSON.stringify(original)}`);
        }
      }
      assert.equal(/site \d+,\d+,\d+ .*failed|— banned|banned after/.test(message), false, `beat ${beat}: site was banned after water loss: ${message}`);
      if (call.lit) { finalLit = call; break; }
    }
  } finally {
    // nothing to restore; the assertions below own the verdict
  }
  const finalMold = finalLit?.mold;
  assert.ok(finalLit, "the cast must finish on the preserved site after the refill");
  assert.equal(refusals, 3, `three consecutive deep-water/unsafe-footing refusals were exercised: ${JSON.stringify(refusalLog)}`);
  assert.equal(refusalLog.every((r) => /deep water|unsafe footing/.test(r.message)), true, "every refusal carries a deep-water/unsafe-footing reason");
  assert.equal(silentWaterDrops, 1, "the first water click was silently dropped");
  assert.ok(waterScoopAttempts >= 2, `the honest water_bucket hasItem retry ran: ${waterScoopAttempts}`);
  assert.equal(badReports.length, 0, `no false success report while water_bucket was absent: ${JSON.stringify(badReports)}`);
  assert.equal(siteChanged, 0, "the mold site never moved");
  assert.equal(env.state._lavaMold, undefined, "the finished mold was cleared by the lit frame");
  assert.deepEqual(siteOf(finalMold), original, "the final frame is the original site (ox,oy,oz,axis,front preserved)");
  for (const cell of originalObsidianCells) {
    assert.equal(worldBlockAt(env.world, cell.x, cell.y, cell.z)?.name, "obsidian", `earlier obsidian ${cell.x},${cell.y},${cell.z} survived the refusals and refill`);
  }
  assert.equal(fixtureSafeBefore(env, originalObsidianCells), true, "obsidian cells intact before full frame verification");
  for (const event of env.events.activate) assertDryFooting(env, event, "QA-2 refill/cap click");
  assert.equal(maxGotoBudget <= 2, true, `gotoBudget stayed <= 2 per beat, saw ${maxGotoBudget}`);
  assert.equal(Number(finalMold.wet), 10, "10 water caps placed");
  assert.equal(Number(finalMold.pit), 10, "10 real lava scoops");
  verifyFullFrame(env, finalMold, "QA-2");
  assert.equal(env.events.ironUses, 0, "iron_pickaxe wear === 0");
  assert.ok(beatsAfterLoss < 900, "the refill did not spin indefinitely");
});

function fixtureSafeBefore(env, cells) {
  return cells.every((cell) => worldBlockAt(env.world, cell.x, cell.y, cell.z)?.name === "obsidian");
}

test("[QA-2 hot-footing] magma_block / fire footing is still unsafe and must be stepped off before an active mold cast", async () => {
  const asyncWorld = new World(null, null);
  const world = asyncWorld.sync;
  for (let cx = -1; cx <= 1; cx += 1) for (let cz = -1; cz <= 1; cz += 1) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) {
      chunk.setBlockStateId({ x, y: 63, z }, STONE);
      chunk.setBlockStateId({ x, y: 64, z }, 0);
      chunk.setBlockStateId({ x, y: 65, z }, 0);
    }
    asyncWorld.setLoadedColumn(cx, cz, chunk);
  }
  setBlockOnWorld(world, 8, 63, 8, MAGMA);
  const env = makeMoldHarness({
    world, fluids: { lava: [], water: [] },
    position: [8.5, 64, 8.5],
    inventory: { ...KIT_MOLD, bucket: 1, water_bucket: 1 },
  });
  env.bot.state = env.state = {
    _lavaMold: { ox: 8, oy: 64, oz: 8, axis: "x", front: 1, i: 0, wet: 0, pit: 0, steps: [] },
    _lavaMoldPausedUntil: Date.now() + 60000,
  };
  const stage = createOverworldPortalStage();
  const result = await stage.step(env.bot, {
    planner: { id: "goal-planner" },
    bot: env.bot,
    state: env.state,
    control: null,
    token: null,
    mcData: env.ctx?.mcData || { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
    log: (line) => env.logs.push(String(line)),
    phase: "diamond",
    snapshot: { dimension: "minecraft:overworld" },
    refreshSnapshot: () => ({ dimension: "minecraft:overworld" }),
    executeAction: env.executeAction,
  });
  assert.equal(result?.reason, "cast-unsafe-footing", `a magma_block floor must be stepped off before casting: ${result?.reason}: ${result?.message}`);
  assert.ok(env.events.goto.length >= 1, "stepOffDanger issued a real dry goto");
  const dest = env.events.goto[0];
  assert.equal(worldBlockAt(world, dest.x, dest.y - 1, dest.z)?.name !== "magma_block", true, "the step-off destination is not magma");
});

test("[QA-2 dead-end water] when every dry refill source is unavailable the engine must not wait on the same site forever toward STALL_DETECTED", async () => {
  const env = await setupRealMoldRun({ ...KIT_MOLD, bucket: 1, water_bucket: 1 });
  let firstObsidian = null;
  for (let beat = 0; beat < 900; beat += 1) {
    const call = await moldCall(env);
    if (/obsidian at /.test(String(call.message || ""))) { firstObsidian = call; break; }
  }
  assert.ok(firstObsidian, "first obsidian cast before the dead-end injection");
  const original = siteOf(env.state._lavaMold);
  env.counts.set("water_bucket", 0);
  env.counts.set("bucket", countOf(env.counts, "bucket") + 1);
  if (env.bot.held === "water_bucket") env.bot.held = "bucket";
  // No water source within the refill search radius, and every approach is a
  // real deep-water refusal: there is no dry-shore water to reach.
  const me = env.bot.entity.position;
  const keptWater = [];
  for (const cell of env.fluids.water) {
    if (Math.hypot(cell.x - me.x, cell.z - me.z) <= 30) setBlockOnWorld(env.world, cell.x, cell.y, cell.z, 0);
    else keptWater.push(cell);
  }
  env.fluids.water.length = 0;
  env.fluids.water.push(...keptWater);
  env.gotoHook = null;
  const stage = createOverworldPortalStage();
  const checkpoints = [];
  let firstWaitBeat = -1;
  let waitsWithoutEscalation = 0;
  let maxWaitsWithoutEscalation = 0;
  let moved = false;
  let banned = false;
  let siteChanged = false;
  for (let beat = 0; beat < 16; beat += 1) {
    const beforePos = { x: env.bot.entity.position.x, y: env.bot.entity.position.y, z: env.bot.entity.position.z };
    const result = await stage.step(env.bot, {
      planner: { id: "goal-planner" },
      bot: env.bot,
      state: env.state,
      control: null,
      token: null,
      mcData: env.ctx.mcData,
      log: (line) => env.logs.push(String(line)),
      phase: "diamond",
      snapshot: { dimension: "minecraft:overworld" },
      refreshSnapshot: () => ({ dimension: "minecraft:overworld" }),
      executeAction: env.executeAction,
    });
    const pos = env.bot.entity.position;
    const beatMoved = Math.hypot(pos.x - beforePos.x, pos.y - beforePos.y, pos.z - beforePos.z) > 0.25;
    if (beatMoved) moved = true;
    if (!env.state._lavaMold || (env.state._lavaMold && JSON.stringify(siteOf(env.state._lavaMold)) !== JSON.stringify(original) && beat >= firstWaitBeat && firstWaitBeat >= 0)) siteChanged = true;
    if (/ban|re-sit|relocat|abandon/i.test(String(result?.message || ""))) banned = true;
    const isStuckWaterWait = result?.status === "waiting" && result?.reason === "cast-water-refill";
    if (isStuckWaterWait) {
      if (firstWaitBeat < 0) firstWaitBeat = beat;
      if (!beatMoved && !banned && !siteChanged) waitsWithoutEscalation += 1;
    } else {
      waitsWithoutEscalation = 0;
    }
    if (firstWaitBeat >= 0) maxWaitsWithoutEscalation = Math.max(maxWaitsWithoutEscalation, waitsWithoutEscalation);
    checkpoints.push({ beat, status: result?.status, reason: result?.reason, moved: beatMoved, message: String(result?.message || "").slice(0, 120) });
  }
  assert.ok(firstWaitBeat >= 0, `the dead-end water refill settled into cast-water-refill: ${JSON.stringify(checkpoints)}`);
  assert.ok(
    siteChanged || banned || moved && maxWaitsWithoutEscalation < 6 || (firstWaitBeat >= 0 && checkpoints.some((c, i) => i > firstWaitBeat && c.status !== "waiting")),
    `dead-end water must escalate instead of repeating identical stationary cast-water-refill waits toward STALL_DETECTED: firstWait=${firstWaitBeat} maxWaits=${maxWaitsWithoutEscalation} checkpoints=${JSON.stringify(checkpoints.slice(Math.max(0, firstWaitBeat), firstWaitBeat + 8))}`
  );
});

// ---------------------------------------------------------------------------
// [QA-3] rear phantom dive (yawDelta -170 deg) + concurrent _ensureGear
// ---------------------------------------------------------------------------
function virtualClock(startMs = 1_800_000_000_000) {
  const realNow = Date.now;
  let now = startMs;
  Date.now = () => now;
  return { advance(ms) { now += ms; }, now() { return now; }, restore() { Date.now = realNow; } };
}

function makeFlatCombatWorld() {
  const asyncWorld = new World(null, null);
  const world = asyncWorld.sync;
  for (let cx = -2; cx <= 4; cx += 1) for (let cz = -2; cz <= 4; cz += 1) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId({ x, y: 63, z }, STONE);
    asyncWorld.setLoadedColumn(cx, cz, chunk);
  }
  return world;
}

function makeCombatBot({ world, position = [8.5, 64, 8.5], inventory = [], offhand = null, held = null, entities = {} }) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let invSlot = 9;
  for (const entry of inventory) { while (invSlot < 45 && slots[invSlot]) invSlot += 1; if (invSlot >= 45) break; slots[invSlot] = { ...entry, slot: invSlot }; invSlot += 1; }
  if (offhand) slots[45] = { ...offhand, slot: 45 };
  bot.username = "m2b3-qa-combat";
  bot.entity = {
    id: 1000, name: "player", type: "player", position: new Vec3(...position), velocity: new Vec3(0, 0, 0),
    onGround: true, yaw: 0, pitch: 0, height: 1.8, eyeHeight: 1.6, effects: {}, isValid: true,
  };
  bot.entities = { 1000: bot.entity, ...entities };
  bot.game = { dimension: "minecraft:overworld" };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 18000, age: 1 };
  bot.quickBarSlot = 0;
  bot.heldItem = held ? { ...held, slot: 0 } : null;
  bot.inventory = {
    slots,
    items() { return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx)); },
    count(name) { return slots.reduce((sum, it) => sum + (it?.name === name ? Number(it.count) || 0 : 0), 0); },
  };
  bot.blockAt = (pos) => worldBlockAt(world, pos.x, pos.y, pos.z) || { name: "air", boundingBox: "empty" };
  bot.findBlock = () => null;
  bot.players = {};
  bot.states = {};
  bot.slotChanges = [];
  bot.actives = [];
  bot.setControlState = (key, value) => { bot.states[key] = value; };
  bot.clearControlStates = () => { for (const key of Object.keys(bot.states)) bot.states[key] = false; };
  bot.look = async (yaw, pitch = 0, force = false) => {
    const change = yaw - Number(bot.entity.yaw);
    bot.entity.yaw = yaw;
    bot.entity.pitch = pitch;
    bot.lookLog = bot.lookLog || [];
    bot.lookLog.push({ yaw, pitch, force, change, at: Date.now() });
    if (bot.onLook) await bot.onLook({ yaw, pitch, change });
  };
  bot.lookAt = async (point) => {
    const delta = point.minus(bot.entity.position.offset(0, bot.entity.eyeHeight || 1.6, 0));
    const yaw = Math.atan2(-delta.x, -delta.z);
    const ground = Math.hypot(delta.x, delta.z);
    const pitch = Math.atan2(delta.y, ground);
    bot.lookAtLog = bot.lookAtLog || [];
    bot.lookAtLog.push({ x: point.x, y: point.y, z: point.z, yaw, pitch, at: Date.now() });
    if (bot.onLookAt) await bot.onLookAt({ point, yaw, pitch });
    await bot.look(yaw, pitch, true);
  };
  bot.activateItem = async (offhand = true) => {
    bot.activations = (bot.activations || 0) + 1;
    bot.actives.push({ offhand, at: Date.now(), held: bot.heldItem?.name || null });
  };
  bot.deactivateItem = () => {
    bot.deactivations = (bot.deactivations || 0) + 1;
    bot.deactivateLog = bot.deactivateLog || [];
    bot.deactivateLog.push(Date.now());
  };
  bot.consume = async () => {};
  bot.attack = async (target) => {
    bot.attacks = bot.attacks || [];
    bot.attacks.push({ id: target.id, at: Date.now(), dist: bot.entity.position.distanceTo(target.position), weapon: bot.heldItem?.name || null });
    if (bot.onAttack) bot.onAttack(target);
  };
  bot.equip = async (equipItem, dest) => {
    bot.equips = bot.equips || [];
    bot.equips.push({ name: equipItem?.name, dest, at: Date.now() });
    if (dest === "hand") {
      const from = bot.heldItem?.name || null;
      bot.heldItem = { ...equipItem, slot: bot.quickBarSlot };
      bot.slotChanges.push({ from, to: equipItem?.name, at: Date.now(), dest });
    }
    if (dest === "off-hand") slots[45] = { ...equipItem, slot: 45 };
    return true;
  };
  bot.toss = async () => {};
  bot.tossStack = async () => {};
  bot.pathfinder = { goal: null, setGoal(goal) { this.goal = goal; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } };
  return bot;
}

function yawDeltaDegTo(bot, targetPos) {
  const me = bot.entity.position;
  const want = Math.atan2(me.x - targetPos.x, me.z - targetPos.z);
  const delta = Math.atan2(Math.sin(want - Number(bot.entity.yaw)), Math.cos(want - Number(bot.entity.yaw))) * 180 / Math.PI;
  return { deg: delta, abs: Math.abs(delta) };
}

test("[QA-3] rear phantom dive (yawDelta -170) with concurrent _ensureGear: shield warms >=250ms, faces within 45deg, zero bites, zero foreign slotChange, sword counter on >=625ms cooldown, kill <=3 dives, high circling phantom stops nothing", async () => {
  const world = makeFlatCombatWorld();
  const botRef = { entity: { position: new Vec3(8.5, 64, 8.5) } };
  const startHorizontal = Math.sqrt(14 * 14 - 9 * 9);
  const phantom = {
    id: 951, name: "phantom", type: "mob", kind: "Hostile mobs",
    position: new Vec3(8.5, 64 + 9, 8.5 - startHorizontal),
    velocity: new Vec3(0, -1, 0), hp: 20, height: 0.5, isValid: true,
    _home: new Vec3(8.5, 64 + 9, 8.5 - startHorizontal),
  };
  const bot = makeCombatBot({
    world,
    entities: { 951: phantom },
    inventory: [item("iron_sword"), item("stone_pickaxe"), item("cobblestone", 64)],
    offhand: item("shield"),
    held: item("stone_pickaxe"),
  });
  const yawTo = Math.atan2(bot.entity.position.x - phantom.position.x, bot.entity.position.z - phantom.position.z);
  bot.entity.yaw = yawTo + (170 * Math.PI / 180); // yawDelta = want - prev = -170 deg
  bot.onAttack = (target) => {
    target.hp = Math.max(0, (Number(target.hp) || 20) - 7);
    if (target.hp <= 0) delete bot.entities[target.id];
  };
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = virtualClock();
  const dt = 50;
  let phase = "dive";
  let bites = 0, missed = 0, blockedBites = 0, dives = 0;
  let firstBlockAt = null;
  let firstAttackYaw = null;
  const foreignSlotChanges = [];
  const contactLog = [];
  let gearInjected = false;
  let seenSlotChanges = 0;
  // Reproduce the 11:55:09 race: a foreign _ensureGear runs while the dive is
  // active and the shield has not yet been raised.
  bot.onLookAt = async () => {
    if (!gearInjected && phase === "dive") {
      gearInjected = true;
      await reflex._ensureGear(true, phantom);
      await flush();
    }
  };
  try {
    for (let i = 0; i < 400 && phantom.hp > 0; i += 1) {
      clock.advance(dt);
      const tickPromise = reflex._tickImpl();
      let gearPromise = Promise.resolve();
      if (i === 0 && phase === "dive") {
        gearPromise = reflex._ensureGear(true, phantom);
      }
      await Promise.all([tickPromise, gearPromise]);
      await flush();
      // Record any mainhand slot change while the phantom is still closing
      // (not in the receding/climb phase).
      const receding = phase === "up" || Number(phantom.velocity?.y ?? 0) > 0.05;
      for (const change of bot.slotChanges.slice(seenSlotChanges)) {
        if (!receding && change.from !== change.to) foreignSlotChanges.push({ ...change, at: change.at, dist: phantom.position.distanceTo(bot.entity.position) });
      }
      seenSlotChanges = bot.slotChanges.length;
      if (phantom.hp <= 0) break;
      const dist = phantom.position.distanceTo(bot.entity.position);
      if (phase === "dive") {
        if (dist <= 1.2 + 0.15) {
          bites += 1; dives += 1;
          const warm = reflex._blocking === true && Date.now() - Number(reflex._shieldUpAt || 0) >= 250;
          const yaw = yawDeltaDegTo(bot, phantom.position);
          const stopsAfterRaise = (bot.deactivateLog || []).filter((t) => t > Number(reflex._shieldUpAt || 0) && t <= Date.now()).length;
          const slotAfterRaise = bot.slotChanges.filter((c) => c.at > Number(reflex._shieldUpAt || 0) && c.at <= Date.now() && c.from !== c.to).length;
          const valid = warm && yaw.abs <= 45 && stopsAfterRaise === 0 && slotAfterRaise === 0;
          contactLog.push({ at: Date.now(), dist: +dist.toFixed(2), warm, yaw: +yaw.deg.toFixed(1), stopsAfterRaise, slotAfterRaise, blocking: reflex._blocking, upAt: reflex._shieldUpAt });
          if (valid) {
            blockedBites += 1;
            if (firstBlockAt == null) firstBlockAt = Date.now();
          } else {
            missed += 1;
            bot.health -= 3;
          }
          phase = "up";
          phantom.velocity = new Vec3(0, 16, 0);
          continue;
        }
        const target = new Vec3(bot.entity.position.x, bot.entity.position.y + 1.5, bot.entity.position.z);
        const dir = target.clone().subtract(phantom.position);
        const len = dir.norm() || 1;
        const step = dir.scale((16 * dt / 1000) / len);
        phantom.position = phantom.position.clone().add(step);
        phantom.velocity = step.clone().scale(1000 / dt);
      } else {
        const stepY = 16 * dt / 1000;
        phantom.position = new Vec3(phantom.position.x, phantom.position.y + stepY, phantom.position.z);
        phantom.velocity = new Vec3(0, 16, 0);
        if (phantom.position.distanceTo(bot.entity.position) > 7) {
          phase = "dive";
          phantom.position = phantom._home.clone();
          phantom.velocity = new Vec3(0, -1, 0);
        }
      }
    }
  } finally {
    clock.restore();
  }
  const attacks = (bot.attacks || []).filter((a) => a.id === 951);
  assert.ok(bot.lookAtLog && bot.lookAtLog.length >= 1, "the rear dive took the instant lookAt snap");
  assert.equal(foreignSlotChanges.length, 0, `foreign mainhand slotChange during a live dive: ${JSON.stringify(foreignSlotChanges)}`);
  assert.equal(missed, 0, `zero missed bites; hp=${bot.health} contacts=${JSON.stringify(contactLog)}`);
  assert.equal(blockedBites, bites, `all bites blocked (${blockedBites}/${bites})`);
  assert.equal(bot.health, 20, "bot hp stays 20");
  assert.ok(attacks.length >= 1, "the iron_sword landed a real counter-swing");
  assert.equal(attacks.every((a) => a.weapon === "iron_sword"), true, `all counter-swings use iron_sword: ${JSON.stringify(attacks)}`);
  for (let i = 1; i < attacks.length; i += 1) {
    assert.ok(attacks[i].at - attacks[i - 1].at >= 625, `counter-swing cooldown ${attacks[i].at - attacks[i - 1].at}ms >= 625ms`);
  }
  assert.ok(firstBlockAt != null, "a real block occurred");
  assert.ok(attacks[0].at >= firstBlockAt, `first counter-swing (${attacks[0].at}) occurs strictly after the rear block/turn (${firstBlockAt})`);
  assert.ok(attacks.every((a) => a.at >= firstBlockAt), "every counter-attack follows the block/turn");
  assert.equal(phantom.hp, 0, `phantom killed by counter-swings (dives=${dives})`);
  assert.ok(dives <= 3, `phantom killed within <=3 dives: ${dives}`);
  assert.equal(reflex._blocking, false, "shield lowered after the phantom flew up");

  // High circling phantom at dist 13m, |vy| <= 0.08: the march must not stop.
  const world2 = makeFlatCombatWorld();
  const hy = 6;
  const hRadius = Math.sqrt(13 * 13 - hy * hy);
  const high = {
    id: 702, name: "phantom", type: "mob", kind: "Hostile mobs",
    position: new Vec3(8.5 + hRadius, 64 + hy, 8.5),
    velocity: new Vec3(0, 0.05, 0), hp: 20, height: 0.5, isValid: true, _angle: 0, _vy: 0.05,
  };
  const bot2 = makeCombatBot({ world: world2, entities: { 702: high }, inventory: [item("iron_sword")], offhand: item("shield"), held: item("iron_sword") });
  const reflex2 = new CombatReflex({ bot: bot2, cfg: { engageDistance: 20 }, log: () => {} });
  const clock2 = virtualClock();
  const marchGoal = { x: 30, z: 8.5 };
  bot2.pathfinder.goal = marchGoal;
  bot2.setControlState("forward", true);
  let stopped = 0;
  let blockingTicks = 0;
  try {
    for (let i = 0; i < 100; i += 1) {
      high._angle += 0.25 / hRadius;
      high._vy = Math.max(-0.08, Math.min(0.08, high._angle % 0.5 > 0.25 ? 0.05 : -0.05));
      high.position = new Vec3(
        bot2.entity.position.x + Math.cos(high._angle) * hRadius,
        64 + hy + high._vy * 0.05,
        bot2.entity.position.z + Math.sin(high._angle) * hRadius
      );
      high.velocity = new Vec3(-Math.sin(high._angle) * 0.25, high._vy, Math.cos(high._angle) * 0.25);
      clock2.advance(dt);
      await reflex2._tickImpl();
      await flush();
      if (bot2.pathfinder.goal !== marchGoal || bot2.states.forward !== true || reflex2.shouldYield()) stopped += 1;
      if (reflex2._blocking) blockingTicks += 1;
    }
  } finally {
    clock2.restore();
  }
  assert.equal(stopped, 0, `high circling phantom never stops the march: stopped=${stopped}`);
  assert.equal(blockingTicks, 0, `no shield takeover for the high circling phantom: blockingTicks=${blockingTicks}`);
});

// ---------------------------------------------------------------------------
// [QA-4] frontier scout scoring against the real split3 bay / hills
// ---------------------------------------------------------------------------
let regionWorldCache = null;
function loadRegionWorld() {
  if (regionWorldCache) return regionWorldCache;
  const buffer = fs.readFileSync(CHECKPOINT_REGION);
  const columns = new Map();
  const stateIdOf = (entry) => {
    const name = String(entry.Name.value).replace(/^minecraft:/, "");
    const props = entry.Properties
      ? Object.fromEntries(Object.entries(entry.Properties.value).map(([key, value]) => [key, value.value]))
      : {};
    const block = Block.fromProperties(name, props, 0);
    if (!block) throw new Error(`unknown block in the region: ${name}`);
    return block.stateId;
  };
  const loadColumn = (cx, cz) => {
    const key = `${cx},${cz}`;
    if (columns.has(key)) return columns.get(key);
    const index = (cx & 31) + (cz & 31) * 32;
    const offset = buffer.readUIntBE(index * 4, 3) * 4096;
    if (!offset) { columns.set(key, null); return null; }
    const length = buffer.readUInt32BE(offset);
    const compression = buffer[offset + 4];
    const data = buffer.subarray(offset + 5, offset + 4 + length);
    const raw = compression === 1 ? zlib.gunzipSync(data) : compression === 2 ? zlib.inflateSync(data) : data;
    const { value } = prismarineNbt.parseUncompressed(raw, "big");
    const column = new Chunk({ minY: -64, worldHeight: 384 });
    for (const section of value.sections.value.value) {
      const sy = Number(section.Y.value);
      const states = section.block_states?.value;
      if (!states) continue;
      const palette = states.palette.value.value.map(stateIdOf);
      const chunkSection = palette.length === 1
        ? Chunk.section.fromLocalPalette({ palette, data: null })
        : Chunk.section.fromLocalPalette({
          palette,
          data: bitArrayFactory.fromLongArray(states.data.value, Math.max(4, Math.ceil(Math.log2(palette.length)))),
        });
      column.sections[sy + 4] = chunkSection;
      if (section.SkyLight) {
        try { column._loadSkyLightNibbles(sy, Buffer.from(section.SkyLight.value)); } catch { /* dark stays dark */ }
      }
    }
    columns.set(key, column);
    return column;
  };
  for (let cx = 0; cx <= 20; cx += 1) for (let cz = 0; cz <= 20; cz += 1) loadColumn(cx, cz);
  const lava = [];
  const water = [];
  const lavaState = registry.blocksByName.lava.defaultState;
  const waterState = registry.blocksByName.water.defaultState;
  for (const [key, column] of columns) {
    if (!column) continue;
    const [cx, cz] = key.split(",").map(Number);
    for (const [sy, section] of column.sections.entries()) {
      if (!section || typeof section.get !== "function") continue;
      const baseY = -64 + sy * 16;
      if (baseY < 30 || baseY > 96) continue;
      const palette = Array.isArray(section.palette) ? section.palette : [];
      if (!palette.includes(lavaState) && !palette.includes(waterState)) continue;
      for (let ly = 0; ly < 16; ly += 1) for (let lz = 0; lz < 16; lz += 1) for (let lx = 0; lx < 16; lx += 1) {
        const state = section.get({ x: lx, y: ly, z: lz });
        if (state !== lavaState && state !== waterState) continue;
        const position = new Vec3(cx * 16 + lx, baseY + ly, cz * 16 + lz);
        if (state === lavaState) lava.push(position);
        else water.push(position);
      }
    }
  }
  regionWorldCache = { columns, getColumn: (cx, cz) => columns.get(`${cx},${cz}`) || null, lava, water };
  return regionWorldCache;
}

function regionBlockAt(world, position) {
  const x = Math.floor(position.x), y = Math.floor(position.y), z = Math.floor(position.z);
  const cx = Math.floor(x / 16), cz = Math.floor(z / 16);
  const column = world.getColumn(cx, cz);
  if (!column) return null;
  const block = column.getBlock(new Vec3(x - cx * 16, y, z - cz * 16));
  if (block) block.position = new Vec3(x, y, z);
  return block;
}

function makeRegionScoutBot(world, position) {
  const slots = Array(46).fill(null);
  let slot = 9;
  for (const stack of [
    item("iron_pickaxe", 1, { durabilityUsed: 0 }),
    item("stone_pickaxe"),
    item("bucket"),
    item("water_bucket"),
    item("flint_and_steel"),
    item("oak_log", 3),
    item("stick", 4),
    item("crafting_table"),
    item("cobblestone", 300),
    item("coal", 5),
    item("cooked_beef", 2),
  ]) {
    slots[slot] = { ...stack, slot };
    slot += 1;
  }
  const bot = new EventEmitter();
  bot.username = "m2b3-qa-scout";
  bot.entity = { id: 0, position: new Vec3(position.x, position.y, position.z), velocity: new Vec3(0, 0, 0), effects: {}, isValid: true, eyeHeight: 1.6 };
  bot.entities = {};
  bot.game = { dimension: "minecraft:overworld", minY: -64, height: 384 };
  bot.health = 20; bot.food = 20; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.quickBarSlot = 0;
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
  bot.blockAt = (pos) => regionBlockAt(world, pos);
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const out = [];
    for (const position of [...world.lava, ...world.water]) {
      if (position.distanceTo(me) > maxDistance) continue;
      const block = bot.blockAt(position);
      if (!block) continue;
      if (opts.matching && !opts.matching(block)) continue;
      out.push(position);
      if (out.length >= (opts.count || 64)) break;
    }
    return out;
  };
  bot.findBlock = (opts = {}) => bot.findBlocks({ ...opts, count: 1 })[0] || null;
  bot.placeBlock = async (reference, face) => {
    const target = new Vec3(
      Math.floor(reference.position.x + face.x),
      Math.floor(reference.position.y + face.y),
      Math.floor(reference.position.z + face.z)
    );
    const held = bot.heldItem?.name || "cobblestone";
    const column = world.getColumn(Math.floor(target.x / 16), Math.floor(target.z / 16));
    if (!column) throw new Error("placement outside loaded region");
    column.setBlockStateId(
      new Vec3(target.x - Math.floor(target.x / 16) * 16, target.y, target.z - Math.floor(target.z / 16) * 16),
      registry.blocksByName[held].defaultState
    );
    if (!bot.inventory.remove(held, 1)) throw new Error(`no ${held}`);
  };
  bot.equip = async (stack, dest = "hand") => {
    if (dest === "hand") bot.heldItem = stack;
  };
  bot.lookAt = async () => {};
  bot.look = async () => {};
  bot.deactivateItem = () => {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.pathfinder = { goal: null, goto() { return Promise.resolve(); }, setGoal(goal) { this.goal = goal; }, stop() { this.goal = null; } };
  bot.registry = registry;
  bot.world = { getColumn: world.getColumn };
  return bot;
}

function regionSurfaceY(bot, x, z) {
  const column = surfaceColumn(bot, x, z, 72);
  return column && !column.water && !column.fluid ? column.y + 1 : null;
}

function regionDryRoute(bot, from, to) {
  const sx = Math.floor(from.x), sz = Math.floor(from.z);
  const gx = Math.floor(to.x), gz = Math.floor(to.z);
  const startY = regionSurfaceY(bot, sx, sz);
  if (startY == null || regionSurfaceY(bot, gx, gz) == null) return false;
  const seen = new Set([`${sx},${sz}`]);
  const queue = [[sx, sz, startY]];
  while (queue.length) {
    const [x, z, y] = queue.shift();
    if (x === gx && z === gz) return true;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, nz = z + dz;
      const key = `${nx},${nz}`;
      if (seen.has(key)) continue;
      if (Math.abs(nx - sx) > 64 || Math.abs(nz - sz) > 64) continue;
      const ny = regionSurfaceY(bot, nx, nz);
      if (ny == null || Math.abs(ny - y) > 1) continue;
      seen.add(key);
      queue.push([nx, nz, ny]);
    }
  }
  return false;
}

async function runRegionStageBeat(stage, bot, state, executeAction, logs) {
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("m2b3-qa-scout");
  try {
    return await stage.step(bot, {
      bot, state, control, token,
      snapshot: { dimension: "minecraft:overworld" },
      refreshSnapshot: () => ({ dimension: "minecraft:overworld" }),
      mcData: { itemsByName: registry.itemsByName, blocksByName: registry.blocksByName },
      log: (line) => logs.push(String(line)),
      executeAction,
    });
  } finally {
    control.release(token);
  }
}

test("[QA-4] frontier chunk-gain scoring on the real bay/plain boundary stays dry, never targets unsafe peaks, uses 18/16/14m hops with <=4500ms timeout and short adaptive fallback (gotoBudget<=2)", async () => {
  const world = loadRegionWorld();
  const bot = makeRegionScoutBot(world, { x: 175.5, y: 67, z: 137.5 });
  const me = bot.entity.position;
  const startCol = surfaceColumn(bot, 175, 137, 67);
  assert.equal(startCol?.water, false, "start stance is real dry plain");
  assert.equal(surfaceColumn(bot, 160, 140, 67)?.water, true, "the unexplored bay at 160,140 is real water y<=62");
  // A boundary high hill (y>=84) in the same loaded real region: pick a real
  // surface cell with y>=84 and verify it is not a safe scout stand.
  let highHill = null;
  for (const [key, column] of world.columns) {
    if (!column) continue;
    const [cx, cz] = key.split(",").map(Number);
    const bx = cx * 16 + 8, bz = cz * 16 + 8;
    const col = surfaceColumn(bot, bx, bz, 90);
    if (col && !col.water && !col.fluid && col.y + 1 >= 84) { highHill = { x: bx, y: col.y + 1, z: bz }; break; }
  }
  assert.ok(highHill, "the checkpoint contains real high hill ground (y>=84)");

  // Direct nextScoutTarget sequence: frontier gain must not pick water/unsafe.
  const probeState = {};
  for (let i = 0; i < 10; i += 1) {
    const target = nextScoutTarget(bot, probeState);
    assert.ok(target, `nextScoutTarget returned a real surface target at step ${i}`);
    const col = surfaceColumn(bot, target.x, target.z, target.y);
    assert.equal(col?.water, false, `target ${target.x},${target.y},${target.z} is dry, not bay water`);
    assert.equal(col?.fluid, false, "target is not lava/fluid");
    assert.equal(safeSurfaceScoutCell(bot, target.x, target.y, target.z), true, `frontier target ${target.x},${target.y},${target.z} is safe standable, not a cliff peak`);
    assert.equal(regionBlockAt(world, new Vec3(target.x, target.y - 1, target.z))?.boundingBox, "block", "target has solid floor");
    const hillTarget = Math.abs(target.y - me.y) >= 4 || target.y >= 82;
    if (hillTarget) assert.equal(target.step, SHORELINE_HILL_STEPS[0], `hill target uses the short adaptive step: ${target.step}`);
    else assert.equal(target.step === 14 || target.step === 16 || target.step === 18, true, `flat scout target step is 14/16/18: ${target.step}`);
  }

  const state = {};
  const preLogs = [];
  for (let call = 0; call < 12; call += 1) {
    farLavaBeacon(bot, state, me, (line) => preLogs.push(String(line)));
    if (state._portalLavaBeacon) break;
  }
  assert.ok(state._portalLavaBeacon, `the real 85m lake beacon is captured by the far scan: ${JSON.stringify(preLogs.slice(-3))}`);
  const stage = createOverworldPortalStage();
  const logs = [];
  const gotos = [];
  let gotosThisBeat = 0;
  let maxGotos = 0;
  let waterEntries = 0;
  let wetLowlandTargets = 0;
  const wetLowland = (dest) => {
    if (Number(dest.y) > 62) return false;
    for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) for (let dy = -1; dy <= 2; dy += 1) {
      const b = regionBlockAt(world, new Vec3(Math.floor(dest.x) + dx, Math.floor(dest.y) + dy, Math.floor(dest.z) + dz));
      if (b && (b.name === "water" || b.name === "flowing_water")) return true;
    }
    return false;
  };
  const executeAction = async (_bot, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    gotosThisBeat += 1;
    if (gotosThisBeat > maxGotos) maxGotos = gotosThisBeat;
    const from = bot.entity.position;
    const dest = { x: action.x, y: action.y, z: action.z };
    const horiz = Math.hypot(Number(dest.x) - Number(from.x), Number(dest.z) - Number(from.z));
    const feet = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y), Math.floor(dest.z)));
    const floor = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y) - 1, Math.floor(dest.z)));
    const record = { from: { x: from.x, y: from.y, z: from.z }, to: dest, horiz, timeoutMs: Number(action.timeoutMs), beat: gotos.length };
    gotos.push(record);
    if (wetLowland(dest)) wetLowlandTargets += 1;
    if (feet?.name === "water" || feet?.name === "flowing_water" || floor?.name === "water" || floor?.name === "flowing_water") {
      assert.fail(`goto destination is water: ${JSON.stringify(record)}`);
    }
    if (!regionDryRoute(bot, from, dest)) return { ok: false, message: "no path" };
    if (feet?.name === "water" || feet?.name === "flowing_water") {
      waterEntries += 1;
      return { ok: false, message: "deep water" };
    }
    bot.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };

  let reached = false;
  let handedOff = false;
  let beatsUsed = 0;
  for (let beat = 0; beat < 35; beat += 1) {
    gotosThisBeat = 0;
    const beforeLogLen = logs.length;
    const result = await runRegionStageBeat(stage, bot, state, executeAction, logs);
    beatsUsed = beat + 1;
    const msg = String(result?.message || "");
    if (/near-pool window/.test(msg)) handedOff = true;
    const p = bot.entity.position;
    if (Math.hypot(p.x - 107, p.z - 188) <= 20) { reached = true; break; }
    if (!state._portalLavaBeacon && handedOff) break;
  }
  assert.equal(reached || handedOff, true, `the real boundary scout must reach the lake shore/handoff: beats=${beatsUsed} @${bot.entity.position.x.toFixed(1)},${bot.entity.position.y},${bot.entity.position.z.toFixed(1)} tail=${JSON.stringify(logs.slice(-8))}`);
  assert.equal(waterEntries, 0, "0 water steps: the scout never enters water");
  assert.equal(wetLowlandTargets, 0, "frontier scoring never target-scores the wet bay lowland");
  assert.equal(maxGotos <= 2, true, `gotoBudget <=2 per beat, max=${maxGotos}`);
  assert.equal(gotos.every((g) => Number.isFinite(g.timeoutMs) && g.timeoutMs <= 4500), true, `every local scout goto timeout is <=4500ms: ${JSON.stringify(gotos.map((g) => g.timeoutMs))}`);
  const flatHops = gotos.filter((g) => !g.timedOut && Math.abs(g.to.y - g.from.y) < 4 && g.to.y >= 64 && g.to.y <= 78);
  assert.ok(flatHops.length >= 1, "real flat dry hops occurred");
  // The beacon-owned shoreline pace (m2j10) legitimately uses 24/22/20m legs;
  // the frontier ring hops themselves are checked in the fresh-state phase.
  assert.equal(flatHops.every((g) => g.horiz <= 24.5), true, `dry hops stay within the real pace ladder: ${JSON.stringify(flatHops.map((g) => +g.horiz.toFixed(2)))}`);

  // Fresh-state frontier phase on the same real bay/plain boundary: keep the
  // far-lake scan throttled (no beacon) so the new frontier chunk-gain scorer
  // owns the short dry ring hops.
  const botF = makeRegionScoutBot(world, { x: 175.5, y: 67, z: 137.5 });
  const stateF = {};
  const stageF = createOverworldPortalStage();
  const logsF = [];
  const frontierHops = [];
  let frontierBeatGotos = 0;
  let frontierMaxGotos = 0;
  let frontierBeat = 0;
  let frontierWaterEntries = 0;
  const execFrontier = async (_b, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    frontierBeatGotos += 1;
    frontierMaxGotos = Math.max(frontierMaxGotos, frontierBeatGotos);
    const from = botF.entity.position;
    const dest = { x: action.x, y: action.y, z: action.z };
    const horiz = Math.hypot(Number(dest.x) - Number(from.x), Number(dest.z) - Number(from.z));
    const feet = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y), Math.floor(dest.z)));
    const floor = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y) - 1, Math.floor(dest.z)));
    assert.notEqual(feet?.name, "water", `frontier hop destination is not water: ${JSON.stringify({ dest, horiz })}`);
    assert.notEqual(floor?.name, "water", `frontier hop floor is not water: ${JSON.stringify({ dest, horiz })}`);
    if (feet?.name === "water" || feet?.name === "flowing_water") frontierWaterEntries += 1;
    if (!regionDryRoute(botF, from, dest)) return { ok: false, message: "no path" };
    frontierHops.push({ from: { x: from.x, y: from.y, z: from.z }, to: dest, horiz, timeoutMs: Number(action.timeoutMs), beat: frontierBeat });
    botF.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };
  for (let beat = 0; beat < 10; beat += 1) {
    frontierBeat = beat;
    frontierBeatGotos = 0;
    stateF._portalLavaScan = { at: Date.now(), pos: { x: botF.entity.position.x, y: botF.entity.position.y, z: botF.entity.position.z } };
    await runRegionStageBeat(stageF, botF, stateF, execFrontier, logsF);
  }
  const preBeaconHops = frontierHops;
  assert.ok(preBeaconHops.length >= 1, `real frontier scouting issued real dry hops: ${JSON.stringify({ frontierHops, logsF: logsF.slice(-4) })}`);
  assert.equal(frontierWaterEntries, 0, "frontier scorer takes 0 water steps on the real bay/hills boundary");
  for (const hop of preBeaconHops) {
    const hill = Math.abs(hop.to.y - hop.from.y) >= 4 || hop.to.y >= 82 || hop.from.y >= 82;
    if (hill) assert.ok(hop.horiz <= 12.75, `frontier hill hop shortens <=12m: ${JSON.stringify(hop)}`);
    else assert.ok(hop.horiz <= 18.75 && hop.horiz >= 4, `frontier flat hop uses the fast 18/16/14m ladder or walks direct: ${JSON.stringify(hop)}`);
  }
  const flatFrontier = preBeaconHops.filter((h) => !(Math.abs(h.to.y - h.from.y) >= 4 || h.to.y >= 82 || h.from.y >= 82));
  const hillFrontier = preBeaconHops.filter((h) => Math.abs(h.to.y - h.from.y) >= 4 || h.to.y >= 82 || h.from.y >= 82);
  assert.ok(flatFrontier.length >= 1, `frontier route crossed the dry lower plain with flat hops: ${JSON.stringify(preBeaconHops)}`);
  assert.ok(flatFrontier.some((h) => h.horiz >= 13.3 && h.horiz <= 18.75), `frontier flat dry legs use fast 14-18m hops: ${JSON.stringify(flatFrontier.map((h) => +h.horiz.toFixed(2)))}`);
  assert.ok(hillFrontier.every((h) => h.horiz <= 12.75), `hill/peak hops stay on the short adaptive ladder: ${JSON.stringify(hillFrontier)}`);
  assert.ok(flatFrontier.every((h) => h.to.y >= 60 && h.to.y <= 82), "flat frontier targets stay off impossible peaks");
  assert.equal(preBeaconHops.every((g) => g.timeoutMs <= 4500), true, `frontier hops use the <=4500ms local timeout: ${JSON.stringify(preBeaconHops.map((g) => g.timeoutMs))}`);
  assert.equal(frontierMaxGotos <= 2, true, `frontier scanning stays within gotoBudget<=2, max=${frontierMaxGotos}`);

  // Real high-hill boundary phase: NW hills y>=84 plus lower dry ground must
  // never put the frontier scorer in water and must shorten hill hops <=12m.
  const botH = makeRegionScoutBot(world, { x: 57.5, y: 95, z: 83.5 });
  const stateH = {};
  const logsH = [];
  const hillHops = [];
  let hillBeatGotos = 0;
  let hillMaxGotos = 0;
  let hillWaterEntries = 0;
  assert.equal(surfaceColumn(botH, 57, 83, 95)?.water, false, "NW hills start is real dry ground");
  const execHill = async (_b, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    hillBeatGotos += 1;
    hillMaxGotos = Math.max(hillMaxGotos, hillBeatGotos);
    const from = botH.entity.position;
    const dest = { x: action.x, y: action.y, z: action.z };
    const horiz = Math.hypot(Number(dest.x) - Number(from.x), Number(dest.z) - Number(from.z));
    const feet = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y), Math.floor(dest.z)));
    const floor = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y) - 1, Math.floor(dest.z)));
    assert.notEqual(feet?.name, "water", `hill frontier destination is dry: ${JSON.stringify(dest)}`);
    assert.notEqual(floor?.name, "water", `hill frontier floor is dry: ${JSON.stringify(dest)}`);
    if (feet?.name === "water" || feet?.name === "flowing_water") hillWaterEntries += 1;
    if (!regionDryRoute(botH, from, dest)) return { ok: false, message: "no path" };
    hillHops.push({ from: { x: from.x, y: from.y, z: from.z }, to: dest, horiz, timeoutMs: Number(action.timeoutMs) });
    botH.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };
  for (let beat = 0; beat < 8; beat += 1) {
    hillBeatGotos = 0;
    stateH._portalLavaScan = { at: Date.now(), pos: { x: botH.entity.position.x, y: botH.entity.position.y, z: botH.entity.position.z } };
    await runRegionStageBeat(createOverworldPortalStage(), botH, stateH, execHill, logsH);
  }
  assert.ok(hillHops.length >= 1, `hill frontier scout issued real dry hops: ${JSON.stringify(logsH.slice(-4))}`);
  assert.equal(hillWaterEntries, 0, "hill frontier scorer takes 0 water steps");
  for (const hop of hillHops) {
    const hill = Math.abs(hop.to.y - hop.from.y) >= 4 || hop.to.y >= 82 || hop.from.y >= 82;
    if (hill) assert.ok(hop.horiz <= 12.75, `high-hill hop shortens <=12m: ${JSON.stringify(hop)}`);
    else assert.ok(hop.horiz <= 18.75, `lower dry hill-boundary hop stays <=18m: ${JSON.stringify(hop)}`);
    assert.ok(hop.to.y >= 60, `hill target does not drop into a void: ${JSON.stringify(hop)}`);
  }
  assert.equal(hillHops.every((h) => h.timeoutMs <= 4500), true, `hill frontier hops use <=4500ms: ${JSON.stringify(hillHops.map((h) => h.timeoutMs))}`);
  assert.equal(hillMaxGotos <= 2, true, `hill frontier stays within gotoBudget<=2, max=${hillMaxGotos}`);

  // Terrain-timeout fallback on the same real terrain: a refused long hop
  // must switch the same/next beat to the short adaptive <=12m ladder.
  const botT = makeRegionScoutBot(world, { x: 175.5, y: 67, z: 137.5 });
  const stageT = createOverworldPortalStage();
  const logsT = [];
  const actionsT = [];
  let timedOutOnce = false;
  let timeoutAt = -1;
  let beatActions = 0;
  let maxBeatActions = 0;
  const executeTimeout = async (_b, action) => {
    if (action.type !== "goto") return { ok: true, message: `${action.type} ok` };
    beatActions += 1;
    const from = botT.entity.position;
    const dest = { x: action.x, y: action.y, z: action.z };
    const horiz = Math.hypot(Number(dest.x) - Number(from.x), Number(dest.z) - Number(from.z));
    const record = { from: { x: from.x, y: from.y, z: from.z }, to: dest, horiz, timeoutMs: Number(action.timeoutMs), index: actionsT.length };
    actionsT.push(record);
    const feet = regionBlockAt(world, new Vec3(Math.floor(dest.x), Math.floor(dest.y), Math.floor(dest.z)));
    assert.notEqual(feet?.name, "water", `terrain-timeout fixture destination is dry: ${JSON.stringify(record)}`);
    if (!timedOutOnce && horiz > 12) {
      timedOutOnce = true;
      timeoutAt = record.index;
      return { ok: false, reason: "pathfinder_timeout", message: "pathfinder timeout" };
    }
    if (!regionDryRoute(botT, from, dest)) return { ok: false, message: "no path" };
    botT.entity.position = new Vec3(action.x, action.y, action.z);
    return { ok: true, message: "went" };
  };
  const stateT = {};
  for (let beat = 0; beat < 4; beat += 1) {
    beatActions = 0;
    stateT._portalLavaScan = { at: Date.now(), pos: { x: botT.entity.position.x, y: botT.entity.position.y, z: botT.entity.position.z } };
    await runRegionStageBeat(stageT, botT, stateT, executeTimeout, logsT);
    maxBeatActions = Math.max(maxBeatActions, beatActions);
  }
  assert.equal(timedOutOnce, true, "a real long hop received a synthetic pathfinder_timeout");
  const afterTimeout = actionsT.filter((a) => a.index > timeoutAt);
  assert.ok(afterTimeout.length >= 1, "the terrain timeout retried with a short adaptive hop");
  const firstAfter = afterTimeout[0];
  assert.ok(firstAfter.horiz <= 12.75, `after terrain timeout the hop shortens <=12m: ${JSON.stringify(firstAfter)}`);
  assert.ok(firstAfter.timeoutMs <= 4500, `the fallback hop timeout stays <=4500ms: ${firstAfter.timeoutMs}`);
  assert.equal(maxBeatActions <= 2, true, `terrain-timeout fallback stays within gotoBudget<=2: ${maxBeatActions}`);
  assert.equal(actionsT.every((a) => a.timeoutMs <= 4500), true, `terrain-timeout fixture hops all use <=4500ms: ${JSON.stringify(actionsT.map((a) => a.timeoutMs))}`);
  const iron = bot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
  assert.equal(Number(iron?.durabilityUsed) ?? 0, 0, "0 iron_pickaxe wear during frontier scouting");
});

// ---------------------------------------------------------------------------
// [QA-5] single-bucket mode and the final single cast do not attempt a 2nd
// lava bucket (m2b2/m2m8 non-regression)
// ---------------------------------------------------------------------------
test("[QA-5] 1-bucket mode and a single remaining cast with 2 empty buckets stay single-scoop and close the portal with iron wear 0", async () => {
  // Case A: 1 empty bucket + 1 water_bucket for the whole cast.
  const envSingle = await setupRealMoldRun({ ...KIT_MOLD, bucket: 1, water_bucket: 1 });
  let secondScoopAttempts = 0;
  envSingle.activateHook = async ({ held, from, dir }) => {
    if (held === "bucket" && countOf(envSingle.counts, "lava_bucket") >= 1) {
      const aimed = aimedFluidCell(from, dir, 4.5, envSingle.world);
      if (aimed?.name === "lava") secondScoopAttempts += 1;
    }
    return null;
  };
  const singleRun = await driveMoldToCast(envSingle);
  assert.ok(singleRun.litCall, `single-bucket cast must light: ${singleRun.perCall.slice(-3).map((c) => c.message).join(" | ")}`);
  verifyFullFrame(envSingle, singleRun.litCall.mold, "QA-5-single");
  assert.equal(Number(singleRun.litCall.mold.pit), 10, "10 lava sources scooped one at a time");
  assert.equal(Number(singleRun.litCall.mold.wet), 10, "10 water caps");
  assert.equal(secondScoopAttempts, 0, "1-bucket mode never attempts a second lava bucket");
  assert.ok(singleRun.perCall.every((c) => c.lavaBucket <= 1), "lava_bucket never exceeds 1 in single-bucket mode");
  assert.ok(singleRun.perCall.every((c) => c.lavaScoopedDelta <= 1), "each shore visit scoops exactly one lava source");
  assert.equal(singleRun.perCall.filter((c) => c.lavaScoopedDelta > 0).length, 10, "10 single-scoop shore approaches");
  assert.equal(envSingle.events.ironUses, 0, "single bucket iron_pickaxe wear === 0");

  // Case B: 2 empty buckets present, but exactly one obsidian cast remains.
  const envLast = await setupRealMoldRun({ ...KIT_MOLD, bucket: 1, water_bucket: 1 });
  let nineDone = false;
  for (let beat = 0; beat < 900; beat += 1) {
    const call = await moldCall(envLast);
    if (/obsidian at /.test(String(call.message || "")) && ringObsidian(envLast.world, envLast.state._lavaMold || call.mold) >= 9) {
      nineDone = true;
      break;
    }
  }
  assert.ok(nineDone, "reached 9/10 obsidian before the final cast");
  assert.ok(envLast.state._lavaMold, "the last cast step is still active");
  assert.equal(remainingMoldCasts(envLast.state._lavaMold), 1, `exactly one cast remains: ${remainingMoldCasts(envLast.state._lavaMold)}`);
  assert.equal(ringObsidian(envLast.world, envLast.state._lavaMold), 9, "9 ring obsidian already cast");
  // Hostile arm: two empty buckets and a water bucket, no lava_bucket.
  assert.equal(countOf(envLast.counts, "lava_bucket"), 0, "single-bucket cadence leaves no held lava_bucket before the last cast");
  envLast.counts.set("lava_bucket", 0);
  envLast.counts.set("bucket", 2);
  envLast.counts.set("water_bucket", 1);
  envLast.bot.held = null;
  let lastSecondAttempts = 0;
  envLast.activateHook = async ({ held, from, dir }) => {
    if (held === "bucket" && countOf(envLast.counts, "lava_bucket") >= 1) {
      const aimed = aimedFluidCell(from, dir, 4.5, envLast.world);
      if (aimed?.name === "lava") lastSecondAttempts += 1;
    }
    return null;
  };
  const lavaScoopsBefore = envLast.events.scooped.filter((e) => e.fluid === "lava").length;
  let lastLit = null;
  let maxLavaScoopInBeat = 0;
  for (let beat = 0; beat < 120; beat += 1) {
    const before = envLast.events.scooped.filter((e) => e.fluid === "lava").length;
    const call = await moldCall(envLast);
    maxLavaScoopInBeat = Math.max(maxLavaScoopInBeat, envLast.events.scooped.filter((e) => e.fluid === "lava").length - before);
    if (call.lit) { lastLit = call; break; }
  }
  assert.ok(lastLit, "the final cast must close the portal");
  verifyFullFrame(envLast, lastLit.mold, "QA-5-last");
  assert.equal(lastSecondAttempts, 0, "with 1 cast remaining the engine never attempts a 2nd lava bucket");
  assert.equal(maxLavaScoopInBeat <= 1, true, `one remaining cast scoops at most one lava source, saw ${maxLavaScoopInBeat}`);
  assert.equal(envLast.events.scooped.filter((e) => e.fluid === "lava").length - lavaScoopsBefore, 1, "exactly one final lava source was scooped");
  assert.equal(Number(lastLit.mold.pit), 10, "10 total lava sources");
  assert.equal(envLast.events.ironUses, 0, "final-cast iron_pickaxe wear === 0");
});

// ---------------------------------------------------------------------------
// [QA-6] listener hygiene, limits, iron wear and no hardcoded seed coords
// ---------------------------------------------------------------------------
test("[QA-6] new 2-bucket, needsWater refill, rear-phantom and frontier paths leak 0 listeners, wear 0 iron pickaxe and hardcode 0 seed coordinates", async () => {
  const warnings = [];
  const onWarning = (warning) => { if (warning?.name === "MaxListenersExceededWarning") warnings.push(warning); };
  try {
    process.on("warning", onWarning);
    // 2-bucket scoop + cap path (stop once the double-scoop and two pours are
    // exercised on the real chunks).
    const env2 = await setupRealMoldRun({ ...KIT_MOLD, bucket: 2, water_bucket: 1 });
    const baseListeners = env2.bot.listenerCount("physicsTick");
    let sawDouble = false;
    let wetAfterDouble = 0;
    for (let beat = 0; beat < 80; beat += 1) {
      const lavaBefore = env2.events.scooped.filter((e) => e.fluid === "lava").length;
      const call = await moldCall(env2);
      const lavaAfter = env2.events.scooped.filter((e) => e.fluid === "lava").length;
      if (lavaAfter - lavaBefore === 2) sawDouble = true;
      if (sawDouble && Number(call.wet) >= 2) { wetAfterDouble = Number(call.wet); break; }
    }
    assert.equal(sawDouble, true, "QA-6 exercised the 2-bucket double scoop");
    assert.ok(wetAfterDouble >= 2, `QA-6 exercised the paired cap recovery: wet=${wetAfterDouble}`);
    assert.equal(env2.events.ironUses, 0, "QA-6 2-bucket iron wear === 0");
    assert.equal(env2.bot.listenerCount("physicsTick"), baseListeners, "QA-6 no leaked bot listeners on the mold path");

    // needsWater refill path on a fresh real world.
    const envW = await setupRealMoldRun({ ...KIT_MOLD, bucket: 1, water_bucket: 1 });
    let firstObs = null;
    for (let beat = 0; beat < 900; beat += 1) {
      const call = await moldCall(envW);
      if (/obsidian at /.test(String(call.message || ""))) { firstObs = call; break; }
    }
    assert.ok(firstObs, "QA-6 reached first obsidian before losing water");
    const refillSite = siteOf(envW.state._lavaMold);
    envW.counts.set("water_bucket", 0);
    envW.counts.set("bucket", countOf(envW.counts, "bucket") + 1);
    if (envW.bot.held === "water_bucket") envW.bot.held = "bucket";
    assert.ok(placeWaterForDistantRefill(envW, envW.state._lavaMold), "QA-6 placed a real refill water source");
    let refillConfirmed = false;
    let refillSiteChanged = false;
    let beatsW = 0;
    for (let beat = 0; beat < 260; beat += 1) {
      const call = await moldCall(envW);
      beatsW += 1;
      if (envW.state._lavaMold && JSON.stringify(siteOf(envW.state._lavaMold)) !== JSON.stringify(refillSite)) refillSiteChanged = true;
      if (countOf(envW.counts, "water_bucket") >= 1 && /water cap placed|obsidian at /.test(String(call.message || ""))) { refillConfirmed = true; break; }
    }
    assert.equal(refillConfirmed, true, `QA-6 needsWater refill confirmed from the real shore in ${beatsW} beats`);
    assert.equal(refillSiteChanged, false, "QA-6 refill kept the mold site");
    assert.equal(envW.events.ironUses, 0, "QA-6 refill iron wear === 0");

    // Rear phantom dive path + listener count.
    const probeWorld = makeFlatCombatWorld();
    const phantom = {
      id: 991, name: "phantom", type: "mob", kind: "Hostile mobs",
      position: new Vec3(8.5, 73, 8.5 - Math.sqrt(14 * 14 - 9 * 9)),
      velocity: new Vec3(0, -1, 0), hp: 20, height: 0.5, isValid: true,
    };
    const cbot = makeCombatBot({ world: probeWorld, entities: { 991: phantom }, inventory: [item("iron_sword")], offhand: item("shield"), held: item("stone_pickaxe") });
    const cBase = cbot.listenerCount("physicsTick");
    const reflex = new CombatReflex({ bot: cbot, cfg: { engageDistance: 20 }, log: () => {} });
    cbot.onAttack = (target) => { target.hp = (target.hp || 20) - 7; };
    const clock = virtualClock();
    try {
      for (let i = 0; i < 40; i += 1) {
        clock.advance(50);
        await reflex._tickImpl();
        await reflex._ensureGear(true, phantom);
        await flush();
      }
    } finally { clock.restore(); }
    assert.equal(cbot.listenerCount("physicsTick"), cBase, "QA-6 combat path leaks no bot listeners");

    // Frontier scout path on the real region.
    const world = loadRegionWorld();
    const sbot = makeRegionScoutBot(world, { x: 175.5, y: 67, z: 137.5 });
    const sBase = sbot.listenerCount("physicsTick");
    const sState = {};
    let scoutHops = 0;
    const sLogs = [];
    for (let beat = 0; beat < 4; beat += 1) {
      const result = await runRegionStageBeat(createOverworldPortalStage(), sbot, sState, async (_b, action) => {
        if (action.type !== "goto") return { ok: true, message: "ok" };
        const from = sbot.entity.position;
        const dest = { x: action.x, y: action.y, z: action.z };
        if (!regionDryRoute(sbot, from, dest)) return { ok: false, message: "no path" };
        sbot.entity.position = new Vec3(action.x, action.y, action.z);
        scoutHops += 1;
        return { ok: true, message: "went" };
      }, sLogs);
      assert.ok(result && typeof result === "object", `QA-6 frontier beat ${beat} returned a stage result`);
    }
    assert.ok(scoutHops >= 1, "QA-6 frontier scout issued real dry hops");
    assert.equal(sbot.listenerCount("physicsTick"), sBase, "QA-6 frontier path leaks no bot listeners");
    const iron = sbot.inventory.items().find((entry) => entry.name === "iron_pickaxe");
    assert.equal(Number(iron?.durabilityUsed) ?? 0, 0, "QA-6 frontier iron_pickaxe wear === 0");

    // No hardcoded seed coordinate triples in the 2ba7225 src diff.
    const diff = spawnSync("git", ["diff", "3717f50", "2ba7225", "--", "agent/src"], { cwd: TEST_DIR, encoding: "utf8", timeout: 30000 });
    assert.equal(diff.status, 0, `git diff must succeed: ${diff.stderr}`);
    const added = diff.stdout.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"));
    const coordRe = /(?:^|[^0-9.])(-?\d{1,3})\s*,\s*(-?\d{1,3})\s*,\s*(-?\d{1,3})(?:[^0-9.]|$)/;
    const coordLines = added.filter((line) => coordRe.test(line));
    assert.equal(coordLines.length, 0, `the commit must not hardcode seed coordinate triples: ${JSON.stringify(coordLines)}`);

    await flush();
    assert.equal(warnings.length, 0, `no MaxListenersExceededWarning: ${warnings.map((w) => w.message).join("; ")}`);
  } finally {
    process.off("warning", onWarning);
  }
});
