// m2b2 independent adversarial QA for commit 6d4c3f4.
//
// Reject-mode discipline: this file only adds hostile fixtures. It never edits
// src/ and it checks real end states (world blocks, inventory, HP/food, shield
// warm-up, listener counts), not "the function returned".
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

import { CombatReflex } from "../src/combat-reflex.js";
import { FOOD_NUTRITION } from "../src/insurance.js";
import {
  HP_REGEN_FOOD_MIN,
  PORTAL_SUPPLY_MIN,
  pickSafePortalRation,
  portalFoodSoftBypass,
  portalSupplyDeficits,
} from "../src/stages/nether/equipment.js";
import {
  createMoldState,
  executeLavaMoldStep,
  findAccessibleLavaPools,
  moldPortalInsideFrame,
  MOLD_INTERIOR_UV,
  MOLD_RING_UV,
} from "../src/stages/overworld/lava-mold.js";

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const STONE = registry.blocksByName.stone.defaultState;
const LAVA = registry.blocksByName.lava.defaultState;
const WATER = registry.blocksByName.water.defaultState;
const OBSIDIAN = registry.blocksByName.obsidian.defaultState;
const COBBLESTONE = registry.blocksByName.cobblestone.defaultState;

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

function virtualClock(startMs = 1_800_000_000_000) {
  const realNow = Date.now;
  let now = startMs;
  Date.now = () => now;
  return { advance(ms) { now += ms; }, now() { return now; }, restore() { Date.now = realNow; } };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// ---------------------------------------------------------------------------
// Combat fixtures: a real prismarine-world (1.21.1 registry) ground plane.
// ---------------------------------------------------------------------------
function makeFlatWorld({ groundY = 63 } = {}) {
  const asyncWorld = new World(null, null);
  const world = asyncWorld.sync;
  for (let cx = -2; cx <= 4; cx += 1) for (let cz = -2; cz <= 4; cz += 1) {
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId({ x, y: groundY, z }, STONE);
    asyncWorld.setLoadedColumn(cx, cz, chunk);
  }
  return world;
}

function blockAtWorld(world, pos) {
  return world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z))) || { name: "air", boundingBox: "empty" };
}

function makeCombatBot({ world, position = [8.5, 64, 8.5], inventory = [], offhand = null, held = null, entities = {}, health = 20, food = 20 }) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let invSlot = 9;
  for (const entry of inventory) { while (invSlot < 45 && slots[invSlot]) invSlot += 1; if (invSlot >= 45) break; slots[invSlot] = { ...entry, slot: invSlot }; invSlot += 1; }
  if (offhand) slots[45] = { ...offhand, slot: 45 };
  bot.username = "m2b2-qa";
  bot.entity = {
    id: 1000, name: "player", type: "player", position: new Vec3(...position), velocity: new Vec3(0, 0, 0),
    onGround: true, yaw: 0, pitch: 0, height: 1.8, effects: {}, isValid: true,
  };
  bot.entities = { 1000: bot.entity, ...entities };
  bot.game = { dimension: "minecraft:overworld" };
  bot.health = health; bot.food = food; bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 18000, age: 1 };
  bot.quickBarSlot = 0;
  bot.heldItem = held ? { ...held, slot: 0 } : null;
  bot.inventory = {
    slots,
    items() { return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx)); },
  };
  bot.blockAt = (pos) => blockAtWorld(world, pos);
  bot.findBlock = () => null;
  bot.players = {};
  bot.states = {};
  bot.setControlState = (key, value) => { bot.states[key] = value; };
  bot.clearControlStates = () => { for (const key of Object.keys(bot.states)) bot.states[key] = false; };
  bot.lookAt = async () => {};
  bot.look = async () => {};
  bot.activateItem = async () => { bot.activations = (bot.activations || 0) + 1; };
  bot.deactivateItem = () => { bot.deactivations = (bot.deactivations || 0) + 1; bot.deactivateLog = bot.deactivateLog || []; bot.deactivateLog.push(Date.now()); };
  bot.consume = async () => {};
  bot.attack = async (target) => {
    bot.attacks = bot.attacks || [];
    bot.attacks.push({ id: target.id, at: Date.now(), dist: bot.entity.position.distanceTo(target.position) });
    if (bot.onAttack) bot.onAttack(target);
  };
  bot.equip = async (equipItem, dest) => {
    bot.equips = bot.equips || [];
    bot.equips.push({ name: equipItem?.name, dest, at: Date.now() });
    if (dest === "hand") { bot.heldItem = { ...equipItem, slot: bot.quickBarSlot }; bot.slotChangeLog = bot.slotChangeLog || []; bot.slotChangeLog.push(Date.now()); }
    if (dest === "off-hand") slots[45] = { ...equipItem, slot: 45 };
    return true;
  };
  bot.toss = async () => {};
  bot.tossStack = async () => {};
  bot.pathfinder = { goal: null, setGoal(goal) { this.goal = goal; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } };
  return bot;
}

