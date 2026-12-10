import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";

import { MotionControl } from "../src/planner/control.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import {
  collectSnapshot,
  FireResistanceTracker,
  isFireResistancePotion,
  isPlainWaterPotion,
  wornArmorPoints,
} from "../src/planner/snapshot.js";
import { equipArmorPreservingGold } from "../src/stages/nether/equipment.js";
import { barterComplete, barterStep } from "../src/stages/nether/barter.js";
import { blazeAdmission, blazeStep, confirmBlazeRodPickup } from "../src/stages/nether/blazes.js";
import { CombatReflex } from "../src/combat-reflex.js";

let nextType = 1;

function item(name, count = 1, extra = {}) {
  return { name, count, type: nextType++, slot: -1, metadata: 0, nbt: null, ...extra };
}

function prismarineString(value) {
  return { type: "string", value };
}

function potionItem(name, potion, count = 1) {
  return item(name, count, {
    nbt: { type: "compound", value: { Potion: prismarineString(`minecraft:${potion}`) } },
    components: [
      {
        type: "potion_contents",
        data: { potion: `minecraft:${potion}` },
      },
    ],
  });
}

function makeBot({
  position = [0, 64, 0],
  dimension = "minecraft:the_nether",
  inventory = [],
  armor = {},
  offhand = null,
  entities = {},
  health = 20,
  food = 20,
  oxygenLevel = 20,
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
  const armorSlots = { head: 5, torso: 6, legs: 7, feet: 8 };
  for (const [part, it] of Object.entries(armor)) {
    if (it) slots[armorSlots[part]] = { ...it, slot: armorSlots[part] };
  }
  if (offhand) slots[45] = { ...offhand, slot: 45 };

  bot.entity = {
    id: 0,
    position: new Vec3(...position),
    velocity: new Vec3(0, 0, 0),
    effects: {},
    isValid: true,
  };
  bot.entities = entities;
  bot.game = { dimension };
  bot.health = health;
  bot.food = food;
  bot.oxygenLevel = oxygenLevel;
  bot.time = { timeOfDay: 6000, age: 1 };
  bot.inventory = {
    slots,
    items() {
      return slots.filter((it, idx) => it && ![5, 6, 7, 8, 45].includes(idx));
    },
  };
  bot.blockAt = () => ({ name: "stone", boundingBox: "block", position: new Vec3(0, 63, 0) });
  bot.findBlock = () => null;
  bot.players = {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.lookAt = async () => {};
  bot.activateItem = async () => {
    bot.activations = (bot.activations || 0) + 1;
  };
  bot.consume = async () => {
    bot.consumes = (bot.consumes || 0) + 1;
  };
  bot.attack = async () => {
    bot.attacks = (bot.attacks || 0) + 1;
  };
  bot.toss = async (type, metadata, count) => {
    bot.tosses = bot.tosses || [];
    bot.tosses.push({ type, metadata, count });
  };
  bot.equip = async (equipItem, dest) => {
    bot.equips = bot.equips || [];
    bot.equips.push({ item: equipItem, dest });
    return true;
  };
  bot.setGoalCalls = [];
  bot.pathfinder = {
    goal: null,
    goto(goal) {
      this.goal = goal;
      if (goal) setImmediate(() => bot.emit("goal_reached", goal));
      return Promise.resolve();
    },
    setGoal(goal) {
      bot.setGoalCalls.push(goal);
      this.goal = goal;
    },
    stop() {
      this.goal = null;
    },
  };
  return bot;
}

function preparedArmor() {
  return {
    head: item("golden_helmet"),
    torso: item("iron_chestplate"),
    legs: item("iron_leggings"),
    feet: item("iron_boots"),
  };
}

function preparedInventory(extra = []) {
  return [item("cooked_beef", 2), ...extra];
}

function plannerCtx(bot, state, control, token, tracker, extra = {}) {
  const snapshot = collectSnapshot(bot, state, { fireTracker: tracker });
  return {
    bot,
    state,
    control,
    token,
    fireTracker: tracker,
    snapshot,
    refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: tracker }),
    mcData: { itemsByName: {} },
    log: () => {},
    minFireResistanceTicks: 100,
    ...extra,
  };
}

function emitFireResistance(bot, duration = 9600) {
  bot.emit("entityEffect", bot.entity, { id: "fire_resistance", amplifier: 0, duration });
}

test("armor in the backpack does not count as worn armor", () => {
  const naked = makeBot({ inventory: [item("iron_chestplate"), item("iron_leggings"), item("iron_boots")] });
  assert.equal(wornArmorPoints(naked), 0);
  let snap = collectSnapshot(naked, {});
  assert.equal(snap.armor.points, 0);

  const worn = makeBot({ armor: { torso: item("iron_chestplate"), legs: item("iron_leggings"), feet: item("iron_boots") } });
  assert.equal(wornArmorPoints(worn), 13);
  snap = collectSnapshot(worn, {});
  assert.equal(snap.armor.points, 13);
});

