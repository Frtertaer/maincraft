// Offline QA. Runtime probes and mutants use the working tree. Only QA-5 reads Git.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { registerHooks } from "node:module";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import registryFor from "prismarine-registry";
import blocksFor from "prismarine-block";
import installDig from "mineflayer/lib/plugins/digging.js";
import pathfinding from "mineflayer-pathfinder";
import * as hazards from "../src/core/hazards.js";
import * as move from "../src/core/move.js";
import * as equip from "../src/core/equip.js";
import * as dig from "../src/core/dig.js";
import * as safety from "../src/nether-safety.js";

const root = new URL("../../", import.meta.url), src = new URL("agent/src/", root);
const read = file => readFileSync(new URL(file, src), "utf8");
const lines = code => code.split("\n").length - 1;
const eq = assert.deepStrictEqual, ok = assert.ok;
const registry = registryFor("1.21.1"), Block = blocksFor(registry);
const origin = new Vec3(-83, 67, 153), at = (x, y, z) => origin.offset(x, y, z);
const hot = ["lava", "flowing_lava", "fire", "soul_fire", "magma_block"];
const nether = "minecraft:the_nether", overworld = "minecraft:overworld";

// Keep independent probes running even if one of the guards fails.
async function matrix(cases) {
  const errors = [];
  for (const [label, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errors.push(label + " → " + e.message); }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

function walker(cell) {
  const bot = new EventEmitter(), controls = {}, goals = [], probes = [];
  Object.assign(bot, {
    registry, game: { dimension: nether }, inventory: { items: () => [] },
    entity: { position: at(0.5, 0, 0.5), velocity: new Vec3(0.2, 0, 0), onGround: true },
    blockAt(p) {
      const { x, y, z } = p.minus(origin);
      probes.push([x, y, z]);
      const name = cell(y, x, z);
      if (name === null) return null;
      const solid = ["basalt", "stone", "magma_block"].includes(name);
      return { name, position: p, boundingBox: solid ? "block" : "empty" };
    },
    pathfinder: {
      setGoal(g) { this.goal = g; goals.push(g); },
      setMovements(m) { this.movements = m; },
    },
    setControlState(k, v) { controls[k] = v; },
  });
  return { bot, controls, goals, probes };
}
const stride = { forward: true, jump: true, sprint: true, sneak: false };
const brake = { forward: false, jump: false, sprint: false, sneak: true };
function drive(f) {
  for (const [key, value] of Object.entries(stride)) f.bot.setControlState(key, value);
  f.bot.emit("physicsTick");
}
function terrain(api, cell, danger) {
  const f = walker(cell), { bot, goals, controls } = f;
  bot._netherGotoActive = 1;
  eq(api.netherCliffAhead(bot), danger, danger ? "unsafe column missed" : "safe column marked as cliff");
  eq(api.netherCliffColumn(bot, origin.x + 1, origin.y, origin.z), danger);
  api.installNetherCliffControlLock(bot);
  api.installNetherCliffControlLock(bot);
  eq(bot.listenerCount("physicsTick"), 1);
  drive(f);
  eq(controls, danger ? brake : stride);
  eq(goals, danger ? [null] : []);
}
function safeStep(api) {
  for (const below of ["lava", "air"]) {
    terrain(api, y => y < 0 ? below : y === 0 ? "basalt" : "air", false);
  }
}
async function hop() {
  const f = walker((y, x) => x < 1 ? (y < 0 ? "stone" : "air") : y < 0 ? "lava" : y === 0 ? "basalt" : "air");
  const { bot, goals, controls } = f;
  const { executeAction } = await import("../src/actions.js");
  const result = executeAction(bot, { type: "goto", ...at(1, 1, 0), allowWet: true, timeoutMs: 1000 }, registry);
  const goal = goals[0];
  try {
    ok(goal && bot._netherGotoActive === 1);
    for (const [x, y] of [[0.5, 0], [0.83, 0.72], [1.14, 1.16], [1.5, 1]]) {
      bot.entity.position = at(x, y, 0.5);
      bot.entity.onGround = Number.isInteger(y);
      drive(f);
      eq([controls.forward, controls.jump, controls.sneak], [true, true, false]);
      eq(goals, [goal]);
    }
  } finally { bot.emit("goal_reached", goal); }
  eq((await result).ok, true);
  eq(bot._netherGotoActive, 0);
}
function leads() {
  // Bracket each floor transition and also separate all three cells on a diagonal.
  for (const x of [-0.00001, 0.00001, 0.19999, 0.20001, 0.79999, 0.80001, 0.4]) {
    const { bot, probes } = walker(y => y === -1 ? "stone" : "air");
    const [dx, dz] = x === 0.4 ? [0.6, 0.8] : [1, 0];
    bot.entity.position = at(x, 0, 0.6);
    bot.entity.velocity = new Vec3(dx, 0, dz).scaled(0.2);
    eq(hazards.netherCliffAhead(bot), false);
    eq(probes.filter(p => p[1] === 0), [0.8, 1.2, 2.0].map(d => [Math.floor(x + dx * d), 0, Math.floor(0.6 + dz * d)]));
  }
  for (const [cx, cz] of [[0, 1], [1, 1], [1, 2]]) {
    const { bot } = walker((y, x, z) => y === -1 ? (x === cx && z === cz ? "lava" : "stone") : "air");
    bot.entity.position = at(0.4, 0, 0.6);
    bot.entity.velocity = new Vec3(0, 0, 0);
    bot.entity.yaw = Math.atan2(-0.6, -0.8);
    eq(hazards.netherCliffAhead(bot), true);
  }
}
function pendingRelease() {
  const f = walker(() => "air"), { bot, controls, goals } = f;
  hazards.installNetherCliffControlLock(bot);
  bot._cliffSneakLock = bot._cliffSneakReleasePending = true;
  for (const [ground, speed] of [[true, 0.03], [false, 0]]) {
    bot.entity.onGround = ground;
    bot.entity.velocity.x = speed;
    drive(f);
    eq(controls, { ...brake, forward: true });
    eq([bot._cliffSneakLock, bot._cliffSneakReleasePending, goals], [true, true, []]);
  }
  bot.entity.onGround = true;
  bot.emit("physicsTick");
  eq([bot._cliffSneakLock, bot._cliffSneakReleasePending, controls.sneak], [false, false, false]);
}
async function failedGoto(mode) {
  const { bot } = walker(() => "air"), { x, y, z } = at(3, 0, 0);
  const goal = new pathfinding.goals.GoalNear(x, y, z, 1);
  let active, escaped, outcome = "pending";
  if (mode === "frozen") Object.freeze(goal);
  bot.pathfinder.setGoal = function (g) {
    active = bot._netherGotoActive;
    if (mode === "sync" || (mode === "cancel" && g === null)) throw Error("pathfinder detached");
    this.goal = g;
    if (mode === "async" && g) {
      const failure = Promise.resolve().then(() => { throw Error("async goal failure"); });
      failure.catch(() => {}); // Observe the rejection even if goto ignores the returned promise.
      return failure;
    }
  };
  const walk = move.goto(bot, goal, 1000).then(() => { outcome = "resolved"; }, () => { outcome = "rejected"; });
  try {
    if (mode === "noPath" || mode === "cancel") {
      await flush();
      try { bot.emit("path_update", { status: "noPath" }); } catch (e) { escaped = e.message; }
    }
    await flush();
    if (mode !== "frozen") eq(active, 1);
    eq({ active: bot._netherGotoActive, outcome, escaped, phase: bot._phaseMove === goal,
      listeners: bot.listenerCount("path_update") }, { active: 0, outcome: "rejected", escaped: undefined, phase: false, listeners: 0 });
    eq(bot._phaseMove, null);
  } finally {
    // Release any leaked poll only after observing the failure.
    bot.emit("goal_reached", goal);
    await walk;
  }
}

const basalt = { name: "basalt" };
const soft = ["basalt", "stone", "cobblestone", "netherrack", "iron_ore", "coal_ore", "nether_gold_ore"];
const exempt = ["obsidian", "crying_obsidian", "ancient_debris", "raw_gold_block",
  ...["diamond", "gold", "emerald", "redstone"].flatMap(n => [n + "_ore", "deepslate_" + n + "_ore"])];
const pick = (material, slot, damage = 0) => {
  const { name, id, maxDurability } = registry.itemsByName[material + "_pickaxe"];
  return { name, type: id, maxDurability, durabilityUsed: damage, slot, count: 1 };
};
function miner(tier = "iron") {
  const high = pick(tier, 36), fresh = pick("stone", 37), worn = pick("stone", 38, 94);
  const broken = pick("stone", 39, 131), nbt = pick("stone", 40);
  delete nbt.durabilityUsed;
  nbt.nbt = { type: "compound", value: { Damage: { type: "int", value: 131 } } };
  const items = [high, broken, nbt, fresh, worn], digs = [], equips = [];
  const block = Object.assign(Block.fromStateId(registry.blocksByName.basalt.defaultState, 0), { position: at(1, 0, 0) });
  const bot = {
    game: { dimension: nether }, entity: { position: at(0, 0, 0) },
    inventory: { items: () => items }, heldItem: high,
    blockAt: () => digs.length ? { name: "air", type: 0 } : block,
    pathfinder: { bestHarvestTool: () => high, movements: {} },
    async equip(item, where) { equips.push([item.slot, where]); this.heldItem = item; },
    async dig(b) { digs.push([b?.name, this.heldItem.slot]); },
  };
  return { bot, high, fresh, worn, nbt, broken, items, digs, equips, block };
}
async function locked(api) {
  const { bot, high, equips } = miner();
  bot._toolLock = true;
  await api.equipBestTool(bot, basalt);
  eq(equips, [], "locked hand was changed");
  assert.equal(bot.heldItem, high);
}
function nbtTie(api) {
  const { bot, fresh, nbt, items } = miner();
  items.pop(); // Without the 37-use pick, ignoring Damage makes the first 131-use tie win.
  const chosen = api.cheapestAdequatePick(bot, basalt);
  eq(chosen?.slot, fresh.slot, "broken NBT pick won over fresh stone");
  eq(api.toolRemainingUses(nbt), 0);
}
async function selection(name, tier) {
  const { bot, fresh, worn, broken, nbt, equips } = miner(tier);
  const block = Block.fromStateId(registry.blocksByName[name].defaultState, 0);
  eq([broken, nbt, fresh, worn].map(equip.toolRemainingUses), [0, 0, 131, 37]);
  for (const fn of [equip.mostWornStonePickaxe, equip.cheapestAdequatePick, equip.bestHarvestPick])
    assert.equal(fn(bot, block), worn, fn.name + " on " + name);
  for (const held of [bot.heldItem, fresh, nbt]) {
    bot.heldItem = held;
    await equip.equipBestTool(bot, block);
    assert.equal(bot.heldItem, worn);
  }
  eq(equips, Array(3).fill([worn.slot, "hand"]));
}
async function order(netherFirst, exhausted) {
  const { bot, digs, block, high, worn, items, nbt } = miner();
  bot.game.dimension = overworld;
  if (netherFirst) {
    safety.guardNetherHarvestTool(bot);
    assert.equal(bot.pathfinder.bestHarvestTool(basalt), high);
    await bot.dig(basalt);
    eq(digs.splice(0), [["basalt", high.slot]]);
  }
  const result = await dig.runDigAction(bot, { ...block.position, noVacuum: true });
  ok(result.ok, result.message);
  eq(digs.splice(0), [["basalt", worn.slot]]);
  assert.equal(bot.pathfinder.bestHarvestTool(basalt), worn);
  bot.game.dimension = nether;
  if (!netherFirst) safety.guardNetherHarvestTool(bot);
  for (const name of exempt) {
    bot.heldItem = high;
    assert.equal(bot.pathfinder.bestHarvestTool({ name }), high);
    await bot.dig({ name });
    eq(digs.splice(0), [[name, high.slot]]);
  }
  bot.heldItem = high;
  if (exhausted) items.splice(1, items.length - 1, nbt);
  const tool = bot.pathfinder.bestHarvestTool(basalt);
  if (exhausted) {
    await bot.dig(basalt).catch(e => assert.match(e.message, /refused dig/));
    eq([tool?.name ?? tool, digs], [null, []], "Nether protection after last stone broke");
  } else {
    assert.equal(tool, worn);
    await bot.dig(basalt);
    eq(digs.splice(0), [["basalt", worn.slot]]);
    bot.heldItem = high;
    ok((await dig.runDigAction(bot, { ...block.position, noVacuum: true })).ok);
    eq(digs, [["basalt", worn.slot]]);
  }
}
async function failedEquip(tier, mode, prev, netherOnly) {
  const { bot, high, items, digs, worn, nbt } = miner(tier);
  const swaps = [];
  if (prev !== undefined) bot._toolLock = prev;
  if (mode === "null") {
    items.splice(1, items.length - 1, nbt);
    bot.pathfinder.bestHarvestTool = () => null;
  }
  bot.equip = (item, where) => {
    swaps.push([item.slot, where, bot._toolLock]);
    if (mode === "throw") throw Error("swap threw");
    if (mode === "reject") return Promise.reject(Error("swap rejected"));
  };
  equip.guardHarvestTool(bot, { netherOnly });
  if (mode === "null") eq(bot.pathfinder.bestHarvestTool(basalt), null);
  await bot.dig(basalt).catch(e => assert.match(e.message, /refused dig/));
  assert.equal(bot.heldItem, high);
  eq(swaps, mode === "null" ? [] : [[worn.slot, "hand", true]]);
  eq([digs, bot._toolLock], [[], prev]);
}

// Manually enumerated from b2b7935 declarations, checked against the pinned text in QA-5.
const facade = (
  "FLOOD_ZONE_YBAND HUNT_CRIT PREY_HP blazeLivePackMoveVeto blazeLivePackSnapshot bucketSwapTarget " +
  "cheapestAdequatePick cheapestAdequatePickFromItems computeCraftPlan consumeFood dropLosWall equipBestShield " +
  "equipBestTool equipBestWeapon executeAction findBlockingEntity floodZoneHit fluidLevelOf goalForbidden " +
  "huntOneShot huntPassive huntWeaponDamage inFlood installBlazePackMoveGuard isLavaSource isWaterSource " +
  "normalizeActionCount pickBestFood pickHarvestsBlock pickHuntWeapon requiredPickTier routeWet " +
  "selectNearestCombatTarget setupMovements sneakStepTo steerDryGoal toolRemainingUses"
).split(" ").sort();

function checkGraph() {
  const files = readdirSync(new URL("core/", src)).filter(n => n.endsWith(".js")).map(n => "core/" + n);
  for (const file of files) ok(lines(read(file)) <= 1500, file);
  const graph = new Map(), done = new Set(), cycles = [];
  for (const file of [...files, "actions.js", "nether-safety.js"]) {
    const url = new URL(file, src);
    const imports = /^\s*(?:import\s+(?:[^;'"]*?\bfrom\s*)?|export\s+(?:\*|\{[^}]*\})\s+from\s*)["'](\.[^"']+)["']/gm;
    graph.set(url.href, Array.from(read(file).matchAll(imports), m => new URL(m[1], url).href));
  }
  function visit(file, stack) {
    if (stack.includes(file)) return cycles.push([...stack, file]);
    if (done.has(file) || !graph.has(file)) return;
    for (const dep of graph.get(file)) visit(dep, [...stack, file]);
    done.add(file);
  }
  for (const key of graph.keys()) visit(key, []);
  eq(cycles, []);
  for (const [file, deps] of Object.entries({
    "actions.js": files, "nether-safety.js": ["core/equip.js"],
    "core/move.js": ["core/hazards.js", "core/dig.js"], "core/dig.js": ["core/equip.js", "core/hazards.js"],
  })) for (const dep of deps) ok(graph.get(new URL(file, src).href).includes(new URL(dep, src).href), file + " → " + dep);
}

async function mutate(file, from, to) {
  const code = read(file);
  eq(code.split(from).length, 2, "one mutation site");
  const url = new URL(file + "?m2rcore1=" + code.indexOf(from), src).href;
  const hook = registerHooks({ load(id, context, next) {
    return id === url ? { format: "module", source: code.replace(from, to), shortCircuit: true } : next(id, context);
  } });
  try { return await import(url); } finally { hook.deregister(); }
}

describe("m2r-core-1-qa offline adversarial checks", () => {
  const warnings = [], onWarn = w => warnings.push(w.message);
  before(() => process.on("warning", onWarn));
  after(() => process.off("warning", onWarn));

  test("[QA-1] basalt hop, headroom, hot shafts, leads, lock release and goto failures", async () => {
    const cases = { safeStep: () => safeStep(hazards), hop, leads, pendingRelease };
    const check = (key, cell, danger = true) => { cases[key] = () => terrain(hazards, cell, danger); };
    for (const hazard of [...hot, null, "nether_portal"]) {
      for (const dy of [1, 2]) {
        check("step +" + dy + " " + hazard, y => y === dy ? hazard : y <= 0 ? "basalt" : "air");
      }
      if (hazard !== "nether_portal") check("feet " + hazard, y => y === 0 ? hazard : y < 0 ? "stone" : "air");
    }
    check("cold wall", y => y <= 1 ? "basalt" : "air", false);
    for (const depth of [0, 1, 2, 3, 4, 7]) check("open " + depth, y => y < -depth ? "stone" : "air", depth >= 3);
    for (const hazard of hot) for (let depth = 1; depth <= 7; depth++) {
      check(hazard + " -" + depth, y => y === -depth ? hazard : y < -depth ? "basalt" : "air");
    }
    for (const mode of ["sync", "async", "noPath", "frozen", "cancel"]) cases["goto " + mode] = () => failedGoto(mode);
    await matrix(cases);
  });

  test("[QA-2] pick wear, lock identity, both guard orders and refusal before origDig", async () => {
    const cases = {
      locked: () => locked(equip), nbt: () => nbtTie(equip),
      async netherOnly() {
        const { bot, items, digs, nbt } = miner();
        items.splice(1, items.length - 1, nbt);
        safety.guardNetherHarvestTool(bot);
        eq(bot.pathfinder.bestHarvestTool(basalt), null);
        await assert.rejects(bot.dig(basalt), /refused dig/);
        eq(digs, []);
      },
      async nullPassthrough() {
        const { bot } = miner();
        equip.guardHarvestTool(bot);
        eq(bot.pathfinder.bestHarvestTool(null), null);
        await assert.doesNotReject(bot.dig(null));
      },
      async slotless() {
        const { bot, fresh, worn, items } = miner();
        for (const item of items) delete item.slot;
        bot.heldItem = fresh;
        await equip.equipBestTool(bot, basalt);
        eq(equip.toolRemainingUses(bot.heldItem), 37);
        assert.equal(bot.heldItem, worn);
      },
      async nullBlock() {
        const bot = Object.assign(new EventEmitter(), { game: { dimension: nether },
          pathfinder: { bestHarvestTool: b => b.digTime() } });
        installDig(bot);
        equip.guardHarvestTool(bot);
        eq(bot.pathfinder.bestHarvestTool(null), null);
        await assert.doesNotReject(bot.dig(null));
      },
      movements() {
        const { bot } = walker(() => "air");
        const stock = [{ name: "blackstone", count: 12 }, { name: "basalt", count: 1 }];
        bot.inventory.items = () => stock;
        move.setupMovements(bot, registry);
        safety.tuneNetherMovements(bot);
        const m = bot.pathfinder.movements, pool = n => m.scafoldingBlocks.includes(registry.itemsByName[n].id);
        eq([pool("blackstone"), pool("basalt"), m.maxDropDown, m.allowParkour, m.lavaCost], [false, true, 2, false, 10000]);
        stock[0].count++;
        bot.health = 6;
        dig.tuneFragile(bot);
        eq([pool("blackstone"), m.maxDropDown, m.allowSprinting], [true, 1, false]);
      },
    };
    for (const prev of [undefined, false, true]) cases["successful swap previous=" + prev] = async () => {
      const { bot, digs, worn } = miner();
      if (prev !== undefined) bot._toolLock = prev;
      equip.guardHarvestTool(bot);
      await bot.dig(basalt);
      eq([digs, bot._toolLock], [[["basalt", worn.slot]], prev]);
    };
    for (const first of [true, false]) for (const exhausted of [false, true]) {
      cases[(first ? "guard→dig" : "dig→guard") + (exhausted ? " exhausted" : " working")] = () => order(first, exhausted);
    }
    for (const tier of ["iron", "diamond", "netherite"]) {
      for (const name of soft) cases[tier + "/" + name] = () => selection(name, tier);
      for (const mode of ["null", "silent", "throw", "reject"]) for (const prev of [undefined, false, true]) {
        for (const only of [true, false]) {
          const label = tier + "/" + mode + " previous=" + prev + " netherOnly=" + only;
          cases[label] = () => failedEquip(tier, mode, prev, only);
        }
      }
    }
    await matrix(cases);
  });

  test("[QA-3] exact facade, core size, import DAG and shared guard", async () => {
    const actions = await import("../src/actions.js");
    eq(facade.length, 37);
    eq(Object.keys(actions).sort(), facade);
    const types = { FLOOD_ZONE_YBAND: "number", HUNT_CRIT: "number", PREY_HP: "object" };
    for (const key of facade) {
      eq(typeof actions[key], types[key] || "function", key);
      for (const mod of [equip, move, hazards, dig]) if (key in mod) assert.equal(actions[key], mod[key], key);
    }
    checkGraph();
    assert.equal(safety.mostWornStonePickaxe, equip.mostWornStonePickaxe);
    assert.match(read("nether-safety.js"), /return guardHarvestTool\(bot,\s*\{\s*netherOnly:\s*true\s*\}\)/);
    assert.doesNotMatch(read("nether-safety.js"), /\bIRON_TIER_BLOCKS\b|(?:function|const|let|var)\s+mostWornStonePickaxe\b/);
    assert.match(read("actions.js"), /runDigAction\(bot, action, \{ goto \}\)/);
  });

  test("[QA-4] three live baseline assertions must kill their specific mutants", async () => {
    safeStep(hazards);
    const noStep = await mutate("core/hazards.js", "if (solid(feet))", "if (false)");
    assert.throws(() => safeStep(noStep), { code: "ERR_ASSERTION", message: /safe column marked as cliff/ });
    await locked(equip);
    const noLock = await mutate("core/equip.js", "if (bot?._toolLock) return;", "");
    await assert.rejects(locked(noLock), { code: "ERR_ASSERTION", message: /locked hand was changed/ });
    nbtTie(equip);
    const noDamage = await mutate("core/equip.js", " ?? item?.nbt?.value?.Damage?.value", "");
    assert.throws(() => nbtTie(noDamage), { code: "ERR_ASSERTION", message: /broken NBT pick won/, actual: 40, expected: 37 });
  });

  test("[QA-5] pinned commits, all frozen paths, seed literals and hygiene", async () => {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const base = "b2b7935", tip = "aba4921", feature = "1cacb35", dir = "agent/src/";
    const blob = (rev, file) => git("cat-file", "blob", rev + ":" + dir + file);
    const diff = (...paths) => git("diff", base, tip, "--", ...paths);
    eq(git("rev-list", "--reverse", base + ".." + tip).trim().split("\n").map(h => h.slice(0, 7)), [feature, tip]);
    const expected = [
      [68, 1746, "actions.js"], [263, 0, "core/dig.js"], [319, 0, "core/equip.js"],
      [408, 0, "core/hazards.js"], [974, 0, "core/move.js"], [6, 53, "nether-safety.js"],
    ];
    eq(git("diff", "--numstat", base, tip, "--", dir).trim().split("\n"),
      expected.map(([a, d, f]) => [a, d, dir + f].join("\t")));
    eq(git("diff", "--name-only", base, tip).trim().split("\n"), expected.map(row => dir + row[2]));
    eq(git("diff", "--numstat", feature, tip), "2\t2\tagent/src/core/move.js\n");
    eq(git("diff", "--ignore-space-at-eol", feature, tip), "");
    eq(git("diff", "--check", base, tip), "");
    const old = blob(base, "actions.js");
    eq([lines(old), lines(blob(tip, "actions.js"))], [4307, 2629]);
    eq(Array.from(old.matchAll(/^export (?:const |(?:async )?function |\{ )(\w+)/gm), m => m[1]).sort(), facade);
    const frozen = ["progression", "selftest", "insurance"].map(name => dir + name + ".js");
    for (const rev of ["875ed33", base]) eq(git("diff", rev, tip, "--", ...frozen), "");
    const ow = "stages/overworld/", ne = "stages/nether/";
    const portal = ow + "portal.js", cast = ow + "speedrun-cast.js", econ = ne + "economy-turbo.js";
    eq(diff("agent/test/", ...[portal, cast, econ, "clear-run.js", "runharness.js", "planner/goal-planner.js",
      "combat-reflex.js", ne + "equipment.js", ow + "lava-mold.js", ne + "travel.js"].map(p => dir + p)), "");
    const port = blob(tip, portal);
    for (const name of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements",
      "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"]) {
      eq(port.match(new RegExp("^(?:export )?(?:async )?function " + name + "\\(", "gm"))?.length, 1, name);
    }
    eq([base, tip].map(r => lines(blob(r, econ))), [350, 350]);
    const code = blob(tip, cast);
    eq(read(cast), code);
    assert.match(code.split("\n")[699], /^export async function coolStarterPadStep\(/);
    eq(code.match(/^import\b.*$/gm), ['import { Vec3 } from "vec3";']);
    const api = await import(new URL(cast, src));
    eq(Object.keys(api).length, 18);
    function frozenTree(obj) {
      ok(Object.isFrozen(obj));
      for (const v of Object.values(obj)) if (v && typeof v === "object") frozenTree(v);
    }
    ok(api.SPEEDRUN_MOLD_PLAN.frame.length && api.SPEEDRUN_MOLD_PLAN.phases.length);
    frozenTree(api.SPEEDRUN_MOLD_PLAN);
    const patch = git("diff", "-U0", base, tip, "--", dir).split("\n");
    const added = patch.filter(l => /^\+(?!\+)/.test(l)).map(l => l.slice(1));
    eq(added.length, expected.reduce((sum, [n]) => sum + n, 0));
    const delta = added.join("\n").replace(/[ \t]/g, "");
    for (const seed of ["25.3,42,9.64", "24,42,9", "25,10", "26,10", "26,11", "19,41,10", "23.73,44,8.63",
      "24,43,8", "23,6", "25,8", "38,9", "34,46,-4", "23,43,9", "28,35,-12", "27,47,-17", "14.31,39.95,11.59"])
      ok(!delta.includes(seed), seed);
    // Moved offsets, ranks and timeouts are not new seed coordinates.
    const removed = new Set(patch.filter(l => /^-(?!-)/.test(l)).map(l => l.slice(1).trim()));
    for (const line of added) if (!removed.has(line.trim())) {
      assert.doesNotMatch(line, /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/i);
    }
    const self = readFileSync(new URL(import.meta.url), "utf8");
    ok(lines(self) <= 550);
    assert.match(self, /\S\n$/);
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
    eq(process.listeners("warning").filter(fn => fn === onWarn).length, 1);
    await flush();
    eq(warnings, []);
  });
});