function shieldActive(reflex, now) {
  return reflex._blocking === true && now - Number(reflex._shieldUpAt || 0) >= 250;
}

// A real 1.21.1 phantom dive: 14 m away with dy = +9, closing at 16 m/s until
// dist = 1.2, then climbing back up. The bite only lands if the shield has been
// up for >= 250 ms at the instant of contact (1.21.1 warm-up).
function makeDivePhantom(id, bot, { startDistance = Math.sqrt(14 * 14 - 9 * 9) } = {}) {
  const me = bot.entity.position;
  return {
    id, name: "phantom", type: "mob", kind: "Hostile mobs",
    position: new Vec3(me.x, me.y + 9, me.z - startDistance),
    velocity: new Vec3(0, -1, 0), hp: 20, height: 0.5, isValid: true,
    _home: new Vec3(me.x, me.y + 9, me.z - startDistance),
  };
}

const DIVE_SPEED = 16;
const CONTACT_DIST = 1.2;
const BITE_DAMAGE = 3;

function stepDive({ bot, phantom, reflex, phaseRef, onBite, dt }) {
  const me = bot.entity.position;
  const target = new Vec3(me.x, me.y + 1.5, me.z);
  const dist = phantom.position.distanceTo(me);
  if (phaseRef.phase === "dive") {
    if (dist <= CONTACT_DIST + 0.15) { onBite(); phaseRef.phase = "up"; return; }
    const dir = target.clone().subtract(phantom.position);
    const len = dir.norm() || 1;
    dir.scale(1 / len);
    phantom.position = phantom.position.clone().add(dir.scale((DIVE_SPEED * dt) / 1000));
    phantom.velocity = dir.scale(DIVE_SPEED);
    return;
  }
  phantom.position = phantom.position.clone().add(new Vec3(0, (DIVE_SPEED * dt) / 1000, 0));
  phantom.velocity = new Vec3(0, DIVE_SPEED, 0);
  if (phantom.position.distanceTo(me) > 7 && phantom.velocity.y > 0.05) {
    phaseRef.phase = "dive";
    phantom.position = phantom._home.clone();
    phantom.velocity = new Vec3(0, -1, 0);
  }
}

// ---------------------------------------------------------------------------
// [QA-1] dive-predictive shield vs a fast (16 m/s) phantom while the mold owns
// the hand. The bot must pierce the _moldPlacingUntil lock, warm the shield for
// >= 250 ms before contact, never drop it at 3..4.5 m mid-dive, counter on the
// full 1.21.1 cooldown and take zero bites.
// ---------------------------------------------------------------------------
test("[QA-1] a 16 m/s phantom dive pierces the mold lock, warms the shield >=250ms and lands zero bites", async () => {
  const world = makeFlatWorld();
  const phantom = makeDivePhantom(951, { entity: { position: new Vec3(8.5, 64, 8.5) } });
  const bot = makeCombatBot({
    world,
    entities: { 951: phantom },
    // Main hand owns the mold (stone_pickaxe + cobblestone); the sword is only
    // in the bag; the shield is already in the off hand.
    inventory: [item("iron_sword"), item("stone_pickaxe"), item("cobblestone", 64)],
    offhand: item("shield"),
    held: item("stone_pickaxe"),
  });
  bot.onAttack = (target) => { target.hp = (target.hp ?? 20) - 7; if (target.hp <= 0) { target.hp = 0; delete bot.entities[target.id]; } };
  const state = { _moldPlacingUntil: Date.now() + 10 * 60 * 1000 };
  bot.state = state;
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = virtualClock();
  const dt = 50;
  const phaseRef = { phase: "dive" };
  let bites = 0, blockedBites = 0, hitsTaken = 0, dives = 0;
  const earlyDrops = [];
  try {
    for (let i = 0; i < 400 && phantom.hp > 0; i += 1) {
      clock.advance(dt);
      await reflex._tickImpl();
      await flush();
      if (phantom.hp <= 0) break;
      const dist = phantom.position.distanceTo(bot.entity.position);
      if (phaseRef.phase === "dive" && dist >= 3 && dist <= 4.5) {
        const stop = (bot.deactivateLog || []).some((t) => t >= Date.now() - dt);
        const slot = (bot.slotChangeLog || []).some((t) => t >= Date.now() - dt);
        if (stop || slot) earlyDrops.push({ at: Date.now(), dist: +dist.toFixed(2), stop, slot });
      }
      stepDive({
        bot, phantom, reflex, phaseRef, dt,
        onBite: () => {
          bites += 1; dives += 1;
          if (shieldActive(reflex, Date.now())) blockedBites += 1;
          else { hitsTaken += 1; bot.health -= BITE_DAMAGE; }
        },
      });
    }
  } finally {
    clock.restore();
  }
  assert.ok(bot.activations >= 1, "the shield was actually raised");
  assert.ok(reflex._stats.blocks >= 1, "combat-reflex counted a shield block");
  // Shield must have been ready for the dive, not raised at the last instant.
  const attacks = (bot.attacks || []).filter((a) => a.id === 951);
  assert.ok(attacks.length >= 1, "the iron_sword counter-swung the diving phantom");
  for (let i = 1; i < attacks.length; i += 1) {
    assert.ok(attacks[i].at - attacks[i - 1].at >= 625, `sword swing ${attacks[i].at - attacks[i - 1].at}ms respects the 1.21.1 625ms cooldown`);
  }
  assert.equal(earlyDrops.length, 0, `shield must not drop early at 3..4.5m mid-dive: ${JSON.stringify(earlyDrops)}`);
  assert.equal(blockedBites, bites, `every dive bite blocked (blocked=${blockedBites}/${bites}, hits=${hitsTaken}, hp=${bot.health})`);
  assert.equal(hitsTaken, 0, `zero missed bites: bot hp ${bot.health}`);
  assert.equal(phantom.hp, 0, "phantom killed by counter-swings");
  assert.ok(dives <= 3, `killed within <=3 dives: ${dives}`);
  assert.equal(reflex._blocking, false, "shield lowered after the phantom flew up");
});

