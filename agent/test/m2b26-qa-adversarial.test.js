// #19Z. Keep a separate record of actual item use, independent of the reflex's flags.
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
function watch(w) {
  if (w.name === "MaxListenersExceededWarning") warnings.push(w.message);
}

// Collect all discrepancies in a group, including those after a failed control.
function scenarios(run) {
  return async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
    const errors = [];
    function check(label, actual, expected) {
      if (!isDeepStrictEqual(actual, expected)) {
        errors.push(label + " got " + inspect(actual) + " expected " + inspect(expected));
      }
    }
    await run(check, ms => t.mock.timers.tick(ms));
    await drain();
    check("listener warnings", warnings, []);
    assert.equal(errors.length, 0, errors.join("\n"));
  };
}

const sword = "iron_sword", pick = "iron_pickaxe", meat = "cooked_mutton", rock = "cobblestone";
const item = (name, slot) => ({ name, slot, count: 1, durabilityUsed: 0 });
const rad = Math.PI / 180;
const delta = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) / rad;
const yawTo = (from, to) => Math.atan2(from.x - to.x, from.z - to.z);

function scene({ hp = 18, food = 20, hand = sword, weapon = true, shield = true, lock = false,
  wall = false, nether = false, bag = false } = {}) {
  const bot = new EventEmitter(), slots = Array(46).fill(null), p = new Vec3(0.5, 64, 0.5);
  slots[43] = item(hand, 43);
  if (weapon && hand !== sword) {
    const slot = bag ? 9 : 44;
    slots[slot] = item(sword, slot);
  }
  if (food < 20 && hand !== meat) slots[36] = item(meat, 36);
  if (shield) slots[45] = item("shield", 45);
  const log = { turns: [], aims: [], equips: [], swaps: [], raises: [], drops: 0,
    hits: [], wear: 0, bites: 0, trace: [], lines: [], upAt: 0 };
  // A cancelled server use leaves the application-owned _shieldUseActive stale.
  function cancel() {
    log.upAt = 0;
    bot.usingHeldItem = false;
  }
  function select(index) {
    if (index === bot.quickBarSlot) return;
    log.swaps.push([bot.quickBarSlot, index]);
    bot.quickBarSlot = index;
    bot.heldItem = slots[36 + index];
    cancel();
    bot.pendingBite?.resolve(); // heldItemChanged completes Mineflayer's eating task.
  }
  Object.assign(bot, {
    entity: { id: 100, type: "player", position: p, velocity: new Vec3(0, 0, 0),
      yaw: 0, pitch: 0, height: 1.8, effects: {}, onGround: true },
    game: { dimension: nether ? "minecraft:the_nether" : "minecraft:overworld" },
    inventory: { slots, items: () => slots.slice(9, 45).filter(Boolean) },
    quickBarSlot: 7, heldItem: slots[43], _toolLock: lock, _shieldUseActive: false,
    usingHeldItem: false, health: hp, food, oxygenLevel: 20,
    blockAt(pos) {
      const position = pos.floored();
      const solid = position.y < p.y || (wall && position.z === -1 && position.y <= p.y + 3);
      return { position, name: solid ? "stone" : "air", boundingBox: solid ? "block" : "empty" };
    },
    pathfinder: { setGoal() {}, async goto() {} },
    setControlState() {}, clearControlStates() {}, stopDigging() {},
    async look(yaw) { bot.entity.yaw = yaw; log.turns.push(yaw); },
    async lookAt(pos, force) {
      const yaw = yawTo(p, pos);
      log.aims.push([yaw, force]);
      await bot.look(yaw);
    },
    activateItem(off) {
      log.raises.push([off, slots[45]?.name, Date.now()]);
      log.trace.push("raise");
      if (off && slots[45]?.name === "shield") log.upAt = Date.now();
      bot.usingHeldItem = true;
    },
    deactivateItem() { log.drops++; log.trace.push("stop"); cancel(); },
    async equip(it, dest) {
      log.equips.push([it.name, dest, bot._toolLock]);
      if (bot.failEquip) throw Error("rejected equip");
      if (dest !== "hand") throw Error("unexpected offhand equip");
      if (it.slot < 36) {
        // Move the bag sword into a free hotbar slot.
        assert.equal(slots[44], null);
        slots[it.slot] = null;
        slots[44] = it;
        it.slot = 44;
      }
      select(it.slot - 36);
    },
    async consume() {
      log.bites++;
      bot.usingHeldItem = true;
      if (bot.pauseFood) {
        bot.pendingBite = Promise.withResolvers();
        return bot.pendingBite.promise;
      }
      bot.food = Math.min(20, bot.food + 6);
      cancel();
    },
    attack(e) {
      log.hits.push([e.name, bot.heldItem?.name]);
      if (bot.heldItem?.name === pick) log.wear += 2;
      log.trace.push("attack");
      if (bot.failAttack) throw Error("rejected attack");
    },
  });
  bot.entities = { 100: bot.entity };
  let next = 0;
  function spawn(name, d, degrees = 0, dy = 0) {
    const a = degrees * rad, r = Math.sqrt(d * d - dy * dy), id = ++next;
    const position = p.offset(-Math.sin(a) * r, dy, -Math.cos(a) * r);
    const velocity = name === "phantom" ? new Vec3(Math.sin(a), -0.5, Math.cos(a)) : new Vec3(0, 0, 0);
    const kind = name === "enderman" ? "Neutral mobs" : "Hostile mobs";
    return bot.entities[id] = { id, name, kind, type: "mob", position, velocity, hp: 20, isValid: true,
      height: name === "phantom" ? 0.5 : 1.95 };
  }
  const c = new CombatReflex({ bot, log: line => log.lines.push(line) });
  function hurt(e) {
    bot._lastHurtAt = c._lastHurtAt = Date.now();
    bot._lastMobHurt = { id: e.id, name: e.name, at: Date.now() };
  }
  async function tick() { await c._tick(); await drain(); }
  const up = () => c._blocking && bot._shieldUseActive && bot.usingHeldItem && log.upAt > 0;
  return { c, bot, p, log, slots, spawn, tick, hurt, up, cancel, select };
}

