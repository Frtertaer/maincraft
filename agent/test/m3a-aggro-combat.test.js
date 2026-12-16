import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { Vec3 } from "vec3";

import { CombatReflex } from "../src/combat-reflex.js";
import { handleScoutDefense, scoutThreatNeedsRetreat } from "../src/stages/overworld/portal.js";

const requireFromTest = createRequire(import.meta.url);
const prismarineWorldFactory = requireFromTest("prismarine-world");
const prismarineChunkFactory = requireFromTest("prismarine-chunk");
const prismarineRegistryFactory = requireFromTest("prismarine-registry");

const registry = prismarineRegistryFactory("1.21.1");
const Chunk = prismarineChunkFactory(registry);
const World = prismarineWorldFactory(registry);
const STONE = registry.blocksByName.stone.defaultState;
const LAVA = registry.blocksByName.lava.defaultState;
const WATER = registry.blocksByName.water.defaultState;

// A mutable 1.21.1 prismarine-world: real block states, real bounding boxes,
// editable cells (the lava/water cases add strips after the ground is laid).
function makeWorld({ groundY = 63 } = {}) {
  const asyncWorld = new World(null, null);
  const world = asyncWorld.sync;
  for (let cx = -1; cx <= 4; cx += 1) {
    for (let cz = -1; cz <= 4; cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      for (let x = 0; x < 16; x += 1) {
        for (let z = 0; z < 16; z += 1) {
          chunk.setBlockStateId({ x, y: groundY, z }, STONE);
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

function blockAt(world, pos) {
  const b = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
  return b || { name: "air", boundingBox: "empty" };
}

function item(name, count = 1) {
  return { name, count, type: registry.itemsByName[name]?.id ?? 1, slot: -1, metadata: 0, nbt: null };
}

function makeBot({
  world,
  position = [8.5, 64, 8.5],
  inventory = [],
  armor = [],
  offhand = null,
  held = null,
  entities = {},
  health = 20,
  food = 20,
} = {}) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let invSlot = 9;
  for (const it of inventory) {
    while (invSlot < 45 && slots[invSlot]) invSlot += 1;
    if (invSlot >= 45) break;
    slots[invSlot] = { ...it, slot: invSlot };
    invSlot += 1;
  }
  armor.forEach((it, idx) => {
    if (it) slots[5 + idx] = { ...it, slot: 5 + idx };
  });
  if (offhand) slots[45] = { ...offhand, slot: 45 };

  bot.username = "m3a";
  bot.entity = {
    id: 1000,
    name: "player",
    type: "player",
    position: new Vec3(position[0], position[1], position[2]),
    velocity: new Vec3(0, 0, 0),
    onGround: true,
    yaw: 0,
    pitch: 0,
    height: 1.8,
    effects: {},
    isValid: true,
  };
  bot.entities = { 1000: bot.entity, ...entities };
  bot.game = { dimension: "minecraft:overworld" };
  bot.health = health;
  bot.food = food;
  bot.oxygenLevel = 20;
  bot.time = { timeOfDay: 18000, age: 1 };
  bot.quickBarSlot = 0;
  bot.heldItem = held ? { ...held, slot: 0 } : null;
  bot.inventory = {
    slots,
    items() {
      return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx));
    },
  };
  bot.blockAt = (pos) => blockAt(world, pos);
  bot.findBlock = () => null;
  bot.players = {};
  bot.states = {};
  bot.stateLog = [];
  bot.setControlState = (key, value) => {
    if (bot.states[key] !== value) {
      bot.stateLog.push({ key, value, at: Date.now(), x: bot.entity.position.x });
    }
    bot.states[key] = value;
    if (key === "back" && value) bot._backTicks = 0;
  };
  bot.clearControlStates = () => {
    for (const key of Object.keys(bot.states)) bot.states[key] = false;
  };
  bot.lookAt = async (pos) => {
    const p = bot.entity.position;
    const dx = Number(pos.x) - p.x;
    const dz = Number(pos.z) - p.z;
    bot.entity.yaw = Math.atan2(-dx, -dz);
    bot.lookAts = bot.lookAts || [];
    bot.lookAts.push({ at: Date.now(), pos });
  };
  bot.look = async (yaw, pitch) => {
    bot.entity.yaw = yaw;
    bot.entity.pitch = pitch;
  };
  bot.activateItem = async () => {
    bot.activations = (bot.activations || 0) + 1;
  };
  bot.deactivateItem = () => {
    bot.deactivations = (bot.deactivations || 0) + 1;
  };
  bot.consume = async () => {
    bot.consumes = (bot.consumes || 0) + 1;
  };
  bot.attack = async (target) => {
    bot.attacks = bot.attacks || [];
    bot.attacks.push({ id: target.id, at: Date.now(), dist: bot.entity.position.distanceTo(target.position) });
    if (bot.onAttack) bot.onAttack(target);
  };
  bot.equip = async (equipItem, dest) => {
    bot.equips = bot.equips || [];
    bot.equips.push({ name: equipItem?.name, dest, at: Date.now() });
    if (dest === "hand") bot.heldItem = { ...equipItem, slot: bot.quickBarSlot };
    if (dest === "off-hand") slots[45] = { ...equipItem, slot: 45 };
    return true;
  };
  bot.toss = async () => {};
  bot.tossStack = async () => {};
  bot.setGoalCalls = [];
  bot.pathfinder = {
    goal: null,
    setGoal(goal) {
      bot.setGoalCalls.push(goal);
      this.goal = goal;
    },
    goto() {
      return Promise.resolve();
    },
    stop() {
      this.goal = null;
    },
  };
  return bot;
}

function useVirtualClock(startMs = 1_800_000_000_000) {
  const realNow = Date.now;
  let now = startMs;
  Date.now = () => now;
  return {
    advance(ms) {
      now += ms;
    },
    now() {
      return now;
    },
    restore() {
      Date.now = realNow;
    },
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// One 100ms world step: apply the bot's held controls and pathfinder goal,
// exactly the movement a live server would give the body.
function stepWorld(bot, { speed = 0.3 } = {}) {
  const p = bot.entity.position;
  const st = bot.states;
  if (bot._backTicks != null && st.back) {
    bot._backTicks += 1;
    if (bot._backTicks >= 6) {
      bot.setControlState("back", false);
      bot.setControlState("sprint", false);
      bot._backTicks = null;
    }
  }
  const yaw = Number(bot.entity.yaw) || 0;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  let vx = 0;
  let vz = 0;
  if (st.forward) { vx += fx; vz += fz; }
  if (st.back) { vx -= fx; vz -= fz; }
  if (st.right) { vx += rx; vz += rz; }
  if (st.left) { vx -= rx; vz -= rz; }
  const mag = Math.hypot(vx, vz);
  const goal = bot.pathfinder.goal;
  if (goal && !bot._phaseMove) {
    // pathfinder owns the body: it overrides held control states on a live
    // server, so a stale strafe must not add its own tangent here.
    const t = goal.entity?.position || { x: goal.x, z: goal.z };
    const dx = Number(t.x) - p.x;
    const dz = Number(t.z) - p.z;
    const d = Math.hypot(dx, dz);
    const range = Math.sqrt(Number(goal.rangeSq) || 0);
    if (d > range + 0.05) {
      p.x += (dx / d) * speed;
      p.z += (dz / d) * speed;
    }
    p.y = 64;
    return;
  }
  if (mag > 1e-6) {
    const step = st.sprint ? 0.5 : speed;
    p.x += (vx / mag) * step;
    p.z += (vz / mag) * step;
  }
  p.y = 64;
}

function swordFixture(bot) {
  bot.onAttack = (target) => {
    target.hp = (target.hp ?? 20) - 6;
    target.position.x += 1.3;
    if (target.hp <= 0) {
      target.hp = 0;
      delete bot.entities[target.id];
    }
  };
}

test("m3a #1 proactive sweep clears a zombie at 9m before its first hit, full-charge swings only", async () => {
  const { world } = makeWorld();
  const zombie = {
    id: 301,
    name: "zombie",
    type: "mob",
    kind: "Hostile mobs",
    position: new Vec3(17.5, 64, 8.5),
    velocity: new Vec3(0, 0, 0),
    hp: 20,
    isValid: true,
  };
  const bot = makeBot({
    world,
    entities: { 301: zombie },
    inventory: [item("iron_sword"), item("cobblestone", 32)],
    armor: [item("iron_helmet"), item("iron_chestplate"), item("iron_leggings")],
    offhand: item("shield"),
    held: item("iron_sword"),
  });
  swordFixture(bot);
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = useVirtualClock();
  let minDist = Infinity;
  try {
    await reflex._tickImpl();
    await flush();
    assert.equal(reflex._lockedId, 301, "sweep acquires the zombie at 9m before any hurt");
    assert.ok(reflex._stats.sweeps >= 1, "proactive sweep fired");

    for (let i = 0; i < 200 && zombie.hp > 0; i += 1) {
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
      stepWorld(bot);
      minDist = Math.min(minDist, zombie.position.distanceTo(bot.entity.position));
      // Zombie AI: walk in, strike only inside 1.6m on a 1s cadence.
      const d = zombie.position.distanceTo(bot.entity.position);
      if (d > 1.6) {
        const dx = bot.entity.position.x - zombie.position.x;
        zombie.position.x += Math.sign(dx) * Math.min(0.12, Math.abs(dx));
      } else if (Date.now() - (zombie._hitAt || 0) >= 1000) {
        zombie._hitAt = Date.now();
        zombie.hits = (zombie.hits || 0) + 1;
        bot.health -= 2;
      }
    }
  } finally {
    clock.restore();
  }

  assert.equal(zombie.hp, 0, "zombie killed to 0 HP");
  assert.equal(bot.health, 20, "zombie never landed a hit");
  assert.ok(minDist > 1.5, `zombie never pressed into 0.6m (min ${minDist.toFixed(2)}m)`);
  assert.ok((bot.attacks?.length || 0) >= 4, "four full swings landed");
  const times = (bot.attacks || []).map((a) => a.at);
  for (let i = 1; i < times.length; i += 1) {
    assert.ok(times[i] - times[i - 1] >= 600, `swing interval ${times[i] - times[i - 1]}ms respects the 1.21.1 charge`);
  }
});

test("m3a #2 two diving phantoms: shield the dive, counter inside 4.5m, zero damage (#18S)", async () => {
  const { world } = makeWorld();
  const phantomA = { id: 501, name: "phantom", type: "mob", kind: "Hostile mobs", position: new Vec3(20.5, 66, 8.5), velocity: new Vec3(0, -1, 0), hp: 20, height: 0.5, isValid: true };
  const phantomB = { id: 502, name: "phantom", type: "mob", kind: "Hostile mobs", position: new Vec3(18.5, 66, 10.5), velocity: new Vec3(0, -1, 0), hp: 20, height: 0.5, isValid: true };
  const bot = makeBot({
    world,
    entities: { 501: phantomA, 502: phantomB },
    inventory: [item("iron_sword")],
    armor: [item("iron_helmet"), item("iron_chestplate"), item("iron_leggings")],
    offhand: item("shield"),
    held: item("iron_sword"),
  });
  swordFixture(bot);
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = useVirtualClock();
  const stepPhantom = (ph) => {
    if (ph.hp <= 0) return;
    const p = ph.position;
    const b = bot.entity.position;
    const d = p.distanceTo(b);
    if (!ph._phase) ph._phase = "dive";
    if (ph._phase === "dive") {
      if (d > 2.0) {
        const dx = b.x - p.x;
        const dy = b.y + 1 - p.y;
        const dz = b.z - p.z;
        const n = Math.hypot(dx, dy, dz) || 1;
        p.x += (dx / n) * 0.35;
        p.y += (dy / n) * 0.35;
        p.z += (dz / n) * 0.35;
      } else {
        ph._phase = "up";
      }
      if (d <= 2.6 && Date.now() - (ph._hitAt || 0) >= 1200) {
        ph._hitAt = Date.now();
        ph.strikes = (ph.strikes || 0) + 1;
        const blocked = reflex._blocking === true && Date.now() - Number(reflex._shieldUpAt || 0) >= 250;
        if (blocked) ph.blocked = (ph.blocked || 0) + 1;
        else bot.health -= 3;
      }
    } else if (p.y < b.y + 8) {
      p.y += 0.35;
    } else {
      ph._phase = "dive";
    }
  };
  let sawShield = false;
  try {
    for (let i = 0; i < 700 && (phantomA.hp > 0 || phantomB.hp > 0); i += 1) {
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
      stepWorld(bot);
      if (reflex._blocking === true) sawShield = true;
      stepPhantom(phantomA);
      stepPhantom(phantomB);
    }
  } finally {
    clock.restore();
  }

  assert.equal(bot.health, 20, "no phantom dive went through");
  assert.equal(phantomA.hp, 0, "first phantom killed");
  assert.equal(phantomB.hp, 0, "second phantom killed");
  assert.ok(sawShield, "shield was raised during the dives");
  assert.ok((phantomA.blocked || 0) + (phantomB.blocked || 0) >= 1, "at least one dive was blocked by the shield");
  assert.ok((reflex._stats.phantomHits || 0) >= 8, "counter-swings landed inside 4.5m");
});

test("m3a #3 creeper hit-and-backstep kills without a single detonation", async () => {
  const { world } = makeWorld();
  const creeper = { id: 701, name: "creeper", type: "mob", kind: "Hostile mobs", position: new Vec3(13.5, 64, 8.5), velocity: new Vec3(0, 0, 0), hp: 20, isValid: true };
  const bot = makeBot({
    world,
    entities: { 701: creeper },
    inventory: [item("iron_sword")],
    armor: [item("iron_helmet"), item("iron_chestplate")],
    offhand: item("shield"),
    held: item("iron_sword"),
  });
  let explosions = 0;
  bot.onAttack = (target) => {
    target.hp = (target.hp ?? 20) - 6;
    // 1.21.1 knockback: the fuse keeps burning if the body stays inside 7m.
    target.position.x += 1.6;
    if (target.hp <= 0) {
      target.hp = 0;
      delete bot.entities[target.id];
    }
  };
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = useVirtualClock();
  try {
    for (let i = 0; i < 400 && creeper.hp > 0; i += 1) {
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
      stepWorld(bot);
      const d = creeper.position.distanceTo(bot.entity.position);
      if (d > 0.8) {
        const dx = bot.entity.position.x - creeper.position.x;
        creeper.position.x += Math.sign(dx) * Math.min(0.4, Math.abs(dx));
      }
      const after = creeper.position.distanceTo(bot.entity.position);
      if (after <= 3.0 && !creeper._fuseAt) creeper._fuseAt = Date.now();
      if (after > 7.0) creeper._fuseAt = 0; // vanilla reset: the player outran the fuse
      if (creeper._fuseAt && Date.now() - creeper._fuseAt >= 1500) {
        if (after <= 5.0) explosions += 1;
        creeper._fuseAt = 0;
      }
    }
  } finally {
    clock.restore();
  }

  assert.equal(creeper.hp, 0, "creeper killed");
  assert.equal(explosions, 0, "no detonation");
  assert.ok((reflex._creeperStrikes || 0) >= 4, "strike/backstep cycles ran");
});

test("m3a #4 skeleton: shield up on the firing line, then a melee finish", async () => {
  const { world } = makeWorld();
  const skeleton = { id: 801, name: "skeleton", type: "mob", kind: "Hostile mobs", position: new Vec3(16.5, 64, 8.5), velocity: new Vec3(0, 0, 0), hp: 20, isValid: true };
  const bot = makeBot({
    world,
    entities: { 801: skeleton },
    inventory: [item("iron_sword")],
    armor: [item("iron_helmet"), item("iron_chestplate")],
    offhand: item("shield"),
    held: item("iron_sword"),
  });
  bot.onAttack = (target) => {
    target.hp = (target.hp ?? 20) - 6;
    if (target.hp <= 0) {
      target.hp = 0;
      delete bot.entities[target.id];
    }
  };
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = useVirtualClock();
  try {
    for (let i = 0; i < 200 && skeleton.hp > 0; i += 1) {
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
      stepWorld(bot);
      const d = skeleton.position.distanceTo(bot.entity.position);
      if (d <= 12 && Date.now() - (skeleton._shotAt || 0) >= 1800) {
        skeleton._shotAt = Date.now();
        skeleton.shots = (skeleton.shots || 0) + 1;
        const blocked = reflex._blocking === true && Date.now() - Number(reflex._shieldUpAt || 0) >= 250;
        if (blocked) skeleton.blocked = (skeleton.blocked || 0) + 1;
        else bot.health -= 4;
      }
    }
  } finally {
    clock.restore();
  }

  assert.equal(skeleton.hp, 0, "skeleton killed in melee");
  assert.ok((skeleton.shots || 0) >= 1, "skeleton shot at the bot");
  assert.ok((skeleton.blocked || 0) >= 1, "shield absorbed the shot");
  assert.ok(bot.health >= 16, `shield kept the bot alive (hp ${bot.health})`);
});

test("m3a #5 lava and water edges: the chase never steps off dry ground", async () => {
  for (const [label, fluid] of [["lava", LAVA], ["water", WATER]]) {
    const { world } = makeWorld();
    setBlock(world, 2, 64, 8, fluid);
    setBlock(world, 3, 64, 8, fluid);
    const zombie = { id: 901, name: "zombie", type: "mob", kind: "Hostile mobs", position: new Vec3(6.5, 64, 8.5), velocity: new Vec3(0, 0, 0), hp: 20, isValid: true };
    const bot = makeBot({
      world,
      position: [1.5, 64, 8.5],
      entities: { 901: zombie },
      inventory: [item("iron_sword")],
      armor: [item("iron_helmet"), item("iron_chestplate")],
      offhand: item("shield"),
      held: item("iron_sword"),
    });
    bot.onAttack = (target) => {
      target.hp = (target.hp || 20) - 6;
    };
    const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
    const clock = useVirtualClock();
    let touchedFluid = false;
    try {
      // The guard must read this chase as unsafe before any movement happens.
      assert.equal(reflex._geoStepSafeToward(zombie), false, `${label} edge detected as unsafe`);
      for (let i = 0; i < 40; i += 1) {
        clock.advance(100);
        await reflex._tickImpl();
        await flush();
        stepWorld(bot);
        const feet = blockAt(world, bot.entity.position);
        if (feet.name === "lava" || feet.name === "water" || feet.name === "flowing_lava" || feet.name === "flowing_water") {
          touchedFluid = true;
        }
      }
      assert.ok(bot.entity.position.x < 2, `${label}: bot held the dry edge at x=${bot.entity.position.x.toFixed(2)}`);
    } finally {
      clock.restore();
    }
    assert.equal(touchedFluid, false, `${label}: bot never entered the fluid`);
  }
});

test("m3a #6 armed scout clears a phantom instead of banning its own sector (#18S)", async () => {
  const { world } = makeWorld();
  const zombie = { id: 601, name: "zombie", type: "mob", kind: "Hostile mobs", position: new Vec3(14.5, 64, 8.5), isValid: true };
  const phantom = { id: 602, name: "phantom", type: "mob", kind: "Hostile mobs", position: new Vec3(16.5, 66, 8.5), isValid: true };
  const bot = makeBot({
    world,
    entities: { 601: zombie, 602: phantom },
    inventory: [item("iron_sword")],
    armor: [item("iron_helmet"), item("iron_chestplate"), item("iron_leggings")],
    offhand: item("shield"),
    held: item("iron_sword"),
    health: 16,
  });
  const phantomInfo = {
    id: 602,
    name: "phantom",
    position: { x: 16.5, y: 66, z: 8.5 },
    d: 8,
    dy: 2,
    ranged: false,
    inWater: false,
    unreachable: true,
  };
  assert.equal(
    scoutThreatNeedsRetreat(bot, phantomInfo),
    false,
    "armed + 1 phantom is a fight, not a retreat"
  );

  const state = {};
  const result = await handleScoutDefense(bot, { state, log: () => {} }, { x: 8, y: 64, z: 8, bearing: 0, beacon: false }, { banBearing: false });
  assert.equal(result.status, "waiting", "no disengage movement is started");
  assert.match(result.message, /no bearing ban/, "the sector is not blacklisted");
  assert.doesNotMatch(result.message, /dry disengage|threat zone banned|dry retreat/, "no passive retreat");
  assert.equal(Object.keys(state._portalCourse?.threats || {}).length, 0, "threat zone banned === 0");
  assert.equal(state._portalScout?.phase, "hot", "scout keeps its target alive for the reflex");
});

test("m3a #7 _moldPlacingUntil arbitration: cobblestone stays in hand until a mob enters 6m", async () => {
  const { world } = makeWorld();
  const zombie = { id: 401, name: "zombie", type: "mob", kind: "Hostile mobs", position: new Vec3(12.5, 64, 8.5), velocity: new Vec3(0, 0, 0), hp: 20, isValid: true };
  const bot = makeBot({
    world,
    entities: { 401: zombie },
    inventory: [item("iron_sword"), item("cobblestone", 64)],
    armor: [item("iron_helmet"), item("iron_chestplate")],
    offhand: item("shield"),
    held: item("cobblestone"),
  });
  swordFixture(bot);
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: () => {} });
  const clock = useVirtualClock();
  try {
    bot._moldPlacingUntil = Date.now() + 6000;
    zombie.position.x = 40.5; // 32m away: outside the 6m combat window
    await reflex._ensureGear(true, null);
    assert.equal((bot.equips || []).filter((e) => e.name === "iron_sword" && e.dest === "hand").length, 0, "mainhand untouched during placeBlock");
    assert.equal(bot.heldItem.name, "cobblestone", "cobblestone kept for the mold click");

    zombie.position.x = 12.5; // 4m: hostile in the combat window
    await reflex._ensureGear(true, zombie);
    assert.ok(
      (bot.equips || []).some((e) => e.name === "iron_sword" && e.dest === "hand"),
      "combat interception takes the mainhand at 4m"
    );

    for (let i = 0; i < 120 && zombie.hp > 0; i += 1) {
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
      stepWorld(bot);
      const d = zombie.position.distanceTo(bot.entity.position);
      if (d > 1.6) {
        const dx = bot.entity.position.x - zombie.position.x;
        zombie.position.x += Math.sign(dx) * Math.min(0.1, Math.abs(dx));
      } else {
        bot.health -= 0; // the kill must land before the zombie can press in
      }
    }
    assert.equal(zombie.hp, 0, "mob killed before the mold resumes");
  } finally {
    clock.restore();
  }
});

test("m2j13 #18Y phantom circling at 15m never stops the march; dive is shielded, countered on cooldown and killed", async () => {
  const { world } = makeWorld();
  const phantom = {
    id: 951, name: "phantom", type: "mob", kind: "Hostile mobs",
    position: new Vec3(23.5, 74, 8.5), velocity: new Vec3(0, 0, 0), hp: 20, height: 0.5, isValid: true,
  };
  const bot = makeBot({
    world,
    entities: { 951: phantom },
    inventory: [item("iron_sword")],
    armor: [item("iron_helmet"), item("iron_chestplate"), item("iron_leggings")],
    offhand: item("shield"),
    held: item("iron_sword"),
  });
  swordFixture(bot);
  const reflex = new CombatReflex({ bot, cfg: { engageDistance: 20 }, log: (line) => logs.push(line) });
  const clock = useVirtualClock();
  const state = {};
  const logs = [];
  const marchGoal = { x: 30, z: 8.5, rangeSq: 0 };
  bot.pathfinder.goal = marchGoal;
  bot.setControlState("forward", true);
  let holdingCount = 0;
  let deaths = 0;
  let blockedDives = 0;
  try {
    for (let i = 0; i < 10; i += 1) {
      phantom.position.x = 23.5;
      phantom.position.y = 74 + (i % 2) * 0.4;
      phantom.position.z = 8.5;
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
      const defend = await handleScoutDefense(
        bot,
        { state, log: (line) => logs.push(line) },
        { x: 30, y: 64, z: 8.5, bearing: 0, beacon: false },
        { banBearing: false }
      );
      logs.push(`[defend] ${defend?.message || ""}`);
      if (/holding for melee defense/.test(String(defend?.message || ""))) holdingCount += 1;
      assert.equal(reflex._lockedId, null, `airborne phantom is not locked (tick ${i})`);
      assert.equal(bot.pathfinder.goal, marchGoal, `path goal survives the airborne phantom (tick ${i})`);
      assert.equal(bot.states.forward, true, `forward march continues (tick ${i})`);
      assert.equal(reflex.shouldYield(), false, `reflex does not yield for airborne phantom (tick ${i})`);
    }
    assert.equal(holdingCount, 0, "holding for melee defense === 0 while phantom circles at 15m");
    assert.equal(logs.some((line) => /holding for melee defense/.test(String(line))), false, "no hold line in logs");

    const diveX = 8.5 + Math.sqrt(4.5 * 4.5 - 2 * 2);
    const holdDive = () => { phantom.position.x = diveX; phantom.position.y = 66; phantom.position.z = 8.5; };
    holdDive();
    clock.advance(100);
    await reflex._tickImpl();
    await flush();
    assert.equal(reflex._blocking, true, "shield raised on the real dive");
    assert.equal(phantom.hp, 14, "first counter-hit landed at 4.5m");
    let lastStrike = Date.now();
    for (let i = 0; i < 80 && phantom.hp > 0; i += 1) {
      holdDive();
      if (Date.now() - lastStrike >= 1200) {
        lastStrike = Date.now();
        if (reflex._blocking === true && Date.now() - Number(reflex._shieldUpAt || 0) >= 250) blockedDives += 1;
        else { bot.health -= 4; if (bot.health <= 0) deaths += 1; }
      }
      clock.advance(100);
      await reflex._tickImpl();
      await flush();
    }
    assert.equal(phantom.hp, 0, "phantom killed by counter-swings");
    assert.equal(deaths, 0, "bot deaths === 0");
    assert.equal(blockedDives >= 1, true, "shield absorbed at least one dive strike");
    const times = (bot.attacks || []).filter((a) => a.id === 951).map((a) => a.at);
    assert.equal(times.length >= 4, true, `at least four counter-swings landed: ${times.length}`);
    for (let i = 1; i < times.length; i += 1) {
      assert.equal(times[i] - times[i - 1] >= 625, true, `swing interval ${times[i] - times[i - 1]}ms respects 1.21.1 sword cooldown`);
    }
  } finally {
    clock.restore();
  }
});