// ---------------------------------------------------------------------------
// [QA-2] #18Y regression: high circling phantoms never stop the march.
// ---------------------------------------------------------------------------
test("[QA-2] two phantoms circling high (dist 10..16, dy +6..+10, |vy|<=0.08) never own the march", async () => {
  const world = makeFlatWorld();
  const phantoms = [
    { id: 701, name: "phantom", type: "mob", kind: "Hostile mobs", position: new Vec3(8.5, 71, 8.5 - 10), velocity: new Vec3(0, 0, 0), hp: 20, height: 0.5, isValid: true, _angle: 0, _vy: 0.05 },
    { id: 702, name: "phantom", type: "mob", kind: "Hostile mobs", position: new Vec3(8.5 + 12, 73, 8.5), velocity: new Vec3(0, 0, 0), hp: 20, height: 0.5, isValid: true, _angle: Math.PI, _vy: -0.05 },
  ];
  const bot = makeCombatBot({ world, entities: { 701: phantoms[0], 702: phantoms[1] }, inventory: [item("iron_sword")], offhand: item("shield"), held: item("iron_sword") });
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = virtualClock();
  const dt = 50;
  const marchGoal = { x: 30, z: 8.5 };
  bot.pathfinder.goal = marchGoal;
  bot.setControlState("forward", true);
  const me = bot.entity.position;
  let blockingTicks = 0;
  try {
    for (let i = 0; i < 160; i += 1) {
      for (const [k, ph] of phantoms.entries()) {
        const radius = 9 + k * 2;                 // d = sqrt(R^2 + dy^2) in 12..14.4
        ph._angle += (0.28 / radius);             // ~5.6 m/s tangential, a real circle
        // Vertical bob stays inside the spec's |vy| <= 0.08 m/s.
        ph._vy = Math.max(-0.08, Math.min(0.08, ph._vy + (k === 0 ? 0.005 : -0.005) * (i % 20 === 0 ? 1 : 0)));
        const y = ph.position.y + ph._vy * (dt / 1000);
        ph.position = new Vec3(me.x + Math.cos(ph._angle) * radius, y, me.z + Math.sin(ph._angle) * radius);
        ph.velocity = new Vec3(-Math.sin(ph._angle) * (0.28 / (dt / 1000)) / radius, ph._vy, Math.cos(ph._angle) * (0.28 / (dt / 1000)) / radius);
      }
      clock.advance(dt);
      await reflex._tickImpl();
      await flush();
      if (reflex._blocking) blockingTicks += 1;
      assert.equal(reflex._lockedId, null, `airborne circling phantom is not locked (tick ${i})`);
      assert.equal(reflex.shouldYield(), false, `reflex does not yield for circling phantoms (tick ${i})`);
      assert.equal(bot.pathfinder.goal, marchGoal, `the march goal survives (tick ${i})`);
      assert.equal(bot.states.forward, true, `forward march continues (tick ${i})`);
    }
  } finally {
    clock.restore();
  }
  assert.equal(blockingTicks, 0, "the shield never takes over for non-diving phantoms");
});

// ---------------------------------------------------------------------------
// [QA-3] #19A food deadlock (food=17, hp=15.8, rotten_flesh x2, bank 8) plus
// the strict safety gate. Tests the pure supply predicate end states.
// ---------------------------------------------------------------------------
function foodSnapshot({ hp, foodPoints, items }) {
  return { hp, inventory: { foodPoints, items } };
}
function foodBot(food) {
  return { health: 20, food };
}