test("worn golden helmet is preserved even when a spare iron helmet exists", async () => {
  const bot = makeBot({
    armor: preparedArmor(),
    inventory: [item("iron_helmet"), item("cooked_beef", 2)],
  });
  const equipped = await equipArmorPreservingGold(bot);
  assert.equal(bot.inventory.slots[5].name, "golden_helmet");
  assert.equal((bot.equips || []).some((x) => x.dest === "head"), false);
  assert.equal(equipped.length, 0);
});

test("1.21.1 potion parsing rejects water and recognizes drinkable/splash fire resistance; effect requires entityEffect", () => {
  const water = potionItem("potion", "water");
  const drink = potionItem("potion", "fire_resistance");
  const splash = potionItem("splash_potion", "long_fire_resistance");
  assert.equal(isPlainWaterPotion(water), true);
  assert.equal(isFireResistancePotion(water), false);
  assert.equal(isFireResistancePotion(drink), true);
  assert.equal(isFireResistancePotion(splash), true);

  const bot = makeBot({ inventory: [drink, splash] });
  bot.entity.effects.fire_resistance = { id: "fire_resistance", amplifier: 0, duration: 9600 };
  const tracker = new FireResistanceTracker();
  tracker.attach(bot);
  let snap = collectSnapshot(bot, {}, { fireTracker: tracker });
  assert.equal(snap.fireResistance.bottles, 2);
  assert.equal(snap.fireResistance.active, false, "effects object/inventory alone is not confirmation");

  emitFireResistance(bot);
  snap = collectSnapshot(bot, {}, { fireTracker: tracker });
  assert.equal(snap.fireResistance.active, true);
  assert.ok(snap.fireResistance.effectTicks > 0);
});

test("fire resistance ending during a prepared blaze fight stops ownership and retreats/reassesses", async () => {
  const blaze = { id: 44, name: "blaze", position: new Vec3(8, 64, 0), isValid: true, type: "mob" };
  const bot = makeBot({
    armor: preparedArmor(),
    offhand: item("shield"),
    inventory: preparedInventory(),
    entities: { 44: blaze },
  });
  const state = {};
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("test");
  const tracker = new FireResistanceTracker().attach(bot);
  emitFireResistance(bot);
  const combat = {
    engages: [],
    releases: 0,
    engage(options) {
      if (!options.control?.isOwner(options.ownerToken)) return false;
      this.engages.push(options);
      return true;
    },
    releaseFight() {
      this.releases += 1;
    },
  };

  // The effect packet ends while the approach goto is in flight. The stage
  // re-checks admission after that await and must never hand the target to
  // CombatReflex merely because admission was valid when the step began.
  bot.pathfinder.setGoal = function (goal) {
    bot.setGoalCalls.push(goal);
    this.goal = goal;
    if (goal) {
      setImmediate(() => {
        bot.emit("entityEffectEnd", bot.entity, { id: "fire_resistance" });
        bot.emit("goal_reached", goal);
      });
    }
  };
  const first = await blazeStep(bot, plannerCtx(bot, state, control, token, tracker, { combat }));
  assert.equal(first.status, "yielded");
  assert.match(first.message, /admission lost|retreat/);
  assert.equal(combat.engages.length, 0, "expired Fire Resistance mid-approach forbids combat handoff");
  assert.equal(state._plannerBlazeFight ?? null, null);
  assert.equal(combat.releases, 1);
  assert.equal(bot.attacks || 0, 0);
  assert.ok(bot.setGoalCalls.includes(null));
});

test("twelve pearls without fire resistance do not complete barter", async () => {
  const bot = makeBot({
    armor: preparedArmor(),
    inventory: preparedInventory([item("ender_pearl", 12), item("gold_ingot", 4)]),
  });
  const snap = collectSnapshot(bot, {}, { fireTracker: new FireResistanceTracker().attach(bot) });
  assert.equal(snap.inventory.exact.ender_pearl, 12);
  assert.equal(barterComplete(snap), false);

  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("test");
  const tracker = new FireResistanceTracker().attach(bot);
  const result = await barterStep(bot, plannerCtx(bot, {}, control, token, tracker));
  assert.notEqual(result.status, "done");
});

test("a blaze disappearing without a rod drop is not counted as rod pickup", async () => {
  const bot = makeBot({ inventory: [item("blaze_rod", 2)] });
  const control = new MotionControl({ generation: 1 });
  const token = control.acquire("test");
  const tracker = new FireResistanceTracker().attach(bot);
  const ctx = plannerCtx(bot, {}, control, token, tracker);
  const none = await confirmBlazeRodPickup(bot, ctx, 2, 12);
  assert.equal(none.confirmed, false);
  assert.equal(none.after, 2);

  bot.inventory.slots[9].count = 3;
  const grown = await confirmBlazeRodPickup(bot, ctx, 2, 12);
  assert.equal(grown.confirmed, true);
  assert.equal(grown.delta, 1);
});

