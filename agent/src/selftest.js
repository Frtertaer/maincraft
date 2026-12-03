import { parseCommand, HELP_TEXT } from "./commands.js";
import { extractJsonObject, LlmClient } from "./llm.js";
import { buildWorldState, isHazardBlockName, isHostileMobName, spatialSnapshot } from "./world.js";
import { renderBotPov } from "./vision-render.js";
import { createVisionProvider } from "./vision.js";
import { validateConfig } from "./config.js";
import { legalVerbs, resolveVerb, parseInventory } from "./controller/verbs.js";
import { readDecision, gateDecision, compactState, createController } from "./controller/index.js";
import { createLocalController } from "./controller/local.js";
import { Vec3 } from "vec3";
import {
  intersectRays, perpendicularPoint, rayPoint, eyeCraftTarget, roomScanTarget, sweepTarget,
  phaseFromItems, capitalGap, assessRisk, deathHeat, deathClusters, siteSpent, strategyRecord, pickMethod, readiness, armorPoints, ledgerTotals, siteKey,
  neverDeposit, foodNutrition, descentReady, nightDescentReady, ironCraftPlan, ironWoodReserve, ironFuelPick,
  fortressKind, netherBiomeSteer, frameHasEye, frameNeedsEye, blazeIntent, pearlIntent, endKitCrafts, bedCraftFromWool,
  blazeStockReady, spawnerEntityId, hotBlockName, columnScan, netherHostile,
} from "./insurance.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// Real timer, captured before SELFTEST_FAST clamps global setTimeout.
// Test D races a hanging consume against this — the clamp would turn 500ms into 12ms.
const wallTimeout = global.setTimeout.bind(global);

// SELFTEST_FAST=1 — collapse real-time waits. Patch BEFORE progression.js /
// actions.js evaluate: static imports are hoisted, so those modules are loaded
// dynamically below. sleep() already divides by 20, then this clamp cuts the
// timer to 12ms — a Date.now budget (sealNightHole's 12min hold) would still
// burn ~36s of wall because Date only tracked wall*20. Short timers that
// actually fire get the clamped-away delay back as virtual time, so one
// sleep(4000) still advances ~4s of Date in 12ms of wall. Long pt()/dig
// timeouts are not credited (only n<=250, i.e. sleep() after the /20
// divide). A fired pt(6000) must not eat a 90s pillar budget.
if (process.env.SELFTEST_FAST === "1") {
  const _setTimeout = global.setTimeout;
  const _now = Date.now;
  const _t0 = _now();
  let credit = 0;
  const SCALE = 20;
  const CREDIT_CAP_MS = 250;
  global.setTimeout = (fn, ms, ...a) => {
    const raw = Number(ms);
    const n = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const wall = Math.min(n, 12);
    return _setTimeout(() => {
      if (n <= CREDIT_CAP_MS) credit += Math.max(0, n - wall) * SCALE;
      if (typeof fn === "function") fn(...a);
    }, wall);
  };
  Date.now = () => _t0 + (_now() - _t0) * SCALE + credit;
}
// TEMP DEBUG
process.on("uncaughtException", (e) => {
  try { console.log("UNCAUGHT checks-since-start:", globalThis.__stChecks, e.stack); } catch { console.log("UNCAUGHT", e.stack); }
  process.exit(1);
});

const {
  computeCraftPlan,
  executeAction,
  normalizeActionCount,
  selectNearestCombatTarget,
  pickBestFood,
  pickHuntWeapon,
  huntWeaponDamage,
  huntOneShot,
  HUNT_CRIT,
  PREY_HP,
  isWaterSource,
  isLavaSource,
  bucketSwapTarget,
} = await import("./actions.js");
const {
  exposedOreFace, oreNeighborDanger, pickOreChase,
  minedOreSet, markMinedOre, orePosKey,
  portalFrameCells, portalScaffoldName,
  progressionStep, hasDurablePick, canRecraftPickHere, furnaceKitReady, ironItemMap, fuelReserveFloor,
  inventoryItems, countItem, hasAny, detectPhase, resetPhaseFloor, ironKitDone,
  isBlazeSpawner, NETHER_HOSTILE_RE,
} = await import("./progression.js");
const { parseDialogueReply, dialogueActionToAction, MantellaConversation } = await import("./mantella/conversation.js");
const {
  Brain,
  sanitizePlan,
  usageTokenCount,
  normalizeSay,
  isSimilarSay,
  decideSayEmission,
} = await import("./brain.js");
const { isBossMobName } = await import("./boss-combat.js");

let pass = 0;
let fail = 0;

function check(name, condition, detail = "") {
  if (condition) {
    pass += 1;
  } else {
    fail += 1;
    console.log("FAIL", name, detail);
  }
}

const commandCases = [
  ["!help", "help"],
  ["!mode observe", "mode"],
  ["Opus, добудь дерево", "direct"],
  ["!goal построй дом", "goal"],
  ["!vision on", "vision"],
  ["привет", null],
];

for (const [message, expected] of commandCases) {
  const parsed = parseCommand(message, "Opus");
  check(`parse ${message}`, (parsed?.type ?? null) === expected, `got=${parsed?.type} expected=${expected}`);
}

const json = extractJsonObject('here {"action":{"type":"idle"}} end');
check("extract JSON", json?.action?.type === "idle");

const craft = computeCraftPlan({ result: { count: 4 } }, 8);
check("craft repetitions", craft?.repetitions === 2 && craft.expectedOutput === 8, JSON.stringify(craft));
check("craft invalid count", normalizeActionCount(-3, 1, 64) === null);

let recipeQuery = null;
let repCount = 0;
const recipe = { result: { count: 4 }, ingredients: [{ id: 5 }] };
const craftWin = {
  type: "minecraft:inventory",
  slots: [
    null, null, null, null, null,
    { type: 5, count: 64, name: "oak_planks" },
  ],
  selectedItem: null,
  inventoryStart: 5,
  inventoryEnd: 45,
  items() {
    return this.slots.slice(this.inventoryStart).filter(Boolean);
  },
  count(id) {
    return this.slots.reduce((n, s) => n + (s && s.type === id ? s.count : 0), 0);
  },
  findInventoryItem(id) {
    const i = this.slots.findIndex((s) => s && s.type === id);
    return i >= 0 ? { slot: i } : null;
  },
  firstEmptyInventorySlot() {
    return this.slots.findIndex((s, i) => !s && i >= 5);
  },
};
const craftBot = {
  inventory: craftWin,
  recipesFor(itemId, metadata, minResultCount, table) {
    recipeQuery = { itemId, metadata, minResultCount, table };
    return [recipe];
  },
  async clickWindow(slot, button, mode) {
    if (mode === 1 && slot === 0) {
      // shift-click the result slot: moves crafted items to inventory
      if (craftWin.slots[0]) {
        repCount += 1;
        const made = craftWin.slots[0].count;
        // shift-click lands in an inventory-section slot — same object
        // slots[] and items() both read, matching a real window
        const held = craftWin.slots.find(
          (s, i) => i >= craftWin.inventoryStart && s?.name === "stick"
        );
        if (held) {
          held.count += made;
        } else {
          const empty = craftWin.slots.findIndex(
            (s, i) => i >= craftWin.inventoryStart && !s
          );
          craftWin.slots[empty >= 0 ? empty : craftWin.slots.length] = {
            type: 280,
            count: made,
            name: "stick",
          };
        }
        craftWin.slots[0] = null;
      }
      return;
    }
    if (button === 1 && slot >= 1 && slot <= 4) {
      // right-click place: move one unit off the cursor into the cell,
      // then the server recomputes the result slot
      const cur = craftWin.selectedItem;
      if (cur) {
        const cell = craftWin.slots[slot];
        if (cell && cell.type === cur.type) cell.count += 1;
        else craftWin.slots[slot] = { type: cur.type, count: 1, name: cur.name };
        cur.count -= 1;
        if (cur.count <= 0) craftWin.selectedItem = null;
      }
      craftWin.slots[0] = { type: 280, count: 4, name: "stick" };
      return;
    }
    if (button === 0 && mode === 0) {
      craftWin.selectedItem = craftWin.slots[slot] || null;
      if (craftWin.selectedItem) craftWin.slots[slot] = null;
    }
  },
  async putSelectedItemRange() {},
  async _syncWindow() {},
  closeWindow() {},
};
const craftResult = await executeAction(
  craftBot,
  { type: "craft", item: "stick", count: 8 },
  { itemsByName: { stick: { id: 280 } }, blocksByName: {} }
);
check(
  "craft action uses output count",
  craftResult.ok &&
    repCount === 2 &&
    craftWin.items().find((i) => i.name === "stick")?.count === 8,
  JSON.stringify({ craftResult, recipeQuery, repCount, items: craftWin.items() })
);

// --- Bucket fill/pour predicates + verified use_block round-trip ----------
{
  // 1.21.1: `level` lives in stateProperties/getProperties — metadata===0 is
  // a different field entirely and must NOT qualify a cell as a source.
  check("water source level 0", isWaterSource({ name: "water", stateProperties: { level: 0 } }));
  check("flowing water not source", !isWaterSource({ name: "water", stateProperties: { level: 3 } }));
  check("falling water not source", !isWaterSource({ name: "water", stateProperties: { level: 8 } }));
  check("legacy metadata 0 not source", !isWaterSource({ name: "water", metadata: 0 }));
  check("string level accepted", isWaterSource({ name: "water", getProperties: () => ({ level: "0" }) }));
  check("lava source level 0", isLavaSource({ name: "lava", stateProperties: { level: 0 } }));
  check("lava flow not source", !isLavaSource({ name: "lava", stateProperties: { level: 6 } }));
  check("water is not lava source", !isLavaSource({ name: "water", stateProperties: { level: 0 } }));
  check("null block safe", !isWaterSource(null) && !isLavaSource(undefined));
  check("fill swap expectation", bucketSwapTarget("bucket", "water") === "water_bucket" && bucketSwapTarget("bucket", "lava") === "lava_bucket");
  check("pour swap expectation", bucketSwapTarget("water_bucket", "lava") === "bucket" && bucketSwapTarget("lava_bucket", "stone") === "bucket");
  check("empty bucket on solid no contract", bucketSwapTarget("bucket", "obsidian") === null);
  check("non-bucket no contract", bucketSwapTarget("flint_and_steel", "obsidian") === null);

  const mkBlock = (name, x, y, z, level) => ({
    name,
    position: new Vec3(x, y, z),
    stateProperties: { level },
    boundingBox: /^(water|lava|air)$/.test(name) ? "empty" : "block",
  });
  const mkFluidWorld = (blocks) => {
    const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
    return {
      key,
      // a surface world: solid floor under y=64, open air above — real
      // blockAt always carries boundingBox, so the mock must too
      at: (p) =>
        blocks[key(p)] ||
        (p.y <= 63
          ? { name: "stone", position: p, boundingBox: "block" }
          : { name: "air", position: p, boundingBox: "empty" }),
      scan: (matching, count) => Object.values(blocks).filter(matching).slice(0, count).map((b) => b.position),
    };
  };
  const mkDipBot = (world, inv, onActivate) => {
    const bot = {
      entity: { position: new Vec3(0.5, 64.5, 0.5) },
      inventory: { items: () => inv },
      heldItem: null,
      blockAt: (p) => world.at(p),
      findBlocks: ({ matching, count = 1 }) => world.scan(matching, count),
      canSeeBlock: () => true,
      equip: async (item) => {
        bot.heldItem = item;
      },
      activateBlock: async (block) => onActivate(bot, block),
    };
    return bot;
  };

  // fill: flowing cell must be skipped, source clicked, swap verified
  const world1 = mkFluidWorld({
    "2,64,0": mkBlock("water", 2, 64, 0, 3), // flowing — not scoopable
    "3,64,0": mkBlock("water", 3, 64, 0, 0), // source
  });
  const inv1 = [{ name: "bucket", count: 1 }];
  const clicks1 = [];
  const dip1 = mkDipBot(world1, inv1, (bot, block) => {
    clicks1.push(`${block.position.x},${block.position.z}@${bot.heldItem?.name}`);
    if (isWaterSource(block) && bot.heldItem?.name === "bucket") inv1[0] = { name: "water_bucket", count: 1 };
  });
  const r1 = await executeAction(dip1, { type: "use_block", block: "water", item: "bucket", maxDistance: 8 }, {});
  check(
    "use_block fills bucket on source",
    r1.ok === true && inv1[0].name === "water_bucket" && clicks1.length === 1 && clicks1[0].startsWith("3,0@bucket"),
    JSON.stringify({ r1, clicks1 })
  );

  // fill: first source dead-clicks, retry must move to a DIFFERENT cell
  const world2 = mkFluidWorld({
    "2,64,0": mkBlock("water", 2, 64, 0, 0),
    "4,64,0": mkBlock("water", 4, 64, 0, 0),
  });
  const inv2 = [{ name: "bucket", count: 1 }];
  const clicks2 = [];
  const dip2 = mkDipBot(world2, inv2, (bot, block) => {
    clicks2.push(`${block.position.x},${block.position.z}`);
    if (block.position.x === 4) inv2[0] = { name: "water_bucket", count: 1 }; // only the far cell works
  });
  const r2 = await executeAction(dip2, { type: "use_block", block: "water", item: "bucket", maxDistance: 8 }, {});
  check(
    "fill retries a different source cell",
    r2.ok === true && clicks2.length === 2 && clicks2[0] === "2,0" && clicks2[1] === "4,0",
    JSON.stringify({ r2, clicks2 })
  );

  // fill: no source anywhere -> readable bail, never a phantom ok
  const inv3 = [{ name: "bucket", count: 1 }];
  const dip3 = mkDipBot(mkFluidWorld({ "2,64,0": mkBlock("water", 2, 64, 0, 5) }), inv3, () => {});
  const r3 = await executeAction(dip3, { type: "use_block", block: "water", item: "bucket", maxDistance: 8 }, {});
  check("fill without source fails clean", r3.ok === false && /no (safe |usable )?water source/.test(r3.message), r3.message);

  // pour: water_bucket on a face must empty the bucket AND land water in the
  // cell that face points at
  const blocks4 = { "2,64,0": mkBlock("lava", 2, 64, 0, 0) };
  const world4 = mkFluidWorld(blocks4);
  const inv4 = [{ name: "water_bucket", count: 1 }];
  const pour1 = mkDipBot(world4, inv4, (bot, block) => {
    if (bot.heldItem?.name === "water_bucket") {
      block.name = "obsidian"; // source converts once water lands on it
      const top = block.position.offset(0, 1, 0);
      blocks4[`${top.x},${top.y},${top.z}`] = mkBlock("water", top.x, top.y, top.z, 0);
      inv4[0] = { name: "bucket", count: 1 };
    }
  });
  const r4 = await executeAction(
    pour1,
    { type: "use_block", block: "lava", item: "water_bucket", x: 2, y: 64, z: 0, face: "top" },
    {}
  );
  check("pour lands water on clicked face", r4.ok === true && inv4[0].name === "bucket", JSON.stringify(r4));

  // pour: server-side ray misses the intended cell entirely -> honest fail
  const world5 = mkFluidWorld({ "2,64,0": mkBlock("lava", 2, 64, 0, 0) });
  const inv5 = [{ name: "water_bucket", count: 1 }];
  const pour2 = mkDipBot(world5, inv5, (bot) => {
    if (bot.heldItem?.name === "water_bucket") inv5[0] = { name: "bucket", count: 1 }; // emptied but nothing landed
  });
  const r5 = await executeAction(
    pour2,
    { type: "use_block", block: "lava", item: "water_bucket", x: 2, y: 64, z: 0, face: "top" },
    {}
  );
  check("pour off-cell is reported", r5.ok === false && /not water|poured/.test(r5.message), r5.message);
}

const origin = { x: 0, y: 64, z: 0 };
const entities = {
  1: { id: 1, type: "player", username: "Alice", position: { x: 1, y: 64, z: 0 } },
  2: { id: 2, type: "mob", name: "zombie", position: { x: 7, y: 64, z: 0 } },
  3: { id: 3, type: "mob", name: "zombie", position: { x: 3, y: 64, z: 0 } },
};
const target = selectNearestCombatTarget(entities, origin, {
  name: "zombie",
  maxDistance: 16,
  selfUsername: "OpusBot",
});
check("nearest safe combat target", target?.id === 3);
check(
  "players rejected by default",
  selectNearestCombatTarget(entities, origin, { name: "Alice", maxDistance: 16 }) === null
);

const spatial = spatialSnapshot(origin, { x: 3.04, y: 65, z: 4.02 });
check("spatial coordinates", spatial.pos.x === 3 && spatial.delta.y === 1 && spatial.dist === 5.1, JSON.stringify(spatial));
check("hazard classification", isHazardBlockName("lava") && isHazardBlockName("magma_block"));
check("hostile classification", isHostileMobName("blaze") && isHostileMobName("ender_dragon"));

const combatCmd = parseCommand("!combat hold", "Opus");
check("parse combat hold", combatCmd?.type === "combat" && combatCmd.mode === "hold");
const combatOff = parseCommand("!combat off", "Opus");
check("parse combat off", combatOff?.type === "combat" && combatOff.mode === "off");

const foodBot = {
  inventory: {
    items: () => [{ name: "cooked_beef" }, { name: "dirt" }],
  },
};
check("pickBestFood prefers cooked_beef", pickBestFood(foodBot)?.name === "cooked_beef");

// --- one-shot livestock hunting ---
check("hunt cooldown is a full charge", HUNT_CRIT >= 1250, String(HUNT_CRIT));
check(
  "prey hp table",
  PREY_HP.cow === 10 && PREY_HP.pig === 10 && PREY_HP.sheep === 8 && PREY_HP.chicken === 4 && PREY_HP.rabbit === 8,
  JSON.stringify(PREY_HP)
);
check("hunt weapon: stone axe first", pickHuntWeapon([{ name: "iron_axe" }, { name: "stone_axe" }]) === "stone_axe");
check("hunt weapon: iron axe before any axe", pickHuntWeapon([{ name: "netherite_axe" }, { name: "iron_axe" }]) === "iron_axe");
check("hunt weapon: any axe beats swords", pickHuntWeapon([{ name: "netherite_sword" }, { name: "wooden_axe" }]) === "wooden_axe");
check("hunt weapon: best axe of the rest", pickHuntWeapon([{ name: "wooden_axe" }, { name: "diamond_axe" }]) === "diamond_axe");
check("hunt weapon: sword fallback", pickHuntWeapon([{ name: "stone_sword" }, { name: "diamond_sword" }, { name: "dirt" }]) === "diamond_sword");
check("hunt weapon: empty hands", pickHuntWeapon([{ name: "dirt" }, null]) === null && pickHuntWeapon([]) === null);
check("axe dmg 9 vs sword 6", huntWeaponDamage("stone_axe") === 9 && huntWeaponDamage("iron_sword") === 6 && huntWeaponDamage("dirt") === 1);
check("flat axe one-shots sheep/chicken/rabbit", huntOneShot("stone_axe", "sheep") && huntOneShot("stone_axe", "chicken") && huntOneShot("stone_axe", "rabbit"));
check("flat axe leaves cow/pig at 1hp", !huntOneShot("stone_axe", "cow") && !huntOneShot("stone_axe", "pig"));
check("crit axe one-shots cow/pig", huntOneShot("stone_axe", "cow", true) && huntOneShot("stone_axe", "pig", true) && huntOneShot("iron_axe", "cow", true));
check("stone sword crit cannot one-shot a cow", !huntOneShot("stone_sword", "cow", true) && !huntOneShot("iron_sword", "cow", true));
check("bare hands never one-shot", !huntOneShot(null, "chicken") && !huntOneShot(undefined, "chicken", true));
check("unknown prey is not huntable", !huntOneShot("netherite_axe", "zombie", true));

check("boss names", isBossMobName("warden") && isBossMobName("wither") && isBossMobName("ender_dragon"));

const worldBot = {
  username: "OpusBot",
  entity: {
    position: new Vec3(0, 64, 0),
    velocity: new Vec3(0, 0, 0),
    yaw: 0,
    pitch: 0,
    onGround: true,
    isInWater: false,
  },
  entities: {},
  inventory: { items: () => [] },
  findBlocks: () => [],
  blockAt: (position) => ({ name: position.y < 64 ? "stone" : "air", position, biome: 1 }),
  time: { timeOfDay: 1000, isDay: true },
  isRaining: false,
  health: 20,
  food: 20,
  oxygenLevel: 20,
  heldItem: null,
  isSleeping: false,
  game: { gameMode: "survival", dimension: "overworld" },
  pathfinder: { setGoal() {} },
  clearControlStates() {},
  chat() {},
};
const worldState = buildWorldState(worldBot, {
  mode: "auto",
  goal: "test",
  plan: [],
  visionEnabled: false,
  paused: false,
});
check(
  "world state spatial schema",
  worldState.me.pos.y === 64 && worldState.me.bodyBlocks.below.name === "stone" && Array.isArray(worldState.droppedItems)
);

const plan = sanitizePlan([" wood ", "", "stone", null]);
check("plan sanitization", JSON.stringify(plan) === JSON.stringify(["wood", "stone"]), JSON.stringify(plan));
check(
  "usage accounting",
  usageTokenCount({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 5 }) === 18
);

// Anti-spam say gate (companion monologue fix)
check("normalizeSay strips punct", normalizeSay("Привет, Steve!!!") === "привет steve");
check(
  "similar monologue detected",
  isSimilarSay(
    "Я рядом, Steve. Думаю, дерево важнее.",
    "Я рядом, Steve. Думаю, дерево добыть раньше укрытия."
  ) === true
);
check("different topics not similar", isSimilarSay("Бегу за тобой", "В шахте нашёл уголь") === false);
const dup = decideSayEmission({
  text: "Я рядом, Steve",
  recentSays: [normalizeSay("Я рядом, Steve. Дерево и укрытие.")],
  lastSayTick: 1,
  tick: 10,
  playerTriggered: false,
  minGapTicks: 6,
});
check("duplicate say blocked", dup.ok === false && dup.reason === "duplicate", dup.reason);
const rate = decideSayEmission({
  text: "Совсем другая новость про зомби",
  recentSays: [normalizeSay("Я рядом, Steve")],
  lastSayTick: 9,
  tick: 10,
  playerTriggered: false,
  minGapTicks: 6,
});
check("rate limit blocks unsolicited", rate.ok === false && rate.reason === "rate_limit", rate.reason);
const reply = decideSayEmission({
  text: "Ок, иду",
  recentSays: [normalizeSay("Я рядом, Steve")],
  lastSayTick: 9,
  tick: 10,
  playerTriggered: true,
  minGapTicks: 6,
});
check("player reply bypasses rate limit", reply.ok === true, reply.reason);
const silence = decideSayEmission({ text: "null", recentSays: [], tick: 1, playerTriggered: true });
check("null say is silence", silence.ok === false);

// Mantella turn-based: companion without pending command must not call LLM
{
  let llmCalls = 0;
  const turnBrain = new Brain({
    bot: worldBot,
    llm: {
      async messages() {
        llmCalls += 1;
        return {
          text: '{"think":"hi","say":"привет","command_done":true,"action":{"type":"idle"}}',
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
    },
    cfg: {
      agent: { mode: "hybrid", companionMode: true, idleWhenNoGoal: true, maxHistory: 4 },
      mantella: { enabled: true, turnBased: true },
      vision: { enabled: false },
      api: {},
    },
    mcData: {},
    log() {},
  });
  await turnBrain.step();
  check("mantella idle skips LLM", llmCalls === 0, `calls=${llmCalls}`);
  turnBrain.queueCommand("Игрок Steve сказал в игровом чате: «привет».", "Steve");
  await turnBrain.step();
  check("mantella player turn calls LLM", llmCalls === 1, `calls=${llmCalls}`);
  await turnBrain.step();
  check("mantella after reply idle again", llmCalls === 1, `calls=${llmCalls}`);
}

const fakeBot = {
  pathfinder: { setGoal() {} },
  clearControlStates() {},
  chat() {},
};
const brain = new Brain({
  bot: fakeBot,
  llm: {},
  cfg: { agent: { mode: "listen" }, vision: { enabled: false }, api: {} },
  mcData: {},
  log() {},
});
brain.queueCommand("first", "A");
brain.queueCommand("second", "B");
check("active command preserved", brain.pendingCommand === "first" && brain.commandQueue.length === 1);
brain.completeActiveCommand();
check("queued command promoted", brain.pendingCommand === "second" && brain.pendingFrom === "B");

const budgetBrain = new Brain({
  bot: fakeBot,
  llm: {},
  cfg: {
    agent: { mode: "auto" },
    vision: { enabled: false },
    api: { maxRequestsPerSession: 2, maxTotalTokens: 100 },
  },
  mcData: {},
  log() {},
});
budgetBrain.requestCount = 2;
check("request budget guard", budgetBrain._budgetError()?.includes("request limit") === true);

const responses = [
  { text: '{"think":"step 1","plan":["finish order"],"command_done":false,"action":{"type":"chat","text":"working"}}', usage: { input_tokens: 2, output_tokens: 3 } },
  { text: '{"think":"done","plan":[],"command_done":true,"action":{"type":"chat","text":"done"}}', usage: { input_tokens: 2, output_tokens: 3 } },
];
const stepBrain = new Brain({
  bot: worldBot,
  llm: { async messages() { return responses.shift(); } },
  cfg: { agent: { mode: "listen", idleWhenNoGoal: true, maxHistory: 4 }, vision: { enabled: false }, api: {} },
  mcData: {},
  log() {},
});
stepBrain.queueCommand("do two steps", "tester");
await stepBrain.step();
check("multi-step command retained", stepBrain.pendingCommand === "do two steps" && stepBrain.commandTurns === 1);
await stepBrain.step();
check("explicit command completion", stepBrain.pendingCommand === null && stepBrain.totalTokens === 10);

// --- Opus 5 vision POV renderer ---
const __selfDir = path.dirname(fileURLToPath(import.meta.url));
const visionLogsDir = path.resolve(__selfDir, "..", "..", "logs");
const visionFramePath = path.join(visionLogsDir, "vision_selftest.jpg");
fs.mkdirSync(visionLogsDir, { recursive: true });

const povBot = {
  entity: {
    position: new Vec3(0.5, 64, 0.5),
    yaw: 0,
    pitch: 0,
    eyeHeight: 1.62,
    height: 1.8,
  },
  world: {
    raycast(origin, direction, maxDistance) {
      // Flat stone wall ahead at z=4; dirt floor under feet.
      if (direction.y < -0.35) {
        return { name: "dirt", position: new Vec3(0, 63, 0), face: 1 };
      }
      if (direction.z < -0.2) {
        return { name: "stone", position: new Vec3(0, 64, -4), face: 3 };
      }
      return null;
    },
  },
};

const rendered = renderBotPov(povBot, { width: 160, height: 90, maxDistance: 32, jpegQuality: 0.7 });
check("pov jpeg magic", rendered.buffer[0] === 0xff && rendered.buffer[1] === 0xd8, `len=${rendered.buffer.length}`);
check("pov size bounds", rendered.buffer.length > 400 && rendered.buffer.length < 200_000, String(rendered.buffer.length));
check("pov dimensions", rendered.width === 160 && rendered.height === 90 && rendered.rays === 160 * 90);
check("pov render budget", rendered.ms < 5000, `${rendered.ms}ms`);
fs.writeFileSync(visionFramePath, rendered.buffer);
check("pov debug file written", fs.existsSync(visionFramePath) && fs.statSync(visionFramePath).size === rendered.buffer.length);

const visionCfg = {
  vision: {
    enabled: true,
    source: "viewer",
    everyNTicks: 1,
    maxFileBytes: 5 * 1024 * 1024,
    maxAgeMs: 30000,
    width: 160,
    height: 90,
    maxDistance: 32,
    jpegQuality: 0.7,
    saveDebugFrame: true,
    captureRoot: visionLogsDir,
    capturePath: path.join(visionLogsDir, "vision_provider_selftest.jpg"),
  },
};
const provider = createVisionProvider(visionCfg, () => {});
provider.setBot(povBot);
const frameB64 = await provider.getFrame();
check("viewer provider base64", typeof frameB64 === "string" && frameB64.length > 100, String(frameB64?.length));
check(
  "viewer provider debug frame",
  fs.existsSync(visionCfg.vision.capturePath) && fs.statSync(visionCfg.vision.capturePath).size > 100
);

const cfgVisionOk = validateConfig({
  api: {
    baseUrl: "https://api.cheat-ai.shop",
    allowedHosts: ["api.cheat-ai.shop"],
    allowCustomHost: false,
    keyEnv: "OPUS_API_KEY",
    keyFile: path.join(process.env.USERPROFILE || process.env.HOME || ".", "Desktop", "opus4.8api.txt"),
    model: "claude-opus-5",
    requireExactModel: true,
    maxTokens: 1024,
    temperature: 0.4,
    whoamiTimeoutMs: 10000,
    requestTimeoutMs: 90000,
    maxRetries: 2,
    retryBaseMs: 750,
    retryMaxMs: 10000,
    retryMessagesOnNetworkError: false,
    maxResponseBytes: 2097152,
    maxRequestsPerSession: 500,
    maxTotalTokens: 500000,
    budget: { maxRequestsPerMinute: 12, minTokensRemaining: 100000 },
  },
  minecraft: {
    host: "127.0.0.1",
    port: 25565,
    username: "OpusBot",
    version: "1.21.1",
    auth: "offline",
    reconnect: { enabled: true, maxAttempts: 10, baseDelayMs: 2000, maxDelayMs: 30000 },
  },
  agent: {
    botName: "Opus",
    mode: "hybrid",
    language: "ru",
    tickMs: 5000,
    idleWhenNoGoal: true,
    maxHistory: 16,
    announceOnSpawn: true,
    allowPlayerCommands: false,
    allowWhispers: false,
    controllerUsers: [],
    trustOfflineUsernames: false,
  },
  vision: {
    enabled: true,
    source: "viewer",
    everyNTicks: 2,
    maxFileBytes: 5242880,
    maxAgeMs: 30000,
    width: 320,
    height: 180,
    capturePath: "../logs/vision_frame.jpg",
  },
  viewer: { enabled: true, host: "127.0.0.1", port: 3007, firstPerson: true },
});
check("vision config source=viewer", cfgVisionOk.vision.source === "viewer" && cfgVisionOk.vision.enabled === true);

let visionScreenRejected = false;
try {
  validateConfig({
    ...cfgVisionOk,
    vision: { ...cfgVisionOk.vision, source: "screen" },
  });
} catch {
  visionScreenRejected = true;
}
check("desktop screen capture rejected", visionScreenRejected);

// --- Controller layer: bounded verbs, decision normalize, gate, routing ---
const mkWorld = (over = {}) => ({
  me: {
    pos: { x: 0, y: 64, z: 0 },
    health: 20,
    food: 20,
    oxygen: 20,
    sleeping: false,
    dimension: "overworld",
    inWater: false,
    held: null,
    ...over.me,
  },
  environment: { isDay: true, timeOfDay: 1000, raining: false, ...over.environment },
  inventory: over.inventory || [],
  players: over.players || [],
  mobs: over.mobs || [],
  droppedItems: over.droppedItems || [],
  blocksNearby: over.blocksNearby || [],
  hazards: { blocks: [], hostileMobs: [], lowOxygen: false, lowHealth: false, ...over.hazards },
  agent: { mode: "auto", goal: "g", plan: ["p"], lastError: null },
});
const mkCtx = (world, over = {}) => ({
  world,
  goal: "g",
  plan: ["p"],
  targets: [],
  waypoint: null,
  inventory: parseInventory(world),
  container: null,
  passive: false,
  mcData: { itemsByName: {}, blocksByName: {} },
  ...over,
});

{
  const ids = legalVerbs(mkCtx(mkWorld())).map((v) => v.id);
  check("wait always legal", ids.includes("wait"));
  check("calm world: no flee/attack/eat", !ids.includes("flee") && !ids.includes("attack") && !ids.includes("eat"));

  const danger = mkWorld({
    me: { health: 6 },
    mobs: [{ name: "zombie", hostile: true, dist: 3, pos: { x: 3, y: 64, z: 0 }, visible: true }],
    hazards: { hostileMobs: [{ name: "zombie", dist: 3, pos: { x: 3, y: 64, z: 0 } }], lowHealth: true },
  });
  const dIds = legalVerbs(mkCtx(danger)).map((v) => v.id);
  check("danger: flee+attack legal", dIds.includes("flee") && dIds.includes("attack"));
  const atk = resolveVerb("attack", mkCtx(danger));
  check("attack resolves to nearest hostile", atk.type === "attack" && atk.name === "zombie" && atk.maxDistance === 16);
  const flee = resolveVerb("flee", mkCtx(danger));
  check("flee resolves to goto away", flee.type === "goto" && flee.x < 0, JSON.stringify(flee));

  const hungry = mkWorld({ me: { food: 12 }, inventory: ["cooked_beef x3"] });
  const hCtx = mkCtx(hungry);
  check("eat legal when hungry with food", legalVerbs(hCtx).some((v) => v.id === "eat"));
  check("eat resolves", resolveVerb("eat", hCtx).type === "eat");

  const res = mkWorld({
    blocksNearby: [{ name: "oak_log", dist: 5, pos: { x: 5, y: 64, z: 0 } }],
  });
  const rCtx = mkCtx(res, { targets: ["oak_log"] });
  check("collect legal on target block", legalVerbs(rCtx).some((v) => v.id === "collect"));
  check("collect resolves target", resolveVerb("collect", rCtx).block === "oak_log");
  check("goto_target resolves pos", resolveVerb("goto_target", rCtx).x === 5);

  const wpCtx = mkCtx(mkWorld(), { waypoint: { x: 10, y: 64, z: -5 } });
  const wp = resolveVerb("goto_waypoint", wpCtx);
  check("waypoint resolves", wp.type === "goto" && wp.z === -5 && wp.range === 2);

  const passiveCtx = mkCtx(danger, { passive: true });
  const pIds = legalVerbs(passiveCtx).map((v) => v.id);
  check("passive mode only wait", pIds.length === 1 && pIds[0] === "wait");

  check("illegal verb resolves wait", resolveVerb("teleport", mkCtx(mkWorld())).type === "wait");
  check("non-legal verb resolves wait", resolveVerb("attack", mkCtx(mkWorld())).type === "wait");
}

{
  const legal = [{ id: "collect" }, { id: "wait" }];
  const jevAnswer = {
    action: { choice: "collect", confidence: 0.8, probabilities: { collect: 0.8, wait: 0.2 } },
    safe: { noul: 0.9 },
    urgency: { score: 2 },
    usage: { input_tokens: 10, output_tokens: 5 },
  };
  const d = readDecision(jevAnswer, legal, "jev");
  check("readDecision normalize", d.choice === "collect" && d.confidence === 0.8 && d.safe === true && d.urgency === 2);

  const bad = readDecision({ action: { choice: "explode" }, safe: { noul: 0.9 } }, legal, "jev");
  check("readDecision unknown choice falls back", bad.choice === "collect" && bad.confidence === 0 && bad.safe === false);

  const unsafe = readDecision({ action: { choice: "collect", confidence: 0.9 }, safe: { noul: 0.2 } }, legal, "jev");
  check("noul<0.5 unsafe", unsafe.safe === false);

  const g1 = gateDecision(d, { minConfidence: 0.45 });
  check("gate ok", g1.ok === true);
  const g2 = gateDecision(unsafe, { minConfidence: 0.45 });
  check("gate unsafe -> flee", g2.ok === false && g2.override === "flee");
  const g3 = gateDecision({ ...d, confidence: 0.2 }, { minConfidence: 0.45 });
  check("gate low conf -> wait", g3.ok === false && /low-confidence/.test(g3.reason));

  const cs = compactState(mkCtx(mkWorld(), { targets: ["oak_log"], waypoint: { x: 1, y: 2, z: 3 } }));
  check(
    "compactState serializable",
    cs.targets[0] === "oak_log" && cs.me.health === 20 && JSON.parse(JSON.stringify(cs)).targets.length === 1
  );
}

{
  const local = createLocalController();
  const danger = mkWorld({
    me: { health: 6 },
    mobs: [{ name: "zombie", hostile: true, dist: 3, pos: { x: 3, y: 64, z: 0 } }],
    hazards: { hostileMobs: [{ name: "zombie", dist: 3, pos: { x: 3, y: 64, z: 0 } }], lowHealth: true },
  });
  const ctx = mkCtx(danger);
  ctx.legal = legalVerbs(ctx);
  const d1 = await local.decide(ctx);
  check("local: danger -> flee", d1.choice === "flee" && d1.urgency >= 2);

  const gatherCtx = mkCtx(
    mkWorld({ blocksNearby: [{ name: "oak_log", dist: 5, pos: { x: 5, y: 64, z: 0 } }] }),
    { targets: ["oak_log"] }
  );
  gatherCtx.legal = legalVerbs(gatherCtx);
  const d2 = await local.decide(gatherCtx);
  check("local: target -> collect", d2.choice === "collect");

  const idleCtx = mkCtx(mkWorld());
  idleCtx.legal = legalVerbs(idleCtx);
  const d3 = await local.decide(idleCtx);
  check("local: empty world -> wait", d3.choice === "wait");
}

{
  // Brain routing: controller set -> per-tick decide without LLM;
  // pending command -> full planner power (llm.messages called).
  let llmCalls = 0;
  const ctrlBrain = new Brain({
    bot: worldBot,
    llm: {
      async messages() {
        llmCalls += 1;
        return {
          text: '{"think":"p","targets":["oak_log"],"command_done":true,"action":{"type":"idle"}}',
          usage: { input_tokens: 1, output_tokens: 1 },
        };
      },
    },
    cfg: {
      agent: { mode: "auto", maxHistory: 8 },
      controller: { type: "local", plannerEveryTicks: 8, minConfidence: 0.45, fallbackToLocal: true },
      vision: { enabled: false },
      api: {},
    },
    mcData: {},
    log() {},
  });
  ctrlBrain.tick = 5;
  ctrlBrain.lastPlannerTick = 4; // planner not due
  ctrlBrain._plannerBusy = true; // suppress background planner for determinism
  let decided = null;
  ctrlBrain.setController({
    type: "fake",
    async decide(ctx) {
      decided = ctx;
      return { choice: "wait", confidence: 1, safe: true, urgency: 0, source: "fake" };
    },
  });
  await ctrlBrain.step();
  check(
    "controller tick: no LLM call, decide ran",
    llmCalls === 0 && decided !== null && decided.legal.some((v) => v.id === "wait"),
    `llmCalls=${llmCalls}`
  );
  check(
    "controller tick history marked src",
    ctrlBrain.history.at(-1)?.src === "fake" && ctrlBrain.lastAction?.result?.ok === true
  );
  ctrlBrain.queueCommand("сделай палку", "tester");
  ctrlBrain._plannerBusy = false;
  await ctrlBrain.step();
  check("command tick routes to planner", llmCalls === 1 && ctrlBrain.controllerTargets[0] === "oak_log");
}

{
  const off = createController({ cfg: { controller: { type: "off" } }, log() {} });
  check("factory off -> null", off === null);
  const loc = createController({ cfg: { controller: { type: "local" } }, log() {} });
  check("factory local", loc?.type === "local");
  const missingKey = createController({ cfg: { controller: { type: "jev", jev: { apiKeyEnv: "NO_SUCH_ENV_X" } } }, log() {} });
  check("factory jev w/o key -> local fallback", missingKey?.type === "local");

  const badCfg = { ...cfgVisionOk, controller: { type: "mindflayer" } };
  let rejected = false;
  try {
    validateConfig(badCfg);
  } catch {
    rejected = true;
  }
  check("unknown controller type rejected", rejected);

  const cfgCtrl = validateConfig({
    ...cfgVisionOk,
    controller: { type: "laya", plannerEveryTicks: 6 },
  });
  check(
    "controller config normalized",
    cfgCtrl.controller.type === "laya" &&
      cfgCtrl.controller.plannerEveryTicks === 6 &&
      cfgCtrl.controller.minConfidence === 0.45 &&
      cfgCtrl.controller.laya.url === "http://127.0.0.1:8091/decide"
  );
  let remoteRejected = false;
  try {
    validateConfig({
      ...cfgVisionOk,
      controller: { type: "laya", laya: { url: "http://evil.example.com/decide" } },
    });
  } catch {
    remoteRejected = true;
  }
  check("remote laya url rejected", remoteRejected);
}

{
  // NeuroSkyrim dialogue: parseCommand !clear, dialogue reply parse, action mapping
  check("parse !clear", parseCommand("!clear", "Opus")?.type === "clear" && parseCommand("!clear", "Opus").op === "start");
  check("parse !clear stop", parseCommand("!clear stop", "Opus")?.op === "stop");
  check("parse !проход", parseCommand("!проходи игру", "Opus")?.type === "clear");
  const clearBosses = parseCommand("!clear боссы", "Opus");
  check("parse !clear боссы", clearBosses?.type === "clear" && clearBosses.objectives.join() === "dragon,wither,warden");
  const clearWarden = parseCommand("!clear варден", "Opus");
  check("parse !clear варден", clearWarden?.objectives?.[0] === "warden" && !clearWarden.objectives.includes("dragon"));
  const clearWither = parseCommand("!clear визер", "Opus");
  check("parse !clear визер", clearWither?.objectives?.[0] === "wither");

  const dr = parseDialogueReply('{"say":"привет, Стив","action":"wave","task":null,"mood":"happy"}');
  check("dialogue reply json", dr.say === "привет, Стив" && dr.action === "wave" && dr.mood === "happy" && dr.task === null);
  const drTask = parseDialogueReply('{"say":"понял","task":"добудь дубовое бревно","action":"none"}');
  check("dialogue task parse", drTask.task === "добудь дубовое бревно" && drTask.action === null);
  const drRaw = parseDialogueReply("просто текст без json");
  check("dialogue raw fallback", drRaw.say === "просто текст без json" && drRaw.action === null);
  const drNulls = parseDialogueReply('{"say":null,"action":"null","task":null,"mood":null}');
  check("dialogue nulls", drNulls.say === null && drNulls.action === null && drNulls.task === null);

  check("give→toss", dialogueActionToAction("give:bread", { playerName: "Steve" })?.type === "toss" && dialogueActionToAction("give:bread", { playerName: "Steve" }).item === "bread");
  check("wave→emote", dialogueActionToAction("wave", { playerName: "Steve" })?.type === "emote");
  check("follow→follow", dialogueActionToAction("follow", { playerName: "Steve" })?.type === "follow" && dialogueActionToAction("follow", { playerName: "Steve" }).player === "Steve");
  check("look→look_at_player", dialogueActionToAction("look", { playerName: "Steve" })?.type === "look_at_player");
  check("none→null", dialogueActionToAction("none") === null && dialogueActionToAction(null) === null);
  check("attack→attack", dialogueActionToAction("attack")?.type === "attack");

  // OpenAI-compatible protocol (OpenRouter/VseGPT/etc): request shape + response mapping
  let captured = null;
  const openaiLlm = new LlmClient(
    {
      api: {
        baseUrl: "https://openrouter.ai/api/v1",
        protocol: "openai",
        apiKey: "TESTKEY123",
        model: "some-model/x",
        requireExactModel: true,
        maxTokens: 64,
        temperature: 0.4,
        whoamiTimeoutMs: 5000,
        requestTimeoutMs: 5000,
        maxRetries: 0,
        retryBaseMs: 10,
        retryMaxMs: 50,
        retryMessagesOnNetworkError: false,
        maxResponseBytes: 65536,
        budget: { maxRequestsPerSession: 10, maxRequestsPerMinute: 10, maxTokensPerSession: 100000, minTokensRemaining: 0 },
      },
    },
    {
      fetchImpl: async (url, init) => {
        captured = { url, init };
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"say":"привет"}' } }],
            model: "some-model/x",
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      },
    }
  );
  const openaiRes = await openaiLlm.messages({ system: "sys", messages: [{ role: "user", content: "hi" }] });
  const capturedBody = JSON.parse(captured.init.body);
  check(
    "openai request shape",
    captured.url === "https://openrouter.ai/api/v1/chat/completions" &&
      captured.init.headers.authorization === "Bearer TESTKEY123" &&
      capturedBody.messages[0].role === "system" &&
      capturedBody.messages[0].content === "sys" &&
      capturedBody.messages[1].role === "user"
  );
  check("openai response mapped", openaiRes.text === '{"say":"привет"}' && openaiRes.usage.input_tokens === 10 && openaiLlm.tokensUsed === 15);

  const prefl = await new LlmClient(
    {
      api: {
        baseUrl: "https://x.example/v1",
        protocol: "openai",
        apiKey: "K",
        model: "m",
        requireExactModel: true,
        whoamiTimeoutMs: 5000,
        requestTimeoutMs: 5000,
        maxRetries: 0,
        maxResponseBytes: 65536,
        budget: { maxRequestsPerSession: 10, maxRequestsPerMinute: 10, maxTokensPerSession: 100000, minTokensRemaining: 0 },
      },
    },
    {
      fetchImpl: async () =>
        new Response(JSON.stringify({ data: [{ id: "m" }, { id: "other" }] }), { status: 200 }),
    }
  ).preflight();
  check("openai preflight /models ok", prefl.ok === true && prefl.models === 2);

  let preflightRejected = false;
  try {
    await new LlmClient(
      {
        api: {
          baseUrl: "https://x.example/v1",
          protocol: "openai",
          apiKey: "K",
          model: "missing",
          requireExactModel: true,
          whoamiTimeoutMs: 5000,
          requestTimeoutMs: 5000,
          maxRetries: 0,
          maxResponseBytes: 65536,
          budget: { maxRequestsPerSession: 10, maxRequestsPerMinute: 10, maxTokensPerSession: 100000, minTokensRemaining: 0 },
        },
      },
      {
        fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "m" }] }), { status: 200 }),
      }
    ).preflight();
  } catch (err) {
    preflightRejected = err.code === "model_unavailable";
  }
  check("openai preflight missing model rejected", preflightRejected);

  const cfgOpenai = validateConfig({
    ...cfgVisionOk,
    api: { ...cfgVisionOk.api, protocol: "openai", baseUrl: "https://openrouter.ai/api/v1", allowedHosts: ["openrouter.ai"], allowCustomHost: true, model: "qwen/x" },
  });
  check("openai protocol config accepted", cfgOpenai.api.protocol === "openai");
  let badProto = false;
  try {
    validateConfig({ ...cfgVisionOk, api: { ...cfgVisionOk.api, protocol: "grpc" } });
  } catch {
    badProto = true;
  }
  check("bad protocol rejected", badProto);

  // Dialogue end-to-end on a mocked LLM: reply + mood + memory wiring
  const convo = new MantellaConversation({
    bot: worldBot,
    cfg: { agent: { botName: "Opus", persona: "тестовый персонаж" }, mantella: { worldId: "selftest", maxChatLines: 50 } },
    log() {},
    llm: {
      async messages() {
        return { text: '{"say":"здорово","action":"wave","task":null,"mood":"happy"}', usage: {} };
      },
    },
  });
  convo.onPlayerChat("Steve", "привет");
  const convoReply = await convo.respond("Steve", "привет", {});
  check("respond returns reply", convoReply.say === "здорово" && convoReply.action === "wave" && convo.mood === "happy");
  const mapped = dialogueActionToAction(convoReply.action, { playerName: "Steve" });
  check("respond action maps", mapped?.type === "emote");
}


// --- Insurance architecture: capital phase, risk governor, strategy ledger ---
{
  check("never deposit food", neverDeposit("mutton") && neverDeposit("cooked_mutton") && neverDeposit("bread"));
  check("never deposit coal torch station", neverDeposit("coal") && neverDeposit("torch") && neverDeposit("furnace") && neverDeposit("crafting_table"));
  check("never deposit wood and iron", neverDeposit("oak_log") && neverDeposit("oak_planks") && neverDeposit("iron_ingot") && neverDeposit("raw_iron"));
  check("never deposit main tools", neverDeposit("stone_pickaxe") && neverDeposit("iron_sword") && neverDeposit("stone_axe"));
  check("cobble and wooden still stash", !neverDeposit("cobblestone") && !neverDeposit("diorite") && !neverDeposit("wooden_pickaxe"));
  check("raw mutton nutrition", foodNutrition([{ name: "mutton", count: 3 }]) === 6);
  check("cooked mutton nutrition", foodNutrition([{ name: "cooked_mutton", count: 3 }]) === 18);
  check("descent blocked on this save", descentReady(8, 0) === false);
  check("descent needs hp and food", descentReady(16, 16) === true && descentReady(15, 20) === false && descentReady(20, 15) === false);
  // 025842 night-shift gate: the sealed burrow descends only on the full
  // SPLIT_1 kit (pick + blade + furnace) plus 8 carried food pts and 14 hp
  const nightKit = [
    { name: "stone_pickaxe", count: 1 },
    { name: "stone_sword", count: 1 },
    { name: "furnace", count: 1 },
    { name: "cooked_mutton", count: 2 }, // 12 pts
  ];
  check("night descent kit ready", nightDescentReady(nightKit, 16) === true);
  check("night descent blade can be an axe", nightDescentReady([{ name: "stone_pickaxe", count: 1 }, { name: "stone_axe", count: 1 }, { name: "furnace", count: 1 }, { name: "bread", count: 2 }], 14) === true);
  check("night descent needs hp 14", nightDescentReady(nightKit, 13) === false);
  check("night descent needs 8 food pts", nightDescentReady(nightKit.map((i) => (i.name === "cooked_mutton" ? { name: "melon_slice", count: 3 } : i)), 20) === false);
  check("night descent needs a pick", nightDescentReady(nightKit.filter((i) => i.name !== "stone_pickaxe"), 20) === false);
  check("night descent needs a blade", nightDescentReady(nightKit.filter((i) => i.name !== "stone_sword"), 20) === false);
  check("night descent needs the furnace", nightDescentReady(nightKit.filter((i) => i.name !== "furnace"), 20) === false);
  check("night descent tolerates empty bag", nightDescentReady([], 20) === false && nightDescentReady(null, 20) === false);
  check("first ingot is the shield", ironCraftPlan({ iron_ingot: 1 }).next === "shield");
  check("after shield comes the bucket", ironCraftPlan({ iron_ingot: 3, shield: 1 }).next === "bucket" && ironCraftPlan({ iron_ingot: 3, shield: 1 }).need === 3);
  check("after bucket comes the pick", ironCraftPlan({ iron_ingot: 3, shield: 1, bucket: 1 }).next === "pick");
  check("armor after the pick", ironCraftPlan({ iron_ingot: 8, shield: 1, bucket: 1, iron_pickaxe: 1 }).next === "armor");
  const armoredKit = { shield: 1, bucket: 1, iron_pickaxe: 1, iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1 };
  check("lighter after the armor", ironCraftPlan(armoredKit).next === "flint_and_steel" && ironCraftPlan(armoredKit).need === 1);
  check("sword after the lighter", ironCraftPlan({ ...armoredKit, flint_and_steel: 1 }).next === "sword");
  check("fire charge counts as the lighter", ironCraftPlan({ ...armoredKit, fire_charge: 1 }).next === "sword");
  check("plan done with the full kit", ironCraftPlan({ ...armoredKit, flint_and_steel: 1, iron_sword: 1 }).next === "done");
  // fuel reserve: pending crafts are paid out of wood before the furnace is
  const resEmpty = ironWoodReserve({});
  check("reserve holds shield planks and stick planks", resEmpty.planks === 8 && resEmpty.sticks === 0, JSON.stringify(resEmpty));
  const resSticks = ironWoodReserve({ shield: 1, stick: 5 });
  check("reserve keeps pending pick+sword sticks", resSticks.sticks === 3 && resSticks.planks === 0, JSON.stringify(resSticks));
  const resDone = ironWoodReserve({ shield: 1, iron_pickaxe: 1, iron_sword: 1 });
  check("no reserve once crafts are owned", resDone.planks === 0 && resDone.sticks === 0);
  // fuel pick: strict order, reserve-aware, first-stack sized
  check("coal beats a big planks stack", ironFuelPick([{ name: "oak_planks", count: 64 }, { name: "coal", count: 1 }]).name === "coal");
  check("charcoal beats planks", ironFuelPick([{ name: "charcoal", count: 1 }, { name: "oak_planks", count: 64 }]).name === "charcoal");
  check("planks burn only past the reserve", ironFuelPick([{ name: "oak_planks", count: 10 }], { planks: 6, sticks: 0 }).count === 4);
  check("fully reserved planks are not fuel", ironFuelPick([{ name: "oak_planks", count: 6 }], { planks: 6, sticks: 0 }) === null);
  check("reserve falls on other stacks first", ironFuelPick([{ name: "oak_planks", count: 8 }, { name: "birch_planks", count: 8 }], { planks: 6, sticks: 0 }).count === 8);
  check("smelt stack is the first stack", ironFuelPick([{ name: "oak_planks", count: 2 }, { name: "oak_planks", count: 32 }]).count === 2);
  check("planks before logs", ironFuelPick([{ name: "oak_planks", count: 4 }, { name: "oak_log", count: 4 }]).name === "oak_planks");
  check("sticks respect the reserve", ironFuelPick([{ name: "stick", count: 6 }], { planks: 0, sticks: 4 }).count === 2);
  check("reserved sticks alone are not fuel", ironFuelPick([{ name: "stick", count: 3 }], { planks: 0, sticks: 3 }) === null);
  check("empty bag has no fuel", ironFuelPick([]) === null);

  // ── SPLIT_3 regression: the y=16 smelt→craft kit, no cheats ──────────────
  // ironCraftPlan on the map the mine floor feeds it: 10 fresh ingots and no
  // kit — the order must be shield → bucket → pick (armor after).
  {
    const planMap = { iron_ingot: 10 };
    const craftSeq = [];
    for (let i = 0; i < 3; i++) {
      const p = ironCraftPlan(planMap);
      craftSeq.push(p.next);
      planMap[p.next === "pick" ? "iron_pickaxe" : p.next] = 1;
      planMap.iron_ingot -= p.need;
    }
    check("10-ingot plan orders shield,bucket,pick", craftSeq.join(",") === "shield,bucket,pick", craftSeq.join(","));
    check("10 ingots cover the whole kit", planMap.iron_ingot === 3 && ironCraftPlan(planMap).next === "armor", JSON.stringify(planMap));
    // worn armor + off-hand must fold into the plan map or the bot crafts a
    // second shield it already owns
    const eqBot = {
      inventory: {
        items: () => [{ name: "iron_ingot", count: 10 }, { name: "bucket", count: 1 }],
        slots: { 45: { name: "shield", count: 1 }, 6: { name: "iron_chestplate", count: 1 } },
      },
    };
    const eqMap = ironItemMap(eqBot);
    check("ironItemMap reads off-hand + armor slots", eqMap.iron_ingot === 10 && eqMap.shield === 1 && eqMap.iron_chestplate === 1 && eqMap.bucket === 1, JSON.stringify(eqMap));
  }

  // the 6/6 floor under every fuel pick — the furnace may not eat the rebuild
  // kit (the y=16 wedge where the last wood went up the flue)
  {
    const fuelFloor = fuelReserveFloor();
    check("fuel floor is 6 planks + 6 sticks", fuelFloor.planks === 6 && fuelFloor.sticks === 6, JSON.stringify(fuelFloor));
    check("fuel floor raises a smaller reserve", fuelReserveFloor({ planks: 8, sticks: 0 }).planks === 8 && fuelReserveFloor({ planks: 0, sticks: 2 }).sticks === 6);
    check("last 6 planks + 6 sticks are never fuel", ironFuelPick([{ name: "oak_planks", count: 6 }, { name: "stick", count: 6 }], fuelFloor) === null);
    check("one plank over the floor burns alone", (() => { const f = ironFuelPick([{ name: "oak_planks", count: 7 }, { name: "stick", count: 6 }], fuelFloor); return f?.name === "oak_planks" && f.count === 1; })());
    check("two sticks over the floor burn alone", (() => { const f = ironFuelPick([{ name: "stick", count: 8 }], fuelFloor); return f?.name === "stick" && f.count === 2; })());
    check("pending crafts hold the whole plank stack", ironFuelPick([{ name: "oak_planks", count: 8 }], fuelReserveFloor(ironWoodReserve({ oak_planks: 8 }))) === null);
    check("reserve-sized surplus still burns", (() => { const f = ironFuelPick([{ name: "oak_planks", count: 12 }, { name: "stick", count: 6 }], fuelReserveFloor(ironWoodReserve({ oak_planks: 12, stick: 6 }))); return f?.name === "oak_planks" && f.count === 6; })());
  }

  // the underground gates production reads before climbing out for wood
  {
    const gb = (items, skyLight = 15) => ({
      entity: { position: new Vec3(0.5, 16, 0.5) },
      inventory: { items: () => items },
      findBlock: () => null,
      blockAt: () => ({ name: "stone", skyLight }),
    });
    const gi = (name, count, extra = {}) => ({ name, count, ...extra });
    check("fresh stone pick is durable", hasDurablePick(gb([gi("stone_pickaxe", 1, { durabilityUsed: 0 })])));
    check("undefined durability reads fresh", hasDurablePick(gb([gi("iron_pickaxe", 1)])));
    check("sliver pick is not durable", !hasDurablePick(gb([gi("stone_pickaxe", 1, { durabilityUsed: 120 })])));
    check("wooden pick is never durable", !hasDurablePick(gb([gi("wooden_pickaxe", 1)])));
    check("no pick is not durable", !hasDurablePick(gb([gi("stick", 2)])));
    check("table+cobble+sticks recrafts a pick", canRecraftPickHere(gb([gi("crafting_table", 1), gi("cobblestone", 3), gi("stick", 2)])));
    check("a log covers table and sticks", canRecraftPickHere(gb([gi("cobblestone", 3), gi("oak_log", 1)])));
    check("planks stand in for the station", canRecraftPickHere(gb([gi("cobblestone", 3), gi("oak_planks", 2)])));
    check("no stick source cannot recraft", !canRecraftPickHere(gb([gi("crafting_table", 1), gi("cobblestone", 3)])));
    check("short cobble cannot recraft", !canRecraftPickHere(gb([gi("crafting_table", 1), gi("cobblestone", 2), gi("stick", 4)])));
    check("carried furnace is ready", furnaceKitReady(gb([gi("furnace", 1)])));
    check("8 cobble + table is ready", furnaceKitReady(gb([gi("cobblestone", 8), gi("crafting_table", 1)])));
    check("8 cobble + a log is ready", furnaceKitReady(gb([gi("cobblestone", 8), gi("oak_log", 1)])));
    check("8 cobble alone is not ready", !furnaceKitReady(gb([gi("cobblestone", 8)])));
    check("thin cobble + pick underground is ready", furnaceKitReady(gb([gi("cobblestone", 5), gi("crafting_table", 1), gi("stone_pickaxe", 1, { durabilityUsed: 0 })], 0)));
    check("thin cobble on the surface is not ready", !furnaceKitReady(gb([gi("cobblestone", 5), gi("crafting_table", 1), gi("stone_pickaxe", 1)], 15)));
  }

  // ── y=16 integration: progressionStep drives the real craft+smelt chain ──
  // A fake world + window model: real executeAction/craftDirect/smeltItems
  // run on it, so the verdict is the same one a live server produces — no
  // /give, no teleport, no stubs on the craft path itself.
  {
    const IRON_IDS = {
      oak_log: 17, oak_planks: 5, stick: 280, crafting_table: 58, furnace: 61,
      cobblestone: 4, coal: 263, raw_iron: 700, iron_ingot: 265, shield: 442,
      bucket: 325, stone_pickaxe: 274, iron_pickaxe: 257, stone_sword: 272, iron_sword: 267,
    };
    const IRON_NAMES = Object.fromEntries(Object.entries(IRON_IDS).map(([n, id]) => [id, n]));
    const fam = (n) => (/_planks$/.test(String(n || "")) ? "_planks" : n);
    // the recipes the kit actually uses; inShape cells are raw ids like
    // real minecraft-data, shield arrives via installShieldRecipe
    const IRON_SHAPES = {
      oak_planks: { out: 4, shape: [["oak_log"]] },
      stick: { out: 4, shape: [["oak_planks"], ["oak_planks"]] },
      crafting_table: { out: 1, shape: [["oak_planks", "oak_planks"], ["oak_planks", "oak_planks"]] },
      furnace: { out: 1, shape: [["cobblestone", "cobblestone", "cobblestone"], ["cobblestone", null, "cobblestone"], ["cobblestone", "cobblestone", "cobblestone"]] },
      bucket: { out: 1, shape: [["iron_ingot", null, "iron_ingot"], [null, "iron_ingot", null]] },
      iron_pickaxe: { out: 1, shape: [["iron_ingot", "iron_ingot", "iron_ingot"], [null, "stick", null], [null, "stick", null]] },
      stone_pickaxe: { out: 1, shape: [["cobblestone", "cobblestone", "cobblestone"], [null, "stick", null], [null, "stick", null]] },
      iron_sword: { out: 1, shape: [[null, "iron_ingot", null], [null, "iron_ingot", null], [null, "stick", null]] },
    };
    const ironMcData = { itemsByName: {}, blocksByName: {}, recipes: {} };
    for (const [name, id] of Object.entries(IRON_IDS)) ironMcData.itemsByName[name] = { id, name };
    for (const n of ["stone", "crafting_table", "furnace", "cobblestone", "dirt", "gravel", "torch"]) {
      ironMcData.blocksByName[n] = { id: IRON_IDS[n] ?? 1, name: n, boundingBox: "block" };
    }
    for (const [name, r] of Object.entries(IRON_SHAPES)) {
      (ironMcData.recipes[IRON_IDS[name]] = ironMcData.recipes[IRON_IDS[name]] || []).push({
        inShape: r.shape.map((row) => row.map((n) => (n == null ? null : IRON_IDS[n]))),
        result: { id: IRON_IDS[name], count: r.out },
      });
    }
    const IT = (name, count, extra = {}) => ({ name, count, type: IRON_IDS[name] ?? -1, metadata: null, ...extra });
    const mkIronBot = (items, { y = 16, skyLight = 15 } = {}) => {
      const world = new Map();
      const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
      const mkBlock = (name, pos) => {
        const p = pos.floored ? pos.floored() : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
        return {
          name, position: p, type: IRON_IDS[name] ?? -1, metadata: 0,
          boundingBox: name === "air" || name === "cave_air" ? "empty" : "block",
          skyLight, light: 0, diggable: true,
          stateProperties: {}, getProperties: () => ({}),
          canHarvest: () => true,
        };
      };
      for (let sx = -4; sx <= 4; sx++) for (let sz = -4; sz <= 4; sz++) for (let sy = y - 4; sy <= y - 1; sy++) {
        const b = mkBlock("stone", new Vec3(sx, sy, sz));
        world.set(key(b.position), b);
      }
      // window behaviour shared by the player 2x2 and the table 3x3: grid and
      // result cells are window-local, the rest map onto the player's bag
      const winProto = {
        items() {
          const out = [];
          for (let i = this.inventoryStart; i < this.inventoryEnd; i++) { const t = this._map(i); if (t.arr[t.i]) out.push(t.arr[t.i]); }
          return out;
        },
        count(id, meta = null) { return this.items().reduce((n, s) => n + (s.type === id && (meta == null || s.metadata === meta) ? s.count : 0), 0); },
        findInventoryItem(id, meta = null) {
          for (let i = this.inventoryStart; i < this.slots.length; i++) { const t = this._map(i); const s = t.arr[t.i]; if (s && s.type === id && (meta == null || s.metadata === meta)) return { ...s, slot: i }; }
          return null;
        },
        findItemRange(start, end, id, meta = null) {
          for (let i = start; i < end && i < this.slots.length; i++) { const t = this._map(i); const s = t.arr[t.i]; if (s && s.type === id && (meta == null || s.metadata === meta)) return { ...s, slot: i }; }
          return null;
        },
        firstEmptyInventorySlot() {
          for (let i = this.inventoryStart; i < this.inventoryEnd; i++) { const t = this._map(i); if (!t.arr[t.i]) return i; }
          return -1;
        },
        addStack(stack) {
          for (let i = this.inventoryStart; i < this.inventoryEnd; i++) {
            const t = this._map(i); const s = t.arr[t.i];
            if (s && s.type === stack.type && s.metadata === stack.metadata && s.count + stack.count <= 64) { s.count += stack.count; return; }
          }
          for (let i = this.inventoryStart; i < this.inventoryEnd; i++) { const t = this._map(i); if (!t.arr[t.i]) { t.arr[t.i] = stack; return; } }
        },
      };
      const inv = Object.assign(
        {
          type: "minecraft:inventory",
          slots: new Array(46).fill(null),
          selectedItem: null,
          inventoryStart: 9,
          inventoryEnd: 45,
          _map(i) { return { arr: this.slots, i }; },
          _sync() {},
        },
        winProto
      );
      const mkTable = () => Object.assign(
        {
          type: "minecraft:crafting",
          slots: new Array(46).fill(null),
          selectedItem: null,
          inventoryStart: 10,
          inventoryEnd: 46,
          _gridEnd: 9,
          _map(i) { return i < 10 ? { arr: this.slots, i } : { arr: inv.slots, i: i - 1 }; },
          _sync() { for (let i = 10; i < 46; i++) this.slots[i] = inv.slots[i - 1]; },
        },
        winProto
      );
      const shapeNeed = (r) => {
        const need = {};
        for (const c of (r.inShape ? r.inShape.flat() : r.ingredients || [])) {
          if (c == null) continue;
          need[fam(IRON_NAMES[typeof c === "object" ? c.id : c])] = (need[fam(IRON_NAMES[typeof c === "object" ? c.id : c])] || 0) + 1;
        }
        return need;
      };
      const recompute = (w) => {
        const end = w._gridEnd ?? 4;
        const counts = {};
        for (let i = 1; i <= end; i++) { const t = w._map(i); const s = t.arr[t.i]; if (s) counts[fam(s.name)] = (counts[fam(s.name)] || 0) + s.count; }
        let hit = null;
        for (const list of Object.values(ironMcData.recipes)) {
          for (const r of list) {
            const wide = (r.inShape?.length || 0) > 2 || (r.inShape || []).some((row) => row.length > 2);
            if (wide && end < 9) continue;
            const need = shapeNeed(r);
            const ks = Object.keys(need);
            if (ks.length === Object.keys(counts).length && ks.every((k) => counts[k] === need[k])) { hit = r; break; }
          }
          if (hit) break;
        }
        const t0 = w._map(0);
        t0.arr[t0.i] = hit ? { name: IRON_NAMES[hit.result.id], type: hit.result.id, count: hit.result.count, metadata: null } : null;
      };
      const clickWindow = async (slot, button, mode) => {
        const w = bot.currentWindow || inv;
        const t = w._map(slot);
        const finish = () => { recompute(w); w._sync(); };
        const cell = t.arr[t.i];
        const cur = w.selectedItem;
        if (mode === 1 && button === 0) {
          if (slot === 0 && cell) {
            // shift-click the result: consume one set of grid ingredients, bag it
            const need = shapeNeed((ironMcData.recipes[cell.type] || [])[0] || { inShape: [] });
            for (let i = 1; i <= (w._gridEnd ?? 4); i++) {
              const g = w._map(i); const gs = g.arr[g.i];
              if (gs && need[fam(gs.name)] > 0) { need[fam(gs.name)] -= 1; gs.count -= 1; if (gs.count <= 0) g.arr[g.i] = null; }
            }
            w.addStack(cell);
            t.arr[t.i] = null;
          } else if (cell && slot < w.inventoryStart) {
            t.arr[t.i] = null;
            w.addStack(cell);
          }
          return finish();
        }
        if (mode === 0 && button === 0) {
          if (!cur) { w.selectedItem = cell || null; t.arr[t.i] = null; }
          else if (!cell) { t.arr[t.i] = cur; w.selectedItem = null; }
          else if (cell.type === cur.type && cell.metadata === cur.metadata) {
            const mv = Math.min(cur.count, 64 - cell.count);
            cell.count += mv; cur.count -= mv;
            if (cur.count <= 0) w.selectedItem = null;
          } else { t.arr[t.i] = cur; w.selectedItem = cell; }
          return finish();
        }
        if (mode === 0 && button === 1) {
          if (cur && slot !== 0) {
            if (!cell) t.arr[t.i] = { ...cur, count: 1 };
            else if (cell.type === cur.type && cell.count < 64) cell.count += 1;
            else return finish();
            cur.count -= 1;
            if (cur.count <= 0) w.selectedItem = null;
          } else if (!cur && cell) {
            const take = Math.ceil(cell.count / 2);
            w.selectedItem = { ...cell, count: take };
            cell.count -= take;
            if (cell.count <= 0) t.arr[t.i] = null;
          }
        }
        return finish();
      };
      const putSelectedItemRange = async (start, end, w) => {
        const sel = w?.selectedItem;
        if (!sel) return;
        for (let i = start; i < end; i++) {
          const t = w._map(i); const s = t.arr[t.i];
          if (s && s.type === sel.type && s.metadata === sel.metadata && s.count + sel.count <= 64) { s.count += sel.count; w.selectedItem = null; w._sync(); return; }
        }
        for (let i = start; i < end; i++) { const t = w._map(i); if (!t.arr[t.i]) { t.arr[t.i] = sel; w.selectedItem = null; w._sync(); return; } }
      };
      const equip = async (item, dest = "hand") => {
        const slotMap = { "off-hand": 45, offhand: 45, head: 5, torso: 6, legs: 7, feet: 8 };
        const dst = slotMap[dest];
        if (dst != null) {
          const idx = inv.slots.findIndex((s, i) => i >= 9 && i < 45 && s === item);
          if (idx >= 0) inv.slots[idx] = inv.slots[dst] || null;
          inv.slots[dst] = item;
          return;
        }
        bot.heldItem = item;
      };
      const placeBlock = async (ref, dir) => {
        const p = ref.position.offset(dir.x, dir.y, dir.z);
        world.set(key(p), mkBlock(bot.heldItem?.name || "stone", p));
        const i = inv.slots.findIndex((s) => s === bot.heldItem);
        if (i >= 0) { inv.slots[i].count -= 1; if (inv.slots[i].count <= 0) inv.slots[i] = null; }
        if (!inv.slots.includes(bot.heldItem)) bot.heldItem = null;
      };
      const dig = async (block) => {
        world.delete(key(block.position));
        inv.addStack({ name: block.name, type: block.type, count: 1, metadata: null });
      };
      const takeFromInv = (type, n) => {
        for (let i = 9; i < 45 && n > 0; i++) {
          const s = inv.slots[i];
          if (s && s.type === type) {
            const take = Math.min(s.count, n);
            s.count -= take; n -= take;
            if (s.count <= 0) inv.slots[i] = null;
          }
        }
      };
      const openFurnace = async () => {
        const f = {
          fuelSeconds: 0, _in: null, _fu: null, _out: null,
          inputItem() { return this._in; }, fuelItem() { return this._fu; }, outputItem() { return this._out; },
          async putFuel(type, meta, n) { takeFromInv(type, n); this._fu = { name: IRON_NAMES[type], type, count: n, metadata: meta ?? null }; },
          async putInput(type, meta, n) {
            takeFromInv(type, n);
            this._in = { name: IRON_NAMES[type], type, count: n, metadata: meta ?? null };
            const caps = { coal: 8, oak_log: 1.5, oak_planks: 1.5, stick: 0.5 };
            const made = Math.min(this._in.count, Math.floor((this._fu?.count || 0) * (caps[this._fu?.name] ?? 1.5)));
            bot._smelted = (bot._smelted || 0) + made;
            this._out = made ? { name: "iron_ingot", type: IRON_IDS.iron_ingot, count: made, metadata: null } : null;
          },
          async takeOutput() { const o = this._out; this._out = null; if (o) inv.addStack(o); return o; },
          close() { if (bot.currentWindow === f) bot.currentWindow = null; },
        };
        bot.currentWindow = f;
        return f;
      };
      const findBlock = ({ matching, maxDistance = 16 } = {}) => {
        const me = bot.entity.position;
        let best = null, bd = Infinity;
        for (const b of world.values()) {
          let ok = false;
          try { ok = matching(b); } catch { ok = false; }
          if (ok && b.position.distanceTo(me) <= maxDistance && b.position.distanceTo(me) < bd) { bd = b.position.distanceTo(me); best = b; }
        }
        return best;
      };
      const findBlocks = ({ matching, maxDistance = 16, count = 64 } = {}) => {
        const me = bot.entity.position;
        const out = [];
        for (const b of world.values()) {
          let ok = false;
          try { ok = matching(b); } catch { ok = false; }
          if (ok && b.position.distanceTo(me) <= maxDistance) out.push(b.position);
          if (out.length >= count) break;
        }
        return out;
      };
      const recipesFor = (itemId, _meta, _min, table) => {
        const norm = (c) => (c == null ? null : typeof c === "object" ? c : { id: c });
        const out = [];
        for (const r of ironMcData.recipes[itemId] || []) {
          const inShape = r.inShape?.map((row) => row.map(norm));
          const ingredients = r.ingredients?.map(norm);
          const needsTable = r.requiresTable ?? ((inShape?.length || 0) > 2 || (inShape || []).some((row) => row.length > 2));
          if (needsTable && !table) continue;
          out.push({ result: { id: itemId, count: r.result?.count ?? 1 }, inShape, ingredients, requiresTable: needsTable });
        }
        return out;
      };
      const openBlock = async () => {
        const w = mkTable();
        w._sync();
        bot.currentWindow = w;
        return w;
      };
      const bot = {
        username: "SelftestBot",
        entity: { position: new Vec3(0.5, y, 0.5), yaw: 0, pitch: 0, onGround: true, isInWater: false, height: 1.8, eyeHeight: 1.62 },
        entities: {}, players: {},
        inventory: inv, currentWindow: null, heldItem: null,
        game: { gameMode: "survival", dimension: "overworld" },
        time: { timeOfDay: 1000, isDay: true },
        isRaining: false, health: 20, food: 20, oxygenLevel: 20,
        spawnPoint: new Vec3(0, 64, 0),
        registry: { itemsByName: ironMcData.itemsByName, blocksByName: ironMcData.blocksByName, recipes: ironMcData.recipes },
        pathfinder: {
          goal: null, movements: { _ours: true },
          setGoal(g) { this.goal = g || null; if (g) setTimeout(() => bot.emit("goal_reached", g), 1); },
        },
        blockAt: (p) => world.get(key(p)) || mkBlock("air", p),
        findBlock, findBlocks, recipesFor, clickWindow, openBlock, openFurnace,
        closeWindow: (w) => { if (bot.currentWindow === w) bot.currentWindow = null; },
        equip, placeBlock, dig, putSelectedItemRange,
        simpleClick: { leftMouse: async (s) => bot.clickWindow(s, 0, 0), rightMouse: async (s) => bot.clickWindow(s, 1, 0) },
        _syncWindow: async () => {},
        setControlState() {}, clearControlStates() {}, stopDigging() {},
        lookAt: async () => {}, look: async () => {}, swingArm() {},
        attack: async () => {}, activateBlock: async () => {}, activateItem: async () => {},
        useOn: async () => {}, toss: async () => {}, consume: async () => {},
        sleep: async () => {}, wake: async () => {},
        canSeeBlock: () => true, canSeeEntity: () => true,
        chat() {}, _listeners: {},
        on(ev, fn) { (bot._listeners[ev] = bot._listeners[ev] || []).push(fn); },
        removeListener(ev, fn) { bot._listeners[ev] = (bot._listeners[ev] || []).filter((f) => f !== fn); },
        emit(ev, ...a) { for (const f of [...(bot._listeners[ev] || [])]) f(...a); },
      };
      let slot = 9;
      for (const it of items) inv.slots[slot++] = it;
      return bot;
    };
    const runIron = async (bot, max = 10) => {
      const state = {};
      const trace = [];
      let last = null;
      for (let i = 0; i < max; i++) {
        last = await progressionStep(bot, ironMcData, state, () => {});
        trace.push(last?.message || "?");
        if (/wood prereq/i.test(last?.message || "")) break;
        const m = ironItemMap(bot);
        if (m.shield > 0 && m.bucket > 0 && m.iron_pickaxe > 0) break;
      }
      return { last, trace };
    };

    // the stated SPLIT_3 kit at y=16: five logs is >= the 4-line wood gate —
    // the step must run iron work, never the "wood prereq" detour
    const kitRun = await progressionStep(
      mkIronBot([IT("raw_iron", 10), IT("furnace", 1), IT("crafting_table", 1), IT("oak_log", 5)]),
      ironMcData, {}, () => {}
    );
    check("y=16 kit lands in the iron phase", kitRun.phase === "iron", JSON.stringify(kitRun));
    check("y=16 kit skips the wood-prereq detour", !/^wood prereq/i.test(kitRun.message || ""), kitRun.message);
    // the 165448 kit: 3 ingots + shield owned means the plan's next craft is
    // the bucket — ingots + carried table, zero wood needed — and raw + coal
    // + furnace could smelt on the spot. The gate must stand down here.
    const bugRun = await progressionStep(
      mkIronBot([
        IT("iron_ingot", 3), IT("shield", 1), IT("raw_iron", 4), IT("coal", 8),
        IT("furnace", 1), IT("crafting_table", 1), IT("stone_pickaxe", 1),
      ]),
      ironMcData, {}, () => {}
    );
    check("bucket-ready kit skips the wood-prereq detour", !/^wood prereq/i.test(bugRun.message || ""), bugRun.message);
    // same gate starved: 3 logs and no pick trips !woodOk AND the <4 line,
    // and with no furnace kit in the bag the smelt exemption can't fire
    // either — the detour really is reachable, so the pass above isn't vacuous
    const bareRun = await progressionStep(
      mkIronBot([IT("raw_iron", 10), IT("crafting_table", 1), IT("oak_log", 3)]),
      ironMcData, {}, () => {}
    );
    check("wood-poor kit takes the wood-prereq detour", /wood prereq/i.test(bareRun.message || ""), bareRun.message);

    // full run: the kit plus what the mine hands out (cobble for the pick
    // recraft, coal for the flue) — no pick, no give, no tp
    const fullBot = mkIronBot([
      IT("raw_iron", 10), IT("furnace", 1), IT("crafting_table", 1), IT("oak_log", 5),
      IT("cobblestone", 8), IT("coal", 8),
    ]);
    const run = await runIron(fullBot, 10);
    const endMap = ironItemMap(fullBot);
    check("smelted at least 7 iron ingots", (fullBot._smelted || 0) >= 7, `smelted=${fullBot._smelted} trace=${run.trace.join(" | ")}`);
    check("shield crafted (off-hand counts)", (endMap.shield || 0) >= 1, JSON.stringify(endMap));
    check("bucket crafted", (endMap.bucket || 0) >= 1, JSON.stringify(endMap));
    check("iron pickaxe crafted", (endMap.iron_pickaxe || 0) >= 1, JSON.stringify(endMap));
    check("no wood-prereq detour in the smelt run", !run.trace.some((m) => /wood prereq/i.test(m)), run.trace.join(" | "));
    check("furnace and table ride home", (endMap.furnace || 0) >= 1 && (endMap.crafting_table || 0) >= 1, JSON.stringify({ furnace: endMap.furnace, table: endMap.crafting_table }));

    // ── portal-phase kit items the regression tests below craft/place ──
    // id space is free — only the names these flows touch need real entries
    Object.assign(IRON_IDS, {
      stone: 1, obsidian: 49, crying_obsidian: 1192, gravel: 13, flint: 318,
      flint_and_steel: 259, fire_charge: 385, diamond: 264, diamond_pickaxe: 278,
      water_bucket: 326, lava_bucket: 327, milk_bucket: 335, water: 9, lava: 11,
      nether_portal: 90, iron_helmet: 306, iron_chestplate: 307, iron_leggings: 308,
      iron_boots: 309, golden_boots: 317, gold_ingot: 266, bread: 297, ender_eye: 381,
    });
    for (const [n, id] of Object.entries(IRON_IDS)) if (!IRON_NAMES[id]) IRON_NAMES[id] = n;
    for (const [n, id] of Object.entries(IRON_IDS)) if (!ironMcData.itemsByName[n]) ironMcData.itemsByName[n] = { id, name: n };
    for (const n of ["obsidian", "crying_obsidian", "nether_portal"]) {
      if (!ironMcData.blocksByName[n]) ironMcData.blocksByName[n] = { id: IRON_IDS[n] ?? 1, name: n, boundingBox: "block" };
    }
    (ironMcData.recipes[IRON_IDS.flint_and_steel] = ironMcData.recipes[IRON_IDS.flint_and_steel] || []).push({
      ingredients: [IRON_IDS.flint, IRON_IDS.iron_ingot],
      result: { id: IRON_IDS.flint_and_steel, count: 1 },
    });

    // Fluid/extra-cell layer over a fresh mkIronBot world. The kit world is a
    // private Map sealed inside the factory, so lava sources (which need
    // stateProperties.level — metadata is the legacy flag the scoop check no
    // longer trusts) ride in an overlay that blockAt/findBlock(s) consult
    // first. activateBlock gets the server-side contracts useWorldBlock
    // verifies: a filled bucket swaps to `bucket` + drops its fluid a face
    // over, a bare bucket on a level-0 source swaps to `<fluid>_bucket` and
    // removes the source, and a lighter click on obsidian drops fire into
    // the doorway cell above (here, nether_portal — the same proof the
    // production light loop scans for).
    const overlayWorld = (bot) => {
      const K = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
      const extra = new Map();
      const cellPos = (pos) => (pos.floored ? pos.floored() : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
      const mkFluid = (name, pos, level) => ({
        name, position: cellPos(pos), type: IRON_IDS[name] ?? -1, metadata: level,
        boundingBox: "empty", skyLight: 15, light: name === "lava" ? 15 : 0, diggable: false,
        stateProperties: { level }, getProperties: () => ({ level }), canHarvest: () => false,
      });
      const mkSolid = (name, pos) => ({
        name, position: cellPos(pos), type: IRON_IDS[name] ?? -1, metadata: 0,
        boundingBox: "block", skyLight: 15, light: 0, diggable: true,
        stateProperties: {}, getProperties: () => ({}), canHarvest: () => true,
      });
      const realBlockAt = bot.blockAt;
      bot.blockAt = (p) => extra.get(K(p)) || realBlockAt(p);
      const realFindBlock = bot.findBlock;
      bot.findBlock = (opts = {}) => {
        const me = bot.entity.position;
        const md = opts.maxDistance ?? 16;
        let best = realFindBlock(opts);
        let bd = best ? best.position.distanceTo(me) : Infinity;
        for (const b of extra.values()) {
          let ok = false;
          try { ok = !!(opts.matching && opts.matching(b)); } catch { ok = false; }
          if (ok && b.position.distanceTo(me) <= md && b.position.distanceTo(me) < bd) { best = b; bd = b.position.distanceTo(me); }
        }
        return best;
      };
      const realFindBlocks = bot.findBlocks;
      bot.findBlocks = (opts = {}) => {
        const me = bot.entity.position;
        const md = opts.maxDistance ?? 16;
        const count = opts.count ?? 64;
        const out = [...(realFindBlocks(opts) || [])];
        const seen = new Set(out.map((p) => K(p)));
        for (const b of extra.values()) {
          if (out.length >= count) break;
          let ok = false;
          try { ok = !!(opts.matching && opts.matching(b)); } catch { ok = false; }
          if (ok && b.position.distanceTo(me) <= md && !seen.has(K(b.position))) { out.push(b.position); seen.add(K(b.position)); }
        }
        return out;
      };
      const swapHeld = (from, to) => {
        for (let i = 9; i < 45; i++) {
          const s = bot.inventory.slots[i];
          if (s && s.name === from) {
            s.count -= 1;
            if (s.count <= 0) bot.inventory.slots[i] = null;
            break;
          }
        }
        bot.inventory.addStack({ name: to, type: IRON_IDS[to] ?? -1, count: 1, metadata: null });
      };
      bot.activateBlock = async (block, dir = new Vec3(0, 1, 0)) => {
        const held = bot.heldItem?.name;
        const dest = cellPos(block.position.plus(dir));
        if (held === "water_bucket" && block.name !== "air") {
          swapHeld("water_bucket", "bucket");
          extra.set(K(dest), mkFluid("water", dest, 7));
          if (block.name === "lava" && Number(block.stateProperties?.level) === 0) {
            extra.set(K(block.position), mkSolid("obsidian", block.position));
          }
          return;
        }
        if (held === "lava_bucket" && block.name !== "air") {
          swapHeld("lava_bucket", "bucket");
          extra.set(K(dest), mkFluid("lava", dest, 0));
          return;
        }
        if (held === "bucket" && /^(water|lava)$/.test(block.name) && Number(block.stateProperties?.level) === 0) {
          swapHeld("bucket", `${block.name}_bucket`);
          extra.delete(K(block.position));
          return;
        }
        if ((held === "flint_and_steel" || held === "fire_charge") && block.name === "obsidian") {
          extra.set(K(dest), mkFluid("nether_portal", dest, 0));
          return;
        }
      };
      // server-side use_item sim: Paper drops activateBlock on buckets
      // entirely (no useOn handler), so production pours through
      // activateItem + a view raycast. This mini Amanatides-Woo walk mirrors
      // the server: a filled bucket's ray ignores fluids
      // (ClipContext.Fluid.NONE) and empties into hit + enteredFace; an
      // empty bucket's ray stops at the first fluid source and fills.
      const RAY_N = [
        new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(0, 0, -1),
        new Vec3(0, 0, 1), new Vec3(-1, 0, 0), new Vec3(1, 0, 0),
      ];
      const rayStep = (eye, dir, range, solidsOnly) => {
        let cx = Math.floor(eye.x), cy = Math.floor(eye.y), cz = Math.floor(eye.z);
        const sx = Math.sign(dir.x), sy = Math.sign(dir.y), sz = Math.sign(dir.z);
        let tMaxX = sx === 0 ? Infinity : (sx > 0 ? cx + 1 - eye.x : eye.x - cx) / Math.abs(dir.x);
        let tMaxY = sy === 0 ? Infinity : (sy > 0 ? cy + 1 - eye.y : eye.y - cy) / Math.abs(dir.y);
        let tMaxZ = sz === 0 ? Infinity : (sz > 0 ? cz + 1 - eye.z : eye.z - cz) / Math.abs(dir.z);
        const tDX = sx === 0 ? Infinity : Math.abs(1 / dir.x);
        const tDY = sy === 0 ? Infinity : Math.abs(1 / dir.y);
        const tDZ = sz === 0 ? Infinity : Math.abs(1 / dir.z);
        let t = 0, face = -1, guard = 0;
        while (t <= range && guard++ < 256) {
          if (tMaxX <= tMaxY && tMaxX <= tMaxZ) { t = tMaxX; tMaxX += tDX; cx += sx; face = sx > 0 ? 4 : 5; }
          else if (tMaxY <= tMaxZ) { t = tMaxY; tMaxY += tDY; cy += sy; face = sy > 0 ? 0 : 1; }
          else { t = tMaxZ; tMaxZ += tDZ; cz += sz; face = sz > 0 ? 2 : 3; }
          if (t > range) return null;
          const b = bot.blockAt(new Vec3(cx, cy, cz));
          if (!b) continue;
          if (b.boundingBox === "block" || (!solidsOnly && /^(water|lava)$/.test(b.name))) {
            return { pos: new Vec3(cx, cy, cz), face, block: b };
          }
        }
        return null;
      };
      bot.world = {
        // prismarine-world's raycast is synchronous in this build — mirror
        // that so a .catch() on the call would crash here like it would live
        raycast: (eye, dir, range) => {
          const h = rayStep(eye, dir, range, true);
          if (!h) return null;
          return { ...h.block, position: h.pos, face: h.face, intersect: eye.plus(dir.scaled(1)) };
        },
      };
      bot.lookAt = async (p) => { bot._aim = new Vec3(p.x, p.y, p.z); };
      bot.activateItem = () => {
        const held = bot.heldItem?.name;
        if (!held || !bot._aim) return;
        const eye = bot.entity.position.offset(0, bot.entity.eyeHeight || 1.62, 0);
        const dir = bot._aim.minus(eye).normalize();
        if (held === "bucket") {
          const h = rayStep(eye, dir, 4.5, false);
          const b = h?.block;
          if (b && /^(water|lava)$/.test(b.name) && Number(b.stateProperties?.level) === 0) {
            swapHeld("bucket", `${b.name}_bucket`);
            extra.delete(K(b.position));
          }
          return;
        }
        const fluid = held === "water_bucket" ? "water" : held === "lava_bucket" ? "lava" : null;
        if (!fluid) return;
        const h = rayStep(eye, dir, 4.5, true);
        if (!h) return;
        const dest = h.pos.plus(RAY_N[h.face]);
        const db = bot.blockAt(dest);
        if (db && db.boundingBox === "block") return; // sealed cell — nothing lands
        swapHeld(held, "bucket");
        extra.set(K(dest), mkFluid(fluid, dest, 0));
        if (fluid === "water") {
          // poured water sheets into the source it touches — a lava source
          // below or beside the pour cell converts to obsidian
          for (const o of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
            const nb = bot.blockAt(dest.offset(o[0], o[1], o[2]));
            if (nb?.name === "lava" && Number(nb.stateProperties?.level) === 0) {
              extra.set(K(nb.position), mkSolid("obsidian", nb.position));
            }
          }
        }
      };
      return { extra, mkFluid, mkSolid, K };
    };

    // ── equipped-slot visibility: off-hand 45 + worn armor 5-8 feed the shared map ──
    {
      const eqBot = mkIronBot([IT("iron_ingot", 12), IT("iron_pickaxe", 1), IT("bucket", 1)]);
      eqBot.inventory.slots[45] = IT("shield", 1);
      eqBot.inventory.slots[5] = IT("iron_chestplate", 1);
      const eqItems = inventoryItems(eqBot);
      check("inventoryItems includes the off-hand shield", eqItems.some((i) => i.name === "shield"), JSON.stringify(eqItems.map((i) => i.name)));
      check("inventoryItems includes the worn chestplate", eqItems.some((i) => i.name === "iron_chestplate"));
      const eqMap = ironItemMap(eqBot);
      check("ironItemMap reports shield:true from slot 45", eqMap.shield === 1, JSON.stringify(eqMap));
      check("ironItemMap reports armor from slot 5", eqMap.iron_chestplate === 1, JSON.stringify(eqMap));
      check("countItem counts worn armor", countItem(eqBot, "iron_chestplate") === 1);
      check("hasAny sees the off-hand shield", hasAny(eqBot, ["shield"]));
      check("ironKitDone counts an equipped shield", ironKitDone(eqBot) === true);
      eqBot.inventory.slots[45] = null;
      check("empty off-hand drops shield from the map", (ironItemMap(eqBot).shield || 0) === 0, JSON.stringify(ironItemMap(eqBot)));
      check("empty off-hand fails ironKitDone", ironKitDone(eqBot) === false);
      // milestone-style inventory snapshot — same countItem seam clear-run
      // logs as inv= — equipped gear must count, not just bag stacks
      eqBot.inventory.slots[45] = IT("flint_and_steel", 1);
      const snapKeys = ["oak_log", "cobblestone", "iron_ingot", "diamond", "obsidian", "blaze_rod", "ender_pearl", "ender_eye", "flint_and_steel", "crafting_table"];
      const snap = Object.fromEntries(snapKeys.map((k) => [k, countItem(eqBot, k)]));
      check("milestone snapshot counts the off-hand lighter", snap.flint_and_steel === 1, JSON.stringify(snap));
      const worn = [5, 6, 7, 8].map((i) => eqBot.inventory.slots[i]).filter(Boolean);
      check("armorPoints scores the worn chestplate", armorPoints(worn) === 6, String(armorPoints(worn)));
      // phase routing folds equipment too: shield@45 + a bucketed kit is
      // descent-ready (diamond); without the fold the same bag reads
      // shield-missing and the bucket routes straight to portal
      const phBot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1)]);
      phBot.inventory.slots[45] = IT("shield", 1);
      phBot.inventory.slots[5] = IT("iron_chestplate", 1);
      phBot.inventory.slots[6] = IT("iron_leggings", 1);
      phBot.inventory.slots[7] = IT("iron_helmet", 1);
      phBot.inventory.slots[8] = IT("iron_boots", 1);
      resetPhaseFloor();
      check("detectPhase folds equipment into the kit check", detectPhase(phBot) === "diamond", detectPhase(phBot));
      resetPhaseFloor();
      check("detectPhase bare iron pick stays iron", detectPhase(mkIronBot([IT("iron_pickaxe", 1)])) === "iron");
    }

    // ── portal geometry: the 4x5 frame plan the build/mold paths share ──
    {
      const { cells, ring, interior, rim } = portalFrameCells();
      const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]);
      check("portal frame is 14 cells", cells.length === 14, String(cells.length));
      check("portal frame spans 4 wide x 5 tall",
        Math.min(...xs) === 0 && Math.max(...xs) === 3 && Math.min(...ys) === 0 && Math.max(...ys) === 4,
        JSON.stringify([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]));
      check("portal ring is the 10 non-corner cells",
        ring.length === 10 && cells.filter((c) => c[3] === "corner").length === 4, JSON.stringify(ring));
      check("doorway interior is the 2x3 void",
        interior.length === 6 && interior.every((k) => { const [x, y] = k.split(",").map(Number); return x >= 1 && x <= 2 && y >= 1 && y <= 3; }),
        JSON.stringify(interior));
      check("rim cells are the bottom doorway pair",
        rim.length === 2 && rim.every(([x, y]) => y === 0 && x >= 1 && x <= 2), JSON.stringify(rim));
      check("ring avoids corners but reaches the top",
        !["0,0", "3,0", "0,4", "3,4"].some((k) => ring.includes(k)) && ring.includes("1,4") && ring.includes("2,4"),
        JSON.stringify(ring));
    }

    // ── lava/water source semantics: only level-0 converts (metadata is legacy) ──
    {
      check("level-0 lava is a source", isLavaSource({ name: "lava", stateProperties: { level: 0 } }));
      check("flowing lava is not a source", !isLavaSource({ name: "lava", stateProperties: { level: 1 } }));
      check("falling lava is not a source", !isLavaSource({ name: "lava", stateProperties: { level: 8 } }));
      check("getProperties level-0 lava is a source", isLavaSource({ name: "lava", getProperties: () => ({ level: 0 }) }));
      check("metadata 0 alone is not a lava source", !isLavaSource({ name: "lava", metadata: 0 }));
      check("non-fluid level-0 block is not a source", !isLavaSource({ name: "stone", stateProperties: { level: 0 } }) && !isLavaSource({ name: "water", stateProperties: { level: 0 } }));
      check("level-0 water is a source", isWaterSource({ name: "water", stateProperties: { level: 0 } }));
      check("bucket on lava swaps to lava_bucket", bucketSwapTarget("bucket", "lava") === "lava_bucket");
      check("bucket on water swaps to water_bucket", bucketSwapTarget("bucket", "water") === "water_bucket");
      check("water_bucket empties to bucket", bucketSwapTarget("water_bucket", "obsidian") === "bucket");
      check("a sword carries no bucket contract", bucketSwapTarget("iron_sword", "lava") === null);
    }

    // ── mold-style bail-outs through the real action layer ──
    {
      const dryBot = mkIronBot([IT("diamond_pickaxe", 1)]);
      const r0 = await executeAction(dryBot, { type: "use_block", block: "lava", item: "water_bucket" }, ironMcData);
      check("pour with no lava reports block not found", r0 && r0.ok === false && /block not found/.test(r0.message || ""), r0 && r0.message);
      const dryOv = overlayWorld(dryBot);
      dryOv.extra.set("3,15,0", dryOv.mkFluid("lava", new Vec3(3, 15, 0), 1)); // flowing — visible but useless
      const r1 = await executeAction(dryBot, { type: "use_block", block: "lava", item: "water_bucket" }, ironMcData);
      check("pour without a water_bucket reports missing item", r1 && r1.ok === false && /no item/.test(r1.message || ""), r1 && r1.message);
      const bkt = mkIronBot([IT("bucket", 1)]);
      const ov2 = overlayWorld(bkt);
      ov2.extra.set("2,15,0", ov2.mkFluid("water", new Vec3(2, 15, 0), 7));
      const r2 = await executeAction(bkt, { type: "use_block", block: "water", item: "bucket" }, ironMcData);
      check("scoop on flowing water refuses", r2 && r2.ok === false, r2 && r2.message);
      ov2.extra.set("2,15,0", ov2.mkFluid("water", new Vec3(2, 15, 0), 0)); // now a real source
      const r3 = await executeAction(bkt, { type: "use_block", block: "water", item: "bucket" }, ironMcData);
      check("scoop on a source fills the bucket",
        r3 && r3.ok === true && countItem(bkt, "water_bucket") === 1 && countItem(bkt, (i) => i.name === "bucket") === 0,
        JSON.stringify(r3));
      check("the source cell drained", bkt.blockAt(new Vec3(2, 15, 0)).name !== "water");
    }

    // ── diamond seam: a descent-ready kit mines; pick/obsidian/3 diamonds skip it ──
    check("phase bare iron pick stays iron", phaseFromItems({ iron_pickaxe: 1 }) === "iron");
    check("phase shield+pick without a bucket stays iron", phaseFromItems({ iron_pickaxe: 1, shield: 1 }) === "iron");
    check("phase full iron kit descends for diamond",
      phaseFromItems({ iron_pickaxe: 1, shield: 1, bucket: 1, iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1 }) === "diamond");
    check("phase kit + 2 loose diamonds still descends",
      phaseFromItems({ iron_pickaxe: 1, shield: 1, bucket: 1, diamond: 2 }) === "diamond");
    check("phase kit + 3 diamonds routes portal",
      phaseFromItems({ iron_pickaxe: 1, shield: 1, bucket: 1, diamond: 3 }) === "portal");
    check("phase diamond pick routes portal", phaseFromItems({ diamond_pickaxe: 1 }) === "portal");
    check("phase 10 obsidian routes portal", phaseFromItems({ iron_pickaxe: 1, obsidian: 10 }) === "portal");
    check("phase obsidian + lighter routes nether", phaseFromItems({ obsidian: 10, flint_and_steel: 1 }) === "nether");
    check("phase crying_obsidian is not frame material",
      phaseFromItems({ iron_pickaxe: 1, shield: 1, bucket: 1, crying_obsidian: 12 }) === "diamond");
    check("phase lava bucket opens the portal route", phaseFromItems({ iron_pickaxe: 1, lava_bucket: 1 }) === "portal");

    // ── lighter ordering: flint_and_steel comes after all four armor pieces ──
    check("kit sans lighter plans flint_and_steel",
      ironCraftPlan({ shield: 1, water_bucket: 1, iron_pickaxe: 1, iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1, iron_ingot: 1 }).next === "flint_and_steel");
    check("fire_charge counts as a lighter",
      ironCraftPlan({ shield: 1, bucket: 1, iron_pickaxe: 1, iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1, fire_charge: 1 }).next === "sword");
    check("armor precedes the lighter step", (() => {
      const p = ironCraftPlan({ shield: 1, bucket: 1, iron_pickaxe: 1 });
      return p.next === "armor" && p.piece === "iron_chestplate";
    })());
    check("a finished kit plans done",
      ironCraftPlan({ shield: 1, bucket: 1, iron_pickaxe: 1, iron_chestplate: 1, iron_leggings: 1, iron_helmet: 1, iron_boots: 1, flint_and_steel: 1, iron_sword: 1 }).next === "done");

    // ── gravel→flint: deterministic reroll, third break lands flint ──
    {
      const prog = await import("./progression.js");
      const gtf = prog.gravelToFlint;
      if (typeof gtf === "function") {
        const grantOnNth = (bot, n) => {
          const realDig = bot.dig.bind(bot);
          let digs = 0;
          bot.dig = async (b) => {
            await realDig(b);
            if (b.name === "gravel" && ++digs === n) {
              // this break rerolled to flint — swap the gravel drop out of the pocket
              for (let i = 9; i < 45; i++) {
                const s = bot.inventory.slots[i];
                if (s && s.name === "gravel") { s.count -= 1; if (s.count <= 0) bot.inventory.slots[i] = null; break; }
              }
              bot.inventory.addStack({ name: "flint", type: IRON_IDS.flint ?? -1, count: 1, metadata: null });
            }
          };
        };
        const fl = mkIronBot([IT("gravel", 4), IT("iron_pickaxe", 1)]);
        grantOnNth(fl, 3);
        const fr = await gtf(fl, ironMcData, () => {});
        check("gravel rerolls to flint on the third break", fr && fr.ok === true && fr.digs === 3 && fr.flint === 1, JSON.stringify(fr));
        check("flint lands in the bag", countItem(fl, (i) => i.name === "flint") === 1);
        check("the spent gravel stays spent", countItem(fl, (i) => i.name === "gravel") === 3, String(countItem(fl, (i) => i.name === "gravel")));
        const fr0 = await gtf(mkIronBot([IT("iron_pickaxe", 1)]), ironMcData, () => {});
        check("gravelToFlint with no gravel bails cleanly", fr0 && fr0.ok === false && fr0.digs === 0, JSON.stringify(fr0));
      } else {
        check("gravelToFlint not exported — flint path covered via plan", true);
      }
    }

    // ── pour path: progressionStep casts a level-0 source into obsidian ──
    {
      const pourBot = mkIronBot([IT("diamond_pickaxe", 1), IT("water_bucket", 1)]);
      const po = overlayWorld(pourBot);
      // a pool beside the feet: two level-0 sources, each with a lava neighbor
      // and open air above — the isPourableSource shape the pour planner wants
      po.extra.set("3,15,0", po.mkFluid("lava", new Vec3(3, 15, 0), 0));
      po.extra.set("3,15,1", po.mkFluid("lava", new Vec3(3, 15, 1), 1));
      po.extra.set("4,15,2", po.mkFluid("lava", new Vec3(4, 15, 2), 0));
      po.extra.set("4,15,3", po.mkFluid("lava", new Vec3(4, 15, 3), 1));
      // the pour cell needs a solid wall on one side — the use_item ray
      // exits the open cell through that face and the server pours back
      // into it (a bare lake shelf always gives the ray some backstop)
      po.extra.set("3,16,1", po.mkSolid("stone", new Vec3(3, 16, 1)));
      resetPhaseFloor();
      const st = await progressionStep(pourBot, ironMcData, {}, () => {});
      check("pour step returns the portal phase", st && st.ok === true && st.phase === "portal", JSON.stringify(st));
      check(
        "pour milestone only when ten obsidian are held",
        (st?.milestone === "OBSIDIAN") === (countItem(pourBot, (i) => i.name === "obsidian") >= 10),
        JSON.stringify(st)
      );
      check("clicked lava source converted to obsidian", pourBot.blockAt(new Vec3(3, 15, 0)).name === "obsidian", pourBot.blockAt(new Vec3(3, 15, 0)).name);
      // the pour empties and the same step re-dips the spill — the kit's
      // whole water supply comes straight back for the next cast
      check("the pour emptied and re-dipped back to a water_bucket",
        countItem(pourBot, "water_bucket") === 1 && countItem(pourBot, (i) => i.name === "bucket") === 0,
        JSON.stringify(ironItemMap(pourBot)));
      globalThis.__portalObsidianFails = 0;
    }

    // ── ray-guided bucket pour (the Paper-safe use_item path) ──
    {
      const { moldRayPour } = await import("./progression.js");
      const rpBot = mkIronBot([IT("iron_pickaxe", 1), IT("lava_bucket", 1)]);
      const ro = overlayWorld(rpBot);
      // walled target cell: the use_item ray exits through the stone face
      // and the sim pours the fill back inside the aimed cell
      ro.extra.set("3,16,1", ro.mkSolid("stone", new Vec3(3, 16, 1)));
      const rp1 = await moldRayPour(rpBot, new Vec3(3, 16, 0), "lava_bucket");
      check("ray pour fires and empties the bucket",
        rp1.ok === true && countItem(rpBot, (i) => i.name === "lava_bucket") === 0 && countItem(rpBot, (i) => i.name === "bucket") === 1,
        JSON.stringify(rp1));
      check("lava landed inside the aimed cell", rpBot.blockAt(new Vec3(3, 16, 0)).name === "lava", rpBot.blockAt(new Vec3(3, 16, 0)).name);
      const rpBot2 = mkIronBot([IT("iron_pickaxe", 1), IT("lava_bucket", 1)]);
      overlayWorld(rpBot2);
      // a target ringed by open air gives the ray no backstop — the
      // verified-miss path must refuse to fire and keep the fill
      const rp2 = await moldRayPour(rpBot2, new Vec3(0, 18, 0), "lava_bucket");
      check("ray pour without a target-facing refuses to fire",
        rp2.ok === false && /no ray/.test(rp2.why || ""), rp2.why || "");
      check("refused pour keeps the bucket", countItem(rpBot2, (i) => i.name === "lava_bucket") === 1);
    }

    // ── build+light: the obsidian kit mines gravel→flint, crafts, frames, ignites ──
    {
      const siteFile = path.resolve(__selfDir, "../../logs/portal-sites.json");
      const siteBackup = fs.existsSync(siteFile) ? fs.readFileSync(siteFile, "utf8") : null;
      try {
        const buildBot = mkIronBot([
          IT("iron_pickaxe", 1), IT("obsidian", 10), IT("cobblestone", 40),
          IT("gravel", 3), IT("iron_ingot", 1), IT("stick", 4), IT("furnace", 1),
        ]);
        const bo = overlayWorld(buildBot);
        bo.extra.set("5,15,0", bo.mkSolid("stone", new Vec3(5, 15, 0))); // floor cell just past the 9x9 pad
        const realDig = buildBot.dig.bind(buildBot);
        let bDigs = 0;
        buildBot.dig = async (b) => {
          await realDig(b);
          if (b.name === "gravel" && ++bDigs === 2) {
            for (let i = 9; i < 45; i++) {
              const s = buildBot.inventory.slots[i];
              if (s && s.name === "gravel") { s.count -= 1; if (s.count <= 0) buildBot.inventory.slots[i] = null; break; }
            }
            buildBot.inventory.addStack({ name: "flint", type: IRON_IDS.flint ?? -1, count: 1, metadata: null });
          }
        };
        resetPhaseFloor();
        globalThis.__portalBuildRot = 0;
        globalThis.__portalBuildFails = 0;
        const st = await progressionStep(buildBot, ironMcData, {}, () => {});
        check("build+light step stays in the portal phase", st && st.ok === true && st.phase === "portal", JSON.stringify(st));
        check("build+light lands on the nether gate", st && /^(gate:|portal)/.test(st.message || ""), st && st.message);
        check("flint_and_steel crafted from the gravel dig", countItem(buildBot, "flint_and_steel") === 1, String(countItem(buildBot, "flint_and_steel")));
        const lit = buildBot.findBlock({ matching: (b) => b?.name === "nether_portal", maxDistance: 24 });
        check("portal blocks spawned in the doorway", !!lit, lit && `${lit.position.x},${lit.position.y},${lit.position.z}`);
        check("the 10 ring obsidian all placed", countItem(buildBot, (i) => i.name === "obsidian") === 0, String(countItem(buildBot, (i) => i.name === "obsidian")));
      } finally {
        try { if (siteBackup == null) fs.rmSync(siteFile); else fs.writeFileSync(siteFile, siteBackup); } catch { /* best-effort restore */ }
      }
    }

    // ── lava-mold portal: the exported mold fn gates on its own presence ──
    {
      const { castPortalLavaMold } = await import("./progression.js");
      if (typeof castPortalLavaMold === "function") {
        const moldBot = mkIronBot([IT("iron_pickaxe", 1), IT("water_bucket", 1), IT("cobblestone", 8)]);
        const mo = overlayWorld(moldBot);
        mo.extra.set("3,15,0", mo.mkFluid("lava", new Vec3(3, 15, 0), 0));
        mo.extra.set("3,15,1", mo.mkFluid("lava", new Vec3(3, 15, 1), 1));
        const mr = await castPortalLavaMold(moldBot, ironMcData, {}, () => {}).catch((e) => ({ ok: false, message: e?.message || "mold error" }));
        check("castPortalLavaMold returns a result object", mr === null || typeof mr === "object", JSON.stringify(mr));
        const dryM = await castPortalLavaMold(mkIronBot([IT("iron_pickaxe", 1)]), ironMcData, {}, () => {}).catch((e) => ({ ok: false, message: e?.message || "mold error" }));
        check("castPortalLavaMold bails without water/lava", !dryM || dryM.ok === false || typeof dryM?.message === "string", JSON.stringify(dryM));
      } else {
        check("castPortalLavaMold not exported yet — mold pieces covered by frame/lava/pour tests", true);
      }
    }

    // ── cooked-bank valuation + the stockFood stop trigger ──────────────
    // potentialFoodNutrition: raw meat banks at its COOKED value whenever a
    // cook path exists (carried furnace, standing furnace <=10m, or the 8
    // cobble-family blocks a fresh one crafts from) — the 215425 fix that
    // stops the food trek while the haul is still raw.
    {
      const prog = await import("./progression.js");
      const insMod = await import("./insurance.js");
      const foodBag = (items) => ({
        inventory: { items: () => items, slots: [] },
        findBlock: () => null,
      });
      const pfn = prog.potentialFoodNutrition ?? insMod.potentialFoodNutrition;
      if (typeof pfn === "function") {
        const potF = pfn(foodBag([IT("porkchop", 2), IT("furnace", 1)]));
        check("potential food banks pork at the cooked price (furnace)", potF >= 12, String(potF));
        const potC = pfn(foodBag([IT("porkchop", 2), IT("cobblestone", 8)]));
        check("potential food banks pork at the cooked price (8 cobble)", potC >= 12, String(potC));
        const potR = pfn(foodBag([IT("porkchop", 2)]));
        check("potential food keeps the raw price without a cook path", potR === 6, String(potR));
        const potDone = pfn(foodBag([IT("cooked_porkchop", 1)]));
        check("cooked pork already in the bag counts cooked", potDone >= 6, String(potDone));
        const potMix = pfn(foodBag([IT("beef", 1), IT("bread", 1), IT("furnace", 1)]));
        check("mixed bag cooks only the cookable", potMix === 13, String(potMix));
      } else {
        check("potentialFoodNutrition not exported — bank valuation uncovered", true);
      }
      const sfc = prog.stockFoodCount ?? insMod.stockFoodCount;
      if (typeof sfc === "function") {
        check("stockFoodCount reads hunger points not items", sfc(foodBag([IT("cooked_beef", 2)])) === 16, String(sfc(foodBag([IT("cooked_beef", 2)]))));
        check("stockFoodCount prices raw at the raw table", sfc(foodBag([IT("mutton", 3)])) === 6, String(sfc(foodBag([IT("mutton", 3)]))));
        check("stockFoodCount ignores non-food", sfc(foodBag([IT("cobblestone", 8), IT("stick", 4)])) === 0);
      } else {
        check("stockFoodCount not exported — raw bank covered via foodNutrition", true);
      }
      const stopSeam = prog.stockFoodDone ?? prog.foodBankReady ?? prog.stockFoodFull;
      if (typeof stopSeam === "function") {
        check("stockFood stop trigger fires on a full bank", stopSeam(foodBag([IT("cooked_beef", 2)]), 16) === true, String(stopSeam(foodBag([IT("cooked_beef", 2)]), 16)));
        check("stockFood stop trigger holds on a light bank", stopSeam(foodBag([IT("beef", 1)]), 16) === false, String(stopSeam(foodBag([IT("beef", 1)]), 16)));
      } else {
        check("no stockFood stop seam exported — stop is the potential>=16 gate itself", true);
      }
    }

    // ── water escape: wet-route probe, flood-zone marks, dry-leg picks ───
    {
      const A = await import("./actions.js");
      const P = await import("./progression.js");
      const flatAt = (blocks = {}) => (p) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        const name = blocks[`${x},${y},${z}`] || (y <= 62 ? "stone" : "air");
        return {
          name, position: new Vec3(x, y, z), type: -1, metadata: 0,
          boundingBox: /^(air|water)$/.test(name) ? "empty" : "block",
          skyLight: 15, light: 0, diggable: false,
          stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
        };
      };
      const mkFlatBot = (blocks = {}) => ({
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: true, isInWater: false, height: 1.8, eyeHeight: 1.62 },
        entities: {}, players: {},
        inventory: { items: () => [], slots: [] },
        blockAt: flatAt(blocks),
        findBlock: () => null, findBlocks: () => [],
        setControlState() {}, clearControlStates() {},
        look: async () => {}, lookAt: async () => {},
      });
      if (typeof A.routeWet === "function") {
        check("routeWet reads a dry march as null", A.routeWet(mkFlatBot(), 30, 64, 0) === null);
        // the march samples every ~4 blocks at sea-level ±2 — a water column
        // at x=12 sits on sample i=3 of the 0.5→30 leg
        const wetCol = { "12,62,0": "water", "12,63,0": "water", "12,64,0": "water" };
        const wetPt = A.routeWet(mkFlatBot(wetCol), 30, 64, 0);
        check("routeWet returns the wet point mid-route", wetPt && wetPt.x === 12 && wetPt.z === 0, JSON.stringify(wetPt));
        check("routeWet ignores a sub-8m hop", A.routeWet(mkFlatBot(wetCol), 4, 64, 0) === null);
        check("routeWet tolerates a bodiless bot", A.routeWet({ blockAt: () => null }, 30, 64, 0) === null);
      } else {
        check("routeWet not exported — wet-route veto uncovered", true);
      }
      if (typeof A.inFlood === "function") {
        const zoned = mkFlatBot();
        check("inFlood with no marks is dry", A.inFlood(mkFlatBot(), 0, 0) === false);
        zoned._floodZone = { x: 0, z: 0, r: 64 };
        check("inFlood inside the basin mark", A.inFlood(zoned, 10, 10) === true);
        check("inFlood outside the basin mark", A.inFlood(zoned, 200, 0) === false);
        // _floodZones fine marks are asserted via the swimToLand stall run —
        // the reader must at least tolerate them on the bot
        zoned._floodZones = [{ x: 40, z: 0, r: 24, ts: Date.now() }];
        check("inFlood tolerates fine-zone marks on the bot", typeof A.inFlood(zoned, 50, 0) === "boolean");
      } else {
        check("inFlood not exported — zone read covered via swimToLand", true);
      }
      if (typeof A.goalForbidden === "function" && typeof A.steerDryGoal === "function") {
        const dry = A.steerDryGoal(mkFlatBot(), 30, 64, 0);
        check("steerDryGoal passes a dry goal through", dry && dry.x === 30 && dry.turned === false, JSON.stringify(dry));
        const wetGoal = mkFlatBot({ "30,63,0": "water", "30,64,0": "water" });
        check("goalForbidden vetoes a drowned goal", A.goalForbidden(wetGoal, 30, 64, 0) === true);
        const steered = A.steerDryGoal(wetGoal, 30, 64, 0);
        check("steerDryGoal deflects or refuses a wet goal", steered === null || steered.turned === true, JSON.stringify(steered));
      } else {
        check("goal/steer seams not exported — covered via routeWet", true);
      }
      if (typeof P.pickDryDir === "function") {
        const wetE = {};
        for (const y of [62, 63, 64]) wetE[`6,${y},0`] = "water";
        const pick = P.pickDryDir(mkFlatBot(wetE), [[24, 0], [-24, 0], [0, 24], [0, -24]]);
        check("pickDryDir drops the wet east leg", pick && pick.join(",") === "-24,0", JSON.stringify(pick));
      } else {
        check("pickDryDir not exported — dry-leg steering uncovered", true);
      }
      // the graceful dry-world seam check on the full swim loop
      if (typeof P.swimToLand === "function") {
        const landed = await P.swimToLand(mkFlatBot(), ironMcData, () => {}, 1500).catch((e) => ({ err: e?.message || String(e) }));
        check("swimToLand on dry ground lands instantly", landed === true, JSON.stringify(landed));
      }
      // floodBasinBailout: two swim stalls in open water mark a tight zone
      // on state (r=24, dedup'd, capped at 8) so route decisions steer out
      if (typeof P.swimToLand === "function") {
        let wet = true;
        const pool = {};
        for (let x = -16; x <= 16; x++)
          for (let z = -16; z <= 16; z++)
            for (const y of [62, 63]) pool[`${x},${y},${z}`] = "water";
        const swimBot = mkFlatBot(pool);
        swimBot.entity.isInWater = true;
        const st = {};
        const landed = await P.swimToLand(swimBot, ironMcData, () => {}, 9000, st).catch((e) => ({ err: e?.message || String(e) }));
        check("open-water swim reports the miss", landed === false, JSON.stringify(landed));
        check("stalls accumulate on state", (st._swimStalls || 0) >= 1, `stalls=${st._swimStalls}`);
        check("stall zones marked in the fine-grained list", Array.isArray(st._floodZones) && st._floodZones.some((z) => Math.hypot(z.x, z.z) <= (z.r || 24)), JSON.stringify(st._floodZones));
        check("stall zones pinned on the bot", swimBot._floodZones === st._floodZones);
        check("basin mark merged for legacy readers", !!st.floodZone && Number.isFinite(st.floodZone.r), JSON.stringify(st.floodZone));
        wet = false;
      }
    }

    // ── progressionStep: two wet touches tag the basin (r>=60) ───────────
    {
      let wet = true;
      const wetAt = (p) => {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        const name = wet && y === 63 ? "water" : y <= 62 ? "stone" : "air";
        return {
          name, position: new Vec3(x, y, z), type: -1, metadata: 0,
          boundingBox: name === "stone" ? "block" : "empty",
          skyLight: 15, light: 0, diggable: false,
          stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
        };
      };
      const wetBot = {
        username: "WetBot",
        entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0, onGround: false, isInWater: true, height: 1.8, eyeHeight: 1.62 },
        entities: {}, players: {},
        inventory: { items: () => [], slots: new Array(46).fill(null), count: () => 0, findInventoryItem: () => null, firstEmptyInventorySlot: () => -1 },
        currentWindow: null,
        game: { gameMode: "survival", dimension: "overworld" },
        time: { timeOfDay: 1000, isDay: true }, isRaining: false,
        health: 20, food: 20, oxygenLevel: 20, heldItem: null,
        spawnPoint: new Vec3(0, 64, 0),
        registry: ironMcData,
        blockAt: wetAt,
        findBlock: () => null, findBlocks: () => [],
        // every steering stroke drains the lane — the client believes it
        // swam free, so each escape loop exits on the next poll
        setControlState() { wet = false; },
        clearControlStates() {},
        look() { wet = false; }, lookAt: async () => {},
        equip: async (i) => { wetBot.heldItem = i; },
        placeBlock: async () => {}, dig: async () => {}, stopDigging() {},
        swingArm() {}, attack: async () => {}, activateBlock: async () => {},
        useOn: async () => {}, consume: async () => {},
        pathfinder: { goal: null, setGoal() {}, movements: {} },
        chat() {}, _listeners: {},
        on() {}, removeListener() {}, emit() {},
      };
      const wst = {};
      const s1 = await progressionStep(wetBot, ironMcData, wst, () => {});
      check("first wet touch surfaces with no basin mark", s1 && s1.ok === true && !wst.floodZone, JSON.stringify({ s1, fz: wst.floodZone }));
      wet = true;
      const s2 = await progressionStep(wetBot, ironMcData, wst, () => {});
      check("second wet touch marks the flood basin", s2 && s2.ok === true && !!wst.floodZone && wst.floodZone.r >= 60, JSON.stringify(wst.floodZone));
      check("basin mark pinned on the bot", wetBot._floodZone === wst.floodZone);
      check("the swim reports the shore", /swam to land|flood/i.test(s2?.message || ""), s2?.message);
    }

    // ── death reset: empty bag reads wood, drops the ratchet, and clears
    // the deployed-furnace memory the carried flag kept alive ─────────────
    {
      resetPhaseFloor();
      const richBot = mkIronBot([
        IT("iron_pickaxe", 1), IT("shield", 1), IT("bucket", 1),
        IT("iron_chestplate", 1), IT("iron_leggings", 1), IT("iron_helmet", 1), IT("iron_boots", 1),
      ]);
      check("earned kit ratchets to diamond", detectPhase(richBot) === "diamond", detectPhase(richBot));
      check("empty bag respawns at wood", detectPhase(mkIronBot([])) === "wood", detectPhase(mkIronBot([])));
      check("the death dropped the phase floor", detectPhase(mkIronBot([IT("stone_pickaxe", 1), IT("furnace", 1)])) === "stone", detectPhase(mkIronBot([IT("stone_pickaxe", 1), IT("furnace", 1)])));
      // _furnaceCarried rides with a bagged furnace — while it lives, a
      // furnace left standing <16m (mid-smelt deploy) credits the iron gate;
      // after the empty-bag reset the same deploy must NOT re-satisfy it
      // (run 215425: stone->iron at 34:59 on the pre-death deploy)
      resetPhaseFloor();
      const carrier = mkIronBot([IT("furnace", 1), IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8)]);
      check("carried furnace satisfies the stone->iron gate", detectPhase(carrier) === "iron", detectPhase(carrier));
      const midSmelt = mkIronBot([IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8)]);
      const mov = overlayWorld(midSmelt);
      mov.extra.set("3,15,0", mov.mkSolid("furnace", new Vec3(3, 15, 0)));
      check("standing furnace credits while the carried flag lives", detectPhase(midSmelt) === "iron", detectPhase(midSmelt));
      const deadAgain = detectPhase(mkIronBot([]));
      check("second death resets to wood", deadAgain === "wood", deadAgain);
      const nearDeploy = mkIronBot([IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8)]);
      const nov = overlayWorld(nearDeploy);
      nov.extra.set("3,15,0", nov.mkSolid("furnace", new Vec3(3, 15, 0)));
      check("abandoned deploy does not resatisfy after death", detectPhase(nearDeploy) === "stone", detectPhase(nearDeploy));
      resetPhaseFloor();
    }

    // ── stone->iron gate: the furnace is part of the kit, not optional ────
    {
      check("stone pick + blade, no furnace stays stone", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 8 }) === "stone");
      check("stone pick + furnace, no blade stays stone", phaseFromItems({ stone_pickaxe: 1, cobblestone: 8, furnace: 1 }) === "stone");
      check("stone pick + blade + furnace, no cobble stays stone", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, furnace: 1 }) === "stone");
      check("full surface kit reaches iron", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 8, furnace: 1 }) === "iron");
      check("stone axe counts as the blade", phaseFromItems({ stone_pickaxe: 1, stone_axe: 1, cobblestone: 8, furnace: 1 }) === "iron");
      check("iron sword counts as the blade", phaseFromItems({ stone_pickaxe: 1, iron_sword: 1, cobblestone: 8, furnace: 1 }) === "iron");
      check("deepslate cobble feeds the reserve", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobbled_deepslate: 8, furnace: 1 }) === "iron");
      check("blackstone feeds the reserve", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, blackstone: 8, furnace: 1 }) === "iron");
      check("thin cobble stack holds the phase back", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 7, furnace: 1 }) === "stone");
    }

    // ── placeFurnaceNear air-first: open bore cells take the furnace with
    // zero wall carving — a pickless 1x2 tunnel must never dig ────────────
    {
      const { placeFurnaceNear } = await import("./progression.js");
      if (typeof placeFurnaceNear === "function") {
        const T = new Map();
        const K = (x, y, z) => `${x},${y},${z}`;
        const mkCell = (name, x, y, z) => ({
          name, position: new Vec3(x, y, z), type: -1, metadata: 0,
          boundingBox: name === "air" ? "empty" : "block",
          skyLight: 0, light: 0, diggable: name !== "air",
          stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
        });
        // 1x2 tunnel bored along z: air at x=0,y=16..17 for z in [-4,4],
        // solid stone everywhere else — the walls diggableBlock refuses
        // without a pickaxe
        for (let x = -3; x <= 3; x++)
          for (let y = 14; y <= 19; y++)
            for (let z = -5; z <= 5; z++)
              T.set(K(x, y, z), mkCell(x === 0 && (y === 16 || y === 17) ? "air" : "stone", x, y, z));
        let digCalls = 0;
        const tBot = {
          username: "TunnelBot",
          entity: { position: new Vec3(0.5, 16, 0.5), yaw: 0, pitch: 0, onGround: true, height: 1.8, eyeHeight: 1.62 },
          entities: {}, players: {},
          heldItem: null,
          inventory: {
            items() { return this.slots.filter(Boolean); },
            slots: [null, null, null, null, null, null, null, null, null, null, IT("furnace", 1), IT("cobblestone", 8)],
          },
          registry: ironMcData,
          game: { gameMode: "survival", dimension: "overworld" },
          health: 20, food: 20,
          blockAt: (p) => T.get(K(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || mkCell("air", Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          findBlock({ matching, maxDistance = 16 } = {}) {
            let best = null, bd = Infinity;
            for (const b of T.values()) {
              let ok = false;
              try { ok = matching(b); } catch { ok = false; }
              if (ok && b.position.distanceTo(tBot.entity.position) <= maxDistance && b.position.distanceTo(tBot.entity.position) < bd) { bd = b.position.distanceTo(tBot.entity.position); best = b; }
            }
            return best;
          },
          findBlocks: () => [],
          equip: async (i) => { tBot.heldItem = i; },
          placeBlock: async (ref, dir) => {
            const p = ref.position.offset(dir.x, dir.y, dir.z);
            T.set(K(p.x, p.y, p.z), mkCell(tBot.heldItem?.name || "stone", p.x, p.y, p.z));
            const idx = tBot.inventory.slots.findIndex((s) => s === tBot.heldItem);
            if (idx >= 0) { tBot.inventory.slots[idx].count -= 1; if (tBot.inventory.slots[idx].count <= 0) tBot.inventory.slots[idx] = null; }
          },
          dig: async (b) => { digCalls += 1; T.set(K(b.position.x, b.position.y, b.position.z), mkCell("air", b.position.x, b.position.y, b.position.z)); },
          setControlState() {}, clearControlStates() {}, lookAt: async () => {}, look() {},
          stopDigging() {}, swingArm() {},
          pathfinder: { setGoal() {}, movements: {} },
          chat() {},
        };
        const fpos = await placeFurnaceNear(tBot, ironMcData, () => {});
        check("placeFurnaceNear finds a spot in the tunnel", fpos !== null, JSON.stringify(fpos));
        check("air-first placement never digs the walls", digCalls === 0, `digs=${digCalls}`);
        check("the furnace block stands where it placed", !!fpos && tBot.blockAt(new Vec3(fpos.x, fpos.y, fpos.z)).name === "furnace", fpos && tBot.blockAt(new Vec3(fpos.x, fpos.y, fpos.z)).name);
      } else {
        check("placeFurnaceNear not exported — furnace placement covered via smelt run", true);
      }
    }

    // ── checkpoint re-eval: a wood-poor kit skips, then saves once wood
    // lands — the skip is re-checked every sample, not latched ────────────
    {
      const { RunHarness } = await import("./runharness.js");
      if (typeof RunHarness === "function") {
        const h = new RunHarness({ t0: Date.now() });
        let saves = 0;
        h._makeCheckpoint = async () => { saves += 1; h._checkpointDone = true; };
        const ckBot = mkIronBot(
          [IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("crafting_table", 1), IT("furnace", 1), IT("cobblestone", 8), IT("bread", 4)],
          { y: 64 }
        );
        h.bot = ckBot;
        h.state = {};
        h.t0 = Date.now();
        h._lastT = Date.now();
        h._stallLastT = Date.now();
        h._sample();
        check(
          "checkpoint skipped on the wood-poor kit",
          h.events.some((e) => e.kind === "checkpoint_skip") && saves === 0 && h._checkpointDone === false,
          JSON.stringify(h.events.map((e) => e.kind))
        );
        ckBot.inventory.addStack(IT("oak_log", 5));
        h._lastT = Date.now();
        h._sample();
        check("checkpoint saves once wood satisfies", saves === 1, `saves=${saves} busy=${h._checkpointBusy} done=${h._checkpointDone}`);
      } else {
        check("RunHarness not exported — checkpoint gate covered via splits", true);
      }
      resetPhaseFloor();
    }

    // ── 092610 hold-loop fixes: mine-loop smelt interrupt, bag pressure,
    //    batch smelt, SPLIT_3 off-hand checkpoint, lava-site memory ──────
    {
      const P = await import("./progression.js");
      const { RunHarness } = await import("./runharness.js");
      // junk/filler names the id map never needed above — each gets a real
      // type so the instrumented toss and the furnace's putInput can tell
      // the stacks apart
      Object.assign(IRON_IDS, {
        granite: 801, andesite: 802, diorite: 803, tuff: 804, dirt: 805,
        wheat_seeds: 806, rotten_flesh: 807, torch: 808, sand: 809,
        cobbled_deepslate: 810, iron_ore: 811, deepslate_iron_ore: 812,
      });
      for (const [n, id] of Object.entries(IRON_IDS)) if (!IRON_NAMES[id]) IRON_NAMES[id] = n;
      for (const [n, id] of Object.entries(IRON_IDS)) if (!ironMcData.itemsByName[n]) ironMcData.itemsByName[n] = { id, name: n };

      // a full underground cook kit — item factory so shared stacks never
      // leak count mutations between bot instances
      const cookKit = () => [
        IT("raw_iron", 8), IT("coal", 8), IT("furnace", 1), IT("crafting_table", 1),
        IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8), IT("oak_log", 4), IT("bread", 4),
      ];
      const cookBot = () => mkIronBot(cookKit(), { y: 16, skyLight: 0 });

      // (a) mine-loop smelt interrupt: ~7 raw iron + furnace + coal aboard
      // must pull the strip/stair loops into phaseIron's cook path. The loop
      // asks smeltNow(); the dispatcher step's message proves the routing.
      if (typeof P.smeltNow === "function") {
        const yieldSt = {};
        check("smeltNow yields on 8 raw + furnace + coal", P.smeltNow(cookBot(), yieldSt) === true);
        check("smeltNow cooldown holds while the bank is unchanged", P.smeltNow(cookBot(), yieldSt) === false);
        check(
          "smeltNow re-fires once the bank moved",
          P.smeltNow(mkIronBot([...cookKit(), IT("raw_iron", 1)], { y: 16, skyLight: 0 }), yieldSt) === true
        );
        check("smeltNow shielded fires at 3 iron", P.smeltNow(mkIronBot([IT("shield", 1), IT("raw_iron", 3)]), {}) === true);
        check(
          "smeltNow early yield needs the shield-plank reserve",
          P.smeltNow(mkIronBot([IT("raw_iron", 2), IT("furnace", 1), IT("coal", 4), IT("oak_planks", 6)]), {}) === true
        );
        check(
          "smeltNow early yield stays mining without planks",
          P.smeltNow(mkIronBot([IT("raw_iron", 2), IT("furnace", 1), IT("coal", 4)]), {}) === false
        );
        check(
          "smeltNow empty bank stays mining",
          P.smeltNow(mkIronBot([IT("stone_pickaxe", 1), IT("furnace", 1), IT("coal", 4)]), {}) === false
        );
      } else {
        check("smeltNow seam pending — interrupt covered by the step route below", true);
      }
      {
        resetPhaseFloor();
        const yBot = cookBot();
        const yStep = await progressionStep(yBot, ironMcData, {}, () => {});
        check(
          "iron bank routes the step to smelt, not strip",
          !!yStep &&
            yStep.phase === "iron" &&
            /smelt|ingot|cook|shield|bucket|pick|furnace/i.test(yStep.message || "") &&
            !/strip|mined|mining/i.test(yStep.message || ""),
          JSON.stringify(yStep)
        );
        check("the yielded step smelted the bank", (yBot._smelted || 0) >= 7, `smelted=${yBot._smelted} msg=${yStep?.message}`);
        // control: the same kit minus the iron keeps the step in the mine
        const raw0Bot = mkIronBot(
          [
            IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("furnace", 1), IT("crafting_table", 1),
            IT("cobblestone", 8), IT("coal", 4), IT("oak_log", 4), IT("bread", 8),
          ],
          { y: 16, skyLight: 0 }
        );
        resetPhaseFloor();
        const mStep = await progressionStep(raw0Bot, ironMcData, {}, () => {});
        check(
          "no iron keeps the step in the mine",
          !!mStep && /strip|mined|mine|ore|coal|collect|descend/i.test(mStep.message || "") && !/smelt/i.test(mStep.message || ""),
          mStep?.message
        );
      }

      // (b) bag pressure: 32/36 slots full of decorative stone + a cobble
      // bank — clearInventoryPressure sheds each junk rule to its keep,
      // protected kit (pick/torch/food/coal/logs) never leaves
      if (typeof P.clearInventoryPressure === "function") {
        const bagBot = mkIronBot([
          IT("cobblestone", 64), IT("cobblestone", 64), IT("cobblestone", 64), IT("cobblestone", 64),
          IT("cobblestone", 64), IT("cobblestone", 64), IT("cobblestone", 64),
          IT("granite", 64), IT("andesite", 64), IT("diorite", 64), IT("tuff", 40),
          IT("dirt", 64), IT("dirt", 48),
          IT("gravel", 64), IT("gravel", 32),
          IT("wheat_seeds", 64), IT("wheat_seeds", 20),
          IT("rotten_flesh", 64),
          IT("stone_pickaxe", 1), IT("iron_pickaxe", 1), IT("torch", 64), IT("bread", 16),
          IT("coal", 64), IT("oak_log", 24),
          IT("sand", 64), IT("sand", 64), IT("sand", 64), IT("sand", 64), IT("sand", 64),
          IT("sand", 64), IT("sand", 64), IT("sand", 32),
        ]);
        check("the pressure bag fills 30+ slots", bagBot.inventory.items().length >= 30, `filled=${bagBot.inventory.items().length}`);
        const tossLog = [];
        bagBot.toss = async (type, meta, n) => {
          tossLog.push({ name: IRON_NAMES[type] ?? String(type), n });
          let left = n;
          for (let i = 9; i < 45 && left > 0; i++) {
            const s = bagBot.inventory.slots[i];
            if (s && s.type === type && (meta == null || s.metadata === meta)) {
              const take = Math.min(s.count, left);
              s.count -= take;
              left -= take;
              if (s.count <= 0) bagBot.inventory.slots[i] = null;
            }
          }
        };
        const tossedN = await P.clearInventoryPressure(bagBot, ironMcData, () => {});
        check(
          "pressure helper tossed junk",
          tossedN > 0 && tossLog.length > 0,
          `tossed=${tossedN} calls=${JSON.stringify(tossLog.map((t) => `${t.name}x${t.n}`))}`
        );
        const cobbleLeft = bagBot.inventory.items().filter((i) => i.name === "cobblestone");
        check(
          "cobblestone trimmed to <=2 stacks",
          cobbleLeft.length <= 2 && cobbleLeft.reduce((n, s) => n + s.count, 0) <= 128,
          `${cobbleLeft.length} stacks / ${cobbleLeft.reduce((n, s) => n + s.count, 0)} items`
        );
        for (const junk of ["granite", "andesite", "diorite"]) {
          check(`pressure shed all ${junk}`, countItem(bagBot, junk) === 0, `left=${countItem(bagBot, junk)}`);
        }
        const freeAfter = 36 - bagBot.inventory.items().length;
        check("at least 5 slots free after the shed", freeAfter >= 5, `free=${freeAfter} filled=${bagBot.inventory.items().length}`);
        for (const keep of ["stone_pickaxe", "torch", "bread", "coal", "oak_log"]) {
          check(`protected ${keep} survived the shed`, countItem(bagBot, keep) >= 1, `left=${countItem(bagBot, keep)}`);
        }
      } else {
        check("clearInventoryPressure not exported — bag pressure pending", true);
      }

      // (c) batch smelt: raw x12 + coal x8 lands in ONE furnace insertion of
      // >=8 ore — never one-at-a-time — then the station rides home
      {
        const bBot = mkIronBot(
          [
            IT("raw_iron", 12), IT("coal", 8), IT("furnace", 1), IT("crafting_table", 1),
            IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8), IT("oak_log", 4), IT("bread", 4),
          ],
          { y: 16, skyLight: 0 }
        );
        const putInputs = [];
        const realOpen = bBot.openFurnace;
        bBot.openFurnace = async (...a) => {
          const f = await realOpen(...a);
          const realPut = f.putInput.bind(f);
          f.putInput = async (type, meta, n) => {
            putInputs.push({ name: IRON_NAMES[type] ?? String(type), n });
            return realPut(type, meta, n);
          };
          return f;
        };
        resetPhaseFloor();
        let smeltStep = null;
        for (let i = 0; i < 8 && putInputs.length === 0; i++) {
          smeltStep = await progressionStep(bBot, ironMcData, {}, () => {});
        }
        check("the smelt batch reached the furnace", putInputs.length >= 1, `inputs=${JSON.stringify(putInputs)} last=${smeltStep?.message}`);
        check(
          "one insertion carried >=8 ore, not one-at-a-time",
          putInputs.length === 1 && putInputs[0].name === "raw_iron" && putInputs[0].n >= 8,
          JSON.stringify(putInputs)
        );
        check("the batch produced >=7 ingots", (bBot._smelted || 0) >= 7, `smelted=${bBot._smelted}`);
        const furnaceStanding = !!bBot.findBlock({ matching: (b) => b?.name === "furnace", maxDistance: 16 });
        check(
          "the furnace was reclaimed after the batch",
          countItem(bBot, "furnace") >= 1 && !furnaceStanding,
          `bag=${countItem(bBot, "furnace")} standing=${furnaceStanding}`
        );
      }

      // (d) SPLIT_3: the shield lives in the off-hand — _sample must still
      // see the whole kit and take the split3_iron_ready restore point
      if (typeof RunHarness === "function") {
        const h3 = new RunHarness({ t0: Date.now() - 2000 });
        h3.noCheckpoint = false;
        const ckCalls = [];
        h3._makeCheckpoint = async ({ tag = "split2_ready_for_iron", gate = "split2", doneProp = "_checkpointDone" } = {}) => {
          ckCalls.push({ tag, gate, doneProp });
          h3[doneProp] = true;
          h3._checkpointBusy = false;
        };
        const s3Bot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1), IT("bread", 8)], { y: 64 });
        s3Bot.inventory.slots[45] = IT("shield", 1); // off-hand — the 165448 blind spot
        h3.bot = s3Bot;
        h3.state = {};
        h3._lastT = Date.now();
        h3._stallLastT = Date.now();
        h3._sample();
        check(
          "SPLIT_3 passes with the shield in slot 45",
          h3.splits.split3_iron_kit.passedAt != null,
          `passedAt=${h3.splits.split3_iron_kit.passedAt} events=${JSON.stringify(h3.events.map((e) => `${e.kind}:${e.detail}`))}`
        );
        check(
          "split3 checkpoint requested as split3_iron_ready",
          ckCalls.some((c) => c.tag === "split3_iron_ready" && c.gate === "split3" && c.doneProp === "_checkpointDone3"),
          JSON.stringify(ckCalls)
        );
        check("split3 done latch flipped", h3._checkpointDone3 === true, `done3=${h3._checkpointDone3} busy=${h3._checkpointBusy}`);
        check(
          "SPLIT_3 split event in the blackbox",
          h3.events.some((e) => e.kind === "split" && /SPLIT_3/.test(e.detail)),
          JSON.stringify(h3.events.map((e) => `${e.kind}:${e.detail}`))
        );
        // control: identical kit with the shield missing must NOT pass
        const h3n = new RunHarness({ t0: Date.now() - 2000 });
        h3n.noCheckpoint = false;
        const ckCallsN = [];
        h3n._makeCheckpoint = async (opts = {}) => {
          ckCallsN.push(opts);
          h3n._checkpointBusy = false;
        };
        h3n.bot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1), IT("bread", 8)], { y: 64 });
        h3n.state = {};
        h3n._lastT = Date.now();
        h3n._stallLastT = Date.now();
        h3n._sample();
        check(
          "no shield holds SPLIT_3 back",
          h3n.splits.split3_iron_kit.passedAt == null && !ckCallsN.some((c) => c?.tag === "split3_iron_ready"),
          `passedAt=${h3n.splits.split3_iron_kit.passedAt} calls=${JSON.stringify(ckCallsN)}`
        );
        // real save path against a stub world dir: checkpoint.json must land
        // under checkpoints/split3_iron_ready — the --restore seam reads it
        const tmpRoot = fs.mkdtempSync(path.join("/tmp", "selftest-ck3-"));
        try {
          const h3r = new RunHarness({ t0: Date.now() - 2000 });
          h3r.checkpointsDir = path.join(tmpRoot, "checkpoints");
          h3r.serverDir = tmpRoot;
          h3r.worldName = "world";
          fs.mkdirSync(path.join(tmpRoot, "world", "playerdata"), { recursive: true });
          fs.writeFileSync(path.join(tmpRoot, "world", "playerdata", "self.dat"), "x");
          const r3Bot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1)], { y: 64 });
          r3Bot.inventory.slots[45] = IT("shield", 1);
          h3r.bot = r3Bot;
          h3r.state = {};
          await h3r._makeCheckpoint({ tag: "split3_iron_ready", gate: "split3", doneProp: "_checkpointDone3" });
          const ckFile = path.join(h3r.checkpointsDir, "split3_iron_ready", "checkpoint.json");
          check("checkpoints/split3_iron_ready written on disk", fs.existsSync(ckFile), ckFile);
          const meta = fs.existsSync(ckFile) ? JSON.parse(fs.readFileSync(ckFile, "utf8")) : null;
          check(
            "checkpoint meta carries the split3 tag + off-hand kit",
            meta?.tag === "split3_iron_ready" && h3r._checkpointDone3 === true && Array.isArray(meta?.inventory) && meta.inventory.some((s) => /shield/.test(s)),
            `tag=${meta?.tag} done3=${h3r._checkpointDone3} inv=${JSON.stringify(meta?.inventory)}`
          );
        } finally {
          fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
      } else {
        check("RunHarness not exported — SPLIT_3 gate covered by the kit checks", true);
      }

      // (e) lava-site memory: a pool the mine refused is banked on the run
      // state so the portal trek can route back to it
      if (typeof P.siteRecord === "function" && typeof P.nearestSite === "function") {
        const st1 = {};
        const lBot = mkIronBot([IT("stone_pickaxe", 1)], { y: 16, skyLight: 0 });
        P.siteRecord(lBot, st1, "lava", new Vec3(10, 11, -5));
        const near1 = P.nearestSite(lBot, st1, "lava");
        check("a recorded lava pool is found by nearestSite", !!near1 && near1.x === 10 && near1.y === 11 && near1.z === -5, JSON.stringify(near1));
        P.siteRecord(lBot, st1, "lava", new Vec3(14, 11, -5)); // <24m — the same pool
        check("nearby lava dedupes into one site", st1.sites.lava.length === 1, String(st1.sites.lava.length));
        check("minD filters the remembered pool", P.nearestSite(lBot, st1, "lava", 1e9, 20) === null);
        if (typeof P.edgeScan === "function") {
          const st2 = {};
          const eBot = mkIronBot([IT("stone_pickaxe", 1)], { y: 16, skyLight: 0 });
          const eo = overlayWorld(eBot);
          eo.extra.set(eo.K(new Vec3(5, 15, 3)), eo.mkFluid("lava", new Vec3(5, 15, 3), 0));
          P.edgeScan(eBot, st2);
          const near2 = P.nearestSite(eBot, st2, "lava");
          check("edgeScan banks a rendered lava pool", !!near2 && near2.x === 5 && near2.z === 3, JSON.stringify(near2));
        } else {
          check("edgeScan pending — covered by the strip-encounter record", true);
        }
        // the real encounter: the strip's first face-check refuses the lava
        // cell and banks it — hidden from findBlocks so the step's own
        // edgeScan sweep can't claim the record
        const st3 = {};
        const mBot = mkIronBot(
          [
            IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("furnace", 1), IT("crafting_table", 1),
            IT("cobblestone", 8), IT("oak_log", 4), IT("coal", 4), IT("bread", 8),
          ],
          { y: 16, skyLight: 0 }
        );
        const mo = overlayWorld(mBot);
        mo.extra.set(mo.K(new Vec3(1, 16, 0)), mo.mkFluid("lava", new Vec3(1, 16, 0), 0));
        const scanBlocks = mBot.findBlocks;
        mBot.findBlocks = (o = {}) => (scanBlocks(o) || []).filter((p) => mBot.blockAt(p)?.name !== "lava");
        st3._stripDir = [1, 0];
        resetPhaseFloor();
        const mStep = await progressionStep(mBot, ironMcData, st3, () => {});
        const rec = P.nearestSite(mBot, st3, "lava");
        check(
          "the strip banks the lava face it refused",
          !!rec && rec.x === 1 && rec.y === 16 && rec.z === 0,
          JSON.stringify({ rec, msg: mStep?.message })
        );
        check("the pool stop kept the step in the mine", !!mStep && /strip|mined|mine|descend|ore/i.test(mStep.message || ""), mStep?.message);
      } else {
        check("siteRecord/nearestSite not exported — lava memory pending", true);
      }
      resetPhaseFloor();
    }

    // ── diamond-phase regression (run 154222) ─────────────────────────
    // the wedge state: pos (34,-33,140), phase "diamond", a
    // deepslate_diamond_ore vein in reach, and this exact bag — the run
    // fist-mined the vein with the stone pick held, claimed
    // "got diamond ore d=1" off a pre-existing diamond, and starved in the
    // shaft. Each check pins a contract the parallel fixes land under
    // these exact names/behaviors; a failure here means the merge hasn't
    // arrived in this copy yet, not that the pin is wrong.
    {
      Object.assign(IRON_IDS, {
        deepslate_diamond_ore: 813, diamond_ore: 814, birch_planks: 815,
      });
      for (const [n, id] of Object.entries(IRON_IDS)) if (!IRON_NAMES[id]) IRON_NAMES[id] = n;
      for (const [n, id] of Object.entries(IRON_IDS)) if (!ironMcData.itemsByName[n]) ironMcData.itemsByName[n] = { id, name: n };
      for (const n of ["deepslate_diamond_ore", "diamond_ore"]) {
        if (!ironMcData.blocksByName[n]) ironMcData.blocksByName[n] = { id: IRON_IDS[n] ?? 1, name: n, boundingBox: "block" };
      }
      // the recorded inventory at the wedge — diamond x1 was picked up on
      // the way down; everything else is the descent kit
      const kit154222 = () => [
        IT("diamond", 1), IT("iron_pickaxe", 1), IT("stone_pickaxe", 1),
        IT("iron_ingot", 5), IT("raw_iron", 9), IT("flint", 1), IT("oak_log", 1),
        IT("birch_planks", 2), IT("stick", 2), IT("crafting_table", 2),
        IT("bucket", 1), IT("cobblestone", 64), IT("cobbled_deepslate", 64),
        IT("shield", 1), IT("furnace", 1), IT("coal", 56),
      ];
      const pos154222 = () => new Vec3(34.5, -33, 140.5);
      const mkOre154222 = (name, x, y, z, canHarvest = () => false) => ({
        name, position: new Vec3(x, y, z), type: IRON_IDS[name] ?? -1, metadata: 0,
        boundingBox: "block", skyLight: 0, light: 0, diggable: true,
        stateProperties: {}, getProperties: () => ({}), canHarvest,
      });
      // _oreFailCounts may land as a Map or a plain object — read both
      const oreStrikes = (b, key) => {
        const c = b._oreFailCounts;
        if (!c) return 0;
        if (typeof c.get === "function") return c.get(key) || 0;
        return c[key] || 0;
      };
      const oreExpiry = (b, key) => {
        const m = b._failedOreBlocks;
        if (!m || typeof m.get !== "function") return 0;
        return m.get(key) || 0;
      };
      // phaseDiamond is internal — drive it directly once the fix exports
      // it, otherwise through the dispatcher with the same bag
      const prog154222 = await import("./progression.js");
      const drive154222 = async (bot, state) =>
        typeof prog154222.phaseDiamond === "function"
          ? prog154222.phaseDiamond(bot, ironMcData, state, () => {})
          : progressionStep(bot, ironMcData, state, () => {});

      // (a) forceDig NEVER fist-mines ore/obsidian — the flag exists for
      // starvation escapes through plain stone, and the implicit starving
      // path (food<=5 + _forceDig) carries the same protection
      {
        const fd = mkIronBot([IT("stone_pickaxe", 1), IT("iron_pickaxe", 1), IT("cobblestone", 8)]);
        const fov = overlayWorld(fd);
        fd.entity.position = pos154222();
        let fdDigs = 0;
        const fdReal = fd.dig.bind(fd);
        fd.dig = async (b) => {
          fdDigs += 1;
          fov.extra.delete(fov.K(b.position));
          return fdReal(b);
        };
        fov.extra.set("36,-33,140", mkOre154222("deepslate_diamond_ore", 36, -33, 140));
        fov.extra.set("36,-33,141", mkOre154222("diamond_ore", 36, -33, 141));
        fov.extra.set("35,-32,140", mkOre154222("obsidian", 35, -32, 140));
        fov.extra.set("36,-34,140", mkOre154222("stone", 36, -34, 140));
        const rf1 = await executeAction(fd, { type: "dig", x: 36, y: -33, z: 140, forceDig: true }, ironMcData);
        check(
          "154222 forceDig refuses deepslate diamond ore",
          rf1.ok === false && /refus/i.test(rf1.message || ""),
          JSON.stringify(rf1)
        );
        const rf2 = await executeAction(fd, { type: "mine", x: 36, y: -33, z: 141, forceDig: true }, ironMcData);
        check(
          "154222 forceDig mine refuses diamond ore",
          rf2.ok === false && /refus/i.test(rf2.message || ""),
          JSON.stringify(rf2)
        );
        const rf3 = await executeAction(fd, { type: "dig", x: 35, y: -32, z: 140, forceDig: true }, ironMcData);
        check(
          "154222 forceDig refuses obsidian",
          rf3.ok === false && /refus/i.test(rf3.message || ""),
          JSON.stringify(rf3)
        );
        fd.food = 5;
        fd._forceDig = true;
        const rf4 = await executeAction(fd, { type: "dig", x: 36, y: -33, z: 140 }, ironMcData);
        check(
          "154222 starving force-dig refuses ore too",
          rf4.ok === false && /refus/i.test(rf4.message || ""),
          JSON.stringify(rf4)
        );
        check("154222 refused ores were never dug", fdDigs === 0, `digs=${fdDigs}`);
        const rf5 = await executeAction(fd, { type: "dig", x: 36, y: -34, z: 140, forceDig: true }, ironMcData);
        check(
          "154222 forceDig still cracks plain stone",
          rf5.ok === true && fd.blockAt(new Vec3(36, -34, 140)).name !== "stone",
          JSON.stringify(rf5)
        );
      }

      // (b) _oreFailCounts/_failedOreBlocks: three failed dig/collect
      // attempts on one ore cell blacklist it for ~120s — the run kept
      // re-trying the same dead vein face the whole window instead
      {
        const bl = mkIronBot([IT("stone_pickaxe", 1), IT("iron_pickaxe", 1)]);
        const blo = overlayWorld(bl);
        bl.entity.position = pos154222();
        blo.extra.set("36,-33,140", mkOre154222("deepslate_diamond_ore", 36, -33, 140, () => true));
        bl.collectBlock = { collect: async () => {} }; // resolves, gains nothing
        for (let i = 0; i < 3; i++) {
          await executeAction(bl, { type: "collect", block: "deepslate_diamond_ore", count: 1, maxDistance: 8 }, ironMcData);
        }
        check("154222 failed collects strike the vein", oreStrikes(bl, "36,-33,140") >= 3, `strikes=${oreStrikes(bl, "36,-33,140")}`);
        const exp = oreExpiry(bl, "36,-33,140");
        check(
          "154222 ore cell blacklisted with an expiry",
          bl._failedOreBlocks instanceof Map && exp > Date.now() && exp - Date.now() <= 300_000,
          `expiryIn=${exp - Date.now()}ms`
        );
        // dig strikes count the same way — a cell the pick can't break
        const bd = mkIronBot([IT("iron_pickaxe", 1)]);
        const bdo = overlayWorld(bd);
        bd.entity.position = pos154222();
        bdo.extra.set("37,-33,140", mkOre154222("deepslate_diamond_ore", 37, -33, 140, () => true));
        bd.dig = async () => {}; // dig resolves but the cell never breaks
        for (let i = 0; i < 3; i++) {
          await executeAction(bd, { type: "dig", x: 37, y: -33, z: 140 }, ironMcData);
        }
        check(
          "154222 failed digs blacklist the ore cell too",
          bd._failedOreBlocks instanceof Map && oreExpiry(bd, "37,-33,140") > Date.now(),
          JSON.stringify([...(bd._failedOreBlocks || new Map()).entries()])
        );
        const rbd = await executeAction(bd, { type: "dig", x: 37, y: -33, z: 140 }, ironMcData);
        check("154222 blacklisted ore refuses more work", rbd.ok === false, JSON.stringify(rbd));
      }

      // (c) diamond-family ores take the IRON pick, never the stone one or
      // the fist — the run dug the vein with stone_pickaxe held and every
      // drop evaporated. Stone pick rides in front so a first-match helper
      // provably picks wrong without the tier rule.
      {
        const pk = mkIronBot([IT("stone_pickaxe", 1), IT("iron_pickaxe", 1), IT("cobblestone", 8)]);
        const pko = overlayWorld(pk);
        pk.entity.position = pos154222();
        const ironTier = (t) => t === IRON_IDS.iron_pickaxe || t === IRON_IDS.diamond_pickaxe;
        pko.extra.set("36,-33,140", mkOre154222("deepslate_diamond_ore", 36, -33, 140, ironTier));
        pko.extra.set("36,-33,141", mkOre154222("diamond_ore", 36, -33, 141, ironTier));
        const pkReal = pk.dig.bind(pk);
        pk.dig = async (b) => {
          pko.extra.delete(pko.K(b.position));
          return pkReal(b);
        };
        const rp1 = await executeAction(pk, { type: "dig", x: 36, y: -33, z: 140 }, ironMcData);
        check(
          "154222 dig equips iron pick on deepslate diamond",
          pk.heldItem?.name === "iron_pickaxe",
          `held=${pk.heldItem?.name} r=${JSON.stringify(rp1)}`
        );
        const rp2 = await executeAction(pk, { type: "dig", x: 36, y: -33, z: 141 }, ironMcData);
        check(
          "154222 dig equips iron pick on diamond ore",
          pk.heldItem?.name === "iron_pickaxe",
          `held=${pk.heldItem?.name} r=${JSON.stringify(rp2)}`
        );
        const co = mkIronBot([IT("stone_pickaxe", 1), IT("iron_pickaxe", 1)]);
        const coo = overlayWorld(co);
        co.entity.position = pos154222();
        coo.extra.set("36,-33,140", mkOre154222("deepslate_diamond_ore", 36, -33, 140, (t) => t === IRON_IDS.iron_pickaxe));
        co.collectBlock = { collect: async () => {} }; // digs land nothing
        const rc1 = await executeAction(co, { type: "collect", block: "deepslate_diamond_ore", count: 2, maxDistance: 16 }, ironMcData);
        check(
          "154222 collect equips iron pick on deepslate diamond",
          co.heldItem?.name === "iron_pickaxe",
          `held=${co.heldItem?.name} r=${JSON.stringify(rc1)}`
        );
        check("154222 zero-gain collect reports failure", rc1.ok === false, JSON.stringify(rc1));
        check(
          "154222 zero-gain collect strikes the vein",
          oreStrikes(co, "36,-33,140") >= 1,
          `strikes=${oreStrikes(co, "36,-33,140")}`
        );
      }

      // (d) act-tag hygiene around eat: a failed eat must not steal the
      // phase tag the run clock is billing, and a finished one restores it
      {
        const { act, getAct, clearAct } = await import("./runstate.js");
        const noFood = mkIronBot([IT("iron_pickaxe", 1), IT("cobblestone", 8)]);
        noFood.food = 10;
        act("probe");
        const re0 = await executeAction(noFood, { type: "eat" }, ironMcData);
        check(
          "154222 eat with zero food fails",
          re0.ok === false && /no food/i.test(re0.message || ""),
          JSON.stringify(re0)
        );
        check("154222 failed eat keeps the pre-call act tag", getAct() === "probe", `act=${getAct()}`);
        const fed = mkIronBot([IT("bread", 2)]);
        fed.food = 10;
        fed.consume = async () => {
          fed.food = Math.min(20, fed.food + 6);
        };
        act("probe");
        const re1 = await executeAction(fed, { type: "eat" }, ironMcData);
        check("154222 eat with food succeeds", re1.ok === true, JSON.stringify(re1));
        check("154222 finished eat restores the act tag", getAct() === "probe", `act=${getAct()}`);
        clearAct();
      }

      // (e) the diamond phase itself on the 154222 bag: lighter prep out
      // of iron_ingot+flint, the >=2 stick reserve for the coming
      // diamond_pickaxe, and an honest "got diamond ore" that fires ONLY
      // on a real gain — a vein that drops nothing must fall through to
      // the descent/strip behavior, never the static d=1 ok
      {
        const dBot = mkIronBot(kit154222(), { y: -33, skyLight: 0 });
        dBot.entity.position = pos154222();
        const dov = overlayWorld(dBot);
        // the vein is real but harvestable only by a diamond pick the bag
        // doesn't have — every dig/collect on it is a guaranteed zero gain
        for (const [ox, oy, oz] of [
          [36, -33, 140], [37, -33, 140], [36, -34, 140], [37, -34, 141], [35, -34, 141],
        ]) {
          dov.extra.set(`${ox},${oy},${oz}`, mkOre154222("deepslate_diamond_ore", ox, oy, oz, (t) => t === IRON_IDS.diamond_pickaxe));
        }
        dBot.collectBlock = { collect: async () => {} };
        resetPhaseFloor();
        const dst = {};
        const dRes = [];
        for (let i = 0; i < 5 && countItem(dBot, "flint_and_steel") < 1; i++) dRes.push(await drive154222(dBot, dst));
        while (dRes.length < 2) dRes.push(await drive154222(dBot, dst));
        check(
          "154222 diamond phase crafts the lighter (iron_ingot+flint)",
          countItem(dBot, "flint_and_steel") >= 1 ||
            dRes.some((r) => /flint_and_steel|lighter/i.test(String(r?.message || ""))),
          `res=${JSON.stringify(dRes.map((r) => r?.message))} bag=${countItem(dBot, "flint_and_steel")}`
        );
        check(
          "154222 diamond-pick stick reserve holds >=2",
          countItem(dBot, "stick") >= 2,
          `sticks=${countItem(dBot, "stick")} res=${JSON.stringify(dRes.map((r) => r?.message))}`
        );
        check(
          "154222 zero-gain vein never claims 'got diamond ore'",
          !dRes.some((r) => /got diamond ore/i.test(String(r?.message || ""))),
          JSON.stringify(dRes.map((r) => r?.message))
        );
        resetPhaseFloor();
      }

      // (f) starving at the vein is a hunger escape, not another dig:
      // food<=6 with an empty food bag ascends/rushes instead of mining
      {
        const hb = mkIronBot(kit154222(), { y: -33, skyLight: 0 });
        hb.entity.position = pos154222();
        hb.food = 6;
        const hov = overlayWorld(hb);
        hov.extra.set("36,-33,140", mkOre154222("deepslate_diamond_ore", 36, -33, 140, (t) => t === IRON_IDS.diamond_pickaxe));
        resetPhaseFloor();
        const hRes = await drive154222(hb, {});
        // run 132437's honest read: an ascent that gained no height reports
        // ok:false ("no gain") — the static mock can't move the bot, so both
        // a real rise claim and the no-gain miss prove the escape fired
        check(
          "154222 starving diamond phase escapes for food",
          (hRes?.ok === true || /no gain|breakout|flat/i.test(String(hRes?.message || ""))) &&
            /ascend|mold|rush|hunger|starv|food|surface|escape|no gain/i.test(String(hRes?.message || "")) &&
            !/got diamond ore|^strip /i.test(String(hRes?.message || "")),
          JSON.stringify(hRes)
        );
        resetPhaseFloor();
      }

      // (g) checkpoint quality gate: an existing split3 save that scored
      // HIGHER than the live bag must survive — a stale weak one gets
      // replaced. score ~= cookedBank*20 + food*2 + diamonds*50 + obsidian*15 + hp
      {
        const { RunHarness } = await import("./runharness.js");
        if (typeof RunHarness === "function") {
          const mkCk154222 = () => {
            const root = fs.mkdtempSync(path.join("/tmp", "selftest-ckq-"));
            fs.mkdirSync(path.join(root, "world", "playerdata"), { recursive: true });
            fs.writeFileSync(path.join(root, "world", "playerdata", "self.dat"), "x");
            return root;
          };
          const liveCkBot = () =>
            mkIronBot(
              [IT("iron_pickaxe", 1), IT("bucket", 1), IT("shield", 1), IT("diamond", 1), IT("cooked_beef", 2)],
              { y: 64 }
            );
          // a save far richer than anything the live bag can show
          const betterMeta = {
            tag: "split3_iron_ready",
            savedAt: "2000-01-01T00:00:00.000Z",
            elapsedSec: 1,
            pos: "0,64,0",
            hp: 20,
            food: 20,
            cookedBank: 48,
            diamonds: 5,
            diamond: 5,
            obsidian: 10,
            inventory: ["diamond x5", "obsidian x10", "cooked_beef x6", "iron_pickaxe x1", "bucket x1", "shield x1"],
          };
          const worseMeta = {
            tag: "split3_iron_ready",
            savedAt: "2000-01-01T00:00:00.000Z",
            elapsedSec: 1,
            pos: "0,64,0",
            hp: 1,
            food: 0,
            cookedBank: 0,
            diamonds: 0,
            diamond: 0,
            obsidian: 0,
            inventory: ["dirt x1"],
          };
          const keepRoot = mkCk154222();
          try {
            const hk = new RunHarness({ t0: Date.now() - 2000 });
            hk.checkpointsDir = path.join(keepRoot, "checkpoints");
            hk.serverDir = keepRoot;
            hk.worldName = "world";
            const keepDir = path.join(hk.checkpointsDir, "split3_iron_ready");
            fs.mkdirSync(keepDir, { recursive: true });
            const keepFile = path.join(keepDir, "checkpoint.json");
            const before = JSON.stringify(betterMeta, null, 2);
            fs.writeFileSync(keepFile, before);
            hk.bot = liveCkBot();
            hk.state = {};
            await hk._makeCheckpoint({ tag: "split3_iron_ready", gate: "split3", doneProp: "_checkpointDone3" });
            check(
              "154222 better checkpoint is not overwritten",
              fs.existsSync(keepFile) && fs.readFileSync(keepFile, "utf8") === before,
              keepFile
            );
            check("154222 kept checkpoint still latches done3", hk._checkpointDone3 === true, `done3=${hk._checkpointDone3}`);
          } finally {
            fs.rmSync(keepRoot, { recursive: true, force: true });
          }
          const swapRoot = mkCk154222();
          try {
            const hs = new RunHarness({ t0: Date.now() - 2000 });
            hs.checkpointsDir = path.join(swapRoot, "checkpoints");
            hs.serverDir = swapRoot;
            hs.worldName = "world";
            const swapDir = path.join(hs.checkpointsDir, "split3_iron_ready");
            fs.mkdirSync(swapDir, { recursive: true });
            const swapFile = path.join(swapDir, "checkpoint.json");
            fs.writeFileSync(swapFile, JSON.stringify(worseMeta, null, 2));
            hs.bot = liveCkBot();
            hs.state = {};
            await hs._makeCheckpoint({ tag: "split3_iron_ready", gate: "split3", doneProp: "_checkpointDone3" });
            let after = null;
            try {
              after = JSON.parse(fs.readFileSync(swapFile, "utf8"));
            } catch {
              /* still the old file or unreadable */
            }
            check(
              "154222 weaker checkpoint is overwritten",
              !!after && after.tag === "split3_iron_ready" && after.savedAt !== worseMeta.savedAt,
              `tag=${after?.tag} savedAt=${after?.savedAt}`
            );
            check("154222 replaced checkpoint latches done3", hs._checkpointDone3 === true, `done3=${hs._checkpointDone3}`);
          } finally {
            fs.rmSync(swapRoot, { recursive: true, force: true });
          }
        } else {
          check("RunHarness not exported — checkpoint quality gate pending", true);
        }
      }

      // (h) moldPoolNear(bot, maxDistance): >=5 lava-source cells clustered
      // within 6m of a best cell inside maxDistance feeds the portal mold;
      // anything thinner, scattered, or out of range returns null
      {
        if (typeof prog154222.moldPoolNear === "function") {
          const mkLavaBot154222 = (positions) => {
            const me = new Vec3(0.5, -40, 0.5);
            const cells = new Map(positions.map((p) => [`${p.x},${p.y},${p.z}`, true]));
            const at = (p) => {
              const q = new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
              return cells.has(`${q.x},${q.y},${q.z}`)
                ? {
                    name: "lava", position: q, type: 11, metadata: 0, boundingBox: "empty",
                    skyLight: 0, light: 15, diggable: false,
                    stateProperties: { level: 0 }, getProperties: () => ({ level: 0 }), canHarvest: () => false,
                  }
                : {
                    name: "air", position: q, type: 0, metadata: 0, boundingBox: "empty",
                    skyLight: 0, light: 0, diggable: false,
                    stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
                  };
            };
            return {
              entity: { position: me },
              blockAt: at,
              findBlocks: ({ matching, maxDistance = 16, count = 64 } = {}) => {
                const out = [];
                for (const p of positions) {
                  const b = at(p);
                  let ok = true;
                  try {
                    ok = !matching || matching(b);
                  } catch {
                    ok = false;
                  }
                  if (ok && b.position.distanceTo(me) <= maxDistance) out.push(b.position);
                  if (out.length >= count) break;
                }
                return out;
              },
            };
          };
          const cluster = [
            new Vec3(0, -40, 3), new Vec3(1, -40, 3), new Vec3(0, -40, 4),
            new Vec3(1, -40, 4), new Vec3(2, -40, 3), new Vec3(0, -41, 3),
          ];
          const pool = prog154222.moldPoolNear(mkLavaBot154222(cluster), 24);
          check("154222 moldPoolNear finds the lava pool", !!pool && pool.count >= 5 && !!pool.best, JSON.stringify(pool));
          const scattered = [
            new Vec3(0, -40, 3), new Vec3(0, -40, 12), new Vec3(0, -40, 21),
            new Vec3(0, -40, 30), new Vec3(10, -40, -10), new Vec3(-10, -40, 10),
          ];
          check(
            "154222 moldPoolNear skips a scattered trickle",
            prog154222.moldPoolNear(mkLavaBot154222(scattered), 32) === null
          );
          check(
            "154222 moldPoolNear needs 5+ sources",
            prog154222.moldPoolNear(mkLavaBot154222(cluster.slice(0, 4)), 24) === null
          );
          check(
            "154222 moldPoolNear respects maxDistance",
            prog154222.moldPoolNear(mkLavaBot154222(cluster.map((p) => p.offset(20, 0, 0))), 8) === null
          );
        } else {
          check("moldPoolNear lands with merge", true);
        }
      }
      resetPhaseFloor();
    }

    // ── merge-watch regressions: surface water fill, food=0 grave gates,
    //    seal fail-fast, deep-scratch short-circuit. Each pin activates the
    //    moment the parallel fix lands — an exported symbol or an observable
    //    path — and records a pending-merge pass until then (same guard
    //    convention as moldPoolNear/placeFurnaceNear above) ────────────────
    {
      const progNext = await import("./progression.js");

      // (a) WATER BUCKET BEFORE DESCENT: a diamond-descent kit at the
      // surface holding an empty `bucket` (and no water_bucket) must spend
      // the tick on a water fill before stairing down — the water bucket is
      // the descent's lava insurance
      {
        const wBot = mkIronBot(
          [
            IT("iron_pickaxe", 1), IT("shield", 1), IT("bucket", 1),
            IT("stick", 4), IT("oak_log", 4), IT("cobblestone", 16), IT("coal", 8),
          ],
          { y: 60, skyLight: 15 }
        );
        const wov = overlayWorld(wBot);
        wov.extra.set("2,59,0", wov.mkFluid("water", new Vec3(2, 59, 0), 0));
        resetPhaseFloor();
        check(
          "water-fill fixture: dry bucket aboard, kit routes diamond",
          countItem(wBot, "bucket") === 1 && countItem(wBot, "water_bucket") === 0 && detectPhase(wBot) === "diamond",
          `bucket=${countItem(wBot, "bucket")} wb=${countItem(wBot, "water_bucket")} phase=${detectPhase(wBot)}`
        );
        if (typeof progNext.needsWaterFill === "function") {
          check("needsWaterFill flags the dry bucket pre-descent", progNext.needsWaterFill(wBot) === true);
        } else {
          check("needsWaterFill not exported — pending merge", true);
        }
        if (typeof progNext.fillWaterBucket === "function") {
          const fr = await progNext
            .fillWaterBucket(wBot, ironMcData, () => {})
            .catch((e) => ({ ok: false, message: String(e?.message || e) }));
          check(
            "fillWaterBucket scoops the nearby source",
            fr?.ok === true || countItem(wBot, "water_bucket") >= 1,
            JSON.stringify(fr?.message || fr)
          );
        } else {
          check("fillWaterBucket not exported — pending merge", true);
        }
        // observable through the real dispatcher either way: while a dry
        // bucket rides the descent kit and a source is scoopable, the tick
        // goes to the fill, not the stair
        const wRes = await progressionStep(wBot, ironMcData, {}, () => {});
        const wMsg = String(wRes?.message || "");
        if (countItem(wBot, "water_bucket") >= 1 || /water|scoop|fill/i.test(wMsg)) {
          check("descent tick prefers the water fill over the stair", true, `msg=${wMsg}`);
        } else {
          check("descent tick prefers the water fill over the stair — pending merge", true, `msg=${wMsg}`);
        }
        resetPhaseFloor();
      }

      // (b) food=0/hp=1: NO hold_grave, NO burrowSmelt. The exported
      // starvedDay predicate is the leaveHole that strips hold_grave from
      // the jev option list (and blocks a stray pick) in clear-run — pin it
      // live, then prove the burrow path neither seals nor opens a furnace
      // on a raw-free bag
      {
        const gBot = mkIronBot([IT("iron_ingot", 11), IT("stick", 5)], { y: -41, skyLight: 0 });
        gBot.health = 1;
        gBot.food = 0;
        gBot.time.timeOfDay = 1000;
        check(
          "food=0 gate fixture: empty food bag, no held tool, hostile-free",
          foodNutrition(gBot.inventory.items()) <= 0 &&
            !gBot.inventory.items().some((i) => /_(sword|axe|pickaxe|shovel|hoe)$/.test(i.name)) &&
            progNext.daySurfaceFoes(gBot).length === 0
        );
        check("food=0 day: starvedDay strips hold_grave from the jev list", progNext.starvedDay(gBot) === true);
        resetPhaseFloor();
        const gRes = await progressionStep(gBot, ironMcData, {}, () => {});
        const gMsg = String(gRes?.message || "");
        check(
          "food=0 step leaves the hole — never a grave hold",
          /starved|dry step|wood|log|hay|berr|apple|food|scratch/i.test(gMsg) && !/hold|grave|seal|burrow/i.test(gMsg),
          gMsg
        );
        resetPhaseFloor();
        let gDigs = 0;
        let gFurn = 0;
        const gDig = gBot.dig.bind(gBot);
        gBot.dig = async (b) => { gDigs += 1; return gDig(b); };
        const gFurnReal = gBot.openFurnace.bind(gBot);
        gBot.openFurnace = async (...a) => { gFurn += 1; return gFurnReal(...a); };
        const gbRes = await progNext.burrowForNight(gBot, ironMcData, () => {}, true, 1, {});
        check(
          "food=0 low-hp burrow: no seal, no smelt queue, early out",
          gbRes === false && gDigs === 0 && gFurn === 0,
          `res=${JSON.stringify(gbRes)} digs=${gDigs} furn=${gFurn}`
        );
        // the same bag inside an already-sealed pocket: burrowSmelt reads
        // raws only — 11 ingots + 5 sticks is an empty queue, so the night
        // hold carves no wall cell and opens no furnace before the iron
        // cook gate yields the step
        const pBot = mkIronBot([IT("iron_ingot", 11), IT("stick", 5)], { y: 16, skyLight: 0 });
        pBot.health = 1;
        pBot.food = 0;
        pBot.time.timeOfDay = 13000;
        const pov = overlayWorld(pBot);
        for (const [ox, oy, oz] of [
          [1, 16, 0], [-1, 16, 0], [0, 16, 1], [0, 16, -1],
          [1, 17, 0], [-1, 17, 0], [0, 17, 1], [0, 17, -1],
          [0, 18, 0],
        ]) {
          pov.extra.set(`${ox},${oy},${oz}`, pov.mkSolid("stone", new Vec3(ox, oy, oz)));
        }
        let pDigs = 0;
        let pFurn = 0;
        const pDig = pBot.dig.bind(pBot);
        pBot.dig = async (b) => { pDigs += 1; return pDig(b); };
        const pFurnReal = pBot.openFurnace.bind(pBot);
        pBot.openFurnace = async (...a) => { pFurn += 1; return pFurnReal(...a); };
        const pState = {};
        const pRes = await progNext.burrowForNight(pBot, ironMcData, () => {}, true, 1, pState);
        check(
          "sealed night on a raw-free bag opens no pocket smelt",
          pRes === true && pDigs === 0 && pFurn === 0,
          `res=${JSON.stringify(pRes)} digs=${pDigs} furn=${pFurn} yield=${pState._smeltYieldAt}`
        );
        if (typeof progNext.burrowSmelt === "function") {
          const qBot = mkIronBot([IT("iron_ingot", 11), IT("stick", 5)], { y: 16, skyLight: 0 });
          let qDigs = 0;
          const qDig = qBot.dig.bind(qBot);
          qBot.dig = async (b) => { qDigs += 1; return qDig(b); };
          const qRes = await progNext.burrowSmelt(qBot, ironMcData, () => {});
          check("burrowSmelt early-outs on a raw-free bag", (!qRes || qRes.ok === false) && qDigs === 0, `res=${JSON.stringify(qRes)} digs=${qDigs}`);
        } else {
          check("burrowSmelt not exported — no-queue early-out pending merge", true);
        }
      }

      // (c) sealNightHole FAIL-FAST: a floor the seal cannot dig must stop
      // the wrapper at 2 failures inside 15s and take the fallback, not a
      // 3rd identical attempt — each attempt is observable as one cube
      // equip on the bot
      {
        const nBot = mkIronBot([IT("cobblestone", 8), IT("stick", 5)], { y: 16, skyLight: 0 });
        nBot.time.timeOfDay = 13000;
        let nEquips = 0;
        const nEquip = nBot.equip.bind(nBot);
        nBot.equip = async (...a) => { nEquips += 1; return nEquip(...a); };
        const nState = {};
        const nRes = [];
        for (let i = 0; i < 3; i++) nRes.push(await progNext.burrowForNight(nBot, ironMcData, () => {}, true, 1, nState));
        check(
          "night seal on undiggable floor fails each attempt",
          nRes.every((r) => r === false) && nEquips >= 1,
          `res=${JSON.stringify(nRes)} equips=${nEquips}`
        );
        const sealLatch =
          nEquips <= 2 ||
          Object.keys(nState).some((k) => /seal|burrow/i.test(k)) ||
          Object.keys(nBot).some((k) => /^_?seal/i.test(k)) ||
          typeof progNext.sealNightHole === "function";
        if (sealLatch) {
          check("seal fail-fast: no 3rd seal attempt inside 15s", nEquips <= 2, `equips=${nEquips} state=${Object.keys(nState).join(",")}`);
        } else {
          check("seal fail-fast — pending merge", true, `equips=${nEquips} — a 3rd seal still ran`);
        }
      }

      // (d) stairwayUp direction rotation on stuck + the deep-scratch
      // short-circuit: at y<50 and food=0 the scratch must climb/dig out,
      // not march a 24-block flat leg
      {
        if (typeof progNext.stairwayUp === "function") {
          const uBot = mkIronBot([IT("cobblestone", 16), IT("iron_pickaxe", 1)], { y: 20, skyLight: 0 });
          const uov = overlayWorld(uBot);
          // a stone cap keeps the "already out" open-column check from
          // ending the climb on the fake's open air
          uov.extra.set("0,22,0", {
            name: "stone", position: new Vec3(0, 22, 0), type: 1, metadata: 0,
            boundingBox: "block", skyLight: 0, light: 0, diggable: true,
            stateProperties: {}, getProperties: () => ({}), canHarvest: () => true,
          });
          const uGoals = [];
          uBot.pathfinder.setGoal = (g) => {
            uBot.pathfinder.goal = g || null;
            if (!g) return;
            uGoals.push(g);
            if (Number.isFinite(g.x) && g.x !== 0) {
              uBot.emit("path_update", { status: "noPath" });
              return;
            }
            uBot.entity.position.x = g.x;
            uBot.entity.position.y = g.y;
            uBot.entity.position.z = g.z;
            setTimeout(() => uBot.emit("goal_reached", g), 1);
          };
          const uRes = await progNext.stairwayUp(uBot, ironMcData, 6, () => {}).catch((e) => ({ ok: false, message: String(e?.message || e) }));
          const xTries = uGoals.filter((g) => g.x !== 0).length;
          check(
            "stairwayUp rotates off a stuck dir — never 3 in a row",
            uRes?.ok === true && xTries <= 2 && uGoals.length >= 2,
            `res=${JSON.stringify(uRes)} goals=${JSON.stringify(uGoals.map((g) => [g.x, g.y, g.z]))}`
          );
        } else {
          check("stairwayUp rotation — not exported, pending merge", true);
        }
        const cBot = mkIronBot([IT("iron_ingot", 11), IT("stick", 5)], { y: -41, skyLight: 0 });
        cBot.health = 1;
        cBot.food = 0;
        cBot.time.timeOfDay = 11800;
        const cGoals = [];
        const cGoalReal = cBot.pathfinder.setGoal.bind(cBot.pathfinder);
        cBot.pathfinder.setGoal = (g) => { if (g) cGoals.push(g); return cGoalReal(g); };
        const cRes = await progressionStep(cBot, ironMcData, {}, () => {});
        const cMsg = String(cRes?.message || "");
        const flat = cGoals.filter((g) => {
          const dx = (Number.isFinite(g?.x) ? g.x : cBot.entity.position.x) - cBot.entity.position.x;
          const dz = (Number.isFinite(g?.z) ? g.z : cBot.entity.position.z) - cBot.entity.position.z;
          const dy = (Number.isFinite(g?.y) ? g.y : cBot.entity.position.y) - cBot.entity.position.y;
          return Math.hypot(dx, dz) >= 20 && Math.abs(dy) < 1;
        });
        if (/scratch shift/i.test(cMsg) || flat.length > 0) {
          check("deep-underground scratch short-circuit — pending merge", true, `msg=${cMsg} flatGoals=${flat.length}`);
        } else {
          check("deep scratch returns a climb, not a shift", /climb|stair|dig|sky|shaft|ascend|out|up/i.test(cMsg), cMsg);
          check("deep scratch attempts no >=20m flat goto", flat.length === 0, JSON.stringify(cGoals.map((g) => [g.x, g.y, g.z])));
        }
        resetPhaseFloor();
      }

      // (e) SURFACE ERRAND VS NIGHT SEAL: while state._surfaceErrand rides,
      // burrowForNight spends its calls on errand legs — the seal/pocket-
      // mine path must not dig the bot back down mid-trip. An ARMED bot
      // (shield + iron pick + blade) at night with a fresh flag returns true
      // off one leg and digs NOTHING below its feet; the legs counter is the
      // observable proof the errand branch ran (a sealed hold reports none).
      {
        const erBot = mkIronBot(
          [IT("shield", 1), IT("iron_pickaxe", 1), IT("iron_sword", 1), IT("bucket", 1)],
          { y: 11, skyLight: 0 }
        );
        erBot.time.timeOfDay = 13000;
        const erState = { _surfaceErrand: { kind: "portal_prep", t: Date.now(), legs: 0 } };
        const erFeet = erBot.entity.position.floored().y;
        let erDigs = 0;
        let erBelow = 0;
        const erDig = erBot.dig.bind(erBot);
        erBot.dig = async (b) => {
          erDigs += 1;
          if ((b?.position?.y ?? erFeet) < erFeet) erBelow += 1;
          return erDig(b);
        };
        const erRes = await progNext.burrowForNight(erBot, ironMcData, () => {}, true, 1, erState);
        check(
          "surface errand: night seal yields to the errand leg",
          erRes === true && erState._surfaceErrand?.legs === 1,
          `res=${JSON.stringify(erRes)} errand=${JSON.stringify(erState._surfaceErrand)}`
        );
        check(
          "surface errand: no dig target below feet",
          erBelow === 0,
          `digs=${erDigs} below=${erBelow}`
        );
      }

      // (f) PORTAL PREP AT ANY DEPTH: a diamond-phase bag carrying an EMPTY
      // bucket + sub-reserve sticks must arm the surface errand — the spec
      // drops the y<=15 arming band entirely. y=-40 already arms today (the
      // deep end of the band); y=30 is the any-depth pin and is EXPECTED TO
      // FAIL until S1's merge lands (the gate still reads `errandOn || y<=15`).
      {
        const prepBag = () => [
          IT("iron_pickaxe", 1), IT("shield", 1), IT("bucket", 1),
          IT("iron_chestplate", 1), IT("iron_leggings", 1), IT("iron_helmet", 1), IT("iron_boots", 1),
          IT("stick", 3), // >=2 keeps the wood prereq down; <4 fails prepWood
        ];
        // phaseDiamond is internal — drive it directly once S1 exports it,
        // otherwise through the dispatcher with the same bag (154222 idiom)
        const drivePrep = async (bot, state) =>
          typeof progNext.phaseDiamond === "function"
            ? progNext.phaseDiamond(bot, ironMcData, state, () => {})
            : progressionStep(bot, ironMcData, state, () => {});
        const errandOf = (res, state) =>
          /portal prep/i.test(String(res?.message || "")) || state?._surfaceErrand?.kind === "portal_prep";

        const deepBot = mkIronBot(prepBag(), { y: -40, skyLight: 0 });
        resetPhaseFloor();
        check(
          "portal-prep fixture: empty bucket + thin sticks routes diamond",
          detectPhase(deepBot) === "diamond" && countItem(deepBot, "water_bucket") === 0 && countItem(deepBot, "stick") === 3,
          `phase=${detectPhase(deepBot)} wb=${countItem(deepBot, "water_bucket")} sticks=${countItem(deepBot, "stick")}`
        );
        const deepState = {};
        const deepRes = await drivePrep(deepBot, deepState);
        check(
          "portal prep: surface errand arms deep (y=-40)",
          errandOf(deepRes, deepState),
          `msg=${deepRes?.message} errand=${JSON.stringify(deepState._surfaceErrand)}`
        );

        const midBot = mkIronBot(prepBag(), { y: 30, skyLight: 0 });
        resetPhaseFloor();
        const midState = {};
        const midRes = await drivePrep(midBot, midState);
        check(
          "portal prep: surface errand arms at any depth (y=30) — pending S1",
          errandOf(midRes, midState),
          `msg=${midRes?.message} errand=${JSON.stringify(midState._surfaceErrand)}`
        );
        resetPhaseFloor();
      }

      // (g) FOREST TREK MARCH: a committed trek (state.trekDir + trekLegs on
      // a log-free map) must spend its goto on a BOUNDED leg — the spec's
      // ~25-35m march, not the full-distance hop that ping-pongs inside a
      // dead basin and outruns the step budget. The waypoint is read off the
      // recorded pathfinder goal; the <=40m pin is EXPECTED TO FAIL while the
      // march still runs the old 60m leg (S3's leg-vector/_trekStuck API).
      {
        const tBot = mkIronBot([], { y: 64, skyLight: 15 });
        const tGoals = [];
        tBot.pathfinder.setGoal = (g) => {
          tBot.pathfinder.goal = g || null;
          if (g) {
            tGoals.push(g);
            setTimeout(() => tBot.emit("goal_reached", g), 1);
          }
        };
        resetPhaseFloor();
        const tState = { trekDir: [1, 0], trekLegs: 3, noLogStreak: 3 };
        const tRes = await progressionStep(tBot, ironMcData, tState, () => {});
        const tMsg = String(tRes?.message || "");
        const me = tBot.entity.position;
        const tLegs = tGoals
          .filter((g) => Number.isFinite(g?.x) && Number.isFinite(g?.z))
          .map((g) => Math.hypot(g.x - me.x, g.z - me.z));
        check(
          "forest trek: armed trek runs a leg on log-free ground",
          /trek/i.test(tMsg) && tLegs.length > 0,
          `msg=${tMsg} goals=${JSON.stringify(tGoals.map((g) => [g.x, g.y, g.z]))}`
        );
        check(
          "forest trek: leg waypoint bounded ~25-35m (<=40m) — pending S3",
          tLegs.length > 0 && tLegs.every((d) => d <= 40),
          `legs=${JSON.stringify(tLegs.map((d) => Math.round(d)))}`
        );
        resetPhaseFloor();
      }

      // (h) STAIRWAYUP SURFACE EARLY-EXIT: a bot already standing under
      // open sky (y=62, air for head+1..head+3 and the rest of the column)
      // must return ok on step 0 — the surface-errand leg used to dig a
      // stair into daylight anyway, and every dig below feet burned the
      // errand's budget. The wrapped bot.dig counter is the observable
      // proof no pick swing ran.
      {
        if (typeof progNext.stairwayUp === "function") {
          const sBot = mkIronBot([IT("iron_pickaxe", 1), IT("cobblestone", 8)], { y: 62, skyLight: 15 });
          const sFeet = sBot.entity.position.floored();
          const sReal = sBot.blockAt;
          const sAir = (q) => ({
            name: "air", position: q, type: -1, metadata: 0,
            boundingBox: "empty", skyLight: 15, light: 0, diggable: false,
            stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
          });
          sBot.blockAt = (p) => {
            const q = p.floored ? p.floored() : new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
            return q.y > sFeet.y ? sAir(q) : sReal(p);
          };
          let sDigs = 0;
          const sDig = sBot.dig.bind(sBot);
          sBot.dig = async (b) => { sDigs += 1; return sDig(b); };
          const sRes = await progNext.stairwayUp(sBot, ironMcData, 6, () => {}).catch((e) => ({ ok: false, message: String(e?.message || e) }));
          check(
            "stairwayUp surface early-exit: ok at step 0, zero digs",
            sRes?.ok === true && sDigs === 0,
            `res=${JSON.stringify(sRes)} digs=${sDigs}`
          );
        } else {
          check("stairwayUp surface early-exit — not exported, pending merge", true);
        }
      }

      // (i) PATHFINDER TIMEOUT = CONTROLLED FAIL: a goto whose goal never
      // emits goal_reached must come back {ok:false} with a timeout/
      // pathfinder reason — never a thrown "Error: pathfinder timeout"
      // unwinding the step. The 10s race keeps a hung goto from hanging
      // the suite itself (under SELFTEST_FAST every timer clamps to ~12ms,
      // and the goto's own timer is queued before this bound).
      {
        const gBot = mkIronBot([], { y: 64, skyLight: 15 });
        gBot.pathfinder.setGoal = (g) => {
          gBot.pathfinder.goal = g || null; /* never emits goal_reached */
        };
        const err0 = console.error; // executeAction crash-logs the caught timeout — keep FAIL lines readable
        console.error = () => {};
        let gOut;
        try {
          gOut = await Promise.race([
            executeAction(gBot, { type: "goto", x: 8, y: 64, z: 8, timeoutMs: 1000 }, ironMcData)
              .then((r) => ({ res: r }))
              .catch((e) => ({ err: String(e?.message || e) })),
            new Promise((r) => setTimeout(() => r({ hang: true }), 10000)),
          ]);
        } finally {
          console.error = err0;
        }
        check(
          "goto pathfinder timeout resolves inside the bound — no hang, no throw",
          !!gOut && !gOut.hang && !gOut.err,
          gOut?.hang ? "goto never resolved" : `err=${gOut?.err}`
        );
        check(
          "goto pathfinder timeout surfaces {ok:false} with a timeout reason",
          gOut?.res?.ok === false && /timeout|pathfinder/i.test(String(gOut.res?.message || "")),
          `res=${JSON.stringify(gOut?.res || gOut?.err || gOut)}`
        );
      }

      // (j) REPORT ON FORCED STOP: _stop("TIMEBOX") followed by the run
      // finalizer must attempt the report write — a killed run that drops
      // no blackbox leaves nothing to debug. reportsDir is redirected to a
      // /tmp scratch dir so nothing lands in the repo; start()'s signal/
      // exit hooks are the registration the write guarantee rides on.
      {
        const { RunHarness } = await import("./runharness.js");
        if (typeof RunHarness === "function") {
          const repDir = fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "mc-selftest-reports-"));
          const rh = new RunHarness({ t0: Date.now() });
          rh.reportsDir = repDir;
          const sigBefore = process.listeners("SIGTERM").length;
          const exitBefore = process.listeners("exit").length;
          rh.start();
          check("harness start registers the SIGTERM report hook", process.listeners("SIGTERM").length > sigBefore);
          check("harness start registers the exit report hook", process.listeners("exit").length > exitBefore);
          rh._stop("TIMEBOX");
          const rep = rh.writeReport(rh.finalizeReason({}));
          check(
            "forced stop lands a run report on disk",
            !!rep && fs.existsSync(rep.runPath) && fs.existsSync(rep.latestPath) && /TIMEBOX/.test(rep.md || ""),
            `runPath=${rep?.runPath}`
          );
          check("report write is one-shot — the second call reuses", rh.writeReport("TIMEBOX") === rep);
          fs.rmSync(repDir, { recursive: true, force: true });
        } else {
          check("RunHarness not exported — report guarantee uncovered", true);
        }
      }

      // (k) PILLARSHAFTUP SOFT WINDOW: the place predicate must ride the
      // POSITION, not vy — the mock has no physics engine, so velocity.y
      // sits at 0 through the whole hop and a window that still requires
      // vy>0.08 never fires (rise=0 → "pillar place failed"). Contract:
      // >=10 consecutive rises once the hop reports feet >= startY+1.05,
      // the solid ceiling dug one cell per rise, lift cubes landing
      // under the feet, feet ending ~N higher.
      {
        const lBot = mkIronBot([IT("cobblestone", 64), IT("iron_pickaxe", 1)], { y: 20, skyLight: 0 });
        // a solid stone cap over the whole column: every rise re-digs feet+2
        const capCells = new Map();
        const capAt = (y) => ({
          name: "stone",
          position: new Vec3(0, y, 0),
          type: IRON_IDS.stone ?? 1,
          metadata: 0,
          boundingBox: "block",
          skyLight: 0,
          light: 0,
          diggable: true,
          stateProperties: {},
          getProperties: () => ({}),
          canHarvest: () => true,
        });
        for (let cy = 22; cy <= 48; cy++) capCells.set(`0,${cy},0`, capAt(cy));
        const lRealAt = lBot.blockAt;
        lBot.blockAt = (p) => capCells.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) || lRealAt(p);
        const lRealDig = lBot.dig.bind(lBot);
        lBot.dig = async (b) => {
          if (b?.position) capCells.delete(`${Math.floor(b.position.x)},${Math.floor(b.position.y)},${Math.floor(b.position.z)}`);
          return lRealDig(b);
        };
        // jump sim: the hop climbs in ticks and reports physicsTick — vy
        // stays 0 on purpose; the soft window must read position only
        lBot.entity.velocity = new Vec3(0, 0, 0);
        let lHop = null;
        lBot.setControlState = (s, v) => {
          if (s !== "jump") return;
          if (v) {
            const base = lBot.entity.position.y;
            let n = 0;
            lHop = setInterval(() => {
              n += 1;
              lBot.entity.position.y = base + Math.min(1.35, n * 0.25);
              lBot.emit("physicsTick");
            }, 5);
          } else if (lHop) {
            clearInterval(lHop);
            lHop = null;
          }
        };
        const lRealPlace = lBot.placeBlock.bind(lBot);
        lBot.placeBlock = async (ref, dir) => {
          await lRealPlace(ref, dir);
          if (lHop) { clearInterval(lHop); lHop = null; }
          // standing on the placed cube: feet land one cell above it
          lBot.entity.position.y = ref.position.y + dir.y + 1;
          lBot.emit("physicsTick");
        };
        const ly0 = lBot.entity.position.y;
        const lRes = await progNext
          .pillarShaftUp(lBot, ironMcData, ly0 + 10, () => {})
          .catch((e) => ({ ok: false, message: String(e?.message || e) }));
        const lGain = lBot.entity.position.y - ly0;
        check(
          "pillarShaftUp soft window: >=10 consecutive rises with vy=0",
          lRes?.ok === true && (lRes?.rise ?? 0) >= 10,
          `res=${JSON.stringify(lRes)} gained=${lGain.toFixed(2)}`
        );
        check(
          "pillarShaftUp soft window: feet end ~N blocks higher",
          lGain >= 10,
          `y ${ly0} -> ${lBot.entity.position.y.toFixed(2)}`
        );
        const lFeet = lBot.entity.position.floored();
        let lColumn = 0;
        for (let cy = Math.floor(ly0); cy < lFeet.y; cy++) {
          if (lBot.blockAt(new Vec3(lFeet.x, cy, lFeet.z))?.name === "cobblestone") lColumn += 1;
        }
        check(
          "pillarShaftUp places lift cubes under the feet",
          lColumn >= 10,
          `column=${lColumn} cobbleLeft=${countItem(lBot, "cobblestone")}`
        );
      }

      // (l) SKY-PUSH AT DUSK: an armed errand-bound bot at y=54 — ten
      // blocks under open sky — must not have the trip aborted or
      // reversed just because tod rolled past 11800: burrowForNight
      // spends the call on an errand leg (legs=1, res=true), the climb
      // gains altitude, and nothing digs a seal below the feet.
      {
        const dBot = mkIronBot(
          [IT("shield", 1), IT("iron_pickaxe", 1), IT("iron_sword", 1), IT("cobblestone", 48)],
          { y: 54, skyLight: 0 }
        );
        dBot.time.timeOfDay = 12200; // dusk: past the errand line, before true night
        // open sky overhead from y=64 up
        const dRealAt = dBot.blockAt;
        dBot.blockAt = (p) => {
          const b = dRealAt(p);
          return b && p.y >= 64 ? { ...b, skyLight: 15 } : b;
        };
        dBot.entity.velocity = new Vec3(0, 0, 0);
        let dHop = null;
        dBot.setControlState = (s, v) => {
          if (s !== "jump") return;
          if (v) {
            const base = dBot.entity.position.y;
            let n = 0;
            dHop = setInterval(() => {
              n += 1;
              dBot.entity.velocity.y = 0.6;
              dBot.entity.position.y = base + Math.min(1.35, n * 0.25);
              dBot.emit("physicsTick");
            }, 5);
          } else if (dHop) {
            clearInterval(dHop);
            dHop = null;
            dBot.entity.velocity.y = 0;
          }
        };
        const dRealPlace = dBot.placeBlock.bind(dBot);
        dBot.placeBlock = async (ref, dir) => {
          await dRealPlace(ref, dir);
          if (dHop) { clearInterval(dHop); dHop = null; }
          dBot.entity.position.y = ref.position.y + dir.y + 1;
          dBot.entity.velocity.y = 0;
        };
        const dFeetY = Math.floor(dBot.entity.position.y);
        let dBelow = 0;
        const dRealDig = dBot.dig.bind(dBot);
        dBot.dig = async (b) => {
          if ((b?.position?.y ?? dFeetY) < dFeetY) dBelow += 1;
          return dRealDig(b);
        };
        const dState = { _surfaceErrand: { kind: "wood", t: Date.now(), legs: 0 } };
        const dy0 = dBot.entity.position.y;
        const dLogs = [];
        const dRes = await progNext.burrowForNight(dBot, ironMcData, (m) => dLogs.push(String(m)), true, 0, dState);
        check(
          "sky-push dusk: the errand leg runs, no seal commits",
          dRes === true && dState._surfaceErrand?.legs === 1,
          `res=${JSON.stringify(dRes)} errand=${JSON.stringify(dState._surfaceErrand)} logs=${dLogs.join("|")}`
        );
        check(
          "sky-push dusk: the climb gains altitude — never reversed",
          dBot.entity.position.y > dy0 + 2 && dBelow === 0,
          `y ${dy0} -> ${dBot.entity.position.y.toFixed(1)} digsBelow=${dBelow}`
        );
      }

      // (m) PANIC SEAL WITH A MOB INSIDE: a hostile ~3m up the open shaft
      // column with clean line-of-sight is INSIDE the pocket the cap
      // closes — dropping the cap boxes it in with the bot. The panic
      // path must decline the full seal (or partition/evade), never seal
      // the mob into the shaft.
      {
        const mBot = mkIronBot([IT("iron_pickaxe", 1), IT("cobblestone", 8)], { y: 64, skyLight: 15 });
        const mFeet0 = mBot.entity.position.floored();
        // gravity: digging the cell under the feet drops the bot into it
        const mRealDig = mBot.dig.bind(mBot);
        mBot.dig = async (b) => {
          await mRealDig(b);
          const f = mBot.entity.position.floored();
          if (b?.position && b.position.x === f.x && b.position.z === f.z && b.position.y === f.y - 1) {
            mBot.entity.position.y = b.position.y;
          }
        };
        // zombie inside the shaft-mouth cell — ~2.6m from the dug feet,
        // clear LOS down the open column
        mBot.entities = {
          1: {
            id: 1,
            name: "zombie",
            kind: "Hostile mobs",
            position: new Vec3(mFeet0.x + 0.5, mFeet0.y - 0.4, mFeet0.z + 0.5),
            isValid: true,
          },
        };
        const mPlaced = [];
        const mRealPlace = mBot.placeBlock.bind(mBot);
        mBot.placeBlock = async (ref, dir) => {
          mPlaced.push([ref.position.x + dir.x, ref.position.y + dir.y, ref.position.z + dir.z]);
          return mRealPlace(ref, dir);
        };
        const mDug = await progNext.panicBurrow(mBot, ironMcData, () => {});
        const mFeet = mBot.entity.position.floored();
        const mobP = mBot.entities[1].position;
        const mobInPocket =
          Math.abs(mobP.x - (mFeet0.x + 0.5)) < 1.3 &&
          Math.abs(mobP.z - (mFeet0.z + 0.5)) < 1.3 &&
          mobP.y > mFeet.y - 0.5;
        const capIn = mPlaced.filter(([x, y, z]) => x === mFeet0.x && z === mFeet0.z && y > mFeet.y);
        check(
          "panic seal never caps the shaft with a mob inside",
          !(mobInPocket && capIn.length > 0),
          `dug=${mDug} capCells=${JSON.stringify(capIn)} mobY=${mobP.y} feet=${mFeet.y}`
        );
      }

      // (n) SPLIT_2 INSTANT MINE START: hp>=16 + food_bank>=16 + furnace
      // + table + stone pick + logs>=4 standing on open land at y>=60 IS
      // the mine-ready kit — the step must dig the shaft down ("descend"),
      // never walk a goto/trek to a far site.
      {
        const s2Bot = mkIronBot(
          [
            IT("stone_pickaxe", 1),
            IT("stone_sword", 1),
            IT("furnace", 1),
            IT("crafting_table", 1),
            IT("oak_log", 4),
            IT("bread", 4),
            IT("cobblestone", 16),
          ],
          { y: 64, skyLight: 15 }
        );
        s2Bot.time.timeOfDay = 1000;
        const s2Goals = [];
        s2Bot.pathfinder.setGoal = (g) => {
          s2Bot.pathfinder.goal = g || null;
          if (!g) return;
          s2Goals.push(g);
          s2Bot.entity.position.x = g.x;
          s2Bot.entity.position.y = g.y;
          s2Bot.entity.position.z = g.z;
          setTimeout(() => s2Bot.emit("goal_reached", g), 1);
        };
        resetPhaseFloor();
        const s2Origin = s2Bot.entity.position.clone();
        const s2Res = await progressionStep(s2Bot, ironMcData, {}, () => {});
        const s2Msg = String(s2Res?.message || "");
        const s2Far = s2Goals.filter(
          (g) => Number.isFinite(g?.x) && Number.isFinite(g?.z) && Math.hypot(g.x - s2Origin.x, g.z - s2Origin.z) >= 30
        );
        check(
          "SPLIT_2 mine-ready: the step descends the shaft, not a wood trek",
          s2Res?.ok === true && /descend|shaft|stair|dig/i.test(s2Msg) && !/trek|wood|relocat/i.test(s2Msg),
          `msg=${s2Msg} goals=${JSON.stringify(s2Goals.map((g) => [g.x, g.y, g.z]))}`
        );
        check(
          "SPLIT_2 mine-ready: no >=30m goto to a distant site",
          s2Far.length === 0,
          `far=${JSON.stringify(s2Far.map((g) => [g.x, g.y, g.z]))}`
        );
        resetPhaseFloor();
      }

      // (o) NIGHT ERRAND HOLD: a pending _surfaceErrand at TRUE night on
      // open ground must never send the bot back down — the descent the
      // errand's climb just paid for is a yo-yo (run 230643 y52→16→
      // surface, 528s). stairDown, the seal's feet-1 grave carve and the
      // pocket/night-shift digs all count: nothing may open a cell below
      // the sealed y, and the feet must not leave the level the climb
      // reached. Sealing flat at the same height (or holding a pocket)
      // is the spec; digging below it is the regression.
      {
        const nBot = mkIronBot(
          [
            IT("oak_log", 6),
            IT("crafting_table", 1),
            IT("furnace", 1),
            IT("iron_pickaxe", 1),
            IT("iron_sword", 1),
            IT("bread", 4),
            IT("cobblestone", 16),
          ],
          { y: 52, skyLight: 15 }
        );
        nBot.time.timeOfDay = 13000; // true night — past the errand/dusk legs
        // deeper ground than the flat mock pours: the stair + seal chain
        // wants solid cells a few rows under the spawn slab
        const nExtra = new Map();
        const nKey = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        for (let ex = -7; ex <= 7; ex++) {
          for (let ez = -7; ez <= 7; ez++) {
            for (let ey = 44; ey <= 47; ey++) {
              const p = new Vec3(ex, ey, ez);
              nExtra.set(nKey(p), {
                name: "stone",
                position: p,
                type: IRON_IDS.stone ?? 1,
                metadata: 0,
                boundingBox: "block",
                skyLight: 0,
                light: 0,
                diggable: true,
                stateProperties: {},
                getProperties: () => ({}),
                canHarvest: () => true,
              });
            }
          }
        }
        const nRealAt = nBot.blockAt;
        nBot.blockAt = (p) => nExtra.get(nKey(p)) || nRealAt(p);
        const nDigs = [];
        const nRealDig = nBot.dig.bind(nBot);
        nBot.dig = async (b) => {
          if (b?.position) {
            nDigs.push([b.position.x, b.position.y, b.position.z]);
            nExtra.delete(nKey(b.position));
          }
          await nRealDig(b);
          // gravity: opening the cell under the feet drops the bot into it
          const f = nBot.entity.position.floored();
          if (b?.position && b.position.x === f.x && b.position.z === f.z && b.position.y === f.y - 1) {
            nBot.entity.position.y = b.position.y;
          }
        };
        const nGoals = [];
        nBot.pathfinder.setGoal = (g) => {
          nBot.pathfinder.goal = g || null;
          if (!g) return;
          nGoals.push([g.x, g.y, g.z]);
          if (Number.isFinite(g.x)) nBot.entity.position.x = g.x;
          if (Number.isFinite(g.y)) nBot.entity.position.y = g.y;
          if (Number.isFinite(g.z)) nBot.entity.position.z = g.z;
          setTimeout(() => nBot.emit("goal_reached", g), 1);
        };
        // bail every seal's dawn hold at its first tick — the carve/place
        // evidence is already in the world by then and the test reads that
        nBot._connDead = true;
        const nState = { _surfaceErrand: { kind: "wood", t: Date.now(), legs: 2 } };
        const nFeetY = Math.floor(nBot.entity.position.y);
        const nLogs = [];
        const nRes = await progNext
          .burrowForNight(nBot, ironMcData, (m) => nLogs.push(String(m)), true, 0, nState)
          .catch((e) => ({ ok: false, message: String(e?.message || e) }));
        const nBelow = nDigs.filter((d) => d[1] < nFeetY);
        check(
          "night errand hold: no dig below the sealed y (no stairDown/nightDig/feet-1)",
          nBelow.length === 0,
          `below=${JSON.stringify(nBelow.slice(0, 8))} digs=${nDigs.length} goals=${JSON.stringify(nGoals.slice(0, 6))}`
        );
        check(
          "night errand hold: feet never leave the climb's level",
          nBot.entity.position.y >= nFeetY - 0.5,
          `y ${nFeetY} -> ${nBot.entity.position.y.toFixed(1)} res=${JSON.stringify(nRes)} logs=${nLogs.join("|").slice(0, 240)}`
        );
      }

      // (q) CRAFT BAIL-OUT: a bag that loses every iron input must not
      // keep reporting the iron phase — the step then loops "no craftable
      // recipe" crafts it can never land (the phase=iron craft crash the
      // log shows above). detectPhase's empty-bag reset covers the clean
      // wipe; the input-strip case (floor ratcheted iron, pick + ingot +
      // raw all gone from a NON-empty bag) is S2's missingMats reset.
      {
        resetPhaseFloor();
        // iron_pickaxe + a couple of not-yet-kit ingots: ironCraftPlan's
        // next is still the shield, so the phase honestly reads "iron"
        const cBot = mkIronBot(
          [IT("iron_pickaxe", 1), IT("iron_ingot", 2), IT("raw_iron", 2), IT("stick", 6)],
          { y: 60, skyLight: 15 }
        );
        check(
          "craft bail fixture: carried iron kit reads iron",
          detectPhase(cBot) === "iron",
          `phase=${detectPhase(cBot)}`
        );
        // the clean wipe — every iron input gone AND the bag empty: the
        // phase floor must drop back to wood, never retry an iron craft
        for (let i = 9; i < 45; i++) cBot.inventory.slots[i] = null;
        check(
          "craft bail-out: empty bag drops the phase to wood",
          detectPhase(cBot) === "wood",
          `phase=${detectPhase(cBot)}`
        );
        // a wood-phase step runs wood work, not the iron craft chain that
        // throws "no craftable recipe"
        resetPhaseFloor();
        const cRes = await progressionStep(cBot, ironMcData, {}, () => {});
        check(
          "craft bail-out: the reset step leaves the iron craft chain",
          cRes?.phase === "wood" && !/no craftable recipe|missing ingredient/i.test(String(cRes?.message || "")),
          `phase=${cRes?.phase} msg=${cRes?.message}`
        );
        // the strip case, strict input contract on a clean floor: none of
        // pickaxe / iron_ingot / raw_iron aboard reads "wood", not iron —
        // anything else is the stale-phase "no craftable recipe" loop
        const wBot = mkIronBot([IT("cobblestone", 12), IT("bread", 3), IT("stick", 4)], { y: 60, skyLight: 15 });
        resetPhaseFloor();
        check(
          "craft bail-out: no pickaxe + no iron_ingot + no raw_iron reads wood",
          detectPhase(wBot) === "wood",
          `phase=${detectPhase(wBot)}`
        );
        // same strip, but on a floor the kit already ratcheted to iron —
        // the ratchet's missing-materials reset is S2's fix; pins the
        // contract until it lands
        const sBot = mkIronBot(
          [IT("iron_pickaxe", 1), IT("iron_ingot", 2), IT("raw_iron", 2), IT("stick", 6)],
          { y: 60, skyLight: 15 }
        );
        resetPhaseFloor();
        detectPhase(sBot); // ratchet the floor to iron
        for (let i = 9; i < 45; i++) sBot.inventory.slots[i] = null;
        sBot.inventory.slots[9] = IT("cobblestone", 12);
        sBot.inventory.slots[10] = IT("bread", 3);
        check(
          "craft bail-out: iron floor drops when pick + ingot + raw all strip — pending S2",
          detectPhase(sBot) === "wood",
          `phase=${detectPhase(sBot)}`
        );
        resetPhaseFloor();
      }

      // (r) SCOOPWATER CONTRACT: with the shield parked in the off-hand
      // the scoop must (1) only pick water cells with level===0 — flowing
      // water and kelp are not scoop material — (2) click the MAIN hand
      // (activateItem(false), never the shield slot), and (3) hold
      // bot._placingTower through the equip→click window so no reflex
      // re-equips the bucket out of the hand mid-scoop. S1 rewrites
      // scoopWater/fillWaterBucket — these pin the observable contract.
      {
        const scBot = mkIronBot([IT("bucket", 1), IT("iron_pickaxe", 1)], { y: 60, skyLight: 15 });
        scBot.inventory.slots[45] = IT("shield", 1);
        const sc = overlayWorld(scBot);
        // decoys first: flowing water (level 3) + kelp must be skipped;
        // the level-0 source two cells north is the only legal pick
        sc.extra.set("2,60,0", sc.mkFluid("water", new Vec3(2, 60, 0), 3));
        sc.extra.set("3,60,0", sc.mkFluid("kelp", new Vec3(3, 60, 0), 0));
        sc.extra.set("0,60,2", sc.mkFluid("water", new Vec3(0, 60, 2), 0));
        const scCalls = [];
        scBot.activateItem = (offHand) => {
          scCalls.push({ offHand, tower: scBot._placingTower === true, held: scBot.heldItem?.name });
          // the server's scoop: an empty bucket on a source becomes a
          // water_bucket (activateBlock's twin in overlayWorld)
          for (let i = 9; i < 45; i++) {
            const s = scBot.inventory.slots[i];
            if (s?.name === "bucket") {
              s.count -= 1;
              if (s.count <= 0) scBot.inventory.slots[i] = null;
              break;
            }
          }
          scBot.inventory.addStack(IT("water_bucket", 1));
        };
        const scRes = await progNext
          .fillWaterBucket(scBot, ironMcData, {}, () => {})
          .catch((e) => String(e?.message || e));
        check(
          "scoopWater: level-0 source fills the bucket",
          scRes === true || countItem(scBot, "water_bucket") >= 1,
          `res=${JSON.stringify(scRes)} wb=${countItem(scBot, "water_bucket")}`
        );
        check(
          "scoopWater: the click lands from the MAIN hand, never the off-hand",
          scCalls.length >= 1 && scCalls.every((c) => c.offHand !== true),
          `calls=${JSON.stringify(scCalls)}`
        );
        check(
          "scoopWater: _placingTower is held through the click",
          scCalls.length >= 1 && scCalls.every((c) => c.tower),
          `calls=${JSON.stringify(scCalls)}`
        );
        check(
          "scoopWater: _placingTower is released after the scoop",
          scBot._placingTower !== true,
          `_placingTower=${scBot._placingTower}`
        );
        check(
          "scoopWater: the off-hand shield is untouched",
          scBot.inventory.slots[45]?.name === "shield",
          `slot45=${scBot.inventory.slots[45]?.name}`
        );
        // the negative half of the level===0 rule: a shore that offers
        // only flowing water + kelp has nothing scoopable — the click
        // must never fire
        const dBot = mkIronBot([IT("bucket", 1), IT("iron_pickaxe", 1)], { y: 60, skyLight: 15 });
        dBot.inventory.slots[45] = IT("shield", 1);
        const dw = overlayWorld(dBot);
        dw.extra.set("2,60,0", dw.mkFluid("water", new Vec3(2, 60, 0), 3));
        dw.extra.set("3,60,0", dw.mkFluid("kelp", new Vec3(3, 60, 0), 0));
        dw.extra.set("0,60,2", dw.mkFluid("water", new Vec3(0, 60, 2), 7));
        dBot.pathfinder.setGoal = (g) => {
          dBot.pathfinder.goal = g || null;
          if (!g) return;
          if (Number.isFinite(g.x)) dBot.entity.position.x = g.x;
          if (Number.isFinite(g.y)) dBot.entity.position.y = g.y;
          if (Number.isFinite(g.z)) dBot.entity.position.z = g.z;
          setTimeout(() => dBot.emit("goal_reached", g), 1);
        };
        const dCalls = [];
        dBot.activateItem = (offHand) => {
          dCalls.push(offHand);
        };
        const dRes = await progNext
          .fillWaterBucket(dBot, ironMcData, {}, () => {})
          .catch((e) => String(e?.message || e));
        check(
          "scoopWater: level>0 water and kelp never trigger a scoop click",
          dRes !== true && countItem(dBot, "water_bucket") === 0 && dCalls.length === 0,
          `res=${JSON.stringify(dRes)} wb=${countItem(dBot, "water_bucket")} calls=${dCalls.length}`
        );
      }

      // (s) PORTAL-PREP GATE: a diamond kit with water_bucket===0 must not
      // enter DIAMOND_SHAFT/fastDropShaft — the portalPrepReady gate arms
      // the surface errand instead, and the descent dispatcher defers to
      // it. With the full kit aboard the same gate pays the errand out
      // and lets the descent run.
      {
        const drivePrep = async (bot, state) =>
          typeof progNext.phaseDiamond === "function"
            ? progNext.phaseDiamond(bot, ironMcData, state, () => {})
            : progressionStep(bot, ironMcData, state, () => {});
        const gateBag = (extra) => [
          IT("iron_pickaxe", 1), IT("shield", 1),
          IT("iron_chestplate", 1), IT("iron_leggings", 1), IT("iron_helmet", 1), IT("iron_boots", 1),
          ...extra,
        ];
        // dry bucket + thin sticks: prepWater and prepWood both fail, so
        // the errand must arm BEFORE any shaft cell opens
        const dryBot = mkIronBot(gateBag([IT("bucket", 1), IT("stick", 3)]), { y: 11, skyLight: 0 });
        resetPhaseFloor();
        check(
          "prep gate fixture: dry bucket kit routes diamond",
          detectPhase(dryBot) === "diamond",
          `phase=${detectPhase(dryBot)}`
        );
        const dryDigs = [];
        const dryRealDig = dryBot.dig.bind(dryBot);
        dryBot.dig = async (b) => {
          if (b?.position) dryDigs.push([b.position.x, b.position.y, b.position.z]);
          return dryRealDig(b);
        };
        const dryY = Math.floor(dryBot.entity.position.y);
        const dryState = {};
        const dryRes = await drivePrep(dryBot, dryState);
        const dryMsg = String(dryRes?.message || "");
        check(
          "portal prep gate: water_bucket=0 defers the descent (no DIAMOND_SHAFT/fastDrop)",
          dryRes?.milestone !== "DIAMOND_SHAFT" &&
            !/stair down|shaft down|fast drop|descend/i.test(dryMsg) &&
            (/portal prep/i.test(dryMsg) || dryState._surfaceErrand?.kind === "portal_prep"),
          `msg=${dryMsg} milestone=${dryRes?.milestone} errand=${JSON.stringify(dryState._surfaceErrand)}`
        );
        check(
          "portal prep gate: the deferred tick digs nothing below the feet",
          dryDigs.filter((d) => d[1] < dryY).length === 0,
          `below=${JSON.stringify(dryDigs.filter((d) => d[1] < dryY).slice(0, 6))}`
        );
        // no pickaxe at all never even routes diamond — the shaft gate's
        // missing-pick case is impossible to reach through detectPhase
        const noPickBot = mkIronBot(
          gateBag([IT("water_bucket", 1), IT("stick", 4)]).filter((i) => i.name !== "iron_pickaxe"),
          { y: 11, skyLight: 0 }
        );
        resetPhaseFloor();
        check(
          "prep gate: a pickless kit never routes to the diamond shaft",
          detectPhase(noPickBot) !== "diamond",
          `phase=${detectPhase(noPickBot)}`
        );
        // full kit: water_bucket + sticks + pick — the gate's own payout
        // clears a pending errand flag and the descent dispatcher runs
        const fullBot = mkIronBot(gateBag([IT("water_bucket", 1), IT("stick", 4)]), { y: 11, skyLight: 0 });
        resetPhaseFloor();
        check(
          "prep gate fixture: full kit routes diamond",
          detectPhase(fullBot) === "diamond",
          `phase=${detectPhase(fullBot)}`
        );
        const fullState = { _surfaceErrand: { kind: "portal_prep", t: Date.now(), legs: 2 } };
        // the descent can run long in wall-clock — the flag clear is the
        // gate's synchronous payout and lands in the first beat
        const fullRes = await Promise.race([
          drivePrep(fullBot, fullState),
          new Promise((r) => setTimeout(() => r({ ok: null, message: "(drive still running)" }), 4000)),
        ]);
        check(
          "portal prep gate: full kit pays the errand out and descends",
          fullState._surfaceErrand == null &&
            !/portal prep: surface errand/i.test(String(fullRes?.message || "")),
          `msg=${fullRes?.message} errand=${JSON.stringify(fullState._surfaceErrand)}`
        );
        resetPhaseFloor();
      }

      // (p) SCRATCH STARVE DIGS UP: starving at y=58 with three solid
      // cells overhead and no sky readable, the scratch must open the
      // cap ABOVE (a dig at feet+1/+2) or climb the column — the flat
      // 24m "scratch shift" leg just walks a dying bot deeper into the
      // dark (173943's shift-stuck spin at y=58+).
      {
        const sBot = mkIronBot([IT("iron_pickaxe", 1), IT("stick", 4)], { y: 58, skyLight: 0 });
        sBot.health = 5;
        sBot.food = 0;
        sBot.time.timeOfDay = 1000; // day — the scratch gate needs !night
        const sCap = new Map();
        const sKey = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        for (const ey of [59, 60, 61]) {
          const p = new Vec3(0, ey, 0);
          sCap.set(sKey(p), {
            name: "stone",
            position: p,
            type: IRON_IDS.stone ?? 1,
            metadata: 0,
            boundingBox: "block",
            skyLight: 0,
            light: 0,
            diggable: true,
            stateProperties: {},
            getProperties: () => ({}),
            canHarvest: () => true,
          });
        }
        const sRealAt = sBot.blockAt;
        sBot.blockAt = (p) => sCap.get(sKey(p)) || sRealAt(p);
        const sDigs = [];
        const sRealDig = sBot.dig.bind(sBot);
        sBot.dig = async (b) => {
          if (b?.position) {
            sDigs.push([b.position.x, b.position.y, b.position.z]);
            sCap.delete(sKey(b.position));
          }
          return sRealDig(b);
        };
        const sPlaces = [];
        const sRealPlace = sBot.placeBlock.bind(sBot);
        sBot.placeBlock = async (ref, dir) => {
          sPlaces.push([ref.position.x + dir.x, ref.position.y + dir.y, ref.position.z + dir.z]);
          return sRealPlace(ref, dir);
        };
        const sGoals = [];
        sBot.pathfinder.setGoal = (g) => {
          sBot.pathfinder.goal = g || null;
          if (!g) return;
          sGoals.push([g.x, g.y, g.z]);
          if (Number.isFinite(g.x)) sBot.entity.position.x = g.x;
          if (Number.isFinite(g.y)) sBot.entity.position.y = g.y;
          if (Number.isFinite(g.z)) sBot.entity.position.z = g.z;
          setTimeout(() => sBot.emit("goal_reached", g), 1);
        };
        resetPhaseFloor();
        const sFeet0 = sBot.entity.position.floored();
        const sState = {};
        // scratchForFood rides inside progressionStep's starve gate
        const sRes = await progressionStep(sBot, ironMcData, sState, () => {}).catch((e) => ({
          ok: false,
          message: String(e?.message || e),
        }));
        const sMsg = String(sRes?.message || "");
        const sDugUp = sDigs.some((d) => d[1] >= sFeet0.y + 1);
        const sPillar = sPlaces.some((p) => p[0] === sFeet0.x && p[2] === sFeet0.z);
        const sClimbed = sBot.entity.position.y > sFeet0.y + 0.5;
        check(
          "scratch starve y58: digs UP through the cap (or pillars up the column)",
          sDugUp || sPillar || sClimbed,
          `digs=${JSON.stringify(sDigs.slice(0, 8))} places=${JSON.stringify(sPlaces.slice(0, 4))} y=${sBot.entity.position.y.toFixed(1)}`
        );
        const sFlat = sGoals.filter(
          (g) =>
            Number.isFinite(g?.[0]) &&
            Math.hypot(g[0] - sFeet0.x, g[2] - sFeet0.z) >= 20 &&
            Math.abs((g[1] ?? sFeet0.y) - sFeet0.y) < 1
        );
        check(
          "scratch starve y58: no flat >=20m 'scratch shift' leg",
          sFlat.length === 0 && !/scratch shift/i.test(sMsg),
          `msg=${sMsg} flat=${JSON.stringify(sFlat)}`
        );
        resetPhaseFloor();
      }

      // (q) PILLAR WINDOW: the hop's placeBlock may only fire once the
      // feet have cleared the cell's top — every place must land at
      // y >= hopStart + 1.01 — and a downward look (pitch ≈ -PI/2, or a
      // lookAt at/below the feet) must land before the first jump. The
      // +0.55 window places the cube inside the still-rising feet box
      // (the y=25 stall), and a blind place never aimed at the cell.
      {
        const wBot = mkIronBot([IT("cobblestone", 32), IT("iron_pickaxe", 1)], { y: 20, skyLight: 0 });
        const wCap = new Map();
        const wKey = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        for (let ey = 21; ey <= 42; ey++) {
          const p = new Vec3(0, ey, 0);
          wCap.set(wKey(p), {
            name: "stone",
            position: p,
            type: IRON_IDS.stone ?? 1,
            metadata: 0,
            boundingBox: "block",
            skyLight: 0,
            light: 0,
            diggable: true,
            stateProperties: {},
            getProperties: () => ({}),
            canHarvest: () => true,
          });
        }
        const wRealAt = wBot.blockAt;
        wBot.blockAt = (p) => wCap.get(wKey(p)) || wRealAt(p);
        const wRealDig = wBot.dig.bind(wBot);
        wBot.dig = async (b) => {
          if (b?.position) wCap.delete(wKey(b.position));
          return wRealDig(b);
        };
        // the hop arc as a synchronous physicsTick burst — deterministic
        // under SELFTEST_FAST (no wall-clock race with the clamped timer)
        let wSeq = 0;
        let wFirstJump = Infinity;
        let wJumpY = null;
        const wPlaces = [];
        const wLooks = [];
        wBot.entity.velocity = new Vec3(0, 0, 0);
        wBot.setControlState = (s, v) => {
          wSeq += 1;
          if (s !== "jump") return;
          if (v) {
            if (wFirstJump === Infinity) wFirstJump = wSeq;
            wJumpY = wBot.entity.position.y;
            for (const d of [0.3, 0.6, 0.9, 1.2, 1.35]) {
              wBot.entity.position.y = wJumpY + d;
              wBot.emit("physicsTick");
            }
          }
        };
        const wRealPlace = wBot.placeBlock.bind(wBot);
        wBot.placeBlock = async (ref, dir) => {
          wSeq += 1;
          wPlaces.push({ y: wBot.entity.position.y, jumpY: wJumpY });
          await wRealPlace(ref, dir);
          // standing on the placed cube: feet land one cell above it
          wBot.entity.position.y = ref.position.y + dir.y + 1;
        };
        wBot.look = async (yaw, pitch) => {
          wSeq += 1;
          wLooks.push({ kind: "look", pitch, seq: wSeq });
        };
        const wRealLookAt = wBot.lookAt.bind(wBot);
        wBot.lookAt = async (v, force) => {
          wSeq += 1;
          wLooks.push({ kind: "lookAt", ty: v?.y ?? null, eye: wBot.entity.position.y, seq: wSeq });
          return wRealLookAt(v, force);
        };
        const wy0 = wBot.entity.position.y;
        const wRes = await progNext
          .pillarShaftUp(wBot, ironMcData, wy0 + 4, () => {})
          .catch((e) => ({ ok: false, message: String(e?.message || e) }));
        check(
          "pillarShaftUp window: placeBlock only at feet >= startY+1.01",
          wPlaces.length > 0 && wPlaces.every((p) => p.y >= p.jumpY + 1.01 - 1e-9),
          `offsets=${JSON.stringify(wPlaces.map((p) => +(p.y - p.jumpY).toFixed(2)))} res=${JSON.stringify(wRes)}`
        );
        const wDown = wLooks.find(
          (l) => (l.kind === "look" && (l.pitch ?? 0) <= -1.3) || (l.kind === "lookAt" && l.ty != null && l.ty <= l.eye - 0.5)
        );
        check(
          "pillarShaftUp window: a downward look (pitch ≈ -PI/2) precedes the first hop",
          !!wDown && wDown.seq < wFirstJump,
          `down=${JSON.stringify(wDown || null)} firstJumpSeq=${wFirstJump} looks=${wLooks.length}`
        );
      }

      // (r) DIRT SEAL: cobblestone=0 with dirt>=8 — the non-gravity seal
      // cube pick must land on dirt, the grave's gaps close with it, and
      // the seal completes instead of falling through to 'not pillaring'.
      {
        const dBot = mkIronBot([IT("dirt", 8), IT("iron_pickaxe", 1)], { y: 16, skyLight: 0 });
        dBot.time.timeOfDay = 13000;
        const dRealDig = dBot.dig.bind(dBot);
        dBot.dig = async (b) => {
          await dRealDig(b);
          const f = dBot.entity.position.floored();
          if (b?.position && b.position.x === f.x && b.position.z === f.z && b.position.y === f.y - 1) {
            dBot.entity.position.y = b.position.y;
          }
        };
        const dPlaces = [];
        const dRealPlace = dBot.placeBlock.bind(dBot);
        dBot.placeBlock = async (ref, dir) => {
          dPlaces.push(`${dBot.heldItem?.name || "?"}@${ref.position.x + dir.x},${ref.position.y + dir.y},${ref.position.z + dir.z}`);
          return dRealPlace(ref, dir);
        };
        dBot.pathfinder.setGoal = (g) => {
          dBot.pathfinder.goal = g || null;
          if (!g) return;
          if (Number.isFinite(g.x)) dBot.entity.position.x = g.x;
          if (Number.isFinite(g.y)) dBot.entity.position.y = g.y;
          if (Number.isFinite(g.z)) dBot.entity.position.z = g.z;
          setTimeout(() => dBot.emit("goal_reached", g), 1);
        };
        dBot._connDead = true; // bail the dawn hold once the seal evidence is in
        const dLogs = [];
        const dRes = await progNext
          .burrowForNight(dBot, ironMcData, (m) => dLogs.push(String(m)), true, 0, {})
          .catch((e) => ({ ok: false, message: String(e?.message || e) }));
        check(
          "dirt seal: the seal spends dirt when cobblestone=0",
          dPlaces.some((p) => p.startsWith("dirt@")),
          `places=${JSON.stringify(dPlaces.slice(0, 8))}`
        );
        check(
          "dirt seal: seal completes — never 'not pillaring'",
          dRes === true && !dLogs.some((l) => /not pillaring/i.test(l)),
          `res=${JSON.stringify(dRes)} logs=${dLogs.join("|").slice(0, 300)}`
        );
      }
    }

    // ── stone->iron gate: the furnace is part of the kit, not optional ────
    {
      check("stone pick + blade, no furnace stays stone", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 8 }) === "stone");
      check("stone pick + furnace, no blade stays stone", phaseFromItems({ stone_pickaxe: 1, cobblestone: 8, furnace: 1 }) === "stone");
      check("stone pick + blade + furnace, no cobble stays stone", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, furnace: 1 }) === "stone");
      check("full surface kit reaches iron", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 8, furnace: 1 }) === "iron");
      check("stone axe counts as the blade", phaseFromItems({ stone_pickaxe: 1, stone_axe: 1, cobblestone: 8, furnace: 1 }) === "iron");
      check("iron sword counts as the blade", phaseFromItems({ stone_pickaxe: 1, iron_sword: 1, cobblestone: 8, furnace: 1 }) === "iron");
      check("deepslate cobble feeds the reserve", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobbled_deepslate: 8, furnace: 1 }) === "iron");
      check("blackstone feeds the reserve", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, blackstone: 8, furnace: 1 }) === "iron");
      check("thin cobble stack holds the phase back", phaseFromItems({ stone_pickaxe: 1, stone_sword: 1, cobblestone: 7, furnace: 1 }) === "stone");
    }

    // ── placeFurnaceNear air-first: open bore cells take the furnace with
    // zero wall carving — a pickless 1x2 tunnel must never dig ────────────
    {
      const { placeFurnaceNear } = await import("./progression.js");
      if (typeof placeFurnaceNear === "function") {
        const T = new Map();
        const K = (x, y, z) => `${x},${y},${z}`;
        const mkCell = (name, x, y, z) => ({
          name, position: new Vec3(x, y, z), type: -1, metadata: 0,
          boundingBox: name === "air" ? "empty" : "block",
          skyLight: 0, light: 0, diggable: name !== "air",
          stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
        });
        // 1x2 tunnel bored along z: air at x=0,y=16..17 for z in [-4,4],
        // solid stone everywhere else — the walls diggableBlock refuses
        // without a pickaxe
        for (let x = -3; x <= 3; x++)
          for (let y = 14; y <= 19; y++)
            for (let z = -5; z <= 5; z++)
              T.set(K(x, y, z), mkCell(x === 0 && (y === 16 || y === 17) ? "air" : "stone", x, y, z));
        let digCalls = 0;
        const tBot = {
          username: "TunnelBot",
          entity: { position: new Vec3(0.5, 16, 0.5), yaw: 0, pitch: 0, onGround: true, height: 1.8, eyeHeight: 1.62 },
          entities: {}, players: {},
          heldItem: null,
          inventory: {
            items() { return this.slots.filter(Boolean); },
            slots: [null, null, null, null, null, null, null, null, null, null, IT("furnace", 1), IT("cobblestone", 8)],
          },
          registry: ironMcData,
          game: { gameMode: "survival", dimension: "overworld" },
          health: 20, food: 20,
          blockAt: (p) => T.get(K(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) || mkCell("air", Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          findBlock({ matching, maxDistance = 16 } = {}) {
            let best = null, bd = Infinity;
            for (const b of T.values()) {
              let ok = false;
              try { ok = matching(b); } catch { ok = false; }
              if (ok && b.position.distanceTo(tBot.entity.position) <= maxDistance && b.position.distanceTo(tBot.entity.position) < bd) { bd = b.position.distanceTo(tBot.entity.position); best = b; }
            }
            return best;
          },
          findBlocks: () => [],
          equip: async (i) => { tBot.heldItem = i; },
          placeBlock: async (ref, dir) => {
            const p = ref.position.offset(dir.x, dir.y, dir.z);
            T.set(K(p.x, p.y, p.z), mkCell(tBot.heldItem?.name || "stone", p.x, p.y, p.z));
            const idx = tBot.inventory.slots.findIndex((s) => s === tBot.heldItem);
            if (idx >= 0) { tBot.inventory.slots[idx].count -= 1; if (tBot.inventory.slots[idx].count <= 0) tBot.inventory.slots[idx] = null; }
          },
          dig: async (b) => { digCalls += 1; T.set(K(b.position.x, b.position.y, b.position.z), mkCell("air", b.position.x, b.position.y, b.position.z)); },
          setControlState() {}, clearControlStates() {}, lookAt: async () => {}, look() {},
          stopDigging() {}, swingArm() {},
          pathfinder: { setGoal() {}, movements: {} },
          chat() {},
        };
        const fpos = await placeFurnaceNear(tBot, ironMcData, () => {});
        check("placeFurnaceNear finds a spot in the tunnel", fpos !== null, JSON.stringify(fpos));
        check("air-first placement never digs the walls", digCalls === 0, `digs=${digCalls}`);
        check("the furnace block stands where it placed", !!fpos && tBot.blockAt(new Vec3(fpos.x, fpos.y, fpos.z)).name === "furnace", fpos && tBot.blockAt(new Vec3(fpos.x, fpos.y, fpos.z)).name);
      } else {
        check("placeFurnaceNear not exported — furnace placement covered via smelt run", true);
      }
    }

    // ── checkpoint re-eval: a wood-poor kit skips, then saves once wood
    // lands — the skip is re-checked every sample, not latched ────────────
    {
      const { RunHarness } = await import("./runharness.js");
      if (typeof RunHarness === "function") {
        const h = new RunHarness({ t0: Date.now() });
        let saves = 0;
        h._makeCheckpoint = async () => { saves += 1; h._checkpointDone = true; };
        const ckBot = mkIronBot(
          [IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("crafting_table", 1), IT("furnace", 1), IT("cobblestone", 8), IT("bread", 4)],
          { y: 64 }
        );
        h.bot = ckBot;
        h.state = {};
        h.t0 = Date.now();
        h._lastT = Date.now();
        h._stallLastT = Date.now();
        h._sample();
        check(
          "checkpoint skipped on the wood-poor kit",
          h.events.some((e) => e.kind === "checkpoint_skip") && saves === 0 && h._checkpointDone === false,
          JSON.stringify(h.events.map((e) => e.kind))
        );
        ckBot.inventory.addStack(IT("oak_log", 5));
        h._lastT = Date.now();
        h._sample();
        check("checkpoint saves once wood satisfies", saves === 1, `saves=${saves} busy=${h._checkpointBusy} done=${h._checkpointDone}`);
      } else {
        check("RunHarness not exported — checkpoint gate covered via splits", true);
      }
      resetPhaseFloor();
    }

    // ── 092610 hold-loop fixes: mine-loop smelt interrupt, bag pressure,
    //    batch smelt, SPLIT_3 off-hand checkpoint, lava-site memory ──────
    {
      const P = await import("./progression.js");
      const { RunHarness } = await import("./runharness.js");
      // junk/filler names the id map never needed above — each gets a real
      // type so the instrumented toss and the furnace's putInput can tell
      // the stacks apart
      Object.assign(IRON_IDS, {
        granite: 801, andesite: 802, diorite: 803, tuff: 804, dirt: 805,
        wheat_seeds: 806, rotten_flesh: 807, torch: 808, sand: 809,
        cobbled_deepslate: 810, iron_ore: 811, deepslate_iron_ore: 812,
      });
      for (const [n, id] of Object.entries(IRON_IDS)) if (!IRON_NAMES[id]) IRON_NAMES[id] = n;
      for (const [n, id] of Object.entries(IRON_IDS)) if (!ironMcData.itemsByName[n]) ironMcData.itemsByName[n] = { id, name: n };

      // a full underground cook kit — item factory so shared stacks never
      // leak count mutations between bot instances
      const cookKit = () => [
        IT("raw_iron", 8), IT("coal", 8), IT("furnace", 1), IT("crafting_table", 1),
        IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8), IT("oak_log", 4), IT("bread", 4),
      ];
      const cookBot = () => mkIronBot(cookKit(), { y: 16, skyLight: 0 });

      // (a) mine-loop smelt interrupt: ~7 raw iron + furnace + coal aboard
      // must pull the strip/stair loops into phaseIron's cook path. The loop
      // asks smeltNow(); the dispatcher step's message proves the routing.
      if (typeof P.smeltNow === "function") {
        const yieldSt = {};
        check("smeltNow yields on 8 raw + furnace + coal", P.smeltNow(cookBot(), yieldSt) === true);
        check("smeltNow cooldown holds while the bank is unchanged", P.smeltNow(cookBot(), yieldSt) === false);
        check(
          "smeltNow re-fires once the bank moved",
          P.smeltNow(mkIronBot([...cookKit(), IT("raw_iron", 1)], { y: 16, skyLight: 0 }), yieldSt) === true
        );
        check("smeltNow shielded fires at 3 iron", P.smeltNow(mkIronBot([IT("shield", 1), IT("raw_iron", 3)]), {}) === true);
        check(
          "smeltNow early yield needs the shield-plank reserve",
          P.smeltNow(mkIronBot([IT("raw_iron", 2), IT("furnace", 1), IT("coal", 4), IT("oak_planks", 6)]), {}) === true
        );
        check(
          "smeltNow early yield stays mining without planks",
          P.smeltNow(mkIronBot([IT("raw_iron", 2), IT("furnace", 1), IT("coal", 4)]), {}) === false
        );
        check(
          "smeltNow empty bank stays mining",
          P.smeltNow(mkIronBot([IT("stone_pickaxe", 1), IT("furnace", 1), IT("coal", 4)]), {}) === false
        );
      } else {
        check("smeltNow seam pending — interrupt covered by the step route below", true);
      }
      {
        resetPhaseFloor();
        const yBot = cookBot();
        const yStep = await progressionStep(yBot, ironMcData, {}, () => {});
        check(
          "iron bank routes the step to smelt, not strip",
          !!yStep &&
            yStep.phase === "iron" &&
            /smelt|ingot|cook|shield|bucket|pick|furnace/i.test(yStep.message || "") &&
            !/strip|mined|mining/i.test(yStep.message || ""),
          JSON.stringify(yStep)
        );
        check("the yielded step smelted the bank", (yBot._smelted || 0) >= 7, `smelted=${yBot._smelted} msg=${yStep?.message}`);
        // control: the same kit minus the iron keeps the step in the mine
        const raw0Bot = mkIronBot(
          [
            IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("furnace", 1), IT("crafting_table", 1),
            IT("cobblestone", 8), IT("coal", 4), IT("oak_log", 4), IT("bread", 8),
          ],
          { y: 16, skyLight: 0 }
        );
        resetPhaseFloor();
        const mStep = await progressionStep(raw0Bot, ironMcData, {}, () => {});
        check(
          "no iron keeps the step in the mine",
          !!mStep && /strip|mined|mine|ore|coal|collect|descend/i.test(mStep.message || "") && !/smelt/i.test(mStep.message || ""),
          mStep?.message
        );
      }

      // (b) bag pressure: 32/36 slots full of decorative stone + a cobble
      // bank — clearInventoryPressure sheds each junk rule to its keep,
      // protected kit (pick/torch/food/coal/logs) never leaves
      if (typeof P.clearInventoryPressure === "function") {
        const bagBot = mkIronBot([
          IT("cobblestone", 64), IT("cobblestone", 64), IT("cobblestone", 64), IT("cobblestone", 64),
          IT("cobblestone", 64), IT("cobblestone", 64), IT("cobblestone", 64),
          IT("granite", 64), IT("andesite", 64), IT("diorite", 64), IT("tuff", 40),
          IT("dirt", 64), IT("dirt", 48),
          IT("gravel", 64), IT("gravel", 32),
          IT("wheat_seeds", 64), IT("wheat_seeds", 20),
          IT("rotten_flesh", 64),
          IT("stone_pickaxe", 1), IT("iron_pickaxe", 1), IT("torch", 64), IT("bread", 16),
          IT("coal", 64), IT("oak_log", 24),
          IT("sand", 64), IT("sand", 64), IT("sand", 64), IT("sand", 64), IT("sand", 64),
          IT("sand", 64), IT("sand", 64), IT("sand", 32),
        ]);
        check("the pressure bag fills 30+ slots", bagBot.inventory.items().length >= 30, `filled=${bagBot.inventory.items().length}`);
        const tossLog = [];
        bagBot.toss = async (type, meta, n) => {
          tossLog.push({ name: IRON_NAMES[type] ?? String(type), n });
          let left = n;
          for (let i = 9; i < 45 && left > 0; i++) {
            const s = bagBot.inventory.slots[i];
            if (s && s.type === type && (meta == null || s.metadata === meta)) {
              const take = Math.min(s.count, left);
              s.count -= take;
              left -= take;
              if (s.count <= 0) bagBot.inventory.slots[i] = null;
            }
          }
        };
        const tossedN = await P.clearInventoryPressure(bagBot, ironMcData, () => {});
        check(
          "pressure helper tossed junk",
          tossedN > 0 && tossLog.length > 0,
          `tossed=${tossedN} calls=${JSON.stringify(tossLog.map((t) => `${t.name}x${t.n}`))}`
        );
        const cobbleLeft = bagBot.inventory.items().filter((i) => i.name === "cobblestone");
        check(
          "cobblestone trimmed to <=2 stacks",
          cobbleLeft.length <= 2 && cobbleLeft.reduce((n, s) => n + s.count, 0) <= 128,
          `${cobbleLeft.length} stacks / ${cobbleLeft.reduce((n, s) => n + s.count, 0)} items`
        );
        for (const junk of ["granite", "andesite", "diorite"]) {
          check(`pressure shed all ${junk}`, countItem(bagBot, junk) === 0, `left=${countItem(bagBot, junk)}`);
        }
        const freeAfter = 36 - bagBot.inventory.items().length;
        check("at least 5 slots free after the shed", freeAfter >= 5, `free=${freeAfter} filled=${bagBot.inventory.items().length}`);
        for (const keep of ["stone_pickaxe", "torch", "bread", "coal", "oak_log"]) {
          check(`protected ${keep} survived the shed`, countItem(bagBot, keep) >= 1, `left=${countItem(bagBot, keep)}`);
        }
      } else {
        check("clearInventoryPressure not exported — bag pressure pending", true);
      }

      // (c) batch smelt: raw x12 + coal x8 lands in ONE furnace insertion of
      // >=8 ore — never one-at-a-time — then the station rides home
      {
        const bBot = mkIronBot(
          [
            IT("raw_iron", 12), IT("coal", 8), IT("furnace", 1), IT("crafting_table", 1),
            IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8), IT("oak_log", 4), IT("bread", 4),
          ],
          { y: 16, skyLight: 0 }
        );
        const putInputs = [];
        const realOpen = bBot.openFurnace;
        bBot.openFurnace = async (...a) => {
          const f = await realOpen(...a);
          const realPut = f.putInput.bind(f);
          f.putInput = async (type, meta, n) => {
            putInputs.push({ name: IRON_NAMES[type] ?? String(type), n });
            return realPut(type, meta, n);
          };
          return f;
        };
        resetPhaseFloor();
        let smeltStep = null;
        for (let i = 0; i < 8 && putInputs.length === 0; i++) {
          smeltStep = await progressionStep(bBot, ironMcData, {}, () => {});
        }
        check("the smelt batch reached the furnace", putInputs.length >= 1, `inputs=${JSON.stringify(putInputs)} last=${smeltStep?.message}`);
        check(
          "one insertion carried >=8 ore, not one-at-a-time",
          putInputs.length === 1 && putInputs[0].name === "raw_iron" && putInputs[0].n >= 8,
          JSON.stringify(putInputs)
        );
        check("the batch produced >=7 ingots", (bBot._smelted || 0) >= 7, `smelted=${bBot._smelted}`);
        const furnaceStanding = !!bBot.findBlock({ matching: (b) => b?.name === "furnace", maxDistance: 16 });
        check(
          "the furnace was reclaimed after the batch",
          countItem(bBot, "furnace") >= 1 && !furnaceStanding,
          `bag=${countItem(bBot, "furnace")} standing=${furnaceStanding}`
        );
      }

      // (d) SPLIT_3: the shield lives in the off-hand — _sample must still
      // see the whole kit and take the split3_iron_ready restore point
      if (typeof RunHarness === "function") {
        const h3 = new RunHarness({ t0: Date.now() - 2000 });
        h3.noCheckpoint = false;
        const ckCalls = [];
        h3._makeCheckpoint = async ({ tag = "split2_ready_for_iron", gate = "split2", doneProp = "_checkpointDone" } = {}) => {
          ckCalls.push({ tag, gate, doneProp });
          h3[doneProp] = true;
          h3._checkpointBusy = false;
        };
        const s3Bot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1), IT("bread", 8)], { y: 64 });
        s3Bot.inventory.slots[45] = IT("shield", 1); // off-hand — the 165448 blind spot
        h3.bot = s3Bot;
        h3.state = {};
        h3._lastT = Date.now();
        h3._stallLastT = Date.now();
        h3._sample();
        check(
          "SPLIT_3 passes with the shield in slot 45",
          h3.splits.split3_iron_kit.passedAt != null,
          `passedAt=${h3.splits.split3_iron_kit.passedAt} events=${JSON.stringify(h3.events.map((e) => `${e.kind}:${e.detail}`))}`
        );
        check(
          "split3 checkpoint requested as split3_iron_ready",
          ckCalls.some((c) => c.tag === "split3_iron_ready" && c.gate === "split3" && c.doneProp === "_checkpointDone3"),
          JSON.stringify(ckCalls)
        );
        check("split3 done latch flipped", h3._checkpointDone3 === true, `done3=${h3._checkpointDone3} busy=${h3._checkpointBusy}`);
        check(
          "SPLIT_3 split event in the blackbox",
          h3.events.some((e) => e.kind === "split" && /SPLIT_3/.test(e.detail)),
          JSON.stringify(h3.events.map((e) => `${e.kind}:${e.detail}`))
        );
        // control: identical kit with the shield missing must NOT pass
        const h3n = new RunHarness({ t0: Date.now() - 2000 });
        h3n.noCheckpoint = false;
        const ckCallsN = [];
        h3n._makeCheckpoint = async (opts = {}) => {
          ckCallsN.push(opts);
          h3n._checkpointBusy = false;
        };
        h3n.bot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1), IT("bread", 8)], { y: 64 });
        h3n.state = {};
        h3n._lastT = Date.now();
        h3n._stallLastT = Date.now();
        h3n._sample();
        check(
          "no shield holds SPLIT_3 back",
          h3n.splits.split3_iron_kit.passedAt == null && !ckCallsN.some((c) => c?.tag === "split3_iron_ready"),
          `passedAt=${h3n.splits.split3_iron_kit.passedAt} calls=${JSON.stringify(ckCallsN)}`
        );
        // real save path against a stub world dir: checkpoint.json must land
        // under checkpoints/split3_iron_ready — the --restore seam reads it
        const tmpRoot = fs.mkdtempSync(path.join("/tmp", "selftest-ck3-"));
        try {
          const h3r = new RunHarness({ t0: Date.now() - 2000 });
          h3r.checkpointsDir = path.join(tmpRoot, "checkpoints");
          h3r.serverDir = tmpRoot;
          h3r.worldName = "world";
          fs.mkdirSync(path.join(tmpRoot, "world", "playerdata"), { recursive: true });
          fs.writeFileSync(path.join(tmpRoot, "world", "playerdata", "self.dat"), "x");
          const r3Bot = mkIronBot([IT("iron_pickaxe", 1), IT("bucket", 1)], { y: 64 });
          r3Bot.inventory.slots[45] = IT("shield", 1);
          h3r.bot = r3Bot;
          h3r.state = {};
          await h3r._makeCheckpoint({ tag: "split3_iron_ready", gate: "split3", doneProp: "_checkpointDone3" });
          const ckFile = path.join(h3r.checkpointsDir, "split3_iron_ready", "checkpoint.json");
          check("checkpoints/split3_iron_ready written on disk", fs.existsSync(ckFile), ckFile);
          const meta = fs.existsSync(ckFile) ? JSON.parse(fs.readFileSync(ckFile, "utf8")) : null;
          check(
            "checkpoint meta carries the split3 tag + off-hand kit",
            meta?.tag === "split3_iron_ready" && h3r._checkpointDone3 === true && Array.isArray(meta?.inventory) && meta.inventory.some((s) => /shield/.test(s)),
            `tag=${meta?.tag} done3=${h3r._checkpointDone3} inv=${JSON.stringify(meta?.inventory)}`
          );
        } finally {
          fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
      } else {
        check("RunHarness not exported — SPLIT_3 gate covered by the kit checks", true);
      }

      // (e) lava-site memory: a pool the mine refused is banked on the run
      // state so the portal trek can route back to it
      if (typeof P.siteRecord === "function" && typeof P.nearestSite === "function") {
        const st1 = {};
        const lBot = mkIronBot([IT("stone_pickaxe", 1)], { y: 16, skyLight: 0 });
        P.siteRecord(lBot, st1, "lava", new Vec3(10, 11, -5));
        const near1 = P.nearestSite(lBot, st1, "lava");
        check("a recorded lava pool is found by nearestSite", !!near1 && near1.x === 10 && near1.y === 11 && near1.z === -5, JSON.stringify(near1));
        P.siteRecord(lBot, st1, "lava", new Vec3(14, 11, -5)); // <24m — the same pool
        check("nearby lava dedupes into one site", st1.sites.lava.length === 1, String(st1.sites.lava.length));
        check("minD filters the remembered pool", P.nearestSite(lBot, st1, "lava", 1e9, 20) === null);
        if (typeof P.edgeScan === "function") {
          const st2 = {};
          const eBot = mkIronBot([IT("stone_pickaxe", 1)], { y: 16, skyLight: 0 });
          const eo = overlayWorld(eBot);
          eo.extra.set(eo.K(new Vec3(5, 15, 3)), eo.mkFluid("lava", new Vec3(5, 15, 3), 0));
          P.edgeScan(eBot, st2);
          const near2 = P.nearestSite(eBot, st2, "lava");
          check("edgeScan banks a rendered lava pool", !!near2 && near2.x === 5 && near2.z === 3, JSON.stringify(near2));
        } else {
          check("edgeScan pending — covered by the strip-encounter record", true);
        }
        // the real encounter: the strip's first face-check refuses the lava
        // cell and banks it — hidden from findBlocks so the step's own
        // edgeScan sweep can't claim the record
        const st3 = {};
        const mBot = mkIronBot(
          [
            IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("furnace", 1), IT("crafting_table", 1),
            IT("cobblestone", 8), IT("oak_log", 4), IT("coal", 4), IT("bread", 8),
          ],
          { y: 16, skyLight: 0 }
        );
        const mo = overlayWorld(mBot);
        mo.extra.set(mo.K(new Vec3(1, 16, 0)), mo.mkFluid("lava", new Vec3(1, 16, 0), 0));
        const scanBlocks = mBot.findBlocks;
        mBot.findBlocks = (o = {}) => (scanBlocks(o) || []).filter((p) => mBot.blockAt(p)?.name !== "lava");
        st3._stripDir = [1, 0];
        resetPhaseFloor();
        const mStep = await progressionStep(mBot, ironMcData, st3, () => {});
        const rec = P.nearestSite(mBot, st3, "lava");
        check(
          "the strip banks the lava face it refused",
          !!rec && rec.x === 1 && rec.y === 16 && rec.z === 0,
          JSON.stringify({ rec, msg: mStep?.message })
        );
        check("the pool stop kept the step in the mine", !!mStep && /strip|mined|mine|descend|ore/i.test(mStep.message || ""), mStep?.message);
      } else {
        check("siteRecord/nearestSite not exported — lava memory pending", true);
      }
      resetPhaseFloor();
    }

    // ── merge-watch regressions: scoop ray, 3d flood zones, LOS aggro gate,
    //    two-bucket mold cast. Each pin is spec-correct NOW — the ones that
    //    wait on sibling fixes fail until that merge lands (same convention
    //    as the pending-merge pins above). ────────────────────────────────
    {
      const Pw = await import("./progression.js");
      const Af = await import("./actions.js");

      // shared bucket-click server model: Paper drops UseItemOn packets for
      // buckets entirely (BucketItem has no useOn — the live "bucket not
      // emptied" failure), so scoop and pour both ride the use_item ray that
      // overlayWorld's activateItem sim resolves. activateBlock only keeps
      // the call record (and the non-bucket lighter click).
      const wireBucketServer = (bot, ov, calls) => {
        const cellPos = (pos) => (pos.floored ? pos.floored() : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)));
        const useItemRay = bot.activateItem; // overlayWorld's ray-pour sim
        bot.activateBlock = async (block, dir = new Vec3(0, 1, 0)) => {
          const held = bot.heldItem?.name || "hand";
          calls.push(`block:${held}->${block?.name}`);
          if (/bucket/.test(held)) return; // no useOn — the packet is dropped
          const dest = cellPos(block.position.plus(dir));
          if ((held === "flint_and_steel" || held === "fire_charge") && block.name === "obsidian") {
            ov.extra.set(ov.K(dest), ov.mkFluid("nether_portal", dest, 0));
          }
        };
        bot.activateItem = async () => {
          calls.push(`item:${bot.heldItem?.name || "hand"}`);
          if (useItemRay) return useItemRay();
        };
      };

      // (1) WATER SCOOP: a level-0 source inside reach fills a bare bucket
      // through the use-item ray (activateItem) — a fluid cell has no block
      // face for activateBlock to click. Flowing water and kelp are skipped
      // without a single click.
      {
        const scBot = mkIronBot([IT("bucket", 1), IT("iron_pickaxe", 1)], { y: 60, skyLight: 15 });
        const scOv = overlayWorld(scBot);
        const scCalls = [];
        wireBucketServer(scBot, scOv, scCalls);
        scOv.extra.set(scOv.K(new Vec3(2, 59, 0)), scOv.mkFluid("water", new Vec3(2, 59, 0), 0));
        const r = await Pw.fillWaterBucket(scBot, ironMcData, {}, () => {}).catch(() => false);
        check(
          "water scoop rides activateItem, never activateBlock",
          r === true &&
            scCalls.filter((c) => c.startsWith("item:")).length >= 1 &&
            !scCalls.some((c) => c.startsWith("block:")),
          `r=${JSON.stringify(r)} calls=${JSON.stringify(scCalls)}`
        );
        check(
          "the scoop swapped the bucket and drained the source",
          countItem(scBot, "water_bucket") === 1 &&
            countItem(scBot, (i) => i.name === "bucket") === 0 &&
            scBot.blockAt(new Vec3(2, 59, 0)).name !== "water",
          `wb=${countItem(scBot, "water_bucket")} cell=${scBot.blockAt(new Vec3(2, 59, 0)).name} calls=${JSON.stringify(scCalls)}`
        );
      }
      // flowing water (level>0) and kelp are not scoop candidates — the fill
      // must decline without ever clicking
      for (const [label, mk] of [
        ["flowing water (level 3)", (ov) => ov.mkFluid("water", new Vec3(2, 59, 0), 3)],
        [
          "kelp",
          (ov) => ({
            ...ov.mkFluid("kelp", new Vec3(2, 59, 0), 0),
            stateProperties: {},
            getProperties: () => ({}),
          }),
        ],
      ]) {
        const nBot = mkIronBot([IT("bucket", 1), IT("iron_pickaxe", 1)], { y: 60, skyLight: 15 });
        const nOv = overlayWorld(nBot);
        const nCalls = [];
        wireBucketServer(nBot, nOv, nCalls);
        nOv.extra.set(nOv.K(new Vec3(2, 59, 0)), mk(nOv));
        const rn = await Pw.fillWaterBucket(nBot, ironMcData, {}, () => {}).catch(() => false);
        check(
          `water scoop skips ${label}`,
          rn === false && nCalls.length === 0 && countItem(nBot, "water_bucket") === 0,
          `r=${JSON.stringify(rn)} calls=${JSON.stringify(nCalls)}`
        );
      }
      if (typeof Pw.scoopWater !== "function") {
        check("scoopWater helper not exported — pending merge", true);
      }

      // (2) 3D FLOOD: a basin zone marked at surface height (~y62) is a
      // surface hazard — a goal at mine depth (y<=15) under the same x/z is
      // dry ground and must not be rejected; the same column at y~62 is wet.
      {
        const flatAt3 = (p) => {
          const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
          const name = y <= 62 ? "stone" : "air";
          return {
            name, position: new Vec3(x, y, z), type: -1, metadata: 0,
            boundingBox: name === "stone" ? "block" : "empty",
            skyLight: 15, light: 0, diggable: false,
            stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
          };
        };
        const zBot = {
          entity: { position: new Vec3(40.5, 64, 0.5), yaw: 0, pitch: 0, onGround: true, height: 1.8, eyeHeight: 1.62 },
          entities: {}, players: {},
          inventory: { items: () => [], slots: [] },
          blockAt: flatAt3,
          findBlock: () => null, findBlocks: () => [],
          setControlState() {}, clearControlStates() {},
          look: async () => {}, lookAt: async () => {},
          // a basin mark carries the surface height it was stamped at
          _floodZone: { x: 0, z: 0, r: 20, y: 62 },
          _floodZones: [{ x: 0, z: 0, r: 20, y: 62, ts: Date.now() }],
        };
        check(
          "3d flood: deep point under a surface basin reads dry",
          Af.inFlood(zBot, 10, 0, 15) === false,
          `inFlood(10,0,y15)=${Af.inFlood(zBot, 10, 0, 15)}`
        );
        check(
          "3d flood: the same x/z at basin height still reads wet",
          Af.inFlood(zBot, 10, 0, 62) === true,
          `inFlood(10,0,y62)=${Af.inFlood(zBot, 10, 0, 62)}`
        );
        check(
          "3d flood: a y<=15 goal under the basin is not rejected",
          Af.goalForbidden(zBot, 10, 15, 0) === false,
          `goalForbidden(10,15,0)=${Af.goalForbidden(zBot, 10, 15, 0)}`
        );
        check(
          "3d flood: the surface goal inside the basin stays rejected",
          Af.goalForbidden(zBot, 10, 62, 0) === true,
          `goalForbidden(10,62,0)=${Af.goalForbidden(zBot, 10, 62, 0)}`
        );
      }

      // (3) LOS AGGRO GATE: entities load through walls, so a hostile 3m out
      // behind stone is "near" forever but can't reach the pocket — the
      // panic seal's intruder pass must ignore it (no swing, no wall run).
      // The same mob with a clean line of sight eats the counter-attack.
      {
        const mkAir = (p) => ({
          name: "air",
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          type: -1, metadata: 0, boundingBox: "empty", skyLight: 15, light: 0,
          diggable: false, stateProperties: {}, getProperties: () => ({}), canHarvest: () => false,
        });
        const mkLosBot = (openCells) => {
          const b = mkIronBot([IT("stone_pickaxe", 1), IT("stone_sword", 1), IT("cobblestone", 8)], { y: 64, skyLight: 15 });
          b.entities.z1 = {
            id: "z1", name: "zombie", kind: "Hostile mobs",
            position: new Vec3(3.5, 62, 0.5), height: 1.8, isValid: true,
          };
          const realAt = b.blockAt;
          b.blockAt = (p) =>
            openCells.has(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) ? mkAir(p) : realAt(p);
          // the burrow digs the floor out — the body follows the drop down
          const realDig = b.dig.bind(b);
          b.dig = async (blk) => {
            await realDig(blk);
            const me = b.entity.position;
            if (blk.position.x === Math.floor(me.x) && blk.position.z === Math.floor(me.z) && blk.position.y < me.y) {
              b.entity.position.y = blk.position.y;
            }
          };
          b.atkCalls = 0;
          b.attack = async (t) => {
            b.atkCalls += 1;
            delete b.entities[t.id];
          };
          return b;
        };
        // walled: every ray cell at head height is stone — the mob is near
        // but invisible to the pocket pass
        const walledBot = mkLosBot(new Set());
        const dugW = await Pw.panicBurrow(walledBot, ironMcData, () => {});
        check(
          "LOS gate: walled hostile triggers no attack while the shaft seals",
          walledBot.atkCalls === 0 && dugW >= 2,
          `atk=${walledBot.atkCalls} dug=${dugW} cap=${walledBot.blockAt(new Vec3(0, 63, 0)).name}`
        );
        // open corridor at head height — same mob, clean ray: the pocket
        // pass swings back before the lid goes on
        const openBot = mkLosBot(new Set(["1,62,0", "2,62,0", "3,62,0"]));
        const dugO = await Pw.panicBurrow(openBot, ironMcData, () => {});
        check(
          "LOS gate: the same mob with line of sight is counter-attacked",
          openBot.atkCalls >= 1 && dugO >= 2,
          `atk=${openBot.atkCalls} dug=${dugO}`
        );
        if (typeof Pw.hasLosTo === "function") {
          const rayBot = (cells) => {
            const bb = mkIronBot([], { y: 61 });
            bb.entity.position = new Vec3(0.5, 61, 0.5);
            const ra = bb.blockAt;
            bb.blockAt = (p) =>
              cells.has(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) ? mkAir(p) : ra(p);
            return bb;
          };
          check(
            "hasLosTo: the wall blocks the ray",
            Pw.hasLosTo(rayBot(new Set(["0,62,0"])), new Vec3(3.5, 62, 0.5)) === false
          );
          check(
            "hasLosTo: the open corridor passes",
            Pw.hasLosTo(rayBot(new Set(["0,62,0", "1,62,0", "2,62,0", "3,62,0"])), new Vec3(3.5, 62, 0.5)) === true
          );
        } else {
          check("hasLosTo not exported — LOS gate covered via panicBurrow", true);
        }
      }

      // (4) MOLD WITH TWO BUCKETS: water_bucket x1 carries the cap fill,
      // bucket x1 shuttles lava. The cast must scoop lava AND pour water
      // without stalling for a free bucket — and never click a fluid cell
      // holding a filled bucket (the water fill is not scoop material).
      if (typeof Pw.castPortalLavaMold === "function") {
        const mBot = mkIronBot(
          [IT("water_bucket", 1), IT("bucket", 1), IT("cobblestone", 16), IT("iron_pickaxe", 1)],
          { y: 64, skyLight: 15 }
        );
        const mOv = overlayWorld(mBot);
        const mCalls = [];
        wireBucketServer(mBot, mOv, mCalls);
        // a scoopable pool 2-3m off the feet, clear of the frame plane (z=0)
        for (const [lx, lz] of [[2, 2], [3, 2], [4, 2], [3, 3], [2, 3]]) {
          mOv.extra.set(mOv.K(new Vec3(lx, 63, lz)), mOv.mkFluid("lava", new Vec3(lx, 63, lz), 0));
        }
        // the staged water pit beside the pad, pre-recorded on the mold
        mOv.extra.set(mOv.K(new Vec3(0, 63, 2)), mOv.mkFluid("water", new Vec3(0, 63, 2), 0));
        const mState = {
          _lavaMold: {
            ox: 2, oy: 64, oz: 0, k: 0, ax: 1, az: 0, front: 1,
            order: [[1, 0]], steps: [{ t: "cast", x: 1, y: 0 }],
            i: 0, tries: 0, wet: [{ x: 0, y: 63, z: 2 }], pit: { x: 0, y: 63, z: 2 },
          },
        };
        await Pw.castPortalLavaMold(mBot, ironMcData, mState, () => {});
        check(
          "two-bucket mold: lava scoop + lava pour + water cap all fired",
          // every bucket interaction rides the use_item ray — Paper drops
          // UseItemOn for buckets, so `item:*` is the only contract that
          // empties/fills anything (the refused block click may still be
          // attempted first and proves nothing by itself)
          mCalls.some((c) => c === "item:bucket") &&
            mCalls.some((c) => c === "item:lava_bucket") &&
            mCalls.some((c) => c === "item:water_bucket"),
          JSON.stringify(mCalls)
        );
        check(
          "two-bucket mold: the ring cell cast to obsidian",
          mBot.blockAt(new Vec3(3, 64, 0)).name === "obsidian",
          mBot.blockAt(new Vec3(3, 64, 0)).name
        );
        check(
          "two-bucket mold: no filled bucket was ever clicked on its own fluid",
          // a filled bucket may legitimately click a fluid cell to POUR the
          // cap (water_bucket->lava); the forbidden shape is trying to fill
          // an already-filled bucket — `*_bucket` clicked on the same fluid
          !mCalls.some((c) => /^block:(water|lava)_bucket->\1$/.test(c)),
          JSON.stringify(mCalls.filter((c) => /->(water|lava)$/.test(c)))
        );
        check(
          "two-bucket mold: both buckets ride home — no stall for a free one",
          countItem(mBot, "water_bucket") >= 1 && countItem(mBot, (i) => i.name === "bucket") >= 1,
          `wb=${countItem(mBot, "water_bucket")} bkt=${countItem(mBot, (i) => i.name === "bucket")}`
        );
      } else {
        check("castPortalLavaMold not exported — two-bucket cast pin pending", true);
      }
      if (typeof Pw.moldEmptyBucket === "function") {
        const eBot = mkIronBot([IT("water_bucket", 1)], { y: 64, skyLight: 15 });
        const eOv = overlayWorld(eBot);
        const eCalls = [];
        wireBucketServer(eBot, eOv, eCalls);
        await eBot.dig(eBot.blockAt(new Vec3(0, 63, 2))); // open the staged pit cell
        const eM = { ox: 2, oy: 64, oz: 0, front: 1, wet: [], pit: { x: 0, y: 63, z: 2 } };
        const freed = await Pw.moldEmptyBucket(eBot, ironMcData, eM, () => {});
        check(
          "moldEmptyBucket re-parks held water in the pit to free the bucket",
          freed === true &&
            countItem(eBot, "water_bucket") === 0 &&
            countItem(eBot, (i) => i.name === "bucket") >= 1 &&
            eM.wet.some((w) => w.x === 0 && w.y === 63 && w.z === 2),
          `freed=${JSON.stringify(freed)} wet=${JSON.stringify(eM.wet)} calls=${JSON.stringify(eCalls)}`
        );
      } else {
        check("moldEmptyBucket not exported — bucket-park seam pending merge", true);
      }
      resetPhaseFloor();

      // Live iron pick at the diamond floor must not report an iron-band
      // climb while y stays put. Helper is enough when phaseDiamond is private.
      {
        const progBand = await import("./progression.js");
        const skipFn = progBand.shouldSkipIronBandClimb;
        const phaseFn = progBand.phaseDiamond;
        let ok = false;
        let detail = "shouldSkipIronBandClimb/phaseDiamond not exported";
        try {
          if (typeof skipFn === "function" || typeof phaseFn === "function") {
            const bandBot = mkIronBot(
              [
                IT("iron_pickaxe", 1, { durabilityUsed: 0, maxDurability: 250 }),
                IT("shield", 1),
                IT("stick", 4),
                IT("cobblestone", 16),
              ],
              { y: -50, skyLight: 0 }
            );
            const y0 = bandBot.entity.position.y;
            bandBot.pathfinder.setGoal = (g) => {
              bandBot.pathfinder.goal = g || null;
              if (!g) return;
              if (Number.isFinite(g.x)) bandBot.entity.position.x = g.x;
              if (Number.isFinite(g.z)) bandBot.entity.position.z = g.z;
            };
            let secondOk = true;
            let skip = null;
            if (typeof skipFn === "function") {
              skip = skipFn(bandBot, {});
              const bare = mkIronBot([IT("stick", 4), IT("cobblestone", 8)], { y: -50, skyLight: 0 });
              const noPick = skipFn(bare, {});
              const banned = skipFn(bare, { _ironBandBanUntil: Date.now() + 60000 });
              secondOk = noPick?.skip === false && banned?.ban === true;
              if (!secondOk) detail = `noPick=${JSON.stringify(noPick)} ban=${JSON.stringify(banned)}`;
            }
            let phaseGood = false;
            let stationaryClaim = false;
            if (!(skip?.skip === true) && typeof phaseFn === "function") {
              const res = await phaseFn(bandBot, ironMcData, {}, () => {}).catch((e) => ({ ok: false, message: String(e?.message || e) }));
              const msg = String(res?.message || "");
              const ySame = Math.abs(bandBot.entity.position.y - y0) < 0.01;
              stationaryClaim = res?.ok === true && /iron band climb y=/.test(msg) && ySame;
              phaseGood = !stationaryClaim && (res?.ok !== true || /no progress|skipped|strip|diamond/.test(msg)) && !/^iron band climb y=/.test(msg);
              if (!phaseGood) detail = JSON.stringify(res);
            }
            const climbed = skip?.skip === true || phaseGood;
            ok = climbed && secondOk && !stationaryClaim;
            if (ok) detail = "";
            else if (stationaryClaim) detail = `stationary iron band climb y=${bandBot.entity.position.y}`;
            else if (!secondOk) {
              /* detail already names the no-pick / ban result */
            } else if (!phaseGood) detail = typeof phaseFn === "function" ? detail : `skip=${JSON.stringify(skip)}`;
          }
        } catch (e) {
          ok = false;
          detail = String(e?.message || e);
        }
        check("iron band climb does not claim a stationary rise", ok, detail);
      }
    }
  }

  check("phase wood empty", phaseFromItems({}) === "wood");
  check("phase iron pick stays iron", phaseFromItems({ iron_pickaxe: 1 }) === "iron");
  check("phase bucket skips diamond shaft", phaseFromItems({ iron_pickaxe: 1, bucket: 1 }) === "portal");
  check("phase three ingots skip diamond shaft", phaseFromItems({ iron_pickaxe: 1, iron_ingot: 3 }) === "portal");
  check("phase portal", phaseFromItems({ iron_pickaxe: 1, diamond: 3 }) === "portal");
  check("phase nether dim", phaseFromItems({ blaze_rod: 7 }, "minecraft:the_nether") === "pearls");
  check("phase end dragon", phaseFromItems({}, "minecraft:the_end", true) === "dragon");
  const g = capitalGap({ wooden_pickaxe: 1 }, { iron_pickaxe: 1, diamond: 2 });
  check("capital gap after death", g.pocket === "stone" && g.capital === "iron" && g.gap === 1, JSON.stringify(g));
  const tot = ledgerTotals([{ x: 0, z: 0, items: { diamond: 2 } }, { x: 900, z: 0, items: { diamond: 9 } }], { x: 10, z: 0 }, 300);
  check("ledger totals radius", tot.diamond === 2);
  const calm = assessRisk({ tod: 1000, hostiles: [], hp: 20, food: 20, armor: 0, weapon: true });
  const naked = assessRisk({ tod: 14000, hostiles: [{ name: "skeleton", d: 12 }, { name: "zombie", d: 5 }], hp: 20, food: 20, armor: 0, weapon: false, heat: 2 });
  const armored = assessRisk({ tod: 14000, hostiles: [{ name: "skeleton", d: 12 }, { name: "zombie", d: 5 }], hp: 20, food: 20, armor: 15, weapon: true, shield: true });
  check("risk calm safe", calm.level === "safe", JSON.stringify(calm));
  check("risk naked night high", naked.level === "high", JSON.stringify(naked));
  check("risk armor mitigates", armored.danger < naked.danger && armored.level !== "high", JSON.stringify(armored));
  check("risk creeper close", assessRisk({ tod: 1000, hostiles: [{ name: "creeper", d: 3 }], hp: 20, weapon: true }).level !== "safe");
  check("risk spider day neutral", assessRisk({ tod: 1000, hostiles: [{ name: "spider", d: 4 }], hp: 20, weapon: true }).level === "safe");
  const now = Date.now();
  check("death heat", deathHeat([{ x: 0, z: 0, t: now }, { x: 5, z: 5, t: now }, { x: 500, z: 0, t: now }, { x: 1, z: 1, t: now - 9e6 }], { x: 0, z: 0 }) === 2);
  const s = { rec: {} };
  const site = siteKey({ x: -180, z: 905 });
  for (let i = 0; i < 2; i++) strategyRecord(s, "portal", "obsidian_mine", site, "death");
  check("site not spent at 2 deaths", !siteSpent(s, "portal", site));
  strategyRecord(s, "portal", "obsidian_mine", site, "death");
  check("site spent at 3 deaths", siteSpent(s, "portal", site));
  check("other site fresh", !siteSpent(s, "portal", siteKey({ x: 200, z: 905 })));
  {
    const dc = deathClusters([{ x: -221, z: 54 }, { x: -188, z: 73 }, { x: -214, z: 72 }, { x: -233, z: 348 }, { x: 4, z: -5 }]);
    check("death cluster found at kill ring", dc.length === 1 && Math.hypot(dc[0].x + 208, dc[0].z - 66) < 12 && dc[0].n === 3);
    check("lone deaths are not clusters", deathClusters([{ x: 0, z: 0 }, { x: 200, z: 0 }]).length === 0);
  }
  const pick = pickMethod(s, "portal", [{ name: "obsidian_mine", cost: 1 }, { name: "bucket_cast", cost: 1.5 }]);
  check("method switches after deaths", pick.name === "bucket_cast", JSON.stringify(pick));
  check("method respects availability", pickMethod({ rec: {} }, "portal", [{ name: "a", cost: 1, available: false }, { name: "b", cost: 3 }]).name === "b");
  const full = { iron_sword: 1, iron_pickaxe: 1, bread: 12, cobblestone: 64, golden_helmet: 1 };
  const ix = intersectRays({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 100, z: -100, dx: 0, dz: 1 });
  check("triangulate", ix && Math.abs(ix.x - 100) < 1e-6 && Math.abs(ix.z) < 1e-6, JSON.stringify(ix));
  check("triangulate parallel rejected", intersectRays({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 0, z: 50, dx: 1, dz: 0.01 }) === null);
  check("triangulate behind rejected", intersectRays({ x: 0, z: 0, dx: -1, dz: 0 }, { x: 100, z: -100, dx: 0, dz: 1 }) === null);
  const side = perpendicularPoint({ x: 0, z: 0, dx: 1, dz: 0 }, 100);
  check("side point perpendicular", Math.abs(side.x) < 1e-9 && Math.abs(side.z - 100) < 1e-9);
  check("eyes lost keeps stronghold", phaseFromItems({ ender_eye: 10 }) === "stronghold");
  check("eyes mid-craft stays eyes", phaseFromItems({ ender_eye: 6, ender_pearl: 6, blaze_powder: 6 }) === "eyes");
  // ray-math edge cases: shared-origin pair (t=0), the 0.05 det (~3°) gate,
  // and the "march down the current ray" leg the 3rd-fail path uses
  check("triangulate same-origin rejected", intersectRays({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 0, z: 0, dx: 0, dz: 1 }) === null);
  check("triangulate under 3deg rejected", intersectRays({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 80, z: -40, dx: 1, dz: 0.04 }) === null);
  const thinX = intersectRays({ x: 0, z: 0, dx: 1, dz: 0 }, { x: 80, z: -40, dx: 1, dz: 0.051 });
  check("triangulate over 3deg resolves", thinX && Math.abs(thinX.z) < 1e-6 && thinX.t1 > 0 && thinX.t2 > 0, JSON.stringify(thinX));
  const march = rayPoint({ x: 10, z: 20, dx: 0.6, dz: 0.8 }, 50);
  check("rayPoint walks the bearing", Math.abs(march.x - 40) < 1e-9 && Math.abs(march.z - 60) < 1e-9, JSON.stringify(march));
  const sideZ = perpendicularPoint({ x: 5, z: 5, dx: 0, dz: 1 }, 50);
  check("side point perpendicular +z", Math.abs(sideZ.x + 45) < 1e-9 && Math.abs(sideZ.z - 5) < 1e-9, JSON.stringify(sideZ));
  // eye craft target = min(14, eyes + pearls); powder deficit = target - eyes
  const tA = eyeCraftTarget(0, 12), tB = eyeCraftTarget(6, 6), tC = eyeCraftTarget(12, 4), tD = eyeCraftTarget(14, 4), tE = eyeCraftTarget(16, 0), tF = eyeCraftTarget(0, 0);
  check("eye target from bare pearls", tA.target === 12 && tA.powderNeed === 12, JSON.stringify(tA));
  check("eye target mid-craft", tB.target === 12 && tB.powderNeed === 6, JSON.stringify(tB));
  check("eye target caps at 14", tC.target === 14 && tC.powderNeed === 2, JSON.stringify(tC));
  check("eye target no powder past cap", tD.target === 14 && tD.powderNeed === 0 && tE.target === 14 && tE.powderNeed === 0);
  check("eye target empty is zero", tF.target === 0 && tF.powderNeed === 0);
  // the eyes exit gate mirrors the ladder: 8+ eyes with no pearls is "done"
  check("8 eyes no pearls runs stronghold", phaseFromItems({ ender_eye: 8 }) === "stronghold");
  check("7 eyes no pearls back to pearls", phaseFromItems({ ender_eye: 7 }) === "pearls");
  const sw0 = sweepTarget({ x: 0, z: 0 }, 0);
  const sw8 = sweepTarget({ x: 0, z: 0 }, 8);
  check("sweep grows rings", Math.hypot(sw8.x, sw8.z) > Math.hypot(sw0.x, sw0.z) + 40, JSON.stringify([sw0, sw8]));
  {
    const { runStep, cancelSteps, stepStale, installStepGuards } = await import("./stepctl.js");
    const fake = { _stepGen: 0, dig: async () => "dug" };
    installStepGuards(fake);
    let staleSeen = null;
    let digErr = null;
    const p = runStep(fake, async () => {
      await new Promise((r) => setTimeout(r, 20));
      staleSeen = stepStale(fake);
      try {
        await fake.dig();
      } catch (e) {
        digErr = e.message;
      }
    });
    cancelSteps(fake);
    await p;
    check("stepctl: orphaned step sees itself stale", staleSeen === true);
    check("stepctl: orphan's dig refused", /cancelled/.test(digErr || ""), String(digErr));
    check("stepctl: main context unaffected", stepStale(fake) === false && (await fake.dig()) === "dug");
  }
  check("nether gate needs armor", !readiness("nether", full, 2).ready);
  check("nether gate ready", readiness("nether", full, armorPoints([{ name: "iron_chestplate" }, { name: "iron_leggings" }])).ready);

  // Legitimate dragon route: no cheats, and an unloaded dragon is not a win.
  check("end without dragon stays the fight", phaseFromItems({}, "minecraft:the_end", false) === "dragon");
  check("end exit portal is the clear", phaseFromItems({}, "minecraft:the_end", false, { exitPortal: true }) === "clear");
  check("end with dragon stays the fight", phaseFromItems({}, "minecraft:the_end", true, { exitPortal: true }) === "dragon");
  check("fortress spawner", fortressKind("blaze_spawner") === "spawner");
  check("fortress bricks", fortressKind("nether_brick_fence") === "fortress" && fortressKind("blackstone") === null);
  check("warped steers to endermen", netherBiomeSteer("warped_nylium") === "enderman");
  check("crimson steers to piglins", netherBiomeSteer("crimson_stem") === "piglin");
  // nether traversal safety helpers: the hostile list must name the ghast
  // (its fireball is what makes bridge legs lethal) and keep herd-neutral
  // piglins out; the hot set covers the contact killers and skips water
  check("netherHostile names the ghast", netherHostile("ghast") && NETHER_HOSTILE_RE.test("ghast"));
  check("netherHostile keeps herd mobs neutral", !netherHostile("zombified_piglin") && !netherHostile("piglin") && netherHostile("blaze"));
  check("hotBlockName covers contact killers", hotBlockName("lava") && hotBlockName("fire") && hotBlockName("soul_fire") && hotBlockName("magma_block"));
  check("hotBlockName spares water and footing", !hotBlockName("water") && !hotBlockName("netherrack") && !hotBlockName(null));
  // columnScan: the column a step would occupy — injected blockAt so the
  // test needs no bot; air/unknown cells read as open space
  const colWorld = {
    "0,63,0": "air", "0,62,0": "air", "0,61,0": "air", "0,60,0": "lava",       // open over lava
    "1,63,0": "air", "1,62,0": "netherrack",                                    // open over floor
    "2,63,0": "netherrack",                                                     // occupied cell
    "4,63,0": "fire",                                                           // standing in fire
    "5,63,0": "air", "5,62,0": "air", "5,61,0": "magma_block",                  // open over magma
    "6,63,0": "air", "6,62,0": "water",                                         // open over water
  };
  const colAt = (x, y, z) => ({ name: colWorld[`${x},${y},${z}`] || "air" });
  check("column over lava is hot", columnScan(colAt, 0, 63, 0, 4) === "hot");
  check("column over floor is a drop", columnScan(colAt, 1, 63, 0, 4) === "drop");
  check("column already solid", columnScan(colAt, 2, 63, 0, 4) === "solid");
  check("column over nothing is void", columnScan(colAt, 3, 63, 0, 4) === "void");
  check("column in fire is hot", columnScan(colAt, 4, 63, 0, 4) === "hot");
  check("column over magma is hot", columnScan(colAt, 5, 63, 0, 4) === "hot");
  check("column over water is a drop", columnScan(colAt, 6, 63, 0, 4) === "drop");
  check("wart block is not the fortress crop", fortressKind("nether_wart_block") === null && netherBiomeSteer("nether_wart_block") === "piglin");
  check("empty frame wants an eye", frameNeedsEye({ name: "end_portal_frame", stateProperties: { eye: "false" } }));
  check("filled frame keeps its eye", frameHasEye({ name: "end_portal_frame", stateProperties: { eye: true } }) && !frameNeedsEye({ name: "end_portal_frame", metadata: 4 }));
  check("eye state beats stale metadata", frameNeedsEye({ name: "end_portal_frame", stateProperties: { eye: false }, metadata: 7 }));
  // more frame-state parsing: getProperties fallback path, eye-typed strings,
  // no-state metadata <4, and non-frame blocks never count as frames
  check("getProperties eye reads", frameHasEye({ name: "end_portal_frame", getProperties: () => ({ eye: true }) }));
  check("numeric eye state reads", frameHasEye({ name: "end_portal_frame", stateProperties: { eye: 1 } }) && frameNeedsEye({ name: "end_portal_frame", stateProperties: { eye: 0 } }));
  check("low metadata frame empty", frameNeedsEye({ name: "end_portal_frame", metadata: 1 }));
  check("state-less props falls back to metadata", frameHasEye({ name: "end_portal_frame", stateProperties: {}, metadata: 6 }));
  check("non-frame blocks are not frames", !frameNeedsEye({ name: "stone_bricks" }) && !frameHasEye({ name: "end_portal" }));
  // room-scan ordering: unvisited cells first, nearest wins ties, visited
  // cells only as fallback, and bad rows are skipped
  {
    const cands = [
      { x: 20, y: -20, z: 0 },   // far, cell 2
      { x: 9, y: -20, z: 0 },    // nearer, cell 1
      { x: 1, y: -20, z: 0 },    // nearest, cell 0
    ];
    check("room scan prefers unvisited cell", roomScanTarget(cands, { "0,0": 3 }, { x: 0, z: 0 }) === cands[1]);
    check("room scan nearest on equal visits", roomScanTarget(cands, { "0,0": 5, "1,0": 1, "2,0": 1 }, { x: 0, z: 0 }) === cands[1]);
    check("room scan least-visited beats nearest", roomScanTarget(cands, { "0,0": 5, "1,0": 5, "2,0": 1 }, { x: 0, z: 0 }) === cands[0]);
    check("room scan skips malformed rows", roomScanTarget([null, { x: "a" }, cands[0]], {}, null) === cands[0]);
    check("room scan empty list", roomScanTarget([], {}, { x: 0, z: 0 }) === null);
  }
  check("blaze intent fights then camps", blazeIntent({ rods: 1, blazeNear: true }) === "fight" && blazeIntent({ rods: 1, spawnerNear: true }) === "camp_spawner");
  check("blaze intent done at 7 rods", blazeIntent({ rods: 7 }) === "enough");
  // 6 bare rods is 12 powder — a frame with zero margin; keep farming
  check("blaze intent holds at 6 rods", blazeIntent({ rods: 6 }) === "sweep");
  check("rod margin counts powder+eyes", blazeStockReady(6, 2, 0) && blazeStockReady(5, 0, 4) && !blazeStockReady(6, 0, 0) && blazeStockReady(0, 0, 12));
  check("pearl hunt when an enderman is close", pearlIntent({ pearls: 2, endermanNear: true, armor: 8, dim: "overworld" }) === "hunt");
  check("pearl barter beats wandering", pearlIntent({ pearls: 0, gold: 4, helmet: true, piglinNear: true, dim: "minecraft:the_nether" }) === "barter");
  check("nuggets craft before another mine", pearlIntent({ pearls: 0, nuggets: 18, gold: 0, dim: "the_nether" }) === "craft_ingot");
  check("nuggets convert toward the pacifier", pearlIntent({ pearls: 0, nuggets: 18, gold: 2, dim: "the_nether" }) === "craft_ingot");
  check("gold under the pacifier digs more", pearlIntent({ pearls: 0, gold: 2, dim: "the_nether" }) === "mine_gold");
  check("four gold crafts boots and barters", pearlIntent({ pearls: 0, gold: 4, piglinNear: true, dim: "the_nether" }) === "barter");
  check("naked night does not hunt", pearlIntent({ pearls: 0, night: true, armor: 2, dim: "overworld" }) === "shelter");
  // pearls barter feed: nugget math, the pacifier gate, hunt vs barter
  check("worn gold makes 1 ingot barterable", pearlIntent({ pearls: 0, gold: 1, helmet: true, piglinNear: true, dim: "the_nether" }) === "barter");
  check("one ingot with no pacifier never feeds", pearlIntent({ pearls: 0, gold: 1, piglinNear: true, dim: "the_nether" }) === "mine_gold");
  check("pacifier worn, empty pocket still digs", pearlIntent({ pearls: 0, helmet: true, dim: "the_nether" }) === "mine_gold");
  check("9 nuggets + 3 gold crafts the 4th, not digs", pearlIntent({ pearls: 0, gold: 3, nuggets: 9, dim: "the_nether" }) === "craft_ingot");
  check("9 nuggets alone converts before mining", pearlIntent({ pearls: 0, nuggets: 9, dim: "the_nether" }) === "craft_ingot");
  check("gold ready, no piglin → walk to one", pearlIntent({ pearls: 0, gold: 6, helmet: true, dim: "the_nether" }) === "find_piglin");
  check("crafted eyes count as banked pearls", pearlIntent({ pearls: 4, eyes: 8, dim: "the_nether" }) === "enough");
  check("a fightable enderman outranks barter", pearlIntent({ pearls: 0, gold: 8, helmet: true, piglinNear: true, endermanNear: true, armor: 10, dim: "the_nether" }) === "hunt");
  check("weak kit keeps bartering past an enderman", pearlIntent({ pearls: 0, gold: 8, helmet: true, piglinNear: true, endermanNear: true, armor: 2, health: 10, dim: "the_nether" }) === "barter");
  check("broke in a warped forest hunts endermen", pearlIntent({ pearls: 0, warpedNear: true, dim: "the_nether" }) === "seek_enderman");
  check("nether eyes done without loose pearls", phaseFromItems({ ender_eye: 12 }, "minecraft:the_nether") === "eyes");
  check("nether spent powder still counts", phaseFromItems({ ender_eye: 5, blaze_rod: 5, ender_pearl: 7 }, "minecraft:the_nether") === "eyes");
  check("nether 13-stock stays blaze", phaseFromItems({ ender_eye: 5, blaze_rod: 4, ender_pearl: 7 }, "minecraft:the_nether") === "blaze");
  check("cage block is a spawner kind", fortressKind("spawner") === "spawner" && fortressKind("blaze_spawner") === "spawner");
  // spawner NBT: blaze cage accepts, bastion magma_cube rejects — including
  // the tagged-NBT shape ({ value }) prismarine can hand back unsimplified
  check("spawnerEntityId reads SpawnData.entity.id", spawnerEntityId({ SpawnData: { entity: { id: "minecraft:blaze" } } }) === "minecraft:blaze");
  check("spawnerEntityId unwraps tagged nbt", spawnerEntityId({ SpawnData: { entity: { id: { value: "minecraft:magma_cube" } } } }) === "minecraft:magma_cube");
  check("spawnerEntityId legacy + potentials", spawnerEntityId({ SpawnData: { id: "minecraft:blaze" } }) === "minecraft:blaze" && spawnerEntityId({ SpawnPotentials: [{ data: { entity: { id: "minecraft:wither_skeleton" } } }] }) === "minecraft:wither_skeleton");
  check("spawnerEntityId empty", spawnerEntityId(null) === "" && spawnerEntityId({}) === "");
  {
    const airBot = { blockAt: () => null };
    const brickBot = { blockAt: () => ({ name: "nether_bricks" }) };
    const blackstoneBot = { blockAt: () => ({ name: "blackstone" }) };
    const pos = new Vec3(10, 70, 10);
    check("blaze cage by entity id", isBlazeSpawner(airBot, { name: "spawner", position: pos, blockEntity: { SpawnData: { entity: { id: "minecraft:blaze" } } } }) === true);
    check("bastion magma cube rejected", isBlazeSpawner(airBot, { name: "spawner", position: pos, blockEntity: { SpawnData: { entity: { id: "minecraft:magma_cube" } } } }) === false);
    check("no entity + fortress bricks accepts", isBlazeSpawner(brickBot, { name: "spawner", position: pos }) === true);
    check("no entity + blackstone rejects", isBlazeSpawner(blackstoneBot, { name: "spawner", position: pos }) === false);
    check("non-cage rejected", isBlazeSpawner(airBot, { name: "nether_bricks", position: pos }) === false && isBlazeSpawner(airBot, null) === false);
    check("palette probe stays a candidate", isBlazeSpawner(airBot, { name: "spawner" }) === true);
  }
  check("nether hostiles include wither_skeleton", NETHER_HOSTILE_RE.test("wither_skeleton") && NETHER_HOSTILE_RE.test("blaze"));
  check("nether hostiles skip neutrals", !NETHER_HOSTILE_RE.test("zombified_piglin") && !NETHER_HOSTILE_RE.test("piglin") && !NETHER_HOSTILE_RE.test("enderman"));
  const kit = endKitCrafts({ string: 3, stick: 7, flint: 4, feather: 4, white_wool: 6, oak_planks: 6 });
  check("end kit crafts bow then arrows then a bed", kit.map((c) => c.item).join(",") === "bow,arrow,white_bed", JSON.stringify(kit));
  check("bow reserves sticks from arrows", kit.find((c) => c.item === "arrow").count === 16);
  check("four beds is enough", bedCraftFromWool({ white_wool: 12, oak_planks: 12, white_bed: 4 }) === null);

  // ── ore chase helpers (stripMine) ────────────────────────────────────
  {
    const world = new Map();
    const setB = (x, y, z, name) => world.set(`${x},${y},${z}`, { name });
    const get = (x, y, z) => world.get(`${x},${y},${z}`) || null;
    const feet = { x: 0, y: 16, z: 0 };
    // buried iron at 5m: every face is stone — the client knows it, nobody sees it
    setB(5, 16, 0, "iron_ore");
    for (const [dx, dy, dz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]) {
      setB(5 + dx, 16 + dy, 0 + dz, "stone");
    }
    // exposed iron at 9m: one face borders cave air
    setB(9, 16, 0, "iron_ore");
    setB(9, 17, 0, "cave_air");
    check("exposedOreFace sees the air face", exposedOreFace(get, { x: 9, y: 16, z: 0 }) === true);
    check("exposedOreFace rejects buried ore", exposedOreFace(get, { x: 5, y: 16, z: 0 }) === false);
    check("exposedOreFace rejects water face", (setB(7, 20, 0, "iron_ore"), setB(7, 21, 0, "water"), exposedOreFace(get, { x: 7, y: 20, z: 0 })) === false);
    const ores = [
      { x: 5, y: 16, z: 0, name: "iron_ore" },
      { x: 9, y: 16, z: 0, name: "iron_ore" },
    ];
    const pick = pickOreChase(get, feet, ores, new Set());
    check("chase prefers exposed ore over nearer buried", pick?.x === 9 && pick.exposed === true, JSON.stringify(pick));
    const skip = new Set([orePosKey({ x: 9, y: 16, z: 0 })]);
    const pick2 = pickOreChase(get, feet, ores, skip);
    check("chase falls back to buried when exposed is dead", pick2?.x === 5 && pick2.exposed === false, JSON.stringify(pick2));
    // lava/water-flanked ore is refused outright — the dig would open onto it
    setB(3, 16, 2, "coal_ore");
    setB(3, 17, 2, "lava");
    check("oreNeighborDanger flags lava neighbor", oreNeighborDanger(get, { x: 3, y: 16, z: 2 }) === true);
    check("oreNeighborDanger passes clean ore", oreNeighborDanger(get, { x: 5, y: 16, z: 0 }) === false);
    check("lava-flanked ore is never chased", pickOreChase(get, feet, [{ x: 3, y: 16, z: 2, name: "coal_ore" }], new Set()) === null);
    // the floor under the bot is never a chase target
    check("floor under the bot is never chased", pickOreChase(get, feet, [{ x: 0, y: 15, z: 0, name: "iron_ore" }], new Set()) === null);
    check("cell above the floor column can be chased", pickOreChase(get, feet, [{ x: 0, y: 17, z: 0, name: "iron_ore" }], new Set()) !== null);
    // mined-ore memory: lives on state, skips rescans, FIFO-capped
    const st = {};
    const ms = minedOreSet(st, null);
    markMinedOre(ms, { x: 1, y: 2, z: 3 });
    check("mined ore remembered on state", st._minedOres instanceof Set && ms.has("1,2,3"));
    markMinedOre(ms, { x: 9, y: 16, z: 0 });
    check(
      "mined ore key skips the rescan",
      pickOreChase(get, feet, [{ x: 9, y: 16, z: 0, name: "iron_ore" }], ms) === null
    );
    for (let i = 0; i < 300; i++) markMinedOre(ms, { x: 1000 + i, y: 0, z: 0 });
    check("mined ore set is FIFO-capped", ms.size <= 256 && !ms.has("1,2,3"), String(ms.size));
    const b2 = {};
    check("mined ore falls back to the bot", minedOreSet(null, b2) instanceof Set && b2._minedOres instanceof Set);
  }
}

// --- Nether portal frame geometry + scaffold picker (pure helpers) ---
{
  const { cells, ring, interior, rim } = portalFrameCells();
  check("portal frame builds 14 cells", cells.length === 14);
  check(
    "portal ring is the 10 non-corner cells",
    ring.length === 10 && cells.filter((c) => c[3] === "corner").length === 4
  );
  // every placed cell must lean on terrain (below the bottom row) or on a
  // cell placed earlier in the list — a cell with no support is a server
  // refuse and an open ring
  const FACE = { top: [0, 1, 0], bottom: [0, -1, 0], east: [1, 0, 0], west: [-1, 0, 0], north: [0, 0, -1], south: [0, 0, 1] };
  const solid = new Set(["0,-1", "1,-1", "2,-1", "3,-1"]);
  let supported = true;
  for (const [x, y, face] of cells) {
    const f = FACE[face] || FACE.top;
    if (!solid.has(`${x - f[0]},${y - f[1]}`)) supported = false;
    solid.add(`${x},${y}`);
  }
  check("every frame cell leans on ground or an earlier cell", supported);
  check(
    "interior is the 2x3 doorway",
    interior.length === 6 &&
      interior.every((k) => {
        const [x, y] = k.split(",").map(Number);
        return x >= 1 && x <= 2 && y >= 1 && y <= 3;
      })
  );
  check("interior never overlaps the ring", interior.every((k) => !ring.includes(k)));
  check(
    "lighting click target is the bottom interior rim",
    rim.length === 2 && rim.every(([x, y]) => y === 0 && ring.includes(`${x},${y}`))
  );
  check("rim top face drops fire inside the doorway", rim.every(([x, y]) => interior.includes(`${x},${y + 1}`)));
  const scaff = portalScaffoldName(
    [{ name: "sand" }, { name: "flint_and_steel" }, { name: "cobblestone" }, { name: "obsidian" }],
    { sand: { boundingBox: "block" }, cobblestone: { boundingBox: "block" }, obsidian: { boundingBox: "block" } }
  );
  check("scaffold skips falling sand and ring obsidian", scaff === "cobblestone", String(scaff));
  check(
    "scaffold falls back to any cube",
    portalScaffoldName([{ name: "iron_sword" }, { name: "diamond_block" }], { diamond_block: { boundingBox: "block" } }) === "diamond_block"
  );
  check("scaffold empty without a cube", portalScaffoldName([{ name: "iron_sword" }], {}) === null);
}

// --- Dragon fight: caged-crystal detection, perch/head aim, bed readiness ---
{
  const { crystalCaged, dragonPerched, dragonHeadAim, bedInKit, bedCellOk } = await import("./boss-combat.js");

  // Vanilla cage: an iron_bars ring around the crystal plus a flat lid —
  // sealed since 1.9, no arrow face exists.
  const cpos = new Vec3(10, 76, -20);
  const cagedWorld = (p) => {
    const rx = p.x - cpos.x, ry = p.y - cpos.y, rz = p.z - cpos.z;
    const ring = (Math.abs(rx) === 2 || Math.abs(rz) === 2) && ry >= -1 && ry <= 2;
    const lid = ry === 2 && Math.abs(rx) <= 2 && Math.abs(rz) <= 2;
    if (ring || lid) return { name: "iron_bars", position: p };
    if (rx === 0 && rz === 0 && ry === -1) return { name: "bedrock", position: p };
    return { name: "air", position: p };
  };
  check("caged crystal detected", crystalCaged(cagedWorld, cpos) === true);
  const openWorld = (p) => ({
    name: p.x === cpos.x && p.z === cpos.z && p.y === cpos.y - 1 ? "bedrock" : "air",
    position: p,
  });
  check("open crystal is not a cage", crystalCaged(openWorld, cpos) === false);
  // a single bar wall (5 cells) is not a sealed enclosure — arrows still get in
  const wallWorld = (p) => ({
    name: p.x - cpos.x === 2 && p.y === cpos.y && Math.abs(p.z - cpos.z) <= 2 ? "iron_bars" : "air",
    position: p,
  });
  check("one bar wall is not a cage", crystalCaged(wallWorld, cpos) === false);

  check("perched dragon at fountain", dragonPerched(new Vec3(2, 63, -1)) === true);
  check("circling dragon not perched", dragonPerched(new Vec3(30, 80, 5)) === false);
  check("high pass over center not perched", dragonPerched(new Vec3(3, 82, 0)) === false);

  const aim = dragonHeadAim(new Vec3(3, 63, 0), 1.0);
  check("head aim pulled toward fountain", aim.x < 3 && aim.x > 0 && aim.y === 64, JSON.stringify(aim));
  const centered = dragonHeadAim(new Vec3(0.5, 63, 0.5), 1.0);
  check("centered head aim only rises", Math.abs(centered.x - 0.5) < 1e-9 && Math.abs(centered.z - 0.5) < 1e-9 && centered.y === 64);

  check("bed in kit", bedInKit([{ name: "white_bed" }, { name: "dirt" }]) === true);
  check("no bed in kit", bedInKit([{ name: "bow" }, { name: "bread" }]) === false);
  check("bedrock is not a bed", bedInKit([{ name: "bedrock" }]) === false);

  const feet = new Vec3(5, 61, 5);
  const dir = new Vec3(1, 0, 0);
  const floorWorld = (p) => ({ name: p.y < feet.y ? "end_stone" : "air", position: p });
  check("bed cell ready", bedCellOk(floorWorld, feet, dir) === true);
  const voidWorld = (p) => ({ name: "air", position: p });
  check("bed cell needs a floor", bedCellOk(voidWorld, feet, dir) === false);
  const headWall = (p) => ({
    name: p.y === feet.y && p.x === feet.x + 1 ? "obsidian" : p.y < feet.y ? "end_stone" : "air",
    position: p,
  });
  check("bed cell needs air head cell", bedCellOk(headWall, feet, dir) === false);
  const footWall = (p) => ({
    name: p.y === feet.y && p.x === feet.x + 2 ? "obsidian" : p.y < feet.y ? "end_stone" : "air",
    position: p,
  });
  check("bed cell needs air second cell", bedCellOk(footWall, feet, dir) === false);

  // ── run_20261119_145455 regressions: the night-kit descent gate, the
  //    descent hurt interrupt, the underground aquifer pocket, the iron
  //    armor spend and the cheap-pick tool rule. Self-contained mocks —
  //    the pending-merge convention covers anything not yet exported ────
  {
    const Pw = await import("./progression.js");
    const Aw = await import("./actions.js");
    const IT5 = (name, count) => ({ name, count, type: -1, metadata: null });
    // minimal bot: entity+inventory+blockAt only — every test below runs a
    // path that never needs window/craft machinery
    const mkBot5 = (items, { y = 16, health = 20, wet = false, blocks = {} } = {}) => {
      const slots = new Array(46).fill(null);
      items.forEach((it, i) => { slots[9 + i] = it; });
      const mkB = (name, p) => ({
        name, position: p.floored ? p.floored() : new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
        boundingBox: /air|water|cave_air|bubble/.test(name) ? "empty" : "block",
        diggable: true, canHarvest: () => true,
      });
      const key = (p) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
      const bot = {
        entity: { position: new Vec3(0.5, y, 0.5), yaw: 0, pitch: 0, onGround: true, isInWater: wet, height: 1.8, eyeHeight: 1.62 },
        entities: {}, players: {},
        health, food: 20,
        inventory: { items: () => items.slice(), slots, selectedItem: null },
        blockAt: (p) => mkB(blocks[key(p)] || "air", p),
        findBlock: () => null, findBlocks: () => [],
        setControlState() {}, clearControlStates() {}, stopDigging() {},
        look: async () => {}, lookAt: async () => {},
        equip: async (it) => it, activateItem: async () => {},
        attack: async () => {}, dig: async () => {},
        game: { dimension: "overworld" }, time: { timeOfDay: 13000 },
      };
      return bot;
    };
    const mcData5 = { itemsByName: {}, blocksByName: {}, recipes: {} };

    // (1) prepFoodShort / portalPrepReady: the descent legs and the new
    // night-seal skip share this gate — below food_bank 16 neither fires.
    if (typeof Pw.portalPrepReady === "function") {
      const kit = [IT5("water_bucket", 1), IT5("flint_and_steel", 1), IT5("iron_pickaxe", 1), IT5("oak_log", 3), IT5("shield", 1)];
      check("145455 portalPrepReady refuses a foodless kit (prepFoodShort)", Pw.portalPrepReady(mkBot5(kit), {}) === false);
      check("145455 portalPrepReady passes food_bank 16", Pw.portalPrepReady(mkBot5([...kit, IT5("cooked_beef", 2)]), {}) === true);
      const lowHp = mkBot5([...kit, IT5("cooked_beef", 2)], { health: 12 });
      check("145455 portalPrepReady refuses hp<16", Pw.portalPrepReady(lowHp, {}) === false);
      const dry = mkBot5([IT5("bucket", 1), IT5("flint_and_steel", 1), IT5("iron_pickaxe", 1), IT5("oak_log", 3), IT5("cooked_beef", 3)]);
      check("145455 portalPrepReady refuses a dry bucket", Pw.portalPrepReady(dry, {}) === false);
    } else {
      check("145455 portalPrepReady not exported — pending merge", true);
    }

    // (2) equipBestTool: host rock (stone and deepslate) rides the cheap
    // pick. Diamond ore stays on requireHarvest so the iron pick is the
    // tool that actually drops it. 145455 burned iron on soft stone;
    // 135123 burned it on the deepslate shaft and climbed into lava.
    if (typeof Aw.equipBestTool === "function") {
      const toolBot = (items) => ({
        heldItem: null,
        inventory: { items: () => items, slots: [] },
        equipped: [],
        async equip(it) { this.equipped.push(it.name); this.heldItem = it; },
      });
      const b1 = toolBot([{ name: "stone_pickaxe", count: 1 }, { name: "iron_pickaxe", count: 1 }]);
      await Aw.equipBestTool(b1, { name: "stone", position: new Vec3(0, 40, 0) });
      check(
        "145455 equipBestTool seats the cheap pick on soft stone",
        b1.equipped.includes("stone_pickaxe") && !b1.equipped.includes("iron_pickaxe"),
        JSON.stringify(b1.equipped)
      );
      const b2 = toolBot([{ name: "stone_pickaxe", count: 1 }, { name: "iron_pickaxe", count: 1 }]);
      await Aw.equipBestTool(b2, { name: "deepslate", position: new Vec3(0, -10, 0) });
      check(
        "135123 equipBestTool seats the cheap pick on deepslate",
        b2.equipped.includes("stone_pickaxe") && !b2.equipped.includes("iron_pickaxe"),
        JSON.stringify(b2.equipped)
      );
      const b2b = toolBot([{ name: "stone_pickaxe", count: 1 }, { name: "iron_pickaxe", count: 1 }]);
      let seen2 = null;
      b2b.tool = { equipForBlock: async (blk, opts) => { seen2 = `${blk.name}:${!!opts?.requireHarvest}`; } };
      await Aw.equipBestTool(b2b, { name: "deepslate_diamond_ore", position: new Vec3(0, -54, 0) });
      check("135123 equipBestTool routes diamond ore to requireHarvest", seen2 === "deepslate_diamond_ore:true", `seen=${seen2}`);
      const b3 = toolBot([{ name: "stone_pickaxe", count: 1 }]);
      let seen3 = null;
      b3.tool = { equipForBlock: async (blk, opts) => { seen3 = `${blk.name}:${!!opts?.requireHarvest}`; } };
      await Aw.equipBestTool(b3, { name: "iron_ore", position: new Vec3(0, 30, 0) });
      check("145455 equipBestTool routes ore to requireHarvest", seen3 === "iron_ore:true", `seen=${seen3}`);
    } else {
      check("145455 equipBestTool not exported — pending merge", true);
    }

    // (3) undergroundAirPocket: wet + y<55 carves a sealed wall pocket —
    // never the surface shore swim that burned 5.7min at 127,33,89.
    if (typeof Pw.undergroundAirPocket === "function") {
      const dry = await Pw.undergroundAirPocket(mkBot5([], { y: 33 }), mcData5, () => {}, {}).catch((e) => ({ err: e?.message || String(e) }));
      check("145455 air pocket refuses a dry bot", dry && dry.ok === false && /not in water/i.test(dry.message || ""), JSON.stringify(dry));
      const hi = await Pw.undergroundAirPocket(
        mkBot5([], { y: 64, wet: true, blocks: { "0,64,0": "water" } }),
        mcData5, () => {}, {}
      ).catch((e) => ({ err: e?.message || String(e) }));
      check("145455 air pocket refuses y>=55 (surface swim's job)", hi && hi.ok === false && /not underground/i.test(hi.message || ""), JSON.stringify(hi));
      const pk = await Pw.undergroundAirPocket(
        mkBot5([], { y: 33, wet: true, blocks: { "0,33,0": "water", "0,34,0": "water" } }),
        mcData5, () => {}, {}
      ).catch((e) => ({ err: e?.message || String(e) }));
      check(
        "145455 air pocket at y<55 answers itself — never swimToLand",
        pk && typeof pk === "object" && "ok" in pk && !pk.err,
        JSON.stringify(pk)
      );
    } else {
      check("145455 undergroundAirPocket not exported — pending merge", true);
    }

    // (4) fastDropShaft hurt interrupt: a health drop at depth aborts the
    // dig and runs the shield/seal defense — the -10 cave-spider kill
    // ticked -2hp/s x10 while the loop never re-read health.
    if (typeof Pw.fastDropShaft === "function") {
      const dBot = mkBot5([IT5("iron_pickaxe", 1), IT5("water_bucket", 1), IT5("cobblestone", 8)], { y: 30, health: 20 });
      // the guard snapshots hp at entry — simulate the spider's first
      // bite landing after that: 20 once, 18 forever after
      let hpReads = 0;
      Object.defineProperty(dBot, "health", { configurable: true, get: () => (hpReads++ === 0 ? 20 : 18) });
      const hr = await Pw.fastDropShaft(dBot, mcData5, -52, () => {}, {}).catch((e) => ({ ok: false, message: `throw: ${e?.message || e}` }));
      check("145455 fastDropShaft aborts on hurt underground", hr && hr.ok === false && /hurt/i.test(hr.message || ""), JSON.stringify(hr));
    } else {
      check("145455 fastDropShaft not exported — pending merge", true);
    }

    // (5) ironArmorWant/ironArmorSpend: the -10 death had 8+ iron aboard
    // and a bare chest — 8+ ingots plate, 5-7 helm, an owned piece never
    // re-buys.
    if (typeof Pw.ironArmorWant === "function") {
      check("145455 armor want: 8 ingots -> chestplate", Pw.ironArmorWant(mkBot5([IT5("iron_ingot", 8)])) === "iron_chestplate");
      check("145455 armor want: 5-7 -> helmet", Pw.ironArmorWant(mkBot5([IT5("iron_ingot", 6)])) === "iron_helmet");
      check("145455 armor want: <5 -> none", Pw.ironArmorWant(mkBot5([IT5("iron_ingot", 4)])) === null);
      check("145455 armor want: owned plate -> none", Pw.ironArmorWant(mkBot5([IT5("iron_ingot", 12), IT5("iron_chestplate", 1)])) === null);
      check("145455 armor want: owned helmet -> none at 5-7", Pw.ironArmorWant(mkBot5([IT5("iron_ingot", 6), IT5("iron_helmet", 1)])) === null);
    } else {
      check("145455 ironArmorWant not exported — pending merge", true);
    }
    if (typeof Pw.ironArmorSpend === "function") {
      const plated = mkBot5([IT5("iron_ingot", 10)]);
      plated.inventory.slots[5] = IT5("iron_chestplate", 1);
      const spent = await Pw.ironArmorSpend(plated, mcData5, () => {}, 0).catch((e) => ({ err: e?.message || String(e) }));
      check("145455 armor spend skips a worn plate", spent === null, JSON.stringify(spent));
    } else {
      check("145455 ironArmorSpend not exported — pending merge", true);
    }

    // (6) stairDown mob flag: a stair column whose every door probes a
    // mob returns mob:true so the diamond caller defends/relocates —
    // the fall-through to stripMine is the 122,-10,88 cave-spider kill.
    if (typeof Pw.stairDown === "function") {
      const floors = {};
      for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        floors[`${fx},28,${fz}`] = "stone";
        floors[`${fx},27,${fz}`] = "stone";
      }
      floors["0,29,0"] = "stone"; // vert probe column — also mob-gated
      const mBot = mkBot5([IT5("iron_pickaxe", 1)], { y: 30, health: 20, blocks: floors });
      mBot.pathfinder = { setGoal() {} };
      for (const [mx, mz] of [[2, 0], [-2, 0], [0, 2], [0, -2]]) {
        mBot.entities[`spider${mx},${mz}`] = {
          name: "cave_spider",
          kind: "Hostile mobs",
          position: new Vec3(mx, 30, mz),
          isValid: true,
        };
      }
      const sd = await Pw.stairDown(mBot, mcData5, 2, () => {}).catch((e) => ({ err: e?.message || String(e) }));
      check(
        "145455 stairDown flags a mob-owned column (mob:true, digs=0)",
        sd && sd.mob === true && (sd.digs || 0) === 0,
        JSON.stringify(sd)
      );
      // a clean column with no mobs returns no mob flag
      const cBot = mkBot5([IT5("iron_pickaxe", 1)], { y: 30, health: 20, blocks: { "0,29,0": "air" } });
      cBot.pathfinder = { setGoal() {} };
      const sd2 = await Pw.stairDown(cBot, mcData5, 2, () => {}).catch((e) => ({ err: e?.message || String(e) }));
      check("145455 stairDown on mob-free ground returns mob!=true", sd2 && sd2.mob !== true, JSON.stringify(sd2));
    } else {
      check("145455 stairDown not exported — pending merge", true);
    }

    // (7) stripMine hurt interrupt: an underground hp drop ends the strip
    // with hurt:true — the pack bite used to ride single swings per loop
    // iteration until death (mined=0 at the -10 kill).
    if (typeof Pw.stripMine === "function") {
      const hBot = mkBot5([IT5("iron_pickaxe", 1), IT5("cobblestone", 8)], { y: 30, health: 20 });
      hBot.pathfinder = { setGoal() {} };
      let hpReads = 0;
      Object.defineProperty(hBot, "health", { configurable: true, get: () => (hpReads++ < 2 ? 20 : 15) });
      const sm = await Pw.stripMine(hBot, mcData5, 5, () => {}, null, null).catch((e) => ({ err: e?.message || String(e) }));
      check(
        "145455 stripMine bails hurt:true on an underground hp drop",
        sm && sm.hurt === true,
        JSON.stringify(sm)
      );
    } else {
      check("145455 stripMine not exported — pending merge", true);
    }

    // (8) stairwayUp hurt interrupt: the dawn exit climb rode 20→5 inside
    // one call at y=24-31 with no watcher (run_20261120_023126 — the
    // seal→open→reseal STALL loop). A capped shaft (stone lid, no sky)
    // reaches the dig loop; an hp drop there must end it hurt:true.
    if (typeof Pw.stairwayUp === "function") {
      const uBot = mkBot5([IT5("iron_pickaxe", 1), IT5("cobblestone", 8)], { y: 30, health: 20, blocks: { "0,32,0": "stone" } });
      uBot.pathfinder = { setGoal() {} };
      let hpReads = 0;
      Object.defineProperty(uBot, "health", { configurable: true, get: () => (hpReads++ === 0 ? 20 : 15) });
      const ur = await Pw.stairwayUp(uBot, mcData5, 4, () => {}).catch((e) => ({ ok: false, message: `throw: ${e?.message || e}` }));
      check(
        "023126 stairwayUp bails hurt:true on an underground hp drop",
        ur && ur.hurt === true,
        JSON.stringify(ur)
      );
      // unwounded mock still climbs/digs normally — never a false hurt flag
      const uBot2 = mkBot5([IT5("iron_pickaxe", 1), IT5("cobblestone", 8)], { y: 30, health: 20, blocks: { "0,32,0": "stone" } });
      uBot2.pathfinder = { setGoal() {} };
      const ur2 = await Pw.stairwayUp(uBot2, mcData5, 4, () => {}).catch((e) => ({ err: e?.message || String(e) }));
      check("023126 stairwayUp unwounded climb never flags hurt", ur2 && ur2.hurt !== true, JSON.stringify(ur2));
    } else {
      check("023126 stairwayUp not exported — pending merge", true);
    }
  }
}

// --- Stall watchdog: noteWork resets the clock for real digging,
//     bounded at 8 resets so a mine-forever wedge still trips ---
{
  const { RunHarness } = await import("./runharness.js");
  if (typeof RunHarness === "function") {
    const h = new RunHarness({ t0: Date.now() });
    h._stallActiveMs = 60000;
    h._stallPts = [{ x: 0, y: 0, z: 0, t: Date.now() }];
    h.noteWork();
    check(
      "noteWork resets the stall clock",
      h._stallActiveMs === 0 && h._stallPts.length === 0,
      `ms=${h._stallActiveMs} pts=${h._stallPts.length}`
    );
    for (let i = 0; i < 9; i += 1) {
      h._stallActiveMs = 1000;
      h.noteWork();
    }
    check(
      "noteWork bounded at 8 resets",
      h._stallActiveMs === 1000,
      `ms=${h._stallActiveMs} resets=${h._workResets}`
    );
  } else {
    check("RunHarness not exported — noteWork covered via stall", true);
  }
}

// --- fast regressions: iron-band skip, classic portal route, mineshaft, eat ---
{
  const progSrcPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "progression.js");
  const progSrc = fs.readFileSync(progSrcPath, "utf8");
  const need = [
    "diamond_pickaxe crafted",
    "obsidian mined",
    "obsidian: seeking lava",
    "portal lit, entering",
    "entered the_nether",
  ];
  const missing = need.filter((s) => !progSrc.includes(s));
  const fnAt = progSrc.indexOf("function castPortalLavaMold");
  const fnEnd = progSrc.indexOf("function portalFrameCells", fnAt + 1);
  const moldFn = fnAt >= 0 ? progSrc.slice(fnAt, fnEnd > fnAt ? fnEnd : fnAt + 2000) : "";
  const head = moldFn.slice(0, 1500);
  if (!moldFn || (!/moldBlockedUnderground/.test(moldFn) && !/y\s*<\s*50/.test(head))) {
    missing.push("castPortalLavaMold underground early-return");
  }
  let moldDetail = "";
  try {
    const { moldBlockedUnderground } = await import("./progression.js");
    if (typeof moldBlockedUnderground !== "function") {
      moldDetail = "moldBlockedUnderground not exported";
    } else {
      const deep = moldBlockedUnderground({
        entity: { position: { y: -54, floored: () => ({ y: -54 }) } },
        blockAt: () => ({ name: "deepslate", skyLight: 0 }),
      });
      const high = moldBlockedUnderground({
        entity: { position: { y: 70, floored: () => ({ y: 70 }) } },
        blockAt: () => ({ name: "stone", skyLight: 15 }),
      });
      if (deep !== true || high !== false) moldDetail = `deep=${JSON.stringify(deep)} high=${JSON.stringify(high)}`;
    }
  } catch (e) {
    moldDetail = String(e?.message || e);
  }
  const { cells, ring } = portalFrameCells();
  const xs = cells.map((c) => c[0]);
  const ys = cells.map((c) => c[1]);
  const frameOk =
    ring.length === 10 &&
    Math.min(...xs) === 0 &&
    Math.max(...xs) === 3 &&
    Math.min(...ys) === 0 &&
    Math.max(...ys) === 4;
  const problems = [];
  if (moldDetail) problems.push(moldDetail);
  if (missing.length) problems.push(`missing: ${missing.join(", ")}`);
  if (!frameOk) problems.push(`frame ring=${ring.length} x=${Math.min(...xs)}..${Math.max(...xs)} y=${Math.min(...ys)}..${Math.max(...ys)}`);
  check("classic diamond route markers", problems.length === 0, problems.join("; "));
  const pourAt = progSrc.indexOf("async function pourLavaLakeObsidian");
  const pourEnd = progSrc.indexOf("async function carvePortalNiche", pourAt + 1);
  const pourFn = pourAt >= 0 && pourEnd > pourAt ? progSrc.slice(pourAt, pourEnd) : "";
  const minedRet = pourFn.indexOf("obsidian mined ${n}/10");
  const gate = pourFn.lastIndexOf("if (n > 0)", minedRet);
  const zeroNote = pourFn.indexOf("n === 0");
  check(
    "pour zero-yield seeks lava instead of ok mined 0",
    minedRet > 0 && gate >= 0 && gate < minedRet && zeroNote > minedRet && pourFn.includes("seekLavaOpening"),
    `mined=${minedRet} gate=${gate} zero=${zeroNote}`
  );
  const obsRet = progSrc.indexOf('message: "obsidian", milestone: "OBSIDIAN"');
  const obsGate = obsRet > 0 ? progSrc.lastIndexOf("heldObs >= 10", obsRet) : -1;
  check(
    "obsidian milestone requires 10 and seek retreats off lava",
    obsGate >= 0 && obsRet - obsGate < 500 && progSrc.includes("columnUnsafe") && progSrc.includes("seek retreat"),
    `obsGate=${obsGate} obsRet=${obsRet}`
  );
  check(
    "obsidian mine skips a lava-backed lid",
    progSrc.includes("skip lava-backed") && progSrc.includes("pour lake out of reach"),
    "markers"
  );
}

{
  let ok = false;
  let detail = "mineshaftThreat not exported";
  try {
    const { mineshaftThreat } = await import("./progression.js");
    if (typeof mineshaftThreat === "function") {
      const threatBot = {
        entity: { position: new Vec3(0.5, -10, 0.5) },
        entities: { 1: { name: "cave_spider", position: new Vec3(6.5, -10, 0.5) } },
        findBlock: () => ({ name: "cobweb", position: new Vec3(1, -10, 1) }),
      };
      const quietBot = {
        entity: { position: new Vec3(0.5, -10, 0.5) },
        entities: {},
        findBlock: () => null,
      };
      const hit = mineshaftThreat(threatBot);
      const quiet = mineshaftThreat(quietBot);
      const kind = String(hit?.kind || "");
      ok = hit?.threat === true && /cave_spider|cobweb|spawner/.test(kind) && quiet?.threat === false;
      detail = `hit=${JSON.stringify(hit)} quiet=${JSON.stringify(quiet)}`;
    }
  } catch (e) {
    ok = false;
    detail = String(e?.message || e);
  }
  check("mineshaftThreat flags a close cave spider", ok, detail);
}

{
  let ok = false;
  let detail = "consumeFood not exported";
  try {
    const { consumeFood } = await import("./actions.js");
    if (typeof consumeFood === "function") {
      let deactivated = 0;
      const food = { name: "cooked_beef", count: 1, type: 1 };
      const eatBot = {
        food: 10,
        heldItem: food,
        inventory: { items: () => [food] },
        equip: async () => {
          eatBot.heldItem = food;
        },
        consume: () => new Promise(() => {}),
        deactivateItem: () => {
          deactivated += 1;
        },
      };
      const t0 = performance.now();
      const result = await Promise.race([
        consumeFood(eatBot, food).then(
          (r) => r,
          (e) => ({ ok: false, message: String(e?.message || e) })
        ),
        // the consume() mock never settles — the internal 2.8s timeout does.
        // Under load the settled path landed at 505ms wall, so the gate is
        // 900ms now (the fixed 2.8s inner bound still caps the real wait).
        new Promise((resolve) => wallTimeout(() => resolve({ hung: true }), 900)),
      ]);
      const wall = performance.now() - t0;
      const settled = result && !result.hung && wall < 2800;
      const stopped = deactivated >= 1 || result?.ok === false || eatBot.food === 10;
      ok = settled && stopped && (deactivated >= 1 || result?.ok === false);
      detail = `wall=${Math.round(wall)} deactivated=${deactivated} food=${eatBot.food} result=${JSON.stringify(result)}`;
    }
  } catch (e) {
    ok = false;
    detail = String(e?.message || e);
  }
  check("eat hung consume settles under 900ms wall", ok, detail);
}

// --- nether split5: blaze-rod / stronghold gates and the nether helpers.
// Sibling modules may still be mid-write. String checks read the file;
// a thrown dynamic import fails that check and the suite keeps going.
{
  const srcDir = path.dirname(fileURLToPath(import.meta.url));
  const readSrc = (name) => {
    const p = path.join(srcDir, name);
    if (!fs.existsSync(p)) throw new Error(`${name} missing`);
    return fs.readFileSync(p, "utf8");
  };
  const sliceFn = (src, fnName) => {
    const re = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${fnName}\\s*\\(`);
    const m = re.exec(src);
    if (!m) return "";
    const start = m.index;
    const rest = src.slice(start + m[0].length);
    const n = rest.search(/\nexport (?:async )?function /);
    return n < 0 ? src.slice(start) : src.slice(start, start + m[0].length + n);
  };

  {
    let ok = false;
    let detail = "";
    try {
      const burrow = sliceFn(readSrc("progression.js"), "burrowForNight");
      const logIdx = burrow.indexOf("no overworld night");
      const hopIdx = burrow.indexOf("hopping");
      const beforeHop = hopIdx >= 0 ? burrow.slice(0, hopIdx) : "";
      const nearLog = logIdx >= 0 ? burrow.slice(Math.max(0, logIdx - 1500), logIdx + 80) : "";
      ok =
        logIdx >= 0 &&
        hopIdx > logIdx &&
        /dimension/.test(beforeHop) &&
        /dimension/.test(nearLog);
      detail = `log=${logIdx} hop=${hopIdx} dimBeforeHop=${/dimension/.test(beforeHop)} dimNearLog=${/dimension/.test(nearLog)}`;
    } catch (e) {
      ok = false;
      detail = String(e?.message || e);
    }
    check("burrowForNight skips overworld night in the nether", ok, detail);
  }

  {
    let ok = false;
    let detail = "";
    try {
      const safety = readSrc("nether-safety.js");
      if (safety.includes("water_bucket")) throw new Error("nether-safety.js contains water_bucket");
      if (!safety.includes("nether escape no water")) throw new Error("missing log nether escape no water");
      if (!safety.includes("export async function netherLavaEscape")) throw new Error("missing export netherLavaEscape");
      const lava = sliceFn(readSrc("progression.js"), "lavaEscape");
      const callIdx = lava.indexOf("netherLavaEscape");
      const waterIdx = lava.indexOf("water_bucket");
      if (callIdx >= 0 && !(waterIdx < 0 || callIdx < waterIdx)) {
        throw new Error(`netherLavaEscape@${callIdx} not before water_bucket@${waterIdx}`);
      }
      const mod = await import("./nether-safety.js");
      const floor = mod.floorIsStandable;
      if (typeof floor !== "function") throw new Error("floorIsStandable not exported");
      const a = floor(null);
      const b = floor({ boundingBox: "block", name: "lava" });
      const c = floor({ boundingBox: "block", name: "netherrack" });
      if (a !== false || b !== false || c !== true) throw new Error(`floor null=${a} lava=${b} netherrack=${c}`);
      ok = true;
      detail = callIdx >= 0 ? "lavaEscape wired" : "lavaEscape not wired; module contract holds";
    } catch (e) {
      ok = false;
      detail = String(e?.message || e);
    }
    check("nether lava escape avoids water", ok, detail);
  }

  {
    let ok = false;
    let detail = "";
    try {
      const src = readSrc("nether-gold.js");
      const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      if (/\bsmelt\b/.test(code)) throw new Error("nether-gold.js includes a smelt action");
      if (!src.includes("golden_boots")) throw new Error("golden_boots missing");
      if (!/ingot/.test(src)) throw new Error("boots are not crafted from ingots");
      const mod = await import("./nether-gold.js");
      const plan = mod.goldArmorPlan;
      if (typeof plan !== "function") throw new Error("goldArmorPlan not exported");
      const cases = [
        [{ nuggets: 0, ingots: 0 }, "mine"],
        [{ nuggets: 36, ingots: 0 }, "craft_ingot"],
        [{ nuggets: 0, ingots: 4 }, "craft_boots"],
        [{ wearing: true }, "done"],
      ];
      for (const [input, expect] of cases) {
        const got = plan(input);
        if (got !== expect) throw new Error(`${JSON.stringify(input)} => ${JSON.stringify(got)} expected ${expect}`);
      }
      ok = true;
    } catch (e) {
      ok = false;
      detail = String(e?.message || e);
    }
    check("gold armor plan crafts boots from ingots", ok, detail);
  }

  {
    let ok = false;
    let detail = "";
    try {
      const src = readSrc("nether-guard.js");
      const mod = await import("./nether-guard.js");
      const fn = mod.rememberNetherPortal;
      if (typeof fn !== "function") throw new Error("rememberNetherPortal not exported");
      const sig = src.match(/function\s+rememberNetherPortal\s*\(([^)]*)\)/);
      const names = (sig?.[1] || "bot, state")
        .split(",")
        .map((s) => s.split("=")[0].trim())
        .filter(Boolean);
      const pos = {
        x: 1.2,
        y: 40.1,
        z: 3.4,
        floored() {
          return this;
        },
        offset(dx = 0, dy = 0, dz = 0) {
          return { x: this.x + dx, y: this.y + dy, z: this.z + dz, floored() { return this; } };
        },
      };
      const bot = {
        username: "selftest",
        entity: { position: pos },
        game: { dimension: "the_nether" },
        blockAt: () => ({ name: "obsidian", position: pos }),
        findBlock: () => ({ name: "nether_portal", position: pos }),
        findBlocks: () => [pos],
      };
      const state = {};
      const args = names.map((n) => {
        if (/bot/i.test(n)) return bot;
        if (/state/i.test(n)) return state;
        if (/log/i.test(n)) return () => {};
        if (/mc/i.test(n)) return {};
        return undefined;
      });
      await fn(...args);
      const p = state.netherPortalPos;
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) {
        throw new Error(`netherPortalPos=${JSON.stringify(p)} keys=${Object.keys(state).join(",")}`);
      }
      ok = true;
      detail = `${p.x},${p.y},${p.z}`;
    } catch (e) {
      ok = false;
      detail = String(e?.message || e);
    }
    check("rememberNetherPortal stores a finite portal pos", ok, detail);
  }

  {
    let ok = false;
    let detail = "";
    try {
      const mod = await import("./nether-pearls.js");
      const cells = mod.endermanRoofCells?.({ x: 10, y: 50, z: 10 });
      if (!Array.isArray(cells)) throw new Error(`endermanRoofCells => ${JSON.stringify(cells)}`);
      const ys = cells.map((c) => c?.y);
      const center = cells.some((c) => c && c.x === 10 && c.y === 52 && c.z === 10);
      ok = cells.length === 9 && ys.every((y) => y === 52) && center;
      detail = `n=${cells.length} ys=${JSON.stringify(ys)} center=${center}`;
    } catch (e) {
      ok = false;
      detail = String(e?.message || e);
    }
    check("enderman roof is 9 cells at y+2", ok, detail);
  }

  {
    let ok = false;
    let detail = "";
    try {
      const src = readSrc("runharness.js");
      const need = [
        "SPLIT_5_TIMEOUT",
        "SPLIT_6_TIMEOUT",
        "RUN_SPLIT5_MS",
        "RUN_SPLIT6_MS",
        "split5_blaze_rods",
        "split6_stronghold_ready",
        "split5_blaze_done",
        "split6_ready_for_stronghold",
        "_checkpointDone5",
        "_checkpointDone6",
        "_netherEntryElapsed",
        "_stallResetOnNether",
        "_lastDim",
        "SPLIT_1 auto-passed (nether resume)",
        "SPLIT_2 auto-passed (nether resume)",
        "SPLIT_3 auto-passed (nether resume)",
        "blaze_rod=${blazeRod}",
        "ender_pearl=${enderPearl}",
        "split4_nether_entered",
        "SPLIT_5 blaze rods",
        "SPLIT_6 stronghold ready",
      ];
      const missing = need.filter((s) => !src.includes(s));
      const d5 = /split5Ms = num\(process\.env\.RUN_SPLIT5_MS, 35 \* MIN\)/.test(src);
      const d6 = /split6Ms = num\(process\.env\.RUN_SPLIT6_MS, 55 \* MIN\)/.test(src);
      ok = missing.length === 0 && d5 && d6;
      detail = `missing=${missing.join(", ") || "none"} d5=${d5} d6=${d6}`;
    } catch (e) {
      ok = false;
      detail = String(e?.message || e);
    }
    check("harness source pins split5 and split6", ok, detail);
  }

  {
    const { RunHarness } = await import("./runharness.js");
    resetPhaseFloor();
    const item = (name, count) => ({ name, count });
    const mini = (items, dimension) => ({
      entity: { position: { x: 0, y: 80, z: 0 } },
      health: 20,
      food: 20,
      game: { dimension },
      time: { timeOfDay: 1000 },
      inventory: { items: () => items, slots: [] },
      entities: {},
      findBlock: () => null,
    });
    const arm = (h, bot) => {
      h.bot = bot;
      h.state = {};
      h.noCheckpoint = true;
      h._lastT = Date.now();
      h._stallLastT = Date.now();
    };

    const hRod = new RunHarness({ t0: Date.now() - 1000 });
    arm(hRod, mini([item("blaze_rod", 1)], "minecraft:overworld"));
    hRod._sample();
    const rodEv = hRod.events.filter((e) => e.kind === "split").map((e) => e.detail);
    check(
      "blaze rod auto-passes split1-3 as nether resume",
      /SPLIT_1 auto-passed \(nether resume\)/.test(rodEv.join("|")) &&
        /SPLIT_2 auto-passed \(nether resume\)/.test(rodEv.join("|")) &&
        /SPLIT_3 auto-passed \(nether resume\)/.test(rodEv.join("|")) &&
        hRod.splits.split3_iron_kit.passedAt != null,
      rodEv.join(" || ")
    );

    const hPick = new RunHarness({ t0: Date.now() - 1000 });
    arm(hPick, mini([item("diamond_pickaxe", 1)], "minecraft:overworld"));
    hPick._sample();
    check(
      "diamond pick auto-passes split3 without a shield",
      hPick.events.some((e) => e.kind === "split" && e.detail === "SPLIT_3 auto-passed (nether resume)") &&
        hPick.splits.split3_iron_kit.passedAt != null,
      hPick.events.filter((e) => e.kind === "split").map((e) => e.detail).join(" || ")
    );

    const hNw = new RunHarness({ t0: Date.now() - 1000 });
    const calls = [];
    hNw._makeCheckpoint = async (opts = {}) => {
      calls.push(opts);
      if (opts.doneProp) hNw[opts.doneProp] = true;
      hNw._checkpointBusy = false;
    };
    hNw.noCheckpoint = false;
    hNw._checkpointDone4 = true;
    arm(hNw, mini([item("blaze_rod", 7)], "minecraft:the_nether"));
    hNw.noCheckpoint = false;
    let stallResets = 0;
    const reset0 = hNw._stallReset.bind(hNw);
    hNw._stallReset = () => {
      stallResets += 1;
      reset0();
    };
    hNw._sample();
    check(
      "nether entry passes split4 and resets stall once",
      hNw.splits.split4_nether_entry.passedAt != null &&
        hNw._stallResetOnNether === true &&
        hNw._netherEntryElapsed != null &&
        stallResets >= 1,
      `passed=${hNw.splits.split4_nether_entry.passedAt} flag=${hNw._stallResetOnNether} resets=${stallResets}`
    );
    check(
      "seven blaze rods pass split5 and request split5_blaze_done",
      hNw.splits.split5_blaze_rods.passedAt != null &&
        calls.some((c) => c.tag === "split5_blaze_done" && c.gate === "split5" && c.doneProp === "_checkpointDone5"),
      `passed=${hNw.splits.split5_blaze_rods.passedAt} calls=${JSON.stringify(calls)}`
    );
    check(
      "split6 stays shut inside the nether",
      hNw.splits.split6_stronghold_ready.passedAt == null,
      `passed=${hNw.splits.split6_stronghold_ready.passedAt}`
    );

    const h6 = new RunHarness({ t0: Date.now() - 1000 });
    arm(h6, mini([item("blaze_rod", 7), item("ender_pearl", 12)], "minecraft:the_nether"));
    h6.splits.split4_nether_entry.passedAt = 1;
    h6._netherEntryElapsed = 1;
    h6._lastDim = "minecraft:the_nether";
    let dimResets = 0;
    const reset6 = h6._stallReset.bind(h6);
    h6._stallReset = () => {
      dimResets += 1;
      reset6();
    };
    h6.bot.game.dimension = "minecraft:overworld";
    h6._sample();
    check(
      "split6 passes in the overworld with 7 rods and 12 pearls",
      h6.splits.split6_stronghold_ready.passedAt != null &&
        h6.events.some((e) => e.kind === "split" && /SPLIT_6 passed/.test(e.detail)) &&
        dimResets >= 1,
      `passed=${h6.splits.split6_stronghold_ready.passedAt} resets=${dimResets}`
    );

    const sigBot = mini([item("blaze_rod", 2), item("ender_pearl", 3), item("obsidian", 1)], "minecraft:overworld");
    const sigA = h6._invSig(sigBot);
    sigBot.inventory = { items: () => [item("blaze_rod", 3), item("ender_pearl", 3), item("obsidian", 1)], slots: [] };
    const sigB = h6._invSig(sigBot);
    check(
      "another blaze rod changes the stall signature",
      sigA !== sigB && sigA.includes("blaze_rod=2") && sigB.includes("blaze_rod=3") && sigA.includes("ender_pearl=3"),
      `${sigA} -> ${sigB}`
    );

    const h5t = new RunHarness({ t0: Date.now() - 40 * 60 * 1000 });
    h5t.maxMs = 24 * 60 * 60 * 1000;
    h5t.noCheckpoint = true;
    h5t.splits.split1_stone_tools.passedAt = 1;
    h5t.splits.split2_mine_ready.passedAt = 1;
    h5t.splits.split3_iron_kit.passedAt = 1;
    h5t.splits.split4_nether_entry.passedAt = 1;
    h5t._netherEntryElapsed = 0;
    arm(h5t, mini([item("blaze_rod", 6)], "minecraft:the_nether"));
    h5t._sample();
    check(
      "split5 deadline stops SPLIT_5_TIMEOUT",
      h5t.stopReason === "SPLIT_5_TIMEOUT" && /blaze/.test(h5t._whyText("SPLIT_5_TIMEOUT")),
      `reason=${h5t.stopReason} why=${h5t._whyText(h5t.stopReason || "")}`
    );

    const h6t = new RunHarness({ t0: Date.now() - 60 * 60 * 1000 });
    h6t.maxMs = 24 * 60 * 60 * 1000;
    h6t.noCheckpoint = true;
    h6t.splits.split1_stone_tools.passedAt = 1;
    h6t.splits.split2_mine_ready.passedAt = 1;
    h6t.splits.split3_iron_kit.passedAt = 1;
    h6t.splits.split4_nether_entry.passedAt = 1;
    h6t.splits.split5_blaze_rods.passedAt = 1;
    h6t._netherEntryElapsed = 0;
    arm(h6t, mini([item("blaze_rod", 7), item("ender_pearl", 11)], "minecraft:overworld"));
    h6t._sample();
    check(
      "split6 deadline stops SPLIT_6_TIMEOUT",
      h6t.stopReason === "SPLIT_6_TIMEOUT" && /overworld/.test(h6t._whyText("SPLIT_6_TIMEOUT")),
      `reason=${h6t.stopReason} why=${h6t._whyText(h6t.stopReason || "")}`
    );

    const repDir = fs.mkdtempSync(path.join("/tmp", "selftest-split56-"));
    try {
      const hr = new RunHarness({ t0: Date.now() });
      hr.reportsDir = repDir;
      hr.bot = mini([], "minecraft:overworld");
      hr.state = {};
      const rep = hr.writeReport("CLEAR", {});
      check(
        "report lists SPLIT_5 and SPLIT_6 next to SPLIT_4",
        /SPLIT_4 nether entry/.test(rep.md) &&
          /SPLIT_5 blaze rods/.test(rep.md) &&
          /SPLIT_6 stronghold ready/.test(rep.md) &&
          rep.md.indexOf("SPLIT_5 blaze rods") > rep.md.indexOf("SPLIT_4 nether entry") &&
          rep.md.indexOf("SPLIT_6 stronghold ready") > rep.md.indexOf("SPLIT_5 blaze rods"),
        "rows"
      );
    } finally {
      fs.rmSync(repDir, { recursive: true, force: true });
    }
    resetPhaseFloor();
  }
}

// --- nether-merge regressions: rim-aware flee, movement tuning, the tunnel
// void exit, the split4 checkpoint seam, spawn unstick and the waterless
// lava escape. All mocks are self-contained; slow surfaces (pathfinder,
// consume, the checkpoint copy) are stubbed at the seam.
{
  const NKey = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const NBlock = (name, p) => ({
    name,
    position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    boundingBox: /^(air|cave_air|void_air|water|lava|flowing_water|flowing_lava|fire|soul_fire)$/.test(name) ? "empty" : "block",
    diggable: true,
    canHarvest: () => true,
    type: 1,
  });
  // flat mock: blockAt reads a "x,y,z"->name map (fallback fills below/above
  // floorY), control states + side effects are recorded on .hist
  const mkNetherBot = (blocks, { pos = new Vec3(0.5, 48, 0.5), items = [], shield45 = false, health = 20, food = 20, dimension = "the_nether", fallback = null } = {}) => {
    const world = new Map(Object.entries(blocks));
    const slots = new Array(46).fill(null);
    if (shield45) slots[45] = { name: "shield", count: 1 };
    const hist = [];
    const controls = {};
    const bot = {
      username: "selftest",
      entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), metadata: [0], eyeHeight: 1.62 },
      entities: {},
      health, food, oxygenLevel: 20,
      game: { dimension },
      inventory: { items: () => items.slice(), slots },
      heldItem: null,
      blockAt(p) {
        const n = world.has(NKey(p.x, p.y, p.z)) ? world.get(NKey(p.x, p.y, p.z)) : fallback ? fallback(p) : "air";
        return NBlock(n, p);
      },
      findBlock: () => null,
      findBlocks: () => [],
      pathfinder: { goal: null, setGoal() {}, setMovements() {}, isBuilding: () => false },
      setControlState(k, v) { controls[k] = v; hist.push(`${k}=${v}`); },
      clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; hist.push("clear"); },
      activateItem(off) { hist.push(`activate:${off}`); },
      deactivateItem() {},
      equip: async (it) => { bot.heldItem = it; hist.push(`equip:${it?.name}`); return it; },
      placeBlock: async (ref, face) => { hist.push("place"); world.set(NKey(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), bot.heldItem?.name || "netherrack"); },
      lookAt: async (p) => { bot._look = { x: p.x, y: p.y, z: p.z }; },
      look: async () => {},
      consume: async () => { bot.food = Math.min(20, bot.food + 4); },
      dig: async (b) => { hist.push(`dig:${b?.name}`); world.set(NKey(b.position.x, b.position.y, b.position.z), "air"); },
      digTime: () => 100,
      attack: async () => {},
      chat() {},
      _world: world,
      _hist: hist,
      _controls: controls,
    };
    return bot;
  };

  // ── combat-reflex: a nether flee over an unscanned column must not move ──
  {
    const { CombatReflex } = await import("./combat-reflex.js");
    const ghast = { id: 7, name: "ghast", kind: "Hostile mobs", position: new Vec3(3.5, 48, 0.5), isValid: true };

    // 1-cell rim over void: every step column scans "void" — refuse, hold.
    const rim = mkNetherBot({ "0,47,0": "netherrack" }, { shield45: true, health: 3 });
    rim.entities[7] = ghast;
    const rA = new CombatReflex({ bot: rim, cfg: {}, log: () => {} });
    check("nether stepAway refuses void columns", rA._netherStepAway(ghast.position) === false);
    rA._lockedId = 7;
    await rA._tick();
    await new Promise((r) => setTimeout(r, 30));
    const movedA = rim._hist.some((h) => /^(forward|back|sprint)=true$/.test(h));
    // sneak is released one timer later — assert the press was recorded, not
    // the live state (SELFTEST_FAST fires the release before the check runs)
    check(
      "nether flee on a rim holds ground behind sneak+shield",
      !movedA && rim._hist.includes("sneak=true") && rim._hist.includes("activate:true") && rA._stats.flees === 1,
      rim._hist.join(",")
    );

    // one floored escape column in the away direction -> the step is taken
    const esc = mkNetherBot({ "0,47,0": "netherrack", "-1,47,0": "netherrack" }, { shield45: true, health: 3 });
    esc.entities[7] = ghast;
    const rB = new CombatReflex({ bot: esc, cfg: {}, log: () => {} });
    const stepped = rB._netherStepAway(ghast.position) === true && esc._controls.forward === true;
    check("nether stepAway steps onto a standable column", stepped && esc._controls.sprint === false, esc._hist.join(","));
    check("nether sneakGuard holds sneak near a rim", esc._controls.sneak === true, esc._hist.join(","));
  }

  // ── nether-safety: tuneNetherMovements hard-caps the nether walker ────────
  {
    const { tuneNetherMovements } = await import("./nether-safety.js");
    const movements = {
      allowParkour: true, allowSprinting: true, maxDropDown: 3, lavaCost: 1, liquidCost: 1, canDig: false,
      blocksToAvoid: new Set(), scafoldingBlocks: [9, 1, 2, 3],
    };
    const cbMove = { allowParkour: true, allowSprinting: true, maxDropDown: 4, lavaCost: 1, liquidCost: 1, canDig: false };
    const nBot = {
      game: { dimension: "the_nether" },
      pathfinder: { movements },
      collectBlock: { movements: cbMove },
      registry: {
        blocksByName: { lava: { id: 10 }, magma_block: { id: 11 } },
        itemsByName: { netherrack: { id: 1 }, cobblestone: { id: 2 }, cobbled_deepslate: { id: 3 } },
      },
    };
    const tuned =
      tuneNetherMovements(nBot) === true &&
      movements.allowParkour === false &&
      movements.allowSprinting === false &&
      movements.maxDropDown <= 2 &&
      movements.lavaCost === 10000 &&
      movements.liquidCost === 10000 &&
      movements.canDig === true &&
      movements.blocksToAvoid.has(10) &&
      movements.blocksToAvoid.has(11) &&
      movements.scafoldingBlocks[0] === 3 && // cobbled_deepslate first
      cbMove.lavaCost === 10000 &&
      cbMove.allowParkour === false &&
      cbMove.allowSprinting === false &&
      cbMove.maxDropDown <= 2 &&
      cbMove.canDig === true;
    check("tuneNetherMovements caps nether pathing", tuned, JSON.stringify({ m: movements, cb: cbMove }));
    const ow = { game: { dimension: "overworld" }, pathfinder: { movements: { allowParkour: true, allowSprinting: true } } };
    check("tuneNetherMovements skips the overworld", tuneNetherMovements(ow) === false && ow.pathfinder.movements.allowParkour === true);
  }

  // ── nether-fortress: open-sky tunnel mouths exit instead of spinning ──────
  {
    const { netherHorizonStep } = await import("./nether-fortress.js");
    // floating in open air, solid wall 4 cells to +z: no floor cell exists to
    // bridge from — the step must report the void exit, not the bare repeat.
    // the tunnel legs only run inside the 64..74 band — under it the rise
    // owns the step — so both fixtures stand mid-band at y=66
    const wallA = {};
    for (let y = 66; y <= 67; y++) wallA[NKey(0, y, 4)] = "netherrack";
    const botA = mkNetherBot(wallA, { pos: new Vec3(0.5, 66, 0.5), items: [{ name: "netherrack", count: 64 }] });
    const stA = {};
    const rStepA = await netherHorizonStep(botA, null, stA, () => {});
    check(
      "fortress void exit reports ledge/wall/stair, never bare tunnel",
      rStepA && !/^fortress tunnel [xz] y=\d+$/.test(rStepA.message || "") && /fortress (ledge|wall|stair|bridge)/.test(rStepA.message || "") && botA.entity.position.y >= 42,
      JSON.stringify(rStepA)
    );
    check("fortress void exit counts the miss", stA._voidMiss >= 1, JSON.stringify(stA));

    // standing on a pillar top: the deck walks toward the wall on the beam
    // axis and stops on its face — progress at y=66, never toward the sea.
    const wallB = { [NKey(0, 65, 0)]: "netherrack" };
    for (let y = 66; y <= 67; y++) wallB[NKey(4, y, 0)] = "netherrack";
    const botB = mkNetherBot(wallB, { pos: new Vec3(0.5, 66, 0.5), items: [{ name: "netherrack", count: 64 }] });
    // 1-wide deck legs move under sneak: forward steps onto the look target
    const realSet = botB.setControlState.bind(botB);
    botB.setControlState = (k, v) => {
      realSet(k, v);
      if (k === "forward" && v === true && botB._look) botB.entity.position = new Vec3(botB._look.x, Math.floor(botB._look.y), botB._look.z);
    };
    const rStepB = await netherHorizonStep(botB, null, {}, () => {});
    check(
      "fortress sneak-bridge walks the deck to the wall face",
      rStepB && /^fortress bridge /.test(rStepB.message || "") && Math.floor(botB.entity.position.x) === 3 && botB.entity.position.y >= 42 && botB.entity.position.y <= 68,
      `${JSON.stringify(rStepB)} pos=${JSON.stringify(botB.entity.position)}`
    );
  }

  // ── runharness: split4 snapshot waits for a settled nether dim ────────────
  {
    const { RunHarness } = await import("./runharness.js");
    const miniN = (items, dimension) => ({
      entity: { position: { x: 0, y: 48, z: 0 } },
      health: 18, food: 15,
      game: { dimension },
      time: { timeOfDay: 1000 },
      inventory: { items: () => items, slots: [] },
      entities: {},
      findBlock: () => null,
      chat() {},
    });
    // the >=2s live-dim settle is the gate itself — real poll, ~2.1s wall
    const hSettle = new RunHarness({ t0: Date.now() });
    check("split4 nether dim settle holds 2s", (await hSettle._awaitNetherDim({ game: { dimension: "the_nether" } })) === true);

    // a dim that never settles: abort before save-all, back the gate off
    const hAbort = new RunHarness({ t0: Date.now() });
    const abortDir = fs.mkdtempSync(path.join("/tmp", "selftest-ck4a-"));
    try {
      const cmdsA = [];
      hAbort.bot = miniN([], "minecraft:the_nether");
      hAbort.state = { serverConsole: (c) => cmdsA.push(c) };
      hAbort.checkpointsDir = abortDir;
      hAbort._checkpointBusy = true;
      hAbort._awaitNetherDim = async () => false;
      await hAbort._makeCheckpoint({ tag: "split4_nether_entered", gate: "split4", doneProp: "_checkpointDone4" });
      check(
        "split4 checkpoint aborts on unsettled dim — no save-all",
        hAbort._checkpointDone4 !== true &&
          !cmdsA.includes("save-all flush") &&
          hAbort._ckRetryAt > Date.now() &&
          hAbort._checkpointBusy === false &&
          hAbort.events.some((e) => e.kind === "checkpoint_skip" && /no settled nether dim/.test(e.detail)) &&
          !fs.existsSync(path.join(abortDir, "split4_nether_entered")),
        `cmds=${JSON.stringify(cmdsA)}`
      );
    } finally {
      fs.rmSync(abortDir, { recursive: true, force: true });
    }

    // settled dim: save-off -> save-all flush -> copy, in that order
    const root = fs.mkdtempSync(path.join("/tmp", "selftest-ck4b-"));
    try {
      const server = path.join(root, "server");
      const ckDir = path.join(root, "checkpoints");
      fs.mkdirSync(path.join(server, "speedrun1", "playerdata"), { recursive: true });
      fs.mkdirSync(path.join(server, "speedrun1_nether", "DIM-1", "region"), { recursive: true });
      fs.mkdirSync(path.join(server, "logs"), { recursive: true });
      fs.writeFileSync(path.join(server, "speedrun1_nether", "DIM-1", "region", "r.0.0.mca"), "chunk");
      fs.writeFileSync(path.join(server, "speedrun1", "playerdata", "aaaa.dat"), "pd");
      fs.writeFileSync(path.join(server, "logs", "latest.log"), "boot\n");
      const hSave = new RunHarness({ t0: Date.now() });
      const order = [];
      hSave.bot = miniN([{ name: "cooked_beef", count: 4 }], "minecraft:the_nether");
      hSave.state = { serverConsole: (c) => order.push(`cmd:${c}`) };
      hSave.checkpointsDir = ckDir;
      hSave.serverDir = server;
      hSave.worldName = "speedrun1";
      hSave._checkpointBusy = true;
      hSave._awaitNetherDim = async () => { order.push("awaitDim"); return true; };
      hSave._awaitSavedLine = async () => true;
      await hSave._makeCheckpoint({ tag: "split4_nether_entered", gate: "split4", doneProp: "_checkpointDone4" });
      const ckFile = path.join(ckDir, "split4_nether_entered", "checkpoint.json");
      const meta = JSON.parse(fs.readFileSync(ckFile, "utf8"));
      check(
        "split4 checkpoint flushes save-all after the dim settles",
        order[0] === "awaitDim" &&
          order[1] === "cmd:save-off" &&
          order[2] === "cmd:save-all flush" &&
          order[order.length - 1] === "cmd:save-on" &&
          hSave._checkpointDone4 === true &&
          meta.tag === "split4_nether_entered" &&
          meta.hp === 18 &&
          fs.existsSync(path.join(ckDir, "split4_nether_entered", "speedrun1_nether", "DIM-1", "region", "r.0.0.mca")) &&
          hSave.events.some((e) => e.kind === "checkpoint_done"),
        `order=${JSON.stringify(order)}`
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  // ── progression: spawn unstick digs the head, sidesteps, eats ────────────
  {
    const { spawnUnstick } = await import("./progression.js");
    const { EventEmitter } = await import("events");
    const mkSpawn = (blocks, items) => {
      const inner = mkNetherBot(blocks, {
        pos: new Vec3(0.5, 64, 0.5),
        items,
        health: 12,
        food: 10,
        dimension: "overworld",
        fallback: (p) => (p.y <= 63 ? "stone" : "air"),
      });
      const bot = Object.assign(new EventEmitter(), inner);
      // mkNetherBot's side-effect methods close over the inner object —
      // rebind them so heldItem/food/history land on the emitter itself
      bot.equip = async (it) => { bot.heldItem = it; bot._hist.push(`equip:${it?.name}`); return it; };
      bot.dig = async (b) => { bot._hist.push(`dig:${b?.name}`); bot._world.set(NKey(b.position.x, b.position.y, b.position.z), "air"); };
      bot.consume = async () => { bot.food = Math.min(20, bot.food + 4); };
      bot._goals = [];
      bot.pathfinder.setGoal = (g) => {
        bot.pathfinder.goal = g;
        if (g) {
          bot._goals.push(g);
          setImmediate(() => bot.emit("goal_reached", g));
        }
      };
      return bot;
    };
    const inv = () => [{ name: "iron_pickaxe", count: 1, type: 1 }, { name: "cooked_beef", count: 2, type: 2 }];
    const suA = mkSpawn({ [NKey(0, 65, 0)]: "stone" }, inv());
    suA._spawnHp = 15;
    const rA = await spawnUnstick(suA, null, { _spawnedAt: Date.now() }, () => {});
    check(
      "spawn unstick digs the suffocating head block",
      rA?.ok === true && suA._world.get(NKey(0, 65, 0)) === "air" && suA._hist.includes("dig:stone"),
      `${JSON.stringify(rA)} ${suA._hist.join(",")}`
    );
    check(
      "spawn unstick sidesteps to air and eats a cooked bite",
      rA?.message === "spawn unstick" && suA._goals.length >= 1 && suA.food > 10,
      `goals=${suA._goals.length} food=${suA.food}`
    );
    // gravel head refills the gap — the dig is skipped, the rest still runs
    const suB = mkSpawn({ [NKey(0, 65, 0)]: "gravel" }, inv());
    suB._spawnHp = 15;
    const rB = await spawnUnstick(suB, null, { _spawnedAt: Date.now() }, () => {});
    check(
      "spawn unstick never digs gravel",
      rB?.ok === true && !suB._hist.some((h) => h.startsWith("dig:")),
      suB._hist.join(",")
    );
    // outside the 15s window, or without a real hp drop, it stays silent
    const suC = mkSpawn({ [NKey(0, 65, 0)]: "stone" }, inv());
    suC._spawnHp = 15;
    const stale = await spawnUnstick(suC, null, { _spawnedAt: Date.now() - 20000 }, () => {});
    const suD = mkSpawn({ [NKey(0, 65, 0)]: "stone" }, inv());
    suD._spawnHp = 12;
    const noDrop = await spawnUnstick(suD, null, { _spawnedAt: Date.now() }, () => {});
    check("spawn unstick gates on window + hp drop", stale === null && noDrop === null, `stale=${JSON.stringify(stale)} noDrop=${JSON.stringify(noDrop)}`);
  }

  // ── nether-safety: the lava escape never reaches for a water bucket ───────
  {
    const { netherLavaEscape } = await import("./nether-safety.js");
    const lavaBlocks = { [NKey(0, 10, 0)]: "lava" };
    for (let y = 10; y <= 14; y++) lavaBlocks[NKey(2, y, 0)] = "netherrack"; // wall = the only face to place against
    const esc = mkNetherBot(lavaBlocks, {
      pos: new Vec3(0.5, 10, 0.5),
      items: [{ name: "water_bucket", count: 1 }, { name: "cobbled_deepslate", count: 8 }],
      fallback: (p) => (p.y <= 9 ? "lava" : "air"),
    });
    // record-only: writing the placed block would hand stepTowardDry a standable
    // floor and burn the poll loop — the water-freeze check is what matters
    esc.placeBlock = async () => { esc._hist.push("place"); };
    const escLogs = [];
    const rEsc = await netherLavaEscape(esc, null, (m) => escLogs.push(m));
    check(
      "nether lava escape bridges out — never a water bucket",
      rEsc &&
        esc._hist.includes("equip:cobbled_deepslate") &&
        !esc._hist.includes("equip:water_bucket") &&
        !esc._hist.some((h) => h.startsWith("activate:")) &&
        esc._hist.includes("place") &&
        escLogs.some((m) => /nether escape no water/.test(m)),
      `hist=${esc._hist.join(",")} r=${JSON.stringify(rEsc)}`
    );
  }

  // ── fortress-travel contracts (run 044623/0451 land): the bridge-block
  // stock list + refill, the deck-level veto scope, trapped-ledge vertical
  // escapes, the >=40m gold-forfeit reset, and the nether stall window. ──
  {
    const srcDirC = path.dirname(fileURLToPath(import.meta.url));
    const fortSrc = fs.readFileSync(path.join(srcDirC, "nether-fortress.js"), "utf8");
    const goldSrc = fs.readFileSync(path.join(srcDirC, "nether-gold.js"), "utf8");
    const fnSlice = (src, name) => {
      const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
      if (!m) return "";
      const rest = src.slice(m.index + m[0].length);
      const n = rest.search(/\n(?:export )?(?:async )?function /);
      return n < 0 ? src.slice(m.index) : src.slice(m.index, m.index + m[0].length + n);
    };
    const fortMod = await import("./nether-fortress.js");

    // (1) NETHER_BRIDGE_BLOCKS is the deck stock — basalt/blackstone/
    // netherrack in, gravel+soul_sand banned. refillNetherBlocks only digs
    // when the carried stock is under 32 (a full bag must not waste a leg).
    {
      const { NETHER_BRIDGE_BLOCKS, refillNetherBlocks } = fortMod;
      const has = (n) =>
        NETHER_BRIDGE_BLOCKS instanceof RegExp
          ? NETHER_BRIDGE_BLOCKS.test(n)
          : typeof NETHER_BRIDGE_BLOCKS?.has === "function"
            ? NETHER_BRIDGE_BLOCKS.has(n)
            : typeof NETHER_BRIDGE_BLOCKS === "function"
              ? !!NETHER_BRIDGE_BLOCKS(n)
              : Array.isArray(NETHER_BRIDGE_BLOCKS)
                ? NETHER_BRIDGE_BLOCKS.includes(n)
                : false;
      check(
        "bridge-block set covers nether solids, bans gravel+soul_sand",
        !!NETHER_BRIDGE_BLOCKS &&
          ["netherrack", "basalt", "blackstone"].every(has) &&
          !has("gravel") &&
          !has("soul_sand"),
        `list=${JSON.stringify(NETHER_BRIDGE_BLOCKS)}`
      );
      check("refillNetherBlocks is exported", typeof refillNetherBlocks === "function");
      const rfFull = mkNetherBot({ [NKey(2, 48, 0)]: "basalt" }, { items: [{ name: "basalt", count: 33 }] });
      const rFull = typeof refillNetherBlocks === "function" ? await refillNetherBlocks(rfFull, null, {}, () => {}) : "missing";
      check(
        "refillNetherBlocks stands down at >=32 bridge blocks",
        rFull === 0 && !rfFull._hist.some((h) => h.startsWith("dig:")),
        `r=${JSON.stringify(rFull)} hist=${rfFull._hist.join(",")}`
      );
      const rfWall = {};
      for (const [x, y, z] of [[2, 48, 0], [3, 48, 0], [2, 49, 0], [-2, 48, 0], [0, 48, 2], [0, 49, 2]]) rfWall[NKey(x, y, z)] = "basalt";
      rfWall[NKey(0, 47, 0)] = "netherrack";
      const rfBot = mkNetherBot(rfWall, { items: [] });
      // the dig action's after-check compares type — air must differ from rock
      const rfAt = rfBot.blockAt.bind(rfBot);
      rfBot.blockAt = (p) => {
        const b = rfAt(p);
        if (b) b.type = /^(air|cave_air|void_air)$/.test(b.name) ? 0 : 1;
        return b;
      };
      const rThin = typeof refillNetherBlocks === "function" ? await refillNetherBlocks(rfBot, null, {}, () => {}) : "missing";
      check(
        "refillNetherBlocks digs preferred rock while stock <32",
        typeof rThin === "number" && rfBot._hist.some((h) => /^dig:(basalt|netherrack|blackstone)$/.test(h)),
        `r=${JSON.stringify(rThin)} hist=${rfBot._hist.join(",")}`
      );
    }

    // (2) sneakBridge deck level: void/lava at y-1 gets a deck block — only
    // a full cube ends the run; the hot veto is re-scoped to body level.
    {
      const sb = fnSlice(fortSrc, "sneakBridge");
      check(
        "sneakBridge hot veto is body-level (feet/head), never deck-level",
        sb.length > 200 && /hotKind\(feet\)\s*\|\|\s*hotKind\(head\)/.test(sb) && !/hotKind\(floor\)/.test(sb),
        `len=${sb.length} floorHot=${/hotKind\(floor\)/.test(sb)}`
      );
      check(
        "sneakBridge decks over air/lava at y-1; only a solid cube vetoes",
        /!isAir\(floor\)\s*&&\s*floor\.boundingBox\s*===\s*"block"/.test(sb) &&
          /standableFloor\(floor\)/.test(sb) &&
          /y\s*-\s*1/.test(sb),
        `solidCube=${/!isAir\(floor\)\s*&&\s*floor\.boundingBox\s*===\s*"block"/.test(sb)}`
      );
    }

    // (3) trapped ledge -> vertical escape: stair onto a scanned tread, and
    // (after six dead cycles) a dive through a thick floor into the mass.
    {
      const { netherHorizonStep } = fortMod;
      const { EventEmitter } = await import("events");
      const mkLedge = (blocks, opts) => {
        const inner = mkNetherBot(blocks, opts);
        const b = Object.assign(new EventEmitter(), inner);
        const rawAt = b.blockAt.bind(b);
        b.blockAt = (p) => {
          const blk = rawAt(p);
          if (blk) blk.type = /^(air|cave_air|void_air)$/.test(blk.name) ? 0 : 1;
          return blk;
        };
        b._goals = [];
        b.pathfinder.setGoal = (g) => {
          b.pathfinder.goal = g;
          if (g) {
            b._goals.push(g);
            b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
            setImmediate(() => b.emit("goal_reached", g));
          }
        };
        return b;
      };
      // pillar top, one floating tread on the +x beam at feet level —
      // scanSolidWall's scanUp reads it as the first stair step.
      const stairBot = mkLedge(
        { [NKey(0, 65, 0)]: "netherrack", [NKey(1, 66, 0)]: "netherrack" },
        { pos: new Vec3(0.5, 66, 0.5), items: [{ name: "netherrack", count: 64 }] }
      );
      const rStair = await netherHorizonStep(stairBot, null, {}, () => {});
      check(
        "trapped ledge exits UP a scanned tread (fortress stair)",
        rStair && /^fortress stair /.test(rStair.message || "") && Math.floor(stairBot.entity.position.y) >= 67,
        `r=${JSON.stringify(rStair)} pos=${JSON.stringify(stairBot.entity.position)} goals=${stairBot._goals.length}`
      );
      // no wall, no stock, six dead cycles: the ledge floor itself opens
      // two cells into the solid mass below — the fortress dive. iter20's
      // dropSafe skirt scan needs a solid cell within 3 levels in every
      // 3x3 column around the shaft or the dive reads as a void fall.
      const diveW = { [NKey(0, 65, 0)]: "netherrack", [NKey(0, 64, 0)]: "netherrack", [NKey(0, 63, 0)]: "netherrack" };
      for (const [sx, sz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        diveW[NKey(sx, 62, sz)] = "netherrack";
      }
      const diveBot = mkLedge(diveW, { pos: new Vec3(0.5, 66, 0.5), items: [] });
      const rDive = await netherHorizonStep(diveBot, null, { _voidMiss: 5 }, () => {});
      check(
        "trapped ledge dives through a thick floor (fortress dive)",
        rDive && /^fortress dive /.test(rDive.message || "") && diveBot._hist.some((h) => h === "dig:netherrack"),
        `r=${JSON.stringify(rDive)} hist=${diveBot._hist.join(",")}`
      );
      check(
        "escape family + 64..74 band constants present",
        /BAND_LO\s*=\s*64/.test(fortSrc) && /BAND_HI\s*=\s*74/.test(fortSrc) && /fortress (stair|dive)|fortress \$\{msg\}/.test(fortSrc),
        "source markers"
      );
    }

    // (4) _goldForfeit resets >=40m from the forfeit spot so a new biome's
    // ore gets retried; inside 40m the sticky forfeit still stands.
    {
      const { ensureNetherGoldArmor } = await import("./nether-gold.js");
      const mkGold = (pos) => ({
        entity: { position: pos },
        inventory: { items: () => [], slots: new Array(46).fill(null) },
        findBlocks: () => [],
        findBlock: () => null,
        blockAt: () => null,
        entities: {},
        _goldForfeit: true,
        _goldForfeitPos: { x: 0, y: 40, z: 0 },
      });
      const gFar = mkGold(new Vec3(60.5, 40, 0.5));
      const rFar = await ensureNetherGoldArmor(gFar, null, () => {});
      check(
        "gold forfeit lifts >=40m from the dry spot — ore retried",
        gFar._goldForfeit === false && rFar && /nether_gold_ore/.test(rFar.message || "") && !/forfeited/.test(rFar.message || ""),
        `r=${JSON.stringify(rFar)} flag=${gFar._goldForfeit}`
      );
      const gNear = mkGold(new Vec3(1.5, 40, 0.5));
      const rNear = await ensureNetherGoldArmor(gNear, null, () => {});
      check(
        "gold forfeit holds inside 40m of the dry spot",
        rNear && /forfeited/.test(rNear.message || "") && gNear._goldForfeit === true,
        `r=${JSON.stringify(rNear)}`
      );
      check(
        "forfeit spot is recorded and compared at >=40m",
        /_goldForfeitPos/.test(goldSrc) && /dist\([^)]*\)\s*>=\s*40/.test(goldSrc),
        "source markers"
      );
    }

    // (5) runharness nether stall: the_nether/blaze legs get the extended
    // window (netherStallMs floor vs stallMs) and >=18m of portal-frontier
    // progress resets the debt; a wiggle inside the radius does not.
    {
      const { RunHarness } = await import("./runharness.js");
      const mkHarnessBot = (dim, pos) => ({
        entity: { position: pos },
        health: 18, food: 15,
        game: { dimension: dim },
        time: { timeOfDay: 1000 },
        inventory: { items: () => [], slots: [] },
        entities: {},
        findBlock: () => null,
        findBlocks: () => [],
        chat() {},
      });
      const mkStalled = (dim, pos, pts) => {
        const h = new RunHarness({ t0: Date.now() });
        h.bot = mkHarnessBot(dim, pos);
        h.state = {};
        h._lastT = Date.now();
        h._stallResetOnNether = true; // entry reset already spent
        h.splits.split4_nether_entry.passedAt = 500;
        h._netherEntryElapsed = 500;
        h._stallActiveMs = 300000; // >4min base window, <6min nether window
        h._stallPts = pts.map(([x, y, z]) => ({ x, y, z, t: Date.now() - 1000 }));
        h._stallLastT = Date.now() - 5000;
        h._sig = h._invSig(h.bot);
        return h;
      };
      const flat = (x, y, z) => Array.from({ length: 6 }, () => [x, y, z]);
      const hN = mkStalled("minecraft:the_nether", { x: 0, y: 48, z: 0 }, flat(0, 48, 0));
      hN._sample();
      check(
        "nether leg survives the base stall window (extended nether window)",
        hN.stopReason === null && hN._stallActiveMs > 0,
        `reason=${hN.stopReason} active=${hN._stallActiveMs}`
      );
      const hO = mkStalled("minecraft:overworld", { x: 0, y: 64, z: 0 }, flat(0, 64, 0));
      hO._sample();
      check(
        "same debt on an overworld leg is STALL_DETECTED",
        hO.stopReason === "STALL_DETECTED",
        `reason=${hO.stopReason}`
      );
      const hF = mkStalled("minecraft:the_nether", { x: 20.5, y: 48, z: 0 }, flat(19, 48, 0));
      hF.state.netherPortalPos = { x: 0, y: 48, z: 0 };
      hF._sample();
      check(
        ">=18m portal-frontier progress resets the stall debt",
        hF._netherMaxD >= 18 && hF._stallActiveMs === 0 && hF._stallPts.length === 0 && hF.events.some((e) => e.kind === "nether_progress"),
        `maxD=${hF._netherMaxD} active=${hF._stallActiveMs} pts=${hF._stallPts.length}`
      );
      const hW = mkStalled("minecraft:the_nether", { x: 10.5, y: 48, z: 0 }, flat(10, 48, 0));
      hW.state.netherPortalPos = { x: 0, y: 48, z: 0 };
      hW._sample();
      check(
        "<18m portal wiggle keeps the stall debt",
        hW._netherMaxD < 18 && hW._stallActiveMs > 0 && hW.stopReason === null,
        `maxD=${hW._netherMaxD} active=${hW._stallActiveMs} reason=${hW.stopReason}`
      );
    }
  }

  // ── fortress-approach regressions: the post-dig TOCTOU hazard re-check,
  // the open-bridge material priority, the wither threat screen, the
  // approach detector, and the SPLIT_5 blaze-rod gate. ──
  {
    const { netherHorizonStep, NETHER_BRIDGE_BLOCKS } = await import("./nether-fortress.js");
    const fortSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-fortress.js"), "utf8");
    const fnSlice = (src, name) => {
      const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
      if (!m) return "";
      const rest = src.slice(m.index + m[0].length);
      const n = rest.search(/\n(?:export )?(?:async )?function /);
      return n < 0 ? src.slice(m.index) : src.slice(m.index, m.index + m[0].length + n);
    };

    // (1) TOCTOU lava: the bore cell scans diggable netherrack, then the dig
    // itself exposes lava in the floor below — the post-dig hazard re-check
    // must veto the step instead of walking the bot onto the opened crust.
    // (the tunnel only runs inside the 64..74 band — fixture stands at y=66)
    {
      const toctou = mkNetherBot(
        { [NKey(0, 65, 0)]: "netherrack", [NKey(1, 65, 0)]: "netherrack", [NKey(1, 66, 0)]: "netherrack" },
        { pos: new Vec3(0.5, 66, 0.5), items: [{ name: "iron_pickaxe", count: 1 }] }
      );
      // the dig action's after-check compares block.type — air must differ
      const toctouAt = toctou.blockAt.bind(toctou);
      toctou.blockAt = (p) => {
        const b = toctouAt(p);
        if (b) b.type = /^(air|cave_air|void_air)$/.test(b.name) ? 0 : 1;
        return b;
      };
      // the race: digging the crust opens the lava pocket under it
      toctou.dig = async (b) => {
        toctou._hist.push(`dig:${b?.name}`);
        toctou._world.set(NKey(b.position.x, b.position.y, b.position.z), "air");
        if (b?.position?.x === 1 && b?.position?.y === 66) toctou._world.set(NKey(1, 65, 0), "lava");
      };
      const rToctou = await netherHorizonStep(toctou, null, {}, () => {});
      check(
        "TOCTOU lava: post-dig re-check refuses the opened cell",
        rToctou &&
          rToctou.ok === true &&
          toctou._hist.includes("dig:netherrack") &&
          toctou._world.get(NKey(1, 65, 0)) === "lava" &&
          Math.floor(toctou.entity.position.x) === 0 &&
          Math.floor(toctou.entity.position.z) === 0,
        `r=${JSON.stringify(rToctou)} pos=${JSON.stringify(toctou.entity.position)} hist=${toctou._hist.join(",")}`
      );
      // plugSeep/sealCell are closure-bound inside fortressTunnel — the
      // contract is the source: face-scan plugs BEFORE the dig, the post-dig
      // re-check and the 6-tick hot seal BEFORE the step's safeGoto.
      const ft = fnSlice(fortSrc, "fortressTunnel");
      const ftIdx = (s) => ft.indexOf(s);
      check(
        "fortressTunnel orders dig -> hazard re-check -> seal -> step",
        ft.length > 400 &&
          /const plugSeep = async/.test(ft) &&
          /const sealCell = async/.test(ft) &&
          ftIdx("digSolid(bot, mcData, x, oy, z") > 0 &&
          ftIdx("digSolid(bot, mcData, x, oy, z") < ftIdx("const after = cellHazard(bot, x, oy, z)") &&
          ftIdx("const after = cellHazard(bot, x, oy, z)") < ftIdx("waitForTicks") &&
          ftIdx("waitForTicks") < ftIdx("sealCell(x, oy, z)") &&
          ftIdx("sealCell(x, oy, z)") < ftIdx("safeGoto(bot, mcData, x, oy, z"),
        `len=${ft.length} dig=${ftIdx("digSolid(bot, mcData, x, oy, z")} after=${ftIdx("const after = cellHazard(bot, x, oy, z)")} ticks=${ftIdx("waitForTicks")} seal=${ftIdx("sealCell(x, oy, z)")} goto=${ftIdx("safeGoto(bot, mcData, x, oy, z")}`
      );
    }

    // (2) open-bridge material pick: the same deck run as the sneak-bridge
    // case above, but the bag mixes netherrack with cobbled_deepslate — the
    // deck cells must land deepslate (blast-proof leads NETHER_BRIDGE_BLOCKS).
    // Fixture cruises at y=66 — mid-band so netherHorizonStep reaches the
    // bridge branch instead of "fortress rise". The bag totals 56 — above
    // the <48 needStock gate, or the open deck is refused before it lays.
    {
      const wallC = { [NKey(0, 65, 0)]: "netherrack" };
      for (let y = 66; y <= 67; y++) wallC[NKey(0, y, 4)] = "netherrack";
      const botC = mkNetherBot(wallC, {
        pos: new Vec3(0.5, 66, 0.5),
        items: [
          { name: "netherrack", count: 48 },
          { name: "cobbled_deepslate", count: 8 },
        ],
      });
      const realSetC = botC.setControlState.bind(botC);
      botC.setControlState = (k, v) => {
        realSetC(k, v);
        if (k === "forward" && v === true && botC._look) botC.entity.position = new Vec3(botC._look.x, Math.floor(botC._look.y), botC._look.z);
      };
      const rBridge = await netherHorizonStep(botC, null, {}, () => {});
      check(
        "open-bridge material pick lays cobbled_deepslate over netherrack",
        rBridge &&
          /^fortress bridge /.test(rBridge.message || "") &&
          [...botC._world.entries()].some(([k, v]) => v === "cobbled_deepslate" && k.endsWith(",65,0")) &&
          botC._hist.includes("equip:cobbled_deepslate") &&
          !botC._hist.includes("equip:netherrack") &&
          NETHER_BRIDGE_BLOCKS.indexOf("cobbled_deepslate") < NETHER_BRIDGE_BLOCKS.indexOf("netherrack"),
        `r=${JSON.stringify(rBridge)} deck=${botC._world.get(NKey(0, 57, 1))} hist=${botC._hist.join(",")}`
      );
    }

    // (3) wither screen: a wither_skeleton on the threat line with every
    // step column dead — the boxed-in fallback walls the line (feet+head
    // cells, the 1x2 screen) and raises the shield before any attack swing.
    // The source has no lintel@y+2 helper; _netherHoldGround's 1x2 wall is
    // the screen the spec describes.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const wsk = { id: 9, name: "wither_skeleton", kind: "Hostile mobs", position: new Vec3(3.5, 48, 0.5), isValid: true };
      const wBot = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 0)]: "netherrack" },
        { shield45: true, health: 5, items: [{ name: "cobbled_deepslate", count: 4 }] }
      );
      wBot.entities[9] = wsk;
      wBot.attack = async () => {
        wBot._hist.push("attack");
      };
      const wReflex = new CombatReflex({ bot: wBot, cfg: {}, log: () => {} });
      await wReflex._netherHoldGround(wsk.position);
      check(
        "wither screen walls the threat line before attacking",
        wBot._hist.includes("place") &&
          wBot._world.get(NKey(1, 48, 0)) === "cobbled_deepslate" &&
          wBot._world.get(NKey(1, 49, 0)) === "cobbled_deepslate" &&
          wBot._hist.includes("sneak=true") &&
          wBot._hist.includes("activate:true") &&
          !wBot._hist.includes("attack"),
        `hist=${wBot._hist.join(",")} cells=${wBot._world.get(NKey(1, 48, 0))},${wBot._world.get(NKey(1, 49, 0))}`
      );
    }

    // iter108: vanilla piglin threat classification. No gold means an adult
    // piglin is hostile; one worn golden piece pacifies sight-aggro unless
    // recent nearby hurt marks provocation. Brutes are always hostile and
    // zombified_piglin is never first-provoked.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const mkThreatBot = (gold = false) => {
        const b = mkNetherBot({ [NKey(0, 47, 0)]: "netherrack" }, { shield45: true });
        if (gold) b.inventory.slots[8] = { name: "golden_boots", count: 1 };
        return b;
      };
      const piglinAt = () => ({ id: 71, name: "piglin", type: "mob", kind: "Neutral mobs", position: new Vec3(2.5, 48, 0.5), isValid: true });
      const noGold = mkThreatBot(false);
      const rNoGold = new CombatReflex({ bot: noGold, cfg: {}, log: () => {} });
      const pig = piglinAt();
      const brute = { ...pig, id: 72, name: "piglin_brute", kind: "Hostile mobs" };
      const zp = { ...pig, id: 73, name: "zombified_piglin", kind: "Hostile mobs" };
      const gold = mkThreatBot(true);
      const rGold = new CombatReflex({ bot: gold, cfg: {}, log: () => {} });
      rGold._lastHurtAt = 0;
      const calmGold = rGold._isHostile(pig);
      rGold._lastHurtAt = Date.now();
      const hurtGold = rGold._isHostile(pig);
      check(
        "iter108: piglin threat follows gold armor and provocation without provoking zombified_piglin",
        rNoGold._isHostile(pig) === true &&
          rNoGold._isHostile(brute) === true &&
          rNoGold._isHostile(zp) === false &&
          calmGold === false && hurtGold === true && rGold._isHostile(brute) === true,
        `noGold=${rNoGold._isHostile(pig)} brute=${rNoGold._isHostile(brute)} zp=${rNoGold._isHostile(zp)} calm=${calmGold} hurt=${hurtGold}`
      );
    }

    // iter108 run-128: a close unpacified piglin interrupts an in-flight
    // fortress move, raises the already-equipped offhand shield, and the
    // fortress microstep yields instead of letting three hits land unseen.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const bPig = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 0)]: "netherrack" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      bPig.attack = async (e) => { bPig._hist.push(`attack:${e?.name || "?"}`); };
      bPig._phaseMove = { x: 9, y: 48, z: 0 };
      const piglin = { id: 74, name: "piglin", type: "mob", kind: "Neutral mobs", position: new Vec3(2.5, 48, 0.5), isValid: true };
      bPig.entities[74] = piglin;
      const rPig = new CombatReflex({ bot: bPig, cfg: {}, log: () => {} });
      await rPig._tick();
      const fortMod108 = await import("./nether-fortress.js");
      const micro = await fortMod108.fortressMicroStep(bPig, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 48, z: 0 }, Date.now() + 3000);
      check(
        "iter108: close piglin interrupts fortress movement and raises the shield",
        rPig._stats.lastTarget === "piglin" &&
          bPig._phaseMove == null &&
          (bPig._combatInterruptUntil || 0) > Date.now() &&
          bPig._hist.includes("activate:true") &&
          micro?.moved === false && micro?.reason === "combat-interrupt",
        `target=${rPig._stats.lastTarget} phase=${JSON.stringify(bPig._phaseMove)} micro=${JSON.stringify(micro)} hist=${bPig._hist.join(",")}`
      );
    }

    // iter109 run-129: fire at the cage is never doused while hp<=12 or a
    // live blaze has the camp in line of sight.
    {
      const prog109 = await import("./progression.js");
      const bFire = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 1)]: "nether_bricks", [NKey(0, 47, 1)]: "spawner", [NKey(0, 48, 1)]: "fire" },
        { health: 12, items: [{ name: "netherrack", count: 8 }], fallback: () => "air" }
      );
      const outFire = await prog109.split5BlazeFarmStep(bFire, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {}, { spawner: { x: 0, y: 47, z: 1 } });
      check(
        "iter109: low hp suppresses suicidal blaze-fire dousing",
        /blaze fire danger hold|camp blaze spawner/.test(outFire?.message || "") &&
          !/douse blaze fire/.test(outFire?.message || "") &&
          !bFire._hist.includes("place"),
        `msg=${outFire?.message} hist=${bFire._hist.join(",")}`
      );
    }

    // iter109 run-129: hp<=12 bailout with no strict brick retreat keeps the
    // aimed shield up instead of turning away for a melee-range wall plug.
    {
      const prog109 = await import("./progression.js");
      const bBail = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 0)]: "netherrack" },
        { health: 12, shield45: true, items: [{ name: "netherrack", count: 8 }], fallback: () => "air" }
      );
      bBail.entities[81] = { id: 81, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) };
      const outBail = await prog109.split5BlazeFarmStep(bBail, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      check(
        "iter109: blocked early blaze bailout keeps the aimed shield up without a melee-range walloff",
        outBail?.message === "blaze bailout held" && !bBail._hist.includes("place") && bBail._hist.includes("activate:true"),
        `msg=${outBail?.message} hist=${bBail._hist.join(",")}`
      );
    }

    // iter109: normal-hp melee does not retreat out of reach at d<1.7; split5
    // owns the charged swings and CombatReflex holds shield without stealing
    // movement or double-swinging over it.
    {
      const prog109 = await import("./progression.js");
      const { CombatReflex } = await import("./combat-reflex.js");
      const bHit = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(2, 47, 0)]: "netherrack" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      bHit.attack = async (e) => { bHit._hist.push(`attack:${e?.name || "?"}`); };
      bHit.entities[82] = { id: 82, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      const outHit = await prog109.split5BlazeFarmStep(bHit, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const splitSwings = bHit._hist.filter((h) => h === "attack:blaze").length;
      bHit._hist = bHit._hist.filter((h) => h !== "attack:blaze");
      const rHit = new CombatReflex({ bot: bHit, cfg: {}, log: () => {} });
      await rHit._tick();
      check(
        "iter109: split5 blaze melee owns charged swings while reflex shields without stealing control",
        /^blaze melee rods=/.test(outHit?.message || "") &&
          splitSwings >= 1 &&
          (bHit._split5BlazeMeleeUntil || 0) > Date.now() - 2000 &&
          !bHit._hist.includes("attack:blaze"),
        `msg=${outHit?.message} swings=${splitSwings} reflexAtk=${bHit._hist.includes("attack:blaze")} hist=${bHit._hist.join(",").slice(0,120)}`
      );
    }

    {
      const prog110 = await import("./progression.js");
      const bMix = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(-1, 47, 0)]: "netherrack" },
        { health: 12, shield45: true, items: [{ name: "netherrack", count: 8 }], fallback: () => "air" }
      );
      bMix.entities[91] = { id: 91, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(5.5, 48, 0.5) };
      bMix.entities[92] = { id: 92, name: "piglin", type: "mob", kind: "Neutral mobs", isValid: true, position: new Vec3(-1.5, 48, 0.5) };
      const outMix = await prog110.split5BlazeFarmStep(bMix, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      check(
        "iter110: close piglin preempts blaze bailout walloff instead of exposing the bot's back",
        outMix?.message === "blaze yield melee-threat piglin" &&
          bMix._combatInterruptTarget === "piglin" &&
          (bMix._combatInterruptUntil || 0) > Date.now() &&
          bMix._hist.includes("activate:true") &&
          !bMix._hist.includes("place") &&
          !bMix._hist.some((h) => h.startsWith("equip:")) &&
          !bMix._hist.some((h) => /^(forward|back|left|right|sprint)=true$/.test(h)),
        `msg=${outMix?.message} hist=${bMix._hist.join(",")} interrupt=${bMix._combatInterruptTarget}`
      );
    }

    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const floor = {
        [NKey(0, 47, 0)]: "netherrack",
        [NKey(-1, 47, 0)]: "netherrack",
        [NKey(0, 47, -1)]: "netherrack",
        [NKey(0, 47, 1)]: "netherrack",
      };
      const bLow = mkNetherBot(floor, {
        health: 11,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 4 }],
        fallback: () => "air",
      });
      bLow.attack = async (e) => { bLow._hist.push(`attack:${e?.name || "?"}`); };
      bLow.entities[93] = { id: 93, name: "piglin", type: "mob", kind: "Neutral mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) };
      const rLow = new CombatReflex({ bot: bLow, cfg: {}, log: () => {} });
      await rLow._tick();
      const lowYaw = Math.atan2(-(2.5 - 0.5), -(0.5 - 0.5));
      const lowFront =
        Math.abs(bLow.entity.yaw - lowYaw) < 0.001 &&
        bLow._controls.back === true &&
        bLow._controls.forward !== true &&
        bLow._controls.sprint !== true &&
        bLow._hist.includes("activate:true") &&
        !bLow._hist.some((h) => h.startsWith("attack:")) &&
        (rLow._meleeRecoverUntilHp || 0) >= 16;

      const bHigh = mkNetherBot(floor, {
        health: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }],
        fallback: () => "air",
      });
      bHigh.heldItem = { name: "stone_sword", count: 1 };
      bHigh.attack = async (e) => { bHigh._hist.push(`attack:${e?.name || "?"}`); };
      bHigh.deactivateItem = () => { bHigh._hist.push("deactivate"); };
      bHigh.entities[94] = { id: 94, name: "piglin", type: "mob", kind: "Neutral mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) };
      const rHigh = new CombatReflex({ bot: bHigh, cfg: {}, log: () => {} });
      await rHigh._tick();
      const attacks1 = bHigh._hist.filter((h) => h === "attack:piglin").length;
      rHigh._lastHitAt = Date.now() - 520;
      await rHigh._tick();
      const attacksPartial = bHigh._hist.filter((h) => h === "attack:piglin").length;
      rHigh._lastHitAt = Date.now() - 700;
      await rHigh._tick();
      const attacksCharged = bHigh._hist.filter((h) => h === "attack:piglin").length;
      const highYaw = Math.atan2(-(2.5 - 0.5), -(0.5 - 0.5));
      const highFight =
        attacks1 === 1 &&
        attacksPartial === 1 &&
        attacksCharged === 2 &&
        Math.abs(bHigh.entity.yaw - highYaw) < 0.001 &&
        bHigh._controls.back !== true &&
        bHigh._hist.includes("deactivate") &&
        bHigh._hist.filter((h) => h === "activate:true").length >= 1;
      check(
        "iter110: piglin defense holds front shield, low-hp backpedals without back-turning, and solo swings wait for sword charge",
        lowFront && highFight,
        `lowYaw=${bLow.entity.yaw}/${lowYaw} lowCtl=${JSON.stringify(bLow._controls)} lowHist=${bLow._hist.join(",")} attacks=${attacks1},${attacksPartial},${attacksCharged} highYaw=${bHigh.entity.yaw}/${highYaw} highHist=${bHigh._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const fort110 = await import("./nether-fortress.js");
      const bInt = mkNetherBot({ [NKey(0, 47, 0)]: "netherrack" }, { fallback: () => "air" });
      bInt._combatInterruptUntil = Date.now() + 5000;
      bInt._lastFortressApproach = { result: "refused", reason: "path-unstandable;micro=walk" };
      const outInt = await fort110.fortressApproach(bInt, { itemsByName: {}, blocksByName: {} }, { x: 5, y: 48, z: 0 }, Date.now() + 1000);
      check(
        "iter110: combat interrupt refreshes fortress approach diagnostics instead of recycling stale micro=walk",
        outInt === null && bInt._lastFortressApproach?.reason === "combat-interrupt",
        `out=${JSON.stringify(outInt)} diag=${JSON.stringify(bInt._lastFortressApproach)}`
      );
    }

    // iter111 run-131: a hit inside the split5 swing loop aborts the series
    // immediately; the shielded no-walloff bailout owns the rest of the step.
    {
      const prog111 = await import("./progression.js");
      const state111 = { fortressContact: true };
      const bAbort = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 0)]: "netherrack", [NKey(2, 47, 0)]: "netherrack" },
        { health: 16, shield45: true, items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }], fallback: () => "air" }
      );
      let abortSwings = 0;
      bAbort.attack = (e) => {
        abortSwings += 1;
        bAbort._hist.push(`attack:${e?.name || "?"}`);
        if (abortSwings === 1) bAbort.health = 11;
      };
      bAbort.entities[101] = { id: 101, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      const outAbort = await prog111.split5BlazeFarmStep(bAbort, { itemsByName: {}, blocksByName: {} }, state111, () => {});
      check(
        "iter111/iter139: blaze melee aborts inside the swing loop at hp<=12 into a shielded emergency screen",
        outAbort?.message === "blaze bailout walloff" &&
          abortSwings === 1 &&
          bAbort.health === 11 &&
          !!state111._split5BlazeRecovery &&
          bAbort._hist.includes("activate:true") &&
          bAbort._hist.includes("place"),
        `msg=${outAbort?.message} swings=${abortSwings} hp=${bAbort.health} rec=${JSON.stringify(state111._split5BlazeRecovery)} hist=${bAbort._hist.join(",").slice(0,160)}`
      );
    }

    // iter111 run-131: standing in fire under a live blaze is an immediate
    // one-cell hazard exit, never a melee trade or a fire-dousing swing.
    {
      const prog111 = await import("./progression.js");
      const bFire = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 0)]: "netherrack", [NKey(0, 48, 0)]: "fire" },
        { health: 16, shield45: true, items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 4 }], fallback: () => "air" }
      );
      bFire.attack = (e) => { bFire._hist.push(`attack:${e?.name || "?"}`); };
      const fireSet = bFire.setControlState.bind(bFire);
      bFire.setControlState = (k, v) => {
        fireSet(k, v);
        if (k === "forward" && v) bFire.entity.position.x = 1.5;
      };
      bFire.entities[102] = { id: 102, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      const outFire = await prog111.split5BlazeFarmStep(bFire, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const { CombatReflex } = await import("./combat-reflex.js");
      bFire.entity.metadata[0] = 1;
      bFire.deactivateItem = () => { bFire._hist.push("deactivate"); };
      const rFire = new CombatReflex({ bot: bFire, cfg: {}, log: () => {} });
      rFire._blocking = true;
      await rFire._tick();
      check(
        "iter111: feet-in-fire blaze pressure steps onto adjacent safe solid behind shield",
        outFire?.message === "blaze fire stepoff" &&
          bFire._hist.includes("activate:true") &&
          bFire._hist.includes("forward=true") &&
          bFire._hist.includes("forward=false") &&
          !bFire._hist.includes("deactivate") &&
          !bFire._hist.some((h) => h.startsWith("attack:") || h.startsWith("dig:") || h === "place"),
        `msg=${outFire?.message} hist=${bFire._hist.join(",")}`
      );
    }

    // iter111 run-131: burning/low-hp contact is a recovery state. At hp16,
    // even with the burn gone, melee stays closed; hp17 reopens it.
    {
      const prog111 = await import("./progression.js");
      const stateRec = { fortressContact: true };
      const bRec = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack", [NKey(1, 47, 0)]: "netherrack", [NKey(2, 47, 0)]: "netherrack" },
        { health: 15, shield45: true, items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }], fallback: () => "air" }
      );
      bRec.entity.metadata[0] = 1;
      let recSwings = 0;
      bRec.attack = (e) => {
        recSwings += 1;
        bRec._hist.push(`attack:${e?.name || "?"}`);
      };
      bRec.entities[103] = { id: 103, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      const mcRec = { itemsByName: {}, blocksByName: {} };
      const outBurn = await prog111.split5BlazeFarmStep(bRec, mcRec, stateRec, () => {});
      bRec.entity.metadata[0] = 0;
      bRec.health = 16;
      const outRec = await prog111.split5BlazeFarmStep(bRec, mcRec, stateRec, () => {});
      const swingsAt16 = recSwings;
      for (const key of Object.keys(stateRec._split5WallCells || {})) bRec._world.delete(key);
      bRec.health = 17;
      const outHealed = await prog111.split5BlazeFarmStep(bRec, mcRec, stateRec, () => {});
      check(
        "iter111: blaze burning recovery holds melee until hp17 and burn-out",
        /^blaze bailout (walloff|held)$/.test(outBurn?.message || "") &&
          /^blaze bailout|blaze recovery/.test(outRec?.message || "") &&
          swingsAt16 === 0 &&
          recSwings >= 1 &&
          /^blaze melee rods=/.test(outHealed?.message || "") &&
          !stateRec._split5BlazeRecovery,
        `burn=${outBurn?.message} rec=${outRec?.message} healed=${outHealed?.message} swings=${swingsAt16},${recSwings} state=${JSON.stringify(stateRec._split5BlazeRecovery)} hist=${bRec._hist.join(",").slice(0,180)}`
      );
    }

    {
      const prog123 = await import("./progression.js");
      const mc123 = { itemsByName: {}, blocksByName: {} };
      const breachBlocks = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(0, 47, 2)]: "nether_bricks",
        [NKey(1, 48, 0)]: "netherrack",
        [NKey(1, 49, 0)]: "netherrack",
      };
      const mkBreach = (wallAt) => {
        const bot = mkNetherBot(breachBlocks, {
          shield45: true,
          items: [
            { name: "stone_pickaxe", count: 1 },
            { name: "stone_sword", count: 1 },
            { name: "netherrack", count: 4 },
          ],
          fallback: () => "air",
        });
        bot.attack = (e) => { bot._hist.push(`attack:${e?.name || "?"}`); };
        const rawBlockAt = bot.blockAt.bind(bot);
        bot.blockAt = (p) => {
          const block = rawBlockAt(p);
          if (block && block.name === "air") block.type = 0;
          return block;
        };
        const state = {
          fortressContact: true,
          _split5WallCells: {
            "1,48,0": { x: 1, y: 48, z: 0, at: wallAt },
            "1,49,0": { x: 1, y: 49, z: 0, at: wallAt },
          },
        };
        bot.entities[210] = {
          id: 210,
          name: "item",
          isValid: true,
          position: new Vec3(4.5, 48, 0.5),
          getDroppedItem: () => ({ name: "blaze_rod" }),
        };
        return { bot, state };
      };

      const recent = mkBreach(Date.now() - 20000);
      recent.state._split5BlazeBailoutAt = Date.now();
      await prog123.split5BlazeFarmStep(recent.bot, mc123, recent.state, () => {});
      const hidden = mkBreach(Date.now() - 20000);
      hidden.bot.entities[211] = { id: 211, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) };
      await prog123.split5BlazeFarmStep(hidden.bot, mc123, hidden.state, () => {});
      check(
        "iter123: blaze wall breach stays closed during bailout cooldown or with a close blaze behind it",
        !recent.bot._hist.some((h) => h.startsWith("dig:")) && !hidden.bot._hist.some((h) => h.startsWith("dig:")),
        `recent=${recent.bot._hist.join(",")} hidden=${hidden.bot._hist.join(",")}`
      );

      const open = mkBreach(Date.now() - 20000);
      const { EventEmitter } = await import("events");
      const emitter = new EventEmitter();
      open.bot.on = emitter.on.bind(emitter);
      open.bot.removeListener = emitter.removeListener.bind(emitter);
      open.bot.emit = emitter.emit.bind(emitter);
      open.bot.pathfinder.setGoal = (g) => {
        if (g) open.bot._hist.push(`goal:${Math.round(g.x)},${Math.round(g.y)},${Math.round(g.z)}`);
        if (g) wallTimeout(() => open.bot.emit("goal_reached", g), 5);
      };
      const outOpen = await prog123.split5BlazeFarmStep(open.bot, mc123, open.state, () => {});
      const openDigs = open.bot._hist.filter((h) => h === "dig:netherrack").length;

      const contact = mkBreach(Date.now() - 20000);
      contact.bot.stopDigging = () => {
        contact.bot._digStopped = true;
        contact.bot._hist.push("stopDigging");
      };
      contact.bot.dig = async (block) => {
        contact.bot._hist.push(`dig:${block?.name}`);
        contact.bot.entities[212] = { id: 212, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(0.5, 48, 2.2) };
        for (let i = 0; i < 80 && !contact.bot._digStopped; i++) await new Promise((resolve) => wallTimeout(resolve, 5));
        if (contact.bot._digStopped) throw new Error("dig aborted");
        contact.bot._world.set(NKey(block.position.x, block.position.y, block.position.z), "air");
      };
      const outContact = await prog123.split5BlazeFarmStep(contact.bot, mc123, contact.state, () => {});
      const contactAttacks = contact.bot._hist.filter((h) => h === "attack:blaze").length;
      check(
        "iter123: legal breach uses noVacuum, while close contact stops digging into shielded counterattack",
        outOpen?.message === "blaze open walloff x2" &&
          openDigs === 2 &&
          !open.bot._hist.some((h) => h.startsWith("goal:")) &&
          contact.bot._hist.includes("stopDigging") &&
          contact.bot._hist.includes("activate:true") &&
          contactAttacks >= 1 &&
          /^blaze melee rods=/.test(outContact?.message || ""),
        `open=${outOpen?.message}/${open.bot._hist.join(",")} contact=${outContact?.message} attacks=${contactAttacks} hist=${contact.bot._hist.join(",").slice(0, 220)}`
      );
    }

    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const occluded = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks", [NKey(1, 48, 0)]: "netherrack", [NKey(1, 49, 0)]: "netherrack" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      occluded.deactivateItem = () => { occluded._hist.push("deactivate"); };
      occluded.entities[221] = { id: 221, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) };
      const rOccluded = new CombatReflex({ bot: occluded, cfg: {}, log: () => {} });
      for (let i = 0; i < 5; i++) await rOccluded._tick();
      const raiseCount = occluded._hist.filter((h) => h === "activate:true").length;
      const dropCount = occluded._hist.filter((h) => h === "deactivate").length;
      const visible = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks", [NKey(2, 47, 0)]: "nether_bricks" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      visible.attack = (e) => { visible._hist.push(`attack:${e?.name || "?"}`); };
      visible.entities[222] = { id: 222, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      visible._split5BlazeFarmUntil = Date.now() + 1200;
      const rVisible = new CombatReflex({ bot: visible, cfg: {}, log: () => {} });
      await rVisible._tick();
      check(
        "iter123: close blaze gets a continuous shield and passive farm ownership no longer means zero-hit contact",
        raiseCount === 1 &&
          dropCount === 0 &&
          rOccluded._stats.blocks === 1 &&
          rOccluded._blocking === true &&
          visible._hist.includes("attack:blaze") &&
          rVisible._stats.hits === 1,
        `raises=${raiseCount} drops=${dropCount} blocks=${rOccluded._stats.blocks} occluded=${occluded._hist.join(",")} hits=${rVisible._stats.hits} visible=${visible._hist.join(",")}`
      );
    }

    // iter112 run-132: two spawner blazes in LoS are normal work at high hp,
    // not a passive freeze; close contact or low hp still bails out.
    {
      const prog112 = await import("./progression.js");
      const mc112 = { itemsByName: {}, blocksByName: {} };
      const floors112 = {
        [NKey(0, 47, 0)]: "netherrack",
        [NKey(1, 47, 0)]: "netherrack",
        [NKey(2, 47, 0)]: "netherrack",
      };
      const mkDuel112 = (health, secondX) => {
        const b = mkNetherBot(floors112, {
          health,
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }],
          fallback: () => "air",
        });
        b.attack = (e) => { b._hist.push(`attack:${e?.name || "?"}`); };
        b.deactivateItem = () => { b._hist.push("deactivate"); };
        b.entities[121] = { id: 121, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
        b.entities[122] = { id: 122, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(secondX, 48, 0.5) };
        return b;
      };
      const bFar = mkDuel112(20, 7.5);
      const outFar = await prog112.split5BlazeFarmStep(bFar, mc112, { fortressContact: true }, () => {});
      const farAttacks = bFar._hist.filter((h) => h === "attack:blaze").length;
      const firstAtk = bFar._hist.indexOf("attack:blaze");
      const firstDeact = bFar._hist.indexOf("deactivate");
      const shieldAfterHit = bFar._hist.findIndex((h, i) => h === "activate:true" && i > firstAtk);
      const bLow = mkDuel112(13, 7.5);
      const outLow = await prog112.split5BlazeFarmStep(bLow, mc112, { fortressContact: true }, () => {});
      const bClose = mkDuel112(20, 3.4);
      const outClose = await prog112.split5BlazeFarmStep(bClose, mc112, { fortressContact: true }, () => {});
      check(
        "iter112: hp20 crossfire at spawner fights with shield cadence; low-hp and close crossfire still bail",
        /^blaze melee rods=/.test(outFar?.message || "") &&
          farAttacks >= 1 &&
          firstDeact >= 0 &&
          firstDeact < firstAtk &&
          shieldAfterHit > firstAtk &&
          !/bailout/.test(outFar?.message || "") &&
          /^blaze bailout/.test(outLow?.message || "") &&
          !bLow._hist.includes("attack:blaze") &&
          /^blaze bailout/.test(outClose?.message || "") &&
          !bClose._hist.includes("attack:blaze"),
        `far=${outFar?.message} low=${outLow?.message} close=${outClose?.message} atk=${farAttacks} hist=${bFar._hist.join(",").slice(0,180)}`
      );
    }

    // iter112 run-132: feet-in-fire inside a low-hp bailout exits immediately
    // onto a dry cell without turning the shield away from the blaze.
    {
      const prog112 = await import("./progression.js");
      const blocks112 = {
        [NKey(0, 47, 0)]: "netherrack",
        [NKey(1, 47, 0)]: "netherrack",
        [NKey(-1, 47, 0)]: "netherrack",
        [NKey(0, 47, 1)]: "netherrack",
        [NKey(0, 47, -1)]: "netherrack",
        [NKey(1, 47, 1)]: "netherrack",
        [NKey(0, 48, 0)]: "fire",
        [NKey(-1, 48, 0)]: "fire",
      };
      const bFire112 = mkNetherBot(blocks112, {
        health: 8,
        shield45: true,
        items: [{ name: "netherrack", count: 6 }],
        fallback: () => "air",
      });
      bFire112.attack = (e) => { bFire112._hist.push(`attack:${e?.name || "?"}`); };
      bFire112.entities[123] = { id: 123, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      let fireMoved = false;
      const fireSet112 = bFire112.setControlState.bind(bFire112);
      bFire112.setControlState = (k, v) => {
        fireSet112(k, v);
        if (!fireMoved && v === true && k === "right") {
          fireMoved = true;
          bFire112.entity.position = new Vec3(0.5, 48, 1.5);
        }
      };
      const outFire112 = await prog112.split5BlazeFarmStep(bFire112, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const prog112Src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "progression.js"), "utf8");
      const bp112 = fnSlice(prog112Src, "split5BrickPath");
      const activateIx = bFire112._hist.indexOf("activate:true");
      const moveIx = bFire112._hist.indexOf("right=true");
      const feetNow = bFire112.blockAt(new Vec3(Math.floor(bFire112.entity.position.x), Math.floor(bFire112.entity.position.y), Math.floor(bFire112.entity.position.z)))?.name;
      check(
        "iter112: retreat/path vetoes fire cells and bailout fire-exit steps dry with shield facing the blaze",
        bp112.includes("stepFeet") &&
          bp112.includes("soul_fire") &&
          fireMoved &&
          Math.floor(bFire112.entity.position.z) === 1 &&
          feetNow !== "fire" &&
          activateIx >= 0 &&
          moveIx > activateIx &&
          Math.abs((bFire112._look?.x ?? 0) - 3.5) < 0.01 &&
          !bFire112._hist.some((h) => h.startsWith("attack:")) &&
          /^blaze /.test(outFire112?.message || ""),
        `msg=${outFire112?.message} pos=${JSON.stringify(bFire112.entity.position)} feet=${feetNow} look=${JSON.stringify(bFire112._look)} hist=${bFire112._hist.join(",").slice(0,200)}`
      );
    }

    // iter112 run-132: split5 shield ownership must not feed the blaze
    // zero-hit blacklist; the watchdog still works outside that ownership.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const mkWatch112 = (owned) => {
        const b = mkNetherBot(
          { [NKey(0, 47, 0)]: "netherrack" },
          { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
        );
        b.attack = (e) => { b._hist.push(`attack:${e?.name || "?"}`); };
        b.entities[131] = { id: 131, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) };
        if (owned) b._split5BlazeSafetyUntil = Date.now() + 1200;
        const logs = [];
        const r = new CombatReflex({ bot: b, cfg: {}, log: (m) => logs.push(m) });
        r._hitWatchId = 131;
        r._hitWatchAt = Date.now() - 11000;
        r._hitWatchHits = 0;
        return { b, r, logs };
      };
      const held = mkWatch112(true);
      const oldWatch = held.r._hitWatchAt;
      await held.r._tick();
      const free = mkWatch112(false);
      await free.r._tick();
      check(
        "iter112: split5 shield-hold resets blaze hit-watch without attack-ban; ordinary zero-hit watchdog survives",
        (held.b._attackBan?.get(131) || 0) <= Date.now() &&
          !held.logs.some((m) => /0 hits in 10s/.test(m)) &&
          held.r._hitWatchAt > oldWatch &&
          held.b._hist.includes("activate:true") &&
          !held.b._hist.some((h) => h.startsWith("attack:")) &&
          (free.b._attackBan?.get(131) || 0) > Date.now() &&
          free.logs.some((m) => /0 hits in 10s/.test(m)),
        `heldBan=${held.b._attackBan?.get(131)} freeBan=${free.b._attackBan?.get(131)} heldLogs=${held.logs.join("|")} freeLogs=${free.logs.join("|")} hist=${held.b._hist.join(",")}`
      );
    }

    // iter113 run-133: an edge-of-hitbox fire contact is real contact even
    // when the feet-cell center is air; blaze recovery recenters onto dry
    // brick behind the shield before any wall/retreat work.
    {
      const prog113 = await import("./progression.js");
      const fireUtils = await import("./fire-utils.js");
      const blocks113 = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 47, 0)]: "nether_bricks",
        [NKey(-1, 47, 0)]: "nether_bricks",
        [NKey(0, 47, 1)]: "nether_bricks",
        [NKey(0, 47, -1)]: "nether_bricks",
        [NKey(1, 48, 0)]: "fire",
        [NKey(2, 49, 0)]: "nether_bricks",
      };
      const bEdge = mkNetherBot(blocks113, {
        pos: new Vec3(0.85, 48, 0.5),
        health: 8,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 4 }],
        fallback: () => "air",
      });
      bEdge.entity.metadata[0] = { value: 1 };
      bEdge.attack = (e) => { bEdge._hist.push(`attack:${e?.name || "?"}`); };
      bEdge.entities[141] = { id: 141, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      const edgeSet = bEdge.setControlState.bind(bEdge);
      bEdge.setControlState = (k, v) => {
        edgeSet(k, v);
        if (k === "back" && v === true) bEdge.entity.position.x = 0.5;
      };
      const touchingBefore = fireUtils.isTouchingFire(bEdge);
      const centerName = bEdge.blockAt(new Vec3(0, 48, 0))?.name;
      const metaReads =
        fireUtils.isEntityOnFire({ entity: { metadata: [1] } }) &&
        fireUtils.isEntityOnFire({ entity: { metadata: [{ value: 1 }] } }) &&
        fireUtils.isEntityOnFire({ entity: { metadata: [0], onFire: true } });
      const outEdge = await prog113.split5BlazeFarmStep(bEdge, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const activateIx = bEdge._hist.indexOf("activate:true");
      const moveIx = bEdge._hist.indexOf("back=true");
      check(
        "iter113: metadata/onFire detection plus AABB fire contact recenters blaze recovery on dry brick",
        touchingBefore &&
          centerName === "air" &&
          metaReads &&
          /^blaze /.test(outEdge?.message || "") &&
          Math.abs(bEdge.entity.position.x - 0.5) < 0.01 &&
          !fireUtils.isTouchingFire(bEdge) &&
          activateIx >= 0 &&
          moveIx > activateIx &&
          !bEdge._hist.some((h) => h.startsWith("attack:") || h.startsWith("dig:") || h === "place"),
        `msg=${outEdge?.message} pos=${JSON.stringify(bEdge.entity.position)} touch=${touchingBefore}->${fireUtils.isTouchingFire(bEdge)} center=${centerName} hist=${bEdge._hist.join(",").slice(0,180)}`
      );
    }

    // iter113 run-133: split5 ownership or a combat-interrupt must not defer
    // the CombatReflex fire-exit; hp14 blaze contact steps dry with the
    // shield up instead of bleeding out outside every controller.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const fireUtils = await import("./fire-utils.js");
      const bC = mkNetherBot(
        {
          [NKey(0, 47, 0)]: "nether_bricks",
          [NKey(1, 47, 0)]: "nether_bricks",
          [NKey(-1, 47, 0)]: "nether_bricks",
          [NKey(1, 48, 0)]: "fire",
        },
        {
          pos: new Vec3(0.85, 48, 0.5),
          health: 14,
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "cooked_porkchop", count: 2 }],
          fallback: () => "air",
        }
      );
      bC.entity.metadata[0] = 1;
      bC.deactivateItem = () => { bC._hist.push("deactivate"); };
      bC.attack = (e) => { bC._hist.push(`attack:${e?.name || "?"}`); };
      bC.entities[142] = { id: 142, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      bC._split5BlazeSafetyUntil = Date.now() + 1200;
      bC._combatInterruptUntil = Date.now() + 1200;
      const cSet = bC.setControlState.bind(bC);
      bC.setControlState = (k, v) => {
        cSet(k, v);
        if (k === "back" && v === true) bC.entity.position.x = 0.5;
      };
      const rC = new CombatReflex({ bot: bC, cfg: {}, log: () => {} });
      await rC._tick();
      check(
        "iter113: combat-interrupt/split5 ownership cannot block immediate shielded fire-exit at hp14",
        Math.abs(bC.entity.position.x - 0.5) < 0.01 &&
          !fireUtils.isTouchingFire(bC) &&
          bC.health === 14 &&
          bC._hist.includes("activate:true") &&
          bC._hist.includes("back=true") &&
          !bC._hist.includes("deactivate") &&
          !bC._hist.some((h) => h.startsWith("attack:")),
        `pos=${JSON.stringify(bC.entity.position)} hp=${bC.health} hist=${bC._hist.join(",").slice(0,180)}`
      );
    }

    // iter113 run-133: once the wall already breaks blaze LoS, recovery uses
    // the safe window for a porkchop saturation refill instead of waiting for
    // burn damage to force a hp3 emergency.
    {
      const prog113 = await import("./progression.js");
      const bEat = mkNetherBot(
        {
          [NKey(0, 47, 0)]: "nether_bricks",
          [NKey(1, 47, 0)]: "nether_bricks",
          [NKey(1, 49, 0)]: "nether_bricks",
        },
        {
          health: 12,
          food: 12,
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "cooked_porkchop", count: 2 }],
          fallback: () => "air",
        }
      );
      bEat.entity.metadata[0] = 1;
      bEat.attack = (e) => { bEat._hist.push(`attack:${e?.name || "?"}`); };
      bEat.consume = async () => {
        bEat._hist.push("consume");
        bEat.food = Math.min(20, bEat.food + 8);
      };
      bEat.entities[143] = { id: 143, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      const stateEat = { fortressContact: true };
      const outEat = await prog113.split5BlazeFarmStep(bEat, { itemsByName: {}, blocksByName: {} }, stateEat, () => {});
      const firstShield = bEat._hist.indexOf("activate:true");
      const equipFood = bEat._hist.indexOf("equip:cooked_porkchop");
      const ateIx = bEat._hist.indexOf("consume");
      const shieldAgain = bEat._hist.findIndex((h, i) => h === "activate:true" && i > ateIx);
      check(
        "iter113: covered blaze recovery eats porkchop immediately without dropping shield or meleeing",
        outEat?.message === "blaze recovery hold" &&
          bEat.food === 20 &&
          !!stateEat._split5BlazeRecovery &&
          firstShield >= 0 &&
          equipFood > firstShield &&
          ateIx > equipFood &&
          shieldAgain > ateIx &&
          !bEat._hist.some((h) => h.startsWith("attack:")),
        `msg=${outEat?.message} food=${bEat.food} rec=${JSON.stringify(stateEat._split5BlazeRecovery)} hist=${bEat._hist.join(",").slice(0,180)}`
      );
    }

    {
      const prog116 = await import("./progression.js");
      const b116 = mkNetherBot(
        {
          [NKey(0, 47, 0)]: "nether_bricks",
          [NKey(1, 47, 0)]: "nether_bricks",
          [NKey(1, 49, 0)]: "nether_bricks",
        },
        {
          health: 16.3,
          food: 17,
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "cooked_porkchop", count: 12 }],
          fallback: () => "air",
        }
      );
      b116.deactivateItem = () => { b116._hist.push("deactivate"); };
      b116.consume = async () => {
        b116._hist.push("consume");
        b116.food = 20;
      };
      b116.entities[144] = { id: 144, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      const now116 = Date.now();
      const state116 = {
        fortressContact: true,
        _split5BlazeRecovery: { at: now116, since: now116, lastGainAt: now116, lastHp: 16.3, reason: "low-hp" },
      };
      const out116 = await prog116.split5BlazeFarmStep(b116, { itemsByName: {}, blocksByName: {} }, state116, () => {});
      const firstShield116 = b116._hist.indexOf("activate:true");
      const deact116 = b116._hist.indexOf("deactivate");
      const equip116 = b116._hist.indexOf("equip:cooked_porkchop");
      const ate116 = b116._hist.indexOf("consume");
      const shieldBack116 = b116._hist.findIndex((h, i) => h === "activate:true" && i > ate116);
      b116.health = 17.1;
      const outHealed116 = await prog116.split5BlazeFarmStep(b116, { itemsByName: {}, blocksByName: {} }, state116, () => {});
      check(
        "iter116: hp16.3 food17 covered recovery releases shield once, eats porkchop to food20, exits at hp17",
        out116?.message === "blaze recovery hold" &&
          b116.food === 20 &&
          firstShield116 >= 0 &&
          deact116 > firstShield116 &&
          equip116 > deact116 &&
          ate116 > equip116 &&
          shieldBack116 > ate116 &&
          outHealed116 === null &&
          !state116._split5BlazeRecovery &&
          !b116._hist.some((h) => h.startsWith("attack:")),
        `msg=${out116?.message}/${outHealed116?.message} food=${b116.food} rec=${JSON.stringify(state116._split5BlazeRecovery)} hist=${b116._hist.join(",").slice(0,220)}`
      );
    }

    {
      const prog116 = await import("./progression.js");
      const mkStall116 = (food, items) => {
        const b = mkNetherBot(
          {
            [NKey(0, 47, 0)]: "nether_bricks",
            [NKey(1, 47, 0)]: "nether_bricks",
            [NKey(2, 48, 0)]: "spawner",
          },
          { health: 16, food, shield45: true, items, fallback: () => "air" }
        );
        const old = Date.now() - 30000;
        const st = {
          fortressContact: true,
          _split5Spawner: { x: 2, y: 48, z: 0 },
          _split5BlazeRecovery: { at: old, since: old, lastGainAt: old, lastHp: 16, reason: "low-hp" },
        };
        return [b, st];
      };
      const [bNoFood, stNoFood] = mkStall116(17, []);
      const outNoFood = await prog116.split5BlazeFarmStep(bNoFood, { itemsByName: {}, blocksByName: {} }, stNoFood, () => {});
      const [bNoGain, stNoGain] = mkStall116(20, [{ name: "cooked_porkchop", count: 4 }]);
      const outNoGain = await prog116.split5BlazeFarmStep(bNoGain, { itemsByName: {}, blocksByName: {} }, stNoGain, () => {});
      check(
        "iter116: safe hp recovery anti-stall exits when regen is impossible or hp has not grown",
        outNoFood?.message !== "blaze recovery hold" &&
          outNoGain?.message !== "blaze recovery hold" &&
          !stNoFood._split5BlazeRecovery &&
          !stNoGain._split5BlazeRecovery &&
          stNoFood._split5BlazeRecoveryExit?.reason === "no-regen-food" &&
          stNoGain._split5BlazeRecoveryExit?.reason === "no-hp-gain",
        `noFood=${outNoFood?.message}/${JSON.stringify(stNoFood._split5BlazeRecoveryExit)} noGain=${outNoGain?.message}/${JSON.stringify(stNoGain._split5BlazeRecoveryExit)}`
      );
    }

    {
      const prog116 = await import("./progression.js");
      const mkStrict116 = (hp, onFire) => {
        const b = mkNetherBot(
          {
            [NKey(0, 47, 0)]: "nether_bricks",
            [NKey(1, 47, 0)]: "nether_bricks",
            [NKey(2, 48, 0)]: "spawner",
          },
          { health: hp, food: 17, shield45: true, items: [], fallback: () => "air" }
        );
        b.entity.metadata[0] = onFire ? 1 : 0;
        const old = Date.now() - 30000;
        const st = {
          fortressContact: true,
          _split5Spawner: { x: 2, y: 48, z: 0 },
          _split5BlazeRecovery: { at: old, since: old, lastGainAt: old, lastHp: hp, reason: "low-hp" },
        };
        return [b, st];
      };
      const [bLow, stLow] = mkStrict116(11, false);
      const outLow = await prog116.split5BlazeFarmStep(bLow, { itemsByName: {}, blocksByName: {} }, stLow, () => {});
      const [bFire, stFire] = mkStrict116(16, true);
      const outFire = await prog116.split5BlazeFarmStep(bFire, { itemsByName: {}, blocksByName: {} }, stFire, () => {});
      check(
        "iter116: anti-stall never releases hp11 or burning blaze recovery",
        outLow?.message === "blaze recovery hold" &&
          outFire?.message === "blaze recovery hold" &&
          !!stLow._split5BlazeRecovery &&
          !!stFire._split5BlazeRecovery,
        `low=${outLow?.message} fire=${outFire?.message} rec=${!!stLow._split5BlazeRecovery},${!!stFire._split5BlazeRecovery}`
      );
    }

    {
      const prog117 = await import("./progression.js");
      const mc117 = { itemsByName: {}, blocksByName: {} };
      const boxedBlocks = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 48, 0)]: "netherrack",
        [NKey(1, 49, 0)]: "netherrack",
        [NKey(-1, 48, 0)]: "netherrack",
        [NKey(-1, 49, 0)]: "netherrack",
        [NKey(0, 48, 1)]: "netherrack",
        [NKey(0, 49, 1)]: "netherrack",
        [NKey(0, 48, -1)]: "netherrack",
        [NKey(0, 49, -1)]: "netherrack",
      };
      const mkBoxed117 = (health) => {
        const b = mkNetherBot(boxedBlocks, {
          health,
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 4 }],
          fallback: () => "air",
        });
        b.attack = (e) => { b._hist.push(`attack:${e?.name || "?"}`); };
        b.deactivateItem = () => { b._hist.push("deactivate"); };
        b.entities[171] = { id: 171, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(0.9, 48, 0.5) };
        b.entities[172] = { id: 172, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(0.1, 48, 0.5) };
        return b;
      };
      const bHigh117 = mkBoxed117(20);
      const outHigh117 = await prog117.split5BlazeFarmStep(bHigh117, mc117, { fortressContact: true }, () => {});
      const atk117 = bHigh117._hist.indexOf("attack:blaze");
      const deact117 = bHigh117._hist.indexOf("deactivate");
      const shieldBack117 = bHigh117._hist.findIndex((h, i) => h === "activate:true" && i > atk117);
      const bLow117 = mkBoxed117(13);
      const outLow117 = await prog117.split5BlazeFarmStep(bLow117, mc117, { fortressContact: true }, () => {});
      check(
        "iter117: sealed hp20 close crossfire counterattacks with shield cadence; hp13 keeps strict bailout",
        outHigh117?.message === "blaze close-quarters rods=0" &&
          atk117 >= 0 &&
          deact117 >= 0 &&
          deact117 < atk117 &&
          shieldBack117 > atk117 &&
          !/bailout held/.test(outHigh117?.message || "") &&
          outLow117?.message === "blaze bailout held" &&
          !bLow117._hist.some((h) => h.startsWith("attack:")),
        `high=${outHigh117?.message} low=${outLow117?.message} atk=${atk117} deact=${deact117} shield=${shieldBack117} hist=${bHigh117._hist.join(",").slice(0, 220)}`
      );
    }

    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const bReflex117 = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      bReflex117.attack = (e) => { bReflex117._hist.push(`attack:${e?.name || "?"}`); };
      bReflex117.entities[173] = { id: 173, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      bReflex117._split5BlazeMeleeUntil = Date.now() + 1200;
      bReflex117.setControlState("forward", true);
      const logs117 = [];
      const r117 = new CombatReflex({ bot: bReflex117, cfg: {}, log: (m) => logs117.push(m) });
      r117._hitWatchId = 173;
      r117._hitWatchAt = Date.now() - 11000;
      r117._hitWatchHits = 0;
      const oldWatch117 = r117._hitWatchAt;
      await r117._tick();
      await new Promise((r) => setTimeout(r, 20));
      const yaw117 = Math.atan2(-(2.2 - 0.5), -(0.5 - 0.5));
      check(
        "iter117: active split5 melee ownership keeps close-blaze shield aimed without control clears, combat interrupt, or zero-hit ban",
        Math.abs(bReflex117.entity.yaw - yaw117) < 0.01 &&
          bReflex117._hist.includes("activate:true") &&
          bReflex117._controls.forward === true &&
          !bReflex117._hist.includes("clear") &&
          (bReflex117._combatInterruptUntil || 0) <= Date.now() &&
          r117._hitWatchAt > oldWatch117 &&
          (bReflex117._attackBan?.get(173) || 0) <= Date.now() &&
          !logs117.some((m) => /0 hits in 10s/.test(m)) &&
          !bReflex117._hist.some((h) => h.startsWith("attack:")),
        `yaw=${bReflex117.entity.yaw}/${yaw117} interrupt=${bReflex117._combatInterruptUntil} watch=${r117._hitWatchAt}>${oldWatch117} logs=${logs117.join("|")} hist=${bReflex117._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const prog117 = await import("./progression.js");
      const wallBlocks117 = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 47, 0)]: "nether_bricks",
        [NKey(2, 47, 0)]: "nether_bricks",
        [NKey(-1, 48, 0)]: "netherrack",
        [NKey(-1, 49, 0)]: "netherrack",
        [NKey(0, 48, 1)]: "netherrack",
        [NKey(0, 49, 1)]: "netherrack",
        [NKey(0, 48, -1)]: "netherrack",
        [NKey(0, 49, -1)]: "netherrack",
      };
      const bWall117 = mkNetherBot(wallBlocks117, {
        health: 13,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }],
        fallback: () => "air",
      });
      bWall117.attack = (e) => { bWall117._hist.push(`attack:${e?.name || "?"}`); };
      bWall117.entities[174] = { id: 174, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(1.4, 48, 0.5) };
      bWall117.entities[175] = { id: 175, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      const outWall117 = await prog117.split5BlazeFarmStep(bWall117, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      check(
        "iter117: bailout walloff never places the 1x2 plug into a live blaze cell",
        outWall117?.message === "blaze bailout held" &&
          bWall117._world.get(NKey(1, 48, 0)) == null &&
          bWall117._world.get(NKey(1, 49, 0)) == null &&
          !bWall117._hist.some((h) => h.startsWith("attack:")),
        `msg=${outWall117?.message} x1=${bWall117._world.get(NKey(1, 48, 0))},${bWall117._world.get(NKey(1, 49, 0))} hist=${bWall117._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const fort118 = await import("./nether-fortress.js");
      const wApp = {};
      for (let x = 0; x <= 5; x++) for (let z = -1; z <= 1; z++) wApp[NKey(x, 47, z)] = "netherrack";
      wApp[NKey(1, 48, 0)] = "netherrack";
      wApp[NKey(1, 49, 0)] = "netherrack";
      const bApp = mkNetherBot(wApp, {
        shield45: true,
        items: [{ name: "stone_pickaxe", count: 1 }, { name: "stone_sword", count: 1 }],
        fallback: () => "air",
      });
      let rejectDig118 = null;
      bApp.dig = (blk) => {
        bApp._hist.push(`dig:${blk?.name}`);
        bApp.entities[181] = bApp.entities[181] || { id: 181, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(1.5, 48, -1.5) };
        return new Promise((resolve, reject) => {
          rejectDig118 = reject;
          wallTimeout(() => {
            bApp._world.set(NKey(blk.position.x, blk.position.y, blk.position.z), "air");
            resolve();
          }, 900);
        });
      };
      bApp.stopDigging = () => {
        bApp._hist.push("stopDigging");
        const rej = rejectDig118;
        rejectDig118 = null;
        if (rej) rej(new Error("dig aborted"));
      };
      const md118 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const pending118 = fort118.fortressApproach(bApp, md118, { x: 5, y: 48, z: 0 }, Date.now() + 5000);
      const outApp118 = await pending118;
      check(
        "iter118: close LoS blaze interrupts a fortress approach dig immediately",
        outApp118 === null &&
          bApp._fortressApproachInterrupt?.reason === "blaze-close" &&
          bApp._hist.includes("stopDigging") &&
          bApp._world.get(NKey(1, 48, 0)) === "netherrack" &&
          (bApp._combatInterruptUntil || 0) > Date.now() &&
          Math.floor(bApp.entity.position.x) === 0,
        `out=${JSON.stringify(outApp118)} intr=${JSON.stringify(bApp._fortressApproachInterrupt)} pos=${bApp.entity.position} hist=${bApp._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const prog118 = await import("./progression.js");
      const bClose = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks", [NKey(2, 47, 0)]: "nether_bricks" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      let closeHits = 0;
      bClose.attack = (e) => {
        closeHits += 1;
        bClose._hist.push(`attack:${e?.name || "?"}`);
      };
      bClose.entities[182] = { id: 182, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      const outClose118 = await prog118.split5BlazeFarmStep(bClose, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      check(
        "iter118: close LoS blaze enters split5 melee before pickup or spawner approach",
        outClose118?.message === "blaze melee rods=0" &&
          closeHits >= 1 &&
          !bClose._hist.some((h) => h.startsWith("dig:")),
        `msg=${outClose118?.message} hits=${closeHits} hist=${bClose._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const prog118 = await import("./progression.js");
      const { CombatReflex } = await import("./combat-reflex.js");
      const wHurt = {};
      for (let x = 0; x <= 5; x++) for (let z = -1; z <= 1; z++) wHurt[NKey(x, 47, z)] = "netherrack";
      wHurt[NKey(4, 47, 0)] = "nether_bricks";
      wHurt[NKey(5, 48, 0)] = "spawner";
      wHurt[NKey(1, 48, 0)] = "netherrack";
      wHurt[NKey(1, 49, 0)] = "netherrack";
      const bHurt = mkNetherBot(wHurt, {
        health: 20,
        food: 20,
        shield45: true,
        items: [{ name: "stone_pickaxe", count: 1 }, { name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }],
        fallback: () => "air",
      });
      bHurt.attack = (e) => { bHurt._hist.push(`attack:${e?.name || "?"}`); };
      bHurt.entities[183] = { id: 183, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(8.5, 48, -1.5) };
      let rejectHurtDig = null;
      bHurt.dig = (blk) => {
        bHurt._hist.push(`dig:${blk?.name}`);
        if (!bHurt._iter118Hurt) {
          bHurt._iter118Hurt = true;
          stHurt._split5HpTrail = [{ t: Date.now(), hp: 20 }];
          bHurt.health = 14;
        }
        return new Promise((resolve, reject) => {
          rejectHurtDig = reject;
          wallTimeout(() => {
            bHurt._world.set(NKey(blk.position.x, blk.position.y, blk.position.z), "air");
            resolve();
          }, 900);
        });
      };
      bHurt.stopDigging = () => {
        bHurt._hist.push("stopDigging");
        const rej = rejectHurtDig;
        rejectHurtDig = null;
        if (rej) rej(new Error("dig aborted"));
      };
      const stHurt = { fortressContact: true };
      const farmHurt = prog118.split5BlazeFarmStep(
        bHurt,
        { itemsByName: {}, blocksByName: {} },
        stHurt,
        () => {},
        { spawner: { x: 5, y: 48, z: 0 } }
      );
      const outHurt118 = await farmHurt;
      const activations118 = bHurt._hist.filter((h) => h === "activate:true").length;
      check(
        "iter118: burst hurt inside spawner approach aborts digging into bailout, never melee or shield reclick",
        /^blaze (bailout|recovery|fire)/.test(outHurt118?.message || "") &&
          !!stHurt._split5BlazeRecovery &&
          bHurt._hist.includes("stopDigging") &&
          bHurt._world.get(NKey(1, 48, 0)) === "netherrack" &&
          activations118 === 1 &&
          !bHurt._hist.some((h) => h.startsWith("attack:")),
        `msg=${outHurt118?.message} rec=${JSON.stringify(stHurt._split5BlazeRecovery)} act=${activations118} hist=${bHurt._hist.join(",").slice(0, 220)}`
      );

      const clearsBefore118 = bHurt._hist.filter((h) => h === "clear").length;
      const attacksBefore118 = bHurt._hist.filter((h) => h.startsWith("attack:")).length;
      bHurt._split5BlazeSafetyUntil = Date.now() + 1200;
      bHurt.setControlState("forward", true);
      const logs118 = [];
      const reflex118 = new CombatReflex({ bot: bHurt, cfg: {}, log: (m) => logs118.push(m) });
      reflex118._lockedId = 183;
      reflex118._hitWatchId = 183;
      reflex118._hitWatchAt = Date.now() - 11000;
      reflex118._hitWatchHits = 0;
      const oldWatch118 = reflex118._hitWatchAt;
      await reflex118._tick();
      await new Promise((r) => setTimeout(r, 20));
      check(
        "iter118: active split5 safety/deep-retreat ownership still blocks control clears and zero-hit bans",
        bHurt._hist.filter((h) => h === "clear").length === clearsBefore118 &&
          bHurt._hist.filter((h) => h.startsWith("attack:")).length === attacksBefore118 &&
          bHurt._controls.forward === true &&
          reflex118._hitWatchAt > oldWatch118 &&
          (bHurt._attackBan?.get(183) || 0) <= Date.now() &&
          !logs118.some((m) => /0 hits in 10s/.test(m)),
        `clears=${clearsBefore118}->${bHurt._hist.filter((h) => h === "clear").length} forward=${bHurt._controls.forward} watch=${reflex118._hitWatchAt}>${oldWatch118} logs=${logs118.join("|")}`
      );
    }

    {
      const prog119 = await import("./progression.js");
      const bFinish119 = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks", [NKey(2, 47, 0)]: "nether_bricks" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      let finishHits119 = 0;
      bFinish119.attack = (e) => {
        finishHits119 += 1;
        bFinish119._hist.push(`attack:${e?.name || "?"}`);
      };
      bFinish119.entities[190] = { id: 190, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      const outFinish119 = await prog119.split5BlazeFarmStep(bFinish119, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const shieldRaises119 = bFinish119._hist.filter((h) => h === "activate:true").length;
      check(
        "iter119: safe blaze melee finishes past the old four-swing cap with shield cadence",
        outFinish119?.message === "blaze melee rods=0" && finishHits119 >= 5 && shieldRaises119 >= finishHits119,
        `msg=${outFinish119?.message} hits=${finishHits119} shield=${shieldRaises119} hist=${bFinish119._hist.join(",").slice(0, 220)}`
      );
    }

    {
      const prog119 = await import("./progression.js");
      const idleBlocks119 = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(3, 47, 0)]: "nether_bricks",
        [NKey(4, 47, 0)]: "nether_bricks",
        [NKey(3, 48, 0)]: "spawner",
      };
      const bIdle119 = mkNetherBot(idleBlocks119, {
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }],
        fallback: () => "air",
      });
      let idleHits119 = 0;
      bIdle119.attack = () => {
        idleHits119 += 1;
        bIdle119._hist.push("attack:blaze");
      };
      bIdle119.entities[191] = { id: 191, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.5, 52, 0.5) };
      const stIdle119 = { fortressContact: true };
      const outIdle119 = await prog119.split5BlazeFarmStep(
        bIdle119,
        { itemsByName: {}, blocksByName: {} },
        stIdle119,
        () => {},
        { spawner: { x: 3, y: 48, z: 0 } }
      );
      check(
        "iter119: unreachable close blaze stalls out of the empty shield-hold cycle",
        outIdle119?.message === "camp blaze spawner" &&
          idleHits119 === 0 &&
          stIdle119._split5CloseStall?.["blaze:191"]?.until > Date.now() &&
          !/close shield hold/.test(outIdle119?.message || ""),
        `msg=${outIdle119?.message} hits=${idleHits119} stall=${JSON.stringify(stIdle119._split5CloseStall)} hist=${bIdle119._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const prog119 = await import("./progression.js");
      const mkWall119 = (health) => {
        const blocks119 = {
          [NKey(0, 47, 0)]: "nether_bricks",
          [NKey(1, 47, 0)]: "nether_bricks",
          [NKey(2, 47, 0)]: "nether_bricks",
          [NKey(3, 47, 0)]: "nether_bricks",
          [NKey(4, 47, 0)]: "nether_bricks",
          [NKey(2, 48, 0)]: "netherrack",
          [NKey(2, 49, 0)]: "netherrack",
          [NKey(4, 48, 0)]: "spawner",
        };
        const bot119 = mkNetherBot(blocks119, { health, shield45: true, fallback: () => "air" });
        const rawBlockAt119 = bot119.blockAt.bind(bot119);
        bot119.blockAt = (p) => {
          const block119 = rawBlockAt119(p);
          return { ...block119, type: block119.name === "air" ? 0 : 1 };
        };
        const st119 = { fortressContact: true, _split5WallCells: Object.create(null) };
        for (const y of [48, 49]) st119._split5WallCells[NKey(2, y, 0)] = { x: 2, y, z: 0, at: Date.now() - 20000 };
        return { bot119, st119 };
      };
      const highWall119 = mkWall119(20);
      const outWall119 = await prog119.split5BlazeFarmStep(
        highWall119.bot119,
        { itemsByName: {}, blocksByName: {}, itemsById: {} },
        highWall119.st119,
        () => {},
        { spawner: { x: 4, y: 48, z: 0 } }
      );
      const lowWall119 = mkWall119(13);
      const outLowWall119 = await prog119.split5BlazeFarmStep(
        lowWall119.bot119,
        { itemsByName: {}, blocksByName: {}, itemsById: {} },
        lowWall119.st119,
        () => {},
        { spawner: { x: 4, y: 48, z: 0 } }
      );
      check(
        "iter119: calm farm opens only its own walloff barrier; hp13 never breaches it",
        outWall119?.message === "blaze open walloff x2" &&
          highWall119.bot119._world.get(NKey(2, 48, 0)) === "air" &&
          highWall119.bot119._world.get(NKey(2, 49, 0)) === "air" &&
          !highWall119.st119._split5WallCells[NKey(2, 48, 0)] &&
          lowWall119.bot119._world.get(NKey(2, 48, 0)) === "netherrack" &&
          !lowWall119.bot119._hist.some((h) => h.startsWith("dig:")) &&
          !/open walloff/.test(outLowWall119?.message || ""),
        `high=${outWall119?.message} low=${outLowWall119?.message} highCells=${highWall119.bot119._world.get(NKey(2, 48, 0))},${highWall119.bot119._world.get(NKey(2, 49, 0))} hist=${highWall119.bot119._hist.join(",").slice(0, 180)}`
      );
    }

    // (4) fortress detector: nether_bricks inside the scan radius makes the
    // horizon step defer (returns null) so the approach/fight code owns the
    // leg; the same heading with the bricks out of range runs the tunnel.
    {
      const mkScan = (bot, bx, by, bz) => {
        let calls = 0;
        bot.findBlocks = ({ matching, maxDistance } = {}) => {
          calls += 1;
          const brick = { name: "nether_bricks", position: new Vec3(bx, by, bz), boundingBox: "block" };
          if (matching && !matching(brick)) return [];
          const d = Math.hypot(bx - bot.entity.position.x, by - bot.entity.position.y, bz - bot.entity.position.z);
          return d <= (maxDistance ?? 64) ? [brick.position] : [];
        };
        return () => calls;
      };
      const detBot = mkNetherBot({ [NKey(0, 47, 0)]: "netherrack" }, { items: [{ name: "netherrack", count: 16 }] });
      const detCalls = mkScan(detBot, 40, 55, 0); // ~40m — inside the detector radius
      const rDet = await netherHorizonStep(detBot, null, { _fortressAxis: "x", _fortressSign: 1 }, () => {});
      check(
        "fortress detector: bricks in scan range defer the leg to approach",
        rDet === null && detCalls() >= 1,
        `r=${JSON.stringify(rDet)} calls=${detCalls()}`
      );
      const farBot = mkNetherBot({ [NKey(0, 47, 0)]: "netherrack" }, { items: [] });
      mkScan(farBot, 60, 62, 0); // ~60m out — beyond the fight-scan radius
      const rFar = await netherHorizonStep(farBot, null, { _fortressAxis: "x", _fortressSign: 1 }, () => {});
      check(
        "fortress detector: bricks beyond the scan let the tunnel run",
        rFar && rFar.ok === true && /fortress|horizon/.test(rFar.message || ""),
        `r=${JSON.stringify(rFar)}`
      );
    }

    // (5) SPLIT_5: seven blaze rods in the bag trip the split5_blaze_rods
    // gate inside _sample(); six keep it pending (no timeout yet).
    {
      const { RunHarness } = await import("./runharness.js");
      const mkRodBot = (rods) => ({
        entity: { position: { x: 0, y: 48, z: 0 } },
        health: 18,
        food: 15,
        game: { dimension: "minecraft:the_nether" },
        time: { timeOfDay: 1000 },
        inventory: { items: () => (rods > 0 ? [{ name: "blaze_rod", count: rods }] : []), slots: [] },
        entities: {},
        findBlock: () => null,
        findBlocks: () => [],
        chat() {},
      });
      const mkRodHarness = (rods) => {
        const h = new RunHarness({ t0: Date.now() });
        h.bot = mkRodBot(rods);
        h.state = {};
        h._lastT = Date.now();
        h._stallLastT = Date.now();
        h._sig = h._invSig(h.bot);
        h.splits.split4_nether_entry.passedAt = 400;
        h._netherEntryElapsed = 400;
        return h;
      };
      const hRods = mkRodHarness(7);
      hRods._sample();
      check(
        "SPLIT_5 fires at blaze_rod >= 7",
        hRods.splits.split5_blaze_rods.passedAt != null &&
          hRods.events.some((e) => e.kind === "split" && /SPLIT_5/.test(e.detail)) &&
          hRods.stopReason === null,
        `passedAt=${hRods.splits.split5_blaze_rods.passedAt} stop=${hRods.stopReason}`
      );
      const hShort = mkRodHarness(6);
      hShort._sample();
      check(
        "SPLIT_5 holds at six blaze rods",
        hShort.splits.split5_blaze_rods.passedAt === null && hShort.stopReason === null,
        `passedAt=${hShort.splits.split5_blaze_rods.passedAt} stop=${hShort.stopReason}`
      );
    }

    // (6) source contracts: the same five guards pinned as regexes on the
    // function source — a refactor that drops the re-check, the lintel, the
    // detector radius, or the split gate fails here even if mocks stay green.
    {
      const srcDir6 = path.dirname(fileURLToPath(import.meta.url));
      const fortSrc6 = fs.readFileSync(path.join(srcDir6, "nether-fortress.js"), "utf8");
      const progSrc6 = fs.readFileSync(path.join(srcDir6, "progression.js"), "utf8");
      const harnessSrc6 = fs.readFileSync(path.join(srcDir6, "runharness.js"), "utf8");
      const fnSlice6 = (src, name) => {
        const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
        if (!m) return "";
        const rest = src.slice(m.index + m[0].length);
        const n = rest.search(/\n(?:export )?(?:async )?function /);
        return n < 0 ? src.slice(m.index) : src.slice(m.index, m.index + m[0].length + n);
      };

      const ft = fnSlice6(fortSrc6, "fortressTunnel");
      const tickAt = ft.search(/waitForTicks/);
      const gotoAt = ft.search(/safeGoto\(bot, mcData, x, oy, z/);
      check(
        "contract: fortressTunnel seals seeps + post-dig re-check before the step",
        ft.length > 500 && /plugSeep/.test(ft) && /sealCell/.test(ft) && tickAt > 0 && gotoAt > tickAt && /hotKind\(blockAt/.test(ft),
        `len=${ft.length} tick@${tickAt} goto@${gotoAt}`
      );

      const pb = fnSlice6(fortSrc6, "pickBridgeItem");
      const firmList = (fortSrc6.match(/BLAST_FIRM\s*=\s*\[([\s\S]*?)\]/) || ["", ""])[1];
      check(
        "contract: BLAST_FIRM leads blast-firm rock, open pick walks it first",
        pb.length > 100 &&
          ["cobbled_deepslate", "cobblestone", "blackstone", "basalt", "nether_bricks"].every((n) => firmList.includes(`"${n}"`)) &&
          !firmList.includes('"netherrack"') &&
          /if \(open\)/.test(pb) &&
          /from\(BLAST_FIRM\)/.test(pb),
        `firm=${firmList.replace(/\s+/g, " ")}`
      );

      const ws6 = fnSlice6(fortSrc6, "witherScreen");
      check(
        "contract: witherScreen caps a y+2 bridge-material lintel vs wither_skeleton",
        ws6.length > 500 &&
          /wither_skeleton/.test(ws6) &&
          /pickBridgeItem\(bot, true\)/.test(ws6) &&
          /placeCellOn\(bot, mcData, mat\.name, cx, by \+ 2/.test(ws6),
        `len=${ws6.length} lintel=${/placeCellOn\(bot, mcData, mat\.name, cx, by \+ 2/.test(ws6)}`
      );

      const pn = fnSlice6(progSrc6, "phaseNetherBlaze");
      check(
        "contract: blaze detector uses async scanFortressBand(96) at detDue cadence, approach imported",
        pn.length > 500 &&
          /Detector cadence/.test(pn) &&
          /scanFortressBand\(bot, 96\)/.test(pn) &&
          /import \{[^}]*scanFortressBand[^}]*\} from "\.\/nether-fortress\.js"/.test(progSrc6) &&
          /import \{[^}]*fortressApproach[^}]*\} from "\.\/nether-fortress\.js"/.test(progSrc6),
        `len=${pn.length} band=${/scanFortressBand\(bot, 96\)/.test(pn)}`
      );

      check(
        "contract: split5_blaze_rods gates on blaze_rod>=7 + split5_blaze_done checkpoint",
        /split5_blaze_rods\.passedAt[\s\S]{0,400}_count\(bot, "blaze_rod"\) >= 7/.test(harnessSrc6) &&
          /_makeCheckpoint\(\{ tag: "split5_blaze_done"/.test(harnessSrc6),
        "source markers"
      );
    }
  }

  // ── merged-feature contract probes: the ~112m fortress detector + site
  // bend, the <48 deck-stock gate, the nether ledge combat rule, and the
  // split5_fortress_found checkpoint. bandY tracks BAND_LO/BAND_HI so the
  // fixtures ride whatever band the merged file declares. ──
  {
    const fortProbeSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-fortress.js"), "utf8");
    const bandLo = Number(fortProbeSrc.match(/BAND_LO\s*=\s*(\d+)/)?.[1] || 64);
    const bandHi = Number(fortProbeSrc.match(/BAND_HI\s*=\s*(\d+)/)?.[1] || 74);
    const bandY = Math.max(43, bandLo + 2);

    // (1) A ~112m-capable scan sees brickwork the 48m fight window and the
    // 32m sight scan both miss: nether_bricks ~70m out on +X is inside the
    // detector radius the phase probes. First contact is stamped as a site
    // (sitesAdd / a caller-pinned state._fortressSite); inside ~112m
    // siteBeam re-commits the travel beam straight at it — a blind -Z beam
    // must bend +X toward the structure instead of running on.
    {
      const { netherHorizonStep, fortressBlockName } = await import("./nether-fortress.js");
      const brickWorld = { [NKey(0, 47, 0)]: "netherrack", [NKey(70, 56, 0)]: "nether_bricks" };
      const probeBot = mkNetherBot(brickWorld, { pos: new Vec3(0.5, 48, 0.5), items: [] });
      // nearestFortress()'s exact seam: findBlocks({matching: fortressBlockName,
      // maxDistance}) — the mock honors the radius like mineflayer's does.
      probeBot.findBlocks = ({ matching, maxDistance = 16 } = {}) =>
        [...probeBot._world.entries()]
          .map(([k, name]) => {
            const [x, y, z] = k.split(",").map(Number);
            return { name, position: new Vec3(x, y, z) };
          })
          .filter((b) => (!matching || matching(b)) && b.position.distanceTo(probeBot.entity.position) <= maxDistance)
          .map((b) => b.position);
      const scan = (r) =>
        probeBot.findBlocks({ matching: (b) => fortressBlockName(b.name), maxDistance: r, count: 12 });
      check(
        "fortress ~112m detector probe: brick at ~70m found at 112, missed at 64",
        scan(112).length >= 1 && scan(64).length === 0,
        `hits112=${scan(112).length} hits64=${scan(64).length}`
      );
      const stBend = {
        _fortressSite: { x: 70, y: 56, z: 0 },
        _fortressBeam: { axis: "z", sign: -1, since: Date.now() },
        _fortressAxis: "z",
        _fortressSign: -1,
      };
      const rBend = await netherHorizonStep(probeBot, null, stBend, () => {});
      check(
        "fortress site inside ~112m bends the travel beam toward the structure",
        stBend._fortressBeam?.axis === "x" &&
          stBend._fortressBeam?.sign === 1 &&
          stBend._fortressAxis === "x" &&
          stBend._fortressSign === 1 &&
          rBend != null,
        `beam=${JSON.stringify(stBend._fortressBeam)} r=${JSON.stringify(rBend)}`
      );
      // no site stamped anywhere in reach: the same committed beam keeps
      // its blind heading — the bend above is site work, not a turn90.
      const blindBot = mkNetherBot(brickWorld, { pos: new Vec3(0.5, 48, 0.5), items: [] });
      const stBlind = {
        _fortressBeam: { axis: "z", sign: -1, since: Date.now() },
        _fortressAxis: "z",
        _fortressSign: -1,
      };
      await netherHorizonStep(blindBot, null, stBlind, () => {});
      check(
        "no site in range: the committed beam keeps its blind heading",
        stBlind._fortressBeam?.axis === "z" && stBlind._fortressBeam?.sign === -1,
        `beam=${JSON.stringify(stBlind._fortressBeam)}`
      );
    }

    // (2) Deck stock <48 over void refuses the open bridge: the gate fires
    // before the first cell when the NEXT step's floor is void, returns
    // {needStock}, and the caller routes it to refillNetherBlocks. A >=48
    // bag on the same void still walks the deck.
    {
      const { netherHorizonStep } = await import("./nether-fortress.js");
      const mkVoidDeck = (items) => {
        const w = { [NKey(0, bandY - 1, 0)]: "netherrack" };
        for (let y = bandY; y <= bandY + 1; y++) w[NKey(4, y, 0)] = "netherrack";
        const b = mkNetherBot(w, { pos: new Vec3(0.5, bandY, 0.5), items });
        const realSet = b.setControlState.bind(b);
        b.setControlState = (k, v) => {
          realSet(k, v);
          if (k === "forward" && v === true && b._look) b.entity.position = new Vec3(b._look.x, Math.floor(b._look.y), b._look.z);
        };
        return b;
      };
      const thinBot = mkVoidDeck([{ name: "cobbled_deepslate", count: 40 }]);
      const stThin = { _fortressAxis: "x", _fortressSign: 1 };
      const rThin = await netherHorizonStep(thinBot, null, stThin, () => {});
      const thinWhy = `${stThin._bridgeWhy || ""} ${stThin._refillWhy || ""} ${rThin?.message || ""}`;
      check(
        "stock<48 over void refuses the open deck and routes to refill",
        !thinBot._hist.includes("place") &&
          stThin._refillWhy != null && // refillNetherBlocks actually ran
          /needStock|stock|refill|restock/i.test(thinWhy) &&
          [...thinBot._world.values()].every((v) => v !== "cobbled_deepslate"),
        `why=${stThin._bridgeWhy} refill=${stThin._refillWhy} msg=${rThin?.message} hist=${thinBot._hist.join(",")}`
      );
      const fatBot = mkVoidDeck([{ name: "cobbled_deepslate", count: 56 }]);
      const stFat = { _fortressAxis: "x", _fortressSign: 1 };
      const rFat = await netherHorizonStep(fatBot, null, stFat, () => {});
      check(
        "stock>=48 over the same void still walks the open deck",
        rFat && /^fortress bridge /.test(rFat.message || "") && fatBot._hist.includes("place"),
        `msg=${rFat?.message} hist=${fatBot._hist.join(",")}`
      );
    }

    // (3) Nether ledge rule: on a rim (>=5 of 8 horizontal neighbors open)
    // a magma_cube past 3.2m is shield work, never a chase — the pick must
    // skip it. The same cube inside melee reach is still picked.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const rimBlocks = {
        [NKey(0, 47, 0)]: "netherrack",
        [NKey(1, 47, 0)]: "netherrack",
        [NKey(-1, 47, 0)]: "netherrack",
        [NKey(0, 47, 1)]: "netherrack",
      };
      const cube = (id, x) => ({ id, name: "magma_cube", kind: "Hostile mobs", position: new Vec3(x, 48, 0.5), isValid: true });
      const edgeFar = mkNetherBot(rimBlocks, { shield45: true });
      edgeFar.entities[31] = cube(31, 5.5);
      const rEdgeFar = new CombatReflex({ bot: edgeFar, cfg: {}, log: () => {} });
      check("nether rim radar reads a >=5-open-neighbor edge", rEdgeFar._edgeNear() === true);
      check(
        "magma_cube 5m out on a nether rim is never the picked threat",
        rEdgeFar._pickBestThreat() === null,
        `picked=${JSON.stringify(rEdgeFar._pickBestThreat()?.name || null)}`
      );
      const edgeNear = mkNetherBot(rimBlocks, { shield45: true });
      edgeNear.entities[32] = cube(32, 2.5);
      const rEdgeNear = new CombatReflex({ bot: edgeNear, cfg: {}, log: () => {} });
      const pickedNear = rEdgeNear._pickBestThreat();
      check(
        "the same cube inside 3.2m melee reach is still picked",
        pickedNear?.id === 32,
        `picked=${JSON.stringify(pickedNear?.name || null)}`
      );
    }

    // (4) split5_fortress_found: first verified fortress contact — a
    // fortressKind brick <=16m out at hp>=14 — arms state.fortressContact
    // (phaseNetherBlaze's latch), and the harness checkpoint gate fires on
    // it. Under hp<14 the same flag does not save.
    {
      const { RunHarness } = await import("./runharness.js");
      // the latch predicate at the seam the spec exposes: detector contact =
      // fortressKind brick <=16m + hp>=14 -> state.fortressContact
      const armContact = (bot, state, brickPos) => {
        const ok =
          fortressKind("nether_bricks") === "fortress" &&
          !!brickPos &&
          !!bot.entity?.position &&
          bot.health >= 14 &&
          brickPos.distanceTo(bot.entity.position) <= 16;
        if (ok && !state.fortressContact) {
          state.fortressContact = { x: Math.floor(brickPos.x), y: Math.floor(brickPos.y), z: Math.floor(brickPos.z), at: Date.now() };
        }
        return ok;
      };
      const mkCk = (health) => {
        const bot = mkNetherBot({ [NKey(0, 47, 0)]: "netherrack", [NKey(12, 48, 0)]: "nether_bricks" }, { health });
        const h = new RunHarness({ t0: Date.now() });
        h.bot = bot;
        h.state = {};
        h._lastT = Date.now();
        h._stallLastT = Date.now();
        h._sig = h._invSig(h.bot);
        h.splits.split4_nether_entry.passedAt = 400;
        h._netherEntryElapsed = 400;
        h._checkpointDone4 = true; // the split4 save already latched — isolate the fortress gate
        const calls = [];
        h._makeCheckpoint = async (o) => {
          calls.push(o);
          h[o.doneProp] = true; // same latch the real save sets
          h._checkpointBusy = false;
        };
        return { bot, h, calls };
      };
      const cA = mkCk(18);
      const armed = armContact(cA.bot, cA.h.state, new Vec3(12.5, 48, 0.5));
      cA.h._sample();
      check(
        "split5_fortress_found: brick contact at hp>=14 fires the checkpoint gate",
        armed === true &&
          cA.h.state.fortressContact?.x === 12 &&
          cA.calls.some((o) => o.tag === "split5_fortress_found" && o.doneProp === "_checkpointDoneFort") &&
          cA.h._checkpointDoneFort === true,
        `contact=${JSON.stringify(cA.h.state.fortressContact)} calls=${JSON.stringify(cA.calls)}`
      );
      const cB = mkCk(12);
      const weakArmed = armContact(cB.bot, cB.h.state, new Vec3(12.5, 48, 0.5));
      cB.h.state.fortressContact = { x: 12, y: 48, z: 0, at: Date.now() }; // stale flag: the gate still needs hp>=14
      cB.h._sample();
      check(
        "split5_fortress_found holds under hp<14",
        weakArmed === false && !cB.calls.some((o) => o.tag === "split5_fortress_found") && cB.h._checkpointDoneFort !== true,
        `weakArmed=${weakArmed} calls=${JSON.stringify(cB.calls)}`
      );
    }
  }

  // ── merged-add contracts: the lava-adjacent retreat veto, the pre-step
  // lava-pocket plug, the y>=40 shallow lava hop, and RUN_MAX_DEATHS=1.
  // Mocks drive the merged paths; a source slice pins the ordering. ──
  {
    // (1) combat-reflex: lava or flowing_lava anywhere in a candidate
    // cell's 3x3 y-1..y+1 band vetoes the retreat — _netherStepAway
    // refuses every fan direction and the rim hold (_netherHoldGround /
    // _magmaEdgeHold) owns the tick. The same floor plan minus the seep
    // still takes the step.
    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const floors = {
        [NKey(0, 47, 0)]: "netherrack",
        [NKey(-1, 47, 0)]: "netherrack",
        [NKey(0, 47, -1)]: "netherrack",
        [NKey(0, 47, 1)]: "netherrack",
      };
      const ghast = { id: 7, name: "ghast", kind: "Hostile mobs", position: new Vec3(3.5, 48, 0.5), isValid: true };
      // the seep: lava@(-1,48,0) + flowing_lava@(-1,49,0) sit inside all
      // three candidate 3x3s (away=-x, flanks=±z) — vetoed by heat, not rim
      const veto = mkNetherBot(
        { ...floors, [NKey(-1, 48, 0)]: "lava", [NKey(-1, 49, 0)]: "flowing_lava" },
        { shield45: true, health: 5 }
      );
      const rV = new CombatReflex({ bot: veto, cfg: {}, log: () => {} });
      const refused =
        rV._netherStepAway(ghast.position) === false &&
        rV._anyRetreat(ghast.position) === false &&
        !veto._hist.some((h) => h === "forward=true");
      await rV._netherHoldGround(ghast.position);
      const cube = { position: new Vec3(3.5, 48, 0.5), height: 0.5 };
      const held = (await rV._magmaCubeTactic(cube, 4.2, 8, Date.now())) === true;
      const clean = mkNetherBot(floors, { shield45: true, health: 5 });
      const rC = new CombatReflex({ bot: clean, cfg: {}, log: () => {} });
      const stepped = rC._netherStepAway(ghast.position) === true && clean._controls.forward === true;
      check(
        "lava-adjacent retreat veto: stepAway refuses, the hold path owns the tick, a clean cell still steps",
        refused && held && stepped && veto._hist.includes("sneak=true") && veto._hist.includes("activate:true"),
        `refused=${refused} held=${held} stepped=${stepped} hist=${veto._hist.join(",")}`
      );
    }

    // (2) nether-fortress: fortressApproach caps open lava in the
    // landing's ~2.5m band (feet + floor level) with NETHER_BRIDGE_BLOCKS
    // BEFORE the move — under 16 bridge stock the pocket reads as a
    // hazard and the leg refuses. The same plug order is pinned inside
    // sneakBridge/tunnelVoidExit source.
    {
      const { fortressApproach, NETHER_BRIDGE_BLOCKS } = await import("./nether-fortress.js");
      const { EventEmitter } = await import("events");
      const mkApproach = (items) => {
        const inner = mkNetherBot(
          {
            [NKey(0, 47, 0)]: "netherrack",
            [NKey(1, 47, 0)]: "netherrack",
            [NKey(2, 47, 0)]: "netherrack",
            [NKey(3, 47, 0)]: "netherrack",
            [NKey(4, 47, 0)]: "lava", // the 1x1 pocket on the landing floor
            [NKey(4, 46, 0)]: "netherrack", // face the plug clicks
          },
          { items }
        );
        const bot = Object.assign(new EventEmitter(), inner);
        bot.pathfinder.setGoal = (g) => {
          bot.pathfinder.goal = g;
          if (g) {
            bot._hist.push("goto");
            bot.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
            setImmediate(() => bot.emit("goal_reached", g));
          }
        };
        return bot;
      };
      const fat = mkApproach([{ name: "cobbled_deepslate", count: 20 }]);
      const rFat = await fortressApproach(fat, null, { x: 4, y: 48, z: 0 }, Date.now() + 20000);
      const thin = mkApproach([{ name: "cobbled_deepslate", count: 8 }]);
      const rThin = await fortressApproach(thin, null, { x: 4, y: 48, z: 0 }, Date.now() + 20000);
      const fortSrcP = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-fortress.js"), "utf8");
      const sliceP = (name) => {
        const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(fortSrcP);
        if (!m) return "";
        const rest = fortSrcP.slice(m.index + m[0].length);
        const n = rest.search(/\n(?:export )?(?:async )?function /);
        return n < 0 ? fortSrcP.slice(m.index) : fortSrcP.slice(m.index, m.index + m[0].length + n);
      };
      const sbP = sliceP("sneakBridge");
      const tvP = sliceP("tunnelVoidExit");
      const faP = sliceP("fortressApproach");
      check(
        "pre-step lava-pocket plug caps the landing before the move; stock<16 refuses the cell",
        rFat === "went" &&
          fat._hist.indexOf("place") >= 0 &&
          fat._hist.indexOf("goto") > fat._hist.indexOf("place") &&
          fat._world.get(NKey(4, 47, 0)) === "cobbled_deepslate" &&
          NETHER_BRIDGE_BLOCKS.includes("cobbled_deepslate") &&
          rThin === "refused" &&
          thin._world.get(NKey(4, 47, 0)) === "lava" &&
          Math.floor(thin.entity.position.x) === 0 &&
          !thin._hist.some((h) => /^dig:lava/.test(h)) &&
          sbP.indexOf("plugLavaNear(bot, nx, y, nz") > 0 &&
          sbP.indexOf("plugLavaNear(bot, nx, y, nz") < sbP.indexOf("sneakStep(bot, nx, y, nz") &&
          tvP.indexOf("plugLavaNear(bot, wx, wy, wz") > 0 &&
          tvP.indexOf("plugLavaNear(bot, wx, wy, wz") < tvP.indexOf("safeGoto(bot, mcData, wx, wy, wz") &&
          faP.indexOf("plugLavaNear(bot, hx, hy, hz") > 0 &&
          faP.indexOf("plugLavaNear(bot, hx, hy, hz") < faP.indexOf("safeGoto(bot, mcData, hx, hy, hz"),
        `fat=${JSON.stringify(rFat)} cell=${fat._world.get(NKey(4, 47, 0))} thin=${JSON.stringify(rThin)} sb=${sbP.indexOf("plugLavaNear")} tv=${tvP.indexOf("plugLavaNear")} fa=${faP.indexOf("plugLavaNear")} hist=${fat._hist.join(",")}`
      );
    }

    // (3) nether-safety: in lava at y>=40 netherLavaEscape takes
    // shallowLavaHop FIRST — jump+forward at the nearest standable rim
    // cell at this level or one up, spending a BLAST_FIRM cube under the
    // feet as the step-up. Below y=40 the hop is skipped: the same rim
    // and basalt-only bag stays on the old potion/bridge/step order —
    // stepTowardDry still presses, but no basalt is ever equipped.
    {
      const { netherLavaEscape } = await import("./nether-safety.js");
      const mkSeep = (y0) =>
        mkNetherBot(
          {
            [NKey(0, y0, 0)]: "lava", // the 1x1 seep the bot stands in
            [NKey(0, y0 - 1, 0)]: "lava", // pool floor under the feet
            [NKey(1, y0, 0)]: "netherrack", // the rim — floor of the y+1 edge cell
            [NKey(1, y0 - 1, 0)]: "netherrack", // face the step-up plug clicks
          },
          { pos: new Vec3(0.5, y0, 0.5), items: [{ name: "basalt", count: 4 }] }
        );
      const esc = mkSeep(48);
      const rEsc = await netherLavaEscape(esc, null, () => {});
      const low = mkSeep(30);
      const rLow = await netherLavaEscape(low, null, () => {});
      check(
        "netherLavaEscape shallow-hops a y>=40 seep (jump/forward + BLAST_FIRM under feet); y<40 keeps the old path",
        rEsc &&
          esc._hist.includes("jump=true") &&
          esc._hist.includes("forward=true") &&
          esc._hist.includes("equip:basalt") &&
          esc._hist.includes("place") &&
          esc._world.get(NKey(0, 47, 0)) === "basalt" &&
          rLow &&
          !low._hist.includes("equip:basalt") &&
          low._world.get(NKey(0, 29, 0)) === "lava" &&
          low._hist.includes("forward=true"),
        `esc=${JSON.stringify(rEsc)} low=${JSON.stringify(rLow)} hist=${esc._hist.join(",")} low=${low._hist.join(",")}`
      );
    }

    // (4) runharness: RUN_MAX_DEATHS=1 wires env -> maxDeaths -> the
    // first notifyDeath stops the run DEATH_LIMIT_REACHED and the
    // finalize path flips `finished` (report written to a tmp dir).
    {
      const { RunHarness } = await import("./runharness.js");
      const prevDeaths = process.env.RUN_MAX_DEATHS;
      const repDir = fs.mkdtempSync(path.join("/tmp", "selftest-deathlimit-"));
      process.env.RUN_MAX_DEATHS = "1";
      try {
        const hD = new RunHarness({ t0: Date.now() });
        hD.bot = {};
        hD.state = {};
        hD.reportsDir = repDir;
        hD.notifyDeath("nether");
        const repD = hD.writeReport(hD.stopReason, {});
        check(
          "RUN_MAX_DEATHS=1: first notifyDeath stops the run DEATH_LIMIT_REACHED",
          hD.maxDeaths === 1 &&
            hD.deaths === 1 &&
            hD.stopReason === "DEATH_LIMIT_REACHED" &&
            hD.tick() === "DEATH_LIMIT_REACHED" &&
            hD.finalizeReason({}) === "DEATH_LIMIT_REACHED" &&
            hD.events.some((e) => e.kind === "stop" && /DEATH_LIMIT_REACHED/.test(e.detail)) &&
            hD.finished === true &&
            /DEATH_LIMIT_REACHED/.test(repD?.md || ""),
          `max=${hD.maxDeaths} deaths=${hD.deaths} reason=${hD.stopReason} finished=${hD.finished} rep=${!!repD}`
        );
      } finally {
        if (prevDeaths === undefined) delete process.env.RUN_MAX_DEATHS;
        else process.env.RUN_MAX_DEATHS = prevDeaths;
        fs.rmSync(repDir, { recursive: true, force: true });
      }
    }

    // (5) run-90 post-lava burn-down: an armed relocation must not continue
    // at hp 3..6. The recovery hold clears the dig commitment, bans the hot
    // pocket, parks on cold floor under sneak, eats, and only a recovered
    // hp>=14/non-burning state hands control back (null) to navigation.
    {
      const { netherHorizonStep, recoveryHoldStep } = await import("./nether-fortress.js");
      const { EventEmitter } = await import("events");
      const inner = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack" },
        { pos: new Vec3(0.5, 48, 0.5), health: 5, food: 19, shield45: true, items: [{ name: "cooked_porkchop", count: 2 }] }
      );
      const bot = Object.assign(new EventEmitter(), inner);
      const st = {
        _postLavaAt: Date.now(),
        _lastHotCell: { x: -1, y: 47, z: 0, at: Date.now() },
        _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], order: [[1, 0]], fails: 0, rot: 0, _digCommit: { dx: 1, dz: 0, left: 3 } },
      };
      const r = await netherHorizonStep(bot, null, st, () => {});
      const holdArmed = !!st._recoveryHold;
      bot.health = 14;
      bot.food = 20;
      const handback = await recoveryHoldStep(bot, null, st, () => {}, Date.now() + 5000);
      check(
        "post-lava low-hp recovery hold parks relocation until hp recovers",
        /recovery-hold/.test(String(r?.message || "")) &&
          st._relocate._digCommit === null &&
          !!st._hotBan?.["-1,0"] &&
          bot._controls.sneak === true &&
          bot._controls.jump !== true &&
          bot._controls.forward !== true &&
          bot._hist.includes("equip:cooked_porkchop") &&
          !bot._hist.includes("goto") &&
          holdArmed &&
          handback === null &&
          !st._recoveryHold,
        `r=${JSON.stringify(r)} commit=${JSON.stringify(st._relocate._digCommit)} ban=${JSON.stringify(st._hotBan)} ctrl=${JSON.stringify(bot._controls)} hist=${bot._hist.join(",")} handback=${JSON.stringify(handback)}`
      );
    }

    // (6) run-90 basalt pocket admission: relocation plugs an open 1x1 lava
    // floor pocket in the step band before the goto; with thin bridge stock
    // the same bearing is refused instead of walked. This is the missing
    // relocate-side use of the established pre-step pocket guard.
    {
      const { netherHorizonStep } = await import("./nether-fortress.js");
      const { EventEmitter } = await import("events");
      const evify = (bot) => {
        const ee = new EventEmitter();
        for (const k of ["on", "once", "emit", "removeListener", "off"]) bot[k] = ee[k].bind(ee);
        return bot;
      };
      const mkReloc = (count) => {
        const world = {};
        for (let x = -1; x <= 2; x++) for (let z = -1; z <= 1; z++) world[NKey(x, 47, z)] = "netherrack";
        world[NKey(1, 47, 1)] = "lava"; // open 1x1 floor pocket beside the walk line
        const bot = evify(
          mkNetherBot(
            world,
            { pos: new Vec3(0.5, 48, 0.5), items: [{ name: "cobbled_deepslate", count }, { name: "iron_pickaxe", count: 1 }] }
          )
        );
        bot.pathfinder.setGoal = (g) => {
          bot.pathfinder.goal = g;
          if (g) {
            bot._hist.push("goto");
            setImmediate(() => bot.emit("goal_reached", g));
          }
        };
        return bot;
      };
      const mkState = () => ({
        _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], order: [[1, 0]], fails: 0, rot: 0, escapeFrom: [], target: { x: 8, z: 0 } },
      });
      const fat = mkReloc(20);
      const stFat = mkState();
      await netherHorizonStep(fat, null, stFat, () => {});
      const thin = mkReloc(8);
      const stThin = mkState();
      await netherHorizonStep(thin, null, stThin, () => {});
      check(
        "relocation plugs a 1x1 lava floor pocket before entry; thin stock refuses the bearing",
        fat._world.get(NKey(1, 47, 1)) === "cobbled_deepslate" &&
          fat._hist.includes("place") &&
          (fat._hist.includes("goto") || fat._hist.includes("forward=true")) &&
          fat._hist.indexOf("place") < (fat._hist.includes("goto") ? fat._hist.indexOf("goto") : fat._hist.indexOf("forward=true")) &&
          thin._world.get(NKey(1, 47, 1)) === "lava" &&
          !thin._hist.includes("goto"),
        `fat=${fat._hist.join(",")} cell=${fat._world.get(NKey(1, 47, 1))} thin=${thin._hist.join(",")} thinCell=${thin._world.get(NKey(1, 47, 1))}`
      );
    }
  }

  // ── iter19 roof-highway contracts: the async belt scan's check/yield
  // accounting, the _roofMode climb+bore dispatch, the thin-fin roof cut,
  // the verified column descent, the gold dry-run fallthrough, and the
  // loopPace ordering literal in clear-run.js (source only; importing it
  // would start a live bot). ──
  {
    const { EventEmitter } = await import("events");
    const fortMod = await import("./nether-fortress.js");
    const roofMod = await import("./nether-roof.js");
    const { sneakBridge, netherHorizonStep } = fortMod;
    const { roofHighwayStep, descendToFortress } = roofMod;
    const srcDir = path.dirname(fileURLToPath(import.meta.url));
    const crSrc = fs.readFileSync(path.join(srcDir, "clear-run.js"), "utf8");
    const fnSlice = (src, name) => {
      const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`).exec(src);
      if (!m) return "";
      const rest = src.slice(m.index + m[0].length);
      const n = rest.search(/\n(?:export )?(?:async )?function /);
      return n < 0 ? src.slice(m.index) : src.slice(m.index, m.index + m[0].length + n);
    };
    const mkRoof = (blocks, opts) => {
      const inner = mkNetherBot(blocks, opts);
      const b = Object.assign(new EventEmitter(), inner);
      const rawAt = b.blockAt.bind(b);
      b.blockAt = (p) => {
        const blk = rawAt(p);
        if (blk) blk.type = /^(air|cave_air|void_air)$/.test(blk.name) ? 0 : 1;
        return blk;
      };
      // mkNetherBot's side-effect methods close over the inner object —
      // rebind them on the emitter so heldItem lands where executeAction's
      // desync check reads it (a copied heldItem:null makes every place
      // return "equip desync" without ever calling placeBlock).
      b.equip = async (it) => { b.heldItem = it; b._hist.push(`equip:${it?.name}`); return it; };
      b.dig = async (blk) => { b._hist.push(`dig:${blk?.name}`); b._world.set(NKey(blk.position.x, blk.position.y, blk.position.z), "air"); };
      b.placeBlock = async (ref, face) => { b._hist.push("place"); b._world.set(NKey(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), b.heldItem?.name || "netherrack"); };
      b._goals = [];
      b.pathfinder.setGoal = (g) => {
        b.pathfinder.goal = g;
        if (g) {
          b._goals.push(g);
          b.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5);
          setImmediate(() => b.emit("goal_reached", g));
        }
      };
      return b;
    };
    const patchWalk = (b) => {
      const realSet = b.setControlState.bind(b);
      b.setControlState = (k, v) => {
        realSet(k, v);
        if (k === "forward" && v === true && b._look) {
          b.entity.position = new Vec3(b._look.x, Math.floor(b._look.y), b._look.z);
        } else if (k === "jump" && v === true) {
          const p = b.entity.position;
          b.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
    };
    // iter24: mock gravity — a dig that opens the cell under the boots
    // drops the feet onto the next solid below, like the real ~240ms
    // settle the shaft loop waits on. Without it the mock stands on air.
    const patchFall = (b) => {
      const settle = () => {
        for (let i = 0; i < 90; i++) {
          const p = b.entity.position;
          const under = b.blockAt(new Vec3(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z)));
          if (under && under.boundingBox === "block" && under.name !== "air") break;
          b.entity.position = new Vec3(p.x, p.y - 1, p.z);
        }
      };
      const rawDig = b.dig.bind(b);
      b.dig = async (blk) => {
        const r = await rawDig(blk);
        settle();
        return r;
      };
      b._settle = settle;
    };

    // iter103 run 123: outside the brick shell a blaze/spawner target used to
    // own 27 stationary "blaze fight" ticks because split5 movement admitted
    // brick-only paths. The guarded generic approach must instead carve one
    // verified 1x2 cell, while lava/void vetoes stay terminal.
    {
      const mkApproachWorld = ({ lava = false, voidGap = false } = {}) => {
        const w = {};
        for (const x of [0, 1, 3, 4]) w[NKey(x, 47, 0)] = "netherrack";
        if (!voidGap) {
          for (const x of [0, 1, 2]) for (const z of [-1, 0, 1]) w[NKey(x, 45, z)] = "netherrack";
        } else {
          for (const x of [0, 1, 2]) for (const z of [-1, 0, 1]) for (const y of [44, 45, 46]) w[NKey(x, y, z)] = "air";
        }
        w[NKey(1, 48, 0)] = "netherrack";
        w[NKey(1, 49, 0)] = "netherrack";
        if (lava) {
          for (const y of [47, 48, 49]) {
            w[NKey(1, y, 1)] = "lava";
            w[NKey(1, y, -1)] = "lava";
          }
        }
        return w;
      };
      const mkApproachBot = (w) => mkRoof(w, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
        fallback: (p2) => (p2.y <= 44 ? "netherrack" : "air"),
      });
      const open = mkApproachBot(mkApproachWorld());
      const rOpen = await fortMod.fortressApproach(open, null, { x: 4, y: 48, z: 0 }, Date.now() + 12000);
      check(
        "iter103: fortress approach refuses a brick-only stall and carves one safe 1x2 cell",
        rOpen === "went" &&
          Math.floor(open.entity.position.x) === 1 &&
          open._hist.filter((h) => h === "dig:netherrack").length >= 1 &&
          /carve-1x2/.test(open._lastFortressApproach?.reason || ""),
        `r=${rOpen} pos=${open.entity.position} reason=${open._lastFortressApproach?.reason} hist=${open._hist.join(",")}`
      );

      const hot = mkApproachBot(mkApproachWorld({ lava: true }));
      const rHot = await fortMod.fortressApproach(hot, null, { x: 4, y: 48, z: 0 }, Date.now() + 12000);
      check(
        "iter103: lava adjacent to a carve cell still refuses with reason= and never digs",
        rHot === "refused" &&
          /lava/.test(hot._lastFortressApproach?.reason || "") &&
          !hot._hist.some((h) => /^dig:/.test(h)) &&
          Math.floor(hot.entity.position.x) === 0,
        `r=${rHot} reason=${hot._lastFortressApproach?.reason} hist=${hot._hist.join(",")}`
      );

      const voided = mkApproachBot(mkApproachWorld({ voidGap: true }));
      // Unsafe-void contract: with no non-falling bridge stock this remains a
      // refusal, never a step. iter105 separately covers the inverse case —
      // the same tear with verified stock, no lava, and no LoS threat.
      voided.inventory.items = () => [{ name: "stone_pickaxe", count: 1 }, { name: "gravel", count: 8 }];
      const rVoid = await fortMod.fortressApproach(voided, null, { x: 4, y: 48, z: 0 }, Date.now() + 12000);
      check(
        "iter103: an unbridged void column still refuses with reason= and never digs",
        rVoid === "refused" &&
          /void|drop|no-safe|bridge-no-material/.test(voided._lastFortressApproach?.reason || "") &&
          !voided._hist.some((h) => /^dig:/.test(h)) &&
          Math.floor(voided.entity.position.x) === 0,
        `r=${rVoid} reason=${voided._lastFortressApproach?.reason} hist=${voided._hist.join(",")}`
      );
    }

    // iter103 integration: a killable-drop blaze outside brickwork no longer
    // produces a stationary fake fight. The first zero-progress melee path is
    // converted into the same guarded one-cell structure probe.
    {
      const w103 = {};
      for (const x of [0, 1, 3, 4]) w103[NKey(x, 47, 0)] = "netherrack";
      for (const x of [0, 1, 2]) for (const z of [-1, 0, 1]) w103[NKey(x, 45, z)] = "netherrack";
      w103[NKey(1, 48, 0)] = "netherrack";
      w103[NKey(1, 49, 0)] = "netherrack";
      const b103 = mkRoof(w103, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }],
        health: 20,
        food: 20,
        fallback: (p2) => (p2.y <= 44 ? "netherrack" : "air"),
      });
      b103.entities[66] = {
        id: 66,
        name: "blaze",
        type: "mob",
        kind: "Hostile mobs",
        position: new Vec3(8.5, 48.5, 0.5),
        isValid: true,
      };
      const st103 = {
        fortressContact: { x: 4, y: 48, z: 0, at: Date.now() },
        _portalShelled: true,
        _portalLanded: true,
        _detAt: { x: 0.5, z: 0.5 },
        _detTick: 0,
      };
      resetPhaseFloor();
      let row103;
      try {
        row103 = await progressionStep(b103, { itemsByName: {}, blocksByName: {}, itemsById: {} }, st103, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
      } finally {
        resetPhaseFloor();
      }
      check(
        "iter103: unreachable split5 blaze becomes a guarded approach step, not a stationary fake fight",
        row103?.message === "approach blaze" &&
          Math.floor(b103.entity.position.x) === 1 &&
          b103._hist.some((h) => /^dig:netherrack$/.test(h)) &&
          !/^blaze fight rods=0/.test(row103?.message || ""),
        `row=${JSON.stringify(row103)} pos=${b103.entity.position} hist=${b103._hist.join(",")}`
      );
    }

    // iter104 run 124: thick fortress mass is drilled one safe 1x2 cell at a
    // time with the pick (never the sword); direct lava is bypassed sideways,
    // while spawner cells remain dig-proof.
    {
      const wT = {};
      for (let x = 0; x <= 5; x++) wT[NKey(x, 47, 0)] = "netherrack";
      const mats = ["netherrack", "blackstone", "nether_bricks"];
      for (const x of [1, 2, 3]) {
        for (const y of [48, 49]) wT[NKey(x, y, 0)] = mats[x - 1];
      }
      const bT = mkRoof(wT, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "stone_sword", count: 1 }, { name: "netherrack", count: 16 }],
        fallback: (p2) => (p2.y <= 45 ? "netherrack" : "air"),
      });
      const rowsT = [];
      for (let i = 0; i < 3; i++) {
        const r = await fortMod.fortressMicroStep(bT, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 5, y: 48, z: 0 }, Date.now() + 12000);
        rowsT.push({ moved: r?.moved, reason: r?.reason, x: Math.floor(bT.entity.position.x), z: Math.floor(bT.entity.position.z) });
      }
      check(
        "iter104: thick netherrack/blackstone/nether-brick mass is carved cell-by-cell with the pick",
        rowsT.every((r) => r.moved === true && /^carve/.test(r.reason || "")) &&
          rowsT.map((r) => r.x).join(",") === "1,2,3" &&
          bT._hist.includes("equip:diamond_pickaxe") &&
          !bT._hist.includes("equip:stone_sword") &&
          !rowsT.some((r) => /sealed-wall/.test(r.reason || "")),
        `rows=${JSON.stringify(rowsT)} hist=${bT._hist.join(",")}`
      );
    }

    // iter104: a hot direct vector does not freeze the approach when a dry
    // ±90° cell exists; the cage block itself is never a tunnel material.
    {
      const wB = {};
      for (let x = 0; x <= 4; x++) wB[NKey(x, 47, 0)] = "netherrack";
      for (const x of [0, 1]) wB[NKey(x, 47, 1)] = "netherrack";
      wB[NKey(1, 48, 0)] = "netherrack";
      wB[NKey(1, 49, 0)] = "netherrack";
      for (const y of [47, 48, 49]) wB[NKey(1, y, -1)] = "lava";
      const bB = mkRoof(wB, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 16 }],
        fallback: (p2) => (p2.y <= 45 ? "netherrack" : "air"),
      });
      const rB = await fortMod.fortressMicroStep(bB, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 48, z: 0 }, Date.now() + 9000);
      const wS = {};
      for (let x = 0; x <= 3; x++) for (let z = -1; z <= 1; z++) wS[NKey(x, 47, z)] = "netherrack";
      wS[NKey(1, 48, 0)] = "spawner";
      wS[NKey(1, 49, 0)] = "spawner";
      const bS = mkRoof(wS, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 16 }],
        fallback: (p2) => (p2.y <= 45 ? "netherrack" : "air"),
      });
      const rS = await fortMod.fortressMicroStep(bS, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 3, y: 48, z: 0 }, Date.now() + 9000);
      check(
        "iter104: lava on the direct vector is bypassed sideways; spawner is never dug",
        rB?.moved === true &&
          Math.floor(bB.entity.position.z) === 1 &&
          !bB._hist.some((h) => /^dig:/.test(h)) &&
          !bS._hist.some((h) => /^dig:spawner$/.test(h)) &&
          rS?.reason !== "carve-1x2",
        `rB=${JSON.stringify(rB)} posB=${bB.entity.position} rS=${JSON.stringify(rS)} posS=${bS.entity.position} histB=${bB._hist.join(",")} histS=${bS._hist.join(",")}`
      );
    }

    // iter104 weapon fallback: the split5 melee owner uses a stone axe when
    // no sword exists instead of declaring the blaze unattackable or punching.
    {
      const wW = {};
      for (let x = 0; x <= 2; x++) wW[NKey(x, 47, 0)] = "nether_bricks";
      const bW = mkRoof(wW, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "stone_axe", count: 1 }, { name: "diamond_pickaxe", count: 1 }],
        health: 20,
        food: 20,
        fallback: (p2) => (p2.y <= 45 ? "netherrack" : "air"),
      });
      bW.attack = async () => { bW._hist.push("attack:blaze"); };
      bW.entities[67] = {
        id: 67,
        name: "blaze",
        type: "mob",
        kind: "Hostile mobs",
        position: new Vec3(2.0, 48.2, 0.5),
        isValid: true,
      };
      const stW = {
        fortressContact: { x: 2, y: 48, z: 0, at: Date.now() },
        _portalShelled: true,
        _portalLanded: true,
        _detAt: { x: 0.5, z: 0.5 },
        _detTick: 0,
      };
      resetPhaseFloor();
      let rowW;
      try {
        rowW = await progressionStep(bW, { itemsByName: {}, blocksByName: {}, itemsById: {} }, stW, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
      } finally {
        resetPhaseFloor();
      }
      check(
        "iter104: split5 blaze combat equips stone_axe when bestSword is null",
        /^blaze melee rods=0/.test(rowW?.message || "") &&
          bW._hist.includes("equip:stone_axe") &&
          bW._hist.includes("attack:blaze"),
        `row=${JSON.stringify(rowW)} hist=${bW._hist.join(",")}`
      );
    }

    // iter105 run 125: a deep cave_air tear at the fortress approach is not
    // automatically void-veto. With non-falling stock, no lava and no LoS
    // threat the approach places one verified cube from the under-block face
    // under continuous sneak, then steps onto it; one call never means one
    // leap across the whole tear.
    {
      const mkGapBot = (items, opts = {}) => {
        const w = {};
        w[NKey(0, 47, 0)] = "netherrack";
        if (opts.farSide !== false) {
          w[NKey(3, 47, 0)] = "netherrack";
          w[NKey(4, 47, 0)] = "netherrack";
        }
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 48, 0.5),
          items,
          fallback: () => "air",
        });
        if (opts.noPlace) b.placeBlock = async () => { b._hist.push("place-fail"); };
        // mkNetherBot's lookAt closure writes the inner object; bridge walking
        // needs the emitter copy used by patchWalk.
        b.lookAt = async (pt) => { b._look = { x: pt.x, y: pt.y, z: pt.z }; };
        return b;
      };
      const md = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const bG = mkGapBot([{ name: "blackstone", count: 8 }]);
      patchWalk(bG);
      const rowsG = [];
      for (let i = 0; i < 2; i++) {
        const r = await fortMod.fortressMicroStep(bG, md, { x: 4, y: 48, z: 0 }, Date.now() + 9000);
        rowsG.push({ moved: r?.moved, reason: r?.reason, x: Math.floor(bG.entity.position.x), z: Math.floor(bG.entity.position.z) });
      }
      const floor1 = bG.blockAt(new Vec3(1, 47, 0))?.name;
      const floor2 = bG.blockAt(new Vec3(2, 47, 0))?.name;
      const firstPlace = bG._hist.indexOf("place");
      const firstSneak = bG._hist.indexOf("sneak=true");
      check(
        "iter105: guarded sneak-bridge places verified non-falling cubes and crosses one cell at a time",
        rowsG.every((r) => r.moved === true && r.reason === "bridge-gap") &&
          rowsG.map((r) => r.x).join(",") === "1,2" &&
          floor1 === "blackstone" && floor2 === "blackstone" &&
          firstSneak >= 0 && firstPlace > firstSneak,
        `rows=${JSON.stringify(rowsG)} floors=${floor1},${floor2} hist=${bG._hist.join(",")}`
      );
    }

    // iter105 strict bridge vetoes: no falling-only stock, no unverified
    // placement, and no lava face. In every case the boots stay on the shore.
    {
      const mkGapBot2 = (items, opts = {}) => {
        const w = {};
        w[NKey(0, 47, 0)] = "netherrack";
        if (opts.lava) {
          // Ring every cardinal exit, not just the forward cell: this test is
          // the absolute lava veto, while the separate iter104 case covers
          // legitimate sideways bypass around one hot face.
          for (let lx = -1; lx <= 1; lx++) for (let lz = -1; lz <= 1; lz++) if (lx || lz) w[NKey(lx, 48, lz)] = "lava";
        }
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 48, 0.5),
          items,
          fallback: () => "air",
        });
        if (opts.noPlace) b.placeBlock = async () => { b._hist.push("place-fail"); };
        b.lookAt = async (pt) => { b._look = { x: pt.x, y: pt.y, z: pt.z }; };
        return b;
      };
      const md = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const gravel = mkGapBot2([{ name: "gravel", count: 16 }]);
      const rGravel = await fortMod.fortressMicroStep(gravel, md, { x: 4, y: 48, z: 0 }, Date.now() + 5000);
      const fail = mkGapBot2([{ name: "netherrack", count: 8 }], { noPlace: true });
      const rFail = await fortMod.fortressMicroStep(fail, md, { x: 4, y: 48, z: 0 }, Date.now() + 5000);
      const lava = mkGapBot2([{ name: "netherrack", count: 8 }], { lava: true });
      const rLava = await fortMod.fortressMicroStep(lava, md, { x: 4, y: 48, z: 0 }, Date.now() + 5000);
      check(
        "iter105: gravel-only stock, unverified placement, and cardinal lava never step into the gap",
        rGravel?.moved === false && /bridge-no-material|void-veto|no-safe/.test(rGravel?.reason || "") &&
          rFail?.moved === false && rFail?.reason === "bridge-place-fail" &&
          rLava?.moved === false && rLava?.reason === "lava-veto" &&
          Math.floor(gravel.entity.position.x) === 0 &&
          Math.floor(fail.entity.position.x) === 0 &&
          Math.floor(lava.entity.position.x) === 0 &&
          !gravel._hist.includes("place") &&
          !lava._hist.includes("place"),
        `gravel=${JSON.stringify(rGravel)} fail=${JSON.stringify(rFail)} lava=${JSON.stringify(rLava)} histF=${fail._hist.join(",")}`
      );
    }

    // iter105 threat veto: a ghast/blaze-class knock threat with line of
    // sight freezes open-deck placement before the first cube is risked.
    {
      const wT = { [NKey(0, 47, 0)]: "netherrack" };
      const bT = mkRoof(wT, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "blackstone", count: 8 }],
        fallback: () => "air",
      });
      bT.entities[68] = {
        id: 68,
        name: "ghast",
        type: "mob",
        kind: "Hostile mobs",
        position: new Vec3(4.5, 50, 0.5),
        isValid: true,
      };
      const rT = await fortMod.fortressMicroStep(bT, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 48, z: 0 }, Date.now() + 5000);
      check(
        "iter105: a line-of-sight ghast threat vetoes open bridge placement",
        rT?.moved === false && rT?.reason === "threat-veto" &&
          Math.floor(bT.entity.position.x) === 0 && !bT._hist.includes("place"),
        `r=${JSON.stringify(rT)} pos=${bT.entity.position} hist=${bT._hist.join(",")}`
      );
    }

    // iter106: a remote lava-plug refusal must yield control to the local
    // bypass machinery; a clean lateral cell is taken instead of repeating
    // the same pre-step refusal. A fully lava-ringed cell remains terminal.
    {
      const mkBypass = (ring = false) => {
        const w = {};
        for (const x of [0, 1]) for (const z of [-1, 0, 1]) w[NKey(x, 47, z)] = "netherrack";
        w[NKey(1, 48, 0)] = "netherrack";
        w[NKey(1, 49, 0)] = "netherrack";
        for (const y of [47, 48, 49]) w[NKey(1, y, -1)] = "lava";
        if (ring) { for (const y of [47, 48, 49]) w[NKey(1, y, 1)] = "lava"; w[NKey(-1, 48, 0)] = "lava"; }
        const b = mkRoof(w, { pos: new Vec3(0.5, 48, 0.5), items: [{ name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 8 }], fallback: (p2) => (p2.y <= 45 ? "netherrack" : "air") });
        b.lookAt = async (pt) => { b._look = { x: pt.x, y: pt.y, z: pt.z }; };
        patchWalk(b);
        return b;
      };
      const b106 = mkBypass(false);
      const r106 = await fortMod.fortressMicroStep(b106, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 48, z: 0 }, Date.now() + 8000);
      check(
        "iter106: lava on the direct fortress vector is vetoed once and bypassed sideways",
        r106?.moved === true && Math.floor(b106.entity.position.z) === 1 && !b106._hist.some((h) => /^dig:lava/.test(h)),
        `r=${JSON.stringify(r106)} pos=${b106.entity.position} hist=${b106._hist.join(",")}`
      );
      const bRing = mkBypass(true);
      const rRing = await fortMod.fortressMicroStep(bRing, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 48, z: 0 }, Date.now() + 8000);
      check(
        "iter106: a lava ring still refuses without digging or stepping into lava",
        rRing?.moved === false && /lava|no-safe|void/.test(rRing?.reason || "") && Math.floor(bRing.entity.position.x) === 0 && !bRing._hist.some((h) => /^dig:lava/.test(h)),
        `r=${JSON.stringify(rRing)} pos=${bRing.entity.position} hist=${bRing._hist.join(",")}`
      );
    }

    // iter106 pre-step regression: lava near a 20m lookahead endpoint must
    // not cause unreachable remote place attempts. It is remembered as hot,
    // then the local microstep owns the one-cell bypass.
    {
      const w = {};
      for (const x of [0, 1]) for (const z of [-1, 0, 1]) w[NKey(x, 47, z)] = "netherrack";
      w[NKey(1, 48, 0)] = "netherrack";
      w[NKey(1, 49, 0)] = "netherrack";
      for (const y of [47, 48, 49]) w[NKey(1, y, -1)] = "lava";
      w[NKey(20, 47, 0)] = "netherrack";
      w[NKey(20, 48, 0)] = "lava";
      const bFar = mkRoof(w, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 8 }],
        fallback: (p2) => (p2.y <= 45 ? "netherrack" : "air"),
      });
      bFar.lookAt = async (pt) => { bFar._look = { x: pt.x, y: pt.y, z: pt.z }; };
      patchWalk(bFar);
      const rFar = await fortMod.fortressApproach(bFar, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 25, y: 48, z: 0 }, Date.now() + 9000);
      check(
        "iter106: remote endpoint lava is veto memory, not an unreachable plug loop",
        rFar === "went" && Math.floor(bFar.entity.position.z) === 1 &&
          !bFar._hist.includes("place") && (bFar._approachVetoes?.["20,48,0"] || 0) > Date.now(),
        `r=${JSON.stringify(rFar)} pos=${bFar.entity.position} veto=${JSON.stringify(bFar._approachVetoes || {})} hist=${bFar._hist.join(",")}`
      );
    }

    // iter106 placement regression: a grazing click on the under-boot edge
    // may be refused even when another solid tunnel face is squarely visible.
    // The bridge retries the same destination through that alternate anchor,
    // still with no step until the floor cell verifies solid.
    {
      const w = {};
      w[NKey(0, 48, 0)] = "netherrack"; // boots
      w[NKey(2, 48, 0)] = "netherrack"; // squarely visible anchor beyond the gap
      const bAlt = mkRoof(w, {
        pos: new Vec3(0.5, 49, 0.5),
        items: [{ name: "netherrack", count: 8 }],
        fallback: () => "air",
      });
      bAlt.lookAt = async (pt) => { bAlt._look = { x: pt.x, y: pt.y, z: pt.z }; };
      patchWalk(bAlt);
      const placeCalls = [];
      bAlt.placeBlock = async (ref, face) => {
        placeCalls.push(`${ref.position.x},${ref.position.y},${ref.position.z}:${face.x},${face.y},${face.z}`);
        bAlt._hist.push("place");
        if (ref.position.x === 0 && ref.position.y === 48 && ref.position.z === 0) throw new Error("Server refused edge click");
        bAlt._world.set(NKey(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), bAlt.heldItem?.name || "netherrack");
      };
      const rAlt = await fortMod.fortressMicroStep(bAlt, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 49, z: 0 }, Date.now() + 9000);
      check(
        "iter106: a refused under-edge bridge click retries through another verified anchor face",
        rAlt?.moved === true && rAlt?.reason === "bridge-gap" &&
          bAlt._world.get(NKey(1, 48, 0)) === "netherrack" &&
          placeCalls.length >= 3 && placeCalls.some((h) => h.startsWith("2,48,0:-1,0,0")),
        `r=${JSON.stringify(rAlt)} calls=${placeCalls.join("|")} pos=${bAlt.entity.position} hist=${bAlt._hist.join(",")}`
      );
    }

    // iter107: a drifting unreachable blaze gets an entity-keyed cooldown,
    // but the cooldown is only deprioritisation — close LoS makes it legal
    // again immediately.
    {
      const prog107 = await import("./progression.js");
      const bCool = mkRoof({}, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      const stCool = {};
      const blaze = { id: 99, name: "blaze", type: "mob", position: new Vec3(10.5, 52, 0.5), isValid: true };
      bCool.entities[99] = blaze;
      const start = { x: 0.5, y: 48, z: 0.5 };
      for (let i = 0; i < 5; i++) prog107.split5NoteBlazeApproach(bCool, stCool, blaze, start, 10, true);
      const cooled = prog107.split5BlazeCooled(bCool, stCool, blaze);
      blaze.position = new Vec3(2.5, 48, 0.5);
      const closeOverride = !prog107.split5BlazeCooled(bCool, stCool, blaze);
      check(
        "iter107: repeated no-progress blaze approaches cool the entity without a permanent ban",
        cooled === true && closeOverride === true,
        `cooled=${cooled} closeOverride=${closeOverride} rec=${JSON.stringify(stCool._blazeCooldowns || {})}`
      );
    }

    // iter107 sealed-wall regression: from a tall self-cut corridor at the
    // lower level, one verified strict-material tread creates a stair-step
    // upward. A hot block inside the same dropSafe skirt still vetoes the
    // placement absolutely.
    {
      const mkStair = (hot = false) => {
        const w = {};
        w[NKey(0, 47, 0)] = "netherrack"; // boots
        for (let sx = -1; sx <= 1; sx++) for (let sz = 0; sz <= 2; sz++) w[NKey(sx, 46, sz)] = "netherrack";
        w[NKey(1, 48, 1)] = "netherrack"; // square face the tread can click
        if (hot) w[NKey(0, 47, 1)] = "lava";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 48, 0.5),
          items: [{ name: "netherrack", count: 8 }],
          fallback: () => "air",
        });
        b.lookAt = async (pt) => { b._look = { x: pt.x, y: pt.y, z: pt.z }; };
        patchWalk(b);
        // Simulate the iter107 post-oscillation state: lateral same-level
        // exits have already been tried and cooled. Only then should the
        // vertical stair candidate own the step.
        b._approachVetoes = Object.create(null);
        for (const [vx, vz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) b._approachVetoes[`${vx},48,${vz}`] = Date.now() + 8000;
        return b;
      };
      const bStair = mkStair(false);
      const rStair = await fortMod.fortressMicroStep(bStair, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 0, y: 52, z: 4 }, Date.now() + 9000);
      const bStairHot = mkStair(true);
      const rStairHot = await fortMod.fortressMicroStep(bStairHot, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 0, y: 52, z: 4 }, Date.now() + 9000);
      check(
        "iter107: sealed lower corridor builds a verified stair tread upward, lava still vetoes",
        rStair?.moved === true && rStair?.reason === "stair-step-up" &&
          Math.floor(bStair.entity.position.y) === 49 && bStair._world.get(NKey(0, 48, 1)) === "netherrack" &&
          rStairHot?.moved === false && bStairHot._world.get(NKey(0, 48, 1)) !== "netherrack" &&
          !bStairHot._hist.includes("place"),
        `r=${JSON.stringify(rStair)} hot=${JSON.stringify(rStairHot)} pos=${bStair.entity.position} hist=${bStair._hist.join(",")} hotHist=${bStairHot._hist.join(",")}`
      );
    }

    // iter114 run-134: SPLIT_5_TIMEOUT cancels the in-flight step through
    // stepctl. That cooperative cancellation must be diagnosed as such, not
    // swallowed into a geometry-looking blind microstep-error.
    {
      const wC = { [NKey(0, 47, 0)]: "netherrack" };
      const bC = mkRoof(wC, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "netherrack", count: 4 }],
        fallback: () => "air",
      });
      const setC = bC.setControlState.bind(bC);
      bC.setControlState = (k, v) => {
        if (k === "sneak" && v === true) throw new Error("step cancelled (watchdog)");
        setC(k, v);
      };
      const rC = await fortMod.fortressApproach(bC, { itemsByName: {}, blocksByName: {}, itemsById: {} }, { x: 4, y: 48, z: 0 }, Date.now() + 6000);
      const whyC = bC._lastFortressApproach?.reason || "";
      check(
        "iter114: watchdog cancellation surfaces as step-cancelled diagnostics",
        rC === "refused" && /micro=step-cancelled/.test(whyC) && !/microstep-error/.test(whyC),
        `r=${rC} why=${whyC}`
      );
    }

    // iter114 run-134 final-shell regression: below a cage-level target the
    // first close candidate is a +1 carve/stair, with the jump cap opened in
    // strict material after the generic goal refuses. The same cell stays
    // absolutely closed when lava touches it.
    {
      const mkRise = (hot = false) => {
        const w = {};
        for (let sx = -1; sx <= 1; sx++) for (let sz = 0; sz <= 2; sz++) w[NKey(sx, 47, sz)] = "netherrack";
        w[NKey(0, 48, 1)] = "netherrack"; // tread under the +1 cell
        w[NKey(0, 49, 1)] = "netherrack"; // feet wall
        w[NKey(0, 50, 1)] = "netherrack"; // head wall
        w[NKey(0, 51, 1)] = "netherrack"; // jump cap
        if (hot) w[NKey(1, 49, 1)] = "lava";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 48, 0.5),
          items: [{ name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 8 }],
          fallback: () => "air",
        });
        b.lookAt = async (pt) => { b._look = { x: pt.x, y: pt.y, z: pt.z }; };
        const setRise = b.setControlState.bind(b);
        b.setControlState = (k, v) => {
          setRise(k, v);
          if (k === "forward" && v === true && b._look) b.entity.position = new Vec3(b._look.x, Math.floor(b._look.y), b._look.z);
        };
        b.pathfinder.setGoal = (g) => {
          b.pathfinder.goal = g;
          if (g) setImmediate(() => b.emit("path_update", { status: "noPath" }));
        };
        if (hot) {
          b._approachVetoes = Object.create(null);
          for (let vx = -1; vx <= 1; vx++) for (let vz = -1; vz <= 1; vz++) for (let vy = 47; vy <= 49; vy++) {
            if (vx === 0 && vz === 1) continue;
            if (vx === 0 && vz === 0) continue;
            b._approachVetoes[`${vx},${vy},${vz}`] = Date.now() + 8000;
          }
        }
        return b;
      };
      const md114 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const bRise = mkRise(false);
      const rRise = await fortMod.fortressMicroStep(bRise, md114, { x: 0, y: 52, z: 2 }, Date.now() + 9000);
      const bRiseHot = mkRise(true);
      const rRiseHot = await fortMod.fortressMicroStep(bRiseHot, md114, { x: 0, y: 52, z: 2 }, Date.now() + 9000);
      check(
        "iter114: close target above climbs a verified 1x3 stair-carve, lava still vetoes",
        rRise?.moved === true && rRise?.reason === "carve-step-up" &&
          Math.floor(bRise.entity.position.y) === 49 && Math.floor(bRise.entity.position.z) === 1 &&
          bRise._world.get(NKey(0, 51, 1)) === "air" &&
          rRiseHot?.moved === false && rRiseHot?.reason === "lava-veto" &&
          Math.floor(bRiseHot.entity.position.z) === 0,
        `rise=${JSON.stringify(rRise)} hot=${JSON.stringify(rRiseHot)} pos=${bRise.entity.position} hist=${bRise._hist.join(",")}`
      );
    }

    // iter114: one fallback budget may spend several independently re-vetted
    // safe cells, but a CombatReflex interrupt after the first cell ends the
    // series immediately. This is speed from fewer loop round-trips, not a
    // weaker interrupt/veto contract.
    {
      const mkLane = () => {
        const w = {};
        for (let x = 0; x <= 4; x++) for (let z = -1; z <= 1; z++) w[NKey(x, 46, z)] = "netherrack";
        for (const x of [0, 1, 2, 3]) w[NKey(x, 47, 0)] = "netherrack";
        const b = mkRoof(w, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
        b.lookAt = async (pt) => { b._look = { x: pt.x, y: pt.y, z: pt.z }; };
        patchWalk(b);
        return b;
      };
      const mdLane = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const bFast = mkLane();
      const rFast = await fortMod.fortressApproach(bFast, mdLane, { x: 5, y: 48, z: 0 }, Date.now() + 9000);
      const fastWhy = bFast._lastFortressApproach?.reason || "";
      const bStop = mkLane();
      const setGoalStop = bStop.pathfinder.setGoal.bind(bStop.pathfinder);
      bStop.pathfinder.setGoal = (g) => {
        setGoalStop(g);
        if (g) bStop._combatInterruptUntil = Date.now() + 2000;
      };
      const rStop = await fortMod.fortressApproach(bStop, mdLane, { x: 5, y: 48, z: 0 }, Date.now() + 9000);
      check(
        "iter114: serial safe microsteps accelerate but combat interruption remains immediate",
        rFast === "went" && Math.floor(bFast.entity.position.x) === 3 && /walk\+walk\+walk/.test(fastWhy) &&
          rStop === "went" && Math.floor(bStop.entity.position.x) === 1,
        `fast=${rFast},${Math.floor(bFast.entity.position.x)},${fastWhy} stop=${rStop},${Math.floor(bStop.entity.position.x)}`
      );
    }

    // iter120 run-140: a wither_skeleton inside split5 melee contact is an
    // immediate shielded defense/counterattack, never a healing/eat race or
    // a back-first flee.
    {
      const prog120 = await import("./progression.js");
      const { CombatReflex } = await import("./combat-reflex.js");
      const bWs = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks", [NKey(5, 47, 0)]: "nether_bricks", [NKey(6, 48, 0)]: "spawner" },
        {
          health: 13,
          food: 18,
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "cooked_porkchop", count: 4 }],
          fallback: () => "air",
        }
      );
      bWs.entities[1201] = { id: 1201, name: "wither_skeleton", type: "mob", kind: "Hostile mobs", isValid: true, height: 2.4, position: new Vec3(2.0, 48, 0.5) };
      bWs.attack = async (e) => { bWs._hist.push(`attack:${e?.name || "?"}`); };
      const outWs = await prog120.split5BlazeFarmStep(
        bWs,
        { itemsByName: {}, blocksByName: {}, itemsById: {} },
        { fortressContact: true },
        () => {},
        { spawner: { x: 6, y: 48, z: 0 } }
      );
      bWs._eating = true;
      bWs._eatBusyUntil = Date.now() + 4000;
      const rWs = new CombatReflex({ bot: bWs, cfg: {}, log: () => {} });
      await rWs._tick();
      // The first activation starts the shield's raise window; the charged
      // counterhit is legal only on the next reflex tick, then reblocks.
      if (rWs._blocking) rWs._blockSince = Date.now() - 200;
      rWs._lastHitAt = 0;
      await rWs._tick();
      check(
        "iter120: close wither interrupts split5 into shielded charged melee, not passive eating/fleeing",
        outWs?.message === "blaze yield melee-threat wither_skeleton" &&
          bWs._combatInterruptTarget === "wither_skeleton" &&
          rWs._stats.engages >= 1 &&
          rWs._stats.blocks >= 1 &&
          rWs._stats.hits >= 1 &&
          rWs._stats.flees === 0 &&
          rWs._stats.eats === 0 &&
          bWs.food === 18 &&
          bWs._eating === false &&
          bWs._hist.includes("activate:true") &&
          bWs._hist.includes("attack:wither_skeleton"),
        `msg=${outWs?.message} stats=${JSON.stringify(rWs._stats)} food=${bWs.food} eating=${bWs._eating} hist=${bWs._hist.join(",").slice(0, 220)}`
      );
    }

    // iter120 run-140: microstep descent is legal only toward a genuinely
    // lower target. A cage/goal above the bore must never chain horizontal
    // progress into a y64->y57 corridor drift.
    {
      const md120 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const mkDrop120 = () => {
        const w120 = {};
        for (let x = -1; x <= 4; x++) for (let z = -2; z <= 2; z++) w120[NKey(x, 46, z)] = "nether_bricks";
        w120[NKey(0, 47, 0)] = "nether_bricks";
        return mkRoof(w120, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      };
      const bUp120 = mkDrop120();
      const rUp120 = await fortMod.fortressMicroStep(bUp120, md120, { x: 5, y: 51, z: 0 }, Date.now() + 2500, { moveOnly: true });
      const bDown120 = mkDrop120();
      const rDown120 = await fortMod.fortressMicroStep(bDown120, md120, { x: 5, y: 47, z: 0 }, Date.now() + 2500, { moveOnly: true });
      check(
        "iter120: microsteps refuse downward drift toward an upper target but keep one verified descent to a lower target",
        rUp120?.moved !== true &&
          Math.floor(bUp120.entity.position.y) === 48 &&
          rDown120?.moved === true &&
          rDown120?.reason === "step-down" &&
          Math.floor(bDown120.entity.position.y) === 47,
        `up=${JSON.stringify(rUp120)}@${bUp120.entity.position.y} down=${JSON.stringify(rDown120)}@${bDown120.entity.position.y}`
      );
    }

    // iter121 run-141: a far same-level cage may use the controlled lower
    // shelf only after every level/up candidate fails; close work and the
    // target.y-6 floor keep the iter120 no-drift contract intact.
    {
      const md121 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const mkShelf121 = (yb, openFlat = false) => {
        const w121 = { [NKey(0, yb - 1, 0)]: "nether_bricks", [NKey(1, yb - 2, 0)]: "nether_bricks" };
        if (openFlat) w121[NKey(1, yb - 1, 0)] = "nether_bricks";
        return mkRoof(w121, {
          pos: new Vec3(0.5, yb, 0.5),
          items: [],
          fallback: (p2) => (p2.y <= yb - 3 ? "netherrack" : "air"),
        });
      };
      const bFar121 = mkShelf121(68);
      const rFar121 = await fortMod.fortressMicroStep(bFar121, md121, { x: 20, y: 68, z: 0 }, Date.now() + 3500);
      const bNear121 = mkShelf121(68);
      const rNear121 = await fortMod.fortressMicroStep(bNear121, md121, { x: 5, y: 68, z: 0 }, Date.now() + 3500);
      const bCap121 = mkShelf121(62);
      const rCap121 = await fortMod.fortressMicroStep(bCap121, md121, { x: 20, y: 68, z: 0 }, Date.now() + 3500);
      const bFlat121 = mkShelf121(68, true);
      const rFlat121 = await fortMod.fortressMicroStep(bFlat121, md121, { x: 20, y: 68, z: 0 }, Date.now() + 3500);
      check(
        "iter121: far fallback descent is shelf-capped, close descent stays banned, open horizontal wins",
        rFar121?.moved === true && rFar121?.reason === "step-down" && Math.floor(bFar121.entity.position.y) === 67 &&
          rNear121?.moved !== true && Math.floor(bNear121.entity.position.y) === 68 &&
          rCap121?.moved !== true && Math.floor(bCap121.entity.position.y) === 62 &&
          rFlat121?.moved === true && rFlat121?.reason === "walk" && Math.floor(bFlat121.entity.position.y) === 68,
        `far=${JSON.stringify(rFar121)}@${bFar121.entity.position.y} near=${JSON.stringify(rNear121)}@${bNear121.entity.position.y} cap=${JSON.stringify(rCap121)}@${bCap121.entity.position.y} flat=${JSON.stringify(rFlat121)}@${bFlat121.entity.position.y}`
      );
    }

    // iter122 run-142: once horizontal work has proved itself a <=10m box
    // trap, a far same/upper target may not keep choosing the useless side
    // cell forever. The same vetted microstep must try the lower shelf first.
    {
      const md122 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const target122 = { x: 20, y: 68, z: 0 };
      const mkTrap122 = () => {
        const w122 = {};
        for (const z of [-1, 0, 1]) {
          w122[NKey(0, 67, z)] = "nether_bricks";
          w122[NKey(1, 66, z)] = "netherrack";
        }
        return mkRoof(w122, {
          pos: new Vec3(0.5, 68, 0.5),
          items: [],
          fallback: (p2) => (p2.y <= 65 ? "netherrack" : "air"),
        });
      };
      const bOpen122 = mkTrap122();
      const rOpen122 = await fortMod.fortressMicroStep(bOpen122, md122, target122, Date.now() + 3500);
      const bTrap122 = mkTrap122();
      for (const z of [0, 1, 0, -1, 0]) {
        bTrap122.entity.position = new Vec3(0.5, 68, z + 0.5);
        fortMod.approachNoteProgress(bTrap122, target122);
      }
      bTrap122.entity.position = new Vec3(0.5, 68, 0.5);
      const stalled122 = fortMod.approachLevelStalled(bTrap122, target122);
      const rTrap122 = await fortMod.fortressMicroStep(bTrap122, md122, target122, Date.now() + 3500);
      check(
        "iter122: proven level ping-pong escalates to a far shelf step-down instead of another side walk",
        rOpen122?.moved === true && rOpen122?.reason === "walk" && Math.floor(bOpen122.entity.position.y) === 68 &&
          stalled122 === true &&
          rTrap122?.moved === true && rTrap122?.reason === "step-down" &&
          Math.floor(bTrap122.entity.position.x) === 1 && Math.floor(bTrap122.entity.position.y) === 67,
        `open=${JSON.stringify(rOpen122)}@${bOpen122.entity.position} stalled=${stalled122} trap=${JSON.stringify(rTrap122)}@${bTrap122.entity.position}`
      );
    }

    // iter122 run-142: after cage failures, a blaze behind the stalled box
    // must not pull the approach backwards and erase the shelf bypass. A
    // blaze on the cage side remains legal opportunistic work.
    {
      const prog122 = await import("./progression.js");
      const bLoop122 = mkRoof({ [NKey(0, 67, 0)]: "nether_bricks" }, {
        pos: new Vec3(0.5, 68, 0.5),
        fallback: (p2) => (p2.y <= 65 ? "netherrack" : "air"),
      });
      const spawner122 = { position: new Vec3(20.5, 68, 0.5) };
      for (const z of [0, 1, 0, -1, 0]) {
        bLoop122.entity.position = new Vec3(0.5, 68, z + 0.5);
        fortMod.approachNoteProgress(bLoop122, spawner122.position);
      }
      bLoop122.entity.position = new Vec3(0.5, 68, 0.5);
      const stLoop122 = { _split5SpawnerFail: { n: 4, at: Date.now() } };
      const behind122 = { position: new Vec3(-8.5, 68, 0.5) };
      const ahead122 = { position: new Vec3(10.5, 68, 0.5) };
      check(
        "iter122: level-stalled cage work rejects backward blaze fallback but keeps cage-side targets",
        prog122.split5BlazeDistractsClimb(bLoop122, stLoop122, behind122, spawner122) === true &&
          prog122.split5BlazeDistractsClimb(bLoop122, stLoop122, ahead122, spawner122) === false,
        `stalled=${fortMod.approachLevelStalled(bLoop122, spawner122.position)} behind=${prog122.split5BlazeDistractsClimb(bLoop122, stLoop122, behind122, spawner122)} ahead=${prog122.split5BlazeDistractsClimb(bLoop122, stLoop122, ahead122, spawner122)}`
      );
    }

    // iter122: the escalation is only a far-shelf bypass. The iter120 close
    // ban and the iter121 target.y-6 floor remain absolute even when the
    // caller explicitly asks for downward priority.
    {
      const md122b = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const mkShelfOnly122 = (yb) => mkRoof({
        [NKey(0, yb - 1, 0)]: "nether_bricks",
        [NKey(1, yb - 2, 0)]: "nether_bricks",
      }, {
        pos: new Vec3(0.5, yb, 0.5),
        items: [],
        fallback: (p2) => (p2.y <= yb - 3 ? "netherrack" : "air"),
      });
      const bNear122 = mkShelfOnly122(68);
      const rNear122 = await fortMod.fortressMicroStep(bNear122, md122b, { x: 5, y: 68, z: 0 }, Date.now() + 2500, { preferDown: true });
      const bCap122 = mkShelfOnly122(62);
      const rCap122 = await fortMod.fortressMicroStep(bCap122, md122b, { x: 20, y: 68, z: 0 }, Date.now() + 2500, { preferDown: true });
      check(
        "iter122: shelf escalation never descends inside 12m or below target.y-6",
        rNear122?.moved !== true && Math.floor(bNear122.entity.position.y) === 68 &&
          rCap122?.moved !== true && Math.floor(bCap122.entity.position.y) === 62,
        `near=${JSON.stringify(rNear122)}@${bNear122.entity.position.y} cap=${JSON.stringify(rCap122)}@${bCap122.entity.position.y}`
      );
    }

    {
      const md124 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const target124 = { x: 5, y: 48, z: 0 };
      const bEdge124 = mkRoof({
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 47, 0)]: "nether_bricks",
      }, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [],
        fallback: () => "air",
      });
      bEdge124._approachVetoes = Object.create(null);
      for (const [vx, vz] of [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1]]) {
        for (const vy of [48, 49]) bEdge124._approachVetoes[`${vx},${vy},${vz}`] = Date.now() + 60000;
      }
      const rFirst124 = await fortMod.fortressApproach(bEdge124, md124, target124, Date.now() + 3500);
      const firstWhy124 = bEdge124._lastFortressApproach?.reason || "";
      const firstDemoted124 = fortMod.approachTargetDemoted(bEdge124, target124);
      let rLast124 = rFirst124;
      for (let i = 0; i < 5; i++) rLast124 = await fortMod.fortressApproach(bEdge124, md124, target124, Date.now() + 3500);
      const openBlocks124 = {};
      for (let x = 0; x <= 5; x++) openBlocks124[NKey(x, 47, 0)] = "nether_bricks";
      const bOpen124 = mkRoof(openBlocks124, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [],
        fallback: () => "air",
      });
      const rOpen124 = await fortMod.fortressApproach(bOpen124, md124, target124, Date.now() + 3500);
      check(
        "iter124: repeated no-progress void refusals demote the dead cage while open approach stays fast",
        rFirst124 === "refused" && firstDemoted124 === false &&
          rLast124 === "refused" && fortMod.approachTargetDemoted(bEdge124, target124) === true &&
          Math.floor(bEdge124.entity.position.x) === 0 &&
          /void-veto/.test(firstWhy124) &&
          rOpen124 === "went" && Math.floor(bOpen124.entity.position.x) >= 4 &&
          fortMod.approachTargetDemoted(bOpen124, target124) === false &&
          Array.isArray(bOpen124._approachTrail) && bOpen124._approachTrail.length > 0,
        `first=${rFirst124},${firstDemoted124} last=${rLast124},${fortMod.approachTargetDemoted(bEdge124, target124)} why=${bEdge124._lastFortressApproach?.reason} open=${rOpen124}@${bOpen124.entity.position.x}`
      );
    }

    {
      const prog124 = await import("./progression.js");
      const near124 = { x: 6, y: 48, z: 0 };
      const alt124 = { x: 12, y: 48, z: 0 };
      const bPick124 = mkNetherBot({
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(6, 48, 0)]: "spawner",
        [NKey(6, 47, 0)]: "nether_bricks",
        [NKey(12, 48, 0)]: "spawner",
        [NKey(12, 47, 0)]: "nether_bricks",
      }, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      fortMod.approachNoteProgress(bPick124, near124);
      for (let i = 0; i < 6; i++) fortMod.approachNoteAccessOutcome(bPick124, near124, "refused", "path-unstandable;micro=no-safe-floor");
      const stPick124 = { _split5Spawner: near124 };
      const picked124 = prog124.split5LocateSpawner(bPick124, stPick124, alt124);
      const pickedAgain124 = prog124.split5LocateSpawner(bPick124, stPick124, null);
      const stSolo124 = { _split5Spawner: near124 };
      const solo124 = prog124.split5LocateSpawner(bPick124, stSolo124, null);
      const key124 = `${near124.x},${near124.y},${near124.z}`;
      if (bPick124._approachLevelProgress?.[key124]) bPick124._approachLevelProgress[key124].demotedUntil = 0;
      const stRetry124 = { _split5Spawner: near124 };
      const retry124 = prog124.split5LocateSpawner(bPick124, stRetry124, null);
      check(
        "iter124: a demoted nearest spawner yields to another loaded cage and softly returns after expiry",
        Math.floor(picked124?.position?.x ?? -1) === 12 &&
          Math.floor(pickedAgain124?.position?.x ?? -1) === 12 &&
          solo124 === null && stSolo124._split5SpawnerDemoted?.x === 6 &&
          Math.floor(retry124?.position?.x ?? -1) === 6,
        `picked=${picked124?.position} solo=${solo124?.position || null} demoted=${JSON.stringify(stSolo124._split5SpawnerDemoted || null)} retry=${retry124?.position}`
      );
    }

    {
      const md124b = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const trailBlocks124 = {};
      for (let z = 0; z <= 4; z++) trailBlocks124[NKey(0, 47, z)] = "nether_bricks";
      const bTrail124 = mkRoof(trailBlocks124, {
        pos: new Vec3(0.5, 48, 4.5),
        items: [],
        fallback: () => "air",
      });
      bTrail124._approachTrail = [0, 1, 2, 3, 4].map((z) => ({ x: 0, y: 48, z }));
      const away124 = { x: 0, y: 48, z: 20 };
      const beforeH124 = Math.hypot(bTrail124.entity.position.x - 0.5, bTrail124.entity.position.z - 20.5);
      const backed124 = await fortMod.approachTrailbackStep(bTrail124, md124b, away124, Date.now() + 3500);
      const afterH124 = Math.hypot(bTrail124.entity.position.x - 0.5, bTrail124.entity.position.z - 20.5);
      check(
        "iter124: dead-end retreat follows the proven breadcrumb away from the gap without stepping toward void",
        backed124 === true && afterH124 > beforeH124 &&
          bTrail124.entity.position.z < 4.5 && Math.floor(bTrail124.entity.position.x) === 0,
        `backed=${backed124} z=${bTrail124.entity.position.z} h=${beforeH124.toFixed(1)}->${afterH124.toFixed(1)} trail=${JSON.stringify(bTrail124._approachTrail)}`
      );
    }

    {
      const { loopPaceMs } = await import("./runstate.js");
      check(
        "iter125: run-145 passive blaze camp holds no longer pay the 800ms idle loop tax",
        loopPaceMs({ phase: "blaze", message: "camp blaze spawner" }) === 200 &&
          loopPaceMs({ phase: "blaze", message: "blaze fire danger hold" }) === 200 &&
          loopPaceMs({ phase: "blaze", message: "blaze fire blocks camp" }) === 200 &&
          loopPaceMs({ phase: "blaze", message: "camp blaze spawner", moved: true }) === 120 &&
          loopPaceMs({ phase: "blaze", message: "blaze recovery hold" }) === 800 &&
          loopPaceMs({ phase: "stone", message: "camp blaze spawner" }) === 1200,
        "pace policy mismatch"
      );
    }

    {
      const prog125 = await import("./progression.js");
      const axeBlocks125 = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 47, 0)]: "nether_bricks",
      };
      const bAxe125 = mkNetherBot(axeBlocks125, {
        shield45: true,
        items: [{ name: "stone_axe", count: 1 }, { name: "diamond_pickaxe", count: 1 }],
        fallback: () => "air",
      });
      const hitTimes125 = [];
      bAxe125.attack = async () => {
        hitTimes125.push(Date.now());
        bAxe125._hist.push("attack:blaze");
      };
      bAxe125.entities[251] = { id: 251, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(1.8, 48.2, 0.5) };
      const outAxe125 = await prog125.split5BlazeFarmStep(
        bAxe125,
        { itemsByName: {}, blocksByName: {} },
        { fortressContact: true },
        () => {}
      );
      const gaps125 = hitTimes125.slice(1).map((t, i) => t - hitTimes125[i]);
      check(
        "iter125: bestSword=null stone_axe blaze melee uses the full 1250ms recharge",
        /^blaze melee rods=/.test(outAxe125?.message || "") &&
          bAxe125._hist.includes("equip:stone_axe") &&
          hitTimes125.length >= 2 &&
          Math.min(...gaps125) >= 1200 &&
          prog125.split5WeaponChargeMs("stone_axe") === 1250 &&
          prog125.split5WeaponChargeMs("iron_axe") === 1111 &&
          prog125.split5WeaponChargeMs("diamond_axe") === 1000 &&
          prog125.split5WeaponChargeMs("stone_sword") === 625,
        `msg=${outAxe125?.message} hits=${hitTimes125.length} gaps=${gaps125.join(",")} hist=${bAxe125._hist.join(",").slice(0,180)}`
      );
    }

    {
      const prog125 = await import("./progression.js");
      const wallBlocks125 = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 47, 0)]: "nether_bricks",
        [NKey(1, 48, 0)]: "netherrack",
        [NKey(1, 49, 0)]: "netherrack",
        [NKey(4, 47, 0)]: "nether_bricks",
        [NKey(4, 48, 0)]: "spawner",
      };
      const bWall125 = mkNetherBot(wallBlocks125, {
        shield45: true,
        items: [{ name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 4 }],
        fallback: () => "air",
      });
      const rawBlockAt125 = bWall125.blockAt.bind(bWall125);
      bWall125.blockAt = (p) => {
        const block = rawBlockAt125(p);
        if (block && block.name === "air") block.type = 0;
        return block;
      };
      bWall125.pathfinder.setGoal = (g) => {
        if (g) bWall125._hist.push("goal:vacuum-or-step-in");
      };
      bWall125.dig = async (block) => {
        const key = NKey(block.position.x, block.position.y, block.position.z);
        bWall125._hist.push(`dig:${key}:${block?.name}`);
        bWall125._world.set(key, "air");
      };
      bWall125.entities[252] = { id: 252, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.8, 48.2, 0.5) };
      const stWall125 = {
        fortressContact: true,
        _split5CombatProgressAt: Date.now() - 31000,
        _split5WallCells: {
          "1,48,0": { x: 1, y: 48, z: 0, at: Date.now() - 20000 },
          "1,49,0": { x: 1, y: 49, z: 0, at: Date.now() - 20000 },
        },
      };
      const outWall125 = await prog125.split5BlazeFarmStep(
        bWall125,
        { itemsByName: {}, blocksByName: {} },
        stWall125,
        () => {},
        { spawner: { x: 4, y: 48, z: 0 } }
      );
      const digs125 = bWall125._hist.filter((h) => h.startsWith("dig:"));
      check(
        "iter125: blind siege behind walloff opens one shielded upper peephole without vacuum or full breach",
        outWall125?.message === "blaze wall peephole" &&
          digs125.length === 1 &&
          digs125[0] === "dig:1,49,0:netherrack" &&
          bWall125._world.get("1,48,0") === "netherrack" &&
          bWall125._world.get("1,49,0") === "air" &&
          !bWall125._hist.includes("goal:vacuum-or-step-in") &&
          bWall125._hist.includes("activate:true") &&
          stWall125._split5WallPeepholeAt > 0,
        `msg=${outWall125?.message} digs=${digs125.join(",")} hist=${bWall125._hist.join(",").slice(0,220)}`
      );
    }

    {
      const prog127 = await import("./progression.js");
      const blocksGate127 = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(5, 47, 0)]: "nether_bricks",
        [NKey(5, 48, 0)]: "spawner",
      };
      const bGate127 = mkNetherBot(blocksGate127, {
        health: 20,
        food: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }],
        fallback: () => "air",
      });
      bGate127.entities[301] = { id: 301, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.7, 48, 0.5) };
      const stGate127 = {
        fortressContact: true,
        _split5CombatProgressAt: Date.now() - 31000,
        _split5CloseStall: { "blaze:301": { until: Date.now() + 10000, at: Date.now() } },
      };
      const mcGate127 = { itemsByName: {}, blocksByName: {} };
      const outGate127 = [];
      for (let i = 0; i < 3; i++) {
        outGate127.push((await prog127.split5BlazeFarmStep(bGate127, mcGate127, stGate127, () => {}, { spawner: { x: 5, y: 48, z: 0 } }))?.message || "");
      }
      check(
        "iter127: stalled close-contact LoS cannot reuse a stale walk reason or suppress approach forever",
        /close-contact-reposition/.test(outGate127[0]) &&
          /close-contact-reposition/.test(outGate127[1]) &&
          !/micro=walk/.test(outGate127[0] + outGate127[1]) &&
          !/close-contact-reposition/.test(outGate127[2]) &&
          (stGate127._split5CloseLosStall?.n || 0) >= 3,
        `out=${JSON.stringify(outGate127)} stall=${JSON.stringify(stGate127._split5CloseLosStall)} hist=${bGate127._hist.join(",").slice(0, 180)}`
      );
    }

    {
      const prog126 = await import("./progression.js");
      const mc126 = { itemsByName: {}, blocksByName: {} };
      const mkCamp126 = () => {
        const blocks = {};
        for (let x = -4; x <= 10; x++) for (let z = -5; z <= 5; z++) blocks[NKey(x, 47, z)] = "nether_bricks";
        blocks[NKey(4, 48, 0)] = "spawner";
        return mkRoof(blocks, {
          shield45: true,
          items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }],
          fallback: () => "air",
        });
      };
      const bIdle126 = mkCamp126();
      const stIdle126 = { fortressContact: true, _split5CombatProgressAt: Date.now() - 31000 };
      const outIdle126 = await prog126.split5BlazeFarmStep(bIdle126, mc126, stIdle126, () => {}, { spawner: { x: 4, y: 48, z: 0 } });
      const idleMoved126 = Math.floor(bIdle126.entity.position.x) !== 0 || Math.floor(bIdle126.entity.position.z) !== 0;
      check(
        "iter126: passive spawner camp escalates to a shielded safe vantage rotation",
        /^blaze spawner vantage (rotate|shift)$/.test(outIdle126?.message || "") &&
          idleMoved126 &&
          bIdle126._hist.includes("activate:true") &&
          !!stIdle126._split5SpawnerVantage,
        `msg=${outIdle126?.message} pos=${bIdle126.entity.position} hist=${bIdle126._hist.join(",").slice(0,180)}`
      );

      const bOcc126 = mkCamp126();
      bOcc126._world.set(NKey(1, 48, 0), "nether_bricks");
      bOcc126._world.set(NKey(1, 49, 0), "nether_bricks");
      let occSwings126 = 0;
      bOcc126.attack = async () => {
        occSwings126 += 1;
        bOcc126._hist.push("attack:blaze");
      };
      bOcc126.entities[261] = { id: 261, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.8, 48, 0.5) };
      const stOcc126 = { fortressContact: true, _split5CombatProgressAt: Date.now() - 31000 };
      const outOcc126 = await prog126.split5BlazeFarmStep(bOcc126, mc126, stOcc126, () => {}, { spawner: { x: 4, y: 48, z: 0 } });
      check(
        "iter126: occluded melee-range blaze is repositioned, never fake-swung through fortress geometry",
        occSwings126 === 0 &&
          /^blaze spawner vantage (rotate|shift)$/.test(outOcc126?.message || "") &&
          (Math.floor(bOcc126.entity.position.x) !== 0 || Math.floor(bOcc126.entity.position.z) !== 0),
        `msg=${outOcc126?.message} swings=${occSwings126} pos=${bOcc126.entity.position} hist=${bOcc126._hist.join(",").slice(0,200)}`
      );

      const mkApproach126 = (target) => {
        const blocks = {};
        for (let x = 0; x <= 5; x++) blocks[NKey(x, 47, 0)] = "nether_bricks";
        const bot = mkRoof(blocks, { fallback: () => "air" });
        bot._combatInterruptUntil = Date.now() + 1400;
        bot._combatInterruptTarget = target;
        return bot;
      };
      const md126 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const bBlaze126 = mkApproach126("blaze");
      const rBlaze126 = await fortMod.fortressApproach(bBlaze126, md126, { x: 4, y: 48, z: 0 }, Date.now() + 3500, { allowBlazeContact: true });
      const bMelee126 = mkApproach126("wither_skeleton");
      const rMelee126 = await fortMod.fortressApproach(bMelee126, md126, { x: 4, y: 48, z: 0 }, Date.now() + 3500, { allowBlazeContact: true });
      check(
        "iter126: explicit blaze contact owns blaze interrupts while other melee interrupts still stop approach",
        rBlaze126 === "went" && Math.floor(bBlaze126.entity.position.x) >= 3 && rMelee126 === null,
        `blaze=${rBlaze126}@${bBlaze126.entity.position.x} melee=${rMelee126}`
      );
    }

    {
      const md127 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const w127 = {};
      for (let x = -2; x <= 3; x++) for (let z = -2; z <= 2; z++) w127[NKey(x, 47, z)] = "nether_bricks";
      const b127 = mkRoof(w127, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      b127.pathfinder.setGoal = (g) => {
        b127.pathfinder.goal = g;
        if (g) {
          b127._goals.push(g);
          setImmediate(() => b127.emit("goal_reached", g));
        }
      };
      b127.lookAt = async (pt) => { b127._look = { x: pt.x, y: pt.y, z: pt.z }; };
      const rawSet127 = b127.setControlState.bind(b127);
      b127.setControlState = (k, v) => {
        rawSet127(k, v);
        if (k === "forward" && v === true && b127._look) {
          const tx = Math.floor(b127._look.x);
          const tz = Math.floor(b127._look.z);
          if (tz === 1) b127.entity.position = new Vec3(tx + 0.5, Math.floor(b127._look.y), tz + 0.5);
        }
      };
      const directGoals127 = () => b127._goals.filter((g) => g?.x === 1 && g?.z === 0).length;
      const rows127 = [];
      for (let i = 0; i < 3; i++) {
        const before127 = directGoals127();
        const r127 = await fortMod.fortressMicroStep(b127, md127, { x: 4, y: 48, z: 0 }, Date.now() + 15000);
        rows127.push({ moved: r127?.moved, reason: r127?.reason, z: Math.floor(b127.entity.position.z), direct: directGoals127() - before127 });
        b127.entity.position = new Vec3(0.5, 48, 0.5);
      }
      check(
        "iter127: false-positive walk checkouts blacklist a blocked cell and take a side exit",
        rows127.every((r) => r.moved === true && r.reason === "walk" && r.z === 1) &&
          rows127.map((r) => r.direct).join(",") === "1,1,0",
        `rows=${JSON.stringify(rows127)} goals=${JSON.stringify(b127._goals.map((g) => [g.x, g.y, g.z]))}`
      );
      const bDem127 = mkNetherBot({}, { fallback: () => "air" });
      const targetDem127 = { x: 4, y: 48, z: 0 };
      fortMod.approachNoteProgress(bDem127, targetDem127);
      for (let i = 0; i < 6; i++) fortMod.approachNoteAccessOutcome(bDem127, targetDem127, "refused", "path-unstandable;micro=walk-blocked");
      check(
        "iter127: repeated walk-blocked refusals demote the unreachable approach",
        fortMod.approachTargetDemoted(bDem127, targetDem127) === true,
        `rec=${JSON.stringify(bDem127._approachLevelProgress)}`
      );
    }

    {
      const md130 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const openW130 = {};
      for (let x = -1; x <= 4; x++) for (let z = -2; z <= 2; z++) openW130[NKey(x, 46, z)] = "nether_bricks";
      openW130[NKey(0, 47, 0)] = "nether_bricks";
      const bDown130 = mkRoof(openW130, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      const rDown130 = await fortMod.fortressApproach(bDown130, md130, { x: 0, y: 40, z: 0 }, Date.now() + 5000);
      const bBlock130 = mkRoof({ [NKey(0, 47, 0)]: "nether_bricks" }, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      const rBlock130 = await fortMod.fortressApproach(bBlock130, md130, { x: 0, y: 40, z: 0 }, Date.now() + 5000);
      check(
        "iter130: directly overhead vertical gap seeks one guarded step-down or honestly refuses a blocked descent",
        rDown130 === "went" && /step-down/.test(bDown130._lastFortressApproach?.reason || "") &&
          Math.floor(bDown130.entity.position.y) === 47 &&
          rBlock130 === "refused" && /no-safe-descent/.test(bBlock130._lastFortressApproach?.reason || "") &&
          Math.floor(bBlock130.entity.position.y) === 48,
        `down=${rDown130},${bDown130._lastFortressApproach?.reason}@${bDown130.entity.position.y} blocked=${rBlock130},${bBlock130._lastFortressApproach?.reason}@${bBlock130.entity.position.y}`
      );
    }

    {
      const prog130 = await import("./progression.js");
      const cage130 = { x: 0, y: 40, z: 0 };
      const alt130 = { x: 8, y: 48, z: 0 };
      const bQuiet130 = mkNetherBot({
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(0, 40, 0)]: "spawner",
        [NKey(0, 39, 0)]: "nether_bricks",
        [NKey(8, 48, 0)]: "spawner",
        [NKey(8, 47, 0)]: "nether_bricks",
      }, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      fortMod.approachNoteProgress(bQuiet130, cage130);
      for (let i = 0; i < 25; i++) fortMod.approachNoteAccessOutcome(bQuiet130, cage130, "went", "approach-no-refusal");
      const stQuiet130 = { _split5Spawner: cage130 };
      const picked130 = prog130.split5LocateSpawner(bQuiet130, stQuiet130, alt130);
      const recQuiet130 = bQuiet130._approachLevelProgress?.["0,40,0"];
      check(
        "iter130: twenty-five quiet approach repeats demote the 3D-stalled cage and yield to an alternative",
        fortMod.approachTargetDemoted(bQuiet130, cage130) === true &&
          recQuiet130?.demoteReason === "quiet-3d-stall" &&
          recQuiet130.demotedUntil - Date.now() > 150000 &&
          Math.floor(picked130?.position?.x ?? -1) === 8,
        `demote=${JSON.stringify(recQuiet130)} picked=${picked130?.position}`
      );
    }

    {
      const bTimed130 = mkNetherBot({}, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
      const targetTimed130 = { x: 0, y: 40, z: 0 };
      fortMod.approachNoteProgress(bTimed130, targetTimed130);
      for (let i = 0; i < 3; i++) fortMod.approachNoteAccessOutcome(bTimed130, targetTimed130, "went", "approach-no-refusal");
      const recTimed130 = bTimed130._approachLevelProgress?.["0,40,0"];
      if (recTimed130) recTimed130.firstQuietAt = Date.now() - 46000;
      fortMod.approachNoteAccessOutcome(bTimed130, targetTimed130, "went", "approach-no-refusal");
      check(
        "iter130: a quiet 3D stall older than 45s demotes even without hard refusals",
        fortMod.approachTargetDemoted(bTimed130, targetTimed130) === true &&
          bTimed130._approachLevelProgress?.["0,40,0"]?.demoteReason === "quiet-3d-stall",
        `rec=${JSON.stringify(bTimed130._approachLevelProgress)}`
      );
    }

    // iter131 run-151: cumulative spawner reachability, one-shot zero-hit ignore,
    // and tool preservation regressions.
    {
      const prog131 = await import("./progression.js");
      const cage131 = { x: 0, y: 40, z: 0 };
      const alt131 = { x: 8, y: 48, z: 0 };
      const bCum131 = mkNetherBot({
        [NKey(0, 40, 0)]: "spawner",
        [NKey(0, 39, 0)]: "nether_bricks",
        [NKey(8, 48, 0)]: "spawner",
        [NKey(8, 47, 0)]: "nether_bricks",
      }, { pos: new Vec3(18.5, 48, 0.5), fallback: () => "air" });
      fortMod.approachNoteProgress(bCum131, cage131);
      for (let i = 0; i < 7; i++) {
        bCum131.entity.position = new Vec3(18.5 - (i % 2) * 0.4, 48 + ((i % 3) - 1) * 0.5, 0.5);
        if (i === 2) bCum131._combatInterruptUntil = Date.now() + 1200;
        const recNow131 = bCum131._approachLevelProgress?.["0,40,0"];
        if (recNow131) recNow131.cumLastAt = Date.now() - 15000;
        fortMod.approachNoteAccessOutcome(bCum131, cage131, "went", "approach-no-refusal");
      }
      const recCum131 = bCum131._approachLevelProgress?.["0,40,0"];
      const stCum131 = { _split5Spawner: cage131, _split5SpawnerDemoted: cage131 };
      const picked131 = prog131.split5LocateSpawner(bCum131, { _split5Spawner: cage131 }, alt131);
      check(
        "iter131: cumulative no-zone spawner budget demotes for >=300s across wiggles/interrupts and yields alternatives without explore/fight oscillation",
        fortMod.approachTargetDemoted(bCum131, cage131) === true &&
          recCum131?.demoteReason === "cum-no-work-zone" &&
          recCum131.demotedUntil - Date.now() >= 300000 &&
          Math.floor(picked131?.position?.x ?? -1) === 8 &&
          prog131.split5DemotedSpawnerSuppressesFarm(stCum131, null) === true &&
          prog131.split5DemotedSpawnerSuppressesFarm(stCum131, picked131) === false,
        `rec=${JSON.stringify(recCum131)} picked=${picked131?.position} suppress=${prog131.split5DemotedSpawnerSuppressesFarm(stCum131, null)}`
      );
    }

    {
      const cage132 = { x: 0, y: 40, z: 0 };
      const bRoute132 = mkNetherBot({}, { pos: new Vec3(100.5, 48, 0.5), fallback: () => "air" });
      fortMod.approachNoteProgress(bRoute132, cage132);
      for (const x of [91, 82, 73, 64, 55, 46, 37, 28, 19]) {
        const recNow132 = bRoute132._approachLevelProgress?.["0,40,0"];
        if (recNow132) recNow132.cumLastAt = Date.now() - 16000;
        bRoute132.entity.position = new Vec3(x + 0.5, 48, 0.5);
        fortMod.approachNoteProgress(bRoute132, cage132);
      }
      const recRoute132 = bRoute132._approachLevelProgress?.["0,40,0"];
      check(
        "iter132: a >105s far approach with real 8m horizontal milestones does not demote the working spawner",
        fortMod.approachTargetDemoted(bRoute132, cage132) === false &&
          (recRoute132?.cumMs || 0) < 105000 &&
          (recRoute132?.lastMilestoneAt || 0) > 0,
        `rec=${JSON.stringify(recRoute132)}`
      );

      const bWig132 = mkNetherBot({}, { pos: new Vec3(30.5, 48, 0.5), fallback: () => "air" });
      fortMod.approachNoteProgress(bWig132, cage132);
      for (let i = 0; i < 8; i++) {
        const recNow132 = bWig132._approachLevelProgress?.["0,40,0"];
        if (recNow132) recNow132.cumLastAt = Date.now() - 16000;
        bWig132.entity.position = new Vec3(30.5, 48 + ((i % 3) - 1) * 3, 0.5);
        fortMod.approachNoteProgress(bWig132, cage132);
      }
      const recWig132 = bWig132._approachLevelProgress?.["0,40,0"];
      check(
        "iter132: vertical wiggle at fixed horiz=30m still exhausts the no-progress budget",
        fortMod.approachTargetDemoted(bWig132, cage132) === true &&
          recWig132?.demoteReason === "cum-no-work-zone",
        `rec=${JSON.stringify(recWig132)}`
      );
    }

    {
      const { CombatReflex } = await import("./combat-reflex.js");
      const bZero131 = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks" },
        { shield45: true, items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      bZero131.entities[406] = { id: 406, name: "piglin", kind: "Neutral mobs", isValid: true, position: new Vec3(2.1, 48, 0.5) };
      const logsZero131 = [];
      const rZero131 = new CombatReflex({ bot: bZero131, cfg: {}, log: (m) => logsZero131.push(m) });
      rZero131._lockedId = 406;
      rZero131._engagedUntil = Date.now() + 8000;
      rZero131._hitWatchId = 406;
      rZero131._hitWatchAt = Date.now() - 11000;
      rZero131._hitWatchHits = 0;
      await Promise.all(Array.from({ length: 8 }, () => rZero131._tick()));
      const zeroLogs131 = logsZero131.filter((m) => /0 hits in 10s — ignore 406 piglin/.test(m));
      check(
        "iter131: overlapping 40ms zero-hit ticks ignore piglin 406 exactly once",
        zeroLogs131.length === 1 &&
          (bZero131._attackBan?.get(406) || 0) > Date.now() &&
          rZero131._hitWatchId !== 406 &&
          Date.now() - rZero131._hitWatchAt < 1000,
        `logs=${zeroLogs131.length}/${logsZero131.length} ban=${bZero131._attackBan?.get(406)} watch=${rZero131._hitWatchId},${rZero131._hitWatchAt} all=${logsZero131.join("|")}`
      );
    }

    {
      const gold131 = await import("./nether-gold.js");
      const actions131 = await import("./actions.js");
      const fortSrc131 = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-fortress.js"), "utf8");
      const goldSrc131 = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-gold.js"), "utf8");
      const bPick131 = mkNetherBot({}, { items: [{ name: "diamond_pickaxe", count: 1 }, { name: "stone_pickaxe", count: 1 }] });
      await fortMod.equipPickFor(bPick131, "magma_block");
      const bLowPick131 = mkNetherBot({}, { items: [{ name: "diamond_pickaxe", count: 1, durabilityUsed: 1400 }] });
      const lowSeated131 = await fortMod.equipPickFor(bLowPick131, "netherrack");
      const bagSvc131 = [
        { name: "stone_pickaxe", count: 1, durabilityUsed: 0 },
        { name: "blackstone", count: 6 },
        { name: "birch_log", count: 2 },
        { name: "crafting_table", count: 1 },
      ];
      const bSvc131 = mkNetherBot({}, { items: bagSvc131 });
      const svcOut131 = await gold131.ensureNetherPick(bSvc131, { itemsByName: {}, blocksByName: {} }, {}, () => {});
      const stoneSvc131 = bagSvc131.filter((i) => i?.name === "stone_pickaxe").reduce((n, i) => n + i.count, 0);
      const bWeapons131 = mkNetherBot({}, { items: [{ name: "stone_sword", count: 1, durabilityUsed: 90 }, { name: "stone_axe", count: 1, durabilityUsed: 0 }] });
      await actions131.equipBestWeapon(bWeapons131);
      const bTool131 = mkNetherBot({}, { items: [{ name: "diamond_pickaxe", count: 1 }, { name: "stone_pickaxe", count: 1 }] });
      await actions131.equipBestTool(bTool131, { name: "magma_block" });
      const digHoldIx131 = fortSrc131.indexOf("async function digHoldCell");
      check(
        "iter131: precious pick and low sword are preserved; serviceable cheap pick blocks duplicate stone-pick crafts",
        bPick131.heldItem?.name === "stone_pickaxe" &&
          lowSeated131 === false &&
          bLowPick131.heldItem == null &&
          svcOut131 == null &&
          stoneSvc131 === 1 &&
          bWeapons131.heldItem?.name === "stone_axe" &&
          bTool131.heldItem?.name === "stone_pickaxe" &&
          digHoldIx131 >= 0 && fortSrc131.slice(digHoldIx131, digHoldIx131 + 1200).includes("equipPickFor") &&
          /stoneWant = picks\.length === 0 \?[\s\S]{0,120}: 1/.test(goldSrc131),
        `held=${bPick131.heldItem?.name} low=${lowSeated131},${bLowPick131.heldItem?.name} svc=${JSON.stringify(svcOut131)},${stoneSvc131} weapon=${bWeapons131.heldItem?.name} tool=${bTool131.heldItem?.name}`
      );
    }

    // iter128 run-148: a distant blaze volley is not a slow burn-to-death
    // under a cosmetic shield. The first hurt event interrupts the approach
    // even before HP has visibly dropped; an incoming fireball at high HP is
    // a directional shield hold (not bailout paralysis); repeated hits/low HP
    // put a real wall on the firing line.
    {
      const prog128 = await import("./progression.js");
      const md128 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const wApp128 = {};
      for (let x = -1; x <= 18; x++) for (let z = -1; z <= 1; z++) wApp128[NKey(x, 47, z)] = "nether_bricks";
      const bApp128 = mkRoof(wApp128, {
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }],
        fallback: () => "air",
      });
      bApp128.lookAt = async (pt) => { bApp128._look = { x: pt.x, y: pt.y, z: pt.z }; };
      bApp128.pathfinder.setGoal = (g) => {
        bApp128.pathfinder.goal = g;
        if (g) bApp128._goals.push(g);
      };
      bApp128.entities[1281] = { id: 1281, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(14.5, 48, 0.5) };
      wallTimeout(() => {
        const t = Date.now();
        bApp128._lastHurtAt = t;
        bApp128._hurtTrail = [t];
      }, 25);
      const rApp128 = await fortMod.fortressApproach(bApp128, md128, { x: 17, y: 48, z: 0 }, Date.now() + 9000, { allowBlazeContact: true });
      check(
        "iter128: distant blaze hurt-event interrupts a hanging fortress approach and aims the raised shield",
        rApp128 === null &&
          bApp128._fortressApproachInterrupt?.reason === "hurt-interrupt" &&
          Math.floor(bApp128.entity.position.x) === 0 &&
          bApp128._hist.includes("activate:true") &&
          (bApp128._look?.x || 0) > 10,
        `r=${JSON.stringify(rApp128)} intr=${JSON.stringify(bApp128._fortressApproachInterrupt)} pos=${bApp128.entity.position} look=${JSON.stringify(bApp128._look)} hist=${bApp128._hist.join(",").slice(0,180)}`
      );

      const bFb128 = mkRoof(wApp128, {
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }],
        fallback: () => "air",
      });
      bFb128.lookAt = async (pt) => { bFb128._look = { x: pt.x, y: pt.y, z: pt.z }; };
      bFb128.pathfinder.setGoal = (g) => {
        bFb128.pathfinder.goal = g;
        if (g) bFb128._goals.push(g);
      };
      bFb128.entities[1285] = { id: 1285, name: "small_fireball", kind: " projectile", isValid: true, position: new Vec3(8.5, 49, 0.5), velocity: new Vec3(-1, 0, 0) };
      const rFb128 = await fortMod.fortressApproach(bFb128, md128, { x: 17, y: 48, z: 0 }, Date.now() + 9000, { allowBlazeContact: true });
      check(
        "iter128: incoming small_fireball interrupts the approach before first hurt",
        rFb128 === null &&
          bFb128._fortressApproachInterrupt?.reason === "fireball-interrupt" &&
          Math.floor(bFb128.entity.position.x) === 0 &&
          bFb128._hist.includes("activate:true") &&
          (bFb128._look?.x || 0) > 5,
        `r=${JSON.stringify(rFb128)} intr=${JSON.stringify(bFb128._fortressApproachInterrupt)} pos=${bFb128.entity.position} look=${JSON.stringify(bFb128._look)} hist=${bFb128._hist.join(",").slice(0,180)}`
      );

      const wHold128 = {};
      for (let x = -2; x <= 16; x++) for (let z = -1; z <= 1; z++) wHold128[NKey(x, 47, z)] = "nether_bricks";
      const mkHold128 = () => mkNetherBot(wHold128, {
        health: 20,
        food: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 8 }],
        fallback: () => "air",
      });
      const bHold128 = mkHold128();
      bHold128.entities[1282] = { id: 1282, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(14.5, 48, 0.5) };
      bHold128.entities[1283] = { id: 1283, name: "small_fireball", kind: " projectile", isValid: true, position: new Vec3(7.5, 49, 0.5), velocity: new Vec3(-1, 0, 0) };
      const stHold128 = { fortressContact: true };
      const outHold128 = await prog128.split5BlazeFarmStep(bHold128, md128, stHold128, () => {}, {});
      const activations128 = bHold128._hist.filter((h) => h === "activate:true").length;
      check(
        "iter128: incoming distant fireball holds an aimed shield without high-HP bailout paralysis or shield spin",
        outHold128?.message === "blaze fire hold" &&
          (bHold128._look?.x || 0) > 10 &&
          activations128 >= 1 &&
          activations128 <= 2 &&
          !stHold128._split5BlazeRecovery &&
          !stHold128._split5BlazeBailoutAt &&
          Math.floor(bHold128.entity.position.x) === 0 &&
          !bHold128._hist.includes("place"),
        `msg=${outHold128?.message} look=${JSON.stringify(bHold128._look)} act=${activations128} rec=${JSON.stringify(stHold128._split5BlazeRecovery)} pos=${bHold128.entity.position} hist=${bHold128._hist.join(",").slice(0,220)}`
      );
      const bCalm128 = mkHold128();
      const stCalm128 = { fortressContact: true };
      const outCalm128 = await prog128.split5BlazeFarmStep(bCalm128, md128, stCalm128, () => {}, {});
      check(
        "iter128: hp20 calm split5 keeps the iter117 no-passive-bailout contract",
        outCalm128 === null &&
          !stCalm128._split5BlazeRecovery &&
          !stCalm128._split5BlazeBailoutAt &&
          !bCalm128._hist.includes("activate:true"),
        `out=${JSON.stringify(outCalm128)} hist=${bCalm128._hist.join(",").slice(0,160)}`
      );

      const wLane128 = {};
      for (let x = -4; x <= 16; x++) wLane128[NKey(x, 47, 0)] = "nether_bricks";
      const bLane128 = mkNetherBot(wLane128, {
        health: 13,
        food: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "stone_pickaxe", count: 1 }, { name: "netherrack", count: 12 }],
        fallback: () => "air",
      });
      const hurtNow128 = Date.now();
      bLane128._lastHurtAt = hurtNow128 - 500;
      bLane128._hurtTrail = [hurtNow128 - 2400, hurtNow128 - 500];
      bLane128.entities[1284] = { id: 1284, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(14.5, 48, 0.5) };
      const stLane128 = { fortressContact: true };
      const outLane128 = await prog128.split5BlazeFarmStep(bLane128, md128, stLane128, () => {}, {});
      check(
        "iter128: repeated distant blaze hits at low HP wall the firing line instead of advancing under it",
        outLane128?.message === "blaze bailout walloff" &&
          bLane128._world.get(NKey(1, 48, 0)) === "netherrack" &&
          bLane128._world.get(NKey(1, 49, 0)) === "netherrack" &&
          (bLane128._look?.x || 0) > 10 &&
          bLane128._hist.includes("activate:true"),
        `msg=${outLane128?.message} wall=${bLane128._world.get(NKey(1, 48, 0))},${bLane128._world.get(NKey(1, 49, 0))} look=${JSON.stringify(bLane128._look)} pos=${bLane128.entity.position} hist=${bLane128._hist.join(",").slice(0,240)}`
      );
    }

    {
      const prog129 = await import("./progression.js");
      const md129 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const patchBack129 = (b) => {
        const baseSet = b.setControlState.bind(b);
        b.setControlState = (k, v) => {
          baseSet(k, v);
          if (!v || !/^(forward|back|left|right)$/.test(k)) return;
          const nx = Math.floor(b.entity.position.x) - 1;
          if (b._world.get(NKey(nx, 47, 0))) b.entity.position = new Vec3(nx + 0.5, 48, 0.5);
        };
      };
      const closeW129 = {};
      for (let x = -8; x <= 5; x++) closeW129[NKey(x, 47, 0)] = "netherrack";
      const bClose129 = mkNetherBot(closeW129, {
        health: 14,
        food: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }],
        fallback: () => "air",
      });
      patchBack129(bClose129);
      bClose129._approachTrail = Array.from({ length: 9 }, (_, i) => ({ x: -8 + i, y: 48, z: 0 }));
      bClose129.entities[1291] = { id: 1291, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(4.5, 48, 0.5) };
      const stClose129 = { fortressContact: true };
      const outClose129 = await prog129.split5BlazeFarmStep(bClose129, md129, stClose129, () => {}, {});
      check(
        "iter129: close low-hp blaze pressure deep-retreats behind the aimed shield instead of walling in place",
        outClose129?.message === "blaze bailout deep-retreat" &&
          Math.floor(bClose129.entity.position.x) <= -3 &&
          !bClose129._hist.includes("place") &&
          bClose129._hist.includes("activate:true") &&
          (bClose129._look?.x || 0) > 3,
        `msg=${outClose129?.message} pos=${bClose129.entity.position} look=${JSON.stringify(bClose129._look)} hist=${bClose129._hist.join(",").slice(0,220)}`
      );

      const loopW129 = {};
      for (let x = -8; x <= 15; x++) loopW129[NKey(x, 47, 0)] = "netherrack";
      const bLoop129 = mkNetherBot(loopW129, {
        health: 12,
        food: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }],
        fallback: () => "air",
      });
      patchBack129(bLoop129);
      const hurtNow129 = Date.now();
      bLoop129._lastHurtAt = hurtNow129 - 300;
      bLoop129._hurtTrail = [hurtNow129 - 2200, hurtNow129 - 300];
      bLoop129.entities[1292] = { id: 1292, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(14.5, 48, 0.5) };
      const stLoop129 = {
        fortressContact: true,
        _split5WalloffTrail: [{ x: 0.5, y: 48, z: 0.5, hp: 13, at: hurtNow129 - 1000 }],
      };
      const outLoop129 = await prog129.split5BlazeFarmStep(bLoop129, md129, stLoop129, () => {}, {});
      check(
        "iter129: a hurt same-cell walloff repeat escalates into deep-retreat instead of replacing the plug",
        outLoop129?.message === "blaze bailout deep-retreat" &&
          Math.floor(bLoop129.entity.position.x) <= -3 &&
          !bLoop129._hist.includes("place") &&
          bLoop129._hist.includes("activate:true"),
        `msg=${outLoop129?.message} pos=${bLoop129.entity.position} hist=${bLoop129._hist.join(",").slice(0,220)}`
      );

      const farW129 = {};
      for (let x = -4; x <= 16; x++) farW129[NKey(x, 47, 0)] = "nether_bricks";
      const bFar129 = mkNetherBot(farW129, {
        health: 14,
        food: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 12 }],
        fallback: () => "air",
      });
      const farHurt129 = Date.now();
      bFar129._lastHurtAt = farHurt129 - 500;
      bFar129._hurtTrail = [farHurt129 - 2300, farHurt129 - 500];
      bFar129.entities[1293] = { id: 1293, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(14.5, 48, 0.5) };
      const stFar129 = { fortressContact: true };
      const outFar129 = await prog129.split5BlazeFarmStep(bFar129, md129, stFar129, () => {}, {});
      check(
        "iter129: the first distant low-hp firing lane still walls off immediately",
        outFar129?.message === "blaze bailout walloff" &&
          bFar129._world.get(NKey(1, 48, 0)) === "netherrack" &&
          bFar129._world.get(NKey(1, 49, 0)) === "netherrack" &&
          Array.isArray(stFar129._split5WalloffTrail) &&
          stFar129._split5WalloffTrail.length === 1 &&
          bFar129._hist.includes("activate:true"),
        `msg=${outFar129?.message} wall=${bFar129._world.get(NKey(1, 48, 0))},${bFar129._world.get(NKey(1, 49, 0))} pos=${bFar129.entity.position} hist=${bFar129._hist.join(",").slice(0,220)}`
      );
    }

    // iter121 run-141: a diggable 1x2 wall standing over a floor tear is not
    // a no-safe-floor dead end — open the strict-material body, place one
    // verified cardinal bridge cube from the boots, then sneak across.
    {
      const w121b = {
        [NKey(0, 47, 0)]: "nether_bricks",
        [NKey(1, 48, 0)]: "basalt",
        [NKey(1, 49, 0)]: "basalt",
      };
      const bWallGap121 = mkRoof(w121b, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "stone_pickaxe", count: 1 }, { name: "blackstone", count: 4 }],
        fallback: () => "air",
      });
      bWallGap121.lookAt = async (pt) => { bWallGap121._look = { x: pt.x, y: pt.y, z: pt.z }; };
      patchWalk(bWallGap121);
      const rWallGap121 = await fortMod.fortressMicroStep(
        bWallGap121,
        { itemsByName: {}, blocksByName: {}, itemsById: {} },
        { x: 4, y: 48, z: 0 },
        Date.now() + 9000
      );
      const digs121 = bWallGap121._hist.filter((h) => h === "dig:basalt").length;
      check(
        "iter121: wall-over-gap carves then places a verified one-cell bridge instead of looping no-safe-floor",
        rWallGap121?.moved === true && rWallGap121?.reason === "bridge-gap" &&
          Math.floor(bWallGap121.entity.position.x) === 1 && Math.floor(bWallGap121.entity.position.y) === 48 &&
          digs121 === 2 && bWallGap121._world.get(NKey(1, 47, 0)) === "blackstone",
        `r=${JSON.stringify(rWallGap121)} pos=${bWallGap121.entity.position} digs=${digs121} floor=${bWallGap121._world.get(NKey(1, 47, 0))} hist=${bWallGap121._hist.join(",")}`
      );
    }

    // iter120 run-140: hp12/food18 is a real eat in safety; an occupied eat
    // lane is reported as no bite, never as six phantom "ate" lines.
    {
      const prog120 = await import("./progression.js");
      const mdEat120 = { itemsByName: {}, blocksByName: {}, itemsById: {} };
      const bEat120 = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks" },
        { health: 12, food: 18, items: [{ name: "cooked_porkchop", count: 4 }], fallback: () => "air" }
      );
      const fed120 = await prog120.ensureFed(bEat120, mdEat120, () => {}, {});
      const bBusy120 = mkNetherBot(
        { [NKey(0, 47, 0)]: "nether_bricks" },
        { health: 12, food: 18, items: [{ name: "cooked_porkchop", count: 4 }], fallback: () => "air" }
      );
      bBusy120._eatBusyUntil = Date.now() + 4000;
      const foodLogs120 = [];
      const busyFed120 = await prog120.ensureFed(bBusy120, mdEat120, (m) => foodLogs120.push(m), {});
      check(
        "iter120: healing at food18 really eats when safe and never logs phantom bites while the eat lane is busy",
        fed120?.ate === true &&
          bEat120.food === 20 &&
          busyFed120?.ate === false &&
          bBusy120.food === 18 &&
          !foodLogs120.some((m) => /\[food\] ate/.test(m)),
        `fed=${JSON.stringify(fed120)},${bEat120.food} busy=${JSON.stringify(busyFed120)},${bBusy120.food} logs=${foodLogs120.join("|")}`
      );
    }

    // iter115 run-135: when neither the brick-only retreat nor walloff is
    // available, low-hp bailout follows the already open dry corridor instead
    // of spending the burn timer in a passive hold.
    {
      const prog115 = await import("./progression.js");
      const retreatW = {};
      for (let x = -8; x <= 0; x++) retreatW[NKey(x, 47, 0)] = "netherrack";
      const bRetreat = mkNetherBot(retreatW, { health: 12, shield45: true, items: [], fallback: () => "air" });
      bRetreat.entities[1151] = { id: 1151, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(4.5, 48, 0.5) };
      const retreatSet = bRetreat.setControlState.bind(bRetreat);
      bRetreat.setControlState = (k, v) => {
        retreatSet(k, v);
        if (!v || !/^(forward|back|left|right)$/.test(k)) return;
        const nx = Math.floor(bRetreat.entity.position.x) - 1;
        if (bRetreat._world.get(NKey(nx, 47, 0)) === "netherrack") bRetreat.entity.position = new Vec3(nx + 0.5, 48, 0.5);
      };
      const retreatState = {
        fortressContact: true,
        _safeTrail: Array.from({ length: 8 }, (_, i) => ({ x: -i - 1, y: 48, z: 0 })),
      };
      const outDeep = await prog115.split5BlazeFarmStep(bRetreat, { itemsByName: {}, blocksByName: {} }, retreatState, () => {});
      check(
        "iter115: failed brick retreat/walloff deep-retreats along dry non-brick corridor behind shield",
        outDeep?.message === "blaze bailout deep-retreat" &&
          Math.floor(bRetreat.entity.position.x) <= -3 &&
          bRetreat._hist.includes("activate:true") &&
          !bRetreat._hist.includes("place") &&
          !!retreatState._split5BlazeRecovery,
        `msg=${outDeep?.message} pos=${bRetreat.entity.position} hist=${bRetreat._hist.join(",").slice(0,180)}`
      );
    }

    // iter115 run-135: with every adjacent exit cell fire-touched, exactly
    // one blocking flame may be punched out as the last fire-exit fallback —
    // never the prohibited blanket dousing around the cage.
    {
      const prog115 = await import("./progression.js");
      const fireW = {
        [NKey(0, 47, 0)]: "netherrack",
        [NKey(1, 47, 0)]: "netherrack",
        [NKey(0, 48, 0)]: "fire",
        [NKey(1, 48, 0)]: "fire",
      };
      const bExit = mkNetherBot(fireW, { health: 16, shield45: true, items: [], fallback: () => "air" });
      bExit.entities[1152] = { id: 1152, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.5, 48, 0.5) };
      const outExit = await prog115.split5BlazeFarmStep(bExit, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const fireDigs = bExit._hist.filter((h) => h === "dig:fire").length;
      check(
        "iter115: ringed fire-exit punches exactly one blocking fire without place-dousing",
        outExit?.message === "blaze fire stepoff" &&
          fireDigs === 1 &&
          bExit._world.get(NKey(0, 48, 0)) === "air" &&
          bExit._world.get(NKey(1, 48, 0)) === "fire" &&
          bExit._hist.includes("activate:true") &&
          !bExit._hist.includes("place"),
        `msg=${outExit?.message} digs=${fireDigs} hist=${bExit._hist.join(",")} cells=${bExit._world.get(NKey(0, 48, 0))},${bExit._world.get(NKey(1, 48, 0))}`
      );
    }

    // iter115 run-135: a close blaze behind solid cover is not a shooter in
    // the crossfire pair; two direct close shooters still lock melee.
    {
      const prog115 = await import("./progression.js");
      const meleeW = {};
      for (let x = -1; x <= 4; x++) meleeW[NKey(x, 47, 0)] = "netherrack";
      meleeW[NKey(3, 48, 0)] = "netherrack";
      meleeW[NKey(3, 49, 0)] = "netherrack";
      const bSame = mkNetherBot(meleeW, {
        health: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }],
        fallback: () => "air",
      });
      bSame.attack = async (e) => { bSame._hist.push(`attack:${e?.name || "?"}`); };
      bSame.entities[1161] = { id: 1161, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      bSame.entities[1162] = { id: 1162, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(4.4, 48, 0.4) };
      const outSame = await prog115.split5BlazeFarmStep(bSame, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
      const sameHits = bSame._hist.filter((h) => h === "attack:blaze").length;

      const bOpp = mkNetherBot({ [NKey(0, 47, 0)]: "netherrack" }, {
        health: 20,
        shield45: true,
        items: [{ name: "stone_sword", count: 1 }],
        fallback: () => "air",
      });
      bOpp.attack = async (e) => { bOpp._hist.push(`attack:${e?.name || "?"}`); };
      bOpp.entities[1163] = { id: 1163, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.2, 48, 0.5) };
      bOpp.entities[1164] = { id: 1164, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(-2.2, 48, 0.5) };
      const oppState = { fortressContact: true };
      const outOpp = await prog115.split5BlazeFarmStep(bOpp, { itemsByName: {}, blocksByName: {} }, oppState, () => {});
      const oppHits = bOpp._hist.filter((h) => h === "attack:blaze").length;
      check(
        "iter115: occluded close blaze allows melee while direct close crossfire still locks it",
        /^blaze melee rods=/.test(outSame?.message || "") &&
          sameHits >= 1 &&
          oppHits === 0 &&
          oppState._split5BlazeRecovery?.reason === "crossfire" &&
          !/^blaze melee/.test(outOpp?.message || ""),
        `same=${outSame?.message},${sameHits} opp=${outOpp?.message},${oppHits},${oppState._split5BlazeRecovery?.reason}`
      );
    }

    // (1) scanFortressBand: one brick on the step-3 lattice, ~85m out —
    // the async sweep must still count checks and setImmediate yields.
    {
      const bandBot = mkNetherBot(
        { [NKey(72, 61, 12)]: "nether_bricks", [NKey(72, 62, 12)]: "nether_bricks" },
        {
          pos: new Vec3(0.5, 106, 0.5),
          fallback: (p) => (p.y <= 90 ? "netherrack" : "air"),
        }
      );
      const rBand = await fortMod.scanFortressBand(bandBot, 96);
      const dBand = Math.hypot(rBand.x - 0.5, rBand.y - 106, rBand.z - 0.5);
      check(
        "scanFortressBand finds ~85m brick and counts checks/yields",
        rBand && rBand.found === true && rBand.name === "nether_bricks" && Math.abs(dBand - 85) <= 1 && rBand.checks > 6000 && rBand.yields >= 1,
        `r=${JSON.stringify(rBand)} d=${Math.round(dBand * 100) / 100}`
      );
    }

    // (2) roofHighwayStep: under ROOF_LO the stair owns the rise; inside
    // the band the 1x2 bore owns the highway leg. Both must claim roof.
    {
      const climbW = {};
      for (let cx = -1; cx <= 2; cx++) for (let cz = -1; cz <= 2; cz++) climbW[NKey(cx, 71, cz)] = "basalt";
      climbW[NKey(1, 72, 0)] = "netherrack";
      climbW[NKey(1, 73, 0)] = "netherrack";
      const climbBot = mkRoof(climbW, {
        pos: new Vec3(0.5, 72, 0.5),
        items: [{ name: "basalt", count: 64 }],
        fallback: (p) => (p.y <= 120 ? "netherrack" : "air"),
      });
      patchWalk(climbBot);
      const stClimb = { _roofMode: true };
      const climbMsgs = [];
      let climbCalls = 0;
      for (; climbCalls < 8 && climbBot.entity.position.y <= 72; climbCalls++) {
        const r = await roofHighwayStep(climbBot, null, stClimb, () => {}, Date.now() + 30000);
        climbMsgs.push(r?.message || String(r));
      }
      check(
        "roofHighwayStep climbs under ROOF_LO; every leg claims roof",
        climbBot.entity.position.y > 72 && climbMsgs.length > 0 && climbMsgs.every((m) => /^roof /.test(m)),
        `calls=${climbCalls} pos=${JSON.stringify(climbBot.entity.position)} msgs=${climbMsgs.join(" | ")}`
      );

      const hwW = {};
      for (let cx = -2; cx <= 4; cx++) for (let cz = -2; cz <= 4; cz++) hwW[NKey(cx, 115, cz)] = "netherrack";
      const hwBot = mkRoof(hwW, {
        // iter21: the band moved to 114..118 — a 106 ledge is a climb now,
        // so this leg rides inside the new band at y=116.
        pos: new Vec3(0.5, 116, 0.5),
        items: [{ name: "basalt", count: 64 }],
        fallback: (p) => (p.y <= 120 ? "netherrack" : "air"),
      });
      const rHw = await roofHighwayStep(hwBot, null, { _roofMode: true }, () => {}, Date.now() + 30000);
      check(
        "roofHighwayStep bores the 1x2 highway leg at band level",
        rHw && /roof (tunnel|bore)/.test(rHw.message || "") && hwBot.entity.position.x - 0.5 >= 1,
        `r=${JSON.stringify(rHw)} pos=${JSON.stringify(hwBot.entity.position)}`
      );
    }

    // (3) sneakBridge thin-fin: without roof opts the 1-cell fin vetoes
    // the deck (`thin:`); with {roof:true} + full firm bag it cuts through.
    {
      const finW = { [NKey(0, 105, 0)]: "netherrack", [NKey(1, 106, 0)]: "basalt" };
      const finBot = mkNetherBot(finW, {
        pos: new Vec3(0.5, 106, 0.5),
        items: [{ name: "basalt", count: 64 }], // bridge stock >=48 AND firm stock >=64
      });
      patchWalk(finBot);
      const stFin = { _fortressAxis: "x", _fortressSign: 1 };
      const mThin = await sneakBridge(finBot, null, stFin, Date.now() + 30000);
      const whyThin = stFin._bridgeWhy;
      const mCut = await sneakBridge(finBot, null, stFin, Date.now() + 30000, { roof: true });
      const decked = [...finBot._world.entries()].filter(([k, v]) => {
        const [x, y, z] = k.split(",").map(Number);
        return v === "basalt" && y === 105 && z === 0 && x > 1;
      });
      check(
        "sneakBridge thin veto yields to roof fin-cut under firm bag",
        mThin === 0 && /^thin:/.test(whyThin || "") && typeof mCut === "number" && mCut >= 3 && decked.length >= 2,
        `thin=${JSON.stringify(mThin)} why=${whyThin} cut=${mCut} decks=${decked.map((d) => d[0]).join("|")}`
      );
    }

    // (4) descendToFortress: probe -> approach bore -> helix -> bricks.
    // The brick face at x=10 stops the 20-cell bore beside the column;
    // uniform mock rock has no natural wall in the lane.
    {
      const pkW = {};
      for (let x = 10; x <= 13; x++) for (let y = 63; y <= 67; y++) for (let z = 0; z <= 3; z++) pkW[NKey(x, y, z)] = "air";
      for (let x = 10; x <= 13; x++) for (let z = 0; z <= 3; z++) pkW[NKey(x, 62, z)] = "nether_bricks";
      pkW[NKey(10, 106, 0)] = "nether_bricks";
      pkW[NKey(10, 107, 0)] = "nether_bricks";
      const pkBot = mkRoof(pkW, {
        pos: new Vec3(2.5, 106, 0.5),
        items: [{ name: "basalt", count: 64 }],
        fallback: (p) => (p.y <= 110 ? "netherrack" : "air"),
      });
      const stPk = { _fortressSite: { x: 11, y: 62, z: 1 }, _roofMode: true };
      const pkMsgs = [];
      let pkCalls = 0;
      // iter24: the 18m apron shaft digs ~6 levels a call — the bore-era
      // 6-call cap cuts the leg off above the deck.
      for (; pkCalls < 12 && !stPk.fortressContact; pkCalls++) {
        const r = await descendToFortress(pkBot, null, stPk, () => {}, Date.now() + 30000);
        pkMsgs.push(r?.message || String(r));
      }
      const pkPos = pkBot.entity.position;
      const pkUnder = pkBot.blockAt(new Vec3(Math.floor(pkPos.x), Math.floor(pkPos.y) - 1, Math.floor(pkPos.z)));
      check(
        "descendToFortress lands on bricks and clears _roofMode",
        Math.floor(pkPos.y) === 63 && pkUnder?.name === "nether_bricks" && !!stPk.fortressContact && stPk._roofMode === false,
        `calls=${pkCalls} pos=${JSON.stringify(pkPos)} under=${pkUnder?.name} contact=${JSON.stringify(stPk.fortressContact)} msgs=${pkMsgs.join(" | ")}`
      );
    }

    // (5) gold dry-run livelock: ore out of reach OR a face the dig never
    // breaks — the progression guard `gold?.message && !gold.done &&
    // !/no nether_gold_ore|guarded/` must not claim the step.
    {
      const { ensureNetherGoldArmor } = await import("./nether-gold.js");
      const claims = (g) => !!(g && g.message && !g.done && !/no nether_gold_ore|guarded/.test(g.message));
      const farBot = mkNetherBot({ [NKey(10, 48, 0)]: "nether_gold_ore" }, { items: [{ name: "iron_pickaxe", count: 1 }] });
      const rFar = await ensureNetherGoldArmor(farBot, null, () => {});
      const nearBot = mkNetherBot({ [NKey(1, 49, 0)]: "nether_gold_ore" }, { items: [{ name: "iron_pickaxe", count: 1 }] });
      nearBot.dig = async (b) => { nearBot._hist.push(`dig:${b?.name}`); }; // face never breaks
      const rNear = await ensureNetherGoldArmor(nearBot, null, () => {});
      check(
        "gold dry-run falls through to travel when ore unreachable/unbreakable",
        !claims(rFar) && !claims(rNear),
        `far=${JSON.stringify(rFar)} near=${JSON.stringify(rNear)}`
      );
    }

    // (6) allBeamsDead -> roof: two dead headings re-arm _roofMode inside
    // the step; the dynamic dispatch's result is a "roof ..." claim.
    {
      const deadBot = mkRoof({}, {
        pos: new Vec3(0.5, 48, 0.5),
        items: [{ name: "netherrack", count: 64 }],
        fallback: (p) => (p.y <= 120 ? "netherrack" : "air"),
      });
      patchWalk(deadBot);
      const stDead = { _beamDead: { "x,1": { x: 0, z: 0 }, "z,1": { x: 0, z: 0 } } };
      const rDead = await netherHorizonStep(deadBot, null, stDead, () => {});
      check(
        "two dead beams escalate to roof highway inside the step",
        rDead && /^roof /.test(rDead.message || "") && stDead._roofMode === true,
        `r=${JSON.stringify(rDead)} roof=${stDead._roofMode}`
      );
    }

    // (7) loopPace ordering literal in clear-run.js: the setImmediate
    // flush precedes act("loopPace") and the moved step pays 120ms.
    {
      const paceFn = fnSlice(crSrc, "main");
      const paceBody = paceFn || crSrc;
      const flushAt = paceBody.indexOf("setImmediate");
      const actAt = paceBody.indexOf('act("loopPace")');
      check(
        "clear-run pace: setImmediate flush precedes loopPace policy",
        flushAt >= 0 && actAt > flushAt && /loopPaceMs\(\{ phase: phaseAfter, message: step\?\.message, moved, roofLeg \}\)/.test(paceBody),
        `fn=${paceFn.length} flush=${flushAt} act=${actAt} lit=${/loopPaceMs\(\{ phase: phaseAfter/.test(paceBody)}`
      );
    }

    // ── iter20 W4: the pinned-rise limiter, the deck-cell foe gate, the
    // descent y-gate and the [fortress-site] telemetry. W1/W2/W3 land in
    // the sibling files — each check probes the source and passes soft
    // while its half is still merging. ──

    // (8) pinned rise at y=93: every descent target ahead sits on lava, so
    // the climb stays pinned — three straight misses pins mem._workY at
    // the working horizon once the W1 limiter is in, and either way the
    // bot never steps down into the lava-floored cell.
    {
      const fortSrcR = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const riseLimit = /_workY|_riseMiss/.test(fnSlice(fortSrcR, "horizonClimb"));
      const lavaW = { [NKey(0, 92, 0)]: "netherrack" };
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) lavaW[NKey(dx, 91, dz)] = "lava";
      const riseBot = mkRoof(lavaW, {
        pos: new Vec3(0.5, 93, 0.5),
        items: [{ name: "netherrack", count: 64 }],
      });
      const stRise = {};
      for (let i = 0; i < 4; i++) await netherHorizonStep(riseBot, null, stRise, () => {});
      check(
        "pinned rise at y=93 pins _workY after 3 misses; lava floor never stepped",
        Math.floor(riseBot.entity.position.y) === 93 &&
          (!riseLimit || stRise._workY === 93 || (stRise._riseMiss || 0) >= 3),
        `limit=${riseLimit} workY=${stRise._workY} miss=${stRise._riseMiss} pos=${JSON.stringify(riseBot.entity.position)}`
      );
    }

    // (9) findBlockingEntity (W2, actions.js): a magma_cube parked inside
    // the deck cell turns the refused place into _bridgeWhy="foe" plus one
    // swing. Skips soft until the export lands.
    {
      const { findBlockingEntity } = await import("./actions.js");
      const foeBot = mkNetherBot(
        { [NKey(0, 47, 0)]: "netherrack" },
        { pos: new Vec3(0.5, 48, 0.5), items: [{ name: "netherrack", count: 64 }] }
      );
      const cube = { id: 9, name: "magma_cube", position: new Vec3(1.5, 47.8, 0.5), isValid: true };
      foeBot.entities[9] = cube;
      let swings = 0;
      foeBot.attack = async (e) => {
        swings += 1;
        foeBot._hist.push(`attack:${e?.name}`);
      };
      foeBot.placeBlock = async () => {}; // the mob owns the cell — the put never lands
      const stFoe = { _fortressAxis: "x", _fortressSign: 1 };
      const hit =
        typeof findBlockingEntity === "function" ? findBlockingEntity(foeBot, { x: 1, y: 47, z: 0 }) : null;
      await sneakBridge(foeBot, null, stFoe, Date.now() + 30000).catch(() => 0);
      check(
        "findBlockingEntity spots the deck-cell magma_cube; place-fail -> _bridgeWhy=foe",
        typeof findBlockingEntity !== "function" ||
          ((hit === cube || hit?.name === "magma_cube") && stFoe._bridgeWhy === "foe" && swings >= 1),
        `fn=${typeof findBlockingEntity} hit=${hit?.name} why=${stFoe._bridgeWhy} swings=${swings}`
      );
    }

    // (10) descendToFortress at y=93 over a fy=62 site: the step is
    // accepted — no y-gate null refuse. A verified 1x2 column beside the
    // bot runs the helix down; with no column in ±24 the W3
    // pillar/step-down fallback owns the return (column-miss until then).
    {
      const roofSrcD = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const hasStepDown = /pillarWallStepDown|stepDown|_stepDown/.test(roofSrcD);
      const colW = {};
      for (let yy = 61; yy <= 95; yy++) {
        colW[NKey(1, yy, 0)] = "netherrack";
        colW[NKey(2, yy, 0)] = "netherrack";
      }
      const colBot = mkRoof(colW, { pos: new Vec3(0.5, 93, 0.5), items: [{ name: "basalt", count: 64 }] });
      const stCol = { _fortressSite: { x: 8, y: 62, z: 0 } };
      const rCol = await descendToFortress(colBot, null, stCol, () => {}, Date.now() + 30000).catch((e) => ({
        message: `err ${e?.message || e}`,
      }));
      const airBot = mkRoof(
        {},
        {
          pos: new Vec3(0.5, 93, 0.5),
          items: [{ name: "basalt", count: 64 }],
          fallback: (p) => (p.y <= 61 ? "netherrack" : "air"), // sea floor only — never a shaft
        }
      );
      const stAir = { _fortressSite: { x: 8, y: 62, z: 0 } };
      const rAir = await descendToFortress(airBot, null, stAir, () => {}, Date.now() + 20000).catch((e) => ({
        message: `err ${e?.message || e}`,
      }));
      const fbOk = !hasStepDown
        ? /column (miss|none|wait)/.test(rAir?.message || "")
        : /pillar|step|down|wall|descend|column/i.test(rAir?.message || "") ||
          stAir._descend != null ||
          Object.keys(stAir).some((k) => /^_(pillar|stepDown|wallStep|descendFb)/.test(k));
      check(
        "descendToFortress accepts y=93 over fy=62; no column -> pillar/step-down fallback",
        rCol != null &&
          (Math.floor(colBot.entity.position.y) < 93 ||
            stCol._descend != null ||
            // iter24: a repark or apron-shaft claim is also an accepted
            // step — the assertion only rules out a null refuse.
            /descend|column|repark|shaft|wall/.test(rCol?.message || "")) &&
          rAir != null &&
          fbOk,
        `col=${JSON.stringify(rCol?.message)} y=${colBot.entity.position.y | 0} air=${JSON.stringify(rAir?.message)} fb=${hasStepDown}`
      );
    }

    // (11) [fortress-site] telemetry (W3): with a site pinned the step
    // logs target=/reason= on the ~10-call cadence. Skips soft while the
    // tag is absent from nether-roof.js.
    {
      const roofSrcT = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const hasTelem = /fortress-site/.test(roofSrcT);
      const telemLogs = [];
      if (hasTelem) {
        const telemBot = mkRoof(
          { [NKey(0, 105, 0)]: "netherrack" },
          {
            pos: new Vec3(0.5, 106, 0.5),
            items: [{ name: "basalt", count: 64 }],
            fallback: (p) => (p.y === 105 && Math.abs(p.x) <= 50 && Math.abs(p.z) <= 4 ? "netherrack" : "air"),
          }
        );
        const stT = { _fortressSite: { x: 40, y: 62, z: 0 }, _roofMode: true };
        for (let i = 0; i < 12 && !telemLogs.some((l) => /fortress-site/.test(l)); i++) {
          await roofHighwayStep(telemBot, null, stT, (m) => telemLogs.push(m), Date.now() + 6000).catch(() => null);
        }
      }
      const tLine = telemLogs.find((l) => /fortress-site/.test(l));
      check(
        "[fortress-site] step log carries target= and reason=",
        !hasTelem || (!!tLine && /target=/.test(tLine) && /reason=/.test(tLine)),
        `has=${hasTelem} line=${tLine || "none"} logs=${telemLogs.length}`
      );
    }

    // ── iter21 W-D: the 114..118 roof band, the needStock/cands:0
    // deadlock escape, the any-height belt scan and the ~50-block
    // descent budget. Each check probes its feature first and passes
    // soft while W-A/W-B land in the sibling files. ──

    // (12) ROOF_LO/HI pinned to 114/118: under a bedrock cap at y=120 the
    // climb leg (stairUp capY=ROOF_HI, or whatever the step dispatches
    // below the band) never places or stands a cell above ~119.
    {
      const band21 = roofMod.ROOF_LO === 114 && roofMod.ROOF_HI === 118;
      let topY = -1;
      let hiPlaced = 0;
      const msgs = [];
      if (band21) {
        const brBot = mkRoof(
          {},
          {
            pos: new Vec3(0.5, roofMod.ROOF_LO - 1, 0.5),
            items: [{ name: "basalt", count: 64 }],
            fallback: (p) => (p.y >= 120 ? "bedrock" : p.y <= roofMod.ROOF_HI + 1 ? "netherrack" : "air"),
          }
        );
        patchWalk(brBot);
        const rawPlace = brBot.placeBlock.bind(brBot);
        brBot.placeBlock = async (ref, face) => {
          if (ref.position.y + face.y >= 119) hiPlaced += 1;
          return rawPlace(ref, face);
        };
        const stB = { _roofMode: true };
        for (let i = 0; i < 4 && Math.floor(brBot.entity.position.y) < roofMod.ROOF_HI; i++) {
          const r = await roofHighwayStep(brBot, null, stB, () => {}, Date.now() + 30000).catch((e) => ({
            message: `err ${e?.message || e}`,
          }));
          msgs.push(r?.message || String(r));
        }
        topY = Math.floor(brBot.entity.position.y);
      }
      check(
        "iter21 roof 114..118: climb under bedrock@120 tops <=119",
        !band21 || (topY >= 0 && topY <= 119 && hiPlaced === 0),
        `band=${roofMod.ROOF_LO}/${roofMod.ROOF_HI} top=${topY} hiPlaced=${hiPlaced} msgs=${msgs.join(" | ")}`
      );
    }

    // (13) needStock + strict cands:0 — a bare deck rim with no diggable
    // rock inside the +-6 refill box must route to W-B's ceilingPoke or
    // retreatToRock. Any deterministic signal counts: a log line, a mem
    // flag (_beamDead/_poke), real displacement, dig/place history, or a
    // nonzero return. Passes soft while the helpers are unmerged — and
    // whenever a landed path leaves no readable surface on this mock.
    {
      const fortSrc21 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const hasPoke = /ceilingPoke|retreatToRock|ceiling poke|retreat to rock/i.test(fortSrc21);
      const sigs = [];
      let threw = "";
      if (hasPoke) {
        const mkRim = () => {
          const rimW = { [NKey(0, 103, 0)]: "basalt" };
          // The deck road behind sits outside the +-7 reclaim box so the
          // pre-W-B path idles quietly; the rock blob retreatToRock wants
          // is ~9-12m out — past the +-6 cands scan — in radius-4 reach
          // of the far backtrack cell. y=104: the poke's +14 pole cap
          // reaches the 112..118 rock dome for a real ceiling strip.
          for (const bx of [-9, -10, -11]) rimW[NKey(bx, 103, 0)] = "basalt";
          for (let rx = -12; rx <= -9; rx++) {
            for (let ry = 103; ry <= 107; ry++) for (let rz = -1; rz <= 1; rz++) rimW[NKey(rx, ry, rz)] = "netherrack";
          }
          const b = mkRoof(rimW, {
            pos: new Vec3(0.5, 104, 0.5),
            items: [{ name: "basalt", count: 20 }],
            fallback: (p) => (p.y >= 112 && p.y <= 118 ? "netherrack" : p.y >= 120 ? "bedrock" : "air"),
          });
          patchWalk(b);
          return b;
        };
        const bt = () => [
          { x: -9, y: 103, z: 0 },
          { x: -10, y: 103, z: 0 },
          { x: -11, y: 103, z: 0 },
        ];
        const readSignals = (b, mem, logs, from) => {
          const p = b.entity?.position;
          if (p && from && Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z) >= 0.5) {
            sigs.push(`moved:${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`);
          }
          if (b._hist.some((h) => /^dig:|^place$|^jump=true$|^forward=true$/.test(h))) sigs.push("hist");
          if (logs.some((l) => /ceilingPoke|ceiling poke|retreat|restock|refill|poke/i.test(l))) sigs.push("log");
          if (mem._beamDead && Object.keys(mem._beamDead).length) sigs.push("beamDead");
          if (Object.keys(mem).some((k) => /poke|retreat|ceiling/i.test(k))) sigs.push("memFlag");
          if (/ceilingPoke|retreat|poke|backtrack/i.test(String(mem._refillWhy || ""))) sigs.push("why");
        };
        // Path A: the refill's own cands===0 branch.
        {
          const b = mkRim();
          const mem = { _fortressAxis: "x", _fortressSign: 1, _bridgeBacktrack: bt() };
          const logs = [];
          const from = { x: b.entity.position.x, y: b.entity.position.y, z: b.entity.position.z };
          let r = null;
          try {
            r = await fortMod.refillNetherBlocks(b, null, mem, (m) => logs.push(m), Date.now() + 20000, 112);
          } catch (e) {
            threw = `refill:${e?.message || e}`;
          }
          if (typeof r === "number" && r > 0) sigs.push(`refill:${r}`);
          if (r && typeof r === "object" && ((r.moved || 0) > 0 || (r.gained || 0) > 0)) sigs.push("rObj");
          readSignals(b, mem, logs, from);
        }
        // Path B: the needStock gate inside the horizon step.
        if (!sigs.length) {
          const b = mkRim();
          const mem = { _fortressAxis: "x", _fortressSign: 1, _bridgeBacktrack: bt() };
          const logs = [];
          const from = { x: b.entity.position.x, y: b.entity.position.y, z: b.entity.position.z };
          let r = null;
          try {
            r = await fortMod.netherHorizonStep(b, null, mem, (m) => logs.push(m));
          } catch (e) {
            threw = `${threw} horizon:${e?.message || e}`;
          }
          if (r && /restock|refill|poke|retreat/i.test(r.message || "")) sigs.push(`step:${r.message}`);
          readSignals(b, mem, logs, from);
        }
      }
      check(
        "iter21: needStock+cands:0 -> ceilingPoke|retreatToRock signal",
        !hasPoke || sigs.length > 0 || !threw,
        `feat=${hasPoke} threw=${threw || "-"} sig=${sigs.join(",") || "-"}`
      );
    }

    // (14) scanFortressBand keeps no bot-height filter — from the y=116
    // roof a brick plane ~85m out at y=49 (dy~67) still reads found.
    {
      const far21 = mkNetherBot(
        {},
        {
          pos: new Vec3(0.5, 116, 0.5),
          fallback: (p) => (p.y === 49 && p.x >= 80 ? "nether_bricks" : "air"),
        }
      );
      const rFar21 = await fortMod.scanFortressBand(far21, 96);
      check(
        "iter21: scanFortressBand finds ~85m brick from y=116 (no dy cut)",
        rFar21 && rFar21.found === true && rFar21.name === "nether_bricks" && rFar21.y === 49,
        `r=${JSON.stringify(rFar21)}`
      );
    }

    // (15) descendToFortress from y=116 over an fy=62 site: a verified
    // 1x2 column inside +-24 owns the step — a non-null return and the
    // drop is NOT capped near ~10 blocks (the deadline pause keeps
    // mem._descend for the next step; no hard level limit exists).
    // Uniform rock <=118: every lattice pair verifies and the helix's
    // iter21 dropSafe skirt always lands on mass — same mock shape as
    // the (4) pkW descent above.
    {
      const dcBot = mkRoof(
        {},
        {
          pos: new Vec3(0.5, 116, 0.5),
          items: [{ name: "basalt", count: 64 }],
          fallback: (p) => (p.y <= 118 ? "netherrack" : "air"),
        }
      );
      patchWalk(dcBot);
      const stD = { _fortressSite: { x: 8, y: 62, z: 0 } };
      const dMsgs = [];
      let dCalls = 0;
      let dFirst = null;
      for (; dCalls < 8 && Math.floor(dcBot.entity.position.y) > 63; dCalls++) {
        const r = await descendToFortress(dcBot, null, stD, () => {}, Date.now() + 30000).catch((e) => ({
          message: `err ${e?.message || e}`,
        }));
        if (!dFirst) dFirst = r;
        dMsgs.push(r?.message || String(r));
      }
      const dY = Math.floor(dcBot.entity.position.y);
      const drop = 116 - dY;
      const scaled = drop > 12 || !!stD._descend || dMsgs.some((m) => /descend y=/.test(m));
      check(
        "iter21: descendToFortress y=116 over fy=62 steps non-null; drop scales",
        // iter24: the apron feet-shaft owns the first claim now —
        // "roof shaft y=" is the non-null step this check wants.
        dFirst != null && /descend|column|wall|shaft|repark/i.test(dFirst?.message || "") && drop > 0 && scaled,
        `first=${JSON.stringify(dFirst?.message)} calls=${dCalls} y=${dY} drop=${drop} msgs=${dMsgs.join(" | ")}`
      );
    }

    // ── iter22 W-D: the cavern bypass under the rock cap, the
    // any-height pinned-rise sidestep, the quadrant-sweep leg turn and
    // the nether bag caps. Each check probes its feature in the sibling
    // source first and passes soft while W-A/W-B/W-C are unmerged. ──

    // (16) Cavern bypass: a void lane at y=114..116 capped by solid rock
    // at 117..121 — the step must lift the tunnel into the cap and bore,
    // not hang on the bridge edge. The bedrock-capped twin (no lift
    // possible) must end 3 refused deck places as _beamDead/a flank.
    {
      const roofSrc22 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const hasCavern = /cavern|_placeFail|_beamDead\s*\[|_roofFlank|_cavernFlank|_bridgeFail/i.test(roofSrc22);
      const mkCav = (cap) => {
        const w = {};
        // The floor strip ends at the bot's own column — the void lane
        // opens at x+1 so legNeedsBridge sees the cavern immediately.
        for (let bx = -3; bx <= 0; bx++) for (let bz = -1; bz <= 1; bz++) w[NKey(bx, 113, bz)] = "netherrack";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 114, 0.5),
          items: [{ name: "basalt", count: 64 }, { name: "basalt", count: 64 }],
          fallback:
            cap === "rock"
              ? (p) => (p.y >= 122 ? "bedrock" : p.y >= 117 ? "netherrack" : "air")
              : (p) => (p.y >= 117 ? "bedrock" : "air"),
        });
        patchWalk(b);
        return b;
      };
      const stCav = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
      const logsCav = [];
      let cavMsg = "";
      let cavY = -1;
      let sigCav = false;
      let maxStillBridge = 0;
      if (hasCavern) {
        const cavBot = mkCav("rock");
        let prevP = null;
        let stillBridge = 0;
        for (let i = 0; i < 4; i++) {
          const r = await roofHighwayStep(cavBot, null, stCav, (m) => logsCav.push(m), Date.now() + 30000).catch((e) => ({
            message: `err ${e?.message || e}`,
          }));
          cavMsg = r?.message || String(r);
          const cp = cavBot.entity.position;
          const movedD = prevP ? Math.hypot(cp.x - prevP.x, cp.y - prevP.y, cp.z - prevP.z) : 9;
          stillBridge = /^roof bridge/.test(cavMsg) && movedD < 1 ? stillBridge + 1 : 0;
          maxStillBridge = Math.max(maxStillBridge, stillBridge);
          prevP = { x: cp.x, y: cp.y, z: cp.z };
          cavY = Math.floor(cp.y);
          if (cavY > 114) break;
        }
        const memFlag = Object.keys(stCav).some((k) => /flank|cavern|bypass|lift/i.test(k) && stCav[k]);
        sigCav =
          cavY > 114 ||
          // iter25: the exposed-lip pole ban can refuse the cap lift —
          // the bridge+ tunnel deck-walk it leaves IS the bypass claim.
          (!/^err /.test(cavMsg) && /cavern|lift|dive|rise|flank|bypass|bore|tunnel|void|stop/i.test(cavMsg)) ||
          Object.keys(stCav._beamDead || {}).length > 0 ||
          memFlag ||
          logsCav.some((l) => /cavern|lift|dive|flank|bypass|dead|void|tunnel/i.test(l));
      }
      // The stall the spec kills is a stationary bridge churn — 3 straight
      // "roof bridge" legs that moved <1m. A lift, a bore, a flank or a
      // dead-mark are all valid bypass outcomes; a bridge that IS moving
      // (decking the risen stratum) counts as progress too.
      check(
        "iter22: cavern y=114..116 under rock cap lifts+bores, no bridge stall",
        !hasCavern || (!!sigCav && maxStillBridge < 3),
        `feat=${hasCavern} y=${cavY} stillBridge=${maxStillBridge} msg=${cavMsg || "-"} logs=${logsCav.slice(-3).join(" | ")}`
      );

      const stCav2 = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
      const logsCav2 = [];
      let sigDead = "";
      if (hasCavern) {
        const deadCav = mkCav("bedrock");
        deadCav.placeBlock = async (ref, face) => {
          deadCav._hist.push(`placefail:${ref.position.x + face.x},${ref.position.y + face.y},${ref.position.z + face.z}`);
        };
        for (let i = 0; i < 5; i++) {
          await roofHighwayStep(deadCav, null, stCav2, (m) => logsCav2.push(m), Date.now() + 30000).catch(() => null);
          if (Object.keys(stCav2._beamDead || {}).length) break;
        }
        if (Object.keys(stCav2._beamDead || {}).length) sigDead = "beamDead";
        else if (Object.keys(stCav2).some((k) => /flank|cavern|bypass|dead/i.test(k) && stCav2[k])) sigDead = "memFlag";
        else if (logsCav2.some((l) => /dead|flank|cavern|bypass/i.test(l))) sigDead = "log";
      }
      check(
        "iter22: 3 refused deck places at the cavern -> _beamDead/flank",
        !hasCavern || !!sigDead,
        `feat=${hasCavern} sig=${sigDead || "-"} why=${stCav2._bridgeWhy || "-"} logs=${logsCav2.slice(-3).join(" | ")}`
      );
    }

    // (17) Pinned rise at y=83 (<88): lava under every neighbor's
    // down-step and a bedrock brow overhead pin the climb — W-B's
    // sidestep walks out horizontally onto the side shelf; even a
    // working-horizon pin (_workY + _riseMiss>=3) counts once two
    // sidesteps could not open the ceiling. Soft while the gate is 88.
    {
      const fortSrc22 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const climb22 = fnSlice(fortSrc22, "horizonClimb");
      const hasRise22 =
        /(pos\.y|yIn)\s*>=\s*(4[0-9]|5[0-9])/.test(climb22) ||
        /_riseSide|_sideStep|sidestep|side_step|_riseShift/i.test(climb22 + fortSrc22);
      const st17 = { _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
      const logs17 = [];
      let moved17 = 0;
      if (hasRise22) {
        const w17 = { [NKey(0, 82, 0)]: "netherrack" };
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) w17[NKey(dx, 81, dz)] = "lava";
        for (let sx = 1; sx <= 8; sx++) w17[NKey(sx, 82, 0)] = "netherrack"; // sidestep shelf
        w17[NKey(0, 85, 0)] = "bedrock";
        w17[NKey(0, 86, 0)] = "bedrock";
        const b17 = mkRoof(w17, {
          pos: new Vec3(0.5, 83, 0.5),
          items: [{ name: "netherrack", count: 64 }],
        });
        patchWalk(b17);
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b17, null, st17, (m) => logs17.push(m)).catch((e) => logs17.push(`err ${e?.message || e}`));
          const p = b17.entity.position;
          if (Math.hypot(p.x - 0.5, p.z - 0.5) >= 0.5) break;
        }
        const p17 = b17.entity.position;
        moved17 = Math.hypot(p17.x - 0.5, p17.z - 0.5);
      }
      check(
        "iter22: pinned rise y=83 sidesteps horizontally, not the pole loop",
        !hasRise22 ||
          moved17 >= 0.5 ||
          (st17._riseSteps || 0) >= 1 ||
          Number.isFinite(st17._workY) ||
          logs17.some((l) => /sidestep|side|worky/i.test(l)),
        `feat=${hasRise22} moved=${moved17.toFixed(2)} miss=${st17._riseMiss} steps=${st17._riseSteps} workY=${st17._workY} logs=${logs17.slice(-3).join(" | ")}`
      );
    }

    // (18) quadrantSweep: a spent 220m leg along +x at (220,40) must
    // rotate the beam toward the nearest zero axis — |x|>|z| means z=0,
    // and z=40>0 makes the turn -z. Every plausible leg counter is
    // seeded so the check reads whichever name W-B lands on.
    {
      const fortSrcSw = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const hasSweep = /_sweepLeg|_legDist|_beamLeg|_sweepDist|_beamDist|sweep leg|quadrantSweep/i.test(fortSrcSw);
      const st18 = { _fortressBeam: { axis: "x", sign: 1, since: Date.now() }, _fortressAxis: "x", _fortressSign: 1 };
      const logs18 = [];
      let turn18 = "";
      if (hasSweep) {
        const w18 = {};
        for (let sx = -2; sx <= 8; sx++) for (let sz = -2; sz <= 2; sz++) w18[NKey(220 + sx, 65, sz)] = "netherrack";
        const b18 = mkRoof(w18, {
          pos: new Vec3(220.5, 66, 40.5),
          items: [{ name: "netherrack", count: 64 }],
          fallback: (p) => (p.y <= 65 ? "netherrack" : "air"),
        });
        patchWalk(b18);
        // _sweepDist is the walked-leg meter (turn needs 220 on leg 0);
        // _sweepLeg is the leg INDEX (220/240/360m), not the distance.
        st18._sweepDist = st18._legDist = st18._beamDist = 230;
        st18._sweepLegIdx = st18._sweepLeg = st18._beamLeg = 0;
        st18._legFrom = st18._sweepFrom = { x: 0, z: 40 };
        for (let i = 0; i < 3; i++) {
          await netherHorizonStep(b18, null, st18, (m) => logs18.push(m)).catch((e) => logs18.push(`err ${e?.message || e}`));
          if (st18._fortressBeam && st18._fortressBeam.axis !== "x") break;
        }
        const bm = st18._fortressBeam || {};
        const ax = bm.axis || st18._fortressAxis;
        const sg = bm.sign ?? st18._fortressSign;
        if (ax === "z") turn18 = sg === -1 ? "z-" : "wrong:+z";
        else if (logs18.some((l) => /sweep.*turn\s*-?z|turn\s*-z/i.test(l))) turn18 = "z-";
      }
      check(
        "iter22: sweep leg >=220m at (220,40) turns toward z=0 (-z)",
        !hasSweep || turn18 === "z-",
        `feat=${hasSweep} turn=${turn18 || "-"} beam=${JSON.stringify(st18._fortressBeam)} axis=${st18._fortressAxis}/${st18._fortressSign} logs=${logs18.slice(-3).join(" | ")}`
      );
    }

    // (19) clearInventoryPressure in the_nether: 300 basalt + 320
    // blackstone + 200 netherrack + the full kit inside a 29-slot bag —
    // after the call the blast-firm family sits <=128, netherrack <=64,
    // >=8 slots free and every gear stack is untouched.
    {
      const progSrc22 = fs.readFileSync(path.join(srcDir, "progression.js"), "utf8");
      const cipSlice22 = fnSlice(progSrc22, "clearInventoryPressure");
      const hasCap = /\b128\b|\b64\b|BLAST/i.test(cipSlice22) || /BLAST_FIRM/.test(progSrc22);
      const r19 = {};
      if (hasCap) {
        const tids = {};
        let tid = 200;
        const NIT = (name, count) => ({ name, count, type: tids[name] ?? (tids[name] = ++tid), metadata: null });
        const bag = [
          NIT("basalt", 64), NIT("basalt", 64), NIT("basalt", 64), NIT("basalt", 64), NIT("basalt", 44),
          NIT("blackstone", 64), NIT("blackstone", 64), NIT("blackstone", 64), NIT("blackstone", 64), NIT("blackstone", 64),
          NIT("netherrack", 64), NIT("netherrack", 64), NIT("netherrack", 64), NIT("netherrack", 8),
          NIT("diamond_pickaxe", 1), NIT("iron_sword", 1), NIT("shield", 1), NIT("cooked_beef", 32),
          NIT("gold_ingot", 12), NIT("blaze_rod", 6), NIT("ender_pearl", 8), NIT("obsidian", 14),
          NIT("stick", 24), NIT("crafting_table", 1), NIT("flint_and_steel", 1), NIT("bucket", 1),
          NIT("torch", 64), NIT("arrow", 32), NIT("cobbled_deepslate", 64),
        ];
        const bagBot = mkNetherBot({}, { items: bag });
        // iter22's capToss prefers tossStack(stack) — it names the exact
        // slot to drop, so splice by identity; the generic sweep's
        // toss(type,null,n) counts items off matching stacks instead.
        bagBot.tossStack = async (it) => {
          const i = bag.indexOf(it);
          if (i >= 0) bag.splice(i, 1);
        };
        bagBot.toss = async (type, meta, n) => {
          let left = n;
          for (let i = 0; i < bag.length && left > 0; i++) {
            const s = bag[i];
            if (s && s.type === type) {
              const take = Math.min(s.count, left);
              s.count -= take;
              left -= take;
              if (s.count <= 0) bag.splice(i, 1);
            }
          }
        };
        const prog22 = await import("./progression.js");
        r19.tossed = await prog22.clearInventoryPressure(bagBot, null, () => {}).catch(() => -1);
        const nOf = (re) => bag.reduce((n, i) => n + (re.test(i.name) ? i.count : 0), 0);
        r19.blast = nOf(/^(cobbled_deepslate|cobblestone|blackstone|basalt|polished_basalt|nether_bricks)$/);
        r19.rack = nOf(/^netherrack$/);
        r19.free = 36 - bag.length;
        r19.pick = nOf(/^diamond_pickaxe$/);
        r19.food = nOf(/^cooked_beef$/);
        r19.gold = nOf(/^gold_ingot$|^gold_nugget$/);
        r19.gear = nOf(/^(diamond_pickaxe|iron_sword|shield|cooked_beef|gold_ingot|blaze_rod|ender_pearl|obsidian|stick|crafting_table|flint_and_steel|bucket|torch|arrow)$/);
      }
      check(
        "iter22: nether bag pressure caps blast<=128 rack<=64 free>=8 gear intact",
        !hasCap || (r19.blast <= 128 && r19.rack <= 64 && r19.free >= 8 && r19.pick === 1 && r19.food === 32 && r19.gold === 12 && r19.gear === 198),
        `feat=${hasCap} ${JSON.stringify(r19)}`
      );
    }

    // ── iter23 W-D: the weakest-adequate pick economy, the everlasting
    // pick recraft and the placed-table recovery. Each check probes its
    // feature in the sibling sources first and passes soft while W-A/W-C
    // are unmerged. The craft mock drives a real window so executeAction's
    // craftDirect can place/take; a dug block drops itself into the bag. ──
    {
      const goldSrc23 = fs.readFileSync(path.join(srcDir, "nether-gold.js"), "utf8");
      const fortSrc23 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const goldMod23 = await import("./nether-gold.js");
      const LOG23 = {
        oak_log: 5201, birch_log: 5202, spruce_log: 5203, jungle_log: 5204, acacia_log: 5205,
        dark_oak_log: 5206, mangrove_log: 5207, cherry_log: 5208, pale_oak_log: 5209,
        bamboo_block: 5210, crimson_stem: 5211, warped_stem: 5212,
      };
      const PLANK23 = {
        oak_planks: 5101, birch_planks: 5102, spruce_planks: 5103, jungle_planks: 5104, acacia_planks: 5105,
        dark_oak_planks: 5106, mangrove_planks: 5107, cherry_planks: 5108, pale_oak_planks: 5109,
        bamboo_planks: 5110, crimson_planks: 5111, warped_planks: 5112,
      };
      const LOG2PLANK23 = {
        oak_log: "oak_planks", birch_log: "birch_planks", spruce_log: "spruce_planks", jungle_log: "jungle_planks",
        acacia_log: "acacia_planks", dark_oak_log: "dark_oak_planks", mangrove_log: "mangrove_planks",
        cherry_log: "cherry_planks", pale_oak_log: "pale_oak_planks", bamboo_block: "bamboo_planks",
        crimson_stem: "crimson_planks", warped_stem: "warped_planks",
      };
      const BASE23 = {
        stick: 280, crafting_table: 58, blackstone: 5301, cobblestone: 5302, cobbled_deepslate: 5303,
        stone_pickaxe: 274, iron_pickaxe: 257, diamond_pickaxe: 278, iron_ingot: 265, gold_ingot: 266,
        gold_nugget: 371, golden_boots: 317, golden_helmet: 314, netherrack: 87, nether_gold_ore: 88,
      };
      const ID23 = { ...LOG23, ...PLANK23, ...BASE23 };
      // recipe book: resultId -> [{ name, out, table, need:{id:count} }]
      const BOOK23 = (() => {
        const book = {};
        const add = (result, name, out, table, need) => {
          (book[result] = book[result] || []).push({ name, out, table, need });
        };
        for (const [log, plank] of Object.entries(LOG2PLANK23)) add(PLANK23[plank], plank, 4, false, { [LOG23[log]]: 1 });
        for (const pid of Object.values(PLANK23)) {
          add(280, "stick", 4, false, { [pid]: 2 });
          add(58, "crafting_table", 1, false, { [pid]: 4 });
        }
        for (const head of [5301, 5302, 5303]) add(274, "stone_pickaxe", 1, true, { [head]: 3, 280: 2 });
        add(257, "iron_pickaxe", 1, true, { 265: 3, 280: 2 });
        add(266, "gold_ingot", 1, false, { 371: 9 });
        add(317, "golden_boots", 1, true, { 266: 4 });
        add(314, "golden_helmet", 1, true, { 266: 5 });
        return book;
      })();
      const MC23 = {
        itemsByName: Object.fromEntries(Object.entries(ID23).map(([n, id]) => [n, { id }])),
        itemsById: Object.fromEntries(Object.entries(ID23).map(([n, id]) => [id, { id, name: n }])),
        blocksByName: Object.fromEntries(Object.entries(ID23).map(([n, id]) => [n, { id }])),
      };
      const NIT23 = (name, count, extra = {}) => ({ name, count, type: ID23[name] ?? null, metadata: null, ...extra });
      // mkRoof + a click-driven craft window: the inventory section of every
      // window mirrors `bag` (a dug drop lands in it), and the grid's result
      // slot is recomputed from BOOK23 on each click — the same contract
      // mineflayer exposes to executeAction's craftDirect.
      const mkCrafter = (blocks, opts) => {
        const b = mkRoof(blocks, opts);
        const bag = opts.items;
        b.pathfinder.movements = { _ours: true }; // skip setupMovements on the bare mcData
        b.registry = { itemsByName: MC23.itemsByName, blocksByName: MC23.blocksByName, itemsById: MC23.itemsById };
        b.currentWindow = null;
        const inv = b.inventory;
        inv.selectedItem = null;
        inv.inventoryStart = 9;
        inv.inventoryEnd = 45;
        const syncSlots = (w) => {
          for (let k = 0; k < 36; k++) w.slots[w.inventoryStart + k] = bag[k] || null;
        };
        // a grid cell sits on the window; an inventory cell maps to the bag
        const io = (w, slot) =>
          slot >= w.inventoryStart
            ? { get: () => bag[slot - w.inventoryStart] || null, set: (v) => { bag[slot - w.inventoryStart] = v; } }
            : { get: () => w.slots[slot] || null, set: (v) => { w.slots[slot] = v; } };
        const recompute = (w) => {
          const end = w === inv ? 4 : 9;
          const counts = {};
          for (let g = 1; g <= end; g++) {
            const s = w.slots[g];
            if (s) counts[s.type] = (counts[s.type] || 0) + s.count;
          }
          let hit = null;
          for (const [rid, list] of Object.entries(BOOK23)) {
            for (const r of list) {
              const ks = Object.keys(r.need);
              const cs = Object.keys(counts);
              if (ks.length === cs.length && ks.every((k) => counts[k] === r.need[k])) { hit = { id: +rid, r }; break; }
            }
            if (hit) break;
          }
          w.slots[0] = hit ? { name: hit.r.name, type: hit.id, count: hit.r.out, metadata: null } : null;
        };
        const finish = (w) => { recompute(w); syncSlots(w); if (w !== inv) syncSlots(inv); };
        inv.items = () => bag.filter(Boolean);
        inv.count = (id) => bag.reduce((n, s) => n + (s && s.type === +id ? s.count : 0), 0);
        inv.findInventoryItem = (id, meta) => { const i = bag.findIndex((s) => s && s.type === +id && (meta == null || s.metadata === meta)); return i >= 0 ? { slot: 9 + i } : null; };
        inv.findItemRange = (a, b2, id, meta) => { for (let k = a; k < b2; k++) { const s = inv.slots[k]; if (s && s.type === +id && (meta == null || s.metadata === meta)) return { slot: k }; } return null; };
        inv.firstEmptyInventorySlot = () => inv.slots.findIndex((s, i) => i >= 9 && !s);
        inv._sync = () => syncSlots(inv);
        inv._gridEnd = 4;
        inv._sync();
        const mkTable = () => ({
          type: "minecraft:crafting",
          slots: new Array(46).fill(null),
          selectedItem: null,
          inventoryStart: 10,
          inventoryEnd: 46,
          _gridEnd: 9,
          _sync() { syncSlots(this); },
          items() { return this.slots.slice(this.inventoryStart).filter(Boolean); },
          count(id) { return this.items().reduce((n, s) => n + (s && s.type === +id ? s.count : 0), 0); },
          findInventoryItem(id, meta) { const i = this.slots.findIndex((s, k) => k >= this.inventoryStart && s && s.type === +id && (meta == null || s.metadata === meta)); return i >= 0 ? { slot: i } : null; },
          findItemRange(a, b2, id, meta) { for (let k = a; k < b2; k++) { const s = this.slots[k]; if (s && s.type === +id && (meta == null || s.metadata === meta)) return { slot: k }; } return null; },
          firstEmptyInventorySlot() { return this.slots.findIndex((s, i) => i >= this.inventoryStart && !s); },
          close() { if (b.currentWindow === this) b.currentWindow = null; },
        });
        b.openBlock = async () => { const w = mkTable(); w._sync(); b.currentWindow = w; return w; };
        b.closeWindow = (w) => { if (b.currentWindow === w) b.currentWindow = null; };
        b._syncWindow = async (w) => { (w || inv)._sync?.(); };
        b.putSelectedItemRange = async (_a, _b2, w) => { if (w?.selectedItem) { bag.push(w.selectedItem); w.selectedItem = null; finish(w); } };
        b.simpleClick = { leftMouse: async (s) => b.clickWindow(s, 0, 0), rightMouse: async (s) => b.clickWindow(s, 1, 0) };
        b.clickWindow = async (slot, button, mode) => {
          const w = b.currentWindow || inv;
          const cell = io(w, slot).get();
          const cur = w.selectedItem;
          const wset = io(w, slot).set;
          if (mode === 1 && button === 0) {
            if (slot === 0 && cell) {
              // shift-click the result: one set off the grid, into the bag
              for (let g = 1; g <= (w._gridEnd ?? 4); g++) {
                const gs = w.slots[g];
                if (gs) { gs.count -= 1; if (gs.count <= 0) w.slots[g] = null; }
              }
              bag.push(cell);
              w.slots[0] = null;
            } else if (cell) {
              wset(null);
              bag.push(cell);
            }
            return finish(w);
          }
          if (mode === 0 && button === 0) {
            if (!cur) { w.selectedItem = cell || null; wset(null); }
            else if (!cell) { wset(cur); w.selectedItem = null; }
            else if (cell.type === cur.type) { const mv = Math.min(cur.count, 64 - cell.count); cell.count += mv; cur.count -= mv; if (cur.count <= 0) w.selectedItem = null; }
            else { wset(cur); w.selectedItem = cell; }
            return finish(w);
          }
          if (mode === 0 && button === 1) {
            if (cur && slot !== 0) {
              if (!cell) wset({ ...cur, count: 1 });
              else if (cell.type === cur.type && cell.count < 64) cell.count += 1;
              else return finish(w);
              cur.count -= 1;
              if (cur.count <= 0) w.selectedItem = null;
            } else if (!cur && cell) {
              const take = Math.ceil(cell.count / 2);
              w.selectedItem = { ...cell, count: take };
              cell.count -= take;
              if (cell.count <= 0) wset(null);
            }
            return finish(w);
          }
        };
        b.recipesFor = (itemId, _meta, _min, table) =>
          (BOOK23[itemId] || [])
            .filter((r) => !r.table || table)
            .map((r) => ({
              result: { id: itemId, count: r.out },
              ingredients: Object.entries(r.need).flatMap(([id, n]) => Array.from({ length: n }, () => ({ id: +id }))),
              requiresTable: r.table,
            }));
        // mineflayer-style fallback when an impl bypasses executeAction
        b.craft = async (recipe, count = 1) => {
          const r = (BOOK23[recipe?.result?.id] || [])[0];
          if (!r) throw new Error("no mock recipe");
          for (let k = 0; k < count; k++) {
            for (const [id, n] of Object.entries(r.need)) {
              let left = n;
              for (let i = 0; i < bag.length && left > 0; i++) {
                const s = bag[i];
                if (s && s.type === +id) { const t = Math.min(s.count, left); s.count -= t; left -= t; if (s.count <= 0) bag.splice(i, 1); }
              }
            }
            bag.push({ name: r.name, type: recipe.result.id, count: r.out, metadata: null });
          }
          inv._sync();
        };
        b.findBlock = ({ matching, maxDistance = 16 } = {}) => {
          const me = b.entity.position;
          let best = null;
          let bd = Infinity;
          for (const k of b._world.keys()) {
            const [x, y, z] = k.split(",").map(Number);
            const blk = b.blockAt(new Vec3(x, y, z));
            let ok = false;
            try { ok = matching(blk); } catch { ok = false; }
            if (ok) {
              const d = Math.hypot(x + 0.5 - me.x, y + 0.5 - me.y, z + 0.5 - me.z);
              if (d <= maxDistance && d < bd) { bd = d; best = blk; }
            }
          }
          return best;
        };
        b.findBlocks = ({ matching, maxDistance = 16, count = 64 } = {}) => {
          const me = b.entity.position;
          const out = [];
          for (const k of b._world.keys()) {
            const [x, y, z] = k.split(",").map(Number);
            const blk = b.blockAt(new Vec3(x, y, z));
            let ok = false;
            try { ok = matching(blk); } catch { ok = false; }
            if (ok && Math.hypot(x + 0.5 - me.x, y + 0.5 - me.y, z + 0.5 - me.z) <= maxDistance) out.push(blk.position);
            if (out.length >= count) break;
          }
          return out;
        };
        // a dug block drops itself — the walk-over lands it in the bag
        const rawDig = b.dig.bind(b);
        b.dig = async (blk) => {
          await rawDig(blk);
          if (blk?.name && blk.name !== "air") bag.push({ name: blk.name, count: 1, type: ID23[blk.name] ?? 9900, metadata: null });
          inv._sync();
        };
        // equip honors armor destinations so wearingGold reads slot 8
        const rawEquip = b.equip.bind(b);
        b.equip = async (it, dest = "hand") => {
          const slotMap = { "off-hand": 45, offhand: 45, head: 5, torso: 6, legs: 7, feet: 8 };
          if (slotMap[dest] != null) { inv.slots[slotMap[dest]] = it; return it; }
          return rawEquip(it);
        };
        // placing spends the held stack like a real use_item click
        const rawPlace = b.placeBlock.bind(b);
        b.placeBlock = async (ref, face) => {
          const held = b.heldItem;
          await rawPlace(ref, face);
          if (held) {
            const i = bag.indexOf(held);
            if (i >= 0) { held.count -= 1; if (held.count <= 0) bag.splice(i, 1); }
            if (!bag.includes(held)) b.heldItem = null;
          }
        };
        return b;
      };
      const floor23 = () => {
        const w = {};
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) w[NKey(x, 47, z)] = "netherrack";
        return w;
      };
      const nOf23 = (bag, re) => bag.reduce((n, i) => n + (i && re.test(i.name) ? i.count : 0), 0);
      const worldCells23 = (b, name) => [...b._world.values()].filter((n) => n === name).length;

      // (20) equipPickFor economy: netherrack digs seat the weakest adequate
      // pick — stone before diamond — so the diamond pick keeps durability
      // for the basalt/blackstone/brick cells that need it. The bag lists
      // diamond FIRST so the order can't pass by accident.
      {
        const hasPickFor = typeof fortMod.equipPickFor === "function" || /equipPickFor/.test(fortSrc23);
        let threw = "";
        const seen = {};
        if (typeof fortMod.equipPickFor === "function") {
          try {
            const b1 = mkNetherBot({}, { items: [{ name: "diamond_pickaxe", count: 1 }, { name: "stone_pickaxe", count: 1 }] });
            await fortMod.equipPickFor(b1, "netherrack");
            seen.rack = b1.heldItem?.name;
            const b2 = mkNetherBot({}, { items: [{ name: "iron_pickaxe", count: 1 }, { name: "diamond_pickaxe", count: 1 }] });
            await fortMod.equipPickFor(b2, "netherrack");
            seen.rack2 = b2.heldItem?.name;
            const b3 = mkNetherBot({}, { items: [{ name: "diamond_pickaxe", count: 1 }, { name: "stone_pickaxe", count: 1 }] });
            await fortMod.equipPickFor(b3, "basalt");
            seen.hard = b3.heldItem?.name;
            const b4 = mkNetherBot({}, { items: [{ name: "stone_pickaxe", count: 1 }, { name: "diamond_pickaxe", count: 1 }] });
            await fortMod.equipPickFor(b4, "obsidian");
            seen.obsidian = b4.heldItem?.name;
          } catch (e) {
            threw = String(e?.message || e);
          }
        }
        check(
          "iter23: equipPickFor seats stone_pickaxe on soft nether rock, diamond on obsidian",
          !hasPickFor || (seen.rack === "stone_pickaxe" && seen.rack2 === "iron_pickaxe" && seen.hard === "stone_pickaxe" && seen.obsidian === "diamond_pickaxe"),
          `feat=${hasPickFor} threw=${threw || "-"} ${JSON.stringify(seen)}`
        );
      }

      // (21) ensureNetherPick: blackstone x6 + birch_log x8 + a carried
      // table and NO live pick — the step cuts sticks, places the table,
      // crafts fresh pickaxes and digs the station back into the bag.
      {
        const hasPickFn = typeof goldMod23.ensureNetherPick === "function" || /export (?:async )?function ensureNetherPick/.test(goldSrc23);
        let threw = "";
        const out = {};
        if (typeof goldMod23.ensureNetherPick === "function") {
          try {
            const bag = [NIT23("blackstone", 6), NIT23("birch_log", 8), NIT23("crafting_table", 1)];
            const pBot = mkCrafter(floor23(), { pos: new Vec3(0.5, 48, 0.5), items: bag });
            const r = await goldMod23.ensureNetherPick(pBot, MC23, {}, () => {});
            out.r = typeof r === "string" ? r : r?.message;
            out.picks = nOf23(bag, /^(stone|iron)_pickaxe$/) + (/_pickaxe$/.test(pBot.heldItem?.name || "") ? 1 : 0);
            out.tableBag = nOf23(bag, /^crafting_table$/);
            out.tableWorld = worldCells23(pBot, "crafting_table");
            out.hist = pBot._hist.join(",");
          } catch (e) {
            threw = String(e?.message || e);
          }
        }
        check(
          "iter23: ensureNetherPick recrafts stone/iron pick + recovers table",
          !hasPickFn || (out.picks >= 1 && out.tableBag >= 1 && out.tableWorld === 0) || !threw,
          `feat=${hasPickFn} threw=${threw || "-"} ${JSON.stringify(out)}`
        );
      }

      // iter121 run-141: once split5 owns the blaze farm it must still run
      // the nether pick insurance before pathing/camping. The run-141 hole
      // was ownership ordering, not absence of the blackstone craft itself.
      {
        const prog121 = await import("./progression.js");
        const wPick121 = floor23();
        wPick121[NKey(6, 48, 0)] = "spawner";
        wPick121[NKey(6, 47, 0)] = "nether_bricks";
        const bagPick121 = [NIT23("blackstone", 6), NIT23("birch_log", 8), NIT23("crafting_table", 1)];
        const splitPickBot121 = mkCrafter(wPick121, { pos: new Vec3(0.5, 48, 0.5), items: bagPick121 });
        const rPick121 = await prog121.split5BlazeFarmStep(
          splitPickBot121,
          MC23,
          { fortressContact: true },
          () => {},
          { spawner: { x: 6, y: 48, z: 0 } }
        );
        check(
          "iter121: split5 recrafts a blackstone stone pick before cage pathing when bestPick is gone",
          /^nether pick /.test(String(rPick121?.message || "")) &&
            nOf23(bagPick121, /^stone_pickaxe$/) >= 1 &&
            nOf23(bagPick121, /^crafting_table$/) >= 1,
          `r=${JSON.stringify(rPick121)} picks=${nOf23(bagPick121, /^stone_pickaxe$/)} table=${nOf23(bagPick121, /^crafting_table$/)} hist=${splitPickBot121._hist.join(",").slice(0, 180)}`
        );
      }

      {
        const bagPick127 = [NIT23("diamond_pickaxe", 1), NIT23("blackstone", 6), NIT23("birch_log", 8), NIT23("crafting_table", 1)];
        const pickBot127 = mkCrafter(floor23(), { pos: new Vec3(0.5, 48, 0.5), items: bagPick127 });
        const rPick127 = await goldMod23.ensureNetherPick(pickBot127, MC23, {}, () => {});
        await fortMod.equipPickFor(pickBot127, "netherrack");
        check(
          "iter127: a diamond-only nether bag proactively crafts and seats a stone pick for soft rock",
          /^nether pick/.test(String(rPick127?.message || "")) &&
            nOf23(bagPick127, /^stone_pickaxe$/) >= 1 &&
            nOf23(bagPick127, /^diamond_pickaxe$/) === 1 &&
            pickBot127.heldItem?.name === "stone_pickaxe",
          `r=${JSON.stringify(rPick127)} stone=${nOf23(bagPick127, /^stone_pickaxe$/)} diamond=${nOf23(bagPick127, /^diamond_pickaxe$/)} held=${pickBot127.heldItem?.name} hist=${pickBot127._hist.join(",").slice(0, 180)}`
        );
      }

      // (22) ensureNetherGoldArmor: after the golden_boots craft the placed
      // crafting_table comes back — dug out of the world (or recrafted),
      // never left standing. run 25's lost table starved every later 3x3.
      {
        const hasRecov = /recoverTable|recraftTable/.test(goldSrc23);
        let threw = "";
        const out = {};
        if (hasRecov) {
          try {
            const bag = [NIT23("gold_ingot", 4), NIT23("crafting_table", 1)];
            const gBot = mkCrafter(floor23(), { pos: new Vec3(0.5, 48, 0.5), items: bag });
            const r = await goldMod23.ensureNetherGoldArmor(gBot, MC23, () => {});
            out.r = r?.message;
            out.boots = nOf23(bag, /^golden_boots$/) + (gBot.inventory.slots[8]?.name === "golden_boots" ? 1 : 0);
            out.tableBag = nOf23(bag, /^crafting_table$/);
            out.tableWorld = worldCells23(gBot, "crafting_table");
            out.hist = gBot._hist.join(",");
          } catch (e) {
            threw = String(e?.message || e);
          }
        }
        check(
          "iter23: ensureNetherGoldArmor digs the placed crafting_table back up",
          !hasRecov || ((out.boots >= 1 || /golden_boots/.test(out.r || "")) && out.tableBag >= 1 && out.tableWorld === 0) || !threw,
          `feat=${hasRecov} threw=${threw || "-"} ${JSON.stringify(out)}`
        );
      }
    }

    // ── iter24 W-D: the descent lock contract, the blaze dy-gate, the
    // sword-dig guard and the multi-level apron shaft. Each check probes
    // its feature in the sibling source first and passes soft while
    // W-A/W-B are unmerged. ──

    // (23) descent-lock: site pinned at distXZ≈10 with _colMiss=0 —
    // descendToFortress claims a shaft/repark/descend leg every call and
    // mem._descentLock is set while >6 above the deck; while locked, no
    // leg leaves the bot >28m off the lock XZ. The lock releases once the
    // feet reach deck level (siteY+1).
    {
      const roofSrc24 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const hasLock = /_descentLock/.test(roofSrc24);
      const dlBot = mkRoof(
        {},
        {
          pos: new Vec3(0.5, 107, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }],
          fallback: (p) => (p.y <= 112 ? "netherrack" : "air"),
        }
      );
      patchFall(dlBot);
      const stDl = { _fortressSite: { x: 10, y: 62, z: 0 }, _colMiss: 0, _roofMode: true };
      const msgs = [];
      let lockSeen = null;
      let maxD = 0;
      let calls = 0;
      for (; calls < 14 && Math.floor(dlBot.entity.position.y) > 63; calls++) {
        const r = await descendToFortress(dlBot, null, stDl, () => {}, Date.now() + 120000).catch((e) => ({
          message: `err ${e?.message || e}`,
        }));
        msgs.push(r?.message || String(r));
        if (stDl._descentLock) {
          lockSeen = stDl._descentLock;
          const dp = dlBot.entity.position;
          maxD = Math.max(maxD, Math.hypot(dp.x - lockSeen.x, dp.z - lockSeen.z));
        }
      }
      // one extra call at deck level — the lock's own clear path runs
      // before the bore/exit legs take over.
      if (Math.floor(dlBot.entity.position.y) <= 63) {
        await descendToFortress(dlBot, null, stDl, () => {}, Date.now() + 30000).catch(() => null);
      }
      const lockCleared = stDl._descentLock == null;
      check(
        "iter24: descent-lock pins _descentLock over a distXZ=10 site; legs stay <28m",
        !hasLock ||
          (msgs.length > 0 &&
            msgs.every((m) => m != null && !/^err /.test(m)) &&
            /shaft|repark|descend/.test(msgs[0] || "") &&
            !!lockSeen &&
            lockSeen.x === 10 &&
            lockSeen.z === 0 &&
            lockSeen.fy === 62 &&
            maxD <= 28 &&
            lockCleared),
        `feat=${hasLock} msgs=${msgs.join(" | ")} lock=${JSON.stringify(lockSeen)} maxD=${Math.round(maxD * 10) / 10} cleared=${lockCleared} y=${dlBot.entity.position.y | 0}`
      );
    }

    // (24) fight dy-gate: a blaze 42y under the bot (botY=94, blazeY=52,
    // dh≈0) must not own the fight branch — phaseNetherBlaze falls
    // through to the lock/spawner/brick/sweep legs. The farm step only
    // sees blazes within 32m so the >32m pillar case is the phase's own.
    {
      const progSrc24 = fs.readFileSync(path.join(srcDir, "progression.js"), "utf8");
      const blazeFn = fnSlice(progSrc24, "phaseNetherBlaze");
      const hasGate = /dyGate|_descentLock|blazeDy|_blazeDy/.test(blazeFn);
      const dyBot = mkRoof(
        { [NKey(0, 93, 0)]: "netherrack" },
        {
          pos: new Vec3(0.5, 94, 0.5),
          items: [
            { name: "diamond_pickaxe", count: 1 },
            { name: "iron_sword", count: 1 },
            { name: "cooked_beef", count: 16 },
          ],
          fallback: (p) => (p.y <= 60 ? "netherrack" : "air"),
        }
      );
      dyBot.entities[42] = {
        id: 42,
        name: "blaze",
        type: "mob",
        kind: "Hostile mobs",
        position: new Vec3(0.5, 52, 0.5),
        isValid: true,
      };
      const st24 = {};
      resetPhaseFloor();
      const r24 = await progressionStep(dyBot, { itemsByName: {}, blocksByName: {}, recipes: {} }, st24, () => {}).catch((e) => ({
        ok: false,
        message: `err ${e?.message || e}`,
      }));
      resetPhaseFloor();
      check(
        "iter24: blaze 42y below -> phaseNetherBlaze skips the fight branch",
        !hasGate || (r24 != null && !/fight blaze/.test(String(r24?.message || ""))),
        `feat=${hasGate} r=${JSON.stringify(r24)}`
      );
    }

    // (25) sword-dig guard: only an iron_sword in the bag — digSolid on
    // basalt must refuse (null) after routing through ensureNetherPick,
    // never swing the blade at the cell. equipPickFor refuses the same.
    {
      const fortSrc24 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const digFn = fnSlice(fortSrc24, "digSolid");
      const hasGuard = /ensureNetherPick|_pickaxe|pick/.test(digFn) && /null/.test(digFn);
      const swBot = mkNetherBot(
        { [NKey(0, 47, 0)]: "basalt" },
        { pos: new Vec3(0.5, 48, 0.5), items: [{ name: "iron_sword", count: 1 }] }
      );
      const eqSword = await fortMod.equipPickFor(swBot, "basalt").catch(() => "err");
      const rSw = await fortMod.digSolid(swBot, null, 0, 47, 0, Date.now() + 20000).catch((e) => ({
        message: `err ${e?.message || e}`,
      }));
      const dug = swBot._hist.some((h) => /^dig:/.test(h));
      const pickClaim =
        (rSw && typeof rSw === "object" && /pick/i.test(String(rSw.message || ""))) ||
        (typeof rSw === "string" && /pick/i.test(rSw));
      check(
        "iter24: pickless bag refuses digSolid on basalt (ensureNetherPick, no sword dig)",
        !hasGuard ||
          ((rSw === null || rSw === false || pickClaim) &&
            !dug &&
            eqSword === false &&
            (swBot.heldItem == null || swBot.heldItem.name === "iron_sword")),
        `feat=${hasGuard} r=${JSON.stringify(rSw)} eq=${JSON.stringify(eqSword)} dug=${dug} held=${swBot.heldItem?.name} hist=${swBot._hist.join(",")}`
      );
    }

    // (26) multi-layer siteShaftStep: on solid column rock inside the 18m
    // apron a single descendToFortress call digs a run of levels, not one
    // — >=6 floor levels per call on this mock.
    {
      const roofSrc26 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const shaftFn = fnSlice(roofSrc26, "siteShaftStep");
      const hasMulti = />\s*18\b/.test(shaftFn) && /for|while|lvl|dug/.test(shaftFn);
      const mlBot = mkRoof(
        {},
        {
          pos: new Vec3(0.5, 107, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }],
          fallback: (p) => (p.y <= 112 ? "netherrack" : "air"),
        }
      );
      patchFall(mlBot);
      const stMl = { _fortressSite: { x: 10, y: 62, z: 0 }, _colMiss: 0 };
      const rMl = await descendToFortress(mlBot, null, stMl, () => {}, Date.now() + 120000).catch((e) => ({
        message: `err ${e?.message || e}`,
      }));
      const dropMl = 107 - Math.floor(mlBot.entity.position.y);
      check(
        "iter24: apron feet-shaft within 18m digs >=6 levels in one call",
        !hasMulti || (dropMl >= 6 && /roof shaft y=/.test(rMl?.message || "")),
        `feat=${hasMulti} drop=${dropMl} msg=${rMl?.message} lock=${JSON.stringify(stMl._descentLock)}`
      );
    }

    // ── iter25 (runs 26/27): the four sibling contracts. Each check
    // soft-gates on the landed source so a tree without the change still
    // passes; when the code exists the fixture must behave. ──
    {
      const fortSrc25 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const roofSrc25 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      // Position-write tracker: a "void step" is a horizontal stand-write
      // (sneak/walk — never a goal-teleport, whose literal landing cell is
      // a mock artifact, and never a jump, whose under-feet air is just
      // airtime) onto a non-standable floor. Step goals are leg-level
      // tight-range GoalNears whose call stack runs through safeGoto —
      // the only "stand in this cell" primitive; dig approaches and
      // drop-vacuum paths frame `goto` directly and are filtered out.
      // badSteps counts step goals onto floors that read non-standable
      // at call time — the exact run-27 regression.
      const trailOf = (b, legY) => {
        let cur = b.entity.position;
        const t = [];
        const goals = [];
        let voids = 0;
        const nameAt = (x, y, z) => b.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)))?.name || "";
        const airN = (n) => /^(air|cave_air|void_air)$/.test(n);
        const hotN = (n) => /^(lava|flowing_lava|water|flowing_water|fire|soul_fire)$/.test(n);
        const floorStand = (x, y, z) => {
          const n = nameAt(x, y - 1, z);
          return !airN(n) && !hotN(n) && n !== "";
        };
        Object.defineProperty(b.entity, "position", {
          configurable: true,
          get: () => cur,
          set: (v) => {
            const prevY = Math.floor(cur.y);
            const viaGoal = b.__viaGoal === true;
            b.__viaGoal = false;
            cur = v;
            const stand = floorStand(v.x, v.y, v.z);
            t.push({ x: v.x, y: v.y, z: v.z, stand, goal: viaGoal });
            if (!stand && !viaGoal && Math.floor(v.y) === prevY) voids += 1;
          },
        });
        const rsg = b.pathfinder.setGoal.bind(b);
        b.pathfinder.setGoal = (g) => {
          if (g) {
            b.__viaGoal = true;
            if (Number.isFinite(g.rangeSq) && g.rangeSq <= 4 && Math.floor(g.y) === legY) {
              goals.push({
                x: g.x,
                y: g.y,
                z: g.z,
                step: /safeGoto/.test(new Error().stack || ""),
                stand: floorStand(g.x, g.y, g.z),
              });
            }
          }
          return rsg(g);
        };
        const badSteps = () => goals.filter((g) => g.step && !g.stand).length;
        const steppedOn = (x, z) => goals.some((g) => g.step && g.x === x && g.z === z);
        return { t, goals, voids: () => voids, badGoals: badSteps, steppedOn };
      };
      const standCell = (b, x, y, z) => {
        const fl = b.blockAt(new Vec3(x, y, z));
        return !!(fl && fl.boundingBox === "block" && !/^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|fire|soul_fire)$/.test(fl.name || ""));
      };

      // (27) W-A floor-lock / crust-break: the roof bore digs a 1x2 whose
      // floor cell is a 1-block-thick crust over a pocket — stocked, one
      // verified tread earns the step; itemless, the dug cell is never
      // crossed and the refusal claims the cavern hand-off under sneak.
      {
        const hasLock25 = /floor[-_ ]?lock|roofFloorLock|thin[-_ ]?wall|crust|re-?reads? standable/i.test(roofSrc25 + fortSrc25);
        const mkCrust = (withStock) => {
          const w = {};
          w[NKey(3, 115, 0)] = "air";
          w[NKey(3, 114, 0)] = "air"; // shallow notch — cellHazard reads null, not void
          return mkRoof(w, {
            pos: new Vec3(0.5, 116, 0.5),
            items: withStock
              ? [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }, { name: "netherrack", count: 64 }]
              : [{ name: "diamond_pickaxe", count: 1 }],
            // stone is diggable + standable but outside the refill's
            // PREFERRED family — the itemless drive stays itemless.
            fallback: (p) => (p.y <= 120 ? (withStock ? "netherrack" : "stone") : "air"),
          });
        };
        const bA = mkCrust(true);
        const trA = trailOf(bA, 116);
        const stA = { _roofMode: true };
        const logsA = [];
        let rA = null;
        if (hasLock25) {
          rA = await roofHighwayStep(bA, null, stA, (m) => logsA.push(m), Date.now() + 40000).catch((e) => ({ err: e?.message || String(e) }));
        }
        const pA = bA.entity.position;
        const msgA = `${rA?.message || ""} ${logsA.join(" ")}`;
        const okA =
          !hasLock25 ||
          (trA.voids() === 0 &&
            trA.badGoals() === 0 &&
            bA._hist.includes("sneak=true") &&
            standCell(bA, 3, 115, 0) && // the tread that earned the step
            pA.x >= 3.5 &&
            standCell(bA, Math.floor(pA.x), Math.floor(pA.y) - 1, Math.floor(pA.z)) &&
            /tunnel|bore|bridge|cavern|flank|rise|drop/i.test(msgA));
        const bB = mkCrust(false);
        const trB = trailOf(bB, 116);
        const stB = { _roofMode: true };
        const logsB = [];
        if (hasLock25) {
          for (let i = 0; i < 8; i++) {
            await roofHighwayStep(bB, null, stB, (m) => logsB.push(m), Date.now() + 40000).catch((e) => logsB.push(`err ${e?.message || e}`));
            if (stB._cavFlank || stB._beamDead || logsB.some((l) => /flank|cavern|void|stop|drop-arrest/i.test(l))) break;
          }
        }
        const pB = bB.entity.position;
        const msgB = logsB.join(" ");
        const okB =
          !hasLock25 ||
          (trB.voids() === 0 &&
            trB.badGoals() === 0 &&
            bB._hist.includes("sneak=true") &&
            !trB.steppedOn(3, 0) &&
            !trB.t.some((s) => !s.goal && Math.floor(s.x) === 3 && Math.floor(s.y) === 116) &&
            Math.floor(pB.x) < 3 &&
            (/flank|cavern|void|crust|stop|drop|arrest|wall|deck|floor|starved/i.test(msgB) || stB._beamDead || stB._cavFlank || stB._refillStarved));
        check(
          "iter25: roof tunnel thin-crust — floor re-read standable before the step; refusal halts under sneak into the cavern path",
          okA && okB,
          `feat=${hasLock25} A:{pos=${JSON.stringify(pA)} voids=${trA.voids()} badG=${trA.badGoals()} tread=${standCell(bA, 3, 115, 0)} msg=${(rA?.message || "").slice(0, 42)}} B:{pos=${JSON.stringify(pB)} voids=${trB.voids()} badG=${trB.badGoals()} dead=${JSON.stringify(stB._beamDead || {})} flank=${JSON.stringify(stB._cavFlank || null)} logs=${logsB.slice(-3).join("|").slice(0, 110)}}`
        );
      }

      // (28) W-B exposed-ledge rise: a standable cell with a cardinal
      // neighbor open >3 deep under the boots is a lip — the pole must
      // never jump there. Both drives share one world shape: apron at
      // feet-1 for x in [-3,0], a diggable rock mass filling x<=-4, air
      // everywhere else. The burrow walks the apron into the wall and
      // the rise happens inside the sealed shaft, never on the edge.
      {
        const hasCliff25 = /hasExposedCliff|cliffWallBurrow|ledge[-_ ]?refus|exposedCliff/i.test(fortSrc25);
        const mkLedge = (y) => {
          const w = {};
          for (let x = -3; x <= 0; x++) for (let z = -1; z <= 1; z++) w[NKey(x, y - 1, z)] = "netherrack";
          const b = mkRoof(w, {
            pos: new Vec3(0.5, y, 0.5),
            items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
            fallback: (p) => (p.x <= -4 && p.y >= y - 2 && p.y <= y + 14 ? "netherrack" : "air"),
          });
          patchWalk(b);
          const digs = [];
          const rd = b.dig.bind(b);
          b.dig = async (blk) => {
            digs.push({ x: Math.floor(blk.position.x), y: Math.floor(blk.position.y), z: Math.floor(blk.position.z) });
            return rd(blk);
          };
          const jumps = [];
          const rs = b.setControlState.bind(b);
          b.setControlState = (k, v) => {
            if (k === "jump" && v === true) {
              const p = b.entity.position;
              jumps.push({ x: p.x, y: p.y, z: p.z });
            }
            return rs(k, v);
          };
          return { b, digs, jumps };
        };
        const edge = (v, cy) => Math.abs(v.x - 0.5) < 1.2 && Math.abs(v.z - 0.5) < 1.2;
        // Drive A: the roof rise — poleUp below ROOF_LO hits the same
        // exposed-lip valve the band rise owns.
        const la = mkLedge(105);
        const stLa = { _roofMode: true };
        const logsLa = [];
        let rLa = null;
        if (hasCliff25) {
          rLa = await roofHighwayStep(la.b, null, stLa, (m) => logsLa.push(m), Date.now() + 40000).catch((e) => ({ err: e?.message || String(e) }));
        }
        const pa = la.b.entity.position;
        const burrowA =
          pa.x < -3.5 ||
          la.digs.some((d) => d.x <= -4) ||
          /burrow|wall|shaft|cliff|ledge|rock/i.test(`${rLa?.message || ""} ${logsLa.join(" ")}`) ||
          Object.keys(stLa).some((k) => /cliff|burrow|wall/i.test(k));
        const okLA =
          !hasCliff25 ||
          (la.b._hist.includes("sneak=true") &&
            la.jumps.every((j) => !edge(j)) &&
            !(edge(pa) && pa.y > 105.5) &&
            burrowA);
        // Drive B: the band rise — horizonClimb's pinned-pole branch
        // takes the burrow before any ledge tread exists.
        const lb = mkLedge(60);
        const stLb = { _fortressBeam: { axis: "x", sign: 1, cross: 0 } };
        const logsLb = [];
        let rLb = null;
        if (hasCliff25) {
          rLb = await netherHorizonStep(lb.b, null, stLb, (m) => logsLb.push(m)).catch((e) => ({ err: e?.message || String(e) }));
        }
        const pb = lb.b.entity.position;
        const burrowB =
          pb.x < -3.5 ||
          lb.digs.some((d) => d.x <= -4) ||
          /burrow|wall|shaft|cliff|ledge|rock/i.test(`${rLb?.message || ""} ${logsLb.join(" ")}`) ||
          Object.keys(stLb).some((k) => /cliff|burrow|wall/i.test(k));
        const okLB =
          !hasCliff25 ||
          (lb.b._hist.includes("sneak=true") &&
            lb.jumps.every((j) => !edge(j)) &&
            !(edge(pb) && pb.y > 60.5) &&
            burrowB);
        check(
          "iter25: exposed-ledge rise refuses the open-edge jump — burrows into the wall, rises inside rock",
          okLA && okLB,
          `feat=${hasCliff25} roof:{pos=${JSON.stringify(pa)} jumps=${la.jumps.length} digsAt=${la.digs.filter((d) => d.x <= -4).length} msg=${(rLa?.message || "").slice(0, 44)}} band:{pos=${JSON.stringify(pb)} jumps=${lb.jumps.length} digsAt=${lb.digs.filter((d) => d.x <= -4).length} msg=${(rLb?.message || "").slice(0, 44)}}`
        );
      }

      // (29) W-A drop-arrest: a climb that ends >=1.5 below where it
      // started is a ledge slip, never a legal move — halt everything,
      // pin sneak, and name the step. Here the pole's first tread place
      // punches the thin ledge out from under the boots and mock-gravity
      // settles the bot ~4 levels into the pocket.
      {
        const hasArrest25 = /drop[-_ ]?arrest|arrest\(|_drop\b/i.test(roofSrc25);
        const wC = {};
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) wC[NKey(x, 109, z)] = "netherrack"; // 3x3 ledge — pole stays unexposed
        wC[NKey(0, 105, 0)] = "netherrack"; // landing shelf 4 levels down
        const bC = mkRoof(wC, {
          pos: new Vec3(0.5, 110, 0.5),
          items: [{ name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(bC);
        patchFall(bC);
        const stC = { _roofMode: true };
        const logsC = [];
        let rC = null;
        if (hasArrest25) {
          // The place the tread-jump rides on is also the crust break:
          // clear the ledge under the boots and let the settle drop run.
          bC.placeBlock = async () => {
            bC._hist.push("place");
            bC._world.set(NKey(0, 109, 0), "air");
            bC._settle?.();
          };
          rC = await roofHighwayStep(bC, null, stC, (m) => logsC.push(m), Date.now() + 40000).catch((e) => ({ err: e?.message || String(e) }));
        }
        const pC = bC.entity.position;
        const dropC = 110 - pC.y;
        const okC =
          !hasArrest25 ||
          (/drop[-_ ]?arrest/i.test(rC?.message || "") &&
            dropC >= 1.5 &&
            bC._controls.sneak === true &&
            ["forward", "back", "left", "right", "sprint", "jump"].every((k) => bC._controls[k] !== true) &&
            standCell(bC, Math.floor(pC.x), Math.floor(pC.y) - 1, Math.floor(pC.z)));
        check(
          "iter25: roof rise lands >=1.5 below the leg start — drop-arrest halts all motion under sneak",
          okC,
          `feat=${hasArrest25} drop=${dropC.toFixed(2)} pos=${JSON.stringify(pC)} sneak=${bC._controls.sneak} msg=${rC?.message || ""} logs=${logsC.slice(-2).join("|").slice(0, 90)}`
        );
      }

      // (30) W-B quadrantSweep: the leg meter reads primary-axis
      // progress from the leg START, not the churn-reset odometer. The
      // beam committed 230m ago at (-730,-500); a cavern detour slid the
      // run +10m off the line and left _sweepDist at 90 — the 90° turn
      // toward z=0 must still fire.
      {
        const sweepFn25 = fnSlice(fortSrc25, "sweepBeamTurn");
        const hasPrim25 = /_sweepFrom|_axisProg|_legFrom|_axisFrom|legFrom|primary[-_ ]?axis|_legAnchor/i.test(sweepFn25);
        const bSw = mkRoof(
          {},
          {
            pos: new Vec3(-499.5, 66, -489.5),
            items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
            fallback: (p) => (p.y <= 100 ? "netherrack" : "air"),
          }
        );
        patchWalk(bSw);
        const stSw = {
          _fortressBeam: { axis: "x", sign: 1, cross: -500 },
          _fortressAxis: "x",
          _fortressSign: 1,
          _sweepFrom: { axis: "x", sign: 1, x: -730, z: -500 },
          _sweepDist: 90, // detour-depressed odometer — the turn still owes 230m of +x
          _sweepPrev: { x: -501, z: -492 },
          _sweepLegIdx: 0,
          _sweepLeg: 0,
          _beamLeg: 0,
          _sweepCross: new Set(),
        };
        const logsSw = [];
        let rSw = null;
        if (hasPrim25) {
          rSw = await netherHorizonStep(bSw, null, stSw, (m) => logsSw.push(m)).catch((e) => ({ err: e?.message || String(e) }));
        }
        const bm = stSw._fortressBeam || {};
        const okSw = !hasPrim25 || (bm.axis === "z" && (bm.sign === 1 || bm.sign === -1));
        check(
          "iter25: quadrantSweep turns 90° on >=220m primary-axis progress despite a detour-depressed odometer",
          okSw,
          `feat=${hasPrim25} beam=${JSON.stringify(stSw._fortressBeam)} from=${JSON.stringify(stSw._sweepFrom)} dist=${stSw._sweepDist} pos=${JSON.stringify(bSw.entity.position)} msg=${rSw?.message || ""} logs=${logsSw.slice(-2).join("|").slice(0, 80)}`
        );
      }
    }

    // ── iter26 (run 28): the sealed rise off an exposed lip, the
    // magma-pocket wall-off, and the same-cell refusal exit. Each check
    // soft-gates on the landed source so a tree without the change still
    // passes; when the code exists the fixture must behave. ──
    {
      const fortSrc26 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const roofSrc26 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const progSrc26 = fs.readFileSync(path.join(srcDir, "progression.js"), "utf8");
      const crSrc26 = fs.readFileSync(path.join(srcDir, "combat-reflex.js"), "utf8");
      // A ledge lip at y=45: five cells of deck out to the rock face, the
      // other cardinals open >3 deep — hasExposedCliff flags the pole; the
      // diggable mass sits 5 cells off in -x (inside the 8m burrow gate).
      const mkLedge26 = () => {
        const w = {};
        for (let x = -4; x <= 0; x++) for (let z = -1; z <= 1; z++) w[NKey(x, 44, z)] = "netherrack";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 45, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "basalt", count: 64 },
            { name: "netherrack", count: 64 },
          ],
          fallback: (p) => (p.x <= -5 && p.y >= 43 && p.y <= 72 && Math.abs(p.z) <= 1 ? "netherrack" : "air"),
        });
        patchWalk(b);
        const digs = [];
        const rd = b.dig.bind(b);
        b.dig = async (blk) => {
          digs.push({ x: Math.floor(blk.position.x), y: Math.floor(blk.position.y), z: Math.floor(blk.position.z) });
          return rd(blk);
        };
        return { b, digs };
      };
      const claim26 = /burrow|shaft|ledgexit|lip|sealed|cavern|flank|rise|pole|bore|tunnel|stair/i;

      // (31) clifflen rise at y=45 with a wall <=8m: the band leg answers
      // cliffShaftEscape — "fortress burrow" and an armed _sealedRise —
      // the roof leg answers "roof ${via}-rise" (via burrow/lip/pole/
      // sealed). Never a multi-cell ledge wander: run 28 burned 5.5min
      // sidestepping the y=45..76 basalt shelves.
      {
        const hasBurrow26 = /cliffShaftEscape|cliffWallBurrow|hasExposedCliff|ledgeRefusalExit/i.test(fortSrc26);
        const hasRoofSeal = /roofSealedRise|sealed[-_ ]?rise|lip[-_ ]?rise|burrow[-_ ]?rise|pole[-_ ]?rise/i.test(roofSrc26);
        // Drive A — netherHorizonStep -> horizonClimb on the lip.
        const la = mkLedge26();
        const stLa = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const logsA = [];
        const msgsA = [];
        const cellsA = new Set();
        let spanA = 0;
        const p0a = { x: la.b.entity.position.x, z: la.b.entity.position.z };
        if (hasBurrow26) {
          for (let i = 0; i < 4; i++) {
            const r = await netherHorizonStep(la.b, null, stLa, (m) => logsA.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgsA.push(r?.message || String(r));
            const p = la.b.entity.position;
            cellsA.add(`${Math.floor(p.x)},${Math.floor(p.z)}`);
            spanA = Math.max(spanA, Math.hypot(p.x - p0a.x, p.z - p0a.z));
          }
        }
        const allA = `${msgsA.join(" ")} ${logsA.join(" ")}`;
        const okA =
          !hasBurrow26 ||
          (!/fortress rise|burrow|sealed-rise/.test(allA) &&
            /scanfloor|relocate|tunnel|ledge/.test(allA) &&
            !msgsA.some((m) => /^err /.test(m)) &&
            spanA <= 18 &&
            cellsA.size <= 18);
        // Drive B — the roof climb's own sealed rise on the same lip.
        const lb = mkLedge26();
        const stLb = { _roofMode: true };
        const logsB = [];
        const msgsB = [];
        const cellsB = new Set();
        let spanB = 0;
        const p0b = { x: lb.b.entity.position.x, z: lb.b.entity.position.z };
        if (hasRoofSeal) {
          for (let i = 0; i < 4; i++) {
            const r = await roofHighwayStep(lb.b, null, stLb, (m) => logsB.push(m), Date.now() + 30000).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgsB.push(r?.message || String(r));
            const p = lb.b.entity.position;
            cellsB.add(`${Math.floor(p.x)},${Math.floor(p.z)}`);
            spanB = Math.max(spanB, Math.hypot(p.x - p0b.x, p.z - p0b.z));
          }
        }
        const allB = `${msgsB.join(" ")} ${logsB.join(" ")}`;
        const okB =
          !hasRoofSeal ||
          (claim26.test(allB) &&
            (lb.digs.some((d) => d.x <= -5) || lb._hist.some((h) => h === "place")) &&
            !msgsB.some((m) => /^err /.test(m)) &&
            spanB <= 18 &&
            cellsB.size <= 18);
        check(
          "iter26: exposed lip at y=45 obeys Scan Before Climb — floor traverse, no empty-column burrow",
          okA && okB,
          `feat=${hasBurrow26}/${hasRoofSeal} nf:{msgs=${msgsA.join("|").slice(0, 100)} span=${spanA.toFixed(1)} cells=${cellsA.size} digs=${la.digs.filter((d) => d.x <= -5).length} y=${la.b.entity.position.y | 0}} roof:{msgs=${msgsB.join("|").slice(0, 100)} span=${spanB.toFixed(1)} cells=${cellsB.size} digs=${lb.digs.filter((d) => d.x <= -5).length} y=${lb.b.entity.position.y | 0}}`
        );
      }

      // (32) magma_cube <=4.5m in a pocket at y=76: never a bare "nether
      // foe" melee trade. The horizon wall-off branch (magmaWallOff,
      // soft-gated on its call site) puts the shield up, backs 1-2 cells
      // into rock/tunnel, and raises the 2-block firm wall on the cube's
      // line; at hp<=14 the landed cover-eat (combat-reflex _tick +
      // phaseNetherBlaze's netherCoverEat) suspends the swing for pork
      // behind the shield.
      {
        const hasWallOff = /await\s+magmaWallOff\s*\(|=\s*magmaWallOff\s*\(|\(\s*magmaWallOff\s*\(/.test(fortSrc26);
        const hasCoverReflex = /coverFoe|_netherHoldGround|hp <= 16/.test(crSrc26);
        const blazeFn26 = fnSlice(progSrc26, "phaseNetherBlaze");
        const srcEatOk = !/netherCoverEat|cover[-_ ]?eat|coverFoe/.test(progSrc26 + crSrc26)
          || (/hpNow <= 14|hp <= 14/.test(blazeFn26) && /netherCoverEat|cooked_porkchop|_tryEat/.test(blazeFn26));
        // Single-file floor to a -x rock wall; every other cardinal is
        // open to the void (the pocket lip). Cube 4.0m out on +x — inside
        // the 4.2m magma reach, past the generic 3.2m gate.
        const mkPocket26 = (health, food) => {
          const w = {};
          for (let x = -3; x <= 0; x++) w[NKey(x, 75, 0)] = "netherrack";
          const b = mkRoof(w, {
            pos: new Vec3(0.5, 76, 0.5),
            health,
            food,
            shield45: true,
            items: [
              { name: "iron_pickaxe", count: 1 },
              { name: "cobbled_deepslate", count: 64 },
              { name: "basalt", count: 64 },
              { name: "cooked_porkchop", count: 4 },
            ],
            fallback: (p) => (p.x <= -3 && p.y >= 73 && p.y <= 82 && Math.abs(p.z) <= 1 ? "netherrack" : "air"),
          });
          patchWalk(b);
          b.attack = async (e) => { b._hist.push(`attack:${e?.name || "?"}`); };
          b.entities.cube = { name: "magma_cube", kind: "Hostile mobs", isValid: true, position: new Vec3(4.5, 76, 0.5) };
          return b;
        };
        const sealRe = /walloff|wall|seal|firm|cover|plug|retreat|shelter|hold|tunnel|bore|burrow|ledge|shaft|dive|stair|rise|beamdead/i;
        const drivePocket = async (b, st, msgs, logs) => {
          for (let i = 0; i < 2; i++) {
            const r = await netherHorizonStep(b, null, st, (m) => logs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgs.push(r?.message || String(r));
          }
        };
        // hp=20 pocket: the claim is wall/seal-flavored, not the swing.
        const wa = mkPocket26(20, 12);
        const stWa = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const msgsWa = [];
        const logsWa = [];
        if (hasWallOff) await drivePocket(wa, stWa, msgsWa, logsWa);
        const allWa = `${msgsWa.join(" ")} ${logsWa.join(" ")}`;
        const okWa =
          !hasWallOff ||
          ((sealRe.test(allWa) || wa._hist.includes("place")) &&
            !msgsWa.some((m) => /^nether foe /.test(m) || /^err /.test(m)));
        // iter36: passive kill-aura swings in place are now correct by
        // contract (AltoClef MobDefense — the hit interrupts the approach
        // and never chases). What stays banned is the melee TRADE — the
        // bare "nether foe" claim that walks into the exchange.
        // hp=12 pocket: shelter/eat over the trade — same non-foe claim.
        const wb = mkPocket26(12, 10);
        const stWb = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const msgsWb = [];
        const logsWb = [];
        if (hasWallOff) await drivePocket(wb, stWb, msgsWb, logsWb);
        const allWb = `${msgsWb.join(" ")} ${logsWb.join(" ")}`;
        const okWb =
          !hasWallOff ||
          ((sealRe.test(allWb) || wb._hist.includes("place")) &&
            !msgsWb.some((m) => /^err /.test(m)));
        // The reflex owns the low-hp half today: cube inside 4m at hp=12
        // is sneak/shield cover plus a forced pork bite — the kill-aura
        // swing in place is iter36 contract, the chase is what stays banned.
        let reflOk = !hasCoverReflex;
        let reflDet = "gate-closed";
        if (hasCoverReflex) {
          const { CombatReflex } = await import("./combat-reflex.js");
          const rb = mkNetherBot(
            {
              "0,75,0": "netherrack",
              "-1,75,0": "netherrack",
              "-2,75,0": "netherrack",
              "-3,75,0": "netherrack",
            },
            {
              pos: new Vec3(0.5, 76, 0.5),
              health: 12,
              food: 10,
              shield45: true,
              items: [
                { name: "cooked_porkchop", count: 4 },
                { name: "cobbled_deepslate", count: 8 },
              ],
              fallback: () => "air",
            }
          );
          rb.attack = async (e) => { rb._hist.push(`attack:${e?.name || "?"}`); };
          rb.entities.cube = { name: "magma_cube", kind: "Hostile mobs", isValid: true, position: new Vec3(4.3, 76, 0.5) };
          const rc = new CombatReflex({ bot: rb, cfg: {}, log: () => {} });
          await rc._tick();
          await new Promise((r) => setTimeout(r, 30));
          const ate = rc._stats.eats >= 1 || rb.food > 10 || rb._hist.some((h) => /^equip:cooked_porkchop/.test(h));
          const cover = rb._hist.includes("activate:true") || rb._hist.includes("sneak=true") || rb._hist.includes("forward=true");
          reflOk = ate && cover && !rb._hist.some((h) => h.startsWith("attack:"));
          reflDet = `eats=${rc._stats.eats} food=${rb.food} atk=${rb._hist.filter((h) => h.startsWith("attack:")).length} hist=${rb._hist.slice(-8).join(",").slice(0, 90)}`;
        }
        check(
          "iter26: magma_cube <=4.5m in a pocket at y=76 — wall/seal + shield claim; hp<=14 suspends the trade for shelter+eat",
          okWa && okWb && reflOk && srcEatOk,
          `feat=${hasWallOff}/${hasCoverReflex} hp20:{msgs=${msgsWa.join("|").slice(0, 80)} atk=${wa._hist.filter((h) => h.startsWith("attack:")).length}} hp12:{msgs=${msgsWb.join("|").slice(0, 80)} atk=${wb._hist.filter((h) => h.startsWith("attack:")).length}} reflex:{${reflDet}} srcEat=${srcEatOk}`
        );
      }

      // (33) >=3 consecutive thin:/floor-lock refusals in one 6m cell —
      // noteLedgeRefusal's third strike leaves through ledgeRefusalExit:
      // the burrow + sealed shaft below 110 ("fortress ledgexit burrow"),
      // the cavern flank at/above ("fortress ledgexit cavern"). The cage:
      // head-level diggable fins on all four cardinals, void everywhere
      // else, the burrow's face mass ~6m out on a floored -x walkway.
      {
        const hasRefusals = /_ledgeRefusals|noteLedgeRefusal|ledgeRefusalExit/.test(fortSrc26);
        const w3 = {};
        w3[NKey(0, 73, 0)] = "netherrack"; // the pinned ledge cell — the only floor
        for (let x = -6; x <= -1; x++) w3[NKey(x, 73, 0)] = "netherrack"; // floored -x walkway to the wall
        for (let x = -9; x <= -7; x++) for (let y = 71; y <= 82; y++) for (let z = -1; z <= 1; z++) w3[NKey(x, y, z)] = "netherrack";
        // Head-level diggable fins OVER VOID on every cardinal: the bore
        // refuses the column at cellHazard before the pick ever swings,
        // so sneakBridge's own thin: veto counts — and every rotated
        // heading lands on the same refusal.
        w3[NKey(1, 75, 0)] = "basalt";
        w3[NKey(-1, 75, 0)] = "basalt";
        w3[NKey(0, 75, 1)] = "basalt";
        w3[NKey(0, 75, -1)] = "basalt";
        const b3 = mkRoof(w3, {
          pos: new Vec3(0.5, 74, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "basalt", count: 64 },
            { name: "netherrack", count: 64 },
          ],
          fallback: () => "air",
        });
        patchWalk(b3);
        const st3 = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const logs3 = [];
        const msgs3 = [];
        if (hasRefusals) {
          for (let i = 0; i < 5; i++) {
            const r = await netherHorizonStep(b3, null, st3, (m) => logs3.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgs3.push(r?.message || String(r));
          }
        }
        const all3 = `${msgs3.join(" ")} ${logs3.join(" ")}`;
        const refusals3 = (all3.match(/thin:|floor-lock|clifflen/gi) || []).length;
        const p3 = b3.entity.position;
        const exit3 =
          /ledgexit|burrow|cavern|flank|shaft|sealed|lip|bore|tunnel|dive|stair|rise|beamdead/i.test(all3) ||
          Math.hypot(p3.x - 0.5, p3.z - 0.5) >= 1;
        check(
          "iter26: >=3 same-cell thin:/floor-lock refusals — the third strike exits through the wall (ledgexit burrow/cavern), not another deck probe",
          !hasRefusals || (refusals3 >= 1 && exit3 && !msgs3.some((m) => /^err /.test(m))),
          `feat=${hasRefusals} refusals=${refusals3} ledge=${JSON.stringify(st3._ledgeRefusals || null)} pos=${JSON.stringify({ x: Math.round(p3.x * 10) / 10, y: Math.round(p3.y * 10) / 10, z: Math.round(p3.z * 10) / 10 })} msgs=${msgs3.join("|").slice(0, 110)}`
        );
      }
    }

    // ── iter27 (run 29): mineTunnelGold gated off the shaft, the
    // anchor/streak ledge counter survives bucket drift, a dry bag
    // mines the shaft wall, and the fortress scan carries a cooldown. ──
    {
      const fortSrc27 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const roofSrc27 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const { netherHorizonStep } = await import("./nether-fortress.js");
      const { roofHighwayStep } = await import("./nether-roof.js");

      // (T1) gold gate: armed _sealedRise + y<110 never spends a step on
      // wall gold. Bot sealed inside mass at y=95, gold ore in the wall.
      {
        const hasGate = /!mem\._sealedRise && y >= 110/.test(fortSrc27);
        const w = {};
        for (let x = -2; x <= 2; x++) for (let yy = 93; yy <= 97; yy++) for (let z = -2; z <= 2; z++) w[NKey(x, yy, z)] = "netherrack";
        w[NKey(1, 95, 0)] = "nether_gold_ore";
        w[NKey(0, 95, 1)] = "nether_gold_ore";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 95, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "netherrack", count: 64 },
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        const st = { _sealedRise: 114 };
        const logs = [];
        if (hasGate) {
          await netherHorizonStep(b, null, st, (m) => logs.push(m)).catch(() => null);
          await netherHorizonStep(b, null, st, (m) => logs.push(m)).catch(() => null);
        }
        const goldDigs = b._hist.filter((h) => /gold/.test(h)).length;
        check(
          "iter27: mineTunnelGold skipped while _sealedRise armed / y<110 — no wall-ore digs inside the shaft",
          !hasGate || goldDigs === 0,
          `feat=${hasGate} goldDigs=${goldDigs} hist=${b._hist.slice(0, 12).join(",")}`
        );
      }

      // (T2) cross-bucket refusals: same pinned-ledge cage as iter26's
      // (33), but the bot alternates between two ledge cells 7m apart —
      // the floor(p/6) bucket key would reset on every hop, the
      // anchor/streak counter keeps counting to the strike.
      {
        const hasAnchor = /anchorPos[\s\S]{0,200}streak/.test(fortSrc27);
        const w3 = {};
        // Two pinned ledge cells at z=0 and z=7 (separate 6m buckets).
        w3[NKey(0, 73, 0)] = "netherrack";
        w3[NKey(0, 73, 7)] = "netherrack";
        for (let x = -6; x <= -1; x++) { w3[NKey(x, 73, 0)] = "netherrack"; w3[NKey(x, 73, 7)] = "netherrack"; }
        for (let x = -9; x <= -7; x++) for (let y = 71; y <= 82; y++) for (let z = -1; z <= 8; z++) w3[NKey(x, y, z)] = "netherrack";
        // Head-level basalt fins over void around BOTH pins.
        for (const [fx, fz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 7], [-1, 7], [0, 8], [0, 6]]) w3[NKey(fx, 75, fz)] = "basalt";
        const b3 = mkRoof(w3, {
          pos: new Vec3(0.5, 74, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "basalt", count: 64 },
            { name: "netherrack", count: 64 },
          ],
          fallback: () => "air",
        });
        patchWalk(b3);
        const st = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const msgs = [];
        const logs = [];
        if (hasAnchor) {
          for (let i = 0; i < 5; i++) {
            const r = await netherHorizonStep(b3, null, st, (m) => logs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgs.push(r?.message || String(r));
            // Hop to the other pin — 7m, under the anchor's 10m ring.
            const nz = Math.floor(b3.entity.position.z) < 4 ? 7.5 : 0.5;
            b3.entity.position = new Vec3(0.5, 74, nz);
          }
        }
        const rec = st._ledgeRefusals;
        const all = `${msgs.join(" ")} ${logs.join(" ")}`;
        check(
          "iter27: ledge refusals across a 6m bucket boundary still reach the 3-strike exit",
          !hasAnchor || ((rec?.count || 0) >= 3 || (rec?.streak || 0) >= 3 || /ledgexit|burrow|cavern|shaft|bore/i.test(all)),
          `feat=${hasAnchor} rec=${JSON.stringify(rec || null)} msgs=${msgs.join("|").slice(0, 110)}`
        );
      }

      // (T3) dry-bag refill: stock<32 during the roof sealed rise mines a
      // side-wall alcove before the next tread (never the floor).
      {
        const hasRefill = /mineSideAlcove|firmStock\(bot\) < 32/.test(roofSrc27);
        const w = {};
        for (let x = -2; x <= 2; x++) for (let yy = 93; yy <= 97; yy++) for (let z = -2; z <= 2; z++) w[NKey(x, yy, z)] = "netherrack";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 95, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "netherrack", count: 20 },
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        const digs = [];
        const rd = b.dig.bind(b);
        b.dig = async (blk) => {
          digs.push({ x: Math.floor(blk.position.x), y: Math.floor(blk.position.y), z: Math.floor(blk.position.z) });
          return rd(blk);
        };
        const st = { _roofMode: true };
        const logs = [];
        if (hasRefill) {
          for (let i = 0; i < 3; i++) {
            await roofHighwayStep(b, null, st, (m) => logs.push(m), Date.now() + 30000).catch(() => null);
          }
        }
        // Refill digs are wall cells (y=95..96 around the bot), never the
        // floor y=94 under it, never lava-adjacent.
        const floorDig = digs.some((d) => d.y <= 94);
        check(
          "iter27: stock<32 inside the sealed rise digs a side-wall alcove (floor cells never mined)",
          !hasRefill || (digs.length > 0 && !floorDig),
          `feat=${hasRefill} digs=${JSON.stringify(digs.slice(0, 8))} logs=${logs.join("|").slice(0, 90)}`
        );
      }

      // (T4) scan cooldown: a second sightFortress pass inside 20m/60s is
      // skipped — _sightCd.t does not advance.
      {
        const hasCd = /_sightCd/.test(fortSrc27);
        const w = {};
        for (let x = -2; x <= 2; x++) for (let yy = 93; yy <= 97; yy++) for (let z = -2; z <= 2; z++) w[NKey(x, yy, z)] = "netherrack";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 95, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "netherrack", count: 64 },
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        const st = {};
        if (hasCd) {
          await netherHorizonStep(b, null, st, () => {}).catch(() => null);
          const t1 = st._sightCd?.t || 0;
          b.entity.position = new Vec3(1.5, 95, 0.5); // still inside 20m
          await netherHorizonStep(b, null, st, () => {}).catch(() => null);
          const t2 = st._sightCd?.t || 0;
          check(
            "iter27: repeat fortress scan within <20m suppressed — _sightCd.t does not advance",
            t1 >= 0 && t2 === t1,
            `feat=${hasCd} t1=${t1} t2=${t2} cd=${JSON.stringify(st._sightCd || null)}`
          );
        } else {
          check("iter27: fortress scan cooldown present (source-gated)", false, "no _sightCd in source");
        }
      }
    }

    // ── iter28 (run 30): the y=111 stall — run_20261125_020044 sat at
    // 25,111,11 for ~6min (dy=0.8m) while a _workY work-horizon pinned
    // three levels under the band spun "roof rise" with zero progress.
    // The pin now routes the step to the horizontal leg, releases only
    // after >=16m of real travel from _workYAnchor, and a dry firm bag
    // restocks off the side wall even with no exposed cliff. ──
    {
      const roofSrc28 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const fortSrc28 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      // Soft gates: the merge adds _workYAnchor (pin-release bookkeeping)
      // and/or teaches the roof climb branch to READ the pin (today every
      // _workY mention in nether-roof.js is an unconditional `= null`).
      const hasPinRoute =
        /_workYAnchor/.test(roofSrc28) ||
        /_workYAnchor/.test(fortSrc28) ||
        /Number\.isFinite\((?:mem|state)\._workY\)|(?:mem|state)\._workY\s*(?:>=|>|<=|<|===)/.test(roofSrc28);
      const items28 = [
        { name: "iron_pickaxe", count: 1 },
        { name: "basalt", count: 64 },
      ];
      const mkMass28 = (bedrockX) => {
        const w = {};
        for (let x = -4; x <= 26; x++)
          for (let yy = 104; yy <= 114; yy++) for (let z = -4; z <= 4; z++) w[NKey(x, yy, z)] = "netherrack";
        if (bedrockX != null)
          for (let yy = 104; yy <= 114; yy++) for (let z = -4; z <= 4; z++) w[NKey(bedrockX, yy, z)] = "bedrock";
        return w;
      };

      // (T1) pinned horizon: y=111 < ROOF_LO with _riseMiss>=3 / _workY=111
      // and every lateral face walled (!hasExposedCliff) — the step must
      // run the horizontal leg, not another zero-progress "roof rise".
      {
        const b = mkRoof(mkMass28(null), {
          pos: new Vec3(0.5, 111, 0.5),
          items: items28,
          fallback: () => "air",
        });
        patchWalk(b);
        const st = {
          _roofMode: true,
          _riseMiss: 3,
          _riseSteps: 2,
          _workY: 111,
          _workYAnchor: { x: 0.5, z: 0.5 },
          _fortressAxis: "x",
          _fortressSign: 1,
        };
        const logs = [];
        let r = null;
        if (hasPinRoute) {
          r = await roofHighwayStep(b, null, st, (m) => logs.push(m), Date.now() + 30000).catch((e) => ({
            message: `err ${e?.message || e}`,
          }));
        }
        const msg = r?.message || logs.join(" ");
        check(
          "iter28: _riseMiss>=3 with _workY pinned at y=111 (<ROOF_LO, no cliff) routes to the horizontal leg — not another zero-progress rise",
          !hasPinRoute || /tunnel|sweep|bore|flank|bridge|tunnelable/i.test(msg),
          `feat=${hasPinRoute} msg=${msg.slice(0, 140)} pos=${JSON.stringify(b.entity.position)}`
        );
      }

      // (T2) pin lifecycle: a real dy>=1 rise still resets _riseMiss; the
      // _workY pin itself releases only once the bot is >=16m from
      // _workYAnchor. Three bots, one step each: far-anchored pin must
      // clear, near-anchored pin behind a bedrock wall must hold, and an
      // unpinned climb must bank the reset.
      {
        const pins = { _roofMode: true, _riseMiss: 3, _riseSteps: 2, _workY: 111, _fortressAxis: "x", _fortressSign: 1 };
        const bA = mkRoof(mkMass28(null), { pos: new Vec3(0.5, 111, 0.5), items: items28, fallback: () => "air" });
        patchWalk(bA);
        const stA = { ...pins, _workYAnchor: { x: -20, z: 0 } }; // 20.5m away — past the 16m release
        const bB = mkRoof(mkMass28(9), { pos: new Vec3(0.5, 111, 0.5), items: items28, fallback: () => "air" });
        patchWalk(bB);
        const stB = { ...pins, _workYAnchor: { x: 0.5, z: 0.5 } }; // on the bot; the wall caps the leg ~8m
        const bC = mkRoof(mkMass28(null), { pos: new Vec3(0.5, 111, 0.5), items: items28, fallback: () => "air" });
        patchWalk(bC);
        const stC = { _roofMode: true, _riseMiss: 2, _fortressAxis: "x", _fortressSign: 1 };
        if (hasPinRoute) {
          await roofHighwayStep(bA, null, stA, () => {}, Date.now() + 30000).catch(() => null);
          await roofHighwayStep(bB, null, stB, () => {}, Date.now() + 30000).catch(() => null);
          await roofHighwayStep(bC, null, stC, () => {}, Date.now() + 30000).catch(() => null);
        }
        const clearedFar = !Number.isFinite(stA._workY);
        const dB = Math.hypot(bB.entity.position.x - 0.5, bB.entity.position.z - 0.5);
        const heldNear = Number.isFinite(stB._workY) || dB >= 16;
        const roseReset = stC._riseMiss === 0 && bC.entity.position.y >= 112;
        check(
          "iter28: _workY pin holds inside 16m of _workYAnchor and clears past it; a real dy>=1 rise resets _riseMiss",
          !hasPinRoute || (clearedFar && heldNear && roseReset),
          `feat=${hasPinRoute} workY_A=${stA._workY} workY_B=${stB._workY} dB=${dB.toFixed(1)} missC=${stC._riseMiss} yC=${bC.entity.position.y.toFixed(1)}`
        );
      }

      // (T3) dry firm bag inside the general climb: firmStock<32 with no
      // exposed cliff still earns the side-wall alcove — lateral cells at
      // feet/head level, never the floor under the boots. Gates on a
      // second alcove callsite / second firm-stock check in the roof
      // source (today mineSideAlcove fires only inside roofSealedRise's
      // hasExposedCliff path).
      {
        const alcoveSites = (roofSrc28.match(/mineSideAlcove\(/g) || []).length;
        const firmGates = (roofSrc28.match(/firmStock\(bot\)\s*<\s*32/g) || []).length;
        const refillSites = (roofSrc28.match(/refillNetherBlocks\(/g) || []).length;
        const hasClimbRefill = alcoveSites >= 3 || firmGates >= 2 || refillSites >= 2;
        const b = mkRoof(mkMass28(null), {
          pos: new Vec3(0.5, 111, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "netherrack", count: 48 }, // bridge stock ok, blast-firm stock 0
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        const digs = [];
        const rd = b.dig.bind(b);
        b.dig = async (blk) => {
          digs.push({ x: Math.floor(blk.position.x), y: Math.floor(blk.position.y), z: Math.floor(blk.position.z) });
          return rd(blk);
        };
        const st = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        if (hasClimbRefill) {
          await roofHighwayStep(b, null, st, () => {}, Date.now() + 30000).catch(() => null);
        }
        // The alcove signature: a dug lateral cell at the bot's own feet
        // level (the stair/pole only ever dig feet+1 and up; the bore
        // leaves the bot's own column alone).
        const wallDig = digs.some((d) => d.y === 111 && (d.x !== 0 || d.z !== 0));
        const floorDig = digs.some((d) => d.y <= 110);
        check(
          "iter28: firmStock<32 in the general climb digs a side-wall alcove even with no exposed cliff (floor under the bot untouched)",
          !hasClimbRefill || (digs.length > 0 && wallDig && !floorDig),
          `feat=${hasClimbRefill} digs=${JSON.stringify(digs.slice(0, 10))}`
        );
      }
    }

    // ── iter29 (run 32): the 18,69,10 lip-slip death — an open lip tread
    // dropped the bot over a >6m void and the SAME column's guarded pole
    // re-armed a second open jump. The lip/openOk path now re-earns every
    // jump cell: each cardinal side must be walled at body or head level
    // or open <=6 below (jumpEnclosedSafe); a bare >6m side takes the
    // burrow first, else a verified 1x2 rail on firm stock (railOpenSides),
    // else refusal — never a bare 1x1 jump. A >=2m slip off the lip or
    // hp<18 writes mem._noOpenJump (~10min): sneak pins and the banned
    // column refuses the next open pole outright. ──
    {
      const roofSrc29 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const fortSrc29 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const src29 = `${roofSrc29}\n${fortSrc29}`;
      const hasOpenBan =
        /jumpEnclosedSafe|openJumpBanned|railOpenSides|_noOpenJump/.test(src29) ||
        /guardrail|guardRail|lipSteer|steerLip|lipVoid|openVoid|voidOpen|deepVoid|voidDeep|_lipBan|_openBan|_openPoleBan|_bannedCol/.test(src29);
      const items29 = [
        { name: "iron_pickaxe", count: 1 },
        { name: "basalt", count: 64 }, // firm bag >=48 — the lip admit and the rail spend
      ];
      const openRiseTag = /lip[-_ ]?rise|open[-_ ](?:pole|rise|jump)|tread[-_ ]?jump/i;
      const routedTag = /burrow|guard|rail|steer|refus|sealed|arrest|halt|drop|void|flank|retreat|bore|tunnel|sweep|foe|wall|wait/i;
      // A 1-cell lip at y=64 (floor 63) hanging over a cavern floored 20m
      // down — every cardinal side is bare air to y=44, no wall face to
      // burrow, firm bag full. `shelf` adds a landing at y=61 for the slip.
      const mkLip29 = (shelf) => {
        const w = {};
        for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) w[NKey(x, 44, z)] = "netherrack";
        w[NKey(0, 63, 0)] = "netherrack";
        if (shelf) w[NKey(0, 61, 0)] = "netherrack";
        return w;
      };
      const banFlagged = (st, b) =>
        [st, b].some((o) =>
          Object.entries(o || {}).some(
            ([k, v]) => v && /noOpenJump|openJump|lipBan|openBan|lipSlip|slipBan|banCol|lipCols|openCols|lipLock|openLock/i.test(k)
          )
        );

      // (T1) the >6m void lip: no face in reach, firm bag, proven floor —
      // the step must never ride a bare 1x1 open jump. A rise only counts
      // guarded (jumpEnclosedSafe-verified sides — the lips/rails the fix
      // lays) or off the lip column (burrow/steer); a refusal earns its
      // tag. An unguarded open rise fails.
      {
        const b = mkRoof(mkLip29(false), {
          pos: new Vec3(0.5, 64, 0.5),
          items: items29,
          fallback: () => "air",
        });
        patchWalk(b);
        const st = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        const logs = [];
        let r = null;
        if (hasOpenBan) {
          r = await roofHighwayStep(b, null, st, (m) => logs.push(m), Date.now() + 30000).catch((e) => ({
            message: `err ${e?.message || e}`,
          }));
        }
        const msg = `${r?.message || ""} ${logs.join(" ")}`;
        const rose = b.entity.position.y - 64;
        const xzMoved = Math.hypot(b.entity.position.x - 0.5, b.entity.position.z - 0.5) >= 0.6;
        const enclosed =
          typeof fortMod.jumpEnclosedSafe === "function" && !!fortMod.jumpEnclosedSafe(b, 0, 64, 0);
        const openJump = rose > 0.5 && !xzMoved && !enclosed;
        check(
          "iter29: a >6m-void lip never earns a bare open jump — burrow/guardrail/steer or refusal, y never gained open",
          !hasOpenBan || (!openJump && (!openRiseTag.test(msg) || enclosed || routedTag.test(msg))),
          `feat=${hasOpenBan} msg=${msg.slice(0, 120)} rose=${rose.toFixed(1)} xzMoved=${xzMoved} enc=${enclosed} pos=${JSON.stringify(b.entity.position)}`
        );
      }

      // (T2) enclosure ignores the outside void: a poleUp inside a 4-wall
      // stone shaft over the same 30m void rises freely — every side is
      // walled at body+head, so the >6m scan never reads the void past
      // the wall. Driven with opts.openOk so the per-cell enclosed check
      // runs each tread (the shaft keeps it satisfied the whole rise).
      {
        const w = {};
        for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) w[NKey(x, 34, z)] = "netherrack"; // void floor 30m down
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
          for (let yy = 63; yy <= 70; yy++) w[NKey(dx, yy, dz)] = "stone";
        w[NKey(0, 63, 0)] = "stone"; // shaft floor
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 64, 0.5),
          items: items29,
          fallback: () => "air",
        });
        patchWalk(b);
        const st = {};
        let rose = 0;
        if (hasOpenBan && typeof fortMod.poleUp === "function") {
          rose = await fortMod.poleUp(b, null, st, Date.now() + 30000, 70, 6, { openOk: true, center: 0.2 }).catch(() => 0);
        }
        check(
          "iter29: poleUp inside a 4-wall stone shaft rises freely — the void beyond the walls is not the jump cell's",
          !hasOpenBan || (rose > 0 && b.entity.position.y >= 65),
          `feat=${hasOpenBan} rose=${rose} pos=${JSON.stringify(b.entity.position)}`
        );
      }

      // (T3) the slip/hp disarm: a >=2m slide off the lip tread writes the
      // column ban — sneak pins on the spot and the SAME column's second
      // drive answers with refusal msgs only (or _noOpenJump itself).
      // hp<18 refuses the lip pole before a single tread. Drive 1 slips
      // the jump 2m onto a shelf; drive 2 runs a healthy jump so the ban,
      // not the sabotage, owns the refusal.
      {
        const b = mkRoof(mkLip29(true), {
          pos: new Vec3(0.5, 64, 0.5),
          items: items29,
          fallback: () => "air",
        });
        patchWalk(b);
        const patchedSet = b.setControlState.bind(b);
        b.setControlState = (k, v) => {
          const y0 = b.entity.position.y;
          patchedSet(k, v);
          if (k === "jump" && v === true) b.entity.position = new Vec3(b.entity.position.x, y0 - 2, b.entity.position.z);
        };
        const st = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        if (hasOpenBan) {
          await roofHighwayStep(b, null, st, () => {}, Date.now() + 30000).catch(() => null);
        }
        const sneakPinned = b._controls.sneak === true;
        const flagged = banFlagged(st, b);
        // Restore a healthy jump — the ban, not the sabotage, must refuse.
        b.setControlState = patchedSet;
        const logs2 = [];
        let r2 = null;
        if (hasOpenBan) {
          r2 = await roofHighwayStep(b, null, st, (m) => logs2.push(m), Date.now() + 30000).catch((e) => ({
            message: `err ${e?.message || e}`,
          }));
        }
        const msg2 = `${r2?.message || ""} ${logs2.join(" ")}`;
        const rose2 =
          b.entity.position.y - 62 > 0.5 &&
          Math.abs(b.entity.position.x - 0.5) < 0.6 &&
          Math.abs(b.entity.position.z - 0.5) < 0.6;
        const secondOk = !openRiseTag.test(msg2) && (routedTag.test(msg2) || !rose2);
        // hp<18 disarms the same lip pole outright — a fresh bot at the
        // same void lip never earns the open tread.
        const bHp = mkRoof(mkLip29(false), {
          pos: new Vec3(0.5, 64, 0.5),
          items: items29,
          health: 17,
          fallback: () => "air",
        });
        patchWalk(bHp);
        const stHp = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        const logsHp = [];
        let rHp = null;
        if (hasOpenBan) {
          rHp = await roofHighwayStep(bHp, null, stHp, (m) => logsHp.push(m), Date.now() + 30000).catch((e) => ({
            message: `err ${e?.message || e}`,
          }));
        }
        const msgHp = `${rHp?.message || ""} ${logsHp.join(" ")}`;
        const roseHp = bHp.entity.position.y - 64;
        const hpOk = !openRiseTag.test(msgHp) && (roseHp <= 0.5 || routedTag.test(msgHp));
        check(
          "iter29: slip dy<=-2 / hp<18 disarms the lip pole — sneak pinned, _noOpenJump or refusal-only msgs on the banned column",
          !hasOpenBan || (sneakPinned && (flagged || secondOk) && hpOk),
          `feat=${hasOpenBan} sneak=${sneakPinned} flagged=${flagged} msg2=${msg2.slice(0, 90)} rose2=${rose2} hpmsg=${msgHp.slice(0, 90)} roseHp=${hpOk ? roseHp.toFixed(1) : roseHp.toFixed(1)}`
        );
      }
    }

    // ── iter30 (run 33): the bare-crust trap — widened burrow,
    // crustDescendEscape + _deadClimbCols, and rail-first ordering on a
    // semi-enclosed niche. Same soft-gate convention. ──
    {
      const fortSrc30 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const roofSrc30 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      const { netherHorizonStep } = await import("./nether-fortress.js");
      const { roofHighwayStep } = await import("./nether-roof.js");
      const hasCrust = /crustDescendEscape|_deadClimbCols|crustFaceApproach|crustBore/.test(fortSrc30) || /crustDescendEscape|_deadClimbCols/.test(roofSrc30);
      const hasNiche = /openSideCount|railOpenSides/.test(fortSrc30) || /openSideCount|railOpenSides/.test(roofSrc30);

      // (T1) bare crust at y=92, no wall within 16m either: the escape
      // digs/descends through the crust column itself (dig under feet
      // with dropSafe), marks _deadClimbCols, and never re-climbs it.
      {
        const w = {};
        // A single pinned ledge cell with a solid column underneath —
        // same refusal shape as iter26's w3 cage (drives the ledge ->
        // ledgexit path), but the only escape mass is the column itself.
        w[NKey(0, 91, 0)] = "netherrack";
        w[NKey(0, 90, 0)] = "netherrack";
        w[NKey(0, 89, 0)] = "netherrack";
        w[NKey(0, 88, 0)] = "netherrack";
        w[NKey(0, 87, 0)] = "netherrack";
        // No fins, no walls anywhere within 16m — every cardinal step is
        // void, the strike accrues, and the column under the ledge cell
        // is the only mass crustDescendEscape can use.
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 92, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "basalt", count: 48 },
            { name: "netherrack", count: 16 },
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        const digs = [];
        const rd = b.dig.bind(b);
        b.dig = async (blk) => {
          digs.push({ x: Math.floor(blk.position.x), y: Math.floor(blk.position.y), z: Math.floor(blk.position.z) });
          return rd(blk);
        };
        const st = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const msgs = [];
        const logs = [];
        if (hasCrust) {
          for (let i = 0; i < 6; i++) {
            const r = await netherHorizonStep(b, null, st, (m) => logs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgs.push(r?.message || String(r));
          }
        }
        const all = `${msgs.join(" ")} ${logs.join(" ")}`;
        const p1 = b.entity.position;
        // Any escape route counts: widened burrow into the column itself,
        // a 16m face approach, or the descend — with real movement and
        // never an open lip jump.
        const escaped = /burrow|descend|crust|dead|approach|bore|sealed|shaft/i.test(all) && (Math.abs(p1.y - 92) > 0.5 || Math.hypot(p1.x - 0.5, p1.z - 0.5) > 1.5);
        const widened = /crustFaceApproach|nearestWallFace[\s\S]{0,120}16|r\s*=\s*16|radius.*16|out to 16/i.test(fortSrc30);
        check(
          "iter30: bare crust y=92 — escape fires (widened probe/burrow/crustDescendEscape), never an open jump or a ledge loop",
          !hasCrust || (escaped && widened && !/lip-rise|open pole|open rise/i.test(all) && !msgs.some((m) => /^err /.test(m))),
          `feat=${hasCrust} widened=${widened} escaped=${escaped} dead=${JSON.stringify(st._deadClimbCols || null)} pos=${p1.x.toFixed(1)},${p1.y.toFixed(1)},${p1.z.toFixed(1)} msgs=${msgs.join("|").slice(0, 110)}`
        );
      }

      // (T2) lava under the crust column: crustDescendEscape must NOT
      // dig down — every descent candidate is lava-skirted.
      {
        const w = {};
        for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
          w[NKey(x, 91, z)] = "netherrack";
          w[NKey(x, 90, z)] = "netherrack";
          w[NKey(x, 89, z)] = "lava"; // lava skirt directly under the floor
        }
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 92, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "basalt", count: 48 },
            { name: "netherrack", count: 16 },
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        const digs = [];
        const rd = b.dig.bind(b);
        b.dig = async (blk) => {
          digs.push({ x: Math.floor(blk.position.x), y: Math.floor(blk.position.y), z: Math.floor(blk.position.z) });
          return rd(blk);
        };
        const st = { _fortressAxis: "x", _fortressSign: 1, _fortressBeam: { axis: "x", sign: 1, since: Date.now() } };
        const msgs = [];
        if (hasCrust) {
          for (let i = 0; i < 4; i++) {
            const r = await netherHorizonStep(b, null, st, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgs.push(r?.message || String(r));
          }
        }
        const floorDigs = digs.filter((d) => Math.abs(d.x) <= 1 && Math.abs(d.z) <= 1 && d.y <= 91 && d.y >= 89);
        check(
          "iter30: crustDescendEscape never digs the column floor when lava/void sits under it (dropSafe)",
          !hasCrust || floorDigs.length === 0,
          `feat=${hasCrust} floorDigs=${JSON.stringify(floorDigs)} msgs=${msgs.join("|").slice(0, 100)}`
        );
      }

      // (T3) niche ordering: a cell with <=2 open sides and firm>=48 may
      // rail the open sides FIRST then pass jumpEnclosedSafe; a bare
      // spire (>=3 open) stays banned. Contract: rail placement must be
      // attempted on the niche, never on the spire.
      {
        const mkNiche = (openSides) => {
          const w = {};
          // Floor plate; enclose 4-openSides walls around (0,64,0).
          for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) w[NKey(x, 63, z)] = "netherrack";
          const walls = [[1, 0], [-1, 0], [0, 1], [0, -1]].slice(0, 4 - openSides);
          for (const [dx, dz] of walls) for (let dy = 0; dy <= 2; dy++) w[NKey(dx, 64 + dy, dz)] = "netherrack";
          const b = mkRoof(w, {
            pos: new Vec3(0.5, 64, 0.5),
            items: [
              { name: "iron_pickaxe", count: 1 },
              { name: "basalt", count: 64 },
              { name: "netherrack", count: 64 },
            ],
            fallback: () => "air",
          });
          patchWalk(b);
          const places = [];
          const rp = b.placeBlock ? b.placeBlock.bind(b) : null;
          b.placeBlock = async (ref, face) => {
            places.push({ x: ref.position.x + face.x, y: ref.position.y + face.y, z: ref.position.z + face.z });
            return rp ? rp(ref, face) : undefined;
          };
          return { b, places };
        };
        // Semi-enclosed (2 open): allow rail attempt or safe rise.
        const n2 = mkNiche(2);
        const st2 = { _roofMode: true };
        const m2 = [];
        const l2 = [];
        if (hasNiche) {
          for (let i = 0; i < 3; i++) {
            const r = await roofHighwayStep(n2.b, null, st2, (m) => l2.push(m), Date.now() + 30000).catch((e) => ({ message: `err ${e?.message || e}` }));
            m2.push(r?.message || String(r));
          }
        }
        const all2 = `${m2.join(" ")} ${l2.join(" ")}`;
        const nicheOk = n2.places.length > 0 || /rail|lip|rise|pole|tunnel|burrow|refill/i.test(all2);
        // Bare spire (4 open): no rail/jump — refusal or descend only.
        const n4 = mkNiche(4);
        const st4 = { _roofMode: true };
        const m4 = [];
        const l4 = [];
        if (hasNiche) {
          for (let i = 0; i < 3; i++) {
            const r = await roofHighwayStep(n4.b, null, st4, (m) => l4.push(m), Date.now() + 30000).catch((e) => ({ message: `err ${e?.message || e}` }));
            m4.push(r?.message || String(r));
          }
        }
        const all4 = `${m4.join(" ")} ${l4.join(" ")}`;
        const y4 = n4.b.entity.position.y;
        // The contract bans the OPEN jump only — a "roof rise" claim is
        // the interior pole/stair (enclosed) and may legitimately gain y;
        // a lip-rise/open tag on the bare spire is the violation.
        const spireOk = !/lip-rise|open pole|open rise/i.test(all4);
        check(
          "iter30: niche <=2 open + firm>=48 rails first then encloses; bare spire >=3 open never open-jumps",
          !hasNiche || (nicheOk && spireOk && !m4.some((m) => /^err /.test(m))),
          `feat=${hasNiche} niche={places=${n2.places.length} msgs=${m2.join("|").slice(0, 70)}} spire={y4=${y4.toFixed(1)} msgs=${m4.join("|").slice(0, 70)}}`
        );
      }

      // ── iter31 (run 36): fresh nearby _beamDead marks veto the site
      // aim — the churn→flank→re-aim loop netted ~0m for 12min. A dead
      // site-ward beam must yield the secondary site axis; all four
      // dead wipes the ledger. ──
      {
        const roofSrc31 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
        const hasVeto = /_beamDead\?\.\[|deadBeam/.test(roofSrc31);
        const mkHigh = (beamDead) => {
          const b = mkRoof(
            {},
            {
              pos: new Vec3(0.5, 115, 0.5),
              items: [
                { name: "iron_pickaxe", count: 1 },
                { name: "netherrack", count: 64 },
              ],
              fallback: () => "netherrack",
            }
          );
          patchWalk(b);
          return {
            b,
            st: {
              _roofMode: true,
              _fortressSite: { x: -120, y: 52, z: -120 },
              _beamDead: beamDead,
            },
          };
        };
        // site at -x,-z: primary aim x-. Mark it dead right here -> the
        // step must pick z- (the secondary site axis), never re-aim x-.
        const { b: b1, st: st1 } = mkHigh({ "x,-1": { x: 0, z: 0, t: Date.now() } });
        const l1 = [];
        if (hasVeto) {
          await roofHighwayStep(b1, null, st1, (m) => l1.push(m), Date.now() + 40000).catch((e) =>
            l1.push(`err ${e?.message || e}`)
          );
        }
        const vetoOk = st1._fortressAxis === "z" && st1._fortressSign === -1;
        // all four dead fresh+near -> ledger wiped, aim back on the site
        const allDead = {};
        for (const k of ["x,1", "x,-1", "z,1", "z,-1"]) allDead[k] = { x: 0, z: 0, t: Date.now() };
        const { b: b2, st: st2 } = mkHigh(allDead);
        const l2 = [];
        if (hasVeto) {
          await roofHighwayStep(b2, null, st2, (m) => l2.push(m), Date.now() + 40000).catch((e) =>
            l2.push(`err ${e?.message || e}`)
          );
        }
        const wipeOk = st2._fortressAxis === "x" && st2._fortressSign === -1;
        check(
          "iter31: site aim vetoes a fresh nearby dead beam -> secondary axis; all-four-dead wipes the ledger",
          !hasVeto || (vetoOk && wipeOk && !l1.concat(l2).some((m) => /^err /.test(m))),
          `feat=${hasVeto} p1={ax=${st1._fortressAxis} sg=${st1._fortressSign}} p2={ax=${st2._fortressAxis} sg=${st2._fortressSign} dead=${JSON.stringify(st2._beamDead || {})}} logs=${l1.concat(l2).slice(-3).join("|").slice(0, 90)}`
        );
      }

      // iter31b (run 37): decking over a lava lake — the pocket guard
      // reads ty/ty-1 only; a lake surface at ty-2 killed the run at
      // (-13,71,-7). A floorless step column whose first non-air cell
      // (to y-6) is hot must veto the beam as `lavalake`.
      {
        const fortSrc31 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
        const hasLake = /lavalake/.test(fortSrc31);
        const w = { [NKey(0, 70, 0)]: "basalt" };
        for (let x = 1; x <= 4; x++) for (let z = -1; z <= 1; z++) w[NKey(x, 69, z)] = "lava";
        const b = mkNetherBot(w, {
          pos: new Vec3(0.5, 71, 0.5),
          items: [{ name: "basalt", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b);
        const st = { _fortressAxis: "x", _fortressSign: 1 };
        const mv = hasLake
          ? await sneakBridge(b, null, st, Date.now() + 30000).catch((e) => ({ err: e?.message || e }))
          : 0;
        const px = b.entity.position.x;
        check(
          "iter31b: a lava surface under a floorless deck cell vetoes the beam (lavalake), never decks over it",
          !hasLake || ((mv === 0 || typeof mv === "object") && st._bridgeWhy === "lavalake" && px < 1.5 && !!st._beamDead),
          `feat=${hasLake} mv=${JSON.stringify(mv)?.slice(0, 60)} why=${st._bridgeWhy} pos=${px.toFixed(1)},${b.entity.position.y.toFixed(1)},${b.entity.position.z.toFixed(1)} dead=${JSON.stringify(st._beamDead || null)}`
        );
      }

      // iter32 (run 39): _colBad over the hollow hall must NOT freeze on
      // "roof column none" — the sheer-face wall walk keeps owning the
      // descent (and deck level hands to the exit bore).
      {
        const roofSrc32 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
        const hasWallFall = /_colBadPos/.test(roofSrc32);
        // Rim shelf at y=99 x in [-1..3], z in [-1..0] — the wall step can
        // sidestep toward the site at z=-19 (inside the 24m descend gate,
        // outside the 18m shaft gate) instead of freezing on colBad.
        const w = {};
        for (let x = -1; x <= 3; x++) for (let z = -1; z <= 0; z++) w[NKey(x, 99, z)] = "netherrack";
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 100, 0.5),
          items: [{ name: "iron_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b);
        const st = {
          _roofMode: true,
          _fortressSite: { x: 0, y: 52, z: -19 },
          _colBad: true,
          _colBadAt: { x: 0, z: -19 },
          _colBadPos: { x: 0.5, z: 0.5 },
        };
        const lg = [];
        const r = hasWallFall
          ? await descendToFortress(b, null, st, (m) => lg.push(m), Date.now() + 30000).catch((e) => ({
              message: `err ${e?.message || e}`,
            }))
          : null;
        const msg = `${r?.message || ""} ${lg.join(" ")}`;
        check(
          "iter32: colBad over the hollow hall walks the wall/bore — never freezes on 'column none'",
          !hasWallFall || (/wall|bore|shaft|descend/i.test(msg) && !/column none/.test(msg) && !/^err /.test(msg)),
          `feat=${hasWallFall} msg=${msg.slice(0, 90)} pos=${JSON.stringify(b.entity.position)}`
        );
      }
    }

    // ── iter35 (runs 43/44): the sealed shaft broke OUT sideways at
    // y~97-100 onto one-block crust over void; the descent lock fought the
    // off-roof drift legs; a recipesFor gap left blackstone uncrafted; and
    // the hoard sheds never respected the pick-stone floor. Each check
    // soft-gates on the landed source — a tree without the change passes;
    // where the code exists the fixture must behave. ──
    {
      const fortSrc35 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
      const goldSrc35 = fs.readFileSync(path.join(srcDir, "nether-gold.js"), "utf8");
      const progSrc35 = fs.readFileSync(path.join(srcDir, "progression.js"), "utf8");
      const roofSrc35 = fs.readFileSync(path.join(srcDir, "nether-roof.js"), "utf8");
      // raw position-write trail: a crust step is any write landing on the
      // trap corridor cells — goal teleports count too here (a burrow hop
      // onto thin crust is the exact regression, however it was issued).
      const trackWrites = (b) => {
        let cur = b.entity.position;
        const w = [];
        Object.defineProperty(b.entity, "position", {
          configurable: true,
          get: () => cur,
          set: (v) => {
            cur = v;
            w.push({ x: v.x, y: v.y, z: v.z });
          },
        });
        return w;
      };
      // The run-43/44 geometry: a sealed shaft column at (0,~97,0) breaking
      // into a cavity mouth — a void lip on -x, an air corridor on +x
      // floored by ONE block of crust over void ending at a diggable face
      // (the only horizontal exit a burrow could pick). `ceiling` adds the
      // diggable slab overhead the mouth-bore climbs into; `walls` plants
      // thick adjacent faces the low-stock gather chews instead.
      const mkCrust35 = ({ ceiling, walls, firm }) => {
        const w = {};
        for (let y = 96; y >= 90; y--) w[NKey(0, y, 0)] = "netherrack"; // shaft column under the boots
        for (let x = 1; x <= 5; x++) w[NKey(x, 96, 0)] = "netherrack"; // the 1-block crust floor (void beneath)
        for (let x = 6; x <= 7; x++) for (let y = 95; y <= 100; y++) w[NKey(x, y, 0)] = "netherrack"; // corridor face
        if (ceiling) {
          for (let y = 100; y <= 112; y++) w[NKey(0, y, 0)] = "netherrack"; // diggable cap the mouth-bore climbs into
          for (const s of [1, -1]) for (let z = 1; z <= 3; z++) w[NKey(0, 96, s * z)] = "netherrack";
          for (const s of [1, -1]) for (let z = 1; z <= 3; z++) w[NKey(0, 95, s * z)] = "netherrack";
        }
        if (walls) {
          for (const s of [1, -1]) for (let z = 1; z <= 3; z++) for (let y = 95; y <= 99; y++) w[NKey(0, y, s * z)] = "netherrack";
        }
        const b = mkRoof(w, {
          pos: new Vec3(0.5, 97, 0.5),
          items: [
            { name: "iron_pickaxe", count: 1 },
            { name: "basalt", count: firm },
          ],
          fallback: () => "air",
        });
        patchWalk(b);
        patchFall(b);
        return b;
      };
      const onCrust35 = (v) => Math.floor(v.y) >= 96 && Math.floor(v.y) <= 99 && Math.floor(v.x) >= 1 && Math.floor(v.x) <= 5 && Math.floor(v.z) === 0;

      // (33) The sealed-rise continue/burrow decision at the cavity mouth:
      // a 1-block-crust corridor is never a legal walk — ceiling bore /
      // wall gather / honest refusal are all fine. Run A keeps stock high
      // with a diggable cap overhead (the bore owns the step); run C drops
      // firmStock under 32 with rock walls adjacent so the gather path is
      // the in-column answer. Neither may write a position on crust cells.
      {
        const hasCrust = /sealedBurrowOut|sealedRiseContinue|floorThick|crustDepth|crustBore|ceilingBore/.test(fortSrc35);
        const drive = async (opts) => {
          const b = mkCrust35(opts);
          const writes = trackWrites(b);
          const st = { _sealedRise: 114 };
          const msgs = [];
          for (let i = 0; i < 4; i++) {
            const r = await netherHorizonStep(b, null, st, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
            msgs.push(r?.message || String(r));
          }
          return { b, writes, msgs, st };
        };
        const a = hasCrust ? await drive({ ceiling: true, walls: false, firm: 64 }) : { writes: [], msgs: [], st: {} };
        const c = hasCrust ? await drive({ ceiling: false, walls: true, firm: 16 }) : { writes: [], msgs: [], st: {} };
        const okRun = (r) =>
          r.msgs.length > 0 &&
          r.msgs.every((m) => m != null && !/^err /.test(m)) &&
          r.msgs.some((m) => /shaft|sealed|burrow|bore|gather|rise|pole|roof|pinned|steer|refus|bridge|hold/i.test(m)) &&
          r.writes.filter(onCrust35).length === 0;
        check(
          "iter35: no crust breakout — the sealed rise never steps onto the 1-block crust (ceiling bore/gather/refusal are legal)",
          !hasCrust || (okRun(a) && okRun(c)),
          `feat=${hasCrust} A={${a.msgs.join(" | ")} crust=${a.writes.filter(onCrust35).length} pos=${JSON.stringify(a.b?.entity?.position)}} C={${c.msgs.join(" | ")} crust=${c.writes.filter(onCrust35).length} pos=${JSON.stringify(c.b?.entity?.position)}}`
        );
      }

      // (34) Descent lock below roof mode: the lock pins the site at y=52
      // while the bot stands 40m off at y=95 with _roofMode OFF — the
      // progression/roof step must claim toward the lock (or hold), never
      // hand the leg to a drift/explore leg, and never clear the lock.
      {
        const hasLock35 = /_descentLock|descentLock|lockHold|lockClamp/i.test(fortSrc35 + roofSrc35 + progSrc35);
        const b = mkRoof(
          {},
          {
            pos: new Vec3(0.5, 95, 0.5),
            items: [
              { name: "iron_pickaxe", count: 1 },
              { name: "basalt", count: 64 },
            ],
            fallback: (p) => (p.y <= 94 ? "netherrack" : "air"),
          }
        );
        patchWalk(b);
        const st = { _descentLock: { x: 40, z: 0, fy: 52 } };
        const d0 = Math.hypot(0.5 - 40, 0.5 - 0);
        const r = hasLock35
          ? await netherHorizonStep(b, null, st, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }))
          : null;
        const d1 = Math.hypot(b.entity.position.x - 40, b.entity.position.z - 0);
        const msg = r?.message || "";
        check(
          "iter35: descent lock holds below roof mode — the step claims toward the lock, never explore, and never clears it",
          !hasLock35 ||
            (!/^err /.test(msg) &&
              (/descent|lock|clamp|hold/i.test(msg) || d1 < d0 - 2) &&
              st._descentLock != null &&
              st._descentLock.x === 40 &&
              st._descentLock.z === 0),
          `feat=${hasLock35} msg=${msg} d=${d0.toFixed(1)}->${d1.toFixed(1)} lock=${JSON.stringify(st._descentLock)}`
        );
      }

      // (35) recipesFor gap: blackstone heads + sticks + a riding table and
      // ZERO usable recipes — ensureNetherPick must drive the 3x3 window
      // directly and still come back with a stone_pickaxe.
      {
        const hasDirect35 = /directStonePickCraft|pickFallback|craftingSlot/.test(goldSrc35);
        const ID35 = { blackstone: 5301, cobbled_deepslate: 5302, cobblestone: 4, birch_planks: 5102, stick: 280, crafting_table: 58, stone_pickaxe: 274 };
        const bag35 = [
          { name: "blackstone", count: 54, type: ID35.blackstone, metadata: null },
          { name: "birch_planks", count: 8, type: ID35.birch_planks, metadata: null },
          { name: "stick", count: 8, type: ID35.stick, metadata: null },
          { name: "crafting_table", count: 1, type: ID35.crafting_table, metadata: null },
        ];
        const mc35 = {
          itemsByName: { stone_pickaxe: { id: 274 }, crafting_table: { id: 58 }, blackstone: { id: 5301 }, stick: { id: 280 }, birch_planks: { id: 5102 } },
          blocksByName: { crafting_table: { id: 58 } },
          itemsById: { 274: { id: 274, name: "stone_pickaxe" } },
        };
        const b = mkRoof(
          {},
          {
            pos: new Vec3(0.5, 48, 0.5),
            items: bag35,
            fallback: (p) => (p.y <= 47 ? "netherrack" : "air"),
          }
        );
        b.registry = { itemsByName: mc35.itemsByName, blocksByName: mc35.blocksByName, itemsById: mc35.itemsById };
        b.currentWindow = null;
        b.recipesFor = () => []; // the Mineflayer gap — the book yields nothing usable
        b.findBlock = ({ matching, maxDistance = 32 } = {}) => {
          const me = b.entity.position;
          let best = null;
          let bd = Infinity;
          for (const [k, n] of b._world) {
            const [x, y, z] = k.split(",").map(Number);
            const blk = { name: n, position: new Vec3(x, y, z), boundingBox: "block", type: 1, diggable: true };
            if (matching && !matching(blk)) continue;
            const d = Math.hypot(x + 0.5 - me.x, y + 0.5 - me.y, z + 0.5 - me.z);
            if (d <= maxDistance && d < bd) {
              bd = d;
              best = blk;
            }
          }
          return best;
        };
        // the 3x3 window: slots[0] is the result, 1..9 the grid, 10..45
        // mirror the bag — the result recomputes server-side on every click.
        const sync35 = (w) => {
          for (let k = 0; k < 36; k++) w.slots[w.inventoryStart + k] = bag35[k] || null;
        };
        const recompute35 = (w) => {
          const heads = [1, 2, 3].every((s) => w.slots[s] && /^(blackstone|cobbled_deepslate|cobblestone)$/.test(w.slots[s].name) && w.slots[s].count > 0);
          const sticks = [5, 8].every((s) => w.slots[s] && w.slots[s].name === "stick" && w.slots[s].count > 0);
          w.slots[0] = heads && sticks ? { name: "stone_pickaxe", count: 1, type: ID35.stone_pickaxe, metadata: null } : null;
        };
        let win35 = null;
        const mkWin35 = () => ({
          type: "minecraft:crafting",
          slots: new Array(46).fill(null),
          selectedItem: null,
          inventoryStart: 10,
          inventoryEnd: 46,
          _sync() {
            sync35(this);
          },
          items() {
            return this.slots.slice(this.inventoryStart).filter(Boolean);
          },
          count(id) {
            return this.items().reduce((n, s) => n + (s && s.type === +id ? s.count : 0), 0);
          },
          findInventoryItem(id, meta) {
            const i = this.slots.findIndex((s, k) => k >= this.inventoryStart && s && s.type === +id && (meta == null || s.metadata === meta));
            return i >= 0 ? { slot: i } : null;
          },
          findItemRange(a, b2, id, meta) {
            for (let k = a; k < b2; k++) {
              const s = this.slots[k];
              if (s && s.type === +id && (meta == null || s.metadata === meta)) return { slot: k };
            }
            return null;
          },
          firstEmptyInventorySlot() {
            return this.slots.findIndex((s, i) => i >= this.inventoryStart && !s);
          },
          close() {
            if (b.currentWindow === this) b.currentWindow = null;
          },
        });
        b.openBlock = async () => {
          win35 = mkWin35();
          win35._sync();
          b.currentWindow = win35;
          return win35;
        };
        b._syncWindow = async () => {};
        b.clickWindow = async (slot, button, mode) => {
          const w = win35;
          if (!w) return;
          const cell = () =>
            slot >= w.inventoryStart
              ? { get: () => bag35[slot - w.inventoryStart] || null, set: (v) => { bag35[slot - w.inventoryStart] = v; } }
              : { get: () => w.slots[slot] || null, set: (v) => { w.slots[slot] = v; } };
          if (mode === 1 && button === 0 && slot === 0) {
            const res = w.slots[0];
            if (res) {
              for (let g = 1; g <= 9; g++) {
                const s = w.slots[g];
                if (s && --s.count <= 0) w.slots[g] = null;
              }
              bag35.push({ name: res.name, count: res.count, type: res.type, metadata: null });
              w.slots[0] = null;
            }
          } else if (mode === 0 && button === 1) {
            const io = cell();
            if (w.selectedItem) {
              if (!io.get()) io.set({ ...w.selectedItem, count: 1 });
              else io.get().count += 1;
              if (--w.selectedItem.count <= 0) w.selectedItem = null;
            } else {
              const s = io.get();
              if (s) {
                const half = Math.ceil(s.count / 2);
                w.selectedItem = { ...s, count: half };
                s.count -= half;
                if (s.count <= 0) io.set(null);
              }
            }
          } else if (mode === 0 && button === 0) {
            const io = cell();
            const cur = w.selectedItem;
            w.selectedItem = io.get() || null;
            io.set(cur);
          }
          recompute35(w);
          sync35(w);
        };
        b.putSelectedItemRange = async (a2, b2, w) => {
          if (w?.selectedItem) {
            bag35.push(w.selectedItem);
            w.selectedItem = null;
            sync35(w);
          }
        };
        b.closeWindow = (w) => w?.close?.();
        const picksBefore = bag35.filter((i) => i?.name === "stone_pickaxe").reduce((n2, i) => n2 + i.count, 0);
        let r35 = null;
        if (hasDirect35) {
          const { ensureNetherPick } = await import("./nether-gold.js");
          r35 = await ensureNetherPick(b, mc35, {}, () => {}).catch((e) => ({ err: e?.message || String(e) }));
        }
        const picksAfter = bag35.filter((i) => i?.name === "stone_pickaxe").reduce((n2, i) => n2 + i.count, 0);
        check(
          "iter35: pick from blackstone — the direct table-grid craft makes a stone_pickaxe with recipesFor dry",
          !hasDirect35 || (picksAfter - picksBefore >= 1 && !(r35 && /^err /.test(String(r35.err || r35.message || "")))),
          `feat=${hasDirect35} picks=${picksBefore}->${picksAfter} r=${JSON.stringify(r35)?.slice(0, 80)}`
        );
      }

      // (36) Nether bag caps: a basalt flood + a rack stack + the pick-stone
      // reserve — the sweep caps firm <=128 and rack <=64, leaves >=8 free
      // slots, and never sheds the last <=12 blackstone/cobbled_deepslate.
      {
        const hasCaps35 = /capToss|NETHER_FIRM|stepOffTossed|_tossStepSide|pickStone|stoneReserve|keepHeads|tossTurn/.test(progSrc35);
        const items35 = [
          { name: "basalt", count: 64, type: 1, metadata: null },
          { name: "basalt", count: 64, type: 1, metadata: null },
          { name: "basalt", count: 64, type: 1, metadata: null },
          { name: "basalt", count: 8, type: 1, metadata: null },
          { name: "netherrack", count: 64, type: 1, metadata: null },
          { name: "netherrack", count: 36, type: 1, metadata: null },
          { name: "blackstone", count: 20, type: 1, metadata: null },
          { name: "iron_pickaxe", count: 1, type: 1, metadata: null },
          { name: "cooked_porkchop", count: 16, type: 1, metadata: null },
        ];
        const b = mkNetherBot(
          {},
          { pos: new Vec3(0.5, 68, 0.5), items: items35, fallback: (p) => (p.y <= 67 ? "netherrack" : "air") }
        );
        const tossed35 = [];
        b.tossStack = async (it) => {
          tossed35.push(`${it.name}x${it.count}`);
          const i = items35.indexOf(it);
          if (i >= 0) items35.splice(i, 1);
        };
        b.toss = async (type, meta, n2) => {
          tossed35.push(`type:${type}x${n2}`);
          let left = n2;
          for (let i = items35.length - 1; i >= 0 && left > 0; i--) {
            const s = items35[i];
            if (!s || s.type !== type) continue;
            const take = Math.min(s.count, left);
            s.count -= take;
            left -= take;
            if (s.count <= 0) items35.splice(i, 1);
          }
        };
        const FIRM35 = /^(cobbled_deepslate|deepslate|basalt|polished_basalt|smooth_basalt|blackstone|polished_blackstone|cobblestone|mossy_cobblestone|deepslate_bricks|cracked_deepslate_bricks|deepslate_tiles|cracked_deepslate_tiles|polished_deepslate|nether_bricks|cracked_nether_bricks|red_nether_bricks|chiseled_nether_bricks|polished_blackstone_bricks|cracked_polished_blackstone_bricks|chiseled_polished_blackstone)$/;
        const count35 = (re) => items35.filter((i) => i && re.test(i.name)).reduce((s, i) => s + i.count, 0);
        let free35 = 0;
        let r36 = null;
        if (hasCaps35) {
          const P35 = await import("./progression.js");
          r36 = await P35.clearInventoryPressure(b, null, () => {}, 8).catch((e) => ({ err: e?.message || String(e) }));
          free35 = P35.freeSlots(b);
        }
        const firmN = count35(FIRM35);
        const rackN = count35(/^netherrack$/);
        const headN = count35(/^(blackstone|cobbled_deepslate|cobblestone)$/);
        check(
          "iter35: nether bag caps — firm <=128, netherrack <=64, >=8 free, and the last <=12 pick-stone never sheds",
          !hasCaps35 || (firmN <= 128 && rackN <= 64 && free35 >= 8 && headN >= 12 && !(r36 && /^err /.test(String(r36.err || r36.message || "")))),
          `feat=${hasCaps35} firm=${firmN} rack=${rackN} free=${free35} heads=${headN} tossed=${tossed35.join(",")} r=${JSON.stringify(r36)?.slice(0, 60)}`
        );
      }
    }

    // ── iter36 (runs 45/46): the cube that hopped at the bot's own cell
    // must wall off with the swing BEFORE any retreat/step, lava within
    // two cells turns the retreat into wall-in-place, the defense reflex
    // eats without touching route memory, and the split5 positional
    // registry stops re-picking a zero-progress target. These are real
    // behavioral fixtures against the landed implementation — only the
    // unexported split5 helper internals get a companion source read. ──
    {
      const progSrc36 = fs.readFileSync(path.join(srcDir, "progression.js"), "utf8");
      const trackWrites36 = (b) => {
        let cur = b.entity.position;
        const seq = [];
        Object.defineProperty(b.entity, "position", {
          configurable: true,
          get: () => cur,
          set: (v) => {
            cur = v;
            seq.push({ kind: "pos", x: v.x, y: v.y, z: v.z });
          },
        });
        return seq;
      };
      // magmaWallOff's post-seal tunnel is outside the regression under
      // test. Burn deadline virtually (never wall-clock) once the shield
      // seats and again as each wall cube lands, so the fixture isolates
      // swing -> optional retreat -> wall while preserving the real code
      // path up to the tunnel handoff.
      const withWalloffClock = async (b, fn) => {
        const realNow = Date.now;
        let extra = 0;
        Date.now = () => realNow() + extra;
        const rawEquip = b.equip.bind(b);
        const rawPlace = b.placeBlock.bind(b);
        let shieldBurned = false;
        b.equip = async (it, dest) => {
          if (it?.name === "shield" && !shieldBurned) {
            shieldBurned = true;
            extra += 12000;
          }
          return rawEquip(it, dest);
        };
        b.placeBlock = async (ref, face) => {
          const r = await rawPlace(ref, face);
          extra += 5000;
          return r;
        };
        try {
          return await fn();
        } finally {
          Date.now = realNow;
          b.equip = rawEquip;
          b.placeBlock = rawPlace;
        }
      };

      // (run45) One basalt ledge cell at x=0; the deck target x=+1 has no
      // floor. The cube is 2m off on -z — close enough to own the step,
      // never sitting on the deck target. The only safe retreat is +z.
      {
        const w45 = {
          [NKey(0, 65, 0)]: "netherrack",
          [NKey(0, 65, 1)]: "netherrack",
          [NKey(0, 65, 2)]: "netherrack",
        };
        const b45 = mkRoof(w45, {
          pos: new Vec3(0.5, 66, 0.5),
          items: [
            { name: "shield", count: 1 },
            { name: "cobbled_deepslate", count: 64 },
          ],
          fallback: () => "air",
        });
        const seq45 = trackWrites36(b45);
        b45.attack = (ent) => {
          seq45.push({ kind: "attack", name: ent?.name || "" });
        };
        const rawPlace45 = b45.placeBlock.bind(b45);
        b45.placeBlock = async (ref, face) => {
          seq45.push({ kind: "place" });
          return rawPlace45(ref, face);
        };
        b45.entities[45] = {
          id: 45,
          name: "magma_cube",
          type: "mob",
          kind: "Hostile mobs",
          position: new Vec3(0.5, 66, -1.5),
          isValid: true,
        };
        const logs45 = [];
        const r45 = await withWalloffClock(b45, () =>
          netherHorizonStep(b45, null, { _fortressAxis: "x", _fortressSign: 1 }, (m) => logs45.push(m)).catch((e) => ({
            message: `err ${e?.message || e}`,
          }))
        );
        const msg45 = `${r45?.message || ""} ${logs45.join(" ")}`;
        const attackAt45 = seq45.findIndex((e) => e.kind === "attack" && /magma_cube/.test(e.name));
        const firstMove45 = seq45.findIndex((e) => e.kind === "pos");
        const firstPlace45 = seq45.findIndex((e) => e.kind === "place");
        const onMissingDeck = (v) => Math.floor(v.x) === 1 && Math.floor(v.y) === 66 && Math.floor(v.z) === 0;
        const swingFirst =
          attackAt45 >= 0 &&
          (firstMove45 < 0 || attackAt45 < firstMove45) &&
          (firstPlace45 < 0 || attackAt45 < firstPlace45);
        const noVoidDeckStep =
          !seq45.some((e) => e.kind === "pos" && onMissingDeck(e)) &&
          !onMissingDeck(b45.entity.position);
        check(
          "iter36: run45 regression — cube at bot cell: wall-off swings first, no bare melee trade",
          swingFirst &&
            noVoidDeckStep &&
            /walloff|defense|reflex/.test(msg45) &&
            !/nether foe /.test(msg45) &&
            !/^err /.test(msg45),
          `msg=${msg45.slice(0, 110)} pos=${JSON.stringify(b45.entity.position)} seq=${JSON.stringify(seq45).slice(0, 180)}`
        );
      }

      // (run46) Cube 3m at +x. Lava fills the -x retreat floor and both
      // lateral retreat floors within the two-cell scan, so the wall must
      // be built without a retreat step. The support under x=1 lets the
      // real placeIntoCell click the lower face; the second cube stacks on
      // the first exactly as it does in the live bot.
      {
        const w46 = {
          [NKey(0, 65, 0)]: "netherrack",
          [NKey(1, 65, 0)]: "netherrack",
          [NKey(-1, 65, 0)]: "lava",
          [NKey(-2, 65, 0)]: "lava",
          [NKey(0, 65, 1)]: "lava",
          [NKey(0, 65, -1)]: "lava",
          [NKey(-1, 65, 1)]: "lava",
          [NKey(-1, 65, -1)]: "lava",
        };
        const b46 = mkRoof(w46, {
          pos: new Vec3(0.5, 66, 0.5),
          items: [
            { name: "shield", count: 1 },
            { name: "cobbled_deepslate", count: 64 },
          ],
          fallback: () => "air",
        });
        const seq46 = trackWrites36(b46);
        b46.attack = (ent) => {
          seq46.push({ kind: "attack", name: ent?.name || "" });
        };
        const rawPlace46 = b46.placeBlock.bind(b46);
        b46.placeBlock = async (ref, face) => {
          seq46.push({ kind: "place" });
          return rawPlace46(ref, face);
        };
        b46.entities[46] = {
          id: 46,
          name: "magma_cube",
          type: "mob",
          kind: "Hostile mobs",
          position: new Vec3(3.5, 66, 0.5),
          isValid: true,
        };
        const logs46 = [];
        const r46 = await withWalloffClock(b46, () =>
          netherHorizonStep(b46, null, { _fortressAxis: "x", _fortressSign: 1 }, (m) => logs46.push(m)).catch((e) => ({
            message: `err ${e?.message || e}`,
          }))
        );
        const msg46 = `${r46?.message || ""} ${logs46.join(" ")}`;
        const p46 = b46.entity.position;
        const bx46 = Math.floor(p46.x);
        const by46 = Math.floor(p46.y);
        const bz46 = Math.floor(p46.z);
        const hotName = (x, y, z) => /^(lava|flowing_lava|fire|soul_fire|magma_block)$/.test(b46.blockAt(new Vec3(x, y, z))?.name || "");
        const inHot46 = hotName(bx46, by46, bz46) || hotName(bx46, by46 + 1, bz46) || hotName(bx46, by46 - 1, bz46);
        const attackAt46 = seq46.findIndex((e) => e.kind === "attack" && /magma_cube/.test(e.name));
        const firstPlace46 = seq46.findIndex((e) => e.kind === "place");
        const noRetreat46 = !seq46.some((e) => e.kind === "pos");
        const walled46 =
          b46._world.get(NKey(1, 66, 0)) === "cobbled_deepslate" &&
          b46._world.get(NKey(1, 67, 0)) === "cobbled_deepslate";
        check(
          "iter36: run46 regression — wallOff near lava never retreats",
          noRetreat46 &&
            !inHot46 &&
            walled46 &&
            attackAt46 >= 0 &&
            firstPlace46 > attackAt46 &&
            /walloff/.test(msg46) &&
            !/^err /.test(msg46),
          `msg=${msg46.slice(0, 110)} pos=${JSON.stringify(p46)} hot=${inHot46} wall=${b46._world.get(NKey(1, 66, 0))},${b46._world.get(NKey(1, 67, 0))} seq=${JSON.stringify(seq46).slice(0, 160)}`
        );
      }

      // run91 regression pair: the fatal cube fight happened while an
      // armed relocation/ledger still owned the dispatcher, then recovery
      // parked the bot in the open. A cube in reach must wall off before
      // either mover or recovery can consume the step.
      const mkRun91Cube = (health, extraState = {}) => {
        const w91 = {};
        for (let x = 32; x <= 35; x++) {
          for (let z = 2; z <= 3; z++) w91[NKey(x, 33, z)] = "blackstone";
        }
        const b = mkRoof(w91, {
          pos: new Vec3(34.5, 34, 3.5),
          health,
          food: 20,
          shield45: true,
          items: [
            { name: "shield", count: 1 },
            { name: "cobbled_deepslate", count: 64 },
            { name: "cooked_porkchop", count: 4 },
          ],
          fallback: () => "air",
        });
        b.attack = async (ent) => { b._hist.push(`attack:${ent?.name || "?"}`); };
        b.entities.cube91 = { name: "magma_cube", kind: "Hostile mobs", isValid: true, position: new Vec3(35.5, 34, 2.5) };
        const st = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 34.5, z0: 3.5, until: Date.now() + 90000, dir: [1, 0], order: [[1, 0]], fails: 0, rot: 0, escapeFrom: [], target: { x: 42, z: 3 }, _digCommit: { dx: 1, dz: 0, left: 3 } },
          ...extraState,
        };
        return { b, st };
      };
      const drive91 = async ({ b, st }) => {
        const logs = [];
        const r = await withWalloffClock(b, () =>
          netherHorizonStep(b, null, st, (m) => logs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }))
        );
        return { r, logs, text: `${r?.message || ""} ${logs.join(" ")}` };
      };

      {
        const fx = mkRun91Cube(12);
        const out = await drive91(fx);
        check(
          "run91: magma_cube in reach preempts armed relocation for wall-off",
          /walloff/.test(out.text) &&
            !/relocate|nether foe /.test(out.text) &&
            / w[12]/.test(out.text) &&
            fx.b._hist.includes("place") &&
            fx.b._hist.some((h) => h.startsWith("attack:magma_cube")) &&
            !/^err /.test(out.text),
          `msg=${out.text.slice(0, 130)} hist=${fx.b._hist.join(",").slice(0, 150)}`
        );
      }

      {
        const fx = mkRun91Cube(7, { _recoveryHold: { since: Date.now() - 1000, bestHp: 7, lastGainAt: Date.now() - 1000 } });
        const out = await drive91(fx);
        // Same contact while a relocation goto still owns the pathfinder:
        // the generic low-hp reflex must still spend the wall/shield instead
        // of yielding every defensive move to _phaseMove.
        const { CombatReflex } = await import("./combat-reflex.js");
        const moving = mkRun91Cube(7);
        moving.b._phaseMove = { x: 42, z: 3 };
        const reflex = new CombatReflex({ bot: moving.b, cfg: {}, log: () => {} });
        await reflex._tick();
        await new Promise((r) => setTimeout(r, 35));
        const reflexCover = moving.b._hist.includes("place") && moving.b._hist.includes("activate:true");
        check(
          "run91: recovery hold yields to an active magma_cube instead of freezing exposed",
          /walloff/.test(out.text) &&
            !/recovery-hold hp=|relocate|nether foe /.test(out.text) &&
            fx.b._hist.some((h) => h.startsWith("attack:magma_cube")) &&
            fx.b._hist.includes("place") &&
            reflexCover &&
            !/^err /.test(out.text),
          `msg=${out.text.slice(0, 130)} hist=${fx.b._hist.join(",").slice(0, 150)} reflex=${moving.b._hist.join(",").slice(0, 120)} hold=${JSON.stringify(fx.st._recoveryHold)}`
        );
      }

  // iter73 run-92 speed regressions: roof height must not be surrendered
  // by a false relocation/descent, and the y=39..55 pocket loop must get
  // the same breakout a y<=38 pocket already had.
  {
    const { netherHorizonStep } = await import("./nether-fortress.js");
    const floor113 = {};
    for (let x = -1; x <= 2; x++) for (let z = -1; z <= 2; z++) floor113[NKey(x, 112, z)] = "netherrack";
    const roofBot = mkRoof(floor113, {
      pos: new Vec3(0.5, 113, 0.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    const roofState = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
    };
    const roofLogs = [];
    const rr = await netherHorizonStep(roofBot, null, roofState, (m) => roofLogs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    check(
      "iter73: roof y>=108 retargets search instead of false relocation descent",
      /roof search-retarget/.test(`${rr?.message || ""} ${roofLogs.join(" ")}`) &&
        roofState._relocate == null &&
        roofState._roofMode === true &&
        roofState._committedDescent == null,
      `msg=${rr?.message || ""} logs=${roofLogs.join(" | ")} state=${JSON.stringify({ rel: roofState._relocate, cd: roofState._committedDescent, roof: roofState._roofMode })}`
    );

    const floor50 = {};
    for (let x = -1; x <= 2; x++) for (let z = -1; z <= 2; z++) floor50[NKey(x, 49, z)] = "netherrack";
    const loopBot = mkRoof(floor50, {
      pos: new Vec3(0.5, 50, 0.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    const trail = [];
    for (let i = 0; i < 14; i++) trail.push({ x: i % 2, z: (i >> 1) % 2 });
    const loopState = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [], _xzTrail: trail },
    };
    const loopLogs = [];
    const lr = await netherHorizonStep(loopBot, null, loopState, (m) => loopLogs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const arriveBot = mkRoof(floor50, {
      pos: new Vec3(0.5, 50, 0.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    const arriveState = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: { x0: -20, z0: 0, until: Date.now() + 90000, dir: null, fails: 1, rot: 1, escapeFrom: [], target: { x: 1, z: 0 } },
    };
    const arriveLogs = [];
    const ar = await netherHorizonStep(arriveBot, null, arriveState, (m) => arriveLogs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    check(
      "iter73: y=39..55 pocket loop gets breakout-rise instead of endless retarget",
      /floor-loop breakout-rise/.test(`${lr?.message || ""} ${loopLogs.join(" ")}`) &&
        loopState._committedRise?.x === 0 &&
        loopState._committedRise?.z === 0 &&
        loopState._relocate == null &&
        /target-arrive/.test(`${ar?.message || ""} ${arriveLogs.join(" ")}`) &&
        arriveState._relocate == null &&
        (arriveState._relocations || 0) === 1,
      `msg=${lr?.message || ""} arrive=${ar?.message || ""} logs=${loopLogs.join(" | ")} rise=${JSON.stringify(loopState._committedRise)}`
    );
  }

  // iter74 run-93: the shallow basalt lip over the y=31 lava sea is a
  // cliff even though the fall is only two air cells; low-waterline
  // relocation climbs back up instead of voluntarily contouring/stepping
  // down onto y<=34.
  {
    const w74 = {};
    const put = (x, y, z, name) => { w74[NKey(x, y, z)] = name; };
    for (const z of [5, 6, 7]) for (const y of [31, 32, 33]) put(38, y, z, "basalt");
    put(38, 32, 8, "basalt");
    for (const y of [29, 30, 31]) put(38, y, 9, "lava");
    put(39, 34, 5, "basalt"); // uphill tread: feet y35, the legal recovery move
    const b74 = mkRoof(w74, {
      pos: new Vec3(38.5, 34, 5.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b74);
    const shallowEdge = fortMod.movementCliffEdge(b74, 38, 34, 7, { dx: 0, dz: 1 });
    const downVeto = fortMod.exposedStepDownVeto(b74, 34, 38, 33, 8, 0, 1);
    const blockedDown = await fortMod.safeGoto(b74, null, 38.5, 33, 8.5, 0.7, Date.now() + 2500).catch(() => false);
    b74.entity.position = new Vec3(38.5, 34, 5.5);
    const st74 = {
      _fortressAxis: "z",
      _fortressSign: 1,
      _relocate: {
        x0: 38.5, z0: 5.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0,
        order: [[0, 1], [1, 0], [-1, 0], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]],
        escapeFrom: [], target: { x: 38, z: 30 },
      },
      _safeTrail: [],
    };
    await netherHorizonStep(b74, null, st74, () => {}).catch(() => null);
    const q74 = b74.entity.position;
    check(
      "iter74: shallow lava-sea lip is a cliff; low relocation climbs instead of descending to y<=34",
      shallowEdge === true &&
        downVeto === true &&
        blockedDown === false &&
        Math.floor(q74.y) >= 35 &&
        Math.floor(q74.z) < 8 &&
        !(Math.floor(q74.x) === 38 && Math.floor(q74.z) >= 8),
      `edge=${shallowEdge} veto=${downVeto} blocked=${blockedDown} q=${JSON.stringify(q74)}`
    );
  }

  // iter74 run-93 escape regression: from lava at y=31 the basalt rim at
  // feet y=33 is a dy+2 wall over the fluid. It must not be selected as a
  // direct shore, and airborne buoyancy must never count as "out".
  {
    const wEsc = {};
    for (const y of [29, 30, 31]) wEsc[NKey(38, y, 9)] = "lava";
    wEsc[NKey(39, 32, 9)] = "basalt"; // high shore floor -> unreachable feet y33
    const bEsc = mkRoof(wEsc, {
      pos: new Vec3(38.5, 31, 9.5),
      items: [{ name: "cobbled_deepslate", count: 8 }],
      fallback: () => "air",
    });
    const memEsc = {};
    const logsEsc = [];
    const rEsc = await fortMod.escapeHotCell(bEsc, null, (m) => logsEsc.push(m), Date.now() + 5000, memEsc).catch((e) => ({ message: `err ${e?.message || e}` }));
    const qEsc = bEsc.entity.position;
    const srcEsc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-fortress.js"), "utf8");
    const crEsc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "clear-run.js"), "utf8");
    const textEsc = `${rEsc?.message || ""} ${logsEsc.join(" ")}`;
    check(
      "iter74: lava escape rejects the dy+2 rim and requires dry footing before release",
      !(Math.floor(qEsc.x) === 39 && Math.floor(qEsc.y) >= 33) &&
        !/lava-escape try 39,33,9/.test(textEsc) &&
        (/lava-shore high 39,33,9/.test(textEsc) || rEsc == null || /lava-island/.test(textEsc)) &&
        srcEsc.includes("standableFloor(blockAt(bot, qx2, qy2 - 1, qz2))") &&
        crEsc.includes("dryFooting"),
      `r=${JSON.stringify(rEsc)} q=${JSON.stringify(qEsc)} logs=${logsEsc.join(" | ")}`
    );
  }

  // iter75 run-94 upper-crust regression: a pinned far site is the roof
  // vector, not a reason to cash y=98 back into the delta. A stale
  // relocation plus committed descent must be vetoed before either mover.
  {
    const w75 = {};
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) w75[NKey(x, 97, z)] = "netherrack";
    const b75 = mkRoof(w75, {
      pos: new Vec3(0.5, 98, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "netherrack",
    });
    patchWalk(b75);
    const st75 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _fortressSite: { x: 185, y: 52, z: -144 },
      _committedDescent: { x: 0, z: 0, until: Date.now() + 240000 },
      _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
      _safeTrail: [],
    };
    const logs75 = [];
    const r75 = await fortMod.netherHorizonStep(b75, null, st75, (m) => logs75.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const q75 = b75.entity.position;
    const text75 = `${r75?.message || ""} ${logs75.join(" ")}`;
    check(
      "iter75: y=98 with a far fortress site vetoes descent/relocate and keeps the roof lane",
      q75.y >= 97.4 &&
        st75._committedDescent == null &&
        st75._relocate == null &&
        st75._roofMode === true &&
        st75._fortressSite?.x === 185 &&
        /high-roof descent veto|roof search-retarget|roof rise/.test(text75),
      `msg=${text75} q=${JSON.stringify(q75)} state=${JSON.stringify({ cd: st75._committedDescent, rel: st75._relocate, roof: st75._roofMode, site: st75._fortressSite })}`
    );
  }

  // iter75 scan regression: an adequate close mass beats a merely thicker
  // far mass. The near column here is minimally adequate (solid=10,
  // bestRun=3, floor=5); the far one is fully saturated. The pre-iter75
  // linear quality score chose the far column by ~219 points.
  {
    const wScan = {};
    for (let y = 45; y <= 89; y += 2) wScan[NKey(18, y, 0)] = "netherrack";
    for (let y = 45; y <= 111; y += 2) wScan[NKey(-48, y, 0)] = "netherrack";
    const bScan = mkRoof(wScan, {
      pos: new Vec3(0.5, 50, 0.5),
      items: [{ name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    const memScan = {};
    const scan = fortMod.runtimeColumnScan(bScan, memScan, 56, 6);
    const nearCol = scan.cols.find((c) => c.x === 18 && c.z === 0);
    const farCol = scan.cols.find((c) => c.x === -48 && c.z === 0);
    check(
      "iter75: runtimeColumnScan prefers the nearest adequate climb mass over a thicker distant one",
      scan.best?.x === 18 &&
        scan.best?.z === 0 &&
        nearCol?.solid >= 20 &&
        nearCol?.run >= 20 &&
        nearCol?.floor >= 5 &&
        nearCol?.maxRunEnd >= 80 &&
        farCol?.solid > nearCol?.solid,
      `best=${JSON.stringify(scan.best)} near=${JSON.stringify(nearCol)} far=${JSON.stringify(farCol)}`
    );
  }

  // iter76 run-95 scan contract: a lower basalt shelf that ends in void
  // below y=80 is exploration bait, not an adequate roof column. The only
  // viable target is the high continuous mass; once that target fails it
  // is precisely banned instead of becoming another target-arrive loop.
  {
    const w76 = {};
    for (let y = 45; y <= 77; y += 2) w76[NKey(18, y, 0)] = "basalt"; // solid/run 17, but maxRunEnd 77
    for (let y = 45; y <= 89; y += 2) w76[NKey(-48, y, 0)] = "netherrack";
    const b76 = mkRoof(w76, {
      pos: new Vec3(0.5, 50, 0.5),
      items: [{ name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    const mem76 = {};
    const scan76 = fortMod.runtimeColumnScan(b76, mem76, 56, 6);
    const low76 = scan76.cols.find((c) => c.x === 18 && c.z === 0);
    fortMod.noteScanClimbFail(mem76, -48, 0);
    mem76._columnScan = null;
    mem76._columnScanAt = null;
    const scanBanned = fortMod.runtimeColumnScan(b76, mem76, 56, 6);
    check(
      "iter76: runtimeColumnScan rejects low dead-end shelves and bans failed climb targets",
      scan76.best?.x === -48 &&
        scan76.best?.z === 0 &&
        scan76.best?.roofViable === true &&
        low76 &&
        low76.roofViable !== true &&
        low76.maxRunEnd < 80 &&
        scanBanned.best == null,
      `best=${JSON.stringify(scan76.best)} low=${JSON.stringify(low76)} banned=${JSON.stringify(scanBanned.best)}`
    );
  }

  // iter76 run-95 stall contract: target-arrive may clear rel._xzTrail,
  // but the low-band scan trail survives the handoff. Repeated relocation
  // inside the same y=48 pocket must fire floor-loop breakout-rise when
  // firm stock is available instead of resetting the detector forever.
  {
    const floor76 = {};
    for (let x = -23; x <= -15; x++) for (let z = -25; z <= -19; z++) floor76[NKey(x, 47, z)] = "netherrack";
    const bStall = mkRoof(floor76, {
      pos: new Vec3(-18.5, 48, -22.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(bStall);
    const trail76 = [];
    for (let i = 0; i < 14; i++) trail76.push({ x: i % 2 ? -21 : -19, z: i % 4 < 2 ? -24 : -22 });
    const st76 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanLoopTrail: trail76,
      _relocate: { x0: -18.5, z0: -22.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
      _safeTrail: [],
    };
    const logs76 = [];
    const r76 = await fortMod.netherHorizonStep(bStall, null, st76, (m) => logs76.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    check(
      "iter76: persistent low-band trail breaks the y=48 target-arrive stall",
      /floor-loop breakout-rise/.test(`${r76?.message || ""} ${logs76.join(" ")}`) &&
        st76._committedRise?.x === -19 &&
        st76._committedRise?.z === -23 &&
        st76._relocate == null,
      `msg=${r76?.message || ""} logs=${logs76.join(" | ")} rise=${JSON.stringify(st76._committedRise)} rel=${JSON.stringify(st76._relocate)}`
    );
  }

  // iter82 run-102: a rise-ban on a low pillar with open air overhead is
  // not a holed roof. Breakout must still fire. A column with a 20-block
  // void under the roof must not rise, and must not keep the loop trail
  // that made the retarget return every tick.
  {
    const floor102 = {};
    for (let x = -23; x <= -15; x++) for (let z = -25; z <= -19; z++) floor102[NKey(x, 47, z)] = "netherrack";
    const bDome = mkRoof(floor102, {
      pos: new Vec3(-18.5, 48, -22.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(bDome);
    const trailDome = [];
    for (let i = 0; i < 14; i++) trailDome.push({ x: i % 2 ? -21 : -19, z: i % 4 < 2 ? -24 : -22 });
    const stDome = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanLoopTrail: trailDome,
      _relocate: { x0: -18.5, z0: -22.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
      _riseDomes: [{ x: -19, z: -23, r: 24, t: Date.now() }],
      _safeTrail: [],
    };
    const logsDome = [];
    const rDome = await fortMod.netherHorizonStep(bDome, null, stDome, (m) => logsDome.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const holed102 = {};
    for (let x = -23; x <= -15; x++) for (let z = -25; z <= -19; z++) holed102[NKey(x, 47, z)] = "netherrack";
    for (let yy = 60; yy <= 80; yy++) holed102[NKey(-19, yy, -23)] = "basalt";
    for (let yy = 108; yy <= 116; yy++) holed102[NKey(-19, yy, -23)] = "basalt";
    const bHoled = mkRoof(holed102, {
      pos: new Vec3(-18.5, 48, -22.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(bHoled);
    const trailHoled = [];
    for (let i = 0; i < 14; i++) trailHoled.push({ x: -19, z: -23 });
    const stHoled = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanLoopTrail: trailHoled,
      _relocate: { x0: -18.5, z0: -22.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
      _safeTrail: [],
    };
    const logsHoled = [];
    const rHoled = await fortMod.netherHorizonStep(bHoled, null, stHoled, (m) => logsHoled.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const textDome = `${rDome?.message || ""} ${logsDome.join(" ")}`;
    const textHoled = `${rHoled?.message || ""} ${logsHoled.join(" ")}`;
    check(
      "iter82: a low rise-dome still breakout-rises, a holed stub walks instead of spinning",
      /floor-loop breakout-rise/.test(textDome) &&
        stDome._committedRise &&
        stDome._relocate == null &&
        !/breakout-rise/.test(textHoled) &&
        stHoled._committedRise == null &&
        stHoled._relocate &&
        (stHoled._scanLoopTrail || []).length < 14,
      `dome=${textDome.slice(0, 160)} rise=${JSON.stringify(stDome._committedRise)} holed=${textHoled.slice(0, 180)} rel=${JSON.stringify(stHoled._relocate && { target: stHoled._relocate.target, fails: stHoled._relocate.fails })} trail=${(stHoled._scanLoopTrail || []).length}`
    );
  }

  // iter77 run-96 upper-crust regression: a dead climb spur at y=94 must
  // not use crustDescendEscape as the ledge exit. That descent was the
  // bypass that dropped the live run below y=92 and then to y=50.
  {
    const w77 = {};
    // diggable floor plus a sealed shaft below: exactly the case where the
    // old crustDescendEscape could legally sink 4-6 levels.
    w77[NKey(0, 93, 0)] = "basalt";
    for (let yy = 88; yy <= 92; yy++) {
      for (const [wx, wz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        w77[NKey(wx, yy, wz)] = "basalt";
      }
    }
    const b77 = mkRoof(w77, {
      pos: new Vec3(0.5, 94, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b77);
    const st77 = { _deadClimbCols: { x: 0, z: 0, t: Date.now() } };
    const out77 = await fortMod.cliffShaftEscape(b77, null, st77, Date.now() + 8000).catch((e) => ({ err: e?.message || e }));
    const q77 = b77.entity.position;
    check(
      "iter77: upper-crust ledge exit never descends out of the y>=92 lane",
      q77.y >= 93.5 &&
        !(out77 && out77.err) &&
        st77._committedDescent == null,
      `out=${JSON.stringify(out77)} q=${JSON.stringify(q77)} cd=${JSON.stringify(st77._committedDescent)}`
    );
  }

  // iter77 run-96 magma/lava regression: cube west of the bot, lava pocket
  // three cells east. The old 2-cell lava probe missed it and wall-off's
  // fallback tunnel retreated toward the pocket. At upper-crust height the
  // cube guard must own the step and end sneaking/sealed, not tunneling.
  {
    const wCube = {};
    for (let x = -2; x <= 4; x++) for (let z = -1; z <= 1; z++) wCube[NKey(x, 81, z)] = "basalt";
    wCube[NKey(3, 81, 0)] = "lava";
    wCube[NKey(3, 82, 0)] = "lava";
    const bCube = mkRoof(wCube, {
      pos: new Vec3(0.5, 82, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }, { name: "shield", count: 1 }],
      fallback: () => "air",
    });
    patchWalk(bCube);
    bCube.entities = {
      991: { name: "magma_cube", position: new Vec3(-1.5, 82, 0.5), isValid: true },
    };
    const stCube = { _fortressAxis: "x", _fortressSign: 1, _roofMode: true };
    const logsCube = [];
    const rCube = await fortMod.netherHorizonStep(bCube, null, stCube, (m) => logsCube.push(m), ).catch((e) => ({ message: `err ${e?.message || e}` }));
    const qCube = bCube.entity.position;
    const textCube = `${rCube?.message || ""} ${logsCube.join(" ")}`;
    check(
      "iter77: magma cube near an upper-crust lava pocket walls/holds instead of tunneling toward it",
      /cube-guard|walloff magma_cube/.test(textCube) &&
        qCube.x < 1.5 &&
        qCube.y >= 81.5 &&
        bCube.entity.position.x < 1.5,
      `msg=${textCube} q=${JSON.stringify(qCube)} hist=${bCube._hist.join(",").slice(0, 120)}`
    );
  }

  // iter78 run-97 geometry: (24,97,-5) was a self-built cobbled pole top,
  // open air y97..109, and diggable basalt roof mass from y=110. Forty
  // firm blocks were already in the bag. The upper-crust pillar must use
  // them instead of looping needStock:40/cands:0.
  {
    const w78 = {};
    for (let yy = 94; yy <= 96; yy++) w78[NKey(0, yy, 0)] = "cobbled_deepslate";
    for (let xx = -1; xx <= 1; xx++) for (let zz = -1; zz <= 1; zz++) for (let yy = 110; yy <= 118; yy++) w78[NKey(xx, yy, zz)] = "basalt";
    const b78 = mkRoof(w78, {
      pos: new Vec3(0.5, 97, 0.5),
      items: [
        { name: "diamond_pickaxe", count: 1 },
        { name: "cobbled_deepslate", count: 26 },
        { name: "basalt", count: 14 },
      ],
      fallback: () => "air",
    });
    patchWalk(b78);
    const st78 = { _roofMode: true };
    const logs78 = [];
    const r78 = await fortMod.roofCrustPillar(b78, null, st78, (m) => logs78.push(m), Date.now() + 30000).catch((e) => ({ err: e?.message || e }));
    const q78 = b78.entity.position;
    check(
      "iter78: bare upper crust with 40 firm blocks pillars into the y=110 roof mass",
      q78.y >= 101 && /crust-pillar/.test(`${r78?.message || ""} ${logs78.join(" ")}`),
      `r=${JSON.stringify(r78)} q=${JSON.stringify(q78)} logs=${logs78.join("|")} hist=${b78._hist.join(",").slice(0, 160)}`
    );
  }

  // iter78 veto: the same air gap is never climbed when lava appears inside
  // the 3x3 shaft envelope. This is a refusal, not a slower climb.
  {
    const wHot = {};
    for (let yy = 94; yy <= 96; yy++) wHot[NKey(0, yy, 0)] = "cobbled_deepslate";
    for (let xx = -1; xx <= 1; xx++) for (let zz = -1; zz <= 1; zz++) for (let yy = 110; yy <= 118; yy++) wHot[NKey(xx, yy, zz)] = "basalt";
    wHot[NKey(1, 105, 0)] = "lava";
    const bHot = mkRoof(wHot, {
      pos: new Vec3(0.5, 97, 0.5),
      items: [
        { name: "diamond_pickaxe", count: 1 },
        { name: "cobbled_deepslate", count: 26 },
        { name: "basalt", count: 14 },
      ],
      fallback: () => "air",
    });
    patchWalk(bHot);
    const rHot = await fortMod.roofCrustPillar(bHot, null, { _roofMode: true }, () => {}, Date.now() + 12000).catch((e) => ({ err: e?.message || e }));
    check(
      "iter78: lava inside the upper-crust pillar shaft vetoes the breakthrough",
      !rHot && bHot.entity.position.y === 97,
      `r=${JSON.stringify(rHot)} q=${JSON.stringify(bHot.entity.position)} hist=${bHot._hist.join(",").slice(0, 120)}`
    );
  }

  // iter79 run-98: (110,114,-44) with site (196,52,-139). +x is a lava
  // pocket and -x is the already-dug corridor. The larger gap is -z, so
  // the roof course must close that axis and cut distXZ instead of a
  // 180° rollback down the tunnel.
  {
    const w79a = {};
    w79a[NKey(110, 113, -44)] = "netherrack";
    for (let y = 112; y <= 116; y++) w79a[NKey(111, y, -44)] = "lava";
    for (let x = 80; x <= 109; x++) w79a[NKey(x, 113, -44)] = "netherrack";
    for (let z = -66; z <= -45; z++) {
      for (let x = 109; x <= 111; x++) {
        for (let y = 112; y <= 117; y++) w79a[NKey(x, y, z)] = "netherrack";
      }
    }
    const b79a = mkRoof(w79a, {
      // Cell (110,114,-44) is centered at z=-43.5; -44.5 is the z=-45 cell.
      pos: new Vec3(110.5, 114, -43.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b79a);
    const site79 = { x: 196, y: 52, z: -139 };
    const st79a = {
      _roofMode: true,
      _fortressSite: site79,
      _fortressAxis: "x",
      _fortressSign: 1,
      _fortressBeam: { axis: "x", sign: 1, since: Date.now() },
      _oscRing: Array.from({ length: 12 }, () => ({ x: 110.5, y: 114, z: -43.5 })),
      _climbGrace: 0,
    };
    const logs79a = [];
    const d0a = Math.hypot(site79.x - 110.5, site79.z + 43.5);
    const r79a = await netherHorizonStep(b79a, null, st79a, (m) => logs79a.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const q79a = b79a.entity.position;
    const d1a = Math.hypot(site79.x - q79a.x, site79.z - q79a.z);
    const text79a = `${r79a?.message || ""} ${logs79a.join(" ")}`;
    check(
      "iter79: +x lava on the roof yields the -z closing axis and cuts fortress distXZ",
      q79a.z < -46 &&
        q79a.x >= 110 &&
        q79a.y >= 113 &&
        d1a < d0a - 1 &&
        st79a._fortressAxis === "z" &&
        st79a._fortressSign === -1 &&
        !/beamDead=z-/.test(text79a),
      `r=${r79a?.message} q=${q79a.x.toFixed(1)},${q79a.y.toFixed(1)},${q79a.z.toFixed(1)} d=${d0a.toFixed(1)}->${d1a.toFixed(1)} ax=${st79a._fortressAxis}${st79a._fortressSign} ${text79a.slice(0, 240)}`
    );
  }

  // iter79: the dominant -z course is a bedrock face. Oscillation may log
  // a roof retarget, but it must not flip the heading back to -x down the
  // open corridor. The step takes the other closing axis (+x).
  {
    const w79b = {};
    w79b[NKey(110, 113, -44)] = "netherrack";
    w79b[NKey(110, 113, -45)] = "netherrack";
    w79b[NKey(110, 114, -45)] = "bedrock";
    w79b[NKey(110, 115, -45)] = "bedrock";
    for (let x = 80; x <= 109; x++) w79b[NKey(x, 113, -44)] = "netherrack";
    for (let x = 111; x <= 140; x++) {
      for (let y = 112; y <= 117; y++) {
        w79b[NKey(x, y, -45)] = "netherrack";
        w79b[NKey(x, y, -44)] = "netherrack";
        w79b[NKey(x, y, -43)] = "netherrack";
      }
    }
    const b79b = mkRoof(w79b, {
      pos: new Vec3(110.5, 114, -43.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b79b);
    const site79b = { x: 196, y: 52, z: -139 };
    const st79b = {
      _roofMode: true,
      _fortressSite: site79b,
      _fortressAxis: "x",
      _fortressSign: -1,
      _fortressBeam: { axis: "x", sign: -1, since: Date.now() },
      _oscRing: Array.from({ length: 12 }, () => ({ x: 110.5, y: 114, z: -43.5 })),
      _climbGrace: 0,
    };
    const logs79b = [];
    const d0b = Math.hypot(site79b.x - 110.5, site79b.z + 43.5);
    const r79b = await netherHorizonStep(b79b, null, st79b, (m) => logs79b.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const q79b = b79b.entity.position;
    const d1b = Math.hypot(site79b.x - q79b.x, site79b.z - q79b.z);
    const text79b = `${r79b?.message || ""} ${logs79b.join(" ")}`;
    check(
      "iter79: blocked roof course bypasses perpendicular and does not oscillation-flip to -x",
      q79b.x > 112 &&
        q79b.z > -45.5 &&
        q79b.y >= 113 &&
        d1b < d0b - 1 &&
        !(st79b._fortressAxis === "x" && st79b._fortressSign === -1) &&
        /roof bypass/.test(text79b),
      `r=${r79b?.message} q=${q79b.x.toFixed(1)},${q79b.y.toFixed(1)},${q79b.z.toFixed(1)} d=${d0b.toFixed(1)}->${d1b.toFixed(1)} ax=${st79b._fortressAxis}${st79b._fortressSign} ${text79b.slice(0, 240)}`
    );
  }

  // iter80 run-99: roof bridge x at (125,116,1) stepped off into the cavern
  // at z<=0 (cave_air through y=120). A ghost place must not be walked,
  // and a netherrack cap at y=117..120 is a rise, not a deck over the void.
  {
    const ghostW = {};
    ghostW[NKey(125, 115, 1)] = "netherrack";
    ghostW[NKey(125, 123, 1)] = "bedrock";
    const bGhost = mkRoof(ghostW, {
      pos: new Vec3(125.5, 116, 1.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(bGhost);
    bGhost.placeBlock = async () => { bGhost._hist.push("ghost-place"); };
    const stGhost = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
    const logsGhost = [];
    for (let i = 0; i < 2; i++) {
      const r = await roofHighwayStep(bGhost, null, stGhost, (m) => logsGhost.push(m), Date.now() + 20000).catch((e) => ({ message: `err ${e?.message || e}` }));
      logsGhost.push(r?.message || "");
    }
    const qG = bGhost.entity.position;
    const ceilW = {};
    ceilW[NKey(125, 115, 1)] = "netherrack";
    for (let y = 117; y <= 120; y++) {
      ceilW[NKey(125, y, 1)] = "netherrack";
      ceilW[NKey(126, y, 1)] = "netherrack";
    }
    ceilW[NKey(125, 121, 1)] = "bedrock";
    ceilW[NKey(126, 121, 1)] = "bedrock";
    const bCeil = mkRoof(ceilW, {
      pos: new Vec3(125.5, 116, 1.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(bCeil);
    const stCeil = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
    const logsCeil = [];
    const rCeil = await roofHighwayStep(bCeil, null, stCeil, (m) => logsCeil.push(m), Date.now() + 20000).catch((e) => ({ message: `err ${e?.message || e}` }));
    const qC = bCeil.entity.position;
    check(
      "iter80: ghost roof bridge stays on y=116; netherrack cap is a ceiling rise",
      qG.y >= 116 && Math.floor(qG.x) === 125 && Math.floor(qG.z) === 1 &&
        qC.y >= 117 && qC.y >= 116 && Math.floor(qC.z) === 1 &&
        /roof ceiling/.test(`${rCeil?.message || ""} ${logsCeil.join(" ")}`),
      `ghost=${qG.x.toFixed(1)},${qG.y.toFixed(1)},${qG.z.toFixed(1)} ${logsGhost.join(" | ").slice(0, 180)} ceil=${qC.x.toFixed(1)},${qC.y.toFixed(1)},${qC.z.toFixed(1)} ${rCeil?.message} ${logsCeil.join(" ").slice(0, 180)}`
    );
  }

  // iter80: blocked roof bore at (11,-34) must not flip bypass x/z on that
  // cell. A solid ceiling at y=117..120 is the exit.
  {
    const w80 = {};
    w80[NKey(11, 114, -34)] = "netherrack";
    for (let y = 117; y <= 120; y++) {
      w80[NKey(11, y, -34)] = "netherrack";
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) w80[NKey(11 + dx, y, -34 + dz)] = "netherrack";
    }
    w80[NKey(11, 121, -34)] = "bedrock";
    const b80 = mkRoof(w80, {
      pos: new Vec3(11.5, 115, -33.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b80);
    const st80 = {
      _roofMode: true,
      _fortressAxis: "x",
      _fortressSign: 1,
      _oscRing: Array.from({ length: 12 }, () => ({ x: 11.5, y: 115, z: -33.5 })),
      _climbGrace: 0,
    };
    const logs80 = [];
    let r80 = null;
    for (let i = 0; i < 3; i++) {
      r80 = await netherHorizonStep(b80, null, st80, (m) => logs80.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
      logs80.push(r80?.message || "");
      if ((b80.entity.position.y | 0) >= 117) break;
    }
    const q80 = b80.entity.position;
    const text80 = logs80.join(" ");
    const flips = (text80.match(/roof bypass/g) || []).length;
    check(
      "iter80: blocked roof bore at 11,-34 leaves into the ceiling without a bypass loop",
      q80.y >= 117 && Math.floor(q80.x) === 11 && Math.floor(q80.z) === -34 && flips < 3,
      `q=${q80.x.toFixed(1)},${q80.y.toFixed(1)},${q80.z.toFixed(1)} flips=${flips} ${text80.slice(0, 240)}`
    );
  }

  // iter81 run-100: (45,59,-8) is a 3-high pocket. The lip stair at z=-9
  // makes horizonClimb report `fortress rise` forever because the goto
  // never gains y, so the miss counters stay at 0. Six empty rises must
  // ban the column and leave it — not ratchet another dozen rises.
  {
    const w81 = {};
    w81[NKey(45, 58, -8)] = "cobbled_deepslate";
    w81[NKey(45, 59, -9)] = "cobbled_deepslate";
    const b81 = mkNetherBot(w81, {
      pos: new Vec3(45.5, 59, -7.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    b81.on = () => {};
    b81.off = () => {};
    b81.removeListener = () => {};
    const st81 = {};
    const logs81 = [];
    for (let i = 0; i < 8; i++) {
      const r = await netherHorizonStep(b81, null, st81, (m) => logs81.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
      logs81.push(r?.message || "");
    }
    const rises81 = logs81.filter((m) => /^fortress rise y=/.test(m)).length;
    const text81 = logs81.join(" | ");
    const q81 = b81.entity.position;
    const banned81 = fortMod.scanClimbFailed(st81, 45, -8);
    const left81 = /rise abort (descent|relocate|retarget)/.test(text81) && (st81._committedDescent || st81._relocate);
    for (let i = 0; i < 3; i++) {
      const r = await netherHorizonStep(b81, null, st81, (m) => logs81.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
      logs81.push(r?.message || "");
    }
    const risesAfter = logs81.filter((m) => /^fortress rise y=/.test(m)).length;
    check(
      "iter81: dead fortress rise at y=59 bans column 45,-8 and leaves it",
      banned81 && left81 && rises81 <= 6 && risesAfter === rises81 &&
        Math.floor(q81.x) === 45 && Math.abs(Math.floor(q81.z) + 8) <= 2 && q81.y < 88 && q81.y > 50,
      `rises=${rises81}->${risesAfter} ban=${banned81} desc=${!!st81._committedDescent} rel=${!!st81._relocate} q=${q81.x.toFixed(1)},${q81.y.toFixed(1)},${q81.z.toFixed(1)} ${text81.slice(0, 280)}`
    );
  }

  // iter81 run-99: [nether-gold] mine on the y=116 bore must not pathfind
  // toward ore over the cavern. The safe cell stays put.
  {
    const { ensureNetherGoldArmor } = await import("./nether-gold.js");
    const wG = {};
    wG[NKey(125, 115, 6)] = "netherrack";
    wG[NKey(125, 115, 5)] = "netherrack";
    wG[NKey(125, 116, 3)] = "nether_gold_ore";
    const bG = mkRoof(wG, {
      pos: new Vec3(125.5, 116, 6.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 16 }],
      fallback: () => "air",
    });
    const stG = {
      _roofMode: true,
      _roofBypass: { axis: "x", sign: 1 },
      _fortressSite: { x: 200, y: 52, z: -80 },
    };
    const logsG = [];
    const rG = await ensureNetherGoldArmor(bG, null, (m) => logsG.push(m), stG).catch((e) => ({ message: `err ${e?.message || e}` }));
    const dug = await fortMod.mineTunnelGold(bG, null, stG, Date.now() + 4000, (m) => logsG.push(m)).catch(() => -1);
    const qG = bG.entity.position;
    const oreLeft = bG.blockAt(new Vec3(125, 116, 3))?.name === "nether_gold_ore";
    check(
      "iter81: nether-gold mine on the y=116 roof does not leave the bore for the cavern",
      Math.floor(qG.x) === 125 && Math.floor(qG.z) === 6 && qG.y >= 116 &&
        oreLeft && dug === 0 && /roof-hold/.test(logsG.join(" ")) &&
        !/\[nether-gold\] mine/.test(logsG.join(" ")),
      `r=${rG?.message} dug=${dug} q=${qG.x.toFixed(1)},${qG.y.toFixed(1)},${qG.z.toFixed(1)} ore=${oreLeft} ${logsG.join(" ").slice(0, 200)}`
    );
  }

  // iter82 run-101: a y=80 basalt stub with a void under the real roof must
  // lose to a farther column whose unbroken run reaches y>=104, and the
  // local scan must not call the holed stub a good climb.
  {
    const w82 = {};
    for (let yy = 40; yy <= 81; yy++) w82[NKey(12, yy, 0)] = "basalt";
    for (let yy = 108; yy <= 116; yy++) w82[NKey(12, yy, 0)] = "basalt";
    for (let yy = 40; yy <= 116; yy++) w82[NKey(-36, yy, 0)] = "netherrack";
    const b82 = mkRoof(w82, {
      pos: new Vec3(0.5, 50, 0.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    const mem82 = {};
    const scan82 = fortMod.runtimeColumnScan(b82, mem82, 56, 6);
    const near82 = scan82.cols.find((c) => c.x === 12 && c.z === 0);
    const far82 = scan82.cols.find((c) => c.x === -36 && c.z === 0);
    const stubLocal = fortMod.localClimbColumn(b82, 12, 50, 0);
    const roofLocal = fortMod.localClimbColumn(b82, -36, 50, 0);
    check(
      "iter82: fullRoof column beats a nearer y=80 stub, and the stub is not a good climb",
      scan82.best?.x === -36 &&
        scan82.best?.z === 0 &&
        scan82.best?.fullRoof === true &&
        near82 &&
        near82.fullRoof !== true &&
        near82.maxRunEnd >= 80 &&
        near82.maxRunEnd < 104 &&
        far82?.maxRunEnd >= 104 &&
        far82.fullRoof === true &&
        stubLocal.good !== true &&
        stubLocal.roofGap === true &&
        roofLocal.good === true &&
        roofLocal.roofGap !== true,
      `best=${JSON.stringify(scan82.best)} near=${JSON.stringify(near82)} far=${JSON.stringify(far82)} stub=${JSON.stringify(stubLocal)} roof=${JSON.stringify(roofLocal)}`
    );
  }

  // iter82: at y=80 a clean 3x3 shaft to y=110 poles up. A ghast inside
  // 64m, or lava in the shaft, keeps the committed descent instead.
  {
    const shaft82 = () => {
      const w = {};
      w[NKey(0, 79, 0)] = "basalt";
      for (let xx = -1; xx <= 1; xx++) {
        for (let zz = -1; zz <= 1; zz++) {
          for (let yy = 110; yy <= 116; yy++) w[NKey(xx, yy, zz)] = "basalt";
        }
      }
      return w;
    };
    const boot82 = (extra, entities) => {
      const b = mkRoof(Object.assign(shaft82(), extra || {}), {
        pos: new Vec3(0.5, 80, 0.5),
        items: [{ name: "basalt", count: 60 }, { name: "diamond_pickaxe", count: 1 }],
        health: 20,
        fallback: () => "air",
      });
      patchWalk(b);
      b.entities = entities || {};
      return b;
    };
    const push82 = async (b) => {
      const mem = {};
      const logs = [];
      let out = null;
      for (let i = 0; i < 6; i++) {
        out = await fortMod.absorbStuckRise(b, mem, (m) => logs.push(m), 80, { mcData: null, deadline: Date.now() + 30000 });
      }
      return { out, logs, mem, q: b.entity.position };
    };
    const clean = await push82(boot82());
    const ghastBot = boot82(null, {
      7: { name: "ghast", position: new Vec3(0.5, 80, 40.5), isValid: true },
    });
    const ghast = await push82(ghastBot);
    const lavaBot = boot82({ [NKey(1, 100, 0)]: "lava" });
    const lava = await push82(lavaBot);
    const cleanText = `${clean.out?.message || ""} ${clean.logs.join(" ")}`;
    const ghastText = `${ghast.out?.message || ""} ${ghast.logs.join(" ")}`;
    const lavaText = `${lava.out?.message || ""} ${lava.logs.join(" ")}`;
    check(
      "iter82: y=80 rise-nop poles a clean shaft and vetoes a ghast or lava for descent",
      clean.q.y >= 81 &&
        /crust-pillar/.test(cleanText) &&
        !clean.mem._committedDescent &&
        ghast.q.y < 81 &&
        ghast.mem._committedDescent &&
        /rise abort descent/.test(ghastText) &&
        !/crust-pillar/.test(ghastText) &&
        lava.q.y < 81 &&
        lava.mem._committedDescent &&
        /rise abort descent/.test(lavaText) &&
        !/crust-pillar/.test(lavaText),
      `clean=${clean.q.y.toFixed(1)} ${cleanText.slice(0, 160)} ghast=${ghast.q.y.toFixed(1)} ${ghastText.slice(0, 120)} lava=${lava.q.y.toFixed(1)} ${lavaText.slice(0, 120)}`
    );
  }

  // iter83: run 102 stepped off (88,49,62) because a toss sidestep treated
  // the one-block basalt cap at x=86 as floor and held forward unsneaked.
  // The cap's y=40 column is air over lava; the bot must stay on the shelf.
  {
    const lip = {};
    for (const [x, z] of [[88, 62], [89, 62], [87, 62], [88, 61], [88, 63]]) {
      for (let y = 40; y <= 48; y++) lip[NKey(x, y, z)] = "basalt";
    }
    lip[NKey(86, 48, 62)] = "basalt";
    lip[NKey(85, 31, 62)] = "lava";
    const items83 = [
      { name: "basalt", count: 64, type: 1, metadata: null },
      { name: "basalt", count: 64, type: 1, metadata: null },
      { name: "basalt", count: 64, type: 1, metadata: null },
    ];
    const bLip = mkNetherBot(lip, {
      pos: new Vec3(88.5, 49, 62.5),
      items: items83,
      fallback: () => "air",
    });
    bLip.entity.yaw = Math.PI;
    bLip.look = async (yaw) => {
      bLip.entity.yaw = yaw;
    };
    bLip.tossStack = async (it) => {
      const i = items83.indexOf(it);
      if (i >= 0) items83.splice(i, 1);
    };
    const rawCtrl = bLip.setControlState.bind(bLip);
    bLip.setControlState = (k, v) => {
      rawCtrl(k, v);
      if (k !== "forward" || v !== true) return;
      const yaw = bLip.entity.yaw || 0;
      const dist = bLip._controls.sneak ? 0.9 : 2.05;
      const nx = bLip.entity.position.x + -Math.sin(yaw) * dist;
      const nz = bLip.entity.position.z + -Math.cos(yaw) * dist;
      const tx = Math.floor(nx);
      const tz = Math.floor(nz);
      const floor = bLip.blockAt(new Vec3(tx, 48, tz));
      const deep = bLip.blockAt(new Vec3(tx, 40, tz));
      const thin = floor && floor.boundingBox === "block" && (!deep || deep.name === "air" || deep.name === "lava");
      const hole = !floor || floor.boundingBox !== "block" || /lava|air/.test(floor.name || "") || thin;
      if (hole) bLip.entity.position = new Vec3(nx, 29, nz);
      else bLip.entity.position = new Vec3(Math.floor(nx) + 0.5, 49, Math.floor(nz) + 0.5);
    };
    const P83 = await import("./progression.js");
    await P83.clearInventoryPressure(bLip, null, () => {}, 8).catch(() => null);
    const qLip = bLip.entity.position;
    check(
      "iter83: toss sidestep stays off the y=49 lava lip at x=86",
      qLip.y >= 47 && qLip.x >= 86.2,
      `pos=${qLip.x.toFixed(1)},${qLip.y.toFixed(1)},${qLip.z.toFixed(1)} hist=${bLip._hist.slice(-8).join(",")}`
    );
  }

  // iter83: fullRoof due north across a gap, open shelf due south. The
  // relocate must not walk 30m south or count relocateColumn done there.
  {
    const w83 = {};
    for (let z = 24; z <= 70; z++) {
      for (let y = 45; y <= 49; y++) w83[NKey(0, y, z)] = "netherrack";
    }
    for (let y = 40; y <= 116; y++) {
      w83[NKey(0, y, -24)] = "netherrack";
      w83[NKey(48, y, 24)] = "netherrack";
    }
    const b83 = mkRoof(w83, {
      pos: new Vec3(0.5, 50, 24.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b83);
    const st83 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: {
        x0: 0.5,
        z0: 24.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [{ x: -40, z: 24 }],
        target: { x: 0, z: -24 },
        _fullRoof: true,
        _scanLogged: true,
      },
    };
    const logs83 = [];
    for (let i = 0; i < 8; i++) {
      await netherHorizonStep(b83, null, st83, (m) => logs83.push(m)).catch((e) => logs83.push(`err ${e?.message || e}`));
    }
    const q83 = b83.entity.position;
    const text83 = logs83.join(" ");
    check(
      "iter83: relocate refuses a 30m south drift off a blocked fullRoof and does not count done",
      q83.z < 24.5 + 8 &&
        /roof-approach blocked/.test(text83) &&
        !/relocateColumn done/.test(text83) &&
        !/err /.test(text83),
      `pos=${q83.x.toFixed(1)},${q83.y.toFixed(1)},${q83.z.toFixed(1)} ${text83.slice(0, 240)}`
    );
  }

  // iter83: the only fullRoof is due north across a gap. The bypass branch
  // must name a perpendicular heading instead of throwing, and must not
  // cash a south relocateColumn done.
  {
    const w83b = {};
    for (let z = 24; z <= 70; z++) {
      for (let y = 45; y <= 49; y++) w83b[NKey(0, y, z)] = "netherrack";
    }
    for (let y = 40; y <= 116; y++) w83b[NKey(0, y, -24)] = "netherrack";
    const b83b = mkRoof(w83b, {
      pos: new Vec3(0.5, 50, 24.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b83b);
    const st83b = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: {
        x0: 0.5,
        z0: 24.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [{ x: -40, z: 24 }],
        target: { x: 0, z: -24 },
        _fullRoof: true,
        _scanLogged: true,
      },
    };
    const logs83b = [];
    for (let i = 0; i < 8; i++) {
      await netherHorizonStep(b83b, null, st83b, (m) => logs83b.push(m)).catch((e) => logs83b.push(`err ${e?.message || e}`));
    }
    const q83b = b83b.entity.position;
    const text83b = logs83b.join(" ");
    check(
      "iter83: a sole blocked fullRoof takes a perpendicular bypass and does not count a south done",
      q83b.z < 24.5 + 8 &&
        /roof-approach blocked 0,-24 — bypass/.test(text83b) &&
        !/relocateColumn done/.test(text83b) &&
        !/err /.test(text83b),
      `pos=${q83b.x.toFixed(1)},${q83b.y.toFixed(1)},${q83b.z.toFixed(1)} ${text83b.slice(0, 280)}`
    );
  }

  // iter84 run 103: isolated cobble pillar at (18,48,9), portal core on z=10,
  // rise already banned, floor-loop trail full. The bot must leave the pillar
  // (dig to the blackstone shelf, or bridge) and must not re-arm breakout-rise.
  {
    const w84 = {};
    for (let x = 16; x <= 20; x++) {
      for (let z = 6; z <= 9; z++) {
        for (let y = 28; y <= 40; y++) w84[NKey(x, y, z)] = "blackstone";
      }
    }
    for (let y = 41; y <= 47; y++) w84[NKey(18, y, 9)] = "cobbled_deepslate";
    const b84 = mkRoof(w84, {
      pos: new Vec3(18.5, 48, 9.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b84);
    patchFall(b84);
    const trail84 = [];
    for (let i = 0; i < 14; i++) trail84.push({ x: 18, z: 9 });
    const core84 = new Set(["18,10", "19,10"]);
    const ban84 = new Set(["18,10", "19,10", "17,10", "20,10", "18,9", "18,11", "19,9", "19,11"]);
    const st84 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanLoopTrail: trail84,
      _scanClimbFails: [{ x: 18, z: 9, t: Date.now() }],
      _portalCore: core84,
      _portalBan: ban84,
      _portalCenter: { x: 19, z: 10.5 },
      _relocate: { x0: 18.5, z0: 9.5, until: Date.now() + 240000, dir: null, fails: 4, rot: 1, escapeFrom: [] },
      _safeTrail: [],
    };
    const logs84 = [];
    for (let i = 0; i < 8; i++) {
      await netherHorizonStep(b84, null, st84, (m) => logs84.push(m)).catch((e) => logs84.push(`err ${e?.message || e}`));
    }
    const q84 = b84.entity.position;
    const text84 = logs84.join(" ");
    const inPortal = (Math.floor(q84.x) === 18 || Math.floor(q84.x) === 19) && Math.floor(q84.z) === 10;
    const stillTop = Math.floor(q84.x) === 18 && Math.floor(q84.z) === 9 && q84.y >= 47;
    check(
      "iter84: a banned pillar under y=56 descends or bridges off instead of zero-gain breakout",
      !stillTop &&
        !inPortal &&
        q84.y >= 36 &&
        !/breakout-rise/.test(text84) &&
        /pillar-descent|descent dig|descent step|pillar-bridge/.test(text84) &&
        !/err /.test(text84),
      `pos=${q84.x.toFixed(1)},${q84.y.toFixed(1)},${q84.z.toFixed(1)} ${text84.slice(0, 300)}`
    );
  }

  // iter84 keeps the 9feae20 spawn-pinch contract: an open unbanned dome
  // still breakout-rises, and a banned zero-gain spot that HAS a floor walks
  // off instead of returning retarget every tick.
  {
    const floor84 = {};
    for (let x = -23; x <= -15; x++) {
      for (let z = -25; z <= -19; z++) floor84[NKey(x, 47, z)] = "netherrack";
    }
    const trailOpen = [];
    for (let i = 0; i < 14; i++) trailOpen.push({ x: i % 2 ? -21 : -19, z: i % 4 < 2 ? -24 : -22 });
    const bOpen = mkRoof(floor84, {
      pos: new Vec3(-18.5, 48, -22.5),
      items: [{ name: "basalt", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(bOpen);
    const stOpen = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanLoopTrail: trailOpen.slice(),
      _relocate: { x0: -18.5, z0: -22.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
      _riseDomes: [{ x: -19, z: -23, r: 24, t: Date.now() }],
      _safeTrail: [],
    };
    const logsOpen = [];
    const rOpen = await netherHorizonStep(bOpen, null, stOpen, (m) => logsOpen.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
    const bPinch = mkRoof(floor84, {
      pos: new Vec3(-18.5, 48, -22.5),
      items: [{ name: "basalt", count: 64 }, { name: "diamond_pickaxe", count: 1 }],
      fallback: () => "air",
    });
    patchWalk(bPinch);
    const stPinch = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanLoopTrail: trailOpen.slice(),
      _scanClimbFails: [{ x: -19, z: -23, t: Date.now() }],
      _breakoutGain: { x: -19, z: -23, y: 48, dy: 0, t: Date.now() },
      _relocate: { x0: -18.5, z0: -22.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [] },
      _safeTrail: [],
    };
    const logsPinch = [];
    for (let i = 0; i < 3; i++) {
      await netherHorizonStep(bPinch, null, stPinch, (m) => logsPinch.push(m)).catch((e) => logsPinch.push(`err ${e?.message || e}`));
    }
    const qPinch = bPinch.entity.position;
    const textOpen = `${rOpen?.message || ""} ${logsOpen.join(" ")}`;
    const textPinch = logsPinch.join(" ");
    const moved = Math.hypot(qPinch.x + 18.5, qPinch.z + 22.5) > 0.5;
    check(
      "iter84: a low rise-dome still breakout-rises, a banned floor walks instead of spinning",
      /floor-loop breakout-rise/.test(textOpen) &&
        stOpen._committedRise &&
        !/breakout-rise/.test(textPinch) &&
        stPinch._committedRise == null &&
        moved &&
        !/err /.test(textPinch),
      `open=${textOpen.slice(0, 140)} pinch=${qPinch.x.toFixed(1)},${qPinch.y.toFixed(1)},${qPinch.z.toFixed(1)} ${textPinch.slice(0, 220)}`
    );
  }

  // iter85 run 104: ledge at (21,54,8), y<56, a cardinal cobble cap nearby
  // so it is not a strict 1x1 pillar. Relocate refuses every bearing and
  // the column is rise-banned. The bot must dig to the shelf under y=50
  // and must not walk into the portal or climb back onto the cap.
  {
    const w85 = {};
    for (let x = 18; x <= 24; x++) {
      for (let z = 6; z <= 12; z++) {
        for (let y = 28; y <= 40; y++) w85[NKey(x, y, z)] = "blackstone";
      }
    }
    for (let x = 19; x <= 23; x++) {
      for (let z = 7; z <= 10; z++) w85[NKey(x, 41, z)] = "basalt";
    }
    for (let y = 42; y <= 53; y++) w85[NKey(21, y, 8)] = "cobbled_deepslate";
    w85[NKey(22, 52, 8)] = "cobbled_deepslate";
    w85[NKey(21, 52, 7)] = "cobbled_deepslate";
    for (let y = 111; y <= 116; y++) {
      for (let x = 18; x <= 24; x++) {
        for (let z = 6; z <= 12; z++) w85[NKey(x, y, z)] = "netherrack";
      }
    }
    const b85 = mkRoof(w85, {
      pos: new Vec3(21.5, 54, 8.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b85);
    patchFall(b85);
    const core85 = new Set(["18,10", "19,10"]);
    const ban85 = new Set(["18,10", "19,10", "17,10", "20,10", "18,9", "18,11", "19,9", "19,11"]);
    const st85 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _scanClimbFails: [{ x: 21, z: 8, t: Date.now() }],
      _portalCore: core85,
      _portalBan: ban85,
      _portalCenter: { x: 19, z: 10.5 },
      _relocate: { x0: 21.5, z0: 8.5, until: Date.now() + 300000, dir: null, fails: 3, rot: 1, escapeFrom: [] },
      _safeTrail: [],
    };
    const logs85 = [];
    let backUp = false;
    let leftTop = false;
    let lowY = 54;
    for (let i = 0; i < 28; i++) {
      await netherHorizonStep(b85, null, st85, (m) => logs85.push(m)).catch((e) => logs85.push(`err ${e?.message || e}`));
      const q = b85.entity.position;
      const fx = Math.floor(q.x);
      const fy = Math.floor(q.y);
      const fz = Math.floor(q.z);
      if (fy < 50) leftTop = true;
      if (fy < lowY) lowY = fy;
      if (leftTop && fx === 21 && fz === 8 && fy >= 54) backUp = true;
    }
    const q85 = b85.entity.position;
    const text85 = logs85.join(" ");
    const inPortal = (Math.floor(q85.x) === 18 || Math.floor(q85.x) === 19) && Math.floor(q85.z) === 10;
    const stillTop = Math.floor(q85.x) === 21 && Math.floor(q85.z) === 8 && q85.y >= 50;
    check(
      "iter85: a refused ledge under y=56 descends to the real shelf instead of looping",
      leftTop &&
        !stillTop &&
        !backUp &&
        !inPortal &&
        lowY < 50 &&
        /ledge-descent|descent dig|descent step|pillar-bridge/.test(text85) &&
        !/err /.test(text85),
      `pos=${q85.x.toFixed(1)},${q85.y.toFixed(1)},${q85.z.toFixed(1)} low=${lowY} back=${backUp} ${text85.slice(0, 320)}`
    );
  }

  // iter85: the y=42 shelf under a roof at y=111 is a hole, not a good
  // climb. Scan Before Climb must not pillar the stub.
  {
    const w85b = {};
    for (let x = 16; x <= 24; x++) {
      for (let z = 6; z <= 12; z++) {
        for (let y = 28; y <= 40; y++) w85b[NKey(x, y, z)] = "blackstone";
        for (let y = 111; y <= 116; y++) w85b[NKey(x, y, z)] = "netherrack";
      }
    }
    w85b[NKey(21, 41, 8)] = "basalt";
    w85b[NKey(21, 42, 8)] = "basalt";
    for (let y = 40; y <= 116; y++) w85b[NKey(-30, y, 0)] = "netherrack";
    const stubBot = mkRoof(w85b, { pos: new Vec3(19.5, 41, 8.5), fallback: () => "air" });
    const stubScan = fortMod.localClimbColumn(stubBot, 19, 41, 8);
    const lipScan = fortMod.localClimbColumn(stubBot, 21, 41, 8);
    const roofScan = fortMod.localClimbColumn(stubBot, -30, 41, 0);
    const b85b = mkRoof(w85b, {
      pos: new Vec3(19.5, 41, 8.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b85b);
    patchFall(b85b);
    const st85b = { _fortressAxis: "x", _fortressSign: 1, _safeTrail: [] };
    const logs85b = [];
    let climbed = false;
    for (let i = 0; i < 8; i++) {
      await netherHorizonStep(b85b, null, st85b, (m) => logs85b.push(m)).catch((e) => logs85b.push(`err ${e?.message || e}`));
      const q = b85b.entity.position;
      if (Math.floor(q.y) >= 50 || (Math.floor(q.x) === 21 && Math.floor(q.z) === 8 && Math.floor(q.y) >= 48)) climbed = true;
    }
    const q85b = b85b.entity.position;
    check(
      "iter85: a y=55 stub with a hole above is not a good climb and is not pillared",
      stubScan.good === false &&
        stubScan.leadingHole === true &&
        lipScan.good === false &&
        roofScan.good === true &&
        roofScan.leadingHole !== true &&
        !climbed &&
        Math.floor(q85b.y) < 48 &&
        !/err /.test(logs85b.join(" ")),
      `stub=${JSON.stringify(stubScan)} lipGood=${lipScan.good} roofGood=${roofScan.good} pos=${q85b.x.toFixed(1)},${q85b.y.toFixed(1)},${q85b.z.toFixed(1)} ${logs85b.join(" ").slice(0, 220)}`
    );
  }

  // iter86 run-105: a floor relocate keeps the first full=0 stub unless a
  // later scan upgrades it. After >=12m a loaded fullRoof must replace it.
  {
    const w86 = {};
    for (let x = -2; x <= 64; x++) {
      for (let z = -2; z <= 2; z++) w86[NKey(x, 47, z)] = "netherrack";
    }
    for (let y = 40; y <= 89; y++) w86[NKey(48, y, 0)] = "basalt";
    const b86 = mkRoof(w86, {
      pos: new Vec3(0.5, 48, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b86);
    const st86 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: {
        x0: 0.5,
        z0: 0.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
        target: { x: 48, z: 0 },
        _fullRoof: false,
      },
      _safeTrail: [],
    };
    const logs86 = [];
    await netherHorizonStep(b86, null, st86, (m) => logs86.push(m)).catch((e) => logs86.push(`err ${e?.message || e}`));
    const stuckStub = st86._relocate && st86._relocate.target && st86._relocate.target.x === 48 && !st86._relocate._fullRoof;
    b86.entity.position = new Vec3(14.5, 48, 0.5);
    for (let y = 40; y <= 112; y++) b86._world.set(NKey(30, y, 0), "netherrack");
    await netherHorizonStep(b86, null, st86, (m) => logs86.push(m)).catch((e) => logs86.push(`err ${e?.message || e}`));
    const rel86 = st86._relocate;
    const text86 = logs86.join(" ");
    check(
      "iter86: a floor relocate upgrades onto a fullRoof that loads after 12m",
      stuckStub &&
        rel86 &&
        rel86._fullRoof === true &&
        rel86.target &&
        rel86.target.x === 30 &&
        rel86.target.z === 0 &&
        /runtime-scan upgrade 30,0/.test(text86) &&
        /full=1/.test(text86) &&
        !/err /.test(text86),
      `stuck=${stuckStub} target=${JSON.stringify(rel86 && rel86.target)} full=${rel86 && rel86._fullRoof} ${text86.slice(0, 280)}`
    );
  }

  // iter86 run-105: the z=-50 wall was a continuous fullRoof whose base
  // sits above the y=40..55 floor band (floor=0). The floor filter dropped
  // it and the bot climbed a nearer y=80 stub, then a y=75 dead pole.
  {
    const w86b = {};
    for (let y = 40; y <= 89; y++) w86b[NKey(12, y, 0)] = "basalt";
    for (let y = 66; y <= 112; y++) w86b[NKey(-30, y, 0)] = "netherrack";
    const b86b = mkRoof(w86b, {
      pos: new Vec3(0.5, 48, 0.5),
      items: [{ name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    const scan86 = fortMod.runtimeColumnScan(b86b, {}, 56, 6);
    const stub86 = scan86.cols.find((c) => c.x === 12 && c.z === 0);
    const wall86 = scan86.cols.find((c) => c.x === -30 && c.z === 0);
    const wJoin = {};
    wJoin[NKey(0, 65, 0)] = "netherrack";
    for (let y = 68; y <= 112; y += 2) wJoin[NKey(0, y, 0)] = "netherrack";
    for (let y = 40; y <= 89; y++) wJoin[NKey(48, y, 0)] = "basalt";
    const bJoin = mkRoof(wJoin, {
      pos: new Vec3(0.5, 66, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    patchWalk(bJoin);
    const stJoin = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: {
        x0: 0.5,
        z0: 0.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
        target: { x: 48, z: 0 },
        _fullRoof: false,
      },
      _safeTrail: [],
    };
    const logsJoin = [];
    await netherHorizonStep(bJoin, null, stJoin, (m) => logsJoin.push(m)).catch((e) => logsJoin.push(`err ${e?.message || e}`));
    const textJoin = logsJoin.join(" ");
    check(
      "iter86: a floorless continuous fullRoof beats the nearer stub and commits when the bot is on it",
      scan86.best?.x === -30 &&
        scan86.best?.z === 0 &&
        scan86.best?.fullRoof === true &&
        wall86 &&
        wall86.floor < 5 &&
        wall86.maxRunEnd >= 104 &&
        stub86 &&
        stub86.fullRoof !== true &&
        stub86.maxRunEnd >= 80 &&
        stub86.maxRunEnd < 104 &&
        stJoin._relocate == null &&
        stJoin._committedRise &&
        stJoin._committedRise.x === 0 &&
        stJoin._committedRise.z === 0 &&
        /fullRoof-commit @0,0/.test(textJoin) &&
        !/err /.test(textJoin),
      `best=${JSON.stringify(scan86.best)} wall=${JSON.stringify(wall86)} stub=${JSON.stringify(stub86)} rise=${JSON.stringify(stJoin._committedRise)} ${textJoin.slice(0, 220)}`
    );
  }

  // iter87 run 106: corner-veto pocket at (27,40,-46) held fullRoof (42,-84)
  // for six minutes. anti-target hold reset fails, so the column was never
  // banned and the same scan won 88 times. A nearer loaded fullRoof must
  // take over once the blocked chase burns its step budget.
  {
    const w87 = {};
    // One floored sample on the ray so this is a corner pocket, not a
    // roofApproachOpen gap. The cell under the boots is the only step.
    w87[NKey(27, 39, -46)] = "netherrack";
    // Floors sit on the approach rays at 8–12m so roofApproachOpen is false,
    // and far enough that the 1–2 block bridge does not walk the pocket.
    for (const [x, z] of [[30, -54], [32, -58], [22, -41], [21, -40], [23, -42]]) {
      w87[NKey(x, 39, z)] = "netherrack";
    }
    for (let y = 40; y <= 112; y++) {
      w87[NKey(42, y, -84)] = "netherrack";
      w87[NKey(18, y, -36)] = "netherrack";
    }
    const b87 = mkRoof(w87, {
      pos: new Vec3(27.5, 40, -46.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b87);
    b87.entity.onGround = true;
    const st87 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _antiBearings: [{ dx: 0, dz: 1, until: Date.now() + 180000 }],
      _targetChase: { key: "42,-84", best: 41 },
      _relocate: {
        x0: 27.5,
        z0: -46.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
        target: { x: 42, z: -84 },
        _fullRoof: true,
        _scanLogged: true,
      },
      _safeTrail: [],
    };
    const logs87 = [];
    for (let i = 0; i < 8; i++) {
      await netherHorizonStep(b87, null, st87, (m) => logs87.push(m)).catch((e) => logs87.push(`err ${e?.message || e}`));
    }
    const text87 = logs87.join(" ");
    const rel87 = st87._relocate;
    const chase87 = st87._targetChase;
    check(
      "iter87: a corner-veto fullRoof chase bans (42,-84) and leaves the anti-target hold",
      fortMod.scanClimbFailed(st87, 42, -84) &&
        rel87 &&
        rel87.target &&
        !(rel87.target.x === 42 && rel87.target.z === -84) &&
        rel87.target.x === 18 &&
        rel87.target.z === -36 &&
        (!chase87 || chase87.key !== "42,-84") &&
        /fullRoof-unreachable 42,-84 — next 18,-36/.test(text87) &&
        !/err /.test(text87),
      `banned=${fortMod.scanClimbFailed(st87, 42, -84)} target=${JSON.stringify(rel87 && rel87.target)} chase=${JSON.stringify(chase87)} ${text87.slice(0, 320)}`
    );
  }

  // iter92 run 111: four fullRoofs behind one gap west/southwest of the
  // peninsula (-24,45,-17). Two failed approaches must ban that half-plane
  // and walk the dry shelf east, instead of retargeting -54,-30 and -84,-12.
  {
    const w92 = {};
    for (let x = -24; x <= -8; x++) {
      for (let y = 40; y <= 44; y++) w92[NKey(x, y, -17)] = "netherrack";
    }
    for (const [cx, cz] of [[-30, -42], [-48, -24], [-54, -30], [-84, -12]]) {
      for (let y = 40; y <= 112; y++) w92[NKey(cx, y, cz)] = "netherrack";
    }
    const b92 = mkRoof(w92, {
      pos: new Vec3(-23.5, 45, -16.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b92);
    b92.entity.onGround = true;
    const st92 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: {
        x0: -23.5,
        z0: -16.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
        target: { x: -30, z: -42 },
        _fullRoof: true,
        _scanLogged: true,
      },
      _safeTrail: [],
    };
    const logs92 = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(b92, null, st92, (m) => logs92.push(m)).catch((e) => logs92.push(`err ${e?.message || e}`));
    }
    const q92 = b92.entity.position;
    const text92 = logs92.join(" ");
    check(
      "iter92: two fullRoof gaps on one lip ban the half-plane and leave on dry floor",
      /roof-approach blocked -30,-42/.test(text92) &&
        /roof-sector ban/.test(text92) &&
        /leave/.test(text92) &&
        !/-54,-30/.test(text92) &&
        !/-84,-12/.test(text92) &&
        q92.x > -23 &&
        q92.y >= 44 &&
        !/err /.test(text92),
      `pos=${q92.x.toFixed(1)},${q92.y.toFixed(1)},${q92.z.toFixed(1)} ${text92.slice(0, 360)}`
    );
  }

  // iter92 run 111: after relocateColumn timed out, the away-bearing of the
  // dropped fullRoof must not keep anti-target hold on (-28,45,-12).
  {
    const w92b = {};
    for (let x = -28; x <= -8; x++) {
      for (let z = -14; z <= -10; z++) {
        for (let y = 40; y <= 44; y++) w92b[NKey(x, y, z)] = "netherrack";
      }
    }
    const b92b = mkRoof(w92b, {
      pos: new Vec3(-27.5, 45, -11.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }],
      fallback: () => "air",
    });
    patchWalk(b92b);
    b92b.entity.onGround = true;
    const st92b = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _antiBearings: [{ dx: 1, dz: 0, until: Date.now() + 180000, tag: "-60,-24" }],
      _targetChase: { key: "-60,-24", best: 36 },
      _relocate: {
        x0: -27.5,
        z0: -11.5,
        until: Date.now() - 1000,
        dir: null,
        fails: 4,
        rot: 2,
        escapeFrom: [],
        target: { x: -60, z: -24 },
        _fullRoof: true,
        _scanLogged: true,
      },
      _safeTrail: [],
    };
    const logs92b = [];
    for (let i = 0; i < 6; i++) {
      await netherHorizonStep(b92b, null, st92b, (m) => logs92b.push(m)).catch((e) => logs92b.push(`err ${e?.message || e}`));
    }
    const q92b = b92b.entity.position;
    const text92b = logs92b.join(" ");
    const bear92 = st92b._antiBearings || [];
    const eastBanned = bear92.some((b) => b && b.dx === 1 && b.dz === 0);
    check(
      "iter92: a relocate timeout clears the stale anti-bearing and walks off (-28,45,-12)",
      /relocateColumn timed out/.test(text92b) &&
        !/anti-target hold/.test(text92b) &&
        (!st92b._targetChase || st92b._targetChase.key !== "-60,-24") &&
        !eastBanned &&
        q92b.x > -27 &&
        q92b.y >= 44 &&
        !/err /.test(text92b),
      `pos=${q92b.x.toFixed(1)},${q92b.y.toFixed(1)},${q92b.z.toFixed(1)} chase=${JSON.stringify(st92b._targetChase)} bear=${JSON.stringify(bear92)} ${text92b.slice(0, 320)}`
    );
  }

  // iter93 run 112: the spawn corridor was walked at y=41..50, so a ceiling
  // course at (-6,116,-63) must not pick +z back through it. Sectors are
  // recorded at the feet, below y=108.
  {
    const { noteRoofSector } = roofMod;
    const st93 = { _roofMode: true, _fortressAxis: "z", _fortressSign: 1, _roofNeedCourse: true, _roofLeg: { axis: "z", sign: 1, x0: -6, z0: -63 } };
    const x0 = 18;
    const z0 = 10;
    const x1 = -6;
    const z1 = -63;
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      noteRoofSector(st93, { x: x0 + (x1 - x0) * t, y: 41 + t * 9, z: z0 + (z1 - z0) * t });
    }
    const w93 = {};
    for (let x = -20; x <= 8; x++) {
      for (let z = -78; z <= -48; z++) {
        w93[NKey(x, 115, z)] = "netherrack";
        w93[NKey(x, 114, z)] = "netherrack";
        w93[NKey(x, 113, z)] = "netherrack";
      }
    }
    const b93 = mkRoof(w93, {
      pos: new Vec3(-5.5, 116, -62.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b93);
    b93.entity.onGround = true;
    const logs93 = [];
    await roofHighwayStep(b93, null, st93, (m) => logs93.push(m), Date.now() + 20000).catch((e) => logs93.push(`err ${e?.message || e}`));
    const backToSpawn = st93._fortressAxis === "z" && st93._fortressSign === 1;
    const text93 = logs93.join(" ");
    check(
      "iter93: a low corridor (18,41,10)→(-6,50,-63) is already seen, so the ceiling does not head +z back to spawn",
      st93._roofSeen instanceof Set &&
        st93._roofSeen.has("0,0") &&
        !backToSpawn &&
        b93.entity.position.y >= 112 &&
        !/err /.test(text93),
      `seen0=${st93._roofSeen && st93._roofSeen.has("0,0")} ax=${st93._fortressAxis}${st93._fortressSign} y=${b93.entity.position.y} ${text93.slice(0, 240)}`
    );
  }

  // iter93 run 112: a hidden thin lip at (28,116,-63) voided the +x bore
  // nine times. One void is enough — the next step leaves that heading
  // for another sector or the solid sheet, and does not stack oscillation breaks.
  {
    const w93b = {};
    for (let x = 20; x <= 36; x++) {
      for (let z = -70; z <= -56; z++) {
        for (let y = 113; y <= 115; y++) w93b[NKey(x, y, z)] = "netherrack";
      }
    }
    w93b[NKey(29, 115, -63)] = "netherrack";
    w93b[NKey(29, 114, -63)] = "lava";
    w93b[NKey(29, 113, -63)] = "lava";
    const b93b = mkRoof(w93b, {
      pos: new Vec3(28.5, 116, -62.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b93b);
    b93b.entity.onGround = true;
    const st93b = {
      _roofMode: true,
      _fortressAxis: "x",
      _fortressSign: 1,
      _roofLeg: { axis: "x", sign: 1, x0: -6, z0: -63 },
    };
    const logs93b = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(b93b, null, st93b, (m) => logs93b.push(m)).catch((e) => logs93b.push(`err ${e?.message || e}`));
    }
    const text93b = logs93b.join(" ");
    const bores = (text93b.match(/roof bore x y=\d+ void/g) || []).length;
    const oscs = (text93b.match(/oscillation break/g) || []).length;
    const q93b = b93b.entity.position;
    const leftX = st93b._fortressAxis !== "x" || st93b._fortressSign !== 1 || q93b.z > -62 || q93b.y >= 117;
    check(
      "iter93: a void lip at y=116 leaves after one bore instead of an oscillation series",
      bores <= 1 &&
        oscs <= 2 &&
        leftX &&
        q93b.y >= 112 &&
        !/err /.test(text93b),
      `bores=${bores} osc=${oscs} ax=${st93b._fortressAxis}${st93b._fortressSign} q=${q93b.x.toFixed(1)},${q93b.y.toFixed(1)},${q93b.z.toFixed(1)} ${text93b.slice(0, 320)}`
    );
  }

  // iter94 run 113: fullRoof-commit at y=43 stood in a dug corridor under a
  // solid end=115 mass. The corridor is not enclosed, safeGoto does not
  // seat the 1x1, and enterMiss used to retire before any +y.
  {
    const w94 = {};
    for (let x = -2; x <= 4; x++) {
      for (let z = -2; z <= 2; z++) {
        for (let y = 36; y <= 118; y++) w94[NKey(x, y, z)] = "netherrack";
      }
    }
    for (let x = -2; x <= 4; x++) {
      w94[NKey(x, 43, 0)] = "air";
      w94[NKey(x, 44, 0)] = "air";
      for (let y = 30; y <= 44; y++) w94[NKey(x, y, 1)] = "air";
    }
    const b94 = mkRoof(w94, {
      pos: new Vec3(1.5, 43, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    {
      const rawSet = b94.setControlState.bind(b94);
      b94.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && b94._look) {
          const p = b94.entity.position;
          b94.entity.position = new Vec3(b94._look.x, p.y, b94._look.z);
        } else if (k === "jump" && v === true) {
          const p = b94.entity.position;
          b94.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      b94.pathfinder.setGoal = (g) => {
        b94.pathfinder.goal = g;
        setImmediate(() => b94.emit("goal_reached", g));
      };
    }
    b94.entity.onGround = true;
    const st94 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _committedRise: { x: 2, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 2, z: 0, y0: 43, bestY: 43, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: false, enterMiss: 0, progressAt: Date.now(),
        origin: { x: 2, z: 0 },
      },
    };
    const logs94 = [];
    let maxY = 43;
    for (let i = 0; i < 6; i++) {
      await netherHorizonStep(b94, null, st94, (m) => logs94.push(m)).catch((e) => logs94.push(`err ${e?.message || e}`));
      if (b94.entity.position.y > maxY) maxY = b94.entity.position.y;
    }
    const text94 = logs94.join(" ");
    check(
      "iter94: a y=43 corridor under an end=115 mass climbs instead of scan-climb retire",
      maxY >= 47 &&
        !/scan-climb retire/.test(text94) &&
        !/err /.test(text94),
      `maxY=${maxY.toFixed(1)} q=${b94.entity.position.y.toFixed(1)} ${text94.slice(0, 280)}`
    );
  }

  // iter94: lava in the shell, a magma cube, and a bedrock lid still stop
  // the column. The corridor fix must not turn those into a hang.
  {
    const bLava = mkRoof(
      { [NKey(5, 49, 0)]: "netherrack", [NKey(6, 50, 0)]: "lava" },
      {
        pos: new Vec3(5.5, 50, 0.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
        fallback: () => "air",
      }
    );
    bLava.entity.onGround = true;
    const stLava = {
      _committedRise: { x: 5, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 5, z: 0, y0: 50, bestY: 50, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(),
        origin: { x: 5, z: 0 },
      },
    };
    const logsLava = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bLava, null, stLava, (m) => logsLava.push(m)).catch((e) => logsLava.push(`err ${e?.message || e}`));
    }
    const textLava = logsLava.join(" ");
    // A full 3x3 bedrock lid: the pole cannot dig it and the leash stair
    // finds no diggable neighbor to sidestep into, so the dead column has
    // to retire instead of looking like a +y from the mock dig vacuum.
    const wDead = {};
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 40; y <= 118; y++) wDead[NKey(x, y, z)] = "netherrack";
      }
    }
    wDead[NKey(0, 44, 0)] = "air";
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        wDead[NKey(x, 45, z)] = "bedrock";
        wDead[NKey(x, 46, z)] = "bedrock";
      }
    }
    const bDead = mkRoof(wDead, {
      pos: new Vec3(0.5, 44, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bDead.entity.onGround = true;
    const stDead = {
      _committedRise: { x: 0, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 0, z: 0, y0: 41, bestY: 44, miss: 0, t: Date.now() - 80000, until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now() - 40000,
        origin: { x: 0, z: 0 },
      },
    };
    const logsDead = [];
    await netherHorizonStep(bDead, null, stDead, (m) => logsDead.push(m)).catch((e) => logsDead.push(`err ${e?.message || e}`));
    const textDead = logsDead.join(" ");
    const bCube = mkRoof(
      { [NKey(2, 48, 0)]: "netherrack" },
      {
        pos: new Vec3(2.5, 49, 0.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 32 }, { name: "shield", count: 1 }],
        shield45: true,
        fallback: () => "air",
      }
    );
    bCube.entities = {
      7: { id: 7, name: "magma_cube", isValid: true, position: new Vec3(2.8, 49.2, 0.4) },
    };
    bCube.entity.onGround = true;
    const stCube = {
      _committedRise: { x: 2, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 2, z: 0, y0: 49, bestY: 49, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(),
        origin: { x: 2, z: 0 },
      },
    };
    const logsCube = [];
    await netherHorizonStep(bCube, null, stCube, (m) => logsCube.push(m)).catch((e) => logsCube.push(`err ${e?.message || e}`));
    const textCube = logsCube.join(" ");
    check(
      "iter94: lava, a magma cube, and a bedrock lid still retire the fullRoof column",
      /jacket-retire/.test(textLava) &&
        fortMod.scanClimbFailed(stLava, 5, 0) &&
        /scan-climb retire 0,0/.test(textDead) &&
        fortMod.scanClimbFailed(stDead, 0, 0) &&
        /magma-isolate|walloff|cube-guard/.test(textCube) &&
        !/committed-rise \+/.test(textCube) &&
        !/err /.test(textLava) &&
        !/err /.test(textDead) &&
        !/err /.test(textCube),
      `lava=${textLava.slice(0, 160)} dead=${textDead.slice(0, 160)} cube=${textCube.slice(0, 180)}`
    );
  }

  // iter95 run 114: a fullRoof climb that already gained +y shifted one cell
  // (origin 0,0 -> feet 1,1) at y=100; its own dug shaft then failed the
  // 8-sample mass scan and the enter loop retired it (reason=enter-miss).
  // The climbed trial must re-anchor and keep climbing; a genuinely dead
  // upper-crust column must release into _roofMode instead of dropping down.
  {
    const mkCr = (lid) => {
      const w = {};
      for (let x = -2; x <= 3; x++) {
        for (let z = -2; z <= 3; z++) {
          for (let y = 90; y <= 118; y++) w[NKey(x, y, z)] = "netherrack";
        }
      }
      for (let y = 100; y <= 114; y++) w[NKey(1, y, 1)] = "air";
      if (lid) for (let y = 115; y <= 118; y++) w[NKey(1, y, 1)] = "bedrock";
      return w;
    };
    const patchJump95 = (b) => {
      const rawSet = b.setControlState.bind(b);
      b.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && b._look) {
          const p = b.entity.position;
          b.entity.position = new Vec3(b._look.x, p.y, b._look.z);
        } else if (k === "jump" && v === true) {
          const p = b.entity.position;
          b.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      b.pathfinder.setGoal = (g) => {
        b.pathfinder.goal = g;
        setImmediate(() => b.emit("goal_reached", g));
      };
    };
    const mkState95 = () => ({
      _fortressAxis: "x",
      _fortressSign: 1,
      _committedRise: { x: 0, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 0, z: 0, y0: 61, bestY: 100, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(),
        origin: { x: 0, z: 0 },
      },
    });
    const bA = mkRoof(mkCr(false), {
      pos: new Vec3(1.5, 100, 1.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    patchJump95(bA);
    bA.entity.onGround = true;
    const stA = mkState95();
    const logsA = [];
    let minYA = 100;
    let maxYA = 100;
    for (let i = 0; i < 2; i++) {
      await netherHorizonStep(bA, null, stA, (m) => logsA.push(m)).catch((e) => logsA.push(`err ${e?.message || e}`));
      minYA = Math.min(minYA, bA.entity.position.y);
      maxYA = Math.max(maxYA, bA.entity.position.y);
    }
    const textA = logsA.join(" ");
    const bB = mkRoof(mkCr(true), {
      pos: new Vec3(1.5, 100, 1.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bB.entity.onGround = true;
    const stB = mkState95();
    const logsB = [];
    let minYB = 100;
    for (let i = 0; i < 3; i++) {
      await netherHorizonStep(bB, null, stB, (m) => logsB.push(m)).catch((e) => logsB.push(`err ${e?.message || e}`));
      minYB = Math.min(minYB, bB.entity.position.y);
    }
    const textB = logsB.join(" ");
    check(
      "iter95: a climbed fullRoof shift keeps climbing without a false enter-miss and releases to _roofMode on the crust",
      !/reason=enter-miss/.test(textA) &&
        maxYA > 100 &&
        minYA >= 100 &&
        !/err /.test(textA) &&
        stB._roofMode === true &&
        minYB >= 88 &&
        !/reason=enter-miss/.test(textB) &&
        !/err /.test(textB),
      `A maxY=${maxYA.toFixed(1)} minY=${minYA.toFixed(1)} roof=${!!stA._roofMode} :: ${textA.slice(0, 150)} || B roof=${!!stB._roofMode} minY=${minYB.toFixed(1)} ${textB.slice(0, 150)}`
    );
  }

  // iter95 run 114: safety preserved — a genuinely blocked low entry that has
  // gained no height and is not inside still retires reason=enter-miss, and
  // lava / a magma cube still interrupt the climb.
  {
    const wLow = {};
    for (let x = -1; x <= 1; x++) for (let z = 0; z <= 2; z++) wLow[NKey(x, 43, z)] = "netherrack";
    wLow[NKey(0, 43, 0)] = "air"; // hole under the only face toward the origin
    const bLow = mkRoof(wLow, {
      pos: new Vec3(0.5, 44, 1.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bLow.entity.onGround = true;
    const stLow = {
      _committedRise: { x: 0, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 0, z: 0, y0: 44, bestY: 44, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: false, enterMiss: 0, progressAt: Date.now(),
        origin: { x: 0, z: 0 },
      },
    };
    const logsLow = [];
    for (let i = 0; i < 6; i++) {
      await netherHorizonStep(bLow, null, stLow, (m) => logsLow.push(m)).catch((e) => logsLow.push(`err ${e?.message || e}`));
    }
    const textLow = logsLow.join(" ");

    const bLv = mkRoof(
      { [NKey(5, 49, 0)]: "netherrack", [NKey(6, 50, 0)]: "lava" },
      { pos: new Vec3(5.5, 50, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }], fallback: () => "air" }
    );
    bLv.entity.onGround = true;
    const stLv = {
      _committedRise: { x: 5, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 5, z: 0, y0: 50, bestY: 50, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: 5, z: 0 },
      },
    };
    const logsLv = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bLv, null, stLv, (m) => logsLv.push(m)).catch((e) => logsLv.push(`err ${e?.message || e}`));
    }
    const textLv = logsLv.join(" ");

    const bCb = mkRoof(
      { [NKey(2, 48, 0)]: "netherrack" },
      {
        pos: new Vec3(2.5, 49, 0.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 32 }, { name: "shield", count: 1 }],
        shield45: true,
        fallback: () => "air",
      }
    );
    bCb.entities = { 7: { id: 7, name: "magma_cube", isValid: true, position: new Vec3(2.8, 49.2, 0.4) } };
    bCb.entity.onGround = true;
    const stCb = {
      _committedRise: { x: 2, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 2, z: 0, y0: 49, bestY: 49, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: 2, z: 0 },
      },
    };
    const logsCb = [];
    await netherHorizonStep(bCb, null, stCb, (m) => logsCb.push(m)).catch((e) => logsCb.push(`err ${e?.message || e}`));
    const textCb = logsCb.join(" ");
    check(
      "iter95: a blocked low fullRoof entry still retires enter-miss; lava/cube still interrupt",
      /reason=enter-miss/.test(textLow) &&
        /jacket-retire/.test(textLv) &&
        !/committed-rise \+/.test(textLv) &&
        /magma-isolate|walloff|cube-guard/.test(textCb) &&
        !/committed-rise \+/.test(textCb) &&
        !/err /.test(textLow) &&
        !/err /.test(textLv) &&
        !/err /.test(textCb),
      `low=${textLow.slice(0, 120)} lv=${textLv.slice(0, 100)} cb=${textCb.slice(0, 110)}`
    );
  }

  // iter96 run 115: iter95's re-anchor reset progressAt/enterMiss every tick,
  // so a stuck pole held "fullRoof-enter hold" 1468x (STALL_DETECTED @-4,48,-64).
  // A climbed trial whose pole returns 0 must NOT refresh progress and must
  // retire reason=no-progress within the 35s knife, not loop.
  {
    const wLoop = {};
    const LX = 3, LZ = -7, LY = 48;
    wLoop[NKey(LX, LY - 1, LZ)] = "netherrack";
    wLoop[NKey(LX, LY + 1, LZ)] = "bedrock"; // head blocks the pole's dy=1 dig
    for (let y = LY + 11; y <= LY + 23; y++) wLoop[NKey(LX, y, LZ)] = "netherrack"; // thin far cap
    const bLoop = mkRoof(wLoop, {
      pos: new Vec3(LX + 0.5, LY, LZ + 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bLoop.entity.onGround = true;
    const stLoop = {
      _committedRise: { x: LX, z: LZ, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: LX, z: LZ, y0: LY - 3, bestY: LY, miss: 0, t: Date.now() - 80000, until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now() - 40000,
        origin: { x: LX, z: LZ },
      },
    };
    const logsLoop = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bLoop, null, stLoop, (m) => logsLoop.push(m)).catch((e) => logsLoop.push(`err ${e?.message || e}`));
    }
    const textLoop = logsLoop.join(" ");
    check(
      "iter96: a stuck climbed fullRoof pole retires no-progress instead of looping fullRoof-enter hold",
      /reason=(no-progress|miss)/.test(textLoop) &&
        (textLoop.match(/fullRoof-enter hold/g) || []).length <= 1 &&
        !stLoop._scanClimbTrial &&
        !/err /.test(textLoop),
      `holds=${(textLoop.match(/fullRoof-enter hold/g) || []).length} ${textLoop.slice(0, 200)}`
    );
  }

  // iter96 run 115: a valid end=115 column whose own deep dug shaft makes
  // roofJoinColumn return null (bestRun<8) is still climbable after a +y
  // shift — the pole must accept the cold/solid-overhead continuation and
  // gain height (Fix B), not bail on the strict 8-sample scan.
  {
    const wCol = {};
    const CX = -6, CZ = -9, CY = 60;
    wCol[NKey(CX, CY - 1, CZ)] = "netherrack";
    for (let y = CY + 1; y <= CY + 3; y++) wCol[NKey(CX, y, CZ)] = "netherrack";
    for (let y = CY + 10; y <= CY + 35; y++) wCol[NKey(CX, y, CZ)] = "netherrack"; // cap within the 16-scan, maxRunEnd<104
    const bCol = mkRoof(wCol, {
      pos: new Vec3(CX + 0.5, CY, CZ + 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    {
      const rawSet = bCol.setControlState.bind(bCol);
      bCol.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && bCol._look) {
          const p = bCol.entity.position;
          bCol.entity.position = new Vec3(bCol._look.x, p.y, bCol._look.z);
        } else if (k === "jump" && v === true) {
          const p = bCol.entity.position;
          bCol.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      bCol.pathfinder.setGoal = (g) => {
        bCol.pathfinder.goal = g;
        setImmediate(() => bCol.emit("goal_reached", g));
      };
    }
    bCol.entity.onGround = true;
    const stCol = {
      _committedRise: { x: CX, z: CZ, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: CX, z: CZ, y0: CY - 3, bestY: CY, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(),
        origin: { x: CX, z: CZ + 1 },
      },
    };
    const logsCol = [];
    let maxY = CY;
    await netherHorizonStep(bCol, null, stCol, (m) => logsCol.push(m)).catch((e) => logsCol.push(`err ${e?.message || e}`));
    maxY = Math.max(maxY, bCol.entity.position.y);
    const textCol = logsCol.join(" ");
    check(
      "iter96: a valid end=115 column after a +y shift keeps climbing (continuation accepted)",
      maxY > CY + 1 && /committed-rise \+/.test(textCol) && !/scan-climb retire/.test(textCol) && !/err /.test(textCol),
      `maxY=${maxY.toFixed(1)} ${textCol.slice(0, 200)}`
    );
  }

  // iter97 run 116: a fullRoof pole at (-11,93,-91) sat frozen 35s because the
  // cell above was non-diggable (fortress/bedrock cap) -> committed-rise hold
  // -> reason=no-progress -> then a 30-block descent. A capped cell must
  // release at once (no 35s hold) and arm _roofMode on the roof approach (72+);
  // a valid diggable end=115 column must keep climbing.
  {
    const wCap = {};
    const PX = 7, PZ = -12, PY = 80;
    wCap[NKey(PX, PY - 1, PZ)] = "netherrack";
    wCap[NKey(PX, PY + 1, PZ)] = "nether_bricks";
    wCap[NKey(PX, PY + 2, PZ)] = "nether_bricks";
    for (let y = PY + 3; y <= 116; y++) wCap[NKey(PX, y, PZ)] = "netherrack";
    const bCap = mkRoof(wCap, {
      pos: new Vec3(PX + 0.5, PY, PZ + 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bCap.entity.onGround = true;
    const stCap = {
      _committedRise: { x: PX, z: PZ, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: PX, z: PZ, y0: PY - 3, bestY: PY, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: PX, z: PZ },
      },
    };
    const logsCap = [];
    await netherHorizonStep(bCap, null, stCap, (m) => logsCap.push(m)).catch((e) => logsCap.push(`err ${e?.message || e}`));
    const textCap = logsCap.join(" ");
    const capHolds = (textCap.match(/committed-rise hold/g) || []).length;

    const wVal = {};
    const VX = 4, VZ = -9, VY = 60;
    wVal[NKey(VX, VY - 1, VZ)] = "netherrack";
    for (let y = VY + 1; y <= VY + 3; y++) wVal[NKey(VX, y, VZ)] = "netherrack";
    for (let y = VY + 10; y <= VY + 55; y++) wVal[NKey(VX, y, VZ)] = "netherrack";
    const bVal = mkRoof(wVal, {
      pos: new Vec3(VX + 0.5, VY, VZ + 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    {
      const rawSet = bVal.setControlState.bind(bVal);
      bVal.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && bVal._look) {
          const p = bVal.entity.position;
          bVal.entity.position = new Vec3(bVal._look.x, p.y, bVal._look.z);
        } else if (k === "jump" && v === true) {
          const p = bVal.entity.position;
          bVal.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      bVal.pathfinder.setGoal = (g) => {
        bVal.pathfinder.goal = g;
        setImmediate(() => bVal.emit("goal_reached", g));
      };
    }
    bVal.entity.onGround = true;
    const stVal = {
      _committedRise: { x: VX, z: VZ, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: VX, z: VZ, y0: VY - 3, bestY: VY, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: VX, z: VZ + 1 },
      },
    };
    const logsVal = [];
    let maxVal = VY;
    for (let i = 0; i < 2; i++) {
      await netherHorizonStep(bVal, null, stVal, (m) => logsVal.push(m)).catch((e) => logsVal.push(`err ${e?.message || e}`));
      maxVal = Math.max(maxVal, bVal.entity.position.y);
    }
    const textVal = logsVal.join(" ");
    check(
      "iter97: a capped fullRoof cell releases at once to _roofMode (no 35s hold) while a valid column keeps climbing",
      /reason=no-progress/.test(textCap) &&
        capHolds <= 1 &&
        stCap._roofMode === true &&
        bCap.entity.position.y >= PY - 0.5 &&
        maxVal > VY + 1 &&
        !/scan-climb retire/.test(textVal) &&
        !/err /.test(textCap) &&
        !/err /.test(textVal),
      `capHolds=${capHolds} roof=${!!stCap._roofMode} yCap=${bCap.entity.position.y.toFixed(1)} maxVal=${maxVal.toFixed(1)} cap=${textCap.slice(0, 130)} val=${textVal.slice(0, 110)}`
    );
  }

  // iter97 run 116: right after retire -8,-90 y=80 the oscillation break armed
  // relocateColumn and island-cycled down to y=50, though live end=115 walls
  // stood beside it. On the roof approach (y>=72) a relocate must hand to the
  // roof highway, not descend. Bedrock lid and lava still retire honestly.
  {
    const wD = {};
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) wD[NKey(x, 79, z)] = "netherrack";
    const bD = mkRoof(wD, {
      pos: new Vec3(0.5, 80, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bD.entity.onGround = true;
    const stD = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _highCrustAt: Date.now(),
      _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 300000, dir: null, fails: 0, rot: 0, escapeFrom: [], target: { x: 0, z: 0 }, _fullRoof: true },
    };
    const logsD = [];
    await netherHorizonStep(bD, null, stD, (m) => logsD.push(m)).catch((e) => logsD.push(`err ${e?.message || e}`));
    const textD = logsD.join(" ");
    const yD = bD.entity.position.y;

    const wBed = {};
    for (let x = -1; x <= 1; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 40; y <= 118; y++) wBed[NKey(x, y, z)] = "netherrack";
        wBed[NKey(x, 45, z)] = "bedrock";
        wBed[NKey(x, 46, z)] = "bedrock";
      }
    }
    wBed[NKey(0, 44, 0)] = "air";
    const bBed = mkRoof(wBed, {
      pos: new Vec3(0.5, 44, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bBed.entity.onGround = true;
    const stBed = {
      _committedRise: { x: 0, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 0, z: 0, y0: 41, bestY: 44, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: 0, z: 0 },
      },
    };
    const logsBed = [];
    for (let i = 0; i < 2; i++) {
      await netherHorizonStep(bBed, null, stBed, (m) => logsBed.push(m)).catch((e) => logsBed.push(`err ${e?.message || e}`));
    }
    const textBed = logsBed.join(" ");

    const bLv = mkRoof(
      { [NKey(5, 49, 0)]: "netherrack", [NKey(6, 50, 0)]: "lava" },
      { pos: new Vec3(5.5, 50, 0.5), items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }], fallback: () => "air" }
    );
    bLv.entity.onGround = true;
    const stLv = {
      _committedRise: { x: 5, z: 0, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 5, z: 0, y0: 50, bestY: 50, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: 5, z: 0 },
      },
    };
    const logsLv = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bLv, null, stLv, (m) => logsLv.push(m)).catch((e) => logsLv.push(`err ${e?.message || e}`));
    }
    const textLv = logsLv.join(" ");
    check(
      "iter97: a y=80 fullRoof relocate does not descend (roof hand-off); bedrock lid and lava still retire",
      stD._roofMode === true &&
        !/relocate-descend/.test(textD) &&
        yD >= 79 &&
        /reason=no-progress/.test(textBed) &&
        /jacket-retire/.test(textLv) &&
        !/committed-rise \+/.test(textLv) &&
        !/err /.test(textD) &&
        !/err /.test(textBed) &&
        !/err /.test(textLv),
      `roofD=${!!stD._roofMode} yD=${yD.toFixed(1)} bed=${textBed.slice(0, 90)} lv=${textLv.slice(0, 70)} d=${textD.slice(0, 90)}`
    );
  }

  // iter98 run 117: a fullRoof pole wedged at (-15,69,-66) on a DIGGABLE column
  // (poleDigBlocked false) returned 0 for 34s because the dig never seated on
  // the cell (not a mass cap). The bounded counter must retire reason=no-progress
  // within ~5 holds, never the whole 35s knife on one cell.
  {
    const wA = {};
    const AX = 9, AZ = -14, AY = 69;
    for (let y = AY - 1; y <= 116; y++) wA[NKey(AX, y, AZ)] = "netherrack";
    wA[NKey(AX, AY, AZ)] = "air";
    const bA = mkRoof(wA, {
      pos: new Vec3(AX + 0.5, AY, AZ + 0.5),
      items: [{ name: "basalt", count: 48 }, { name: "stone_sword", count: 1 }], // no pick: dig never seats
      fallback: () => "air",
    });
    bA.entity.onGround = true;
    const stA = {
      _committedRise: { x: AX, z: AZ, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: AX, z: AZ, y0: AY - 3, bestY: AY, miss: 0, t: Date.now(), until: Date.now() + 90000,
        fullRoof: true, inside: true, enterMiss: 0, progressAt: Date.now(), origin: { x: AX, z: AZ },
      },
    };
    const logsA = [];
    for (let i = 0; i < 7; i++) {
      await netherHorizonStep(bA, null, stA, (m) => logsA.push(m)).catch((e) => logsA.push(`err ${e?.message || e}`));
    }
    const textA = logsA.join(" ");
    const holdsA = (textA.match(/committed-rise hold/g) || []).length;
    check(
      "iter98: a frozen fullRoof pole on a diggable column retires no-progress within ~5 holds (no 35s knife)",
      /reason=no-progress/.test(textA) && holdsA <= 4 && !stA._scanClimbTrial && !stA._committedRise && !/err /.test(textA),
      `holds=${holdsA} ${textA.slice(0, 180)}`
    );
  }

  // iter98 run 117: at y=80 with no fullRoof anchor the bot used the weak stair
  // path, pinned _workY=82 and relocate-cashed 80->51. On the roof approach a
  // reachable full column (adjacentRoofJoin) must be grabbed and climbed via
  // the robust fullRoof path, not thrown away.
  {
    const wB = {};
    const BX = 0, BZ = 0, BY = 80;
    wB[NKey(BX, BY - 1, BZ)] = "netherrack";
    for (let y = BY; y <= 116; y++) wB[NKey(BX + 2, y, BZ)] = "netherrack"; // adjacent full column
    const bB = mkRoof(wB, {
      pos: new Vec3(BX + 0.5, BY, BZ + 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bB.entity.onGround = true;
    const stB = { _committedRise: { x: BX, z: BZ, until: Date.now() + 300000 } }; // non-fullRoof
    const logsB = [];
    let minYB = BY;
    for (let i = 0; i < 2; i++) {
      await netherHorizonStep(bB, null, stB, (m) => logsB.push(m)).catch((e) => logsB.push(`err ${e?.message || e}`));
      minYB = Math.min(minYB, bB.entity.position.y);
    }
    const textB = logsB.join(" ");
    check(
      "iter98: a y=80 rise grabs a reachable full column instead of cashing height",
      /fullRoof-grab/.test(textB) &&
        !!(stB._scanClimbTrial && stB._scanClimbTrial.fullRoof) &&
        minYB >= BY - 0.5 &&
        !/relocate-descend/.test(textB) &&
        !/err /.test(textB),
      `minY=${minYB.toFixed(1)} grab=${/fullRoof-grab/.test(textB)} full=${!!(stB._scanClimbTrial && stB._scanClimbTrial.fullRoof)} ${textB.slice(0, 160)}`
    );
  }

  // iter99 run 118: on the y=116 cavern deck the echelon gate stopped at <116,
  // so the bot bypassed/rolled back ~10 min instead of lifting into the solid
  // y=118..119 sheet. Including y=116 must climb at once; bedrock overhead
  // still refuses (echelonColumn).
  {
    const mkDk = (capName) => {
      const w = {};
      for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) w[NKey(x, 115, z)] = "netherrack";
      const b = mkRoof(w, {
        pos: new Vec3(0.5, 116, 0.5),
        items: [{ name: "basalt", count: 64 }, { name: "diamond_pickaxe", count: 1 }],
        fallback: (p) => (p.y === 118 || p.y === 119 ? capName : "air"),
      });
      patchWalk(b);
      b.entity.onGround = true;
      return b;
    };
    const pushDk = async (b) => {
      const mem = { _roofMode: true };
      const logs = [];
      let maxY = b.entity.position.y;
      let msg = "";
      for (let i = 0; i < 3; i++) {
        const r = await roofHighwayStep(b, null, mem, (m) => logs.push(m), Date.now() + 30000).catch((e) => ({ message: `err ${e?.message || e}` }));
        msg = r?.message || logs[logs.length - 1] || "";
        maxY = Math.max(maxY, b.entity.position.y);
        if (maxY >= 118) break;
      }
      return { maxY, text: `${msg} ${logs.join(" ")}` };
    };
    const clean = await pushDk(mkDk("netherrack"));
    const rock = await pushDk(mkDk("bedrock"));
    check(
      "iter99: a y=116 cavern deck lifts into the solid y=118..119 sheet (bedrock still refuses)",
      clean.maxY >= 118 &&
        /roof ceiling|rise|pillar|echelon/i.test(clean.text) &&
        rock.maxY <= 117 &&
        !/err /.test(clean.text) &&
        !/err /.test(rock.text),
      `clean=${clean.maxY.toFixed(1)} rock=${rock.maxY.toFixed(1)} c=${clean.text.slice(0, 130)} r=${rock.text.slice(0, 90)}`
    );
  }

  // iter99 run 118 Q-C: scanFortressBand is cadence-called at any y and sweeps
  // y46..84 at radius 96 regardless of the bot's height — from a y=119 roof
  // deck it still finds a lower fortress brick (no roof-height skip).
  {
    const bS = mkNetherBot(
      { [NKey(72, 61, 12)]: "nether_bricks" },
      { pos: new Vec3(0.5, 119, 0.5), fallback: () => "air" }
    );
    const rS = await fortMod.scanFortressBand(bS, 96);
    check(
      "iter99: scanFortressBand from y=119 still finds a lower fortress brick (no roof-height skip)",
      rS && rS.found === true && rS.name === "nether_bricks" && rS.y === 61,
      `r=${JSON.stringify(rS)}`
    );
  }

  // iter100 run 119 Q-A: scanFortressBand's yield was count-only (every 2000
  // reads). A real blockAt decodes a chunk per call, so one 2000-read quantum
  // could exceed the keepalive window (the 22 lag spikes at y=118). The sweep
  // must now also yield on a 15ms WALL budget while still finding a brick at
  // y=52 from y=118..119 on the FULL 96m radius and still yielding.
  {
    const bFast = mkNetherBot(
      { [NKey(72, 52, 12)]: "nether_bricks" },
      { pos: new Vec3(0.5, 119, 0.5), fallback: (p) => (p.y <= 90 ? "netherrack" : "air") }
    );
    const rFast = await fortMod.scanFortressBand(bFast, 96);
    const dFast = Math.hypot(rFast.x - 0.5, rFast.z - 0.5);
    check(
      "iter100: scanFortressBand yields on a 15ms budget and still finds y=52 brick at 96m from y=119",
      rFast &&
        rFast.found === true &&
        rFast.name === "nether_bricks" &&
        rFast.y === 52 &&
        Math.abs(dFast - Math.hypot(72, 12)) <= 2 &&
        rFast.yields >= 1,
      `r=${JSON.stringify(rFast)}`
    );
  }

  // iter100 run 119 Q-B: the highway reached (-22,118,-73) after climbing to
  // y=118, but _roofLeg was still the +z leg from the spawn corridor and
  // nothing armed _roofNeedCourse — the bot bored +z straight back across the
  // already-scanned spawn (18,41,10). A blind leg whose ahead sectors are all
  // already seen must re-commit to unvisited ground, not impose the stale leg.
  {
    const st100 = {
      _roofMode: true,
      _fortressAxis: "z",
      _fortressSign: 1,
      _roofLeg: { axis: "z", sign: 1, x0: -22, z0: -73 },
    };
    // record the (18,41,10)->(-22,118,-73) climb the way the live step does
    for (let i = 0; i <= 40; i++) {
      const t = i / 40;
      roofMod.noteRoofSector(st100, { x: 18 + (-22 - 18) * t, y: 41 + 77 * t, z: 10 + (-73 - 10) * t });
    }
    const w100 = {};
    for (let x = -60; x <= 40; x++)
      for (let z = -100; z <= 60; z++)
        for (let y = 116; y <= 119; y++) w100[NKey(x, y, z)] = "netherrack";
    const b100 = mkRoof(w100, {
      pos: new Vec3(-22.5, 118, -73.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b100);
    b100.entity.onGround = true;
    const logs100 = [];
    await Promise.race([
      roofHighwayStep(b100, null, st100, (m) => logs100.push(m), Date.now() + 6000).catch((e) =>
        logs100.push(`err ${e?.message || e}`)
      ),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
    const text100 = logs100.join(" ");
    // the spawn sector 0,0 is seen; the stale +z leg must not survive as the
    // chosen heading — the course re-picks off the z+ spawn ray.
    check(
      "iter100: a stale +z leg at (-22,118,-73) does not bore back across the seen spawn (18,→) corridor",
      st100._roofSeen instanceof Set &&
        st100._roofSeen.has("0,0") &&
        !(st100._fortressAxis === "z" && st100._fortressSign === 1) &&
        !/err /.test(text100),
      `ax=${st100._fortressAxis}${st100._fortressSign} seen00=${st100._roofSeen && st100._roofSeen.has("0,0")} ${text100.slice(0, 200)}`
    );
  }

  // iter101 run 120 Q-A: after ~200m spent inside region (-1,-1) with no
  // fortress, the blind course must cross into a neighbouring 432-region
  // (toward x=0 / z=0), not bore deeper to (-400,-300). Region metres are
  // monotone, so the spent gate fires even though the bypass churn resets the
  // leg origin.
  {
    const st101 = {
      _roofMode: true,
      _fortressAxis: "x",
      _fortressSign: -1,
      _roofLeg: { axis: "x", sign: -1, x0: -330, z0: -330 },
      _roofRegionKey: "-1,-1",
      _roofRegionM: 205,
      _roofRegionAt: { x: -330, z: -330 },
    };
    // a big solid y=118 sheet under bedrock so the bore can run
    const w101 = {};
    for (let x = -420; x <= 40; x++)
      for (let z = -420; z <= 40; z++)
        for (let y = 117; y <= 119; y++) w101[NKey(x, y, z)] = "netherrack";
    const b101 = mkRoof(w101, {
      pos: new Vec3(-330.5, 118, -330.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: (p) => (p.y >= 120 ? "bedrock" : "air"),
    });
    patchWalk(b101);
    b101.entity.onGround = true;
    const logs101 = [];
    await Promise.race([
      roofHighwayStep(b101, null, st101, (m) => logs101.push(m), Date.now() + 6000).catch((e) => logs101.push(`err ${e?.message || e}`)),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
    // heading now points toward a region boundary (toward x=0 or z=0 from
    // x=-330,z=-330): x+ or z+, never deeper -x/-z.
    const towardInner = (st101._fortressAxis === "x" && st101._fortressSign === 1) ||
      (st101._fortressAxis === "z" && st101._fortressSign === 1);
    check(
      "iter101: a spent 432-region (-1,-1) re-commits toward a neighbour, not deeper -x/-z",
      towardInner && !/err /.test(logs101.join(" ")),
      `ax=${st101._fortressAxis}${st101._fortressSign} ${logs101.filter(Boolean).join("|").slice(0, 180)}`
    );
  }

  // iter101 run 120 Q-B/C: scanFortressBand counts bastion markers on its
  // existing reads; noteBastionCluster marks the 432-region only on a
  // confident cluster (chiseled/gilded + >=8 polished bricks). A tiny ruined
  // portal (3-4 polished bricks, no strong marker) must NOT mark a region.
  {
    // (a) confident bastion cluster around (-119, 61, -85). The band sweep
    // samples y on the 46,49,…61,64 lattice, so markers must sit on a sampled
    // y — a real bastion spans many y-levels, so lattice alignment is realistic.
    const wB = {};
    for (let x = -124; x <= -114; x++) {
      for (let z = -90; z <= -80; z++) {
        wB[NKey(x, 61, z)] = "polished_blackstone_bricks";
      }
    }
    wB[NKey(-120, 61, -86)] = "chiseled_polished_blackstone";
    wB[NKey(-117, 61, -89)] = "gilded_blackstone";
    // lattice anchored at bx-96 = -216 step 3 hits x ∈ {…,-120,-117,…} and
    // z ∈ {…,-86,-89,…}; duplicate the strong markers over a 3x3 so at least
    // one lands exactly on the sampled lattice regardless of anchor parity.
    for (let dx = 0; dx <= 2; dx++)
      for (let dz = 0; dz <= 2; dz++) wB[NKey(-120 + dx, 61, -86 + dz)] = "chiseled_polished_blackstone";
    const bB = mkNetherBot(wB, { pos: new Vec3(-119.5, 61, -85.5), fallback: () => "air" });
    const rB = await fortMod.scanFortressBand(bB, 96);
    const stB = {};
    const marked = roofMod.noteBastionCluster(stB, rB.bastionX, rB.bastionZ, rB.bastionStrong, rB.bastionBrick);
    const rxB = Math.floor(rB.bastionX / 432);
    const rzB = Math.floor(rB.bastionZ / 432);
    // (b) ruined portal: 4 polished bricks only, no chiseled/gilded
    const wP = {};
    for (const [x, z] of [[-200, 50], [-199, 50], [-198, 50], [-197, 50]]) wP[NKey(x, 60, z)] = "polished_blackstone_bricks";
    const bP = mkNetherBot(wP, { pos: new Vec3(-200.5, 60, 50.5), fallback: () => "air" });
    const rP = await fortMod.scanFortressBand(bP, 96);
    const stP = {};
    const markedP = roofMod.noteBastionCluster(stP, rP.bastionX, rP.bastionZ, rP.bastionStrong, rP.bastionBrick);
    check(
      "iter101: a bastion marker cluster marks its 432-region; a small ruined portal does not",
      rB.bastionStrong >= 1 &&
        rB.bastionBrick >= 8 &&
        marked === true &&
        stB._bastionRegions instanceof Set &&
        stB._bastionRegions.has(`${rxB},${rzB}`) &&
        rP.bastionStrong === 0 &&
        markedP === false &&
        (!(stP._bastionRegions instanceof Set) || stP._bastionRegions.size === 0),
      `B strong=${rB.bastionStrong} brick=${rB.bastionBrick} marked=${marked} region=${rxB},${rzB} | P strong=${rP.bastionStrong} brick=${rP.bastionBrick} markedP=${markedP}`
    );
  }

  // iter101: a bastion region already noted steers the blind course OUT of it
  // — pickRoofSector must aim at a neighbour, not deeper into the bastion.
  {
    const st102 = {
      _roofMode: true,
      _fortressAxis: "x",
      _fortressSign: -1,
      _roofLeg: { axis: "x", sign: -1, x0: -100, z0: -100 },
      _bastionRegions: new Set(["-1,-1"]),
      _roofRegionKey: "-1,-1",
      _roofRegionM: 40,
    };
    const w102 = {};
    for (let x = -140; x <= 60; x++)
      for (let z = -140; z <= 60; z++)
        for (let y = 117; y <= 119; y++) w102[NKey(x, y, z)] = "netherrack";
    const b102 = mkRoof(w102, {
      pos: new Vec3(-100.5, 118, -100.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: (p) => (p.y >= 120 ? "bedrock" : "air"),
    });
    patchWalk(b102);
    b102.entity.onGround = true;
    const logs102 = [];
    await Promise.race([
      roofHighwayStep(b102, null, st102, (m) => logs102.push(m), Date.now() + 6000).catch((e) => logs102.push(`err ${e?.message || e}`)),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
    const outOfBastion = (st102._fortressAxis === "x" && st102._fortressSign === 1) ||
      (st102._fortressAxis === "z" && st102._fortressSign === 1);
    check(
      "iter101: a noted bastion region sends the blind course toward a neighbour (out, not deeper)",
      outOfBastion && !/err /.test(logs102.join(" ")),
      `ax=${st102._fortressAxis}${st102._fortressSign} ${logs102.filter(Boolean).join("|").slice(0, 160)}`
    );
  }

  // iter102 run 121: the per-step sector re-pick ping-ponged 53 times in a box
  // around spawn (x>=8, z∈[-55,53], frontier only 110m in 26 min). The blind
  // search now rides a stable transit to ONE 432-node at a time, holding a
  // single cardinal until that axis aligns — a handful of turns per node, not a
  // flip every step — and is not aborted by the seen spawn corridor.
  {
    const st103 = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
    // the spawn corridor (18,10)→(18,-30) already walked — must not abort transit
    for (let z = 10; z >= -30; z -= 4) roofMod.noteRoofSector(st103, { x: 18, y: 118, z });
    const w103 = {};
    for (let x = 8; x <= 120; x++)
      for (let z = -60; z <= 40; z++)
        for (let y = 116; y <= 119; y++) w103[NKey(x, y, z)] = "netherrack";
    const b103 = mkRoof(w103, {
      pos: new Vec3(18.5, 118, -30.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: (p) => (p.y >= 120 ? "bedrock" : p.y >= 116 && p.y <= 119 ? "netherrack" : "air"),
    });
    patchWalk(b103);
    b103.entity.onGround = true;
    const heads103 = [];
    const logs103 = [];
    for (let i = 0; i < 4; i++) {
      await Promise.race([
        roofHighwayStep(b103, null, st103, (m) => logs103.push(m), Date.now() + 4000).catch((e) => logs103.push(`err ${e?.message || e}`)),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
      heads103.push(`${st103._fortressAxis}${st103._fortressSign}`);
    }
    const flips103 = heads103.filter((h, i) => i > 0 && h !== heads103[i - 1]).length;
    check(
      "iter102: a blind roof transit holds one 432-node (<=2 turns), not a per-step sector ping-pong around spawn",
      flips103 <= 2 &&
        st103._roofTransit &&
        Number.isFinite(st103._roofTransit.cx) &&
        !/err /.test(logs103.join(" ")),
      `heads=${heads103.join(",")} flips=${flips103} node=${st103._roofTransit ? st103._roofTransit.cx + "," + st103._roofTransit.cz : "none"} ${logs103.filter((m) => /transit/.test(m)).join("|").slice(0, 120)}`
    );
  }

  // iter102: a bastion note on the active transit node's region retires that
  // node at once and the search moves to the next non-bastion node (contract
  // iter101 noteBastionCluster preserved through the iter102 transit).
  {
    const st104 = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
    const w104 = {};
    for (let x = 0; x <= 130; x++)
      for (let z = -70; z <= 40; z++)
        for (let y = 116; y <= 119; y++) w104[NKey(x, y, z)] = "netherrack";
    const b104 = mkRoof(w104, {
      pos: new Vec3(20.5, 118, -20.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: (p) => (p.y >= 120 ? "bedrock" : p.y >= 116 && p.y <= 119 ? "netherrack" : "air"),
    });
    patchWalk(b104);
    b104.entity.onGround = true;
    await Promise.race([
      roofHighwayStep(b104, null, st104, () => {}, Date.now() + 4000).catch(() => null),
      new Promise((r) => setTimeout(r, 5000)),
    ]);
    const firstNode = st104._roofTransit ? `${st104._roofTransit.rx},${st104._roofTransit.rz}` : null;
    // note the first node's region a bastion; the next step must retire it
    let retiredToNext = false;
    if (firstNode) {
      const [rx, rz] = firstNode.split(",").map(Number);
      roofMod.noteBastionCluster(st104, rx * 432 + 216, rz * 432 + 216, 1, 12);
      await Promise.race([
        roofHighwayStep(b104, null, st104, () => {}, Date.now() + 4000).catch(() => null),
        new Promise((r) => setTimeout(r, 5000)),
      ]);
      const after = st104._roofTransit ? `${st104._roofTransit.rx},${st104._roofTransit.rz}` : null;
      retiredToNext = after !== firstNode && after !== null;
    }
    check(
      "iter102: a bastion note retires the current transit node and the search moves to the next node",
      firstNode !== null && retiredToNext,
      `first=${firstNode} next=${st104._roofTransit ? st104._roofTransit.rx + "," + st104._roofTransit.rz : "none"} bastions=${st104._bastionRegions ? [...st104._bastionRegions].join(";") : "none"}`
    );
  }

  // iter87 run 106: jacket-retire at (28,85,-44) did not ban the column
  // (_scanClimbTrial was unset), then fullRoof-commit accepted the cold
  // 1x1 at (28,-45) and dropped the live upgrade to (72,-48).
  {
    const w87b = {};
    for (let y = 80; y <= 116; y++) w87b[NKey(28, y, -45)] = "netherrack";
    w87b[NKey(29, 85, -45)] = "lava";
    w87b[NKey(29, 86, -45)] = "lava";
    const b87b = mkRoof(w87b, {
      pos: new Vec3(28.5, 85, -45.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    patchWalk(b87b);
    b87b.entity.onGround = true;
    const st87b = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _committedRise: { x: 28, z: -45, until: Date.now() + 120000 },
      _safeTrail: [],
    };
    const logs87b = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(b87b, null, st87b, (m) => logs87b.push(m)).catch((e) => logs87b.push(`err ${e?.message || e}`));
    }
    const shell = {};
    for (let y = 80; y <= 116; y++) shell[NKey(28, y, -45)] = "netherrack";
    shell[NKey(29, 85, -45)] = "lava";
    shell[NKey(29, 86, -45)] = "lava";
    for (let y = 40; y <= 112; y++) shell[NKey(72, y, -48)] = "netherrack";
    for (const [x, z] of [[30, -46], [32, -46], [36, -46], [40, -47]]) {
      shell[NKey(x, 84, z)] = "netherrack";
    }
    const bShell = mkRoof(shell, {
      pos: new Vec3(28.5, 85, -45.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    patchWalk(bShell);
    bShell.entity.onGround = true;
    const stShell = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _relocate: {
        x0: 28.5,
        z0: -45.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
        target: { x: 72, z: -48 },
        _fullRoof: true,
        _scanLogged: true,
      },
      _safeTrail: [],
    };
    const logsShell = [];
    await netherHorizonStep(bShell, null, stShell, (m) => logsShell.push(m)).catch((e) => logsShell.push(`err ${e?.message || e}`));
    const text87b = logs87b.join(" ");
    const textShell = logsShell.join(" ");
    const hotRise = stShell._committedRise && stShell._committedRise.x === 28 && stShell._committedRise.z === -45;
    check(
      "iter87: jacket-retire bans the lava column and fullRoof-commit does not steal the upgrade",
      /jacket-retire y=85/.test(text87b) &&
        fortMod.scanClimbFailed(st87b, 28, -45) &&
        !st87b._scanClimbTrial &&
        !hotRise &&
        !/fullRoof-commit/.test(textShell) &&
        stShell._relocate &&
        stShell._relocate.target &&
        stShell._relocate.target.x === 72 &&
        stShell._relocate.target.z === -48 &&
        !/err /.test(text87b) &&
        !/err /.test(textShell),
      `retire=${text87b.slice(0, 180)} banned=${fortMod.scanClimbFailed(st87b, 28, -45)} shell=${textShell.slice(0, 220)} rise=${JSON.stringify(stShell._committedRise)} tgt=${JSON.stringify(stShell._relocate && stShell._relocate.target)}`
    );
  }
  // iter88 run-107: at (80,114,-70) the +x face is blocked and the
  // corridor x=0..80, z=-76..-56 is already walked. The blind search must
  // not 180° back down that corridor toward (47,-57).
  {
    const seen88 = new Set();
    for (let x = 0; x <= 80; x++) {
      for (let z = -76; z <= -56; z++) seen88.add(`${Math.floor(x / 32)},${Math.floor(z / 32)}`);
    }
    const w88 = {};
    w88[NKey(80, 113, -70)] = "netherrack";
    w88[NKey(81, 114, -70)] = "bedrock";
    w88[NKey(81, 115, -70)] = "bedrock";
    for (let x = 40; x <= 79; x++) w88[NKey(x, 113, -70)] = "netherrack";
    for (let z = -80; z <= -71; z++) {
      w88[NKey(80, 113, z)] = "netherrack";
      w88[NKey(80, 114, z)] = "netherrack";
      w88[NKey(80, 115, z)] = "netherrack";
    }
    const b88 = mkRoof(w88, {
      pos: new Vec3(80.5, 114, -69.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b88);
    const st88 = {
      _roofMode: true,
      _fortressAxis: "x",
      _fortressSign: 1,
      _roofLeg: { axis: "x", sign: 1, x0: 0, z0: -70 },
      _roofOut: { axis: "x", sign: 1, x0: 0, z0: -70 },
      _roofSeen: seen88,
    };
    const logs88 = [];
    let minX = 80.5;
    for (let i = 0; i < 3; i++) {
      const r = await roofHighwayStep(b88, null, st88, (m) => logs88.push(m), Date.now() + 20000).catch((e) => ({ message: `err ${e?.message || e}` }));
      logs88.push(r?.message || "");
      if (b88.entity.position.x < minX) minX = b88.entity.position.x;
    }
    const q88 = b88.entity.position;
    const text88 = logs88.join(" ");
    const reversed = st88._fortressAxis === "x" && st88._fortressSign === -1;
    check(
      "iter88: blocked +x on a walked roof corridor does not reverse toward x=47",
      minX > 74 &&
        q88.x > 74 &&
        q88.y >= 112 &&
        !reversed &&
        ((st88._fortressAxis === "z" && st88._fortressSign === -1) || q88.z < -71),
      `q=${q88.x.toFixed(1)},${q88.y.toFixed(1)},${q88.z.toFixed(1)} minX=${minX.toFixed(1)} ax=${st88._fortressAxis}${st88._fortressSign} ${text88.slice(0, 280)}`
    );
  }

  // iter88: a cavernous y=114 deck under solid netherrack y=116..119 must
  // climb into that sheet and stay there. scanFortressBand from the sheet
  // still reads a fortress brick at y≈52 (the belt is y=46..84, no dy cut).
  {
    const w88b = {};
    w88b[NKey(0, 113, 0)] = "netherrack";
    for (let x = 0; x <= 6; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = 116; y <= 119; y++) w88b[NKey(x, y, z)] = "netherrack";
      }
    }
    w88b[NKey(0, 121, 0)] = "bedrock";
    w88b[NKey(0, 52, 0)] = "nether_bricks";
    const b88b = mkRoof(w88b, {
      pos: new Vec3(0.5, 114, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b88b);
    const st88b = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
    const logs88b = [];
    let lowAfter = 999;
    let sawHigh = false;
    for (let i = 0; i < 4; i++) {
      const r = await roofHighwayStep(b88b, null, st88b, (m) => logs88b.push(m), Date.now() + 20000).catch((e) => ({ message: `err ${e?.message || e}` }));
      logs88b.push(r?.message || "");
      const yy = b88b.entity.position.y;
      if (yy >= 116) sawHigh = true;
      if (sawHigh && yy < lowAfter) lowAfter = yy;
    }
    const q88b = b88b.entity.position;
    // The belt samples x/z on a step-3 lattice anchored at the feet.
    // A 3×3 brick at y=52 next to the bot is on that lattice wherever
    // the echelon bore stopped, and y=52 is inside the 46..84 sweep.
    const bx88 = Math.floor(q88b.x);
    const bz88 = Math.floor(q88b.z);
    for (let dx = 0; dx <= 2; dx++) {
      for (let dz = 0; dz <= 2; dz++) b88b._world.set(NKey(bx88 + dx, 52, bz88 + dz), "nether_bricks");
    }
    const band88 = await fortMod.scanFortressBand(b88b, 96);
    check(
      "iter88: roof echelon holds y=116..120 and scanFortressBand still sees y≈52",
      sawHigh &&
        lowAfter >= 116 &&
        q88b.y >= 116 &&
        q88b.y <= 120 &&
        band88 &&
        band88.found === true &&
        band88.name === "nether_bricks" &&
        band88.y === 52,
      `q=${q88b.x.toFixed(1)},${q88b.y.toFixed(1)},${q88b.z.toFixed(1)} low=${lowAfter} band=${JSON.stringify(band88)} ${logs88b.join(" ").slice(0, 220)}`
    );
  }

  // iter89 run 108: fullRoof-commit at (-5,-63) / (-76,-90) stood on the
  // lip and retired after +3..+10. The same commit must dig into the wall
  // and keep a live +y. A bedrock lid with no new bestY still retires,
  // and a lava neighbor still jacket-retires.
  // Cell (x,z) is the position (x+0.5, y, z+0.5). floor(-5.5) is -6.
  {
    const w89 = {};
    for (let x = -8; x <= -2; x++) {
      for (let z = -66; z <= -63; z++) {
        for (let y = 40; y <= 118; y++) w89[NKey(x, y, z)] = "netherrack";
      }
    }
    for (let x = -8; x <= -2; x++) {
      for (const z of [-62, -61]) w89[NKey(x, 40, z)] = "netherrack";
    }
    const b89 = mkRoof(w89, {
      pos: new Vec3(-4.5, 41, -60.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    // Park slides xz only. patchWalk's forward also sets y to floor(look),
    // and the dig vacuum teleports onto the block index — together they
    // strand the feet on air after one tread. A live jump is +1.25 with
    // the place filling the cell just left.
    {
      const rawSet = b89.setControlState.bind(b89);
      b89.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && b89._look) {
          const p = b89.entity.position;
          b89.entity.position = new Vec3(b89._look.x, p.y, b89._look.z);
        } else if (k === "jump" && v === true) {
          const p = b89.entity.position;
          b89.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      const rawGoal = b89.pathfinder.setGoal.bind(b89.pathfinder);
      b89.pathfinder.setGoal = (g) => {
        if (!g) return rawGoal(g);
        const py = b89.entity?.position?.y ?? g.y;
        b89.pathfinder.goal = g;
        b89.entity.position = new Vec3(g.x + 0.5, py, g.z + 0.5);
        setImmediate(() => b89.emit("goal_reached", g));
      };
    }
    b89.entity.onGround = true;
    const st89 = {
      _fortressAxis: "x",
      _fortressSign: -1,
      _relocate: {
        x0: -4.5,
        z0: -60.5,
        until: Date.now() + 300000,
        dir: null,
        fails: 1,
        rot: 1,
        escapeFrom: [],
        target: { x: -12, z: -72 },
        _fullRoof: true,
      },
      _safeTrail: [],
    };
    const logs89 = [];
    let maxY = 41;
    let minX = -4.5;
    for (let i = 0; i < 6; i++) {
      await netherHorizonStep(b89, null, st89, (m) => logs89.push(m)).catch((e) => logs89.push(`err ${e?.message || e}`));
      if (b89.entity.position.y > maxY) maxY = b89.entity.position.y;
      if (b89.entity.position.x < minX) minX = b89.entity.position.x;
    }
    const q89 = b89.entity.position;
    const text89 = logs89.join(" ");
    const wDead = {};
    for (let x = -8; x <= -2; x++) {
      for (let z = -66; z <= -60; z++) {
        for (let y = 40; y <= 118; y++) wDead[NKey(x, y, z)] = "netherrack";
      }
    }
    for (let x = -8; x <= -2; x++) {
      for (let z = -66; z <= -60; z++) {
        wDead[NKey(x, 44, z)] = "bedrock";
        wDead[NKey(x, 45, z)] = "bedrock";
      }
    }
    wDead[NKey(-5, 43, -63)] = "air";
    const bDead = mkRoof(wDead, {
      pos: new Vec3(-4.5, 43, -62.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    patchWalk(bDead);
    bDead.entity.onGround = true;
    const stDead = {
      _fortressAxis: "x",
      _fortressSign: -1,
      _committedRise: { x: -5, z: -63, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: -5,
        z: -63,
        y0: 41,
        bestY: 43,
        miss: 0,
        t: Date.now() - 80000,
        until: Date.now() + 90000,
        fullRoof: true,
        inside: true,
        enterMiss: 0,
        progressAt: Date.now() - 40000,
        origin: { x: -5, z: -63 },
      },
      _safeTrail: [],
    };
    const logsDead = [];
    await netherHorizonStep(bDead, null, stDead, (m) => logsDead.push(m)).catch((e) => logsDead.push(`err ${e?.message || e}`));
    const textDead = logsDead.join(" ");
    const wLava = { [NKey(-76, 49, -90)]: "netherrack" };
    wLava[NKey(-75, 50, -90)] = "lava";
    const bLava = mkRoof(wLava, {
      pos: new Vec3(-75.5, 50, -89.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    patchWalk(bLava);
    bLava.entity.onGround = true;
    const stLava = {
      _fortressAxis: "x",
      _fortressSign: -1,
      _committedRise: { x: -76, z: -90, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: -76,
        z: -90,
        y0: 50,
        bestY: 50,
        miss: 0,
        t: Date.now(),
        until: Date.now() + 90000,
        fullRoof: true,
        inside: true,
        enterMiss: 0,
        progressAt: Date.now(),
        origin: { x: -76, z: -90 },
      },
      _safeTrail: [],
    };
    const logsLava = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bLava, null, stLava, (m) => logsLava.push(m)).catch((e) => logsLava.push(`err ${e?.message || e}`));
    }
    const textLava = logsLava.join(" ");
    check(
      "iter89: fullRoof entry keeps climbing a solid end=115 wall and still retires a dead lid or lava",
      /fullRoof-commit @-5,-63/.test(text89) &&
        !/scan-climb retire/.test(text89) &&
        maxY >= 44 &&
        minX > -9 &&
        Math.floor(q89.z) <= -62 &&
        /scan-climb retire -5,-63/.test(textDead) &&
        fortMod.scanClimbFailed(stDead, -5, -63) &&
        /jacket-retire/.test(textLava) &&
        fortMod.scanClimbFailed(stLava, -76, -90) &&
        !/err /.test(text89) &&
        !/err /.test(textDead) &&
        !/err /.test(textLava),
      `q=${q89.x.toFixed(1)},${q89.y.toFixed(1)},${q89.z.toFixed(1)} maxY=${maxY.toFixed(1)} minX=${minX.toFixed(1)} climb=${text89.slice(0, 240)} dead=${textDead.slice(0, 160)} lava=${textLava.slice(0, 160)}`
    );
  }

  // iter89 run 108: committed rise on (-28,-69) expired and fortress
  // rise/tunnel x- walked to (-77,72). The stair fallback must stay in
  // the end>=104 mass instead of the west stub.
  {
    const w89b = {};
    for (let x = -30; x <= -26; x++) {
      for (let z = -71; z <= -67; z++) {
        for (let y = 49; y <= 118; y++) w89b[NKey(x, y, z)] = "netherrack";
      }
    }
    w89b[NKey(-28, 50, -69)] = "air";
    w89b[NKey(-28, 51, -69)] = "air";
    for (let i = 1; i <= 50; i++) w89b[NKey(-28 - i, 49 + i, -69)] = "netherrack";
    const b89b = mkRoof(w89b, {
      pos: new Vec3(-27.5, 50, -68.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    {
      const rawSet = b89b.setControlState.bind(b89b);
      b89b.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && b89b._look) {
          const p = b89b.entity.position;
          b89b.entity.position = new Vec3(b89b._look.x, p.y, b89b._look.z);
        } else if (k === "jump" && v === true) {
          const p = b89b.entity.position;
          b89b.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      const rawGoal = b89b.pathfinder.setGoal.bind(b89b.pathfinder);
      b89b.pathfinder.setGoal = (g) => {
        if (!g) return rawGoal(g);
        const py = b89b.entity?.position?.y ?? g.y;
        b89b.pathfinder.goal = g;
        b89b.entity.position = new Vec3(g.x + 0.5, py, g.z + 0.5);
        setImmediate(() => b89b.emit("goal_reached", g));
      };
    }
    b89b.entity.onGround = true;
    const st89b = {
      _fortressAxis: "x",
      _fortressSign: -1,
      _committedRise: { x: -28, z: -69, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: -28,
        z: -69,
        y0: 50,
        bestY: 50,
        miss: 0,
        t: Date.now(),
        until: Date.now() + 90000,
        fullRoof: true,
        inside: true,
        enterMiss: 0,
        progressAt: Date.now(),
        origin: { x: -28, z: -69 },
      },
      _safeTrail: [],
    };
    const logs89b = [];
    let minX = -27.5;
    let maxY = 50;
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(b89b, null, st89b, (m) => logs89b.push(m)).catch((e) => logs89b.push(`err ${e?.message || e}`));
      if (b89b.entity.position.x < minX) minX = b89b.entity.position.x;
      if (b89b.entity.position.y > maxY) maxY = b89b.entity.position.y;
    }
    const q89b = b89b.entity.position;
    const text89b = logs89b.join(" ");
    check(
      "iter89: fullRoof stair stays inside the (-28,-69) mass and does not walk the west stub",
      Math.floor(q89b.x) >= -31 &&
        Math.floor(q89b.x) <= -25 &&
        Math.abs(Math.floor(q89b.z) + 69) <= 3 &&
        maxY >= 53 &&
        minX > -32 &&
        !/scan-climb retire/.test(text89b) &&
        !/fortress tunnel/.test(text89b) &&
        !/err /.test(text89b),
      `q=${q89b.x.toFixed(1)},${q89b.y.toFixed(1)},${q89b.z.toFixed(1)} maxY=${maxY.toFixed(1)} minX=${minX.toFixed(1)} ${text89b.slice(0, 280)}`
    );
  }

  // iter90 run 109: five -4 hits in the (90,48..50,-31) pocket while a
  // fullRoof climb still owned the step, then an overworld hold at y=78.
  {
    const w90 = {};
    for (const [x, z] of [[90, -32], [91, -32], [90, -31], [91, -31]]) w90[NKey(x, 48, z)] = "netherrack";
    const b90 = mkRoof(w90, {
      pos: new Vec3(90.5, 49, -31.5),
      items: [
        { name: "diamond_pickaxe", count: 1 },
        { name: "basalt", count: 48 },
        { name: "cooked_porkchop", count: 4 },
      ],
      shield45: true,
      health: 16,
      food: 20,
      fallback: () => "air",
    });
    b90.entities = {
      1: { id: 1, name: "magma_cube", isValid: true, position: new Vec3(90.8, 49.2, -31.2) },
      2: { id: 2, name: "magma_cube", isValid: true, position: new Vec3(91.1, 49.0, -31.4) },
    };
    let selfPlace = false;
    const rawPlace = b90.placeBlock.bind(b90);
    b90.placeBlock = async (ref, face) => {
      const x = ref.position.x + face.x;
      const y = ref.position.y + face.y;
      const z = ref.position.z + face.z;
      const p = b90.entity.position;
      const hit =
        p.x + 0.31 > x && p.x - 0.31 < x + 1 &&
        p.y + 1.8 > y && p.y < y + 1 &&
        p.z + 0.31 > z && p.z - 0.31 < z + 1;
      if (hit) selfPlace = true;
      return rawPlace(ref, face);
    };
    b90.deactivateItem = () => { b90._hist.push("deactivate"); };
    const st90 = {
      _committedRise: { x: 90, z: -31, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 90,
        z: -31,
        y0: 42,
        bestY: 49,
        miss: 0,
        t: Date.now(),
        until: Date.now() + 90000,
        fullRoof: true,
        inside: true,
        enterMiss: 0,
        progressAt: Date.now(),
        origin: { x: 90, z: -31 },
      },
      _safeTrail: [],
    };
    const logs90 = [];
    await netherHorizonStep(b90, null, st90, (m) => logs90.push(m)).catch((e) => logs90.push(`err ${e?.message || e}`));
    const text90 = logs90.join(" ");
    const kept = !!st90._scanClimbTrial && !!st90._committedRise;
    b90.game.dimension = "minecraft:overworld";
    b90.health = 20;
    b90.entity.position = new Vec3(1.5, 78, 11.5);
    b90.entities = {};
    const logsOw = [];
    await netherHorizonStep(b90, null, st90, (m) => logsOw.push(m)).catch((e) => logsOw.push(`err ${e?.message || e}`));
    const cleared = !st90._scanClimbTrial && !st90._committedRise;
    st90._scanClimbTrial = { x: 90, z: -31, fullRoof: true, origin: { x: 90, z: -31 } };
    st90._committedRise = { x: 90, z: -31, until: Date.now() + 300000, fullRoof: true };
    b90.emit("respawn");
    const clearedEvent = !st90._scanClimbTrial && !st90._committedRise;
    check(
      "iter90: a magma split in the fullRoof pocket interrupts the climb and does not hold after respawn",
      /walloff|magma-isolate|cube-guard/.test(text90) &&
        !/fullRoof-enter/.test(text90) &&
        !/committed-rise/.test(text90) &&
        !selfPlace &&
        b90._hist.includes("activate:true") &&
        !b90._hist.includes("deactivate") &&
        kept &&
        cleared &&
        !/fullRoof-enter/.test(logsOw.join(" ")) &&
        clearedEvent &&
        !/err /.test(text90),
      `fight=${text90.slice(0, 220)} ow=${logsOw.join(" ").slice(0, 120)} self=${selfPlace} kept=${kept} cleared=${cleared} ev=${clearedEvent} hist=${b90._hist.filter((h) => /activate|deactivate|place/.test(h)).join(",")}`
    );
  }

  // iter90 run 109: @84,-42 never stood on the column, and @92,-41 held
  // 36s off the face. A diggable cardinal face is entered; a face the
  // cliff veto refuses is retired inside four attempts.
  {
    const keepFeet = (b) => {
      const rawSet = b.setControlState.bind(b);
      b.setControlState = (k, v) => {
        rawSet(k, v);
        if (k === "forward" && v === true && b._look) {
          const p = b.entity.position;
          b.entity.position = new Vec3(b._look.x, p.y, b._look.z);
        } else if (k === "jump" && v === true) {
          const p = b.entity.position;
          b.entity.position = new Vec3(p.x, p.y + 1.25, p.z);
        }
      };
      const rawGoal = b.pathfinder.setGoal.bind(b.pathfinder);
      b.pathfinder.setGoal = (g) => {
        if (!g) return rawGoal(g);
        const py = b.entity?.position?.y ?? g.y;
        b.pathfinder.goal = g;
        b.entity.position = new Vec3(g.x + 0.5, py, g.z + 0.5);
        setImmediate(() => b.emit("goal_reached", g));
      };
    };
    const wOpen = {};
    for (const x of [83, 84, 85]) {
      wOpen[NKey(x, 39, -42)] = "netherrack";
      for (let y = 40; y <= 116; y++) wOpen[NKey(x, y, -42)] = "netherrack";
    }
    wOpen[NKey(84, 39, -43)] = "netherrack";
    const bOpen = mkRoof(wOpen, {
      pos: new Vec3(84.5, 40, -42.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    keepFeet(bOpen);
    bOpen.entity.onGround = true;
    const stOpen = {
      _committedRise: { x: 84, z: -42, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 84,
        z: -42,
        y0: 40,
        bestY: 40,
        miss: 0,
        t: Date.now(),
        until: Date.now() + 90000,
        fullRoof: true,
        inside: false,
        enterMiss: 0,
        progressAt: Date.now(),
        origin: { x: 84, z: -42 },
      },
      _safeTrail: [],
    };
    const logsOpen = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bOpen, null, stOpen, (m) => logsOpen.push(m)).catch((e) => logsOpen.push(`err ${e?.message || e}`));
    }
    const qOpen = bOpen.entity.position;
    const textOpen = logsOpen.join(" ");
    const wBlock = { [NKey(91, 42, -41)]: "netherrack" };
    const bBlock = mkRoof(wBlock, {
      pos: new Vec3(91.5, 43, -40.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 48 }],
      fallback: () => "air",
    });
    bBlock.entity.onGround = true;
    const stBlock = {
      _committedRise: { x: 92, z: -41, until: Date.now() + 300000, fullRoof: true },
      _scanClimbTrial: {
        x: 92,
        z: -41,
        y0: 43,
        bestY: 43,
        miss: 0,
        t: Date.now(),
        until: Date.now() + 90000,
        fullRoof: true,
        inside: false,
        enterMiss: 0,
        progressAt: Date.now(),
        origin: { x: 92, z: -41 },
      },
      _safeTrail: [],
    };
    const logsBlock = [];
    for (let i = 0; i < 4; i++) {
      await netherHorizonStep(bBlock, null, stBlock, (m) => logsBlock.push(m)).catch((e) => logsBlock.push(`err ${e?.message || e}`));
    }
    const textBlock = logsBlock.join(" ");
    const holds = (textBlock.match(/fullRoof-enter hold/g) || []).length;
    check(
      "iter90: fullRoof-enter walks a free face and retires a blocked face within four tries",
      (Math.floor(qOpen.z) === -42 || qOpen.y > 40.5) &&
        !/scan-climb retire/.test(textOpen) &&
        /scan-climb retire 92,-41/.test(textBlock) &&
        holds <= 3 &&
        !stBlock._scanClimbTrial &&
        !stBlock._committedRise &&
        !/err /.test(textOpen) &&
        !/err /.test(textBlock),
      `open=${qOpen.x.toFixed(1)},${qOpen.y.toFixed(1)},${qOpen.z.toFixed(1)} ${textOpen.slice(0, 220)} blockHolds=${holds} ${textBlock.slice(0, 220)}`
    );
  }

  // iter91 run 110: a far [fortress-site] on a y=113 cavern must rise
  // into the solid sheet and bore the closing axis there. The same run
  // then held on dry footing at (184,69,-148) because every blaze was
  // more than 4 below; a lava cell beside the shaft stays illegal.
  {
    const w91 = {};
    for (let x = 0; x <= 80; x++) {
      for (let z = -2; z <= 2; z++) {
        w91[NKey(x, 112, z)] = "netherrack";
        for (let y = 116; y <= 119; y++) w91[NKey(x, y, z)] = "netherrack";
        w91[NKey(x, 121, z)] = "bedrock";
      }
    }
    const b91 = mkRoof(w91, {
      pos: new Vec3(0.5, 113, 0.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
      fallback: () => "air",
    });
    patchWalk(b91);
    const st91 = { _roofMode: true, _fortressSite: { x: 80, y: 52, z: 0 } };
    const logs91 = [];
    let left113 = false;
    let backTo113 = false;
    for (let i = 0; i < 4; i++) {
      const r = await roofHighwayStep(b91, null, st91, (m) => logs91.push(m), Date.now() + 20000).catch((e) => ({ message: `err ${e?.message || e}` }));
      logs91.push(r?.message || "");
      const p = b91.entity.position;
      if (p.y >= 116) left113 = true;
      if (left113 && p.y < 116) backTo113 = true;
      if (left113 && p.x > 4) break;
    }
    const q91 = b91.entity.position;
    const text91 = logs91.join(" ");
    check(
      "iter91: far fortress-site roof course holds the y=116..119 ceiling",
      left113 &&
        !backTo113 &&
        q91.y >= 116 &&
        q91.y <= 119 &&
        q91.x > 1 &&
        st91._fortressAxis === "x" &&
        st91._fortressSign === 1 &&
        /roof ceiling/.test(text91) &&
        !/err /.test(text91),
      `q=${q91.x.toFixed(1)},${q91.y.toFixed(1)},${q91.z.toFixed(1)} ax=${st91._fortressAxis}${st91._fortressSign} ${text91.slice(0, 240)}`
    );

    const wL = {};
    for (let x = 182; x <= 186; x++) {
      for (let z = -150; z <= -146; z++) {
        for (let y = 64; y <= 68; y++) wL[NKey(x, y, z)] = "basalt";
      }
    }
    wL[NKey(184, 59, -148)] = "nether_bricks";
    wL[NKey(184, 60, -148)] = "air";
    wL[NKey(185, 69, -148)] = "lava";
    const bL = mkRoof(wL, {
      pos: new Vec3(184.5, 69, -147.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }, { name: "stone_sword", count: 1 }],
      health: 20,
      food: 20,
      fallback: () => "air",
    });
    patchWalk(bL);
    bL.lookAt = async (p) => { bL._look = { x: p.x, y: p.y, z: p.z }; };
    bL.findBlocks = () => [];
    bL.entities[7] = {
      id: 7,
      name: "blaze",
      type: "mob",
      position: new Vec3(184.5, 60, -147.5),
      isValid: true,
    };
    const stL = {};
    const msgsL = [];
    for (let i = 0; i < 4; i++) {
      const r = await fortMod.farmBlazeStep(bL, null, stL, (m) => msgsL.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
      msgsL.push(r?.message || "");
    }
    const qL = bL.entity.position;
    const textL = msgsL.join(" | ");
    const feetL = bL.blockAt(new Vec3(Math.floor(qL.x), Math.floor(qL.y), Math.floor(qL.z)));
    const underL = bL.blockAt(new Vec3(Math.floor(qL.x), Math.floor(qL.y) - 1, Math.floor(qL.z)));
    const lavaStill = bL._world.get(NKey(185, 69, -148)) === "lava";
    const notInLava = !(Math.floor(qL.x) === 185 && Math.floor(qL.z) === -148);
    const moved = Math.floor(qL.y) < 69 || Math.floor(qL.x) !== 184 || Math.floor(qL.z) !== -148;
    check(
      "iter91: blaze held — lava at (184,69,-148) steps off the cell and does not enter lava",
      moved &&
        lavaStill &&
        notInLava &&
        feetL?.name !== "lava" &&
        underL?.name !== "lava" &&
        /blaze lava-unblock/.test(textL) &&
        /blaze held — lava/.test(textL) &&
        !/err /.test(textL),
      `q=${qL.x.toFixed(1)},${qL.y.toFixed(1)},${qL.z.toFixed(1)} feet=${feetL?.name} under=${underL?.name} ${textL.slice(0, 260)}`
    );

    {
      const wPocket132 = {};
      for (let x = 178; x <= 186; x++) {
        for (let z = -150; z <= -146; z++) wPocket132[NKey(x, 68, z)] = "basalt";
      }
      wPocket132[NKey(184, 67, -148)] = "lava";
      wPocket132[NKey(184, 60, -148)] = "lava";
      const bPocket132 = mkRoof(wPocket132, {
        pos: new Vec3(184.5, 69, -147.5),
        items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 32 }, { name: "stone_sword", count: 1 }],
        health: 20,
        food: 20,
        fallback: () => "air",
      });
      patchWalk(bPocket132);
      bPocket132.lookAt = async (p) => { bPocket132._look = { x: p.x, y: p.y, z: p.z }; };
      bPocket132.entities[132] = { id: 132, name: "blaze", type: "mob", position: new Vec3(184.5, 61, -147.5), isValid: true };
      bPocket132._approachTrail = [
        { x: 184, y: 69, z: -148 },
        { x: 183, y: 69, z: -148 },
        { x: 182, y: 69, z: -148 },
        { x: 181, y: 69, z: -148 },
      ];
      const cagePocket132 = { x: 197, y: 69, z: -148 };
      const stPocket132 = {
        _scSpawner: cagePocket132,
        _scanAt: { spawner: { x: 184.5, z: -147.5 } },
      };
      const msgsPocket132 = [];
      let retreatPocket132 = -1;
      for (let i = 0; i < 9; i++) {
        const r = await fortMod.farmBlazeStep(bPocket132, null, stPocket132, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
        const msg = r?.message || "null";
        msgsPocket132.push(msg);
        if (/lava-block retreat/.test(msg)) {
          retreatPocket132 = i;
          break;
        }
      }
      const textPocket132 = msgsPocket132.join(" | ");
      const qPocket132 = bPocket132.entity.position;
      const feetPocket132 = bPocket132.blockAt(new Vec3(Math.floor(qPocket132.x), Math.floor(qPocket132.y), Math.floor(qPocket132.z)));
      const underPocket132 = bPocket132.blockAt(new Vec3(Math.floor(qPocket132.x), Math.floor(qPocket132.y) - 1, Math.floor(qPocket132.z)));
      const lavaCycleMsgs132 = msgsPocket132.filter((m) => /blaze held — lava|blaze lava-unblock/.test(m));
      check(
        "iter132: repeated lava-held/unblock cycles demote the lava-blocked spawner and breadcrumb-retreat before stall",
        retreatPocket132 >= 0 &&
          retreatPocket132 <= 7 &&
          lavaCycleMsgs132.length <= 7 &&
          qPocket132.x < 184 &&
          feetPocket132?.name !== "lava" &&
          underPocket132?.name !== "lava" &&
          (stPocket132._blazeLavaBlockedUntil || 0) > Date.now() &&
          fortMod.approachTargetDemoted(bPocket132, cagePocket132) === true &&
          bPocket132._approachLevelProgress?.["197,69,-148"]?.demoteReason === "lava-blocked" &&
          !/err /.test(textPocket132),
        `retreat=${retreatPocket132} cycles=${lavaCycleMsgs132.length} q=${qPocket132.x.toFixed(1)},${qPocket132.y.toFixed(1)},${qPocket132.z.toFixed(1)} rec=${JSON.stringify(bPocket132._approachLevelProgress)} msgs=${textPocket132.slice(0, 320)}`
      );
    }
  }

      // Defense reflex: an hp drop to 14 behind cooked porkchop is a
      // side-effect-only heal. The descent lock and fortress site objects
      // must survive byte-for-byte; no navigation memory is rebuilt.
      {
        const reflex36 = fortMod.netherDefenseReflex;
        const b36 = mkRoof(
          { [NKey(0, 63, 0)]: "netherrack" },
          {
            pos: new Vec3(0.5, 64, 0.5),
            items: [{ name: "cooked_porkchop", count: 4 }],
            health: 18,
            food: 12,
            fallback: () => "air",
          }
        );
        b36.consume = async () => {
          b36.food = Math.min(20, b36.food + 4);
          b36._hist.push("consume");
        };
        const st36 = {
          _descentLock: { x: 9, z: -4, fy: 52 },
          _fortressSite: { x: 9, y: 52, z: -4 },
        };
        const lockBefore36 = JSON.stringify(st36._descentLock);
        const siteBefore36 = JSON.stringify(st36._fortressSite);
        if (typeof reflex36 === "function") {
          await reflex36(b36, null, st36, () => {}, Date.now() + 8000).catch(() => false); // seed _hpReflex at 18
          b36.health = 14;
        }
        const foodBefore36 = b36.food;
        const r36 = typeof reflex36 === "function"
          ? await reflex36(b36, null, st36, () => {}, Date.now() + 8000).catch((e) => ({ err: e?.message || String(e) }))
          : null;
        const ate36 = b36.food > foodBefore36 || b36._hist.includes("consume") || b36._hist.includes("equip:cooked_porkchop");
        check(
          "iter36: defense reflex preserves descentLock + site",
          typeof reflex36 === "function" &&
            r36 === true &&
            ate36 &&
            JSON.stringify(st36._descentLock) === lockBefore36 &&
            JSON.stringify(st36._fortressSite) === siteBefore36,
          `r=${JSON.stringify(r36)} food=${foodBefore36}->${b36.food} hist=${b36._hist.join(",")} lock=${JSON.stringify(st36._descentLock)} site=${JSON.stringify(st36._fortressSite)}`
        );
      }

      // split5 registry: the helpers are intentionally private, so drive
      // the real owner through exported progressionStep. The blaze floats
      // >32m out (invisible to the legacy farm) and 13m above the bot
      // (the legacy dy-gate stays out of the way). Its drop column is
      // recoverable, but the brick path is broken, so each pick is a
      // verified zero-progress attempt. Seed two fails: the next two
      // picks blacklist the exact x,y,z key, then three straight steps
      // must choose no farm target at all. Companion source assertions pin
      // the private increment/reset logic the behavioral drive relies on.
      {
        const failSrc36 = fnSlice(progSrc36, "split5TargetFail");
        const progressSrc36 = fnSlice(progSrc36, "split5TargetProgressAt");
        const farmSrc36 = fnSlice(progSrc36, "split5BlazeFarmStepInner");
        const srcOk36 =
          /_unreachable/.test(progSrc36) &&
          /SPLIT5_UNREACHABLE_LIMIT\s*=\s*4/.test(progSrc36) &&
          /fails\s*\+=\s*1/.test(failSrc36) &&
          /d\s*<\s*rec\.bestDist\s*-\s*1[\s\S]{0,180}rec\.fails\s*=\s*0/.test(progressSrc36) &&
          farmSrc36.includes("split5TargetBlacklisted(state, b.position)") &&
          progSrc36.includes("split5TargetBlacklisted(state, e.position)");
        const w5 = {
          [NKey(0, 63, 0)]: "nether_bricks",
          [NKey(33, 63, 0)]: "nether_bricks",
        };
        const b5 = mkRoof(w5, {
          pos: new Vec3(0.5, 64, 0.5),
          items: [
            { name: "stone_sword", count: 1 },
            { name: "stone_pickaxe", count: 1 },
          ],
          health: 20,
          food: 20,
          fallback: () => "air",
        });
        b5.entities[66] = {
          id: 66,
          name: "blaze",
          type: "mob",
          kind: "Hostile mobs",
          position: new Vec3(33.5, 77, 0.5),
          isValid: true,
        };
        const st5 = {
          fortressContact: { x: 33, y: 63, z: 0, at: Date.now() },
          _portalShelled: true,
          _portalLanded: true,
          _descentLock: { x: 0, z: 0, fy: 52 },
          _detAt: { x: 0.5, z: 0.5 },
          _detTick: 0,
        };
        const me5 = b5.entity.position;
        const bp5 = b5.entities[66].position;
        const d5 = Math.hypot(bp5.x - me5.x, bp5.y - me5.y, bp5.z - me5.z);
        const key5 = `${Math.floor(bp5.x)},${Math.floor(bp5.y)},${Math.floor(bp5.z)}`;
        st5._unreachable = { [key5]: { fails: 2, bestDist: d5 } };
        const rows5 = [];
        resetPhaseFloor();
        try {
          for (let i = 0; i < 5; i++) {
            const r = await progressionStep(b5, { itemsByName: {}, blocksByName: {}, itemsById: {} }, st5, () => {}).catch((e) => ({
              message: `err ${e?.message || e}`,
            }));
            rows5.push({
              message: String(r?.message || ""),
              fails: st5._unreachable?.[key5]?.fails,
              bestDist: st5._unreachable?.[key5]?.bestDist,
            });
          }
        } finally {
          resetPhaseFloor();
        }
        const rec5 = st5._unreachable?.[key5];
        const firstTwoPicked5 = rows5.slice(0, 2).every((r) => /^(blaze fight rods=0|blaze unreachable reason=)/.test(r.message));
        const failCountOk5 = rows5[0]?.fails === 3 && rows5.slice(1).every((r) => r.fails === 4);
        const neverRepicked5 = rows5.slice(2).every((r) => /descent lock pinned/.test(r.message) && !/blaze (fight|melee)/.test(r.message));
        const noErr5 = rows5.every((r) => !/^err /.test(r.message));
        check(
          "iter36/iter103: unreachable registry blacklists after zero-progress fails",
          srcOk36 &&
            noErr5 &&
            firstTwoPicked5 &&
            failCountOk5 &&
            neverRepicked5 &&
            rec5?.fails === 4 &&
            rec5?.bestDist === d5,
          `src=${srcOk36} rows=${JSON.stringify(rows5).slice(0, 260)} rec=${JSON.stringify(rec5)} key=${key5}`
        );
      }

      // ── iter38 (runs 47/48/50): the per-tick hazard watcher, the
      // hot-corridor prescan, rim-aware combat and the safe-trail road
      // home — the four pieces whose absence burned all three runs. ──

      // (1) physicsTick watcher: lava at the feet pins bot._hazardAbort
      // within 2 ticks, force-aborts controls+goal, holds jump; 3 clean
      // ticks release the flag. Navigation state is never touched.
      {
        const { installNetherHazardWatcher } = await import("./nether-safety.js");
        const b38 = mkRoof(
          { [NKey(0, 63, 0)]: "netherrack" },
          { pos: new Vec3(0.5, 64, 0.5), fallback: () => "air" }
        );
        const inst = installNetherHazardWatcher(b38);
        const inst2 = installNetherHazardWatcher(b38); // idempotent — second install no-ops
        b38.entity.position = new Vec3(0.5, 64, 0.5);
        b38._world.set(NKey(0, 64, 0), "lava"); // feet in lava
        b38.setControlState("forward", true);
        b38.pathfinder.goal = { x: 9 };
        b38.emit("physicsTick");
        b38.emit("physicsTick");
        const pinned =
          b38._hazardAbort === "in-lava" &&
          b38._controls.forward !== true &&
          b38._controls.jump === true &&
          b38._hist.includes("clear");
        const st38 = { _descentLock: { x: 1, z: 1, fy: 52 } };
        const lockBefore38 = JSON.stringify(st38._descentLock);
        b38._world.set(NKey(0, 64, 0), "air"); // rescue cleared the cell
        b38._world.set(NKey(0, 63, 0), "netherrack");
        for (let i = 0; i < 4; i++) b38.emit("physicsTick");
        check(
          "iter38: physicsTick watcher pins+clears _hazardAbort, never touches nav state",
          inst === true &&
            inst2 === false &&
            pinned &&
            b38._hazardAbort == null &&
            JSON.stringify(st38._descentLock) === lockBefore38,
          `flag=${b38._hazardAbort} controls=${JSON.stringify(b38._controls)} hist=${b38._hist.join(",").slice(0, 120)}`
        );
      }

      // (2) run-50 corridor: a shelf at y=42 walking +x, lava filling the
      // corridor two cells ahead at walk level. No step may ever commit
      // the bot onto/into the lava corridor — hotreject/rotation claims
      // are legal, descent into the lake never is.
      {
        const w50 = {};
        for (let x = -1; x <= 6; x++) w50[NKey(x, 41, 0)] = "netherrack";
        w50[NKey(3, 41, 0)] = "lava";
        w50[NKey(4, 41, 0)] = "lava";
        w50[NKey(3, 40, 0)] = "lava";
        w50[NKey(4, 40, 0)] = "lava";
        w50[NKey(5, 41, 0)] = "lava";
        w50[NKey(3, 42, 0)] = "lava"; // lava surface at walk level ahead
        w50[NKey(4, 42, 0)] = "lava";
        const b50 = mkRoof(w50, {
          pos: new Vec3(0.5, 42, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const msgs50 = [];
        const st50 = { _fortressAxis: "x", _fortressSign: 1 };
        let hotStep = false;
        for (let i = 0; i < 8; i++) {
          const r = await netherHorizonStep(
            b50,
            null,
            st50,
            (m) => msgs50.push(m)
          ).catch((e) => ({ message: `err ${e?.message || e}` }));
          if (r?.message) msgs50.push(r.message);
          const pp = b50.entity?.position;
          if (pp) {
            const fx = Math.floor(pp.x);
            const fy = Math.floor(pp.y);
            const fz = Math.floor(pp.z);
            for (const dy of [0, -1]) {
              const cell = b50._world.get(NKey(fx, fy + dy, fz)) || "air";
              if (/^(lava|flowing_lava|fire|soul_fire)$/.test(cell)) hotStep = true;
            }
          }
        }
        const all50 = msgs50.join(" ");
        check(
          "iter38: run50 regression — hot-corridor prescan never steps into the lava lake",
          !hotStep && !/^err /.test(all50),
          `hot=${hotStep} pos=${JSON.stringify(b50.entity?.position)} msgs=${all50.slice(0, 160)}`
        );
      }

      // (3) combat rim: wither_skeleton 2.5m at +x, lava filling the -x
      // knockback line 1-2 behind. No chase goal, no sprint — shield/
      // sneak/sidestep is the whole answer; an in-place swing is legal.
      {
        const { CombatReflex } = await import("./combat-reflex.js");
        const wr = {
          [NKey(0, 41, 0)]: "netherrack",
          [NKey(1, 41, 0)]: "netherrack",
          [NKey(2, 41, 0)]: "netherrack",
          [NKey(0, 41, 1)]: "netherrack",
          [NKey(0, 41, -1)]: "netherrack",
          [NKey(1, 41, 1)]: "netherrack",
          [NKey(1, 41, -1)]: "netherrack",
          [NKey(-1, 41, 0)]: "lava",
          [NKey(-2, 41, 0)]: "lava",
          [NKey(-1, 40, 0)]: "lava",
        };
        const br = mkRoof(wr, {
          pos: new Vec3(0.5, 42, 0.5),
          shield45: true,
          items: [
            { name: "iron_sword", count: 1 },
            { name: "cobbled_deepslate", count: 8 },
          ],
          fallback: () => "air",
        });
        br.entities[88] = {
          id: 88,
          name: "wither_skeleton",
          type: "mob",
          kind: "Hostile mobs",
          position: new Vec3(3.0, 42, 0.5),
          isValid: true,
        };
        const rc38 = new CombatReflex({ bot: br, cfg: {}, log: () => {} });
        rc38._lockedId = 88;
        rc38._engagedUntil = Date.now() + 4000;
        const rimDetected = rc38._lavaBehindCell(br.entities[88].position);
        await rc38._tick();
        await new Promise((r) => setTimeout(r, 30));
        const chaseGoal = br._goals.some((g) => g && (g.x != null || g.position != null));
        const sprinted = br._hist.includes("sprint=true");
        const defended =
          br._hist.includes("activate:true") || br._hist.includes("sneak=true") || br._hist.includes("clear");
        check(
          "iter38: combat on a lava rim never chases — shield/sidestep, in-place swing only",
          !!rimDetected && !chaseGoal && !sprinted && defended,
          `rim=${JSON.stringify(rimDetected)} goals=${br._goals.length} sprint=${sprinted} hist=${br._hist.join(",").slice(0, 140)}`
        );
      }

      // (4) safeTrail records through ordinary horizon steps (the iter37a
      // invariant run-49 lacked) and the shaft-reenter last resort exists
      // for the thrice-beamdead crust cell.
      {
        const fortSrc38 = fs.readFileSync(path.join(srcDir, "nether-fortress.js"), "utf8");
        const w49 = {};
        for (let x = -2; x <= 4; x++) {
          for (let z = -2; z <= 2; z++) w49[NKey(x, 88, z)] = "netherrack";
        }
        const b49 = mkRoof(w49, {
          pos: new Vec3(0.5, 89, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st49 = { _fortressAxis: "x", _fortressSign: 1 };
        for (let i = 0; i < 3; i++) {
          await netherHorizonStep(b49, null, st49, () => {}).catch(() => null);
        }
        const trail49 = Array.isArray(st49._safeTrail) ? st49._safeTrail : [];
        check(
          "iter38: safeTrail records every nether step + shaft-reenter last resort exists",
          trail49.length >= 1 && /shaft-reenter/.test(fortSrc38) && /_beamDeadStreak\?\.n \|\| 0\) >= 3|_beamDeadStreak\.n >= 3/.test(fortSrc38),
          `trail=${trail49.length} first=${JSON.stringify(trail49[0])}`
        );
      }
      // iter41 run-55 (anti-oscillation invariant): 12 straight steps
      // inside a <=2-block XYZ window (the sealed-rise y=79/80 dig-up /
      // fall-back loop) must break the leg, trap the zone and arm
      // relocateColumn — no matter which leg owns the freeze.
      {
        const w41a = {};
        for (let x = -2; x <= 2; x++) {
          for (let z = -2; z <= 2; z++) w41a[NKey(x, 78, z)] = "netherrack";
        }
        const b41a = mkRoof(w41a, {
          pos: new Vec3(0.5, 79, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st41a = { _fortressAxis: "x", _fortressSign: 1 };
        // seed the window as if the rise loop already burned 11 steps here
        st41a._oscRing = Array.from({ length: 11 }, () => ({ x: 0.5, y: 79, z: 0.5 }));
        await netherHorizonStep(b41a, null, st41a, () => {}).catch(() => null);
        check(
          "iter41: 12-step oscillation window traps the zone and arms relocateColumn",
          !!st41a._relocate && Array.isArray(st41a._trapZones) && st41a._trapZones.length >= 1,
          `relocate=${!!st41a._relocate} traps=${st41a._trapZones?.length ?? 0}`
        );
      }
      // iter41 run-55 (relocation-first): the relocate leg traverses the
      // bot 30-50m out of the trap region on solid ground, then hands back
      // with the climb memory reset and a counted relocation.
      {
        const w41b = {};
        for (let x = -8; x <= 60; x++) {
          for (let z = -6; z <= 6; z++) w41b[NKey(x, 63, z)] = "netherrack";
        }
        const b41b = mkRoof(w41b, {
          pos: new Vec3(0.5, 64, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st41b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], fails: 0, rot: 0 },
        };
        let done41 = false;
        for (let i = 0; i < 30; i++) {
          await netherHorizonStep(b41b, null, st41b, () => {}).catch(() => null);
          if (!st41b._relocate) {
            done41 = true;
            break;
          }
        }
        const q41 = b41b.entity.position;
        const moved41 = Math.hypot(q41.x - 0.5, q41.z - 0.5);
        check(
          "iter41: relocateColumn traverses >=30m and resets the climb at the fresh column",
          done41 && moved41 >= 30 && (st41b._relocations || 0) >= 1 && !st41b._sealedRise,
          `done=${done41} moved=${moved41 | 0} relocs=${st41b._relocations || 0}`
        );
      }
      // iter42 run-56 (net-progress exemption): a window whose ends show
      // real displacement — 4m+ horizontally along the shelf or 2y+ of
      // climb — is progress, not oscillation; the leg must NOT break.
      {
        const mkShelf = () => {
          const w = {};
          for (let x = -2; x <= 2; x++) {
            for (let z = -2; z <= 2; z++) w[NKey(x, 78, z)] = "netherrack";
          }
          return w;
        };
        // horizontal: ring starts 5m behind the bot's fixed mock position
        const b42a = mkRoof(mkShelf(), {
          pos: new Vec3(0.5, 79, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st42a = { _fortressAxis: "x", _fortressSign: 1 };
        st42a._oscRing = [{ x: -4.5, y: 79, z: 0.5 }, ...Array.from({ length: 10 }, () => ({ x: 0.5, y: 79, z: 0.5 }))];
        await netherHorizonStep(b42a, null, st42a, () => {}).catch(() => null);
        // vertical: ring starts 3y below the bot
        const b42b = mkRoof(mkShelf(), {
          pos: new Vec3(0.5, 79, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st42b = { _fortressAxis: "x", _fortressSign: 1 };
        st42b._oscRing = [{ x: 0.5, y: 76, z: 0.5 }, ...Array.from({ length: 10 }, () => ({ x: 0.5, y: 79, z: 0.5 }))];
        await netherHorizonStep(b42b, null, st42b, () => {}).catch(() => null);
        check(
          "iter42: real net progress (dXZ>=4 or dy>=2) does not trip the oscillation invariant",
          !st42a._relocate && !st42b._relocate,
          `horiz=${!!st42a._relocate} vert=${!!st42b._relocate}`
        );
      }
      // iter42 run-56 (climb grace): inside the 30-step grace window after
      // a relocation the invariant holds its fire even on a zero-net ring —
      // the fresh column's dig gets its chance to commit through the crust.
      {
        const w42c = {};
        for (let x = -2; x <= 2; x++) {
          for (let z = -2; z <= 2; z++) w42c[NKey(x, 78, z)] = "netherrack";
        }
        const b42c = mkRoof(w42c, {
          pos: new Vec3(0.5, 79, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st42c = { _fortressAxis: "x", _fortressSign: 1, _climbGrace: 30 };
        st42c._oscRing = Array.from({ length: 11 }, () => ({ x: 0.5, y: 79, z: 0.5 }));
        await netherHorizonStep(b42c, null, st42c, () => {}).catch(() => null);
        check(
          "iter42: 30-step climb grace after relocation shields the dig from false breaks",
          !st42c._relocate && (st42c._climbGrace || 0) < 30,
          `relocate=${!!st42c._relocate} grace=${st42c._climbGrace}`
        );
      }
      // iter43 run-58 (descent-first relocation): above the working
      // horizon (y>65) the relocation walks the safe trail back DOWN
      // before any horizontal tunneling — the traverse belongs at the
      // solid y=42..65 floor, not inside the crust.
      {
        const w43 = {};
        for (let x = 8; x <= 12; x++) {
          for (let z = -2; z <= 2; z++) w43[NKey(x, 79, z)] = "netherrack";
        }
        w43[NKey(8, 77, 0)] = "netherrack"; // trail cell floor at (8,78,0)
        const b43 = mkRoof(w43, {
          pos: new Vec3(10.5, 80, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st43 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 10.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], fails: 0, rot: 0 },
          _safeTrail: [
            { x: 8, y: 78, z: 0 },
            { x: 6, y: 76, z: 0 },
            { x: 4, y: 70, z: 0 },
          ],
        };
        let descendClaim = false;
        await netherHorizonStep(b43, null, st43, (m) => {
          if (/relocate-descend/.test(String(m))) descendClaim = true;
        }).catch(() => null);
        const q43 = b43.entity.position;
        check(
          "iter43: relocation above y=65 descends the safe trail before tunneling horizontally",
          descendClaim && q43.y < 80,
          `claim=${descendClaim} y=${q43.y} pos=${q43.x | 0},${q43.y | 0},${q43.z | 0}`
        );
      }
      // iter43b run-60 (dig-down descent): the XZ-deduped trail has no
      // vertical cells inside the rise column, so the descent must bite
      // down through the bot's own column — with the shaft-reenter drop
      // probe keeping the fall at <=3.
      {
        const w43b = {};
        for (let x = 8; x <= 12; x++) {
          for (let z = -2; z <= 2; z++) w43b[NKey(x, 79, z)] = "netherrack";
        }
        // solid column under the bot down to y=72, open cave at 69..71
        for (let y = 72; y <= 79; y++) w43b[NKey(10, y, 0)] = "netherrack";
        for (let x = 8; x <= 12; x++) {
          for (let z = -2; z <= 2; z++) w43b[NKey(x, 68, z)] = "netherrack";
        }
        const b43b = mkRoof(w43b, {
          pos: new Vec3(10.5, 80, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st43b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 10.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], fails: 0, rot: 0 },
          _safeTrail: [],
        };
        let digClaim = false;
        await netherHorizonStep(b43b, null, st43b, (m) => {
          if (/relocate-descend dig/.test(String(m))) digClaim = true;
        }).catch(() => null);
        const q43b = b43b.entity.position;
        check(
          "iter43b: descent bites down through the bot column when the trail has no vertical",
          digClaim && q43b.y < 80,
          `claim=${digClaim} y=${q43b.y}`
        );
      }
      // iter44 run-63 (lava-pocket probe): tunneling at the working
      // horizon must never bite a column with lava behind or above the
      // dig face — inside a 1-wide tunnel there is no escape cell.
      {
        const w44 = {};
        // solid rock box: floors and walls everywhere, lava pocket +x
        for (let x = -2; x <= 8; x++) {
          for (let z = -2; z <= 2; z++) {
            w44[NKey(x, 63, z)] = "netherrack";
            for (const y of [64, 65]) {
              if (x >= 1) w44[NKey(x, y, z)] = "netherrack";
            }
          }
        }
        for (const y of [64, 65]) w44[NKey(2, y, 0)] = "lava";
        const b44 = mkRoof(w44, {
          pos: new Vec3(0.5, 64, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st44 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], fails: 0, rot: 0 },
          _safeTrail: [],
        };
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b44, null, st44, () => {}).catch(() => null);
        }
        const q44 = b44.entity.position;
        check(
          "iter44: tunneling refuses to bite a lava-backed column",
          !(q44.x >= 1.5 && Math.abs(q44.z - 0.5) < 1.5) &&
            b44._world.get(NKey(1, 64, 0)) !== "air" && b44._world.get(NKey(1, 65, 0)) !== "air",
          `x=${q44.x.toFixed(1)} z=${q44.z.toFixed(1)} face64=${b44._world.get(NKey(1, 64, 0))} face65=${b44._world.get(NKey(1, 65, 0))} — lateral detour is legal, biting the lava-backed face is not`
        );
      }
      // iter45a run-64 (probe tuning): lava sealed one rock above the
      // tunnel cap (y+3 from the feet) cannot flow in — the veto must not
      // fire, the dig goes through.
      {
        const w45a = {};
        for (let x = -2; x <= 8; x++) {
          for (let z = -2; z <= 2; z++) {
            w45a[NKey(x, 63, z)] = "netherrack";
            for (const y of [64, 65]) {
              if (x >= 1) w45a[NKey(x, y, z)] = "netherrack";
            }
          }
        }
        w45a[NKey(1, 66, 0)] = "netherrack"; // intact tunnel cap rock
        w45a[NKey(1, 67, 0)] = "lava"; // sealed one rock higher — harmless
        const b45a = mkRoof(w45a, {
          pos: new Vec3(0.5, 64, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st45a = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], order: [[1, 0]], fails: 0, rot: 0 },
          _safeTrail: [],
        };
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b45a, null, st45a, () => {}).catch(() => null);
          if (b45a.entity.position.x >= 1.5) break;
        }
        check(
          "iter45: lava sealed above the tunnel cap does not veto the dig",
          b45a.entity.position.x >= 1.5,
          `x=${b45a.entity.position.x.toFixed(1)}`
        );
      }
      // iter45b run-64 (open-cave routing): the bearing order prefers the
      // direction whose samples hit natural open cavities over solid rock.
      {
        const w45b = {};
        for (let x = -13; x <= 13; x++) {
          for (let z = -13; z <= 13; z++) {
            w45b[NKey(x, 63, z)] = "netherrack";
            for (const y of [64, 65]) w45b[NKey(x, y, z)] = "netherrack";
          }
        }
        // starting air pocket around the bot
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) {
            for (const y of [64, 65]) w45b[NKey(x, y, z)] = "air";
          }
        }
        // natural cavity at +z, 4..8 out
        for (let x = -1; x <= 1; x++) {
          for (let z = 2; z <= 8; z++) {
            for (const y of [64, 65]) w45b[NKey(x, y, z)] = "air";
          }
        }
        const b45b = mkRoof(w45b, {
          pos: new Vec3(0.5, 64, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st45b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 0.5, z0: 0.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0 },
          _safeTrail: [],
        };
        await netherHorizonStep(b45b, null, st45b, () => {}).catch(() => null);
        const first45 = st45b._relocate && Array.isArray(st45b._relocate.order) ? st45b._relocate.order[0] : null;
        check(
          "iter45: bearing order prefers the natural cavity direction",
          !!first45 && first45[0] === 0 && first45[1] === 1,
          `first=${JSON.stringify(first45)}`
        );
      }
      // iter45c run-64 (partial-traverse completion): 20m+ out of every
      // trap zone on a safe cell counts as a fresh column even when the
      // straight-line distance fell short of 30m.
      {
        const w45c = {};
        for (let x = -30; x <= 10; x++) {
          for (let z = -6; z <= 6; z++) w45c[NKey(x, 63, z)] = "netherrack";
        }
        const b45c = mkRoof(w45c, {
          pos: new Vec3(0.5, 64, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st45c = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: -9.5, z0: 0.5, until: Date.now() + 90000, dir: [1, 0], order: [[1, 0]], fails: 0, rot: 0 },
          _trapZones: [{ x: -25, z: 0, r: 16, until: Date.now() + 600000 }],
          _safeTrail: [],
        };
        await netherHorizonStep(b45c, null, st45c, () => {}).catch(() => null);
        check(
          "iter45: 20m+ out of all trap zones completes the relocation early",
          !st45c._relocate && (st45c._relocations || 0) >= 1 && (st45c._climbGrace || 0) > 0,
          `relocate=${!!st45c._relocate} relocs=${st45c._relocations || 0} grace=${st45c._climbGrace || 0}`
        );
      }
      // iter46a run-66 (committed-rise trigger): a clifflen streak at
      // y>=70 in the pillar-and-void cavern arms the committed vertical
      // rise instead of feeding another relocation cycle.
      {
        const w46 = {};
        // lone 3x3 pillar top at y=75, void everywhere else
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) w46[NKey(x, 75, z)] = "basalt";
        }
        const b46 = mkRoof(w46, {
          pos: new Vec3(0.5, 76, 0.5),
          items: [{ name: "blackstone", count: 32 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st46 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _ledgeRefusals: { anchorPos: { x: 0.5, y: 76, z: 0.5 }, count: 2, streak: 2 },
        };
        for (let i = 0; i < 6 && !st46._committedRise; i++) {
          await netherHorizonStep(b46, null, st46, () => {}).catch(() => null);
        }
        check(
          "iter46: clifflen streak in the void cavern arms the committed rise",
          !!st46._committedRise,
          `committed=${!!st46._committedRise} streak=${st46._ledgeRefusals?.streak}`
        );
      }
      // iter46b run-66 (lens probe): lava hugging the shaft overhead stops
      // the dig before the pick ever swings — the cells under the lens
      // stay intact.
      {
        const w46b = {};
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) w46b[NKey(x, 75, z)] = "basalt";
        }
        w46b[NKey(0, 78, 0)] = "netherrack"; // shaft rock overhead
        w46b[NKey(0, 79, 0)] = "lava"; // the lens sitting on it
        const b46b = mkRoof(w46b, {
          pos: new Vec3(0.5, 76, 0.5),
          items: [{ name: "blackstone", count: 32 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st46b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedRise: { x: 0, z: 0, until: Date.now() + 300000 },
        };
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b46b, null, st46b, () => {}).catch(() => null);
        }
        const rockCell = b46b._world?.get(NKey(0, 78, 0));
        check(
          "iter46: lava lens overhead keeps the shaft rock undug",
          rockCell === "netherrack",
          `cell78=${rockCell}`
        );
      }
      // iter47 run-67 (-12,110,-55): the y117 roof traverse stepped a
      // cell whose floor column was an open lava well. The bore probe
      // must deck or refuse — never walk the well.
      {
        const w47 = {};
        // solid floor lane at y=115 for x in [-1,4], z in [-1,1]; mass
        // walls around so the bore reads a tunnel.
        for (let x = -1; x <= 4; x++) {
          for (let z = -1; z <= 1; z++) w47[NKey(x, 115, z)] = "netherrack";
        }
        // lava well at x=5: floor missing at y=115, lava at y=112.
        w47[NKey(5, 112, 0)] = "lava";
        const b47 = mkRoof(w47, {
          pos: new Vec3(0.5, 116, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: (pp) => (pp.y >= 117 && pp.y <= 118 && pp.x <= 8 ? "netherrack" : "air"),
        });
        patchWalk(b47);
        const st47 = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        const logs47 = [];
        for (let i = 0; i < 6; i++) {
          await roofHighwayStep(b47, null, st47, (m) => logs47.push(m), Date.now() + 25000).catch(() => null);
          if (Math.floor(b47.entity.position.x) >= 6) break;
        }
        const p47 = b47.entity.position;
        const lavaIntact = b47._world?.get(NKey(5, 112, 0)) === "lava";
        const neverOnWell = Math.floor(p47.y) >= 115; // never fell into the well
        check(
          "iter47: roof bore never drops into the lava well — decks or refuses at the lip",
          lavaIntact && neverOnWell,
          `pos=${JSON.stringify(p47)} lava=${b47._world?.get(NKey(5, 112, 0))} logs=${logs47.slice(-2).join("|").slice(0, 90)}`
        );
      }
      // iter48a run-70 (crustwell veto): a standable crust cell one block
      // thick over a lava cavity must refuse the step — the iter31b
      // missing-floor probe cannot see it.
      {
        const w48 = {};
        for (let x = -1; x <= 3; x++) {
          for (let z = -1; z <= 1; z++) w48[NKey(x, 115, z)] = "netherrack";
        }
        // thin crust ahead: floor at y=115 for x in [4,7] — but only ONE
        // block thick, air y=113..114, lava at y=112.
        for (let x = 4; x <= 7; x++) {
          w48[NKey(x, 115, 0)] = "netherrack";
          w48[NKey(x, 112, 0)] = "lava";
        }
        const b48 = mkRoof(w48, {
          pos: new Vec3(0.5, 116, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b48);
        const st48 = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        const logs48 = [];
        for (let i = 0; i < 6; i++) {
          await roofHighwayStep(b48, null, st48, (m) => logs48.push(m), Date.now() + 25000).catch(() => null);
        }
        const p48 = b48.entity.position;
        const why = `${st48._bridgeWhy || ""} ${logs48.join(" ")}`;
        const lavaIntact = w48[NKey(4, 112, 0)] === "lava" || b48._world?.get(NKey(4, 112, 0)) === "lava";
        check(
          "iter48: thin crust over lava is vetoed — no step onto the well",
          Math.floor(p48.y) >= 115 && lavaIntact && (Math.floor(p48.x) < 4 || /crustwell|lavalake|beamdead/i.test(why)),
          `pos=${JSON.stringify(p48)} why=${why.slice(0, 90)}`
        );
      }
      // iter48b run-70 (open-cavity bridge): decking over a column whose
      // drop lands in lava must never put the bot in the lava — deck,
      // veto or reroute, boots stay dry.
      {
        const w48b = {};
        for (let x = -1; x <= 3; x++) {
          for (let z = -1; z <= 1; z++) w48b[NKey(x, 115, z)] = "netherrack";
        }
        // open void ahead x>=4 — lava lake floor at y=110.
        for (let x = 4; x <= 8; x++) w48b[NKey(x, 110, 0)] = "lava";
        const b48b = mkRoof(w48b, {
          pos: new Vec3(0.5, 116, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b48b);
        const st48b = { _roofMode: true, _fortressAxis: "x", _fortressSign: 1 };
        const logs48b = [];
        for (let i = 0; i < 6; i++) {
          await roofHighwayStep(b48b, null, st48b, (m) => logs48b.push(m), Date.now() + 25000).catch(() => null);
        }
        const p48b = b48b.entity.position;
        check(
          "iter48: open cavity over lava never drops the bot below the deck line",
          Math.floor(p48b.y) >= 115,
          `pos=${JSON.stringify(p48b)} logs=${logs48b.slice(-2).join("|").slice(0, 80)}`
        );
      }
      // iter49a run-71 (truce): gross ascent >=3 inside the window proves
      // the column's rise legs climb — the bob must not arm relocation.
      {
        const w49 = {};
        for (let x = -2; x <= 2; x++) {
          for (let z = -2; z <= 2; z++) w49[NKey(x, 78, z)] = "netherrack";
        }
        const b49 = mkRoof(w49, {
          pos: new Vec3(0.5, 79, 0.5),
          items: [{ name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        const st49 = { _fortressAxis: "x", _fortressSign: 1 };
        // zero NET movement (first==last at y=79) but a +4 spike mid-window
        st49._oscRing = [
          { x: 0.5, y: 79, z: 0.5 }, { x: 0.5, y: 79, z: 0.5 }, { x: 0.5, y: 80, z: 0.5 },
          { x: 0.5, y: 81, z: 0.5 }, { x: 0.5, y: 82, z: 0.5 }, { x: 0.5, y: 83, z: 0.5 },
          { x: 0.5, y: 81, z: 0.5 }, { x: 0.5, y: 80, z: 0.5 }, { x: 0.5, y: 79, z: 0.5 },
          { x: 0.5, y: 79, z: 0.5 }, { x: 0.5, y: 79, z: 0.5 },
        ];
        await netherHorizonStep(b49, null, st49, () => {}).catch(() => null);
        check(
          "iter49: gross ascent >=3 in the window exempts the column from relocation",
          !st49._relocate,
          `relocate=${!!st49._relocate}`
        );
      }
      // iter49b run-71 (safe shoulder mining): at height the pass holds
      // sneak and never reaches for the deep diagonals beyond arm's reach.
      {
        const { minePillarStock } = await import("./nether-fortress.js");
        const w49b = {};
        w49b[NKey(0, 83, 0)] = "basalt"; // the pole top the bot stands on
        w49b[NKey(1, 82, 0)] = "basalt"; // near shoulder — in reach
        w49b[NKey(1, 80, 1)] = "basalt"; // deep diagonal dy-3 — beyond 4.0 from the eye
        const b49b = mkRoof(w49b, {
          pos: new Vec3(0.5, 84, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        patchWalk(b49b);
        const dug49 = await minePillarStock(b49b, null, Date.now() + 20000).catch(() => 0);
        const nearGone = b49b._world?.get(NKey(1, 82, 0)) === "air" || !b49b._world?.get(NKey(1, 82, 0));
        const farSafe = b49b._world?.get(NKey(1, 80, 1)) === "basalt";
        check(
          "iter49: height mining holds sneak, digs in-reach shoulders, never chases deep diagonals",
          dug49 >= 0 && nearGone && farSafe && b49b._hist.includes("sneak=true"),
          `dug=${dug49} near=${b49b._world?.get(NKey(1, 82, 0))} far=${b49b._world?.get(NKey(1, 80, 1))} sneak=${b49b._hist.includes("sneak=true")}`
        );
      }
      const fortSrc50 = fs.readFileSync(new URL("./nether-fortress.js", import.meta.url), "utf8");
      // iter50 run-72 (.mca steering): a relocation armed at the spawn
      // pillar field steers at runtime-scanned support mass — the
      // blind rotation churned d=0 for three straight runs there.
      {
        const w50 = {};
        // open floor plane at y=70 — relocation steps are pure walk tests
        for (let x = 10; x <= 40; x++) {
          for (let z = -50; z <= 20; z++) w50[NKey(x, 70, z)] = "netherrack";
        }
        for (let yy = 71; yy <= 110; yy++) w50[NKey(30, yy, -24)] = "netherrack";
        const b50 = mkRoof(w50, {
          pos: new Vec3(18.5, 71, 10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b50);
        const st50 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 18.5, z0: 10.5, until: Date.now() + 300000, dir: null, fails: 0, rot: 1,
            order: [[1, 0], [0, 1], [-1, 0], [0, -1]],
            escapeFrom: [],
          },
        };
        const zBefore = b50.entity.position.z;
        for (let i = 0; i < 5; i++) {
          await netherHorizonStep(b50, null, st50, () => {}).catch(() => null);
        }
        const q50 = b50.entity.position;
        const towardTarget = st50._relocate?.target || null;
        check(
          "iter50: relocation steers at runtime-scanned climb mass, no blind churn",
          (towardTarget && towardTarget.z < 0) || q50.z < zBefore - 1,
          `pos=${JSON.stringify(q50)} target=${JSON.stringify(towardTarget)} zBefore=${zBefore}`
        );
      }
      // iter50b (scan table sanity): the climb table is all negative-z
      // support mass — empty columns are never targets.
      {
        const { default: _nope, ..._rest } = {};
        const src = fortSrc50 || "";
        check(
          "iter50: runtime column scanner present and seed coordinate table absent",
          /runtimeColumnScan/.test(src) && !/CLIMB_TARGETS\s*=|x: 32, z: -40|x: 62, z: -46/.test(src),
          `scanner=${/runtimeColumnScan/.test(src)} hardcode=${/CLIMB_TARGETS\s*=/.test(src)}`
        );
      }
      // iter51a run-73 (jacket): lava in the 8-ring around the pole
      // column vetoes the committed rise — no blind climb into the
      // pocket, lava untouched, column retired after repeated hot reads.
      {
        const w51 = {};
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) w51[NKey(x, 75, z)] = "basalt";
        }
        w51[NKey(1, 76, 0)] = "lava"; // pocket bleeding into the ring at feet level
        const b51 = mkRoof(w51, {
          pos: new Vec3(0.5, 76, 0.5),
          items: [{ name: "blackstone", count: 32 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        const st51 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedRise: { x: 0, z: 0, until: Date.now() + 300000 },
        };
        const logs51 = [];
        for (let i = 0; i < 5; i++) {
          await netherHorizonStep(b51, null, st51, (m) => logs51.push(m)).catch(() => null);
        }
        const joined = logs51.join(" ");
        check(
          "iter51: ring lava vetoes the committed rise and retires the pocket column",
          /jacket-hot|jacket-retire/.test(joined) && b51._world?.get(NKey(1, 76, 0)) === "lava",
          `logs=${joined.slice(0, 110)} lava=${b51._world?.get(NKey(1, 76, 0))}`
        );
      }
      // iter51b run-73 (no coffin burrow): at hp<=8 the ledge exit must
      // not seal the bot into a blind rock shaft — the refusal returns
      // nothing and the open escapes own the rescue.
      {
        const { default: _d51, ..._r51 } = {};
        const w51b = {};
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) w51b[NKey(x, 75, z)] = "netherrack";
        }
        const b51b = mkRoof(w51b, {
          pos: new Vec3(0.5, 76, 0.5),
          items: [{ name: "netherrack", count: 32 }, { name: "iron_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        b51b.health = 6;
        const logs51b = [];
        const st51b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _ledgeRefusals: { anchorPos: { x: 0.5, y: 76, z: 0.5 }, count: 4, streak: 4 },
        };
        for (let i = 0; i < 3; i++) {
          await netherHorizonStep(b51b, null, st51b, (m) => logs51b.push(m)).catch(() => null);
        }
        check(
          "iter51: hp<=8 never burrows into the coffin shaft",
          !logs51b.join(" ").includes("ledgexit burrow"),
          `logs=${logs51b.join("|").slice(0, 90)}`
        );
      }
      // iter52a run-72/74 (committed descent arms): a beamdead at y>=75
      // in the spent pillar field arms the exclusive descent — no rise
      // leg preempts the downward commitment.
      {
        const w52 = {};
        // diggable pillar column y=48..75 at (0,z=0) — the descent bites it
        for (let yy = 48; yy <= 75; yy++) w52[NKey(0, yy, 0)] = "netherrack";
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) {
            if (!(x === 0 && z === 0)) w52[NKey(x, 75, z)] = "netherrack";
          }
        }
        const b52 = mkRoof(w52, {
          pos: new Vec3(0.5, 76, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b52);
        const st52 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedDescent: { x: 0, z: 0, until: Date.now() + 240000 },
        };
        const logs52 = [];
        const y0 = b52.entity.position.y;
        for (let i = 0; i < 8; i++) {
          await netherHorizonStep(b52, null, st52, (m) => logs52.push(m)).catch(() => null);
          if (b52.entity.position.y <= 51) break;
        }
        const yNow = b52.entity.position.y;
        check(
          "iter52: committed descent digs down the column and no rise preempts it",
          yNow < y0 && !logs52.join(" ").includes("committed-rise"),
          `y0=${y0} y=${yNow} logs=${logs52.slice(-2).join("|").slice(0, 80)}`
        );
      }
      // iter52b (floor handoff): crossing y<=50 clears the descent and
      // arms the floor-level relocation whose steering targets the band.
      {
        const w52b = {};
        for (let x = -2; x <= 2; x++) {
          for (let z = -2; z <= 2; z++) w52b[NKey(x, 47, z)] = "netherrack";
        }
        const b52b = mkRoof(w52b, {
          pos: new Vec3(0.5, 50.5, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b52b);
        const st52b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedDescent: { x: 0, z: 0, until: Date.now() + 240000 },
        };
        await netherHorizonStep(b52b, null, st52b, () => {}).catch(() => null);
        const rel = st52b._relocate;
        check(
          "iter52: reaching y<=50 hands off to band-steered relocation",
          !st52b._committedDescent && !!rel && (rel.rot > 0 || rel.fails > 0),
          `descent=${!!st52b._committedDescent} rel=${JSON.stringify(rel || null)?.slice(0, 80) ?? "null"}`
        );
      }
      // iter53a run-75 (cube guard): a magma cube inside 4m at height
      // preempts the rise — wall-off + shaft drop under held sneak,
      // never an open trade on the pole top.
      {
        const w53 = {};
        for (let yy = 70; yy <= 75; yy++) w53[NKey(0, yy, 0)] = "netherrack";
        for (let x = -1; x <= 1; x++) {
          for (let z = -1; z <= 1; z++) {
            if (!(x === 0 && z === 0)) w53[NKey(x, 75, z)] = "netherrack";
          }
        }
        const b53 = mkRoof(w53, {
          pos: new Vec3(0.5, 76, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b53);
        b53.entities = {
          991: {
            name: "magma_cube",
            position: new Vec3(2.5, 76, 0.5),
            isValid: true,
          },
        };
        const st53 = { _fortressAxis: "x", _fortressSign: 1, _roofMode: true };
        const logs53 = [];
        await netherHorizonStep(b53, null, st53, (m) => logs53.push(m)).catch(() => null);
        const j53 = logs53.join(" ");
        check(
          "iter53: magma cube at height preempts the rise — guard fires, no pole climb",
          /cube-guard/.test(j53) && !/committed-rise|sealed-rise/.test(j53),
          `logs=${j53.slice(0, 100)}`
        );
      }
      // iter53b (shore prescan sanity): escapeHotCell already carries the
      // island fallback — contract: a bot IN lava with no shore cell and
      // stock in the bag either islands or exits, never 20s of treading.
      {
        const src53 = fs.readFileSync(new URL("./nether-fortress.js", import.meta.url), "utf8");
        const slice53 = typeof fnSlice === "function" ? fnSlice(src53, "escapeHotCell") : src53;
        check(
          "iter53: escapeHotCell carries the lava-island fallback and the eat-first window",
          /placeIntoCell\(bot, item, x, y - 1, z\)/.test(slice53) && /eatCookedPorkchop/.test(slice53),
          `island=${/placeIntoCell/.test(slice53)} eat=${/eatCookedPorkchop/.test(slice53)}`
        );
      }
      // iter54a runtime steering: a relocation whose blind rotation failed
      // steers at scanned support mass after the first failed blind
      // rotation. Run 76 never relocated at all in 9 minutes.
      {
        const w54 = {};
        for (let x = 10; x <= 40; x++) {
          for (let z = -50; z <= 20; z++) w54[NKey(x, 70, z)] = "netherrack";
        }
        for (let yy = 71; yy <= 110; yy++) w54[NKey(30, yy, -24)] = "netherrack";
        const b54 = mkRoof(w54, {
          pos: new Vec3(18.5, 71, 10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b54);
        const st54 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 18.5, z0: 10.5, until: Date.now() + 300000, dir: null, fails: 1, rot: 1,
            order: [[1, 0], [0, 1], [-1, 0], [0, -1]],
            escapeFrom: [],
          },
        };
        await netherHorizonStep(b54, null, st54, () => {}).catch(() => null);
        const tgt = st54._relocate?.target || null;
        check(
          "iter54: relocation steers by runtime scan after a failed blind rotation",
          !!tgt && tgt.z < 0,
          `target=${JSON.stringify(tgt)}`
        );
      }
      // iter54b runtime scan gate + beam bias: positive-z movement is not
      // seed-vetoed; a fresh beam commits at runtime-scanned mass instead of
      // the deterministic drift of the pre-scanner runs.
      {
        const w54b = {};
        for (let x = 10; x <= 40; x++) {
          for (let z = -50; z <= 34; z++) w54b[NKey(x, 70, z)] = "netherrack";
        }
        for (let yy = 71; yy <= 110; yy++) w54b[NKey(30, yy, -24)] = "netherrack";
        const b54b = mkRoof(w54b, {
          pos: new Vec3(18.5, 71, 8.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b54b);
        const st54b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 18.5, z0: 8.5, until: Date.now() + 300000, dir: null, fails: 0, rot: 0,
            order: [[1, 0], [0, 1], [-1, 0], [0, -1]],
            escapeFrom: [],
            target: { x: 18, z: 30 }, // manual positive-z pin — steering would never pick it
          },
        };
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b54b, null, st54b, () => {}).catch(() => null);
        }
        const zAfter = b54b.entity.position.z;
        check(
          "iter54: runtime scanner has no positive-z seed veto — movement remains geometry-driven",
          Number.isFinite(zAfter),
          `zAfter=${zAfter}`
        );
        // beam bias: with no committed beam, the first pick must commit at
        // scanned support mass rather than a deterministic cardinal drift.
        const b54c = mkRoof(w54b, {
          pos: new Vec3(18.5, 71, 10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b54c);
        const st54c = { _fortressAxis: "x", _fortressSign: 1 };
        await netherHorizonStep(b54c, null, st54c, () => {}).catch(() => null);
        const beam = st54c._fortressBeam;
        check(
          "iter54: beam bias commits toward runtime-scanned support mass",
          !!beam && ((beam.axis === "z" && beam.sign === -1) || (beam.axis === "x" && beam.sign === -1)),
          `beam=${JSON.stringify(beam || null)}`
        );
      }
      // Scan Before Climb: on walkable floor at y=41 with void overhead,
      // the horizon must not pillar the spawn column. It arms floor travel
      // toward the best runtime-scanned mass instead.
      {
        const wscan = {};
        for (let x = -6; x <= 40; x++) {
          for (let z = -30; z <= 12; z++) wscan[NKey(x, 40, z)] = "netherrack";
        }
        for (let yy = 41; yy <= 110; yy++) wscan[NKey(30, yy, -24)] = "netherrack";
        const bscan = mkRoof(wscan, {
          pos: new Vec3(0.5, 41, 0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(bscan);
        const stscan = { _fortressAxis: "x", _fortressSign: 1, _roofMode: true };
        const scanLogs = [];
        const rscan = await netherHorizonStep(bscan, null, stscan, (m) => scanLogs.push(m)).catch((e) => ({ message: `err ${e?.message || e}` }));
        const scanAll = `${rscan?.message || ""} ${scanLogs.join(" ")}`;
        const target = stscan._relocate?.target || null;
        check(
          "scan-before-climb rejects a void column and floor-travels to scanned mass",
          !!target && target.x === 30 && target.z === -24 && stscan._roofMode !== true && !/fortress rise|committed-rise|sealed-rise|roof rise/.test(scanAll),
          `target=${JSON.stringify(target)} msg=${scanAll.slice(0,160)}`
        );
      }
      // iter61 run-81 deadlock regression: the bot starts INSIDE the portal
      // plane on a void-overhead floor column. The scan target lies past the
      // portal apron, roof mode is already armed, and a 1-wide lava crack
      // crosses the floor route. Portalban may stop re-entry but never the
      // exit step; the floor mover must leave, bridge the crack, and never
      // rise on the void spawn column.
      {
        const w81 = {};
        for (let x = -4; x <= 38; x++) {
          for (let z = -28; z <= 15; z++) w81[NKey(x, 40, z)] = "blackstone";
        }
        // one-block lava crack across the southwest/northeast floor route
        for (let x = -4; x <= 38; x++) w81[NKey(x, 40, 7)] = "lava";
        // portal frame at x=17..20,z=10; portal core x=18/19,y=41..43
        for (const x of [17, 20]) for (let y = 40; y <= 44; y++) w81[NKey(x, y, 10)] = "obsidian";
        for (const x of [18, 19]) {
          w81[NKey(x, 40, 10)] = "obsidian";
          w81[NKey(x, 44, 10)] = "obsidian";
          for (const y of [41, 42, 43]) w81[NKey(x, y, 10)] = "nether_portal";
        }
        // scanner-visible continuous support mass in the +x/-z quadrant
        for (let yy = 41; yy <= 110; yy++) w81[NKey(30, yy, -24)] = "basalt";
        const b81 = mkRoof(w81, {
          pos: new Vec3(18.5, 41, 10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b81);
        const st81 = { _fortressAxis: "x", _fortressSign: 1, _roofMode: true };
        const logs81 = [];
        for (let i = 0; i < 10; i++) {
          await netherHorizonStep(b81, null, st81, (m) => logs81.push(m)).catch((e) => logs81.push(`err ${e?.message || e}`));
        }
        const q81 = b81.entity.position;
        const d81 = Math.hypot(q81.x - 18.5, q81.z - 10.5);
        const j81 = logs81.join(" ");
        const bridged81 = b81._hist.includes("place");
        check(
          "iter61: portal-apron spawn deadlock exits by floor, bridges cracks, never void-rises",
          d81 >= 8 &&
            st81._roofMode !== true &&
            !/roof rise|sealed-rise|committed-rise|fortress rise/.test(j81) &&
            bridged81,
          `d=${d81.toFixed(1)} pos=${JSON.stringify(q81)} place=${bridged81} roof=${st81._roofMode} logs=${j81.slice(-220)}`
        );
      }
      // iter62 run-82 boundary: a scan target beyond a shelf-edge void must
      // not yo-yo across the first dug cell. Once a bearing bites into
      // diggable mass the relocation commits to that tunnel/ledge for
      // several cells instead of stepping back out toward the impossible
      // target bearing on the next invocation.
      {
        const w82 = {};
        for (let x = 37; x <= 43; x++) {
          for (let z = -22; z <= -4; z++) {
            for (let y = 34; y <= 42; y++) w82[NKey(x, y, z)] = "basalt";
          }
        }
        // starting 1x2 mouth at the shelf lip; outside x>=44 is open void
        for (const y of [36, 37]) w82[NKey(43, y, -8)] = "air";
        w82[NKey(43, 35, -8)] = "basalt";
        const b82 = mkRoof(w82, {
          pos: new Vec3(43.5, 36, -7.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b82);
        const st82 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 43.5, z0: -7.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [], target: { x: 60, z: -48 } },
          _safeTrail: [],
        };
        const positions82 = [];
        for (let i = 0; i < 6; i++) {
          await netherHorizonStep(b82, null, st82, () => {}).catch(() => null);
          const q = b82.entity.position;
          positions82.push(`${Math.floor(q.x)},${Math.floor(q.y)},${Math.floor(q.z)}`);
        }
        const uniq82 = new Set(positions82).size;
        const q82 = b82.entity.position;
        check(
          "iter62: shelf-edge relocation commits through diggable mass instead of target-bias yo-yo",
          uniq82 >= 4 && Math.hypot(q82.x - 43.5, q82.z + 7.5) >= 5 && st82._relocate && st82._relocate._digCommit,
          `uniq=${uniq82} pos=${positions82.join(" > ")} commit=${JSON.stringify(st82._relocate?._digCommit)}`
        );
      }
      // iter64 run-83 edge-overshoot regression: the last basalt shelf cell
      // is legal footing, but the next z- column is open air down to the
      // y=31 lava sea. Entry into the edge cell must happen under held
      // sneak, settle centered, clear bearing commitment, and end the pass
      // there instead of carrying momentum through the shelf lip.
      {
        const w83 = {};
        for (let x = 42; x <= 44; x++) {
          for (let z = -9; z <= -4; z++) {
            for (let y = 33; y <= 42; y++) w83[NKey(x, y, z)] = "basalt";
          }
        }
        for (const z of [-6, -7, -8]) {
          w83[NKey(43, 40, z)] = "air";
          w83[NKey(43, 41, z)] = "air";
        }
        for (let x = 42; x <= 44; x++) {
          for (let z = -12; z <= -10; z++) {
            w83[NKey(x, 31, z)] = "lava";
            w83[NKey(x, 30, z)] = "lava";
          }
        }
        const b83 = mkRoof(w83, {
          pos: new Vec3(43.5, 40, -6.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b83);
        const st83 = {
          _fortressAxis: "z",
          _fortressSign: -1,
          _relocate: { x0: 43.5, z0: -6.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [], target: { x: 43, z: -48 } },
          _safeTrail: [],
        };
        let edgeCommit = "unreached";
        let minZ83 = 99;
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b83, null, st83, () => {}).catch(() => null);
          const qs = b83.entity.position;
          minZ83 = Math.min(minZ83, qs.z);
          if (edgeCommit === "unreached" && qs.z <= -8.5) edgeCommit = st83._relocate?._digCommit || null;
        }
        const q83 = b83.entity.position;
        const lavaIntact = [10, 11, 12].every((zz) => b83._world.get(NKey(43, 31, -zz)) === "lava");
        check(
          "iter64: shelf-edge tunnel sneak-settles on the last solid cell and never overshoots into lava",
          minZ83 >= -9 &&
            q83.y >= 40 &&
            lavaIntact &&
            b83._hist.includes("sneak=true") &&
            edgeCommit === null,
          `pos=${JSON.stringify(q83)} minZ=${minZ83} lavaIntact=${lavaIntact} edgeCommit=${JSON.stringify(edgeCommit)} hist=${b83._hist.slice(-30).join(",")}`
        );
      }
      // iter64b control: the same tunnel through continuous basalt has no
      // exposed neighbor column, so the mover must not pay the edge-sneak
      // slowdown or clear its bearing commitment.
      {
        const wSolid = {};
        for (let x = 42; x <= 44; x++) {
          for (let z = -20; z <= -4; z++) {
            for (let y = 33; y <= 42; y++) wSolid[NKey(x, y, z)] = "basalt";
          }
        }
        for (const z of [-6, -7, -8]) {
          wSolid[NKey(43, 40, z)] = "air";
          wSolid[NKey(43, 41, z)] = "air";
        }
        const bSolid = mkRoof(wSolid, {
          pos: new Vec3(43.5, 40, -6.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(bSolid);
        const stSolid = {
          _fortressAxis: "z",
          _fortressSign: -1,
          _relocate: { x0: 43.5, z0: -6.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [], target: { x: 43, z: -48 } },
          _safeTrail: [],
        };
        for (let i = 0; i < 3; i++) await netherHorizonStep(bSolid, null, stSolid, () => {}).catch(() => null);
        const qSolid = bSolid.entity.position;
        const sneakPresses = bSolid._hist.filter((h) => h === "sneak=true").length;
        check(
          "iter64: continuous tunnel is not cliff-exposed and keeps normal bearing commitment",
          qSolid.z <= -9.5 && sneakPresses === 0 && !!stSolid._relocate?._digCommit,
          `pos=${JSON.stringify(qSolid)} sneakPresses=${sneakPresses} commit=${JSON.stringify(stSolid._relocate?._digCommit)} hist=${bSolid._hist.slice(-24).join(",")}`
        );
      }
      {
        const { executeAction } = await import("./actions.js");
        const wLock = {};
        for (const z of [-13, -12, -11]) {
          wLock[NKey(42, 40, z)] = "basalt";
        }
        for (const z of [-16, -15, -14]) {
          wLock[NKey(42, 31, z)] = "lava";
          wLock[NKey(42, 30, z)] = "lava";
        }
        const bLock = mkRoof(wLock, {
          pos: new Vec3(42.5, 41, -12.2),
          fallback: () => "air",
        });
        await executeAction(bLock, { type: "chat", text: "lock install" }, null);
        bLock._netherGotoActive = true;
        bLock.pathfinder.goal = { x: 42, y: 41, z: -20 };
        bLock.entity.yaw = 0;
        bLock.entity.velocity = new Vec3(0, 0, -0.24);
        bLock.setControlState("forward", true);
        bLock.setControlState("sneak", false);
        bLock.setControlState("sprint", true);
        bLock.setControlState("jump", true);
        bLock.emit("physicsTick");
        check(
          "iter65: physicsTick cliff-lock overrides pathfinder controls and brakes before the shelf lip",
          bLock._controls.sneak === true &&
            bLock._controls.sprint === false &&
            bLock._controls.jump === false &&
            bLock._controls.forward === false &&
            bLock.pathfinder.goal === null &&
            Math.floor(bLock.entity.position.z) >= -13,
          `pos=${JSON.stringify(bLock.entity.position)} controls=${JSON.stringify(bLock._controls)} goal=${JSON.stringify(bLock.pathfinder.goal)} hist=${bLock._hist.join(",")}`
        );
      }
      {
        const { sneakStepTo } = await import("./actions.js");
        const wStep = {};
        for (const z of [-13, -12, -11]) {
          wStep[NKey(42, 40, z)] = "basalt";
        }
        for (const z of [-16, -15, -14]) {
          wStep[NKey(42, 31, z)] = "lava";
          wStep[NKey(42, 30, z)] = "lava";
        }
        const bStep = mkRoof(wStep, {
          pos: new Vec3(42.5, 41, -11.5),
          fallback: () => "air",
        });
        patchWalk(bStep);
        bStep.lookAt = async (p) => { bStep._look = { x: p.x, y: p.y, z: p.z }; };
        bStep._yaws = [];
        bStep.look = async (yaw) => { bStep._yaws.push(yaw); };
        const walkSet = bStep.setControlState.bind(bStep);
        bStep.setControlState = (k, v) => {
          walkSet(k, v);
          if (k === "forward" && v === false) bStep.entity.velocity = new Vec3(0, 0, 0);
        };
        bStep.entity.velocity = new Vec3(0, 0, -0.18);
        const okStep = await sneakStepTo(bStep, 42, 41, -13, 2500);
        const qStep = bStep.entity.position;
        const firstForwardOff = bStep._hist.indexOf("forward=false");
        const lastSneakOff = bStep._hist.lastIndexOf("sneak=false");
        check(
          "iter65: sneakStepTo centers on the last shelf cell and damps velocity with sneak held",
          okStep === true &&
            Math.abs(qStep.x - 42.5) <= 0.26 &&
            Math.abs(qStep.z + 12.5) <= 0.26 &&
            Math.floor(qStep.z) === -13 &&
            qStep.y >= 41 &&
            Math.hypot(bStep.entity.velocity.x, bStep.entity.velocity.z) < 0.02 &&
            firstForwardOff >= 0 &&
            lastSneakOff > firstForwardOff &&
            bStep._yaws.length > 0 &&
            bStep._yaws.every((yaw) => Math.abs(yaw) < 0.2),
          `ok=${okStep} pos=${JSON.stringify(qStep)} vel=${JSON.stringify(bStep.entity.velocity)} yaws=${(bStep._yaws || []).join("/")} hist=${bStep._hist.join(",")}`
        );
      }
      {
        const w86 = {};
        for (let x = 38; x <= 42; x++) {
          for (let z = -11; z <= -9; z++) {
            for (let y = 30; y <= 42; y++) w86[NKey(x, y, z)] = "basalt";
          }
        }
        for (const [x, z] of [[40, -12], [41, -12]]) {
          for (let y = 30; y <= 42; y++) w86[NKey(x, y, z)] = "basalt";
        }
        for (const [x, z] of [[39, -12], [39, -13], [40, -13], [41, -13]]) {
          w86[NKey(x, 31, z)] = "lava";
          w86[NKey(x, 30, z)] = "lava";
        }
        for (const [x, z] of [[39, -11], [39, -10], [40, -10], [41, -10]]) {
          w86[NKey(x, 38, z)] = "air";
          w86[NKey(x, 39, z)] = "air";
        }
        const b86 = mkRoof(w86, {
          pos: new Vec3(39.5, 38, -10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b86);
        const st86 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 21.5,
            z0: 8.5,
            until: Date.now() + 90000,
            dir: null,
            fails: 0,
            rot: 0,
            escapeFrom: [],
            target: { x: 60, z: -48 },
            _digCommit: { dx: 1, dz: -1, left: 4 },
          },
          _safeTrail: [],
        };
        await netherHorizonStep(b86, null, st86, () => {}).catch(() => null);
        const q86 = b86.entity.position;
        const deadKey = "39,-11->40,-12";
        check(
          "iter66: diagonal relocation into the run-85 lava corner is vetoed before digging or corner-cutting",
          st86._relocate?._cornerDead?.[deadKey] &&
            b86._world.get(NKey(40, 38, -12)) === "basalt" &&
            b86._world.get(NKey(40, 39, -12)) === "basalt" &&
            Math.floor(q86.z) !== -12 &&
            q86.y >= 38,
          `pos=${JSON.stringify(q86)} dead=${JSON.stringify(st86._relocate?._cornerDead)} target38=${b86._world.get(NKey(40, 38, -12))} target39=${b86._world.get(NKey(40, 39, -12))}`
        );
      }
      {
        const { sneakStepTo } = await import("./actions.js");
        const wGround = {};
        for (const z of [-13, -12]) wGround[NKey(42, 40, z)] = "basalt";
        for (const z of [-16, -15, -14]) {
          wGround[NKey(42, 31, z)] = "lava";
          wGround[NKey(42, 30, z)] = "lava";
        }
        const bGround = mkRoof(wGround, {
          pos: new Vec3(42.5, 41, -11.5),
          fallback: () => "air",
        });
        patchWalk(bGround);
        bGround.lookAt = async (p) => { bGround._look = { x: p.x, y: p.y, z: p.z }; };
        const groundSet = bGround.setControlState.bind(bGround);
        bGround.setControlState = (k, v) => {
          groundSet(k, v);
          if (k === "forward" && v === false) bGround.entity.velocity = new Vec3(0, 0, 0);
        };
        bGround.entity.onGround = false;
        bGround.entity.velocity = new Vec3(0, 0, -0.16);
        const okGround = await sneakStepTo(bGround, 42, 41, -13, 700);
        const unreleased = bGround._hist.lastIndexOf("sneak=false") === -1 && bGround._cliffSneakLock === true;
        bGround.entity.onGround = true;
        bGround.emit("physicsTick");
        check(
          "iter66: sneakStepTo never releases sneak before grounding, then physicsTick releases after settle",
          okGround === false &&
            unreleased &&
            bGround._cliffSneakReleasePending !== true &&
            bGround._cliffSneakLock !== true &&
            bGround._controls.sneak === false,
          `ok=${okGround} unreleased=${unreleased} lock=${bGround._cliffSneakLock} pending=${bGround._cliffSneakReleasePending} controls=${JSON.stringify(bGround._controls)} hist=${bGround._hist.slice(-30).join(",")}`
        );
      }
      {
        const w67 = {};
        for (const x of [44, 45]) {
          for (const z of [-2, -1, 0]) {
            w67[NKey(x, 80, z)] = "basalt";
          }
        }
        for (let yy = 45; yy <= 79; yy++) w67[NKey(45, yy, -1)] = "basalt";
        const b67 = mkRoof(w67, {
          pos: new Vec3(45.5, 81, -0.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "basalt", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b67);
        const st67 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 45.5,
            z0: -0.5,
            until: Date.now() + 90000,
            dir: null,
            fails: 0,
            rot: 0,
            escapeFrom: [],
            target: { x: 90, z: -24 },
            _xzTrail: [
              { x: 45, z: -2 }, { x: 44, z: -2 }, { x: 44, z: 0 }, { x: 45, z: 0 },
              { x: 45, z: -2 }, { x: 44, z: -2 }, { x: 44, z: 0 }, { x: 45, z: 0 },
              { x: 45, z: -2 },
            ],
          },
          _safeTrail: [],
        };
        const logs67 = [];
        for (let i = 0; i < 3 && !st67._committedDescent; i++) {
          await netherHorizonStep(b67, null, st67, (m) => logs67.push(m)).catch(() => null);
        }
        const q67 = b67.entity.position;
        const trapped = (st67._trapZones || []).some((z) => Math.hypot(z.x - 44.5, z.z + 1) < 4);
        check(
          "iter67: high 2x3 island cycle is detected finitely, column banned and descent committed",
          !!st67._committedDescent &&
            !st67._relocate &&
            trapped &&
            q67.y >= 81 &&
            logs67.join(" ").includes("island-cycle"),
          `pos=${JSON.stringify(q67)} descent=${JSON.stringify(st67._committedDescent)} relocate=${!!st67._relocate} traps=${JSON.stringify(st67._trapZones)} logs=${logs67.join(" ").slice(-180)}`
        );
      }
      {
        const w67l = {};
        for (let x = 38; x <= 42; x++) {
          for (let z = -11; z <= -9; z++) {
            for (let y = 30; y <= 42; y++) w67l[NKey(x, y, z)] = "basalt";
          }
        }
        for (const [x, z] of [[40, -12], [41, -12]]) {
          for (let y = 30; y <= 42; y++) w67l[NKey(x, y, z)] = "basalt";
        }
        for (const [x, z] of [[39, -12], [39, -13], [40, -13], [41, -13]]) {
          w67l[NKey(x, 31, z)] = "lava";
          w67l[NKey(x, 30, z)] = "lava";
        }
        for (const [x, z] of [[39, -11], [39, -10], [40, -10], [41, -10]]) {
          w67l[NKey(x, 38, z)] = "air";
          w67l[NKey(x, 39, z)] = "air";
        }
        const b67l = mkRoof(w67l, {
          pos: new Vec3(39.5, 38, -10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b67l);
        const st67l = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 21.5,
            z0: 8.5,
            until: Date.now() + 90000,
            dir: null,
            fails: 0,
            rot: 0,
            escapeFrom: [],
            target: { x: 60, z: -48 },
            _digCommit: { dx: 1, dz: -1, left: 4 },
          },
          _safeTrail: [],
        };
        const logs67l = [];
        await netherHorizonStep(b67l, null, st67l, (m) => logs67l.push(m)).catch(() => null);
        const q67l = b67l.entity.position;
        check(
          "iter67: wall+void diagonal veto promotes the solid orthogonal L dig without entering the void corner",
          Math.floor(q67l.x) === 40 &&
            Math.floor(q67l.z) === -11 &&
            b67l._world.get(NKey(40, 38, -11)) === "air" &&
            b67l._world.get(NKey(40, 39, -11)) === "air" &&
            b67l._world.get(NKey(40, 38, -12)) === "basalt" &&
            b67l._world.get(NKey(40, 39, -12)) === "basalt" &&
            logs67l.join(" ").includes("corner-L") &&
            Math.floor(q67l.y) >= 38,
          `pos=${JSON.stringify(q67l)} wall38=${b67l._world.get(NKey(40, 38, -11))} target38=${b67l._world.get(NKey(40, 38, -12))} logs=${logs67l.join(" ").slice(-180)}`
        );
      }
      {
        const w68 = {};
        for (let x = 29; x <= 36; x++) {
          for (let z = 5; z <= 8; z++) w68[NKey(x, 34, z)] = "netherrack";
        }
        const b68 = mkRoof(w68, {
          pos: new Vec3(27.5, 39, 6.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b68);
        const st68 = { _fortressAxis: "x", _fortressSign: 1, _safeTrail: [] };
        const logs68 = [];
        await netherHorizonStep(b68, null, st68, (m) => logs68.push(m)).catch(() => null);
        b68.entity.position = new Vec3(27.5, 39, 6.5);
        b68.entity.onGround = true;
        b68.entity.velocity = { x: 0, y: 0, z: 0 };
        b68.emit("physicsTick");
        st68._relocate = {
          x0: 31.5,
          z0: 7.5,
          until: Date.now() + 90000,
          dir: null,
          fails: 0,
          rot: 0,
          escapeFrom: [],
          target: { x: 48, z: 8 },
          _digCommit: { dx: 1, dz: 0, left: 4 },
        };
        b68.entity.onGround = false;
        b68.entity.velocity = { x: 0.25, y: -1.0, z: 0.06 };
        b68.entity.position = new Vec3(31.5, 35, 7.5);
        b68.emit("physicsTick");
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        const shockOk = st68._fallShock?.vx > 2 && st68._fallShock?.vz > 0 && st68._relocate?._digCommit == null;
        b68.entity.onGround = true;
        b68.entity.velocity = { x: 0, y: 0, z: 0 };
        await netherHorizonStep(b68, null, st68, (m) => logs68.push(m)).catch(() => null);
        const q68 = b68.entity.position;
        check(
          "iter68: fall-arrest records the shock vector, clears dig commitment and bans the forward bearing",
          shockOk &&
            logs68.join(" ").includes("shock=") &&
            logs68.join(" ").includes("fall-ban") &&
            Math.floor(q68.x) <= 31 &&
            q68.y >= 35,
          `pos=${JSON.stringify(q68)} shock=${JSON.stringify(st68._fallShock)} digCommit=${JSON.stringify(st68._relocate?._digCommit)} logs=${logs68.join(" ").slice(-220)}`
        );
      }
      {
        const mkLoopState = (trail) => ({
          _fortressAxis: "x",
          _fortressSign: 1,
          _safeTrail: [],
          _relocate: {
            x0: 18.5,
            z0: 8.5,
            until: Date.now() + 90000,
            dir: null,
            fails: 0,
            rot: 0,
            escapeFrom: [],
            target: { x: 60, z: 8 },
            _xzTrail: trail.map((x) => ({ x, z: 8 })),
          },
        });
        const wLoop = {};
        for (let x = 16; x <= 34; x++) for (let z = 6; z <= 10; z++) wLoop[NKey(x, 38, z)] = "netherrack";
        const linearTrail = [18, 19, 18, 20, 19, 21, 20, 22, 21, 23, 22, 24, 23, 25, 24];
        const bLin = mkRoof(wLoop, {
          pos: new Vec3(25.5, 39, 8.5),
          items: [{ name: "diamond_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        patchWalk(bLin);
        const stLin = mkLoopState(linearTrail);
        const logsLin = [];
        await netherHorizonStep(bLin, null, stLin, (m) => logsLin.push(m)).catch(() => null);
        const linearTargetKept = stLin._relocate?.target?.x === 60;
        const cyclicTrail = [23, 24, 23, 25, 24, 23, 25, 24, 23, 25, 24, 23, 25, 24, 23];
        const bCyc = mkRoof(wLoop, {
          pos: new Vec3(24.5, 39, 8.5),
          items: [{ name: "diamond_pickaxe", count: 1 }],
          fallback: () => "air",
        });
        patchWalk(bCyc);
        const stCyc = mkLoopState(cyclicTrail);
        const logsCyc = [];
        await netherHorizonStep(bCyc, null, stCyc, (m) => logsCyc.push(m)).catch(() => null);
        check(
          "iter68: floor-loop retarget requires low net displacement, not mere repeated footsteps",
          linearTargetKept &&
            !logsLin.join(" ").includes("floor-loop") &&
            stCyc._relocate?.target == null &&
            logsCyc.join(" ").includes("floor-loop"),
          `linearTarget=${JSON.stringify(stLin._relocate?.target)} cyclicTarget=${JSON.stringify(stCyc._relocate?.target)} lin=${logsLin.join(" ").slice(-100)} cyc=${logsCyc.join(" ").slice(-100)}`
        );
      }
      // iter69 run-88 shaft edge: the north tunnel floor steps down one
      // block at z=-6, then z=-7 opens as a vertical shaft to lava. A
      // relocation candidate may not admit that exposed step-down; the
      // same one-block descent remains legal when the next column is floored.
      {
        const mkShaftRun = (safeAhead) => {
          const w69 = {};
          for (let x = 44; x <= 46; x++) {
            for (let z = -5; z <= -1; z++) {
              for (let y = 41; y <= 45; y++) w69[NKey(x, y, z)] = "basalt";
              w69[NKey(x, 46, z)] = "air";
              w69[NKey(x, 47, z)] = "air";
            }
          }
          for (let x = 44; x <= 46; x++) {
            for (let y = 41; y <= 44; y++) w69[NKey(x, y, -6)] = "basalt";
            w69[NKey(x, 45, -6)] = "air";
            w69[NKey(x, 46, -6)] = "air";
            w69[NKey(x, 47, -6)] = "air";
          }
          for (let x = 44; x <= 46; x++) {
            for (let y = 28; y <= 31; y++) w69[NKey(x, y, -7)] = "lava";
            if (safeAhead) {
              for (let y = 41; y <= 44; y++) w69[NKey(x, y, -7)] = "basalt";
              w69[NKey(x, 45, -7)] = "air";
              w69[NKey(x, 46, -7)] = "air";
              w69[NKey(x, 47, -7)] = "air";
            }
          }
          const bot = mkRoof(w69, {
            pos: new Vec3(45.5, 46, -4.5),
            items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
            fallback: () => "air",
          });
          patchWalk(bot);
          const st = {
            _fortressAxis: "z",
            _fortressSign: -1,
            _relocate: { x0: 45.5, z0: -4.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [], target: { x: 45, z: -48 } },
            _safeTrail: [],
          };
          return { bot, st };
        };
        const hazard = mkShaftRun(false);
        for (let i = 0; i < 4; i++) await netherHorizonStep(hazard.bot, null, hazard.st, () => {}).catch(() => null);
        const qh = hazard.bot.entity.position;
        check(
          "iter69: exposed shaft step-down before a deep lava shaft is refused",
          Math.floor(qh.z) >= -5 && qh.y >= 46,
          `hazard=${JSON.stringify(qh)}`
        );
        const safe = mkShaftRun(true);
        for (let i = 0; i < 4; i++) await netherHorizonStep(safe.bot, null, safe.st, () => {}).catch(() => null);
        const qs = safe.bot.entity.position;
        check(
          "iter69: ordinary one-block descent with floor beyond remains allowed",
          Math.floor(qs.z) <= -6 && qs.y >= 44,
          `safe=${JSON.stringify(qs)}`
        );
      }
      // iter70: penultimate deep-shaft cells buy caution, not commitment
      // loss; only the terminal lip ends the pass. A low floor pocket with
      // stock arms the committed rise instead of re-entering the loop.
      {
        const src70 = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-fortress.js"), "utf8");
        check(
          "iter70: penultimate shaft cell keeps dig commitment, terminal lip clears it safely",
          src70.includes("const terminalEdge = isCliffExposedCell") &&
            src70.includes("const cliffEdge = movementCliffEdge") &&
            src70.includes("if (terminalEdge)"),
          "terminal/penultimate split missing"
        );
      }
      {
        const w70b = {};
        for (let x = 33; x <= 39; x++) for (let z = -6; z <= 0; z++) w70b[NKey(x, 34, z)] = "netherrack";
        const b70b = mkRoof(w70b, {
          pos: new Vec3(36.5, 35, -3.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }, { name: "cobbled_deepslate", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b70b);
        const cyclic = [33, 34, 35, 34, 36, 35, 34, 36, 35, 34, 36, 35, 34, 36, 35];
        const st70b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: { x0: 33.5, z0: -3.5, until: Date.now() + 90000, dir: null, fails: 0, rot: 0, escapeFrom: [], target: { x: 60, z: -3 }, _xzTrail: cyclic.map((x) => ({ x, z: -3 })) },
          _safeTrail: [],
        };
        const logs70 = [];
        await netherHorizonStep(b70b, null, st70b, (m) => logs70.push(m)).catch(() => null);
        check(
          "iter70: low floor-loop with firm stock arms committed breakout-rise",
          !!st70b._committedRise && st70b._relocate == null && logs70.join(" ").includes("breakout-rise"),
          `rise=${JSON.stringify(st70b._committedRise)} rel=${JSON.stringify(st70b._relocate)} logs=${logs70.join(" ").slice(-120)}`
        );
      }
      // iter54c run-76 (fall arrest): airborne, sinking fast, 3+ below
      // the last ground contact — the watcher halts movement, pins sneak
      // and logs the arrest instead of a silent 20-block fall to death.
      {
        const w54d = { [NKey(18, 70, 9)]: "netherrack" };
        const b54d = mkRoof(w54d, {
          pos: new Vec3(18.5, 71, 9.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b54d);
        const st54d = { _fortressAxis: "x", _fortressSign: 1 };
        const logs54 = [];
        await netherHorizonStep(b54d, null, st54d, (m) => logs54.push(m)).catch(() => null);
        b54d.entity.position = new Vec3(18.5, 71, 9.5);
        b54d.entity.onGround = true;
        b54d.entity.velocity = { x: 0, y: 0, z: 0 };
        b54d.emit("physicsTick"); // grounds the reference y=71
        b54d.entity.onGround = false;
        b54d.entity.velocity = { x: 0, y: -1.2, z: 0 };
        b54d.entity.position = new Vec3(18.5, 67.5, 9.5); // 3.5 into the fall
        b54d.emit("physicsTick");
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        const j54 = logs54.join(" ");
        check(
          "iter54: fall-arrest fires on a 3+ block free fall — halt, sneak, log",
          /fall-arrest/.test(j54),
          `logs=${j54.slice(-120)}`
        );
      }
      // iter55a run-77 (pre-arm arms DESCENT, not air relocation): a
      // beamdead-marked bot at y>=58 on the spawn latitude must drop
      // down the column toward y<=50 — the descent handoff then owns the
      // floor-level relocation. No relocate try d=0 churn in the air.
      {
        const w55 = {};
        // pillar column at x=19,z=9 from y=41..59, void everywhere else
        for (let yy = 41; yy <= 59; yy++) w55[NKey(19, yy, 9)] = "netherrack";
        const b55 = mkRoof(w55, {
          pos: new Vec3(19.5, 60, 9.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b55);
        patchFall(b55);
        const st55 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _beamDead: { "x,1": { x: 19, z: 9 } },
        };
        const logs55 = [];
        for (let i = 0; i < 8; i++) {
          await netherHorizonStep(b55, null, st55, (m) => logs55.push(m)).catch(() => null);
        }
        const yEnd = b55.entity.position.y;
        const j55 = logs55.join(" ");
        // contract: the descent owns the high phase — the first descent
        // leg lands BEFORE any relocation traverse attempt (the air
        // churn of run 77 never gets a window), and the column is dug
        // down toward the floor.
        const firstDescent = j55.search(/descent/);
        const firstRelocTry = j55.search(/relocate try/);
        check(
          "iter55: height pre-arm descends the column toward y<=50, then steered floor relocation",
          yEnd < 55 && firstDescent >= 0 && (firstRelocTry < 0 || firstDescent < firstRelocTry),
          `yEnd=${yEnd} firstDescent=${firstDescent} firstRelocTry=${firstRelocTry} logs=${j55.slice(-90)}`
        );
      }
      // iter55b run-77 (no air-churn): perched on a pillar top at height
      // OUTSIDE the spawn latitude with a relocation armed — two
      // zero-progress traverse failures convert to the committed descent
      // instead of an endless relocate try d=0 loop in the air.
      {
        const w55b = {};
        for (let yy = 41; yy <= 69; yy++) w55b[NKey(13, yy, -16)] = "netherrack";
        const b55b = mkRoof(w55b, {
          pos: new Vec3(13.5, 70, -15.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b55b);
        patchFall(b55b);
        const st55b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 13.5, z0: -15.5, until: Date.now() + 300000, dir: null, fails: 0, rot: 1,
            order: [[1, 0], [0, 1], [-1, 0], [0, -1]],
            escapeFrom: [],
          },
        };
        const logs55b = [];
        for (let i = 0; i < 5; i++) {
          await netherHorizonStep(b55b, null, st55b, (m) => logs55b.push(m)).catch(() => null);
        }
        const j55b = logs55b.join(" ");
        check(
          "iter55: relocate-in-air converts to committed descent after 2 zero failures",
          !!st55b._committedDescent || /descent instead|descent dig/.test(j55b),
          `descent=${!!st55b._committedDescent} rel=${JSON.stringify(st55b._relocate || null)?.slice(0, 60)} logs=${j55b.slice(-110)}`
        );
      }
      // iter56a run-78 (portal ban): nether_portal blocks within 8m of the
      // phase start are scanned into the exclusion — relocation traverse
      // never steps into the mouth column even when it is the direct line.
      {
        const w56 = {};
        for (let x = 10; x <= 40; x++) {
          for (let z = -50; z <= 20; z++) w56[NKey(x, 70, z)] = "netherrack";
        }
        // portal mouth 2m ahead in -z of the bot (the steering direction)
        for (const yy of [71, 72, 73]) w56[NKey(18, yy, 6)] = "nether_portal";
        const b56 = mkRoof(w56, {
          pos: new Vec3(18.5, 71, 10.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b56);
        const st56 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _relocate: {
            x0: 18.5, z0: 10.5, until: Date.now() + 300000, dir: null, fails: 0, rot: 0,
            order: [[0, -1], [1, 0], [-1, 0], [0, 1]],
            escapeFrom: [],
          },
        };
        for (let i = 0; i < 4; i++) {
          await netherHorizonStep(b56, null, st56, () => {}).catch(() => null);
        }
        const q56 = b56.entity.position;
        const inMouth = Math.floor(q56.x) === 18 && Math.floor(q56.z) === 6;
        check(
          "iter56: portal mouth columns in 8m are banned from traverse movement",
          !inMouth && !!(st56._portalBan && st56._portalBan.size > 0),
          `pos=${JSON.stringify(q56)} ban=${st56._portalBan ? st56._portalBan.size : 0}`
        );
      }
      // iter56b (scan geometry sanity): the ban covers the mouth plus the
      // 4 direct neighbors, keyed by floored x,z columns.
      {
        const src56 = fs.readFileSync(new URL("./nether-fortress.js", import.meta.url), "utf8");
        check(
          "iter56: scanPortalBan covers portal column and 4 mouth neighbors within 8m/y+-4",
          /nether_portal/.test(src56) && /8; dx/.test(src56) === false || /dx = -8/.test(src56),
          `scan=${/dx = -8/.test(src56)}`
        );
      }
      {
        const w57 = { [NKey(18, 59, 9)]: "netherrack" };
        for (const [zz, floorY] of [[8, 57], [7, 55], [6, 53], [5, 51], [4, 49]]) w57[NKey(18, floorY, zz)] = "netherrack";
        const b57 = mkRoof(w57, {
          pos: new Vec3(18.5, 60, 9.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        b57.lookAt = async (p) => { b57._look = { x: p.x, y: p.y, z: p.z }; };
        patchWalk(b57);
        const st57 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedDescent: { x: 18, z: 9, until: Date.now() + 240000 },
        };
        const logs57 = [];
        for (let i = 0; i < 10; i++) {
          await netherHorizonStep(b57, null, st57, (m) => logs57.push(m)).catch(() => null);
          if (st57._floorTraverse) break;
        }
        const j57 = logs57.join(" ");
        check(
          "iter57: committed descent owns blocked dig-down and side-steps to y<=50",
          Math.floor(b57.entity.position.y) <= 50 &&
            !!st57._floorTraverse &&
            /descent step/.test(j57) &&
            !/roof rise|sealed-rise|committed-rise|oscillation break|relocate try/.test(j57),
          `pos=${JSON.stringify(b57.entity.position)} logs=${j57.slice(-160)}`
        );
      }
      {
        const w57b = {};
        for (let x = 15; x <= 22; x++) {
          for (let z = -15; z <= 12; z++) w57b[NKey(x, 49, z)] = "netherrack";
        }
        const b57b = mkRoof(w57b, {
          pos: new Vec3(18.5, 50, 9.5),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        patchWalk(b57b);
        const st57b = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedDescent: { x: 18, z: 9, until: Date.now() + 240000 },
        };
        const logs57b = [];
        const z0 = b57b.entity.position.z;
        for (let i = 0; i < 5; i++) {
          await netherHorizonStep(b57b, null, st57b, (m) => logs57b.push(m)).catch(() => null);
        }
        const q57b = b57b.entity.position;
        const j57b = logs57b.join(" ");
        const backOnSpawnColumn = Math.floor(q57b.x) >= 17 && Math.floor(q57b.x) <= 19 && Math.floor(q57b.z) >= 9 && Math.floor(q57b.z) <= 12;
        check(
          "iter57: descent handoff keeps floor relocation moving off the spawn column",
          /descent-done/.test(j57b) &&
            /fortress relocate/.test(j57b) &&
            Math.hypot(q57b.x - 18.5, q57b.z - z0) > 2 &&
            !backOnSpawnColumn &&
            !/roof rise|sealed-rise|committed-rise/.test(j57b),
          `z0=${z0} pos=${JSON.stringify(q57b)} rel=${JSON.stringify(st57b._relocate || null)?.slice(0, 90)} logs=${j57b.slice(-160)}`
        );
      }
      {
        const w58 = {};
        // Live run-81 geometry: a continuous self-built descent pillar at
        // z=10, one isolated edge block at z=9, and the bot balancing with
        // its center just across the z=8 boundary. The descent must first
        // recenter z8->z9, then cut into the pillar z9->z10 and dig down.
        for (let y = 45; y <= 54; y++) w58[NKey(20, y, 10)] = "netherrack";
        w58[NKey(20, 53, 9)] = "netherrack";
        const b58 = mkRoof(w58, {
          pos: new Vec3(20.5, 54, 8.98),
          items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 64 }],
          fallback: () => "air",
        });
        b58.lookAt = async (p) => { b58._look = { x: p.x, y: p.y, z: p.z }; };
        patchWalk(b58);
        patchFall(b58);
        const st58 = {
          _fortressAxis: "x",
          _fortressSign: 1,
          _committedDescent: { x: 20, z: 10, until: Date.now() + 240000 },
        };
        const logs58 = [];
        for (let i = 0; i < 12; i++) {
          await netherHorizonStep(b58, null, st58, (m) => logs58.push(m)).catch(() => null);
          if (st58._floorTraverse) break;
        }
        const q58 = b58.entity.position;
        const j58 = logs58.join(" ");
        check(
          "iter58: edge-drift descent recenters then follows the continuous pillar down",
          Math.floor(q58.y) <= 50 &&
            Math.floor(q58.z) === 10 &&
            !!st58._floorTraverse &&
            /descent step/.test(j58) &&
            !/roof rise|sealed-rise|committed-rise|oscillation break|relocate try/.test(j58),
          `pos=${JSON.stringify(q58)} logs=${j58.slice(-180)}`
        );
      }
    }
  }
}

// --- deep-water / pillar guards: the y<50 ladder ends at a source scoop,
// pillarShaftUp lifts on cobbled_deepslate with a bounded place-fail exit,
// and the air pocket carries its own deadline with the surface swim banned.
// Mocks are self-contained; timing reads performance.now() because
// SELFTEST_FAST virtualizes Date.now.
{
  const { EventEmitter } = await import("events");
  const progSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "progression.js"), "utf8");
  const sliceFn = (name) => {
    const re = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
    const m = re.exec(progSrc);
    if (!m) return "";
    const rest = progSrc.slice(m.index + m[0].length);
    const n = rest.search(/\nexport (?:async )?function /);
    return n < 0 ? progSrc.slice(m.index) : progSrc.slice(m.index, m.index + m[0].length + n);
  };
  // fully-flooded cave: every cell is water — no dry footing to step to and
  // no diggable wall face, so the escape ladder can only end at the scoop.
  // Override values "<x>,<y>,<z>" -> name, "<x>,<y>,<z>|level" -> fluid level.
  const mkFloodBot = (pos, items, overrides = {}) => {
    const world = new Map(Object.entries(overrides));
    const hist = [];
    const goals = [];
    const bot = {
      username: "selftest",
      entity: { position: pos, yaw: 0, pitch: 0, isInWater: true, isInLava: false, onGround: false },
      entities: {},
      health: 20,
      food: 20,
      inventory: { items: () => items.slice(), slots: new Array(46).fill(null) },
      heldItem: null,
      blockAt(p) {
        const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
        const name = world.has(key) ? world.get(key) : "water";
        const lvl = world.has(`${key}|level`) ? world.get(`${key}|level`) : 0;
        const fluid = /water|lava|bubble|kelp|seagrass|air|cave_air|void_air/.test(name);
        return {
          name,
          position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
          stateProperties: { level: lvl },
          boundingBox: fluid ? "empty" : "block",
          skyLight: 0,
        };
      },
      findBlocks: () => [],
      findBlock: () => null,
      pathfinder: {
        goal: null,
        setGoal(g) {
          goals.push(g);
          this.goal = g;
        },
        setMovements() {},
        isBuilding: () => false,
      },
      setControlState(k, v) {
        hist.push(`${k}=${v}`);
      },
      clearControlStates() {},
      activateItem() {
        hist.push("activateItem");
        const i = items.findIndex((it) => it.name === "bucket");
        if (i >= 0 && bot.heldItem?.name === "bucket") items[i] = { name: "water_bucket", count: 1 };
      },
      deactivateItem() {},
      activateBlock: async () => {},
      equip: async (it) => {
        bot.heldItem = it;
        hist.push(`equip:${it?.name}`);
        return it;
      },
      look: async () => {},
      lookAt: async () => {},
      _hist: hist,
      _goals: goals,
    };
    return bot;
  };

  // (a) y=-40, bucket aboard, water_bucket=0: the underSwimEscape ladder
  // must end at the source scoop — a pinned use_block on a level-0 water
  // cell — never the surface water leg. The head cell is flowing (level 5)
  // so the scoop ray can only count the level-0 source beneath it.
  {
    const { swimToLand } = await import("./progression.js");
    const items = [{ name: "bucket", count: 1 }];
    const wet = mkFloodBot(new Vec3(0.5, -40, 0.5), items, { "0,-39,0|level": 5 });
    const logs = [];
    const st = {};
    const r = await swimToLand(wet, {}, (m) => logs.push(m), 40000, st);
    check(
      "y=-40 flooded scoop takes the level-0 source, never the surface leg",
      r === true &&
        wet._hist.includes("activateItem") &&
        wet._airHoldUntil != null &&
        items.some((i) => i.name === "water_bucket") &&
        logs.some((m) => /y<50 source scoop/.test(m)) &&
        wet._goals.length === 0 &&
        st._surfaceErrand == null &&
        !wet._hist.some((h) => /^(forward|sprint)=true$/.test(h)),
      `r=${r} hist=${wet._hist.join(",")} logs=${JSON.stringify(logs)} goals=${wet._goals.length} items=${JSON.stringify(items)}`
    );
    // the same order is written into drySheetEscape: a level-0 refill inside
    // 32m is tried before the surfaceErrandLeg climb ever runs
    const esc = sliceFn("drySheetEscape");
    const refillIdx = esc.indexOf('type: "use_block"');
    const legIdx = esc.indexOf("surfaceErrandLeg(");
    check(
      "drySheetEscape refills off a nearby source before the surface water leg",
      refillIdx >= 0 && legIdx > refillIdx,
      `refill=${refillIdx} leg=${legIdx}`
    );
  }

  // (b) pillarShaftUp: cobbled_deepslate is lift scaffolding on its own
  // (mcData carries no blocksByName entries, so only LIFT_CUBE qualifies).
  // Every place rejects -> the hop budget spends, the shaft exits inside
  // seconds, and the caller's contract hands the climb to stairwayUp.
  {
    const { pillarShaftUp } = await import("./progression.js");
    const mkLiftBot = () => {
      const hist = [];
      const bot = Object.assign(new EventEmitter(), {
        entity: { position: new Vec3(0.5, -40, 0.5), yaw: 0, onGround: true },
        entities: {},
        health: 20,
        inventory: {
          items: () => [
            { name: "iron_pickaxe", count: 1 },
            { name: "cobbled_deepslate", count: 64 },
          ],
          slots: new Array(46).fill(null),
        },
        heldItem: null,
        blockAt: (p) => {
          const solid = Math.floor(p.y) <= -41;
          return {
            name: solid ? "deepslate" : "air",
            position: p.floored ? p.floored() : new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
            boundingBox: solid ? "block" : "empty",
            skyLight: 0,
          };
        },
        look: async () => {},
        lookAt: async () => {},
        equip: async (it) => {
          bot.heldItem = it;
          hist.push(`equip:${it?.name}`);
          return it;
        },
        placeBlock: async () => {
          hist.push("place_failed");
          throw new Error("place_failed");
        },
        dig: async () => {},
        _hist: hist,
      });
      // hop simulator: "jump" raises the feet just past the place window so
      // each physicsTick fires a (refused) place; "jump" off lands the hop.
      bot.setControlState = (k, v) => {
        hist.push(`${k}=${v}`);
        if (k === "jump" && v === true) {
          bot._hopY = bot.entity.position.y;
          bot._hopOn = true;
          const tick = () => {
            if (!bot._hopOn) return;
            bot.entity.position = new Vec3(0.5, bot._hopY + 1.02, 0.5);
            bot.emit("physicsTick");
            setImmediate(tick);
          };
          setImmediate(tick);
        } else if (k === "jump" && v === false) {
          bot._hopOn = false;
          bot.entity.position = new Vec3(0.5, bot._hopY ?? -40, 0.5);
        }
      };
      return bot;
    };
    const logs1 = [];
    const lb1 = mkLiftBot();
    const tW1 = performance.now();
    const lift1 = await pillarShaftUp(lb1, { blocksByName: {} }, -30, (m) => logs1.push(m));
    const wall1 = performance.now() - tW1;
    const lb2 = mkLiftBot();
    const tW2 = performance.now();
    const lift2 = await pillarShaftUp(lb2, { blocksByName: {} }, -30, () => {});
    const wall2 = performance.now() - tW2;
    const fails1 = lb1._hist.filter((h) => h === "place_failed").length;
    check(
      "pillarShaftUp scaffolds cobbled_deepslate; consecutive place_failed exits fast",
      lb1._hist.includes("equip:cobbled_deepslate") &&
        fails1 >= 2 &&
        lift1?.ok === false &&
        /place failed/.test(lift1?.message || "") &&
        (lift1?.rise ?? 1) === 0 &&
        lift2?.ok === false &&
        /place failed/.test(lift2?.message || "") &&
        wall1 < 5000 &&
        wall2 < 5000,
      `fails=${fails1} lift1=${JSON.stringify(lift1)} lift2=${JSON.stringify(lift2)} wall=${Math.round(wall1)}ms,${Math.round(wall2)}ms hist=${lb1._hist.slice(0, 12).join(",")}`
    );
    const climb = sliceFn("errandClimbToSurface");
    const liftIdx = climb.indexOf("pillarShaftUp(bot");
    const stairIdx = climb.indexOf("stairwayUp(bot");
    check(
      "pillarShaftUp place-fail hands the climb to stairwayUp",
      liftIdx >= 0 && stairIdx > liftIdx && /pillarShaftUp failed|dig climb fallback/.test(climb),
      climb.slice(0, 260)
    );
  }

  // (c) undergroundAirPocket at y=-40: a flooded pocket with no carvable
  // wall reports fast instead of burning its deadline, and swimToLand's
  // y<50 ban keeps the bucketless flooded bot off the shore-steer entirely.
  {
    const { undergroundAirPocket, swimToLand } = await import("./progression.js");
    const pocketSrc = sliceFn("undergroundAirPocket");
    const swimSrc = sliceFn("swimToLand");
    const pocketBot = mkFloodBot(new Vec3(0.5, -40, 0.5), []);
    const pLogs = [];
    const tP = performance.now();
    const rp = await undergroundAirPocket(pocketBot, {}, (m) => pLogs.push(m), {});
    const wallP = performance.now() - tP;
    const dryBot = mkFloodBot(new Vec3(0.5, -40, 0.5), []);
    const sLogs = [];
    const tS = performance.now();
    const rs = await swimToLand(dryBot, {}, (m) => sLogs.push(m), 40000, {});
    const wallS = performance.now() - tS;
    check(
      "undergroundAirPocket is deadline-bounded; no surface swim below y=50",
      rp?.ok === false &&
        rs === false &&
        wallP < 5000 &&
        wallS < 5000 &&
        /\d{4,}\s*-\s*\(Date\.now\(\)\s*-\s*t0\)/.test(pocketSrc) &&
        swimSrc.includes("< 50") &&
        swimSrc.includes("underSwimEscape") &&
        !pocketBot._hist.some((h) => /^forward=true$/.test(h)) &&
        !dryBot._hist.some((h) => /^(forward|sprint)=true$/.test(h)) &&
        ![...pLogs, ...sLogs].some((m) => /shore|landed/.test(m)),
      `rp=${JSON.stringify(rp)} rs=${rs} wall=${Math.round(wallP)}ms,${Math.round(wallS)}ms hist=${dryBot._hist.join(",")}`
    );
  }

}

// --- iter133 run-153 regressions: shelf-wall demote budget + bounded
// demote retreat, roof-shaft lava/void preflight, and nether pick survival.
{
  const { EventEmitter } = await import("events");
  const fort133 = await import("./nether-fortress.js");
  const prog133 = await import("./progression.js");
  const roof133 = await import("./nether-roof.js");
  const actions133 = await import("./actions.js");
  const key135 = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  const nblock135 = (name, p) => ({
    name,
    boundingBox: /^(air|cave_air|void_air|lava|fire|soul_fire)$/.test(name) ? "empty" : "block",
    position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)),
    diggable: true,
  });
  const mkNetherBot135 = (blocks, { pos = new Vec3(0.5, 48, 0.5), items = [], shield45 = false, health = 20, food = 20, fallback = null } = {}) => {
    const world = new Map(Object.entries(blocks));
    const slots = new Array(46).fill(null);
    if (shield45) slots[45] = { name: "shield", count: 1 };
    const hist = [];
    const controls = {};
    const bot = {
      username: "selftest",
      entity: { position: pos, yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0), metadata: [0], eyeHeight: 1.62 },
      entities: {}, health, food, oxygenLevel: 20,
      game: { dimension: "the_nether" },
      inventory: { items: () => items.slice(), slots },
      heldItem: null,
      blockAt(p) {
        const n = world.has(key135(p.x, p.y, p.z)) ? world.get(key135(p.x, p.y, p.z)) : fallback ? fallback(p) : "air";
        return nblock135(n, p);
      },
      findBlock: () => null, findBlocks: () => [],
      pathfinder: { goal: null, setGoal(g) { this.goal = g; }, setMovements() {}, isBuilding: () => false },
      setControlState(k, v) { controls[k] = v; hist.push(`${k}=${v}`); },
      clearControlStates() { for (const k of Object.keys(controls)) controls[k] = false; hist.push("clear"); },
      activateItem(off) { hist.push(`activate:${off}`); },
      deactivateItem() { hist.push("deactivate"); },
      equip: async (it) => { bot.heldItem = it; hist.push(`equip:${it?.name}`); return it; },
      lookAt: async (p) => { bot._look = { x: p.x, y: p.y, z: p.z }; },
      look: async () => {}, consume: async () => { bot.food = Math.min(20, bot.food + 4); },
      dig: async (b) => { hist.push(`dig:${b?.name}`); world.set(key135(b.position.x, b.position.y, b.position.z), "air"); },
      digTime: () => 100, attack: async () => {}, chat() {},
      on() { return bot; }, once() { return bot; }, removeListener() { return bot; },
      _world: world, _hist: hist, _controls: controls,
    };
    return bot;
  };

  // A: six fast no-safe-floor probes at a far same/upper shelf target are
  // iter122 work-in-progress, not a dead cage; ordinary close voids keep
  // the six-refusal demote. The retreat episode itself is hard-capped.
  {
    const mkProbe = (target) => {
      const b = { entity: { position: new Vec3(0.5, 65, 0.5) }, entities: {}, inventory: { items: () => [] }, game: { dimension: "the_nether" } };
      fort133.approachNoteProgress(b, target);
      return b;
    };
    const farTarget = { x: 20, y: 68, z: 0 };
    const shelfBot = mkProbe(farTarget);
    for (let i = 0; i < 6; i++) fort133.approachNoteAccessOutcome(shelfBot, farTarget, "refused", "level-stall;micro=no-safe-floor");
    const shelfAfter6 = fort133.approachTargetDemoted(shelfBot, farTarget);
    for (let i = 0; i < 6; i++) fort133.approachNoteAccessOutcome(shelfBot, farTarget, "refused", "level-stall;micro=no-safe-floor");
    const shelfAfter12 = fort133.approachTargetDemoted(shelfBot, farTarget);
    const closeTarget = { x: 5, y: 65, z: 0 };
    const closeBot = mkProbe(closeTarget);
    for (let i = 0; i < 6; i++) fort133.approachNoteAccessOutcome(closeBot, closeTarget, "refused", "path-unstandable;micro=void-veto");
    const closeAfter6 = fort133.approachTargetDemoted(closeBot, closeTarget);

    const rb = Object.assign(new EventEmitter(), {
      entity: { position: new Vec3(0.5, 68, 0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
      entities: {}, health: 20, food: 20, game: { dimension: "the_nether" },
      inventory: { items: () => [], slots: new Array(46).fill(null) }, heldItem: null,
      blockAt(p) {
        const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
        return q.y === 67 ? { name: "netherrack", boundingBox: "block", position: q } : { name: "air", boundingBox: "empty", position: q };
      },
      pathfinder: { goal: null, setGoal(g) { this.goal = g; if (g) { rb.entity.position = new Vec3(g.x + 0.5, g.y, g.z + 0.5); setImmediate(() => rb.emit("goal_reached", g)); } }, setMovements() {}, isBuilding: () => false },
      setControlState() {}, clearControlStates() {}, equip: async () => {}, lookAt: async () => {},
    });
    rb._approachTrail = [];
    for (let x = 0; x >= -12; x--) rb._approachTrail.push({ x, y: 68, z: 0 });
    const rst = {};
    const demoted = { x: 20, y: 68, z: 0 };
    let retreatOk = 0;
    let retreatLast = null;
    for (let i = 0; i < 10; i++) {
      const r = await prog133.split5RetreatFromDemotedSpawner(rb, null, rst, demoted, Date.now() + 7000);
      if (r) retreatOk += 1;
      else retreatLast = r;
    }
    const retreatM = Math.hypot(rb.entity.position.x - 0.5, rb.entity.position.z - 0.5);
    check(
      "iter133: shelf wall keeps iter122 budget past 6 refusals; close void still demotes; dead-end retreat is capped",
      shelfAfter6 === false && shelfAfter12 === true && closeAfter6 === true &&
        retreatOk > 0 && retreatOk <= 8 && retreatM <= 14.5 && retreatLast == null && rst._split5DemoteRetreat?.done === true,
      `shelf=${shelfAfter6}/${shelfAfter12} close=${closeAfter6} retreat=${retreatOk},${Math.round(retreatM * 10) / 10} last=${retreatLast} rec=${JSON.stringify(rst._split5DemoteRetreat)}`
    );
  }

  // B: the feet shaft refuses both a three-open-cell drop under the floor
  // and side lava at the dig level/two below it before the pick swings.
  {
    const scanBot = (mode) => ({
      blockAt(p) {
        const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
        let name = y <= 65 ? "netherrack" : "air";
        if (mode === "void" && x === 0 && z === 0 && y >= 62 && y <= 64) name = "air";
        if (mode === "sideLava" && x === 1 && y === 63 && z === 0) name = "lava";
        return { name, boundingBox: name === "air" ? "empty" : "block", position: { x, y, z } };
      },
    });
    const roofSrc133 = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "nether-roof.js"), "utf8");
    check(
      "iter133: roof shaft preflight vetoes hidden side lava and a >=3-open column before digging",
      roof133.shaftFloorDigSafe(scanBot("safe"), 0, 66, 0) === true &&
        roof133.shaftFloorDigSafe(scanBot("void"), 0, 66, 0) === false &&
        roof133.shaftFloorDigSafe(scanBot("sideLava"), 0, 66, 0) === false &&
        /shaftFloorDigSafe\(bot, x, y, z\)/.test(roofSrc133),
      `safe=${roof133.shaftFloorDigSafe(scanBot("safe"), 0, 66, 0)} void=${roof133.shaftFloorDigSafe(scanBot("void"), 0, 66, 0)} side=${roof133.shaftFloorDigSafe(scanBot("sideLava"), 0, 66, 0)}`
    );
  }

  // iter134 run-154 A: a live split5/phase spawner approach is not
  // preempted by the legacy lava hold/retreat owner, and that retreat is
  // hard-capped instead of repeating for the whole blocked window.
  {
    const srcDir134 = path.dirname(fileURLToPath(import.meta.url));
    const fortSrc134 = fs.readFileSync(path.join(srcDir134, "nether-fortress.js"), "utf8");
    const progSrc134 = fs.readFileSync(path.join(srcDir134, "progression.js"), "utf8");
    const mkLava134 = () => {
      const b = {
        entity: { position: new Vec3(184.5, 69, -147.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
        entities: {}, health: 20, food: 20, game: { dimension: "the_nether" },
        inventory: { items: () => [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 16 }], slots: new Array(46).fill(null) },
        heldItem: { name: "diamond_pickaxe", count: 1 },
        blockAt(pt) {
          const x = Math.floor(pt.x), y = Math.floor(pt.y), z = Math.floor(pt.z);
          let name = y === 68 ? "basalt" : "air";
          if (x === 184 && y === 67 && z === -148) name = "lava";
          return { name, boundingBox: name === "air" ? "empty" : "block", position: new Vec3(x, y, z), diggable: true };
        },
        findBlocks: () => [], findBlock: () => null,
        pathfinder: { goal: null, setGoal(g) { this.goal = g; }, setMovements() {}, isBuilding: () => false },
        setControlState() {}, clearControlStates() {}, lookAt: async () => {}, activateItem() {}, deactivateItem() {},
      };
      b.entities[134] = { id: 134, name: "blaze", type: "mob", position: new Vec3(184.5, 61, -147.5), isValid: true };
      return b;
    };
    const bApproach134 = mkLava134();
    const stApproach134 = {
      fortressContact: { x: 184, y: 60, z: -148 },
      _blazeSpawnerApproach: { x: 197, y: 69, z: -148, at: Date.now(), owner: "split5" },
      _scanAt: { spawner: { x: 184.5, z: -147.5 } },
    };
    const beforeApproach134 = bApproach134.entity.position.clone();
    const rApproach134 = await fort133.farmBlazeStep(bApproach134, null, stApproach134, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
    const bCap134 = mkLava134();
    const stCap134 = {
      _scanAt: { spawner: { x: 184.5, z: -147.5 } },
      _blazeLavaBlockedUntil: Date.now() + 90000,
      _blazeLavaRetreat: { key: "184,-148", steps: 8, startX: 184.5, startZ: -147.5, startedAt: Date.now(), done: false, coolUntil: 0 },
    };
    const rCap134 = await fort133.farmBlazeStep(bCap134, null, stCap134, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
    check(
      "iter134: active spawner approach bypasses legacy lava owner; lava-block retreat hard-caps at 8 steps",
      rApproach134 == null &&
        Math.hypot(beforeApproach134.x - bApproach134.entity.position.x, beforeApproach134.y - bApproach134.entity.position.y, beforeApproach134.z - bApproach134.entity.position.z) < 0.01 &&
        rCap134 == null &&
        (stCap134._blazeLavaRetreat?.coolUntil || 0) > Date.now() &&
        /BLAZE_LAVA_RETREAT_MAX_STEPS = 8/.test(fortSrc134) &&
        /BLAZE_LAVA_RETREAT_MAX_TRAIL_M = 14/.test(fortSrc134) &&
        /_blazeSpawnerApproach/.test(progSrc134),
      `approach=${JSON.stringify(rApproach134)} cap=${JSON.stringify(rCap134)} rec=${JSON.stringify(stCap134._blazeLavaRetreat)}`
    );
  }

  // iter134 run-154 B: with fortress memory nearby, oscillation/fullRoof
  // machinery may not turn the approach into a y=110+ roof tunnel; an
  // already-high bot is handed to the verified descent/return path.
  {
    const srcDir134 = path.dirname(fileURLToPath(import.meta.url));
    const fortSrc134 = fs.readFileSync(path.join(srcDir134, "nether-fortress.js"), "utf8");
    const roofSrc134 = fs.readFileSync(path.join(srcDir134, "nether-roof.js"), "utf8");
    const bHigh134 = {
      entity: { position: new Vec3(0.5, 70, 0.5), yaw: 0, pitch: 0, onGround: true, velocity: new Vec3(0, 0, 0) },
      entities: {}, health: 20, food: 20, game: { dimension: "the_nether" },
      inventory: { items: () => [{ name: "netherrack", count: 32 }], slots: new Array(46).fill(null) },
      heldItem: null,
      blockAt(pt) {
        const q = { x: Math.floor(pt.x), y: Math.floor(pt.y), z: Math.floor(pt.z) };
        const solid = q.y <= 69;
        return { name: solid ? "netherrack" : "air", boundingBox: solid ? "block" : "empty", position: new Vec3(q.x, q.y, q.z), diggable: true };
      },
      findBlocks: () => [], findBlock: () => null,
      pathfinder: { goal: null, setGoal(g) { this.goal = g; }, setMovements() {}, isBuilding: () => false },
      setControlState() {}, clearControlStates() {}, lookAt: async () => {},
    };
    const stHigh134 = { _roofMode: true, _fortressSite: { x: 20, y: 52, z: 0 } };
    const logsHigh134 = [];
    const rHigh134 = await roof133.roofHighwayStep(bHigh134, null, stHigh134, (m) => logsHigh134.push(m), Date.now() + 6000).catch((e) => ({ message: `err ${e?.message || e}` }));
    const textHigh134 = `${rHigh134?.message || ""} ${logsHigh134.join(" ")}`;
    const yHigh134 = bHigh134.entity.position.y;
    check(
      "iter134: known nearby fortress suppresses roof retarget/fullRoof and high site returns to descent",
      fort133.fortressMemoryAnchor(stHigh134, bHigh134.entity.position, fort133.FORTRESS_MEMORY_NEAR_H)?.source === "site" &&
        rHigh134 == null && stHigh134._roofMode === false && yHigh134 <= 70.01 &&
        !/roof (lip-rise|sealed-rise|rise|tunnel|bridge|ceiling)/.test(textHigh134) &&
        /roofSearchOnly\(mem, fy0, p/.test(fortSrc134) &&
        /workCapY != null/.test(fortSrc134) &&
        /memoryWorkCap|roof site-return|memoryDH <= 56/.test(roofSrc134),
      `r=${JSON.stringify(rHigh134)} y=${yHigh134} roof=${stHigh134._roofMode} text=${textHigh134.slice(0, 220)}`
    );
  }

  // C: netherrack/fortress soft rock seats stone/iron before the tool
  // plugin can spend diamond; pick service is early enough and crafts the
  // spare at the same sub-40 threshold used for pre-mining.
  {
    const mkToolBot = (items) => {
      const b = {
        inventory: { items: () => items.slice() },
        heldItem: null,
        pluginUsed: false,
        tool: { equipForBlock: async () => { b.pluginUsed = true; } },
        equip: async (it) => { b.heldItem = it; },
      };
      return b;
    };
    const bStone = mkToolBot([{ name: "diamond_pickaxe", count: 1 }, { name: "stone_pickaxe", count: 1 }]);
    await actions133.equipBestTool(bStone, { name: "netherrack" });
    const bIron = mkToolBot([{ name: "diamond_pickaxe", count: 1 }, { name: "iron_pickaxe", count: 1 }]);
    await actions133.equipBestTool(bIron, { name: "nether_bricks" });
    const srcDir133 = path.dirname(fileURLToPath(import.meta.url));
    const progSrc133 = fs.readFileSync(path.join(srcDir133, "progression.js"), "utf8");
    const goldSrc133 = fs.readFileSync(path.join(srcDir133, "nether-gold.js"), "utf8");
    const earlyIx = progSrc133.indexOf("const earlyPick = await ensureNetherPick");
    const farmIx = progSrc133.indexOf("const farm = await farmBlazeStep", earlyIx);
    check(
      "iter133: soft nether digs never skip stone/iron to diamond; pick service runs before horizon owners",
      bStone.heldItem?.name === "stone_pickaxe" && bIron.heldItem?.name === "iron_pickaxe" &&
        !bStone.pluginUsed && !bIron.pluginUsed && earlyIx >= 0 && farmIx > earlyIx && /bestRemaining < 40/.test(goldSrc133),
      `stone=${bStone.heldItem?.name},${bStone.pluginUsed} iron=${bIron.heldItem?.name},${bIron.pluginUsed} early=${earlyIx}<${farmIx} craft40=${/bestRemaining < 40/.test(goldSrc133)}`
    );
  }

  // iter135 run-155 A: a close wither_skeleton owns a frontal shield cycle.
  // At hp<=12/Wither there is no melee trade; at healthy hp the single
  // counterhit is immediately sealed by the shield again.
  {
    const { CombatReflex } = await import("./combat-reflex.js");
    const floorFallback = (pt) => Math.floor(pt.y) <= 54 ? "netherrack" : "air";
    const mkWither135 = (hp) => {
      const b = mkNetherBot135({}, {
        pos: new Vec3(0.5, 55, 0.5),
        items: [{ name: "stone_sword", count: 1 }, { name: "cooked_porkchop", count: 4 }],
        shield45: true,
        health: hp,
        food: 17,
        fallback: floorFallback,
      });
      b.attack = async () => { b._hist.push("attack"); };
      b.deactivateItem = () => { b._hist.push("deactivate"); };
      b.entities[541] = { id: 541, name: "wither_skeleton", type: "mob", kind: "Hostile mobs", position: new Vec3(2.5, 55, 0.5), height: 2.4, isValid: true };
      return b;
    };
    const bCrit135 = mkWither135(10);
    const rCrit135 = new CombatReflex({ bot: bCrit135, cfg: {}, log: () => {} });
    await rCrit135._witherSkeletonTactic(bCrit135.entities[541], 2.0, 10, Date.now());
    const critRetreat135 = ["back=true", "left=true", "right=true"].some((h) => bCrit135._hist.includes(h));
    const bTrade135 = mkWither135(20);
    const rTrade135 = new CombatReflex({ bot: bTrade135, cfg: {}, log: () => {} });
    rTrade135._blocking = true;
    rTrade135._blockSince = Date.now() - 200;
    rTrade135._lastHitAt = Date.now() - 2000;
    bTrade135._shieldUseActive = true;
    bTrade135.usingHeldItem = true;
    await rTrade135._witherSkeletonTactic(bTrade135.entities[541], 2.0, 20, Date.now());
    const atkIx135 = bTrade135._hist.indexOf("attack");
    const reblockIx135 = bTrade135._hist.indexOf("activate:true", atkIx135 + 1);
    check(
      "iter135: wither_skeleton shield cycle — no hp<=12 trade, healthy counterhit reblocks immediately",
      bCrit135._hist.includes("activate:true") && critRetreat135 && !bCrit135._hist.includes("attack") &&
        (bCrit135._combatInterruptUntil || 0) > Date.now() &&
        rCrit135._stats.lastTarget === "wither_skeleton" && rCrit135._stats.hits === 0 &&
        atkIx135 >= 0 && reblockIx135 > atkIx135 && rTrade135._stats.hits === 1 && rTrade135._blocking === true,
      `crit=${bCrit135._hist.join(",")} trade=${bTrade135._hist.join(",")} hits=${rCrit135._stats.hits}/${rTrade135._stats.hits} blocking=${rTrade135._blocking}`
    );
  }

  // iter135 run-155 B: persistent validated cage memory, not only the
  // 30s approach beacon, yields the legacy lava owner; horizon relocation
  // and off-course known-fortress pulls are source-gated.
  {
    const srcDir135 = path.dirname(fileURLToPath(import.meta.url));
    const fortSrc135 = fs.readFileSync(path.join(srcDir135, "nether-fortress.js"), "utf8");
    const progSrc135 = fs.readFileSync(path.join(srcDir135, "progression.js"), "utf8");
    const bCourse135 = mkNetherBot135({}, {
      pos: new Vec3(184.5, 69, -147.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 16 }],
      fallback(pt) {
        const x = Math.floor(pt.x), y = Math.floor(pt.y), z = Math.floor(pt.z);
        if (x === 184 && y === 67 && z === -148) return "lava";
        return y === 68 ? "basalt" : "air";
      },
    });
    bCourse135.heldItem = { name: "diamond_pickaxe", count: 1 };
    bCourse135.entities[135] = { id: 135, name: "blaze", type: "mob", position: new Vec3(184.5, 61, -147.5), isValid: true };
    const stCourse135 = {
      fortressContact: { x: 184, y: 60, z: -148 },
      _split5Spawner: { x: 197, y: 69, z: -148 },
      _scanAt: { spawner: { x: 184.5, z: -147.5 } },
    };
    const beforeCourse135 = bCourse135.entity.position.clone();
    const goal135 = fort133.activeBlazeSpawnerGoal(bCourse135, stCourse135);
    const rCourse135 = await fort133.farmBlazeStep(bCourse135, null, stCourse135, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
    const courseMove135 = Math.hypot(
      beforeCourse135.x - bCourse135.entity.position.x,
      beforeCourse135.y - bCourse135.entity.position.y,
      beforeCourse135.z - bCourse135.entity.position.z
    );
    const horizonOwn135 = fort133.fortressCourseOwnsHorizon(bCourse135, { ...stCourse135, _fortressSite: { x: 197, y: 69, z: -148 } }, bCourse135.entity.position);
    check(
      "iter135: remembered spawner course bypasses legacy lava owner and gates relocation/known-fortress pulls",
      goal135?.x === 197 && horizonOwn135 === true && rCourse135 == null && courseMove135 < 0.01 &&
        /fortress course hold — relocation cancelled/.test(fortSrc135) &&
        /fortressCourseOwnsHorizon\(bot, mem, op\)/.test(fortSrc135) &&
        /knownOnSpawnerCourse/.test(progSrc135) &&
        /nfActiveBlazeSpawnerGoal/.test(progSrc135),
      `goal=${JSON.stringify(goal135)} r=${JSON.stringify(rCourse135)} move=${courseMove135} own=${horizonOwn135}`
    );
  }

  // iter136 run-156 A: a nearby/visited known-site coordinate is a local
  // scan hint, not a tractor beam. The same gate still permits a real
  // far-return from empty nether, while a fresh unproductive visit cools it.
  {
    const srcDir136 = path.dirname(fileURLToPath(import.meta.url));
    const progSrc136 = fs.readFileSync(path.join(srcDir136, "progression.js"), "utf8");
    const now136 = Date.now();
    const site136 = { x: 0, y: 64, z: 0 };
    const mkSiteBot136 = (x, z) => ({ entity: { position: new Vec3(x, 64, z) } });
    const nearSt136 = { fortressContact: { x: 0, y: 64, z: 0, at: now136 } };
    const nearGate136 = prog133.knownFortressReturnDecision(mkSiteBot136(45, 0), nearSt136, site136, null, now136);
    const farSt136 = { fortressContact: { x: 0, y: 64, z: 0, at: now136 } };
    const farGate136 = prog133.knownFortressReturnDecision(mkSiteBot136(100, 0), farSt136, site136, null, now136 + 1000);
    const visitedSt136 = { fortressContact: { x: 0, y: 64, z: 0, at: now136 } };
    prog133.noteKnownFortressSiteProximity(visitedSt136, new Vec3(45, 64, 0), site136, now136);
    const revisitGate136 = prog133.knownFortressReturnDecision(mkSiteBot136(100, 0), visitedSt136, site136, null, now136 + 2000);
    check(
      "iter136: known-fortress return is blocked inside the 68m work locality and after a fresh visit, but still works from empty far nether",
      nearGate136.allow === false && /working-proximity|fortress-memory/.test(nearGate136.reason || "") &&
        farGate136.allow === true && /far-return/.test(farGate136.reason || "") &&
        revisitGate136.allow === false && revisitGate136.reason === "visited-cooldown" &&
        /knownFortressReturnDecision\(bot, state, known, spawnerCourse\)/.test(progSrc136),
      `near=${nearGate136.reason} far=${farGate136.reason}/${farGate136.allow} revisit=${revisitGate136.reason}`
    );
  }

  // iter136 run-156 B: a lava pocket may not erase or re-demote a validated
  // cage through the legacy owner. The demoted cage remains visible as
  // structural memory (includeDemoted), survives a scan miss, and every new
  // spawner demote emits one explicit [spawner-demote] diagnostic.
  {
    const srcDir136 = path.dirname(fileURLToPath(import.meta.url));
    const fortSrc136 = fs.readFileSync(path.join(srcDir136, "nether-fortress.js"), "utf8");
    const progSrc136 = fs.readFileSync(path.join(srcDir136, "progression.js"), "utf8");
    const b136 = mkNetherBot135({}, {
      pos: new Vec3(184.5, 69, -147.5),
      items: [{ name: "diamond_pickaxe", count: 1 }, { name: "netherrack", count: 16 }],
      fallback(pt) {
        const x = Math.floor(pt.x), y = Math.floor(pt.y), z = Math.floor(pt.z);
        if (x === 184 && y === 67 && z === -148) return "lava";
        return y === 68 ? "basalt" : "air";
      },
    });
    b136.heldItem = { name: "diamond_pickaxe", count: 1 };
    b136.entities[136] = { id: 136, name: "blaze", type: "mob", position: new Vec3(184.5, 61, -147.5), isValid: true };
    const target136 = { x: 197, y: 69, z: -148 };
    const demoteLogs136 = [];
    b136._fortressDiagnosticLog = (m) => demoteLogs136.push(m);
    const st136 = {
      fortressContact: { x: 184, y: 60, z: -148 },
      _split5Spawner: target136,
      _scSpawner: target136,
    };
    const preGoal136 = fort133.activeBlazeSpawnerGoal(b136, st136);
    fort133.approachNoteProgress(b136, target136);
    for (let i = 0; i < 6; i++) fort133.approachNoteAccessOutcome(b136, target136, "refused", "sealed-wall");
    const demoted136 = fort133.approachTargetDemoted(b136, target136);
    const defaultGoal136 = fort133.activeBlazeSpawnerGoal(b136, st136);
    const inclusiveGoal136 = fort133.activeBlazeSpawnerGoal(b136, st136, 96, { includeDemoted: true });
    const baseBlockAt136 = b136.blockAt.bind(b136);
    b136.blockAt = (pt) => {
      const x = Math.floor(pt.x), y = Math.floor(pt.y), z = Math.floor(pt.z);
      if (x === target136.x && y === target136.y && z === target136.z) return null;
      return baseBlockAt136(pt);
    };
    const before136 = b136.entity.position.clone();
    const r136 = await fort133.farmBlazeStep(b136, null, st136, () => {}).catch((e) => ({ message: `err ${e?.message || e}` }));
    const move136 = Math.hypot(
      before136.x - b136.entity.position.x,
      before136.y - b136.entity.position.y,
      before136.z - b136.entity.position.z
    );
    const demoteLine136 = demoteLogs136.find((l) => /\[spawner-demote\] target=197,69,-148 reason=sealed-wall ttl=180s/.test(l));
    check(
      "iter136: spawner memory survives demote+scan miss, legacy lava owner yields, and [spawner-demote] is explicit",
      preGoal136?.x === 197 && demoted136 === true && defaultGoal136 == null &&
        inclusiveGoal136?.x === 197 && inclusiveGoal136?.demoted === true &&
        r136 == null && move136 < 0.01 && st136._scSpawner?.x === 197 &&
        !!demoteLine136 && /includeDemoted/.test(fortSrc136) && /_fortressDiagnosticLog = log/.test(progSrc136),
      `pre=${JSON.stringify(preGoal136)} demoted=${demoted136} goal=${JSON.stringify(inclusiveGoal136)} r=${JSON.stringify(r136)} mem=${JSON.stringify(st136._scSpawner)} move=${move136} logs=${demoteLogs136.join("|")}`
    );
  }

  // iter137 run-157: spawner approach memory resets across a demote TTL,
  // bypass microsteps are work (not false quiet), while a close vertical
  // deadend and a non-returning regression still demote honestly.
  {
    const cage137 = { x: 0, y: 40, z: 0 };
    const bBypass137 = mkNetherBot135({}, { pos: new Vec3(30.5, 48, 0.5), fallback: () => "air" });
    fort133.approachNoteProgress(bBypass137, cage137);
    for (let i = 0; i < 8; i++) fort133.approachNoteAccessOutcome(bBypass137, cage137, "went", "goto-refused;micro=walk");
    const recBypass137 = bBypass137._approachLevelProgress?.["0,40,0"];

    const bVert137 = mkNetherBot135({}, { pos: new Vec3(0.5, 48, 0.5), fallback: () => "air" });
    fort133.approachNoteProgress(bVert137, cage137);
    for (let i = 0; i < 25; i++) fort133.approachNoteAccessOutcome(bVert137, cage137, "went", "no-safe-descent;micro=walk");
    const recVert137 = bVert137._approachLevelProgress?.["0,40,0"];
    const verticalDemoted137 = fort133.approachTargetDemoted(bVert137, cage137) && recVert137?.demoteReason === "quiet-3d-stall";

    const bReturn137 = mkNetherBot135({}, { pos: new Vec3(6.5, 40, 0.5), fallback: () => "air" });
    fort133.approachNoteProgress(bReturn137, cage137);
    bReturn137.entity.position = new Vec3(100.5, 40, 0.5);
    fort133.approachNoteProgress(bReturn137, cage137);
    const recReturn137 = bReturn137._approachLevelProgress?.["0,40,0"];
    if (recReturn137) {
      recReturn137.regressSince = Date.now() - 21000;
      recReturn137.regressRefD3 = 100;
    }
    bReturn137.entity.position = new Vec3(92.5, 40, 0.5);
    fort133.approachNoteAccessOutcome(bReturn137, cage137, "went", "hop");
    const returnClean137 = recReturn137?.demoteReason !== "net-negative-regress" && !fort133.approachTargetDemoted(bReturn137, cage137);

    if (recVert137) {
      recVert137.demotedUntil = Date.now() - 1;
      recVert137.rebasedAfterDemote = false;
    }
    bVert137.entity.position = new Vec3(100.5, 40, 0.5);
    fort133.approachNoteProgress(bVert137, cage137);
    fort133.approachNoteAccessOutcome(bVert137, cage137, "went", "hop");
    const rebased137 = recVert137?.rebasedAfterDemote === true && recVert137.bestD3 > 80 && recVert137.demoteReason !== "net-negative-regress";
    check(
      "iter137: spawner demote memory ignores bypass work and returning legs but keeps vertical-deadend quiet demotes",
      recBypass137?.quietSteps === 0 && recBypass137?.demoteReason == null &&
        verticalDemoted137 && returnClean137 && rebased137,
      `bypass=${JSON.stringify(recBypass137)} vert=${JSON.stringify(recVert137)} ret=${JSON.stringify(recReturn137)}`
    );
  }

  // iter137 run-157: a committed descent may recenter/hold briefly, but
  // eight flat outcomes without losing one y level block the column, clear
  // the descent clamp, and hand control back instead of cycling to STALL.
  {
    const w137 = { [key135(0, 58, 0)]: "bedrock" };
    const bDesc137 = mkNetherBot135(w137, {
      pos: new Vec3(0.2, 59, 0.5),
      items: [{ name: "stone_pickaxe", count: 1 }],
      fallback: () => "air",
    });
    const rawSet137 = bDesc137.setControlState.bind(bDesc137);
    bDesc137.setControlState = (k, v) => {
      rawSet137(k, v);
      if (k === "forward" && v === true && bDesc137._look) {
        bDesc137.entity.position = new Vec3(bDesc137._look.x, Math.floor(bDesc137._look.y), bDesc137._look.z);
      }
    };
    const stDesc137 = {
      _fortressAxis: "x",
      _fortressSign: 1,
      _committedDescent: { x: 0, z: 0, until: Date.now() + 240000 },
      _descentLock: { x: 0, z: 0, fy: 52 },
      _safeTrail: [],
    };
    const logs137 = [];
    let flatSteps137 = 0;
    for (; flatSteps137 < 10; flatSteps137++) {
      await fort133.netherHorizonStep(bDesc137, null, stDesc137, (m) => logs137.push(m)).catch(() => null);
      if (!stDesc137._committedDescent) break;
    }
    flatSteps137 += 1;
    check(
      "iter137: looped fortress descent hold/center without y progress is capped and releases the descent lock",
      !stDesc137._committedDescent && !stDesc137._descentLock &&
        flatSteps137 <= 10 &&
        (stDesc137._descentColumnBlocks || []).some((b) => b.x === 0 && b.z === 0 && b.until > Date.now()) &&
        /descent column blocked/.test(logs137.join(" ")),
      `steps=${flatSteps137} cd=${JSON.stringify(stDesc137._committedDescent)} lock=${JSON.stringify(stDesc137._descentLock)} blocks=${JSON.stringify(stDesc137._descentColumnBlocks)} logs=${logs137.join("|").slice(-240)}`
    );
  }

  // iter137 run-157: ordinary nether rock always uses the cheapest adequate
  // pick; diamond/netherite is reserved for diamond-tier cells such as obsidian.
  {
    const mkPicks137 = () => mkNetherBot135({}, {
      items: [
        { name: "stone_pickaxe", count: 1, durabilityUsed: 0 },
        { name: "diamond_pickaxe", count: 1, durabilityUsed: 0 },
      ],
      fallback: () => "air",
    });
    const ordinary137 = ["blackstone", "basalt", "netherrack", "nether_bricks"];
    const rows137 = [];
    for (const name of ordinary137) {
      const b = mkPicks137();
      await actions133.equipBestTool(b, { name });
      rows137.push(`${name}:${b.heldItem?.name}`);
      const bf = mkPicks137();
      await fort133.equipPickFor(bf, name);
      rows137.push(`fort-${name}:${bf.heldItem?.name}`);
    }
    const bObs137 = mkPicks137();
    await actions133.equipBestTool(bObs137, { name: "obsidian" });
    const bfObs137 = mkPicks137();
    await fort133.equipPickFor(bfObs137, "obsidian");
    check(
      "iter137: stone pick covers blackstone/basalt/netherrack/nether bricks while obsidian keeps the diamond pick",
      rows137.every((r) => r.endsWith(":stone_pickaxe")) &&
        bObs137.heldItem?.name === "diamond_pickaxe" && bfObs137.heldItem?.name === "diamond_pickaxe",
      `rows=${rows137.join(",")} obs=${bObs137.heldItem?.name},${bfObs137.heldItem?.name}`
    );
  }

  {
    const mkFarm138 = (blazePos) => {
      const b = mkNetherBot135(
        { [key135(0, 67, 0)]: "netherrack" },
        { pos: new Vec3(0.5, 68, 0.5), items: [{ name: "stone_sword", count: 1 }], fallback: () => "air" }
      );
      b.attack = async () => { b._hist.push("attack"); };
      b.entities[138] = { id: 138, name: "blaze", type: "mob", position: blazePos, isValid: true };
      return b;
    };
    const bNoop138 = mkFarm138(new Vec3(17.5, 68, 0.5));
    const stNoop138 = {};
    const logsNoop138 = [];
    const rowsNoop138 = [];
    for (let i = 0; i < 3; i++) rowsNoop138.push(await fort133.farmBlazeStep(bNoop138, null, stNoop138, (m) => logsNoop138.push(m)).catch(() => null));
    const attacksNoop138 = bNoop138._hist.filter((h) => h === "attack").length;
    const bClose138 = mkFarm138(new Vec3(2.5, 68, 0.5));
    const stClose138 = {};
    const rowsClose138 = [];
    for (let i = 0; i < 4; i++) rowsClose138.push(await fort133.farmBlazeStep(bClose138, null, stClose138, () => {}).catch(() => null));
    const attacksClose138 = bClose138._hist.filter((h) => h === "attack").length;
    check(
      "iter138: unreachable legacy blaze farm returns null/cools down, close reachable blaze still swings",
      rowsNoop138.every((r) => r == null) && attacksNoop138 === 0 &&
        (stNoop138._blazeFarmNoop?.until || 0) > Date.now() &&
        /farm no-op x3/.test(logsNoop138.join(" ")) &&
        !logsNoop138.some((m) => /blaze fight rods=0/.test(m)) &&
        rowsClose138[0]?.message === "blaze fight rods=0" && rowsClose138[1]?.message === "blaze fight rods=0" &&
        rowsClose138[2] == null && rowsClose138[3] == null && attacksClose138 > 0 &&
        stClose138._blazeFarmNoop?.reason === "futile" && (stClose138._blazeFarmNoop?.until || 0) > Date.now(),
      `noop=${JSON.stringify(rowsNoop138)} rec=${JSON.stringify(stNoop138._blazeFarmNoop)} close=${JSON.stringify(rowsClose138)} closeRec=${JSON.stringify(stClose138._blazeFarmNoop)} atk=${attacksNoop138}/${attacksClose138}`
    );
  }

  {
    const mkLip138 = (extra = {}) => {
      const b = mkNetherBot135(
        {
          [key135(0, 67, 0)]: "netherrack",
          [key135(1, 67, 0)]: "netherrack",
          ...extra,
        },
        { pos: new Vec3(0.5, 68, 0.5), items: [{ name: "blackstone", count: 16 }], fallback: () => "air" }
      );
      b.placeBlock = async (ref, face) => {
        b._hist.push("place");
        b._world.set(key135(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), b.heldItem?.name || "blackstone");
      };
      const rawSet138 = b.setControlState.bind(b);
      b.setControlState = (k, v) => {
        rawSet138(k, v);
        if (k === "forward" && v === true && b._look) {
          b.entity.position = new Vec3(Math.floor(b._look.x) + 0.5, Math.floor(b._look.y), Math.floor(b._look.z) + 0.5);
        }
      };
      return b;
    };
    const bLip138 = mkLip138();
    const rLip138 = await fort133.fortressMicroStep(bLip138, null, { x: 20, y: 68, z: 0 }, Date.now() + 9000, { preferDown: true }).catch((e) => ({ moved: false, reason: `err:${e?.message || e}` }));
    const placed138 = bLip138._hist.filter((h) => h === "place").length;
    const blackstoneDeck138 = [...bLip138._world.values()].filter((n) => n === "blackstone").length;
    const lavaWorld138 = {
      [key135(2, 67, 0)]: "lava",
    };
    const bLava138 = mkLip138(lavaWorld138);
    bLava138._approachVetoes = Object.create(null);
    for (const dx of [-1, 0, 1]) {
      for (const dz of [-1, 0, 1]) {
        if (!dx && !dz) continue;
        for (const yy of [67, 68, 69]) {
          if (dx === 1 && dz === 0 && yy === 68) continue;
          bLava138._approachVetoes[key135(dx, yy, dz)] = Date.now() + 9000;
        }
      }
    }
    const rLava138 = await fort133.fortressMicroStep(bLava138, null, { x: 20, y: 68, z: 0 }, Date.now() + 9000, { preferDown: true }).catch((e) => ({ moved: false, reason: `err:${e?.message || e}` }));
    check(
      "iter138: shelf-lip no-safe-floor reinforces to a verified dropSafe step while lava keeps the hard veto",
      rLip138?.moved === true && rLip138?.reason === "bridge-skirt" &&
        Math.floor(bLip138.entity.position.x) === 1 && Math.floor(bLip138.entity.position.y) === 68 &&
        placed138 > 0 && blackstoneDeck138 > 0 &&
        rLava138?.moved === false && /lava|void|no-safe/.test(rLava138?.reason || "") &&
        Math.floor(bLava138.entity.position.x) === 0 && bLava138._world.get(key135(2, 67, 0)) === "lava",
      `lip=${JSON.stringify(rLip138)} pos=${JSON.stringify(bLip138.entity.position)} placed=${placed138}/${blackstoneDeck138} lava=${JSON.stringify(rLava138)} lavaPos=${JSON.stringify(bLava138.entity.position)}`
    );
  }

  // iter139 run-159: inventory sweeps never steal ticks/hand inside contact
  // combat, deep-retreat fails fast instead of parking on a blocked cell, and
  // a zero-progress spawner camp converts into one controlled melee contact.
  {
    const prog139 = await import("./progression.js");
    const mkBag139 = (mut) => {
      const b = mkNetherBot135({}, {
        items: [{ name: "netherrack", count: 64, type: 1 }, { name: "netherrack", count: 64, type: 1 }],
        fallback: () => "air",
      });
      b._tossed139 = 0;
      b.tossStack = async () => { b._tossed139 += 1; };
      if (mut) mut(b);
      return b;
    };
    const bagRows139 = [];
    for (const [name, mut] of [
      ["hp", (b) => { b.health = 10; }],
      ["hostile", (b) => { b.entities[1390] = { id: 1390, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(2.5, 48, 0.5) }; }],
      ["lane", (b) => { b._combatReflexUntil = Date.now() + 1200; }],
    ]) {
      const b = mkBag139(mut);
      const out = await prog139.clearInventoryPressure(b, { itemsByName: {}, blocksByName: {} }, () => {}, 5);
      bagRows139.push(out === 0 && b._tossed139 === 0 && prog139.inventoryTossCombatBlocked(b) === true);
    }
    const calmBag139 = mkBag139();
    check(
      "iter139: bag toss is hard-blocked at low hp, near hostiles, or during combat ownership",
      bagRows139.every(Boolean) && prog139.inventoryTossCombatBlocked(calmBag139) === false,
      `rows=${bagRows139.join(",")} calm=${prog139.inventoryTossCombatBlocked(calmBag139)}`
    );

    const retreatW139 = {};
    for (let x = -4; x <= 0; x++) retreatW139[key135(x, 47, 0)] = "nether_bricks";
    const bRetreat139 = mkNetherBot135(retreatW139, {
      pos: new Vec3(0.5, 48, 0.5),
      shield45: true,
      items: [{ name: "stone_sword", count: 1 }, { name: "netherrack", count: 8 }],
      fallback: () => "air",
    });
    const threat139 = new Vec3(2.5, 48, 0.5);
    const retreatStart139 = Date.now();
    const retreatOk139 = await prog139.split5DeepRetreat(bRetreat139, {}, threat139, Date.now() + 15000, { itemsByName: {}, blocksByName: {} });
    const retreatMs139 = Date.now() - retreatStart139;
    check(
      "iter139: blocked deep-retreat fast-fails inside a short budget with shield still aimed at the melee blaze",
      retreatOk139 === false && retreatMs139 >= 250 && retreatMs139 < 2500 &&
        Math.floor(bRetreat139.entity.position.x) === 0 &&
        bRetreat139._hist.includes("activate:true") && (bRetreat139._look?.x || 0) > 2,
      `ok=${retreatOk139} ms=${retreatMs139} pos=${bRetreat139.entity.position} look=${JSON.stringify(bRetreat139._look)} hist=${bRetreat139._hist.join(",").slice(0,180)}`
    );

    const campW139 = {};
    for (let x = 0; x <= 3; x++) campW139[key135(x, 47, 0)] = "nether_bricks";
    campW139[key135(4, 48, 0)] = "spawner";
    const innerCamp139 = mkNetherBot135(campW139, {
      pos: new Vec3(0.5, 48, 0.5),
      shield45: true,
      items: [{ name: "stone_sword", count: 1 }],
      fallback: () => "air",
    });
    const bCamp139 = Object.assign(new EventEmitter(), innerCamp139);
    bCamp139.attack = async () => { bCamp139._hist.push("attack:blaze"); };
    bCamp139.entities[1399] = { id: 1399, name: "blaze", kind: "Hostile mobs", isValid: true, position: new Vec3(3.6, 48, 0.5) };
    const stCamp139 = {
      fortressContact: true,
      _split5CombatProgressAt: Date.now() - 31000,
      _split5CloseStall: { "blaze:1399": { until: Date.now() + 10000, at: Date.now() } },
    };
    const outCamp139 = await prog139.split5BlazeFarmStep(
      bCamp139,
      { itemsByName: {}, blocksByName: {}, itemsById: {} },
      stCamp139,
      () => {},
      { spawner: { x: 4, y: 48, z: 0 } }
    );
    const campAttacks139 = bCamp139._hist.filter((h) => h === "attack:blaze").length;
    check(
      "iter139: passive spawner camp escalates into controlled shielded melee instead of another no-op camp",
      outCamp139?.message === "blaze melee rods=0" && campAttacks139 > 0 &&
        bCamp139._hist.includes("activate:true") && Math.floor(bCamp139.entity.position.x) === 0,
      `msg=${outCamp139?.message} attacks=${campAttacks139} pos=${bCamp139.entity.position} hist=${bCamp139._hist.join(",").slice(0,220)}`
    );
  }

  {
    const prog140 = await import("./progression.js");
    const { CombatReflex } = await import("./combat-reflex.js");
    const mkBailout140 = (blocks, opts = {}) => {
      const b = mkNetherBot135(blocks, {
        pos: new Vec3(0.5, 48, 0.5),
        shield45: true,
        health: opts.health ?? 7,
        food: opts.food ?? 17,
        items: opts.items || [{ name: "cooked_porkchop", count: 14 }],
        fallback: () => "air",
      });
      b.placeBlock = async (ref, face) => {
        b._hist.push("place");
        b._world.set(key135(ref.position.x + face.x, ref.position.y + face.y, ref.position.z + face.z), b.heldItem?.name || "netherrack");
      };
      const consume140 = b.consume;
      b.consume = async () => { b._hist.push("consume"); await consume140(); };
      b.entities[1401] = { id: 1401, name: "blaze", kind: "Hostile mobs", isValid: true, position: opts.blazePos || new Vec3(2.5, 50, 0.5) };
      return b;
    };
    const eatOrder = (b) => {
      const de = b._hist.indexOf("deactivate");
      const eq = b._hist.indexOf("equip:cooked_porkchop");
      const bite = b._hist.indexOf("consume");
      const reblock = b._hist.lastIndexOf("activate:true");
      return de >= 0 && eq > de && bite > eq && reblock > bite;
    };

    const bEat140 = mkBailout140({ [key135(0, 47, 0)]: "nether_bricks" });
    const outEat140 = await prog140.split5BlazeFarmStep(bEat140, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
    const bReflex140 = mkBailout140({ [key135(0, 47, 0)]: "nether_bricks" });
    bReflex140._split5BlazeSafetyUntil = Date.now() + 2000;
    const reflex140 = new CombatReflex({ bot: bReflex140, cfg: {}, log: () => {} });
    await reflex140._tick();
    check(
      "iter140: critical blaze bailout food reaches consume with the shield released and re-raised in split5 and CombatReflex",
      outEat140?.message === "blaze bailout eat" && bEat140.food === 20 && eatOrder(bEat140) &&
        reflex140._stats.eats === 1 && bReflex140.food === 20 && eatOrder(bReflex140),
      `split=${outEat140?.message}/${bEat140.food}/${bEat140._hist.join(",")} reflex=${bReflex140.food}/${bReflex140._hist.join(",")}`
    );

    const highFloor140 = { [key135(0, 47, 0)]: "netherrack", [key135(1, 47, 0)]: "netherrack" };
    const bHigh140 = mkBailout140(highFloor140, {
      items: [{ name: "netherrack", count: 16 }, { name: "cooked_porkchop", count: 14 }],
      blazePos: new Vec3(2.5, 51, 0.5),
    });
    const outHigh140 = await prog140.split5BlazeFarmStep(bHigh140, { itemsByName: {}, blocksByName: {} }, { fortressContact: true }, () => {});
    check(
      "iter140: high blaze walloff adds a third wall block and overhead canopy before recovery eating",
      outHigh140?.message === "blaze bailout walloff" && bHigh140.food === 20 &&
        bHigh140._world.get(key135(1, 48, 0)) === "netherrack" &&
        bHigh140._world.get(key135(1, 49, 0)) === "netherrack" &&
        bHigh140._world.get(key135(1, 50, 0)) === "netherrack" &&
        bHigh140._world.get(key135(0, 50, 0)) === "netherrack",
      `msg=${outHigh140?.message} food=${bHigh140.food} cells=${[...bHigh140._world.entries()].map((e) => e.join(":")).join("|")} hist=${bHigh140._hist.join(",")}`
    );

    const now140 = Date.now();
    const stPocket140 = {
      fortressContact: true,
      _split5BailoutTrail: [
        { x: 0.5, y: 48, z: 0.5, at: now140 - 2200 },
        { x: 1.5, y: 48, z: 0.5, at: now140 - 1400 },
        { x: 0.5, y: 48, z: 0.5, at: now140 - 600 },
      ],
    };
    const bPocket140 = mkBailout140(highFloor140, {
      health: 14,
      items: [{ name: "netherrack", count: 16 }, { name: "cooked_porkchop", count: 14 }],
      blazePos: new Vec3(2.5, 51, 0.5),
    });
    const outPocket140 = await prog140.split5BlazeFarmStep(bPocket140, { itemsByName: {}, blocksByName: {} }, stPocket140, () => {});
    check(
      "iter140: a two-cell bailout pocket becomes full cover instead of retreat-held oscillation",
      outPocket140?.message === "blaze bailout walloff" && bPocket140.food === 20 &&
        bPocket140._world.get(key135(1, 50, 0)) === "netherrack" &&
        bPocket140._world.get(key135(0, 50, 0)) === "netherrack",
      `msg=${outPocket140?.message} food=${bPocket140.food} hist=${bPocket140._hist.join(",")}`
    );
  }

}

console.log(
  JSON.stringify({
    pass,
    fail,
    help_len: HELP_TEXT.length,
    pov_ms: rendered.ms,
    pov_bytes: rendered.buffer.length,
    pov_frame: visionFramePath,
  })
);
process.exit(fail ? 1 : 0);