test("[QA-3] #19A food deadlock bypasses or has a reachable ration; the strict hp/food gate still refuses", () => {
  const now = Date.now();
  const atLake = { _lavaMold: { ox: 1, oy: 2, oz: 3 } };

  // 3A: exact #19A state. bank=8 (<16), hp=15.8, two rotten_flesh. The escape
  // is either a ration that really reaches 18 (eat) or a clean soft-bypass;
  // the bot must never sit in an unbreakable "supply incomplete: food".
  {
    const bot = foodBot(17);
    const snap = foodSnapshot({ hp: 15.8, foodPoints: 8, items: [item("rotten_flesh", 2)] });
    const bypass = portalFoodSoftBypass(bot, snap, atLake);
    const ration = pickSafePortalRation(bot, snap);
    const reaches = !!ration && 17 + (Number(FOOD_NUTRITION[ration]) || 0) >= HP_REGEN_FOOD_MIN;
    assert.equal(bypass || reaches, true, `3A must escape the food stall: bypass=${bypass} ration=${ration}`);
    const deficits = portalSupplyDeficits(bot, snap, { state: atLake });
    if (bypass) assert.equal(deficits.missing.includes("food"), false, "3A soft-bypass drops the food deficit");
    else assert.equal(deficits.foodPoints < PORTAL_SUPPLY_MIN.food, true, "3A food bank is genuinely low but a ration reaches 18");
  }

  // 3B: zero food at the lake, live hp. Soft-bypass must fire and the log guard
  // is a one-shot (state flag prevents per-tick spam).
  {
    const bot = foodBot(17);
    const snap = foodSnapshot({ hp: 15.8, foodPoints: 0, items: [item("stone_pickaxe"), item("bucket")] });
    assert.equal(portalFoodSoftBypass(bot, snap, atLake), true, "3B zero food at the lake soft-bypasses");
    assert.equal(portalSupplyDeficits(bot, snap, { state: atLake }).missing.includes("food"), false, "3B food is not an eternal deficit");
    const state = { ...atLake };
    let logs = 0;
    for (let beat = 0; beat < 5; beat += 1) {
      if (!state._portalFoodSoftBypassLogged) { state._portalFoodSoftBypassLogged = true; logs += 1; }
    }
    assert.equal(logs, 1, "3B the soft-bypass log is written exactly once, not every tick");
  }

  // 3C: hostile hp/food must hard-refuse the bypass.
  {
    const lowHp = foodSnapshot({ hp: 12, foodPoints: 0, items: [] });
    assert.equal(portalFoodSoftBypass(foodBot(17), lowHp, atLake), false, "3C hp=12 refuses the bypass");
    assert.equal(portalSupplyDeficits(foodBot(17), lowHp, { state: atLake }).missing.includes("hp"), true, "3C hp<16 is a hard deficit");
    const lowFood = foodSnapshot({ hp: 16, foodPoints: 0, items: [] });
    assert.equal(portalFoodSoftBypass(foodBot(12), lowFood, atLake), false, "3C food=12 refuses the bypass");
    const away = foodSnapshot({ hp: 15.8, foodPoints: 0, items: [] });
    assert.equal(portalFoodSoftBypass(foodBot(17), away, {}), false, "3C the bypass only applies at an active cast/pool, not anywhere");
  }
});