test("reconnect mid-barter invalidates the transaction and never blindly throws a second ingot; stale combat owner is refused", async () => {
  const piglin = { id: 12, name: "piglin", position: new Vec3(1, 64, 0), isValid: true, type: "mob", metadata: {} };
  const gold = item("gold_ingot", 3);
  const bot = makeBot({
    armor: preparedArmor(),
    inventory: [gold],
    entities: { 12: piglin },
  });
  const state = {};
  const control = new MotionControl({ generation: 1 });
  let token = control.acquire("test");
  const tracker = new FireResistanceTracker().attach(bot);
  let result = await barterStep(bot, plannerCtx(bot, state, control, token, tracker));
  assert.equal(result.status, "acted");
  assert.equal(bot.tosses.length, 1);
  assert.equal(bot.tosses[0].count, 1);
  control.release(token);

  control.setGeneration(2); // reconnect generation
  token = control.acquire("test");
  result = await barterStep(bot, plannerCtx(bot, state, control, token, tracker));
  assert.equal(result.status, "yielded");
  assert.match(result.message, /no blind ingot/);
  assert.equal(bot.tosses.length, 1, "no blind second ingot after reconnect");

  // Even after the reconnect hold, an unclaimed ingot entity is proof that the
  // first offer is still unresolved; the stage waits instead of double-spending.
  state._plannerBarterCooldownUntil = 0;
  bot.entities[55] = { id: 55, name: "item", item: item("gold_ingot"), position: new Vec3(1, 64, 0), isValid: true };
  result = await barterStep(bot, plannerCtx(bot, state, control, token, tracker));
  assert.equal(result.status, "waiting");
  assert.match(result.message, /still in the world/);
  assert.equal(bot.tosses.length, 1);

  control.release(token);
  const combat = new CombatReflex({ bot, cfg: {}, log: () => {} });
  combat.setOwnershipControl(control);
  const stale = { id: 99, owner: "stale", generation: 1 };
  assert.equal(combat.engage({ entity: piglin, ownerToken: stale, control, prepared: true }), false);
  const live = control.acquire("live");
  assert.equal(combat.engage({ entity: piglin, ownerToken: live, control, prepared: true }), true);
  control.release(live);
});

test("control.js forbids a second movement/hands owner and invalidates stale generations", () => {
  const control = new MotionControl({ generation: 1 });
  const first = control.acquire("first");
  assert.ok(first);
  assert.equal(control.acquire("second"), null);
  assert.equal(control.isOwner(first), true);
  control.setGeneration(2);
  assert.equal(control.isOwner(first), false);
  assert.throws(() => control.assertOwner(first), /stale|owner|generation/i);
  const next = control.acquire("second");
  assert.ok(next);
  control.release(next);
});

test("legacy fallback is exactly one call per unmigrated goal; blocked migrated expedition never falls through", async () => {
  let legacyCalls = 0;
  const progressionStep = async () => {
    legacyCalls += 1;
    return { ok: true, phase: "wood", message: `legacy-${legacyCalls}` };
  };

  const overworldBot = makeBot({ dimension: "minecraft:overworld" });
  const overworldState = { phase: "wood" };
  const planner = createUtilityPlanner({ progressionStep, detectPhase: () => "wood", log: () => {} });
  planner.attach({ bot: overworldBot, mcData: {}, state: overworldState, generation: 1 });
  const out = await planner.step();
  assert.equal(out.ok, true);
  assert.equal(out.message, "legacy-1");
  assert.equal(legacyCalls, 1, "one planner step caused exactly one legacy progression call");
  assert.equal(overworldState.plannerModuleOwned, false);

  const netherBot = makeBot({ dimension: "minecraft:the_nether" });
  const netherState = { phase: "nether" };
  const planner2 = createUtilityPlanner({ progressionStep, detectPhase: () => "nether", log: () => {} });
  planner2.attach({ bot: netherBot, mcData: {}, state: netherState, generation: 1 });
  const blockedOut = await planner2.step();
  assert.equal(blockedOut.status, "blocked");
  assert.equal(legacyCalls, 1, "blocked inside migrated nether scope must not fall through to legacy");
  assert.equal(netherState.plannerModuleOwned, true);
  await planner2.step(); // second refusal arms the limited route cooldown
  const cooled = await planner2.step();
  assert.equal(legacyCalls, 1, "repeated blocked route enters cooldown without reopening legacy");
  assert.equal(cooled.status, "yielded");
  assert.match(cooled.message, /cooldown/);
});

test("blaze admission requires worn kit plus confirmed effect, not merely a bottle", () => {
  const bottleOnly = makeBot({
    armor: preparedArmor(),
    offhand: item("shield"),
    inventory: preparedInventory([potionItem("potion", "fire_resistance")]),
  });
  const tracker = new FireResistanceTracker().attach(bottleOnly);
  const snap = collectSnapshot(bottleOnly, {}, { fireTracker: tracker });
  assert.equal(snap.fireResistance.bottles, 1);
  assert.equal(blazeAdmission(snap, { minFireResistanceTicks: 100 }).ok, false);
  assert.ok(blazeAdmission(snap, { minFireResistanceTicks: 100 }).reasons.includes("fire-resistance"));
});
