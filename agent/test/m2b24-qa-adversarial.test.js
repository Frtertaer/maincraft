// #19Y, d7acf15. Observe real CombatReflex calls, including attempts later vetoed.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { setImmediate as drain } from "node:timers/promises";
import { inspect, isDeepStrictEqual } from "node:util";
import { Vec3 } from "vec3";
import { CombatReflex } from "../src/combat-reflex.js";
import { hasLosTo } from "../src/insurance.js";

const warnings = [];
function onWarning(w) {
  if (w.name === "MaxListenersExceededWarning") warnings.push(w.message);
}

// Collect independent failures so an early broken shield cannot mask later races.
function scenarios(run) {
  return async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    const errors = [];
    const check = (label, got, want) => {
      if (!isDeepStrictEqual(got, want)) errors.push(`${label}: got ${inspect(got)}, expected ${inspect(want)}`);
    };
    await run(check, (ms) => t.mock.timers.tick(ms));
    await drain();
    check("listener warnings", warnings, []);
    assert.equal(errors.length, 0, errors.join("\n"));
  };
}

const sword = "iron_sword", pick = "iron_pickaxe";
const item = (name, slot) => ({ name, slot, count: 1, durabilityUsed: 0 });
const mob = (name, position, id = 1) => ({
  id, name, type: "mob", kind: "Hostile mobs", isValid: true, hp: 20,
  position, velocity: new Vec3(0, 0, 0), height: 1.95,
});

function scene({ shield = "offhand", hp = 18, air = 20, deep = false, dry = false,
  d = 1, hand = sword, weapon = sword, lock = true, food = 20 } = {}) {
  const bot = new EventEmitter(), slots = Array(46).fill(null);
  const p = new Vec3(0.5, 64, 0.5), enemy = mob("drowned", p.offset(d, 0, 0));
  const keys = { forward: false, back: false, left: false, right: false, jump: false };
  const log = { equips: [], raises: [], drops: 0, hits: [], wear: 0, aims: [], looks: [],
    presses: [], goals: [], bites: 0, broken: 0 };
  slots[36] = item(hand, 36);
  if (weapon && hand !== weapon) slots[37] = item(weapon, 37);
  if (shield === "offhand") slots[45] = item("shield", 45);
  if (shield === "bag") slots[9] = item("shield", 9);
  if (food < 20) slots[38] = item("bread", 38);
  Object.assign(bot, {
    entity: { id: 100, type: "player", position: p, yaw: 0, pitch: 0, onGround: dry,
      isInWater: !dry, height: 1.8, effects: {}, velocity: new Vec3(0, 0, 0) },
    game: { dimension: "minecraft:overworld" }, health: hp, oxygenLevel: air, food,
    inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
    heldItem: slots[36], quickBarSlot: 0, _toolLock: lock, _shieldUseActive: false, usingHeldItem: false,
    // Swim north to land. In dry scenes the spit extends west, water on both flanks.
    blockAt(pos) {
      const position = pos.floored(), { x, y, z } = position;
      const shore = dry ? z === 0 && x <= 0 : x === 0 && z < 0;
      const wall = bot.wall && x === 1 && y <= 66;
      const name = y < 64 || wall ? "stone" : !shore && y <= (deep ? 65 : 64) ? "water" : "air";
      return { position, name, boundingBox: name === "stone" ? "block" : "empty" };
    },
    pathfinder: { setGoal(g) { if (g) log.goals.push(g); }, async goto(g) { log.goals.push(g); } },
    setControlState(k, v) { keys[k] = v; if (v) log.presses.push(k); },
    clearControlStates() { for (const k in keys) keys[k] = false; },
    async look(yaw) { bot.entity.yaw = yaw; log.looks.push(yaw); },
    async lookAt(pos) {
      log.aims.push(pos);
      const delta = pos.minus(bot.entity.position);
      bot.entity.yaw = Math.atan2(-delta.x, -delta.z);
    },
    activateItem(off) { log.raises.push([off, slots[45]?.name, bot.entity.yaw]); bot.usingHeldItem = true; },
    deactivateItem() { log.drops++; bot.usingHeldItem = false; bot._shieldUseActive = false; },
    async consume() { log.bites++; bot.food += 5; },
    attack(e) {
      log.hits.push([e.id, bot.heldItem.name]);
      if (bot.heldItem.name === pick) log.wear++;
      if (bot.failHit) throw new Error("attack failed");
    },
    equip(it, dest) {
      log.equips.push([it.name, dest, bot._toolLock]);
      const apply = () => {
        if (dest === "off-hand") {
          slots[it.slot] = slots[45];
          slots[45] = it;
          it.slot = 45;
        } else if (dest === "hand") {
          bot.heldItem = it;
          bot.quickBarSlot = it.slot - 36;
        }
      };
      return bot.onEquip ? bot.onEquip(apply) : Promise.resolve(apply());
    },
  });
  bot.entities = { 100: bot.entity, 1: enemy };
  const c = new CombatReflex({ bot, log() {} }), calls = {};
  for (const method of ["_faceThreat", "_startBlock", "_stopBlock", "_ensureShieldOffhand",
    "_meleeHit", "_burnTick", "_waterSurvivalTick", "_strafeAround", "_chaseGoal"]) {
    const original = c[method];
    calls[method] = [];
    c[method] = function (...args) { calls[method].push(args); return original.apply(this, args); };
  }
  const tick = async () => { await c._tick(); await drain(); };
  const escaping = () => {
    const yaw = bot.entity.yaw;
    const north = Math.cos(yaw) * (keys.forward - keys.back) - Math.sin(yaw) * (keys.left - keys.right);
    return keys.jump && north > 0.99;
  };
  return { c, bot, enemy, slots, log, calls, keys, tick, escaping };
}