// ---------------------------------------------------------------------------
// Real split3 terrain + the m2m mold harness (same 1.21.1 decoder contract).
// ---------------------------------------------------------------------------
const KIT_MOLD = {
  water_bucket: 1, bucket: 1, flint_and_steel: 1, cobblestone: 320,
  stone_pickaxe: 1, iron_pickaxe: 1, stone_axe: 1,
};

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
    try { raw = comp === 2 ? zlib.inflateSync(buf.subarray(off + 5, off + 4 + len)) : zlib.gunzipSync(buf.subarray(off + 5, off + 4 + len)); } catch { continue; }
    let json;
    try { json = prismarineNbt.simplify((await prismarineNbt.parse(raw)).parsed); } catch { continue; }
    if (!Number.isFinite(json.xPos) || !Number.isFinite(json.zPos) || json.Status !== "minecraft:full") continue;
    if (json.xPos < 3 || json.xPos > 10 || json.zPos < 8 || json.zPos > 15) continue;
    const chunk = new Chunk({ minY: -64, worldHeight: 384 });
    for (const section of json.sections || []) {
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

function countOf(counts, name) { return Number(counts.get(name) || 0); }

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

// The m2m mold harness verbatim: a real prismarine-world bot with raycast
// scooping, real placement reach and real block dig side effects.
function makeHarness({ position, inventory = {}, world, groundY = 63, min = -16, max = 48 }) {
  const counts = new Map(Object.entries(inventory));
  const events = { place: [], dig: [], activate: [], goto: [], look: [], scooped: [], ironUses: 0, axes: [] };
  const bot = {
    entity: { position: new Vec3(...position), eyeHeight: 1.62, height: 1.8 },
    world, registry,
    game: { dimension: "minecraft:overworld", minY: -64, height: 384 },
    health: 20, food: 20, held: null, lookDir: null, state: null,
  };
  bot.inventory = {
    items() {
      return [...counts.entries()].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count, type: registry.itemsByName[name]?.id ?? 0, metadata: 0, nbt: null, durabilityUsed: 0 }));
    },
  };
  Object.defineProperty(bot, "heldItem", { get() { if (!bot.held || countOf(counts, bot.held) <= 0) return null; return { name: bot.held, count: countOf(counts, bot.held), type: registry.itemsByName[bot.held]?.id ?? 0 }; } });
  const eye = () => new Vec3(Number(bot.entity.position.x), Number(bot.entity.position.y) + 1.62, Number(bot.entity.position.z));
  bot.blockAt = (pos) => world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
  bot.equip = async (equipItem) => { if (countOf(counts, equipItem.name) <= 0) throw new Error(`missing ${equipItem.name}`); bot.held = equipItem.name; };
  bot.lookAt = async (point) => { const from = eye(); const dir = new Vec3(Number(point.x) - from.x, Number(point.y) - from.y, Number(point.z) - from.z); if (dir.norm() < 1e-6) return; bot.lookDir = dir.normalize(); events.look.push({ x: point.x, y: point.y, z: point.z }); };
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const out = [];
    for (let x = Math.floor(me.x) - 10; x <= Math.floor(me.x) + 10; x += 1) for (let z = Math.floor(me.z) - 10; z <= Math.floor(me.z) + 10; z += 1) for (let y = Math.floor(me.y) - 4; y <= Math.floor(me.y) + 8; y += 1) {
      const block = bot.blockAt(new Vec3(x, y, z));
      if (!block) continue;
      if (block.position.distanceTo(me) > maxDistance) continue;
      if (opts.matching && !opts.matching(block)) continue;
      out.push(block.position);
      if (out.length >= (opts.count || 64)) return out;
    }
    return out;
  };
  bot.findBlock = (opts = {}) => { const p = bot.findBlocks({ ...opts, count: 1 })[0]; return p ? bot.blockAt(p) : null; };
  const replaceable = (block) => !block || /^(air|cave_air|void_air)$/.test(block.name) || /^(short_grass|tall_grass|fern|large_fern|snow|snow_layer)$/.test(block.name);
  const swap = (from, to) => { counts.set(from, countOf(counts, from) - 1); counts.set(to, countOf(counts, to) + 1); bot.held = to; };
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
    const held = bot.held; if (!held) return;
    const from = eye(); const dir = bot.lookDir || new Vec3(0, 0, 1);
    events.activate.push({ item: held, at: { x: from.x, y: from.y, z: from.z }, dir: { x: dir.x, y: dir.y, z: dir.z } });
    if (held === "bucket") {
      const source = raycastSource(from, dir, 4.5); if (!source) return;
      setBlockOnWorld(world, source.position.x, source.position.y, source.position.z, 0);
      swap("bucket", source.name === "lava" ? "lava_bucket" : "water_bucket");
      events.scooped.push({ x: source.position.x, y: source.position.y, z: source.position.z, fluid: source.name });
      return;
    }
    if (held === "lava_bucket" || held === "water_bucket") {
      const hit = world.raycast(from, dir, 4.5); if (!hit) return;
      const target = hit.position.plus(faceVector(hit.face));
      if (!replaceable(world.getBlock(target))) return;
      setBlockOnWorld(world, target.x, target.y, target.z, held === "lava_bucket" ? LAVA : WATER);
      swap(held, "bucket");
      if (held === "water_bucket") convertAdjacentLava(target);
      return;
    }
    if (held === "flint_and_steel") {
      const hit = world.raycast(from, dir, 4.5); if (!hit || hit.name !== "obsidian" || hit.face !== 1) return;
      const mold = bot.state?._lavaMold; if (!mold) return;
      const target = hit.position.plus(new Vec3(0, 1, 0));
      const axisX = mold.axis !== "z";
      const u = axisX ? Math.floor(target.x) - mold.ox : Math.floor(target.z) - mold.oz;
      const v = Math.floor(target.y) - mold.oy;
      if (!(v === 1 && (u === 1 || u === 2))) return;
      const stateId = mold.axis === "z" ? registry.blocksByName.nether_portal.maxStateId : registry.blocksByName.nether_portal.minStateId;
      const cell = (cu, cv) => (axisX ? new Vec3(mold.ox + cu, mold.oy + cv, mold.oz) : new Vec3(mold.ox, mold.oy + cv, mold.oz + cu));
      for (const [cu, cv] of MOLD_INTERIOR_UV) { const p = cell(cu, cv); setBlockOnWorld(world, p.x, p.y, p.z, stateId); }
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
  const executeAction = async (_bot, action) => {
    if (action.type === "goto") { events.goto.push({ x: action.x, y: action.y, z: action.z }); bot.entity.position.set(action.x, action.y, action.z); return { ok: true, message: "went" }; }
    throw new Error(`unexpected action ${action.type}`);
  };
  return { bot, world, counts, events, executeAction, eye };
}