describe("m2b26-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
test("[QA-1] #19Z yaw throughout the tick, LOS, threat filters and rear dive priority", scenarios(async (check, advance) => {
  for (const locked of [false, true, "reblocking"]) {
    const { c, spawn, bot, log, tick, up, hurt, p } = scene({ hp: 18.4, food: 17 });
    const z = spawn("zombie", 1.8), f = spawn("phantom", 10, -160, 2);
    const label = "1A locked=" + locked;
    assert.ok(Math.abs(yawTo(p, f.position) / rad + 160) < 0.01 && hasLosTo(bot, z.position));
    if (locked) c.engage({ entity: z });
    if (locked === "reblocking") {
      await c._meleeHit(z, { plain: true, reblock: true });
      assert.deepEqual(log.hits, [["zombie", sword]]);
      log.turns.length = 0;
    }
    await c._startBlock();
    advance(466);
    hurt(z);
    check(label + " contact/pick", [c._groundMeleeContact(3.5)?.e.id, c._pickBestThreat()?.id], [z.id, z.id]);
    await tick();
    const toZombie = yawTo(p, z.position);
    check(label + " yaw never ceded (deg)", log.turns.filter(y => delta(y, toZombie) >= 45)
      .map(y => Math.round(y / rad)), []);
    const error = delta(bot.entity.yaw, toZombie);
    check(label + " final yaw error " + error.toFixed(1) + " deg, face/shield", [log.turns.length > 0, error < 45,
      c._lastYawOwner, up()], [true, true, "zombie", true]);
    if (locked === "reblocking") check(label + " warm", [c._shieldReady(), Date.now() - log.upAt], [true, 466]);
  }

  for (const [name, d, variant] of [
    ["zombie", 2, "wall"], ["zombie", 3, "wall"], ["zombie", 2, "dead"], ["zombie", 2, "gone"],
    ["creeper", 2.5], ["piglin", 2], ["enderman", 3.25], ["zombified_piglin", 2],
    ["armor_stand", 2], ["wither", 3], [null, 14], ["zombie", 3.4, "closer dive"],
  ]) {
    const { c, bot, p, log, spawn, slots, tick, up } = scene({ wall: variant === "wall" });
    const other = name && spawn(name, d);
    const near = variant === "closer dive";
    const label = "1B " + (name || "solo") + "@" + d + " " + (variant || "");
    if (variant === "dead") other.hp = other.health = 0; // before the destroy packet
    if (variant === "gone") other.isValid = false;
    if (name === "piglin") {
      slots[8] = item("golden_boots", 8);
      assert.equal(c._isHostile(other), false);
    }
    if (name === "enderman") assert.equal(c._endermanAggro(other, d), false);
    if (name) assert.equal(hasLosTo(bot, other.position), variant !== "wall");
    const f = name ? spawn("phantom", near ? 1.5 : 10, -160, near ? 0.5 : 2) : spawn("phantom", 14, 180);
    assert.ok(hasLosTo(bot, f.position) && c._phantomDiveWindow(f), label);
    if (!name) assert.equal(f.position.distanceTo(p), 14);
    check(label + " ground", c._groundMeleeContact(3.5)?.name ?? null, near ? "zombie" : null);
    if (near || !name || variant === "wall" || name === "enderman") {
      check(label + " pick", c._pickBestThreat()?.name, "phantom");
    }
    await tick();
    const aim = yawTo(p, f.position);
    check(label + " intercept/forced turn/shield", [delta(bot.entity.yaw, aim) < 45,
      log.aims.some(([y, force]) => force && delta(y, aim) < 1 && delta(y, 0) > 45), up()], [true, true, true]);
  }
  const { c, spawn, tick, log } = scene();
  spawn("phantom", 14.01, 180, 3);
  await tick();
  check("1B outside dive", [c._divingPhantom(), log.raises, log.aims], [null, [], []]);
}));

test("[QA-2] exposed bites, real consume cancellation, retries, safe meals and LOS", scenarios(async (check, advance) => {
  for (const shield of [true, false]) {
    const opts = { shield, hp: 13.5, food: 17 };
    for (const [name, d] of [["zombie", 1.5], ["zombie", 4.5], ["husk", 4.5], ["spider", 3],
      ["wither_skeleton", 3.5], ["piglin", 3], ["phantom", 4]]) {
      const { c, bot, log, spawn, up } = scene({ ...opts, nether: ["piglin", "wither_skeleton"].includes(name) });
      const enemy = spawn(name, d, name === "phantom" ? 180 : 0);
      assert.equal(hasLosTo(bot, enemy.position), true);
      if (name === "piglin") assert.equal(c._isHostile(enemy), true);
      if (name === "phantom") assert.equal(c._divingPhantom(), enemy);
      if (shield) await c._startBlock();
      advance(300);
      const since = c._shieldUpAt;
      const ate = await c._tryEat(true);
      check("2A " + name + "@" + d + " shield=" + shield, [ate, log.equips, log.swaps, log.bites,
        log.drops, up(), c._shieldUpAt, c._eatLockActive()], [false, [], [], 0, 0, shield, since, false]);
    }

    for (const [d, wall] of [[4.51, false], [2, true], [3, true]]) {
      const { c, bot, spawn, log } = scene({ ...opts, wall });
      const enemy = spawn("zombie", d);
      assert.equal(hasLosTo(bot, enemy.position), !wall);
      const ate = await c._tryEat();
      check("2B safe @" + d + " wall=" + wall + " shield=" + shield,
        [ate, log.bites, log.equips.filter(([n]) => n === meat).length, bot.food, c._eatLockActive(),
          bot.heldItem.name], [true, 1, 1, 20, false, sword]);
    }

    for (const [name, d, inTick] of [["zombie", 3, false], ["zombie", 4.5, false],
      ["phantom", 4, false], ["zombie", 3, true]]) {
      const { c, bot, log, spawn, hurt, tick } = scene(opts);
      const label = "2B " + name + "@" + d + " shield=" + shield + " inTick=" + inTick;
      bot.pauseFood = true;
      const pending = inTick ? c._tick() : c._tryEat();
      await drain();
      assert.deepEqual([c._eatLockActive(), log.bites, bot.heldItem.name], [true, 1, meat], label);
      advance(160);
      const enemy = spawn(name, d);
      hurt(enemy);
      const drops = log.drops;
      check(label + " critical", c._criticalEatInterrupt(c._shieldThreat()), true);
      await tick();
      check(label + " abort/lock", [log.drops > drops, c._eatLockActive()], [true, false]);
      // Mineflayer can leave consume pending after release. Drive both real raceConsume
      // deadlines on the fake clock and catch a late retry stealing the combat slot.
      for (let i = 0; i < 2; i++) { advance(2801); await drain(); }
      const result = await pending;
      if (!inTick) check(label + " cancelled result", result, false);
      await tick();
      check(label + " no retry/lock/food attack", [log.bites, c._eatLockActive(),
        log.hits.some(([, hand]) => hand === meat)], [1, false, false]);
      if (name === "zombie" && d <= c.cfg.meleeDistance) {
        check(label + " hand after recovery", bot.heldItem.name, sword);
      }
    }
  }
}));

test("[QA-3] freshHurt, external slot reset, honest 250 ms warmup and axe cooldown", scenarios(async (check, advance) => {
  for (const [event, ms] of [["live", 300], ["slot", 300], ["equip", 466],
    ["hurt", 300], ["hurt", 466], ["both flags down", 300]]) {
    const { c, bot, spawn, slots, log, tick, hurt, select, cancel, up } = scene({
      hand: event === "slot" || event === "equip" ? rock : sword,
    });
    const enemy = spawn("zombie", 2);
    await c._startBlock();
    const first = Date.now(), label = "3 " + event + " @" + ms;
    advance(ms);
    assert.deepEqual([up(), c._shieldReady(), c._shieldUpAt, c._shieldCooldownActive()], [true, true, first, false]);
    c._lastHitAt = first; // a sword on cooldown cannot conceal a drop with a hit-and-reblock
    if (event === "slot") select(8);
    else if (event === "equip") await bot.equip(slots[44], "hand");
    else {
      hurt(enemy);
      if (event !== "live") cancel();
      if (event === "both flags down") bot._shieldUseActive = false;
    }
    assert.equal(bot.usingHeldItem, event === "live");
    await tick();
    if (event === "live") {
      check(label + " continuous", [up(), c._shieldReady(), c._shieldUpAt, log.upAt, log.drops, log.raises.length],
        [true, true, first, first, 0, 1]);
      check(label + " logged age", log.lines.some(line => /using=1 blk=1 upAgeMs=300\b/.test(line)), true);
      continue;
    }
    const now = Date.now();
    check(label + " activateItem", log.raises, [[true, "shield", first], [true, "shield", now]]);
    check(label + " physical/local age", [up(), log.upAt, c._shieldUpAt, c._shieldReady()], [true, now, now, false]);
    check(label + " stale warm log", log.lines.filter(line => /using=0 blk=1/.test(line)
      && Number(line.match(/upAgeMs=(\d+)/)?.[1]) >= 250), []);
    advance(249);
    check(label + " cold at 249", c._shieldReady(), false);
    advance(1);
    check(label + " warm at 250", [up(), c._shieldReady()], [true, true]);
  }
  const { c, bot, spawn, log, up, tick } = scene({ hp: 12 });
  spawn("zombie", 2);
  await c._startBlock();
  advance(300);
  bot._shieldCooldownUntil = Date.now() + 5000;
  await tick();
  check("3 axe stops block", [c._shieldCooldownActive(), c._blocking, bot.usingHeldItem, log.drops], [true, false, false, 1]);
  advance(4999);
  await c._startBlock();
  check("3 cooldown", [up(), c._shieldReady(), log.raises.length], [false, false, 1]);
  advance(1);
  await tick();
  check("3 cooldown expired", [up(), c._shieldReady(), log.raises.length], [true, false, 2]);
  c.setMode("off");
  await tick();
  check("3 explicit off", [c._blocking, bot.usingHeldItem, log.upAt, log.raises.length, log.drops], [false, false, 0, 2, 2]);
}));

test("[QA-4] gear and food restore windows, broken last shield, pick safety and release", scenarios(async (check, advance) => {
  for (const [hp, age, d] of [[18, 249, 2], [12, 300, 2], [18, 300, 3.16], [18, 300, 4.5]]) {
    const label = "4A hp=" + hp + " age=" + age + " d=" + d;
    for (const hand of [meat, pick, rock]) {
      const { c, log, spawn, tick, up } = scene({ hand, hp });
      const z = spawn("zombie", d);
      await c._startBlock();
      const initial = log.upAt;
      advance(age);
      check(label + " " + hand + " blocked", c._weaponSwapBlocked(), true);
      await c._ensureGear(true, z);
      check(label + " " + hand + " gear", [log.swaps, log.equips, log.drops, up(), log.upAt],
        [[], [], 0, true, initial]);
      await tick();
      check(label + " " + hand + " tick swaps/drops/age/wear/hits",
        [log.swaps, log.drops, up(), log.upAt, log.wear, log.hits], [[], 0, true, initial, 0, []]);
    }

    // Food lands as combat resumes. An outstanding consume completion must
    // respect the shield which the defense lane has already raised.
    const { c, bot, log, spawn, hurt, up } = scene({ hp, food: 16 });
    bot.pauseFood = true;
    const meal = c._tryEat(true);
    await drain();
    assert.deepEqual([bot.heldItem.name, log.bites], [meat, 1]);
    advance(1600);
    bot.food = 20;
    const z = spawn("zombie", d);
    hurt(z);
    assert.equal(c._abortEatForMeleeDefense(c._shieldThreat()), true);
    await c._startBlock();
    assert.equal(up(), true);
    const drops = log.drops, raised = log.upAt;
    advance(age);
    bot.pendingBite.resolve();
    check(label + " meal landed", await meal, true);
    check(label + " guarded restore", [log.swaps, log.drops, log.upAt, up(), log.equips.map(e => e[0])],
      [[[7, 0]], drops, raised, true, [meat]]);
  }

  // The slot already contains a shield but the first raise has not run yet.
  for (const mode of ["gear", "restore"]) {
    const { c, bot, spawn, log, cancel } = scene({ hp: 12, hand: mode === "gear" ? rock : sword, food: 17 });
    let meal;
    if (mode === "restore") {
      bot.pauseFood = true;
      meal = c._tryEat(true);
      await drain();
      assert.equal(log.bites, 1);
      advance(1600);
      bot.food = 20;
      cancel();
    }
    const z = spawn("zombie", 2);
    const before = log.swaps.length;
    if (meal) {
      bot.pendingBite.resolve();
      check("4A cold meal", await meal, true);
    } else await c._ensureGear(true, z);
    check("4A " + mode + " hp=12 before first raise", log.swaps.slice(before), []);
  }

  for (const viaTick of [false, true]) {
    const { c, bot, spawn, log, up, tick } = scene({ hand: meat, hp: 18, food: 17 });
    const z = spawn("zombie", 2);
    await c._startBlock();
    advance(250);
    const label = "4A valid window viaTick=" + viaTick;
    check(label + " allowed", c._weaponSwapBlocked(), false);
    if (viaTick) await tick();
    else {
      await c._ensureGear(true, z);
      await c._meleeHit(z, { plain: true, reblock: true });
    }
    check(label + " swing and immediate reblock", [log.hits, log.trace.slice(-2), up(), log.upAt,
      c._shieldUpAt, c._shieldReady()], [[["zombie", sword]], ["attack", "raise"], true, Date.now(), Date.now(), false]);
    for (let i = 0; i < 10; i++) {
      advance(40);
      await c._ensureGear(true, z);
      await c._tryEat(true);
      await tick();
    }
    check(label + " single swap, no cycle", [log.swaps, log.equips, bot.heldItem.name, log.hits.length, log.bites],
      [[[7, 8]], [[sword, "hand", false]], sword, 1, 0]);
  }

  for (const broken of [true, false]) for (const hand of [meat, rock, pick]) {
    for (const lock of hand === pick ? [true, false] : [false]) {
      const { c, bot, log, spawn, slots, tick, cancel } = scene({ hand, lock, shield: broken, bag: true });
      const label = "4B " + hand + " broken=" + broken + " lock=" + lock;
      spawn("zombie", 2);
      if (broken) {
        slots[45].durabilityUsed = 335;
        await c._startBlock();
        advance(300);
        slots[45] = null;
        cancel(); // the final point is gone, flags are still stale until the tick
      }
      assert.equal(slots.some(i => i?.name === "shield"), false);
      await tick();
      check(label + " sword counter", [bot.heldItem.name, log.equips, log.hits],
        [sword, [[sword, "hand", false]], [["zombie", sword]]]);
      check(label + " release/lock/wear", [c._weaponSwapBlocked(), c._blocking, bot._shieldUseActive,
        bot._toolLock, log.wear, c._hitInFlight], [false, false, false, lock, 0, false]);
    }
  }
  // Real transition: the previous tick attempted a forbidden refresh, then
  // the shield broke. A refresh throttle cannot justify a strike with food.
  for (const hand of [meat, rock, pick]) {
    const { c, bot, log, slots, spawn, tick, cancel } = scene({ hand, hp: 18, bag: true });
    const z = spawn("zombie", 2);
    slots[45].durabilityUsed = 335;
    await c._startBlock();
    await c._ensureGear(true, z);
    assert.deepEqual(log.swaps, []);
    advance(40);
    slots[45] = null;
    cancel();
    await tick();
    const label = "4B break after blocked refresh " + hand;
    check(label + " no nonweapon strikes", log.hits.filter(([, n]) => n !== sword), []);
    advance(c.cfg.equipEveryMs);
    await tick();
    check(label + " eventually armed", [bot.heldItem.name, log.hits.some(([, n]) => n === sword),
      bot._toolLock, log.wear], [sword, true, false, 0]);
  }
  for (const lock of [true, false]) for (const failure of ["no weapon", "equip", "attack"]) {
    const { c, bot, log, spawn, tick } = scene({ hand: pick, shield: false, weapon: failure !== "no weapon", lock });
    const z = spawn("zombie", 2);
    bot.failEquip = failure === "equip";
    bot.failAttack = failure === "attack";
    await c._meleeHit(z, { plain: true });
    check("4B finally " + failure + " lock=" + lock, [bot._toolLock, c._hitInFlight, log.wear, log.hits],
      [lock, false, 0, failure === "attack" ? [["zombie", sword]] : []]);
    if (failure === "no weapon") {
      advance(1000);
      await tick();
      check("4B pick alone", [log.hits, log.wear, bot._toolLock], [[], 0, lock]);
    }
  }
  for (const exit of ["death", "removed", "far"]) {
    const { c, bot, spawn, tick, log, p } = scene();
    const z = spawn("zombie", 2);
    await c._startBlock();
    advance(300);
    if (exit === "death") z.hp = z.health = 0;
    if (exit === "removed") delete bot.entities[z.id];
    if (exit === "far") z.position = p.offset(0, 0, -6);
    await tick();
    check("4B release " + exit, [log.drops, c._blocking, bot.usingHeldItem, log.upAt], [1, false, false, 0]);
  }
}));

test("[QA-5] immutable a3c8ef0..6bfd4eb, frozen sources, coordinates, EOF and listeners", scenarios(async check => {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const author = ["a3c8ef0", "6bfd4eb"];
  const rows = git("diff", "--numstat", ...author, "--", "agent/src/").trim().split("\n").map(row => row.split("\t"));
  assert.deepEqual(rows, [["60", "5", "agent/src/combat-reflex.js"]]);
  assert.ok(Number(rows[0][0]) - Number(rows[0][1]) <= 55);
  assert.equal(git("diff", ...author, "--", "agent/test/"), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => "agent/src/" + n + ".js");
  assert.equal(git("diff", "875ed33", "6bfd4eb", "--", ...frozen), "");
  assert.equal(git("diff", ...author, "--", ...frozen), "");
  assert.equal(git("diff", "--check", ...author), "");
  const added = git("diff", "-U0", ...author, "--", "agent/src/").split("\n").filter(l => /^\+(?!\+\+)/.test(l));
  assert.deepEqual(added.filter(l => /\b[xyz]\s*[:=]\s*[-+]?\d|[-+]?\d+(?:\.\d+)?(?:,\s*[-+]?\d+(?:\.\d+)?){2}/.test(l)), []);
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(self.split("\n").length - 1 <= 550);
  assert.ok(/\S\n$/.test(self) && !/[ \t]+$/m.test(self) && !/\bsetTimeout\s*\(/.test(self));
  const { c, bot } = scene();
  for (let i = 0; i < 20; i++) {
    c.start();
    await drain();
    c.stop();
  }
  check("listeners after stop", bot.eventNames(), []);
})); });