async function breakLastShield({ c, bot, slots, log }) {
  slots[45].durabilityUsed = 335;
  await c._startBlock();
  assert.deepEqual([c._blocking, bot._shieldUseActive, log.broken], [true, true, 0]);
  // The slot update precedes use-state reconciliation after the final durability point.
  if (++slots[45].durabilityUsed === 336) { slots[45] = null; log.broken++; }
  assert.deepEqual([log.broken, slots[45], bot.inventory.items().some(i => i.name === "shield")], [1, null, false]);
}

const shieldEquip = ["shield", "off-hand", false];
function fail(kind) {
  const error = new Error("server rejected equip");
  if (kind === "throw") throw error;
  return Promise.reject(error);
}

describe("m2b24-qa", () => { before(() => process.on("warning", onWarning)); after(() => process.off("warning", onWarning));
test("[QA-1] #19Y broken 0->1, spare, lock, retry and post-equip invalidation", scenarios(async (check, advance) => {
  for (const [label, opts] of [["healthy", {}], ["hurt", { hp: 10 }], ["under", { deep: true }], ["air", { air: 13 }]]) {
    const s = scene(opts), { c, bot, log, calls } = s;
    await breakLastShield(s);
    advance(40);
    await s.tick();
    check(`1A ${label} stale block/use/drops`, [c._blocking, bot._shieldUseActive, log.drops], [false, false, 1]);
    check(`1A ${label} no phantom shield`, [log.equips, calls._startBlock.length, log.raises.length], [[], 1, 1]);
    check(`1A ${label} attacks/wear`, [log.hits, log.wear], [label === "healthy" ? [[1, sword]] : [], 0]);
    if (label === "healthy") {
      check("1A immediate plain counter", calls._meleeHit.map(([, o]) => [o.plain, o.reblock]), [[true, false]]);
    } else check(`1A ${label} swim to dry bank`, s.escaping(), true);
  }
  {
    // First observed hurt after the loss: no local block flags left, sword selected.
    const { c, log, tick } = scene({ shield: "none", lock: false });
    await tick();
    check("1A #19Y all flags down", [log.hits, log.equips, log.raises, c._blocking], [[[1, sword]], [], [], false]);
    advance(249);
    await tick();
    check("1A keep sword cooldown", log.hits.length, 1);
  }
  {
    const { c, bot, slots, log, calls, tick } = scene({ shield: "bag" });
    const gate = Promise.withResolvers();
    bot.onEquip = apply => gate.promise.then(apply);
    const pending = tick();
    check("1B pending lock", [bot._toolLock, log.equips], [false, [shieldEquip]]);
    const concurrent = c._ensureShieldOffhand();
    check("1B single in-flight equip", log.equips.length, 1);
    gate.resolve();
    await Promise.all([pending, concurrent]);
    check("1B restored lock and slot", [bot._toolLock, slots[45]?.name, slots[9]], [true, "shield", null]);
    check("1B face before offhand raise", log.raises[0], [true, "shield", -Math.PI / 2]);
    check("1B live block", [calls._startBlock.length > 0, c._blocking, bot._shieldUseActive], [true, true, true]);
    advance(250);
    await tick();
    check("1B lookAt on counter", log.aims.some(p => p.x === 1.5 && p.z === 0.5), true);
  }
  for (const kind of ["throw", "reject"]) for (const lock of [true, false]) {
    const { c, bot, log, tick } = scene({ shield: "bag", hp: 12, lock });
    bot.onEquip = () => fail(kind);
    await tick();
    const label = `1B ${kind} lock=${lock}`;
    check(label, [bot._toolLock, log.equips, log.raises], [lock, [shieldEquip], []]);
    advance(1199);
    await tick();
    check(label + " 1199ms", [bot._toolLock, log.equips.length], [lock, 1]);
    advance(1);
    bot.onEquip = null;
    await tick();
    check(label + " 1200ms", [bot._toolLock, log.equips, c._blocking], [lock, [shieldEquip, shieldEquip], true]);
  }
  for (const dry of [false, true]) for (const change of ["empty", "off", "dead", "owner"]) {
    const { c, bot, enemy, log, slots, calls, tick } = scene({ shield: "bag", dry, hp: change === "empty" ? 12 : 18 });
    const gate = Promise.withResolvers(), label = `1C ${dry ? "bank" : "water"} ${change}`;
    let owner = Symbol("fight");
    if (change === "owner") {
      const control = { isOwner: t => t === owner, assertOwner(t) { if (t !== owner) throw Error("expired"); } };
      assert.equal(c.engage({ entity: enemy, ownerToken: owner, control }), true);
    }
    bot.onEquip = apply => gate.promise.then(() => { if (change !== "empty") apply(); });
    const pending = tick();
    assert.deepEqual(log.equips, [shieldEquip], label + " entered await");
    if (change === "off") c.setMode("off");
    if (change === "dead") { enemy.hp = 0; enemy.isValid = false; delete bot.entities[1]; }
    if (change === "owner") owner = Symbol("replacement");
    gate.resolve();
    await pending;
    check(label + " slot/lock", [slots[45]?.name, bot._toolLock], [change === "empty" ? undefined : "shield", true]);
    check(label + " face/start/raise/hit/equip counts", [calls._faceThreat.length, calls._startBlock.length,
      log.raises.length, log.hits.length, log.equips.length], [0, 0, 0, 0, 1]);
    check(label + " no stale block", c._blocking, false);
  }
  {
    const s = scene({ shield: "bag" }), { bot, log, tick } = s;
    const gate = Promise.withResolvers();
    bot.onEquip = apply => gate.promise.then(apply);
    const pending = tick();
    assert.deepEqual(log.equips, [shieldEquip]);
    bot.oxygenLevel = 10;
    gate.resolve();
    await pending;
    check("1C oxygen fell during equip", [log.hits, log.drops, s.escaping()], [[], 0, true]);
  }
}));

test("[QA-2] explicit off, wet vs dry shelter and dry edge with a prior target lock", scenarios(async (check) => {
  for (const opts of [{ deep: true }, { air: 10 }]) {
    const { c, bot, slots, log, keys, calls, tick } = scene(opts);
    await tick();
    assert.ok(c._blocking && keys.jump);
    c.setMode("off");
    check("2A release now", [c.mode, c._blocking, bot._shieldUseActive, log.drops, keys.jump], ["off", false, false, 1, false]);
    // Both an already equipped shield and a spare must be left alone.
    if (!opts.deep) { slots[9] = item("shield", 9); slots[45] = null; }
    log.presses.length = 0;
    bot._inShelter = bot._burrowActive = true;
    await tick();
    check(`2A off ${opts.deep ? "under" : "low air"} water/equips/raises/keys/block/flags`,
      [calls._waterSurvivalTick.length, log.equips.length, log.raises.length, log.presses,
        c._blocking, bot._inShelter, bot._burrowActive], [1, 0, 1, [], false, true, true]);
  }
  for (const flag of ["_inShelter", "_burrowActive"]) for (const dry of [false, true]) {
    const s = scene({ dry, deep: !dry, hp: 12, shield: "bag" }), { bot, c, log, calls } = s;
    bot[flag] = true;
    if (!dry && flag === "_burrowActive") bot.entity.isInWater = false; // delayed physics, wet eyes
    c.setMode("auto");
    await s.tick();
    if (dry) {
      check("2B dry " + flag, [bot[flag], calls._waterSurvivalTick.length, log.equips, log.raises, log.presses, log.goals],
        [true, 0, [], [], [], []]);
    } else {
      check("2B submerged " + flag, [bot[flag], calls._waterSurvivalTick.length, c._blocking, s.escaping(), log.hits],
        [false, 1, true, true, []]);
    }
  }
  for (const locked of [false, true]) {
    const { bot, c, enemy, calls, log, tick } = scene({ dry: true, d: 2.5 });
    if (locked) {
      const wet = enemy.position;
      enemy.position = bot.entity.position.offset(-2, 0, 0);
      assert.equal(c._drownedInWater(enemy), false);
      assert.equal(c.engage({ entity: enemy }), true);
      enemy.position = wet;
    }
    assert.equal(c._isInWater(), false);
    assert.ok(c._drownedInWater(enemy));
    for (const dz of [-1, 1]) assert.equal(bot.blockAt(bot.entity.position.offset(0, 0, dz)).name, "water");
    assert.equal(bot.blockAt(bot.entity.position.offset(1, 0, 0)).name, "water");
    await tick();
    check("2C edge defense", [c._blocking, log.raises[0], calls._waterSurvivalTick.length],
      [true, [true, "shield", -Math.PI / 2], 0]);
    check(`2C locked=${locked} chase/strafe/goals/wet steps`, [calls._chaseGoal.filter(([g]) => g).length,
      calls._strafeAround.length, log.goals.length, log.presses.filter(k => ["forward", "left", "right"].includes(k))],
      [0, 0, 0, []]);
  }
}));

test("[QA-3] exposed eating, escape, shield warm-up, weapon faults and release", scenarios(async (check, advance) => {
  for (const shield of ["offhand", "broken", "none"]) for (const d of [1.5, 4.5]) {
    const s = scene({ shield: shield === "broken" ? "offhand" : shield, d, hp: 10, food: 10, lock: false });
    const { c, log } = s;
    if (shield === "offhand") await c._startBlock();
    if (shield === "broken") await breakLastShield(s);
    const ate = await c._tryEat(d === 1.5);
    check(`3A ${shield}@${d} ate/bites/food equips`, [ate, log.bites, log.equips.filter(([n]) => n === "bread").length],
      [false, 0, 0]);
    if (shield === "offhand") check("3A keep shield", [c._blocking, log.drops], [true, 0]);
  }
  {
    const { c, log } = scene({ d: 5, shield: "none", hp: 10, food: 10, lock: false });
    check("3A positive control outside contact", [await c._tryEat(), log.bites], [true, 1]);
  }
  for (const shield of ["offhand", "none"]) {
    const { c, bot, enemy, log, slots, tick } = scene({ shield, d: 1.5, hp: 8, food: 10, lock: false });
    bot.heldItem = slots[38];
    bot.quickBarSlot = 2;
    bot._eating = bot.usingHeldItem = true;
    bot._eatBusyUntil = bot._eatingUntil = Date.now() + 1500;
    bot._lastHurtAt = Date.now();
    bot._lastMobHurt = { id: enemy.id, at: Date.now() };
    assert.ok(c._criticalEatInterrupt(enemy));
    await tick();
    check("3A cancel active bite " + shield, [c._eatLockActive(), log.drops > 0, c._blocking, log.hits],
      [false, true, shield === "offhand", []]);
  }
  for (const opts of [{ hp: 12 }, { deep: true }, { air: 10 }]) for (const shield of ["offhand", "none"]) {
    const s = scene({ ...opts, shield, food: 10 }), { c, log } = s;
    if (shield === "offhand") await c._startBlock();
    advance(300);
    await s.tick();
    check(`3B ${shield} ${JSON.stringify(opts)}`, [s.escaping(), c._blocking, log.drops, log.hits, log.bites],
      [true, shield === "offhand", 0, [], 0]);
  }
  {
    const { c, log, tick } = scene({ hp: 13 });
    await tick();
    advance(249);
    await tick();
    check("3B no trade before 250ms", [log.hits.length, log.drops, c._blocking], [0, 0, true]);
    advance(1);
    await tick();
    check("3B warmed counter", [log.hits, c._blocking], [[[1, sword]], true]);
  }
  {
    const { c, log, tick } = scene();
    await c._startBlock();
    advance(250);
    await tick();
    check("3B charged swing", log.hits, [[1, sword]]);
    advance(624);
    await tick();
    check("3B sword still charging", log.hits.length, 1);
    advance(1);
    await tick();
    check("3B sword ready again", log.hits.length, 2);
  }
  for (const fault of ["none", "alone", "throw", "reject", "attack"]) {
    const { c, bot, log, tick } = scene({ hand: pick, weapon: fault === "alone" ? null : sword });
    if (["throw", "reject"].includes(fault)) bot.onEquip = () => fail(fault);
    bot.failHit = fault === "attack";
    await c._startBlock();
    advance(250);
    await tick();
    check("3B " + fault + " sword equip", log.equips, fault === "alone" ? [] : [[sword, "hand", false]]);
    check("3B " + fault + " hits/wear/lock/reblock", [log.hits, log.wear, bot._toolLock, c._blocking, bot._shieldUseActive],
      [["none", "attack"].includes(fault) ? [[1, sword]] : [], 0, true, true, true]);
  }
  for (const weapon of [sword, null]) {
    const { bot, log, tick } = scene({ hand: pick, weapon, shield: "none" });
    await tick();
    check("3B no shield, pick + " + weapon, [log.hits, log.wear, bot._toolLock], [weapon ? [[1, sword]] : [], 0, true]);
  }
  for (const gone of ["dead", "far"]) {
    const s = scene({ deep: true }), { c, bot, enemy, log, keys, slots, calls, tick } = s;
    enemy.position = bot.entity.position.offset(0, 0, 1);
    await tick();
    assert.ok(s.escaping() && c._blocking);
    if (gone === "dead") enemy.hp = 0;
    else enemy.position = bot.entity.position.offset(0, 0, 4.51);
    await tick();
    check("3C release " + gone, [calls._stopBlock.length, log.drops, c._blocking, bot._shieldUseActive, slots[45]?.name],
      [1, 1, false, false, "shield"]);
    check("3C continue north without opposing keys " + gone, [keys.forward, keys.back, s.escaping()], [true, false, true]);
    bot.entity.position = bot.entity.position.offset(0, 0, -1);
    bot.entity.isInWater = false;
    bot.entity.onGround = true;
    assert.equal(c._isInWater(), false);
    await tick();
    check("3C landed " + gone, [keys.jump, keys.forward, keys.back, keys.left, keys.right], [false, false, false, false, false]);
  }
}));

test("[QA-4] threat filters, fire, rear dive, trident interception and axe cooldown", scenarios(async (check, advance) => {
  for (const [name, d, state] of [
    ["creeper", 3], ["warden", 3], ["wither", 3], ["drowned", 1, "dead"], ["drowned", 1, "removed"],
    ["drowned", 4.51], ["enderman", 3.5], ["piglin", 3], ["drowned", 2.5, "wall"],
  ]) for (const shield of ["bag", "offhand"]) {
    const { c, bot, enemy, slots, calls, log, tick } = scene({ d, shield, deep: true });
    enemy.name = name;
    if (name === "piglin") slots[5] = item("golden_helmet", 5);
    if (state === "dead") enemy.hp = 0;
    if (state === "removed") enemy.isValid = false;
    if (state === "wall") {
      bot.wall = true;
      assert.equal(hasLosTo(bot, enemy.position), false);
    }
    if (shield === "offhand") await c._startBlock();
    await tick();
    check(`4 filter ${name}@${d} ${state || ""} ${shield} ensure/equip/start/block/drop`,
      [calls._ensureShieldOffhand.length, log.equips.length, calls._startBlock.length, c._blocking, log.drops],
      [0, 0, shield === "offhand" ? 1 : 0, false, shield === "offhand" ? 1 : 0]);
  }
  {
    const { c, bot, calls, log, tick } = scene();
    await c._startBlock();
    advance(300);
    bot.entity.onFire = true;
    assert.ok(c._burning());
    await tick();
    check("4 fire preempts trade", [calls._burnTick.length, log.hits], [1, []]);
  }
  for (const tracked of [false, true]) {
    const { c, bot, log, tick } = scene();
    bot._moldPlacingUntil = Date.now() + 2000;
    const p = bot.entity.position;
    const phantom = bot.entities[2] = mob("phantom", p.offset(0, 7, 11), 2);
    if (tracked) {
      c._updatePhantomTracks();
      assert.equal(c._divingPhantom(), null);
      advance(400);
    }
    phantom.position = p.offset(0, 3, 6);
    phantom.velocity = new Vec3(0, -0.5, -0.6);
    await tick();
    check("4 rear dive over melee tracked=" + tracked,
      [c._lastYawOwner, Math.cos(bot.entity.yaw), c._blocking, log.hits, log.drops], ["phantom", -1, true, [], 0]);
  }
  for (const kind of ["thrower", "projectile", "melee + thrower"]) {
    const { c, bot, log, tick } = scene({ hp: 10, food: 10 });
    if (kind !== "melee + thrower") delete bot.entities[1];
    const flying = kind === "projectile", name = flying ? "trident" : "drowned";
    const e = bot.entities[2] = mob(name, bot.entity.position.offset(9.5, flying ? 1 : 0, 0), 2);
    if (flying) Object.assign(e, { type: "projectile", kind: "Projectile", velocity: new Vec3(-2, 0, 0) });
    else e.heldItem = item("trident", 0);
    bot._phaseMove = { type: "goto" };
    assert.equal(c._rangedDrownedThreat()?.e, e);
    await tick();
    check("4 intercept " + kind, [bot._phaseMove, bot._combatInterruptTarget, c._blocking, log.hits, log.bites],
      [null, "trident-drowned", true, [], 0]);
    if (kind !== "melee + thrower") check("4 face " + kind, [c._lastYawOwner, bot.entity.yaw], [name, -Math.PI / 2]);
  }
  {
    const { bot, enemy, log, c, tick } = scene({ d: 9.5 });
    enemy.heldItem = item("trident", 0);
    bot._phaseMove = { type: "goto" };
    await tick();
    check("4 surface first throw", [bot._phaseMove, c._blocking], [null, true]);
    advance(300);
    await tick();
    check("4 hold between throws", [c._blocking, log.drops], [true, 0]);
  }
  for (const shield of ["offhand", "bag"]) {
    const { c, bot, calls, log, tick } = scene({ hp: 12, shield });
    bot._shieldCooldownUntil = Date.now() + 5000;
    advance(4999);
    assert.ok(c._shieldCooldownActive());
    await tick();
    check("4 axe active " + shield, [c._shieldMeleeHold(), calls._ensureShieldOffhand.length, log.raises, c._blocking],
      [null, 0, [], false]);
    advance(1);
    check("4 axe expiry", c._shieldCooldownActive(), false);
    await tick();
    check("4 resume " + shield, [log.raises.length, c._blocking, bot._shieldUseActive], [1, true, true]);
  }
  {
    const { c, bot, log, tick } = scene({ hp: 12 });
    await c._startBlock();
    bot._shieldCooldownUntil = Date.now() + 5000;
    bot._shieldUseActive = bot.usingHeldItem = false; // server disabled the raised shield
    await tick();
    check("4 axe invalidates old hold", [c._blocking, log.raises.length], [false, 1]);
    advance(5000);
    await tick();
    check("4 re-raise after axe", [c._blocking, log.raises.length], [true, 2]);
  }
  await drain();
  check("4 MaxListenersExceededWarning", warnings.length, 0);
}));

test("[QA-5] immutable 8407e5a..d7acf15, frozen files, coordinates and hygiene", async () => {
  const cwd = new URL("../../", import.meta.url);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const author = ["8407e5a", "d7acf15"];
  const rows = git("diff", "--numstat", ...author, "--", "agent/src/").trim().split("\n").map(r => r.split("\t"));
  assert.deepEqual(rows.map(r => r[2]), ["agent/src/combat-reflex.js"]);
  const [[added, deleted]] = rows;
  assert.ok(Number(added) - Number(deleted) <= 55);
  assert.equal(git("diff", "--name-only", ...author, "--", "agent/test/"), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => `agent/src/${n}.js`);
  assert.equal(git("diff", "875ed33", "d7acf15", "--", ...frozen), "");
  assert.equal(git("diff", ...author, "--", ...frozen), "");
  const lines = git("diff", ...author, "--", "agent/src/").split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++ "));
  // A scalar for-of visits separate numbers. A nested array still denotes a vector.
  const scalarLoop = /\bfor\s*\(\s*(?:let|const|var)\s+\w+\s+of\s+\[\s*(?:-?\d+\s*,\s*)+-?\d+\s*\]\s*\)/g;
  const hasXYZ = l => /\b-?\d+\s*,\s*-?\d+\s*,\s*-?\d+\b/.test(l.replace(scalarLoop, ""));
  assert.ok(hasXYZ("for (const p of [[-7, 9, 3]])") && hasXYZ("new Vec3(1, 0, -1)"));
  assert.deepEqual(lines.filter(l => /\b-?\d+,-?\d+,-?\d+\b/.test(l)), []);
  assert.deepEqual(lines.filter(hasXYZ), []);
  assert.deepEqual(lines.filter(l => /\b[xyz]\s*[:=]\s*-?\d/.test(l)), []);
  assert.equal(git("diff", "--check", ...author), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 550);
  assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+$/m);
  assert.equal(self.includes("HE" + "AD"), false);
  assert.doesNotMatch(self, /\bsetTimeout\s*\(/);
  await drain();
  assert.deepEqual(warnings, []);
}); });