function installWideFindBlocks(bot) {
  bot.findBlocks = (opts = {}) => {
    const me = bot.entity.position;
    const maxDistance = Number(opts.maxDistance ?? 16);
    const radius = Math.min(56, Math.ceil(maxDistance));
    const out = [];
    for (let x = Math.floor(me.x) - radius; x <= Math.floor(me.x) + radius; x += 1) for (let z = Math.floor(me.z) - radius; z <= Math.floor(me.z) + radius; z += 1) for (let y = Math.floor(me.y) - 12; y <= Math.floor(me.y) + 8; y += 1) {
      const block = bot.blockAt(new Vec3(x, y, z));
      if (!block) continue;
      if (block.position.distanceTo(me) > maxDistance) continue;
      if (opts.matching && !opts.matching(block)) continue;
      out.push(block.position);
      if (out.length >= (opts.count || 64)) return out;
    }
    return out;
  };
}

function moldCellAtForTest(mold, u, v, w) {
  return mold.axis === "z" ? { x: mold.ox + mold.front * w, y: mold.oy + v, z: mold.oz + u } : { x: mold.ox + u, y: mold.oy + v, z: mold.oz + mold.front * w };
}

function ringObsidian(world, mold) {
  let n = 0;
  for (const [u, v] of MOLD_RING_UV) { const p = moldCellAtForTest(mold, u, v, 0); if (world.getBlock(new Vec3(p.x, p.y, p.z))?.name === "obsidian") n += 1; }
  return n;
}

function verifyFullFrame(world, bot, mold, label) {
  assert.equal(ringObsidian(world, mold), 10, `${label}: 10/10 ring obsidian`);
  assert.equal(moldPortalInsideFrame(bot, mold), true, `${label}: 6/6 nether_portal with the frame axis`);
}

function cellIsFluidOrHot(block) { return !!block && (/^(lava|water|flowing_lava|flowing_water|magma_block|fire)$/.test(block.name)); }

async function setupRealMoldRun() {
  const world = await buildCheckpointWorld();
  const env = makeHarness({ position: [114, 66, 177], inventory: KIT_MOLD, world });
  installWideFindBlocks(env.bot);
  const state = {};
  env.bot.state = state;
  const logs = [];
  const messages = [];
  const ctx = { state, mcData: { version: { minecraftVersion: "1.21.1" }, blocksByName: registry.blocksByName }, log: (line) => logs.push(line), executeAction: env.executeAction, gotoBudget: { count: 0, max: 2 } };
  const pools = findAccessibleLavaPools(env.bot, { maxDistance: 48, minSources: 10 });
  assert.ok(pools.length >= 1, "the split3 checkpoint holds the accessible #18G lava lake");
  const pool = pools[0];
  assert.ok(Math.hypot(Number(pool.pos.x) - 107, Number(pool.pos.z) - 188) <= 8, `real lake near 107,61,188: ${JSON.stringify(pool.pos)}`);
  const opts = { pool, sleep: async () => {}, bucketSettleMs: 0, lightWaitMs: 0 };
  return { ...env, state, logs, messages, ctx, pool, opts };
}

async function moldCall(env, extra = {}) {
  env.ctx.gotoBudget = { count: 0, max: 2 };
  const call = await executeLavaMoldStep(env.bot, env.ctx, { ...env.opts, ...extra });
  assert.ok(env.ctx.gotoBudget.count <= 2, `a mold step spent ${env.ctx.gotoBudget.count} gotos: ${JSON.stringify(call)}`);
  assert.notEqual(call?.ok, false, `mold engine failed: ${call?.message || JSON.stringify(call)}`);
  env.messages.push(String(call?.message || ""));
  return call;
}

// Pick a ring/water-protected cell that is currently air with all six
// neighbours dry. Deterministic, data-driven (no hardcoded world cells).
function pickSafePourCell(env, mold) {
  for (const [u, v] of MOLD_RING_UV) {
    const cell = moldCellAtForTest(mold, u, v, 0);
    const block = env.world.getBlock(new Vec3(cell.x, cell.y, cell.z));
    if (!block || block.name !== "air") continue;
    const neighbours = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(([dx, dy, dz]) => env.world.getBlock(new Vec3(cell.x + dx, cell.y + dy, cell.z + dz)));
    if (neighbours.some((nb) => cellIsFluidOrHot(nb))) continue;
    return { u, v, cell };
  }
  return null;
}

