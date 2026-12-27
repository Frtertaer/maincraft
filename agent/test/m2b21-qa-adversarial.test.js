// m2b21 independent adversarial QA for commit 86d3c78 (shield melee hold vs stopBlock drops).
// Strictly additive: real combat-reflex exports, synthetic 1.21.1 flat world, no src edits.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { CombatReflex } from "../src/combat-reflex.js";
const req = createRequire(import.meta.url);
const { Vec3 } = req("vec3");
const registry = req("prismarine-registry")("1.21.1");
const Chunk = req("prismarine-chunk")(registry);
const World = req("prismarine-world")(registry);
const STONE = registry.blocksByName.stone.defaultState;
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const warnings = [];
const onWarn = (w) => warnings.push(w?.name || w?.code || "warning");
function makeWorld() {
  const aw = new World(null, null);
  for (let cx = -1; cx <= 3; cx += 1) {
    for (let cz = -1; cz <= 3; cz += 1) {
      const chunk = new Chunk({ minY: -64, worldHeight: 384 });
      for (let x = 0; x < 16; x += 1) for (let z = 0; z < 16; z += 1) chunk.setBlockStateId({ x, y: 63, z }, STONE);
      aw.setLoadedColumn(cx, cz, chunk);
    }
  }
  return aw.sync;
}
const world = makeWorld();
function item(name, count = 1) {
  return { name, count, type: registry.itemsByName[name]?.id ?? 1, slot: -1, metadata: 0, nbt: null, durabilityUsed: 0 };
}
function makeBot({ entities = {}, inventory = [], armor = [], offhand = null, held = null, health = 20, food = 20 } = {}) {
  const bot = new EventEmitter();
  const slots = Array(46).fill(null);
  let s = 9;
  for (const it of inventory) {
    while (s < 45 && slots[s]) s += 1;
    if (s >= 45) break;
    slots[s] = { ...it, slot: s };
    s += 1;
  }
  armor.forEach((it, i) => { if (it) slots[5 + i] = { ...it, slot: 5 + i }; });
  if (offhand) slots[45] = { ...offhand, slot: 45 };
  const st = {
    activations: 0, activationArgs: [], deactivations: 0, equips: [], attacks: [],
    consumes: 0, pickaxeWear: 0, lookAts: [], looks: 0, control: {},
    attackThrows: false, equipThrows: null, onAttack: null,
  };
  bot.username = "qa-m2b21";
  bot.entity = {
    id: 1000, name: "player", type: "player", position: new Vec3(8.5, 64, 8.5),
    velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0, height: 1.8,
    width: 0.6, eyeHeight: 1.62, effects: {}, isValid: true, onFire: false,
  };
  bot.entities = { 1000: bot.entity, ...entities };
  bot.game = { dimension: "minecraft:overworld" };
  bot.health = health; bot.food = food; bot.oxygenLevel = 20; bot.time = { timeOfDay: 6000, age: 1 };
  bot.quickBarSlot = 0;
  bot.heldItem = held ? { ...held, slot: 0 } : null;
  bot.inventory = {
    slots,
    items() { return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx)); },
  };
  bot.blockAt = (pos) => {
    const b = world.getBlock(new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
    return b || { name: "air", boundingBox: "empty" };
  };
  bot.findBlock = () => null; bot.players = {};
  bot.setControlState = (k, v) => { st.control[k] = !!v; };
  bot.clearControlStates = () => { for (const k of Object.keys(st.control)) st.control[k] = false; };
  bot.lookAt = async (pos) => {
    st.lookAts.push({ x: pos.x, y: pos.y, z: pos.z });
    const p = bot.entity.position;
    bot.entity.yaw = Math.atan2(-(pos.x - p.x), -(pos.z - p.z));
  };
  bot.look = (yaw, pitch) => { st.looks += 1; bot.entity.yaw = yaw; bot.entity.pitch = pitch; };
  bot.activateItem = (offHand) => { st.activations += 1; st.activationArgs.push(!!offHand); };
  bot.deactivateItem = () => { st.deactivations += 1; bot._shieldUseActive = false; bot.usingHeldItem = false; };
  bot.consume = () => { st.consumes += 1; };
  bot.attack = async (target) => {
    if (st.attackThrows) throw new Error("attack failed");
    if ((bot.heldItem?.name || "").includes("pickaxe")) st.pickaxeWear += 1;
    st.attacks.push({ target, held: bot.heldItem?.name || null });
    if (st.onAttack) st.onAttack(target);
  };
  bot.equip = (it, dest) => {
    if (st.equipThrows === "sync") throw new Error("equip sync failed");
    if (st.equipThrows === "reject") return Promise.reject(new Error("equip reject failed"));
    const name = it?.name || it;
    st.equips.push({ name, dest, toolLock: bot._toolLock });
    if (dest === "hand") {
      bot.heldItem = { ...it, slot: bot.quickBarSlot };
      if (name === "iron_pickaxe") st.pickaxeWear += 1;
    }
    if (dest === "off-hand") slots[45] = { ...it, slot: 45 };
    return Promise.resolve(true);
  };
  bot.pathfinder = { goal: null, setGoal(g) { this.goal = g; }, goto() { return Promise.resolve(); }, stop() { this.goal = null; } };
  bot.__st = st;
  return bot;
}
function scene({ entities = {}, inventory = [item("iron_sword")], armor = [], offhand = item("shield"), held = item("iron_sword"), health = 20, food = 20, cfg = {} } = {}) {
  const bot = makeBot({ entities, inventory, armor, offhand, held, health, food });
  const reflex = new CombatReflex({ bot, cfg: { combat: { jumpCrit: false, sprintHit: false, ...cfg } }, log: () => {} });
  return { bot, st: bot.__st, reflex };
}
function mkMob(id, name, x, y, z, extra = {}) {
  return {
    id, name, type: "mob", kind: "Hostile mobs", position: new Vec3(x, y, z),
    velocity: new Vec3(0, 0, 0), hp: 20, health: 20, height: 1.8, width: 0.6, isValid: true,
    ...extra,
  };
}
const zombieAt = (id, x, z, extra = {}) => mkMob(id, "zombie", x, 64, z, extra);
const phantomAt = (id, x, y, z, vy = 0, extra = {}) => mkMob(id, "phantom", x, y, z, { height: 0.5, velocity: new Vec3(0, vy, 0), ...extra });
function useClock(start = 1_800_000_000_000) {
  const real = Date.now;
  let now = start;
  Date.now = () => now;
  return {
    advance(ms) { now += ms; },
    now() { return now; },
    restore() { Date.now = real; },
  };
}
async function drain() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
}
function yawTo(bot, pos) {
  const p = bot.entity.position;
  return Math.atan2(-(pos.x - p.x), -(pos.z - p.z));
}
function sameYaw(a, b) {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 1e-6;
}
describe("m2b21-qa", () => { before(() => process.on("warning", onWarn)); after(() => process.off("warning", onWarn));
test("[QA-1] #19U zombie@2.4m: tick hold, instant re-block in _meleeHit and hp<=12 veto", async () => {
  const clock = useClock();
  try {
    { // 1A: tick raises/holds shield against zombie @2.4m, swings once, re-blocks.
      const z = zombieAt(301, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 301: z } });
      await reflex._tickImpl();
      await drain();
      assert.ok(st.activations >= 1, "tick activates off-hand shield");
      assert.equal(reflex._blocking, true, "tick keeps shield blocking");
      assert.equal(bot.usingHeldItem, true, "server using flag held");
      assert.ok(st.lookAts.length >= 1, "tick melee looked at zombie");
      assert.equal(st.attacks.length, 1, "single sword swing from tick");
      assert.equal(st.attacks[0].held, "iron_sword", "swing used iron_sword");
      assert.equal(reflex._blocking, true, "shield re-blocked after tick swing");
      assert.equal(bot.usingHeldItem, true, "using restored after tick swing");
      clock.advance(700);
      const beforePl = st.attacks.length;
      await reflex._meleeHit(z);
      assert.equal(st.attacks.length, beforePl + 1, "_meleeHit lands exactly one swing");
      assert.equal(reflex._blocking, true, "_meleeHit immediately re-blocks shield");
      assert.equal(bot.usingHeldItem, true, "_meleeHit re-block restores using");
      assert.equal(bot._shieldUseActive, true, "_meleeHit re-block restores server use");
      clock.advance(700);
      st.attackThrows = true;
      await reflex._meleeHit(z);
      assert.equal(st.attacks.length, beforePl + 1, "throwing attack landed no extra hit");
      assert.equal(reflex._blocking, true, "shield re-blocked immediately when bot.attack throws");
      assert.equal(bot.usingHeldItem, true, "using restored immediately when bot.attack throws");
      assert.equal(bot._shieldUseActive, true, "server use restored when bot.attack throws");
    }
    { // main-loop else: zombie @4.0m, blocking shield must survive the tick.
      const z = zombieAt(302, 8.5, 12.5);
      const { bot, st, reflex } = scene({ entities: { 302: z } });
      await reflex._startBlock();
      assert.equal(reflex._blocking, true, "pre-raised shield");
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "main-loop else never stopBlocks under close threat");
      assert.equal(reflex._blocking, true, "main-loop else keeps shield raised");
      assert.equal(bot.usingHeldItem, true, "main-loop else keeps using true");
    }
    { // 1B: hp <= 12 survival veto — zero attacks, face threat, keep block.
      for (const hp of [12, 8]) {
        const z = zombieAt(310 + hp, 10.5, 8.5);
        const { bot, st, reflex } = scene({ entities: { [z.id]: z }, health: hp });
        await reflex._startBlock();
        const a0 = st.attacks.length;
        const r = await reflex._meleeHit(z);
        assert.equal(r, false, `hp=${hp}: _meleeHit vetoes swing`);
        assert.equal(st.attacks.length, a0, `hp=${hp}: 0 bot.attack calls`);
        assert.equal(reflex._blocking, true, `hp=${hp}: block stays raised`);
        assert.equal(bot.usingHeldItem, true, `hp=${hp}: using stays true`);
        assert.ok(sameYaw(bot.entity.yaw, yawTo(bot, z.position)), `hp=${hp}: faces the zombie`);
      }
    }
  } finally {
    clock.restore();
  }
});
test("[QA-2] #19S phantom + close zombie: stopBlock branches guarded, _tryEat veto, axe cooldown", async () => {
  const clock = useClock();
  try {
    { // phantom timeout 2200ms must re-block instead of dropping.
      const now = clock.now();
      const ph = phantomAt(401, 8.5, 66, 14.5, -1);
      const { bot, st, reflex } = scene({ entities: { 401: ph }, inventory: [item("iron_sword")] });
      await reflex._startBlock();
      reflex._phantomHoldSince = now - 3000;
      reflex._phantomContactAt = 0;
      const d0 = st.deactivations;
      const dist = ph.position.distanceTo(bot.entity.position);
      assert.equal(await reflex._phantomTactic(ph, dist, now), false, "phantom timeout returns false");
      assert.equal(st.deactivations, d0, "phantom timeout never deactivates");
      assert.equal(reflex._blocking, true, "phantom timeout keeps block");
      assert.equal(bot.usingHeldItem, true, "phantom timeout keeps using");
    }
    { // !isArmed while a phantom is actively diving keeps the shield up.
      const now = clock.now();
      const ph = phantomAt(402, 8.5, 66, 14.5, -1);
      const { bot, st, reflex } = scene({ entities: { 402: ph }, inventory: [], held: null });
      await reflex._startBlock();
      const d0 = st.deactivations;
      const dist = ph.position.distanceTo(bot.entity.position);
      assert.equal(await reflex._phantomTactic(ph, dist, now), false, "!isArmed diving arm returns false");
      assert.equal(st.deactivations, d0, "!isArmed diving arm never deactivates");
      assert.equal(reflex._blocking, true, "!isArmed diving arm keeps block");
      assert.equal(bot.usingHeldItem, true, "!isArmed diving arm keeps using");
    }
    { // "0 hits in 10s": shield hold keeps block and does not ban/kite.
      const now = clock.now();
      const z = zombieAt(403, 8.5, 12.5); // 4.0m: contact-wanted false, shield radius true
      const { bot, st, reflex } = scene({ entities: { 403: z } });
      await reflex._startBlock();
      reflex._lockedId = 403;
      reflex._hitWatchId = 403;
      reflex._hitWatchAt = now - 11000;
      reflex._hitWatchHits = reflex._stats.hits;
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "0-hits branch never deactivates under hold");
      assert.equal(reflex._blocking, true, "0-hits branch keeps block");
      assert.equal(reflex._lockedId, 403, "0-hits branch does not ban the close threat");
    }
    { // burnTick: hot escape path must not drop the shield while a zombie is close.
      const z = zombieAt(404, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 404: z } });
      await reflex._startBlock();
      bot.entity.onFire = true;
      bot.findBlock = () => ({ name: "lava", position: new Vec3(20, 64, 20) });
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "burnTick never deactivates under shield hold");
      assert.equal(reflex._blocking, true, "burnTick keeps block");
      assert.equal(bot.usingHeldItem, true, "burnTick keeps using");
    }
    { // flee at hp<=4 under close zombie keeps shield and refuses to eat.
      const z = zombieAt(405, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 405: z }, health: 4, food: 8 });
      await reflex._startBlock();
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "flee never deactivates under shield hold");
      assert.equal(st.consumes, 0, "flee eat vetoed under shield hold");
      assert.equal(reflex._blocking, true, "flee keeps block");
      assert.equal(bot.usingHeldItem, true, "flee keeps using");
    }
    { // no-target branch: autoEngage off, zombie close, shield stays.
      const z = zombieAt(406, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 406: z }, cfg: { autoEngageHostiles: false } });
      await reflex._startBlock();
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "no-target branch never deactivates under hold");
      assert.equal(reflex._blocking, true, "no-target branch keeps block");
      assert.equal(bot.usingHeldItem, true, "no-target branch keeps using");
    }
    { // out-of-range locked target: close zombie still holds the shield.
      const far = zombieAt(407, 8.5, 103.5); // 95m > maxDistance+6
      const near = zombieAt(408, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 407: far, 408: near } });
      await reflex._startBlock();
      reflex._lockedId = 407;
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "out-of-range branch never deactivates under hold");
      assert.equal(reflex._blocking, true, "out-of-range branch keeps block");
      assert.equal(bot.usingHeldItem, true, "out-of-range branch keeps using");
    }
    { // _tryEat refuses uncovered eating while a zombie is in melee hold.
      const z = zombieAt(409, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 409: z }, health: 10, food: 10, inventory: [item("iron_sword"), item("cooked_beef", 4)] });
      await reflex._startBlock();
      const d0 = st.deactivations;
      const ate = await reflex._tryEat(false);
      assert.equal(ate, false, "_tryEat refuses under _shieldMeleeHold");
      assert.equal(st.consumes, 0, "_tryEat never consumed");
      assert.equal(st.deactivations, d0, "_tryEat never drops shield");
      assert.equal(reflex._blocking, true, "_tryEat keeps block");
      assert.equal(bot.usingHeldItem, true, "_tryEat keeps using");
    }
    { // 2B: real axe cooldown disables hold, expiry re-raises.
      const z = zombieAt(410, 8.5, 12.5); // 4.0m
      const { bot, st, reflex } = scene({ entities: { 410: z } });
      bot._shieldCooldownUntil = clock.now() + 1000;
      assert.equal(reflex._shieldMeleeHold(), null, "axe cooldown disables _shieldMeleeHold");
      const a0 = st.activations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.activations, a0, "no activateItem(true) spam during axe cooldown");
      clock.advance(1200);
      assert.ok(reflex._shieldMeleeHold(), "hold resumes after axe cooldown");
      await reflex._tickImpl();
      await drain();
      assert.ok(st.activations > a0, "shield raises again after cooldown expiry");
      assert.equal(reflex._blocking, true, "block active after cooldown expiry");
    }
    { // adversarial: !isArmed + locked non-diving phantom + close zombie @2.4m.
      const ph = phantomAt(411, 8.5, 75, 8.5, 0);
      const z = zombieAt(412, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 411: ph, 412: z }, inventory: [], held: null });
      await reflex._startBlock();
      reflex._lockedId = 411;
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.equal(st.deactivations, d0, "!isArmed phantom branch never deactivates while zombie@2.4m is alive");
      assert.equal(reflex._blocking, true, "!isArmed phantom branch keeps shield against close zombie");
      assert.equal(bot.usingHeldItem, true, "!isArmed phantom branch keeps using against close zombie");
    }
  } finally {
    clock.restore();
  }
});
test("[QA-3] clean shield release after combat and correct filtering", async () => {
  const clock = useClock();
  try {
    { // zombie hp -> 0: hold clears and next tick releases the shield.
      const z = zombieAt(301, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 301: z } });
      await reflex._startBlock();
      z.hp = 0;
      z.health = 0;
      assert.equal(reflex._shieldMeleeHold(), null, "dead zombie is not a hold threat");
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.ok(st.deactivations > d0, "next tick calls deactivateItem after zombie death");
      assert.equal(reflex._blocking, false, "blocking cleared after death");
      assert.equal(bot.usingHeldItem, false, "using cleared after death");
    }
    { // zombie removed from bot.entities: hold clears and releases cleanly.
      const z = zombieAt(302, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 302: z } });
      await reflex._startBlock();
      delete bot.entities[302];
      assert.equal(reflex._shieldMeleeHold(), null, "removed zombie is not a hold threat");
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.ok(st.deactivations > d0, "next tick calls deactivateItem after removal");
      assert.equal(reflex._blocking, false, "blocking cleared after removal");
      assert.equal(bot.usingHeldItem, false, "using cleared after removal");
    }
    { // zombie walks out past 4.5m: hold clears and releases cleanly.
      const z = zombieAt(303, 10.9, 8.5);
      const { bot, st, reflex } = scene({ entities: { 303: z } });
      await reflex._startBlock();
      z.position.set(8.5, 64, 14.5); // 6.0m > 4.5m
      assert.equal(reflex._shieldMeleeHold(), null, "zombie beyond 4.5m is not a hold threat");
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.ok(st.deactivations > d0, "next tick calls deactivateItem after zombie leaves radius");
      assert.equal(reflex._blocking, false, "blocking cleared after leaving radius");
      assert.equal(bot.usingHeldItem, false, "using cleared after leaving radius");
    }
    { // creeper @3m never activates hold and does not block release.
      const creeper = mkMob(601, "creeper", 11.5, 64, 8.5, { height: 1.7 });
      const { st, reflex } = scene({ entities: { 601: creeper } });
      assert.equal(reflex._shieldMeleeHold(), null, "creeper is excluded from _shieldMeleeHold");
      await reflex._startBlock();
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.ok(st.deactivations > d0, "creeper does not block shield release");
      assert.equal(reflex._blocking, false, "creeper tick ends unblocked");
    }
    { // bosses warden/wither never activate hold and do not block release.
      for (const bossName of ["warden", "wither"]) {
        const boss = mkMob(700 + bossName.length, bossName, 11.5, 64, 8.5, { hp: 100, health: 100 });
        const { st, reflex } = scene({ entities: { [boss.id]: boss }, cfg: { autoEngageHostiles: false } });
        assert.equal(reflex._shieldMeleeHold(), null, `${bossName} is excluded from _shieldMeleeHold`);
        await reflex._startBlock();
        const d0 = st.deactivations;
        await reflex._tickImpl();
        await drain();
        assert.ok(st.deactivations > d0, `${bossName} does not block shield release`);
        assert.equal(reflex._blocking, false, `${bossName} tick ends unblocked`);
      }
    }
    { // neutral piglin/enderman without aggro: not held, release not blocked.
      const piglin = mkMob(701, "piglin", 8.5, 64, 12.5, { kind: "Neutral mobs", hp: 16, health: 16, height: 1.95 });
      const { st, reflex } = scene({ entities: { 701: piglin }, armor: [item("golden_helmet")] });
      assert.equal(reflex._shieldMeleeHold(), null, "pacified piglin is not a hold threat");
      await reflex._startBlock();
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.ok(st.deactivations > d0, "pacified piglin does not block release");
      assert.equal(reflex._blocking, false, "pacified piglin tick ends unblocked");
    }
    { // neutral enderman without aggro: not held, release not blocked.
      const ender = mkMob(702, "enderman", 8.5, 64, 12.5, { height: 2.9 });
      const { st, reflex } = scene({ entities: { 702: ender } });
      assert.equal(reflex._shieldMeleeHold(), null, "calm enderman is not a hold threat");
      await reflex._startBlock();
      const d0 = st.deactivations;
      await reflex._tickImpl();
      await drain();
      assert.ok(st.deactivations > d0, "calm enderman does not block release");
      assert.equal(reflex._blocking, false, "calm enderman tick ends unblocked");
    }
    { // aggro gates: provoked piglin and angry enderman are held.
      const piglin = mkMob(703, "piglin", 8.5, 64, 12.5, { kind: "Neutral mobs", hp: 16, health: 16 });
      const s1 = scene({ entities: { 703: piglin }, armor: [item("golden_helmet")] });
      assert.equal(s1.reflex._shieldMeleeHold(), null, "piglin unpacified check baseline calm");
      s1.reflex._lastHurtAt = clock.now();
      const holdP = s1.reflex._shieldMeleeHold();
      assert.ok(holdP && holdP.e === piglin && holdP.name === "piglin", "provoked piglin is held per gate");
      const ender = mkMob(704, "enderman", 8.5, 64, 12.5, { angry: true, height: 2.9 });
      const s2 = scene({ entities: { 704: ender } });
      const holdE = s2.reflex._shieldMeleeHold();
      assert.ok(holdE && holdE.e === ender && holdE.name === "enderman", "angry enderman is held per gate");
    }
  } finally {
    clock.restore();
  }
});
test("[QA-4] iron_pickaxe protection (wear 0) and bot._toolLock restore in finally", async () => {
  const clock = useClock();
  try {
    { // 4A: pickaxe swap -> iron_sword, toolLock cleared then restored, re-block.
      const z = zombieAt(301, 10.9, 8.5);
      const { bot, st, reflex } = scene({
        entities: { 301: z },
        inventory: [item("iron_pickaxe"), item("iron_sword")],
        held: item("iron_pickaxe"),
      });
      bot._toolLock = true;
      await reflex._startBlock();
      const a0 = st.attacks.length;
      await reflex._meleeHit(z);
      assert.equal(st.attacks.length, a0 + 1, "4A: exactly one swing");
      assert.equal(st.attacks[0].held, "iron_sword", "4A: swing uses iron_sword");
      assert.equal(st.pickaxeWear, 0, "4A: iron_pickaxe wear === 0");
      assert.ok(st.equips.some((e) => e.name === "iron_sword" && e.dest === "hand" && e.toolLock === false), "4A: toolLock cleared around swap");
      assert.equal(bot._toolLock, true, "4A: toolLock restored to true in finally");
      assert.equal(reflex._blocking, true, "4A: shield immediately re-blocked");
      assert.equal(bot.usingHeldItem, true, "4A: using restored");
    }
    { // 4B-1: only pickaxe in inventory, both toolLock states.
      for (const lock of [true, false]) {
        const z = zombieAt(302 + Number(lock), 10.9, 8.5);
        const { bot, st, reflex } = scene({
          entities: { [z.id]: z },
          inventory: [item("iron_pickaxe")],
          held: item("iron_pickaxe"),
        });
        bot._toolLock = lock;
        await reflex._startBlock();
        const r = await reflex._meleeHit(z);
        assert.equal(r, false, `4B-1 lock=${lock}: pickaxe-only refuses swing`);
        assert.equal(st.attacks.length, 0, `4B-1 lock=${lock}: 0 bot.attack`);
        assert.equal(st.pickaxeWear, 0, `4B-1 lock=${lock}: iron_pickaxe wear === 0`);
        assert.equal(bot._toolLock, lock, `4B-1 lock=${lock}: toolLock restored`);
        assert.equal(bot.heldItem?.name, "iron_pickaxe", `4B-1 lock=${lock}: pickaxe remains held`);
        assert.equal(reflex._blocking, true, `4B-1 lock=${lock}: shield stays raised`);
        assert.equal(bot.usingHeldItem, true, `4B-1 lock=${lock}: using stays true`);
      }
    }
    { // 4B-2: equip throws (sync rejection and async rejection), pickaxe stays.
      for (const lock of [true, false]) {
        for (const mode of ["sync", "reject"]) {
          const z = zombieAt(310 + (lock ? 1 : 0) * 2 + (mode === "sync" ? 0 : 1), 10.9, 8.5);
          const { bot, st, reflex } = scene({
            entities: { [z.id]: z },
            inventory: [item("iron_pickaxe"), item("iron_sword")],
            held: item("iron_pickaxe"),
          });
          bot._toolLock = lock;
          st.equipThrows = mode;
          await reflex._startBlock();
          const r = await reflex._meleeHit(z);
          assert.equal(Boolean(r), false, `4B-2 lock=${lock}/${mode}: swing refused`);
          assert.equal(st.attacks.length, 0, `4B-2 lock=${lock}/${mode}: 0 bot.attack`);
          assert.equal(st.pickaxeWear, 0, `4B-2 lock=${lock}/${mode}: iron_pickaxe wear === 0`);
          assert.equal(bot.heldItem?.name, "iron_pickaxe", `4B-2 lock=${lock}/${mode}: pickaxe still held`);
          assert.equal(bot._toolLock, lock, `4B-2 lock=${lock}/${mode}: toolLock restored`);
          assert.equal(reflex._blocking, true, `4B-2 lock=${lock}/${mode}: shield stays raised`);
          assert.equal(bot.usingHeldItem, true, `4B-2 lock=${lock}/${mode}: using stays true`);
        }
      }
    }
  } finally {
    clock.restore();
  }
});
test("[QA-5] immutable git audit 80e32fb..86d3c78, frozen files, coord literals and hygiene", () => {
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")} failed: ${r.stderr}`);
    return r.stdout;
  };
  const rows = git("diff", "--numstat", "80e32fb", "86d3c78", "--", "agent/src/").trim().split("\n").filter(Boolean).map((l) => l.split("\t"));
  assert.equal(rows.length, 1, "only combat-reflex.js changed in 80e32fb..86d3c78");
  assert.equal(rows[0][2], "agent/src/combat-reflex.js");
  const add = Number(rows[0][0]), del = Number(rows[0][1]);
  assert.ok(add > 0 && add - del <= 45, `combat-reflex net <= +45 (${add}/-${del})`);
  assert.equal(git("diff", "--name-only", "80e32fb", "86d3c78", "--", "agent/test/").trim(), "", "agent/test/ untouched in immutable range");
  const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/actions.js", "agent/src/insurance.js", "agent/src/runharness.js"];
  assert.equal(git("diff", "875ed33", "86d3c78", "--", ...frozen).trim(), "", "frozen 875ed33..86d3c78 = 0");
  assert.equal(git("diff", "80e32fb", "86d3c78", "--", ...frozen).trim(), "", "frozen 80e32fb..86d3c78 = 0");
  const commitFiles = git("show", "--name-only", "--format=", "86d3c78").trim().split("\n").filter(Boolean);
  assert.deepEqual(commitFiles, ["agent/src/combat-reflex.js"]);
  const added = git("diff", "80e32fb", "86d3c78", "--", "agent/src/").split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  assert.equal(added.filter((l) => /\b-?\d+,-?\d+,-?\d+\b/.test(l)).length, 0, "0 added x,y,z literals");
  assert.equal(git("diff", "--check", "80e32fb", "86d3c78").trim(), "", "git diff --check clean for immutable range");
  const self = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const lines = self.split("\n").length - 1;
  assert.ok(lines <= 550, `test lines ${lines} <= 550`);
  assert.ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF single newline");
  const tok = "HE" + "AD";
  assert.equal(self.includes(tok), false, "no floating head reference");
  assert.equal(/git\(\s*["']diff["']\s*,\s*["']86d3c78["']/.test(self), false, "no one-arg git diff 86d3c78");
  assert.equal(/\bsetTimeout\s*\(/.test(self), false, "no real timer calls in test file");
  process.removeListener("warning", onWarn);
  assert.equal(warnings.filter((w) => w === "MaxListenersExceededWarning").length, 0, `MaxListenersExceededWarning = 0: ${warnings.join(",")}`);
}); });