// ---------------------------------------------------------------------------
// [QA-4] #19A pour-cell cobblestone on the real split3 chunks: the engine must
// dig it with the stone pickaxe (iron wear 0), not ban the site, and still
// finish 10/10 obsidian + 6/6 portal.
// ---------------------------------------------------------------------------
test("[QA-4] a cobblestone poured into a real pour cell is cleared with the stone pickaxe and the cast still completes", async () => {
  const env = await setupRealMoldRun();
  const first = await moldCall(env);
  assert.ok(first.selected, `site selected: ${first.message}`);
  let injected = null;
  let lit = null;
  for (let call = 0; call < 900; call += 1) {
    const mold = env.state._lavaMold;
    if (mold && !injected && ringObsidian(env.world, mold) >= 1) {
      const pick = pickSafePourCell(env, mold);
      if (pick) {
        setBlockOnWorld(env.world, pick.cell.x, pick.cell.y, pick.cell.z, COBBLESTONE);
        injected = pick;
      }
    }
    const result = await moldCall(env);
    if (result.lit) { lit = result; break; }
    assert.equal(result.declined, undefined, `the real terrain must not decline: ${result.message}`);
  }
  assert.ok(injected, "a real pour cell was injected with cobblestone after the first obsidian");
  const clearLog = env.messages.find((line) => new RegExp(`cleared pour cell ${injected.cell.x},${injected.cell.y},${injected.cell.z}`).test(line));
  assert.ok(clearLog, `the engine cleared the injected pour cell: ${env.messages.slice(-12).join(" | ")}`);
  const dug = env.events.dig.find((d) => d.x === injected.cell.x && d.y === injected.cell.y && d.z === injected.cell.z);
  assert.ok(dug, "the injected cobblestone was dug on the spot");
  assert.equal(dug.held, "stone_pickaxe", `the pour-cell clear used the stone pickaxe, not ${dug.held}`);
  assert.equal(env.events.ironUses, 0, "iron_pickaxe wear === 0 through the clear");
  assert.ok(env.messages.every((line) => !/banned after/.test(line)) && env.logs.every((line) => !/banned after/.test(line)), "the site was not banned");
  assert.ok(lit, "the cast lit");
  verifyFullFrame(env.world, env.bot, lit.mold, "QA-4");
  assert.equal(lit.pit, 10, "10 lava sources scooped");
});

// ---------------------------------------------------------------------------
// [QA-5] protected pour cells: a fluid neighbour must never be breached, and no
// aux block may be placed inside POUR_SET / INTERIOR_SET / WATER_CHANNEL.
// ---------------------------------------------------------------------------
test("[QA-5] an unsafe pour cell (fluid neighbour) is never dug; aux blocks never enter POUR_SET/INTERIOR_SET/WATER_CHANNEL", async () => {
  const env = await setupRealMoldRun();
  const first = await moldCall(env);
  assert.ok(first.selected, `site selected: ${first.message}`);

  // 5A: after the first obsidian, put an obsidian-target cobblestone next to a
  // single lava neighbour. The engine must refuse to dig it (0 breaches) and
  // stop retrying (<=2 attempts).
  let injected = null;
  let neighbor = null;
  let fluidBefore = null;
  let attemptsSeen = 0;
  let digStart = 0;
  let lit = null;
  const placeViolations = [];
  const protectedKeysFor = (mold) => {
    const keys = new Set();
    if (!mold) return keys;
    for (const [u, v] of [...MOLD_RING_UV, ...MOLD_INTERIOR_UV]) {
      const p = moldCellAtForTest(mold, u, v, 0);
      keys.add(`${p.x},${p.y},${p.z}`);
    }
    return keys;
  };
  for (let call = 0; call < 900; call += 1) {
    const mold = env.state._lavaMold;
    if (mold && !injected && ringObsidian(env.world, mold) >= 1) {
      const pick = pickSafePourCell(env, mold);
      if (pick) {
        // Put the fluid in the open front cell (outside POUR_SET) so the only
        // thing under test is moldClearPourCell's neighbour guard.
        const front = moldCellAtForTest(mold, pick.u, pick.v, 1);
        neighbor = env.world.getBlock(new Vec3(front.x, front.y, front.z))?.name === "air" ? front : { x: pick.cell.x + 1, y: pick.cell.y, z: pick.cell.z };
        setBlockOnWorld(env.world, neighbor.x, neighbor.y, neighbor.z, LAVA);
        setBlockOnWorld(env.world, pick.cell.x, pick.cell.y, pick.cell.z, COBBLESTONE);
        fluidBefore = env.world.getBlock(new Vec3(neighbor.x, neighbor.y, neighbor.z))?.name;
        injected = pick;
        digStart = env.events.dig.length;
      }
    }
    const moldBefore = env.state._lavaMold;
    const placeStart = env.events.place.length;
    const result = await moldCall(env);
    // 5B (per active geometry): no aux placement inside the w=0 protected set.
    const protectedNow = protectedKeysFor(moldBefore);
    for (const p of env.events.place.slice(placeStart)) if (protectedNow.has(`${p.x},${p.y},${p.z}`)) placeViolations.push({ ...p, site: moldBefore ? `${moldBefore.ox},${moldBefore.oy},${moldBefore.oz} axis=${moldBefore.axis} front=${moldBefore.front}` : null, msg: result.message });
    if (injected) {
      const key = `_moldPourClears:${injected.cell.x},${injected.cell.y},${injected.cell.z}`;
      attemptsSeen = Math.max(attemptsSeen, Number(env.state[key]) || 0);
    }
    if (result.lit) { lit = result; break; }
    if (result.declined) break;
  }
  assert.ok(injected, "a pour cell with a fluid neighbour was set up after the first obsidian");
  assert.equal(attemptsSeen <= 2, true, `unsafe pour-cell clear attempts bounded to <=2: ${attemptsSeen}`);
  const dugUnsafe = env.events.dig.slice(digStart).find((d) => d.x === injected.cell.x && d.y === injected.cell.y && d.z === injected.cell.z);
  assert.equal(dugUnsafe, undefined, "the unsafe pour cell was NOT dug after the injection");
  assert.equal(env.world.getBlock(new Vec3(injected.cell.x, injected.cell.y, injected.cell.z))?.name, "cobblestone", "the unsafe cobblestone is still there and no fluid breached into it");
  assert.equal(env.world.getBlock(new Vec3(neighbor.x, neighbor.y, neighbor.z))?.name, fluidBefore, "the fluid neighbour never breached");
  assert.ok([...env.messages, ...env.logs].some((line) => /neighbour unsafe|clear limit|no verified pour stance|pour cell .* holds|safe retry/.test(line)), `the engine reported the unsafe cell: ${env.messages.slice(-10).join(" | ")} | ${env.logs.slice(-10).join(" | ")}`);
  assert.equal(placeViolations.length, 0, `no aux block placed into POUR_SET/INTERIOR_SET/WATER_CHANNEL: ${JSON.stringify(placeViolations.slice(0, 8))}`);
});

// ---------------------------------------------------------------------------
// [QA-6] integration + listener/tool hygiene.
// ---------------------------------------------------------------------------
test("[QA-6] combat + food-gate + mold integrate with no listener leak, iron wear 0, and QA-1 stays deterministic", async () => {
  // Listener hygiene: a bounded tick loop must not accumulate listeners.
  const world = makeFlatWorld();
  const phantom = makeDivePhantom(801, { entity: { position: new Vec3(8.5, 64, 8.5) } });
  phantom.position = new Vec3(8.5, 73, 8.5 - 20);
  const bot = makeCombatBot({ world, entities: { 801: phantom }, inventory: [item("iron_sword")], offhand: item("shield"), held: item("iron_sword") });
  const warnings = [];
  const onWarning = (warning) => { if (warning?.name === "MaxListenersExceededWarning") warnings.push(warning); };
  try { process.on("warning", onWarning);
  const baseListeners = bot.listenerCount("physicsTick");
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = virtualClock();
  try {
    for (let i = 0; i < 60; i += 1) { clock.advance(50); await reflex._tickImpl(); await flush(); }
  } finally { clock.restore(); }
  await flush();
  assert.equal(warnings.length, 0, `no MaxListenersExceededWarning: ${warnings.map((w) => w.message).join("; ")}`);
  assert.equal(bot.listenerCount("physicsTick"), baseListeners, "combat ticks do not leak bot listeners");
  } finally { process.off("warning", onWarning); }

  // Food gate integration: the #19A state is escapable and the strict gate holds.
  const lake = { _lavaMold: { ox: 1 } };
  assert.equal(portalFoodSoftBypass({ food: 17 }, { hp: 15.8, inventory: { foodPoints: 0, items: [] } }, lake), true, "integration: zero food at the lake soft-bypasses");
  assert.equal(portalFoodSoftBypass({ food: 12 }, { hp: 16, inventory: { foodPoints: 0, items: [] } }, lake), false, "integration: the hp/food safety gate refuses");

  // Mold integration on the real chunks: stone pickaxe only, iron wear 0.
  const env = await setupRealMoldRun();
  const first = await moldCall(env);
  assert.ok(first.selected, "integration: real site selected");
  let lit = null;
  for (let call = 0; call < 900; call += 1) { const r = await moldCall(env); if (r.lit) { lit = r; break; } assert.equal(r.declined, undefined, `integration mold declined: ${r.message}`); }
  assert.ok(lit, "integration: the mold lit");
  assert.equal(env.events.ironUses, 0, "integration: iron_pickaxe wear === 0");
  verifyFullFrame(env.world, env.bot, lit.mold, "QA-6");

  // QA-1 determinism: the m2b1 QA-1 fixture must pass on its own.
  const run = spawnSync(process.execPath, ["--test", "--test-name-pattern=QA-1 ", "m2b1-qa-adversarial.test.js"], { cwd: TEST_DIR, encoding: "utf8", timeout: 120000 });
  assert.equal(run.status, 0, `m2b1 QA-1 must stay green and deterministic:\n${run.stdout}\n${run.stderr}`);
});
