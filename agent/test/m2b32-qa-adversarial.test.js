// #20F. Real equipment, planner and mining paths. Only the server and clock are simulated.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import minecraftData from "minecraft-data";
import { pickBestPickaxe } from "../src/clear-run.js";
import { countItem } from "../src/progression.js";
import { collectSnapshot } from "../src/planner/snapshot.js";
import { createUtilityPlanner } from "../src/planner/goal-planner.js";
import { acted } from "../src/planner/stage.js";
import { createOverworldPortalStage } from "../src/stages/overworld/portal.js";
import { createNetherExpeditionStage } from "../src/stages/nether/expedition.js";
import { computeIronAndFuelPlan, equipmentStep, equipmentDeficits, portalSupplyDeficits,
  findSafeIronOre, mineOreStep, guardedDig, ironTunnelBandStep } from "../src/stages/nether/equipment.js";

const warnings = [];
const watch = w => { if (w.name === "MaxListenersExceededWarning") warnings.push(w.message); };
const T = 1_800_000_000_000;
const iron = "iron_pickaxe", stone = "stone_pickaxe", chest = "iron_chestplate", legs = "iron_leggings";
const raw = "raw_iron", bar = "iron_ingot", ore = "iron_ore", kiln = "furnace";
const cost = { [chest]: 8, [legs]: 7, bucket: 3, shield: 1 };
const cell = (x, z = 0, dy = 0) => new Vec3(x, 44 + dy, z);
const key = p => [p.x, p.y, p.z].map(Math.floor).join(",");
const center = p => p.offset(.5, 0, .5);
const wet = /water|lava|bubble_column/;
const eq = assert.deepEqual;
function clock(t) { t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: T }); }

function scene(t, ingots = 0, input = 0, worn = null) {
  const slots = Array(46).fill(null), blocks = new Map(), actions = [], cuts = [], faults = [];
  const bot = new EventEmitter(), state = { memory: {} };
  const ctx = { state, now: T, mcData: { itemsByName: {}, blocksByName: {} } };
  for (const [id, name] of [...Object.keys(cost), kiln].entries()) ctx.mcData.itemsByName[name] = { id: id + 1 };
  const items = () => slots.slice(9, 45).filter(Boolean);
  const get = name => items().find(i => i.name === name);
  const count = name => get(name)?.count || 0;
  function put(name, n = 1, slot = get(name)?.slot ?? slots.findIndex((v, i) => !v && i >= 9)) {
    if (n < 0 || slot < 0) faults.push([name, n, slot]);
    return slots[slot] = n ? { name, slot, count: n, type: slot, durabilityUsed: 0 } : null;
  }
  const add = (name, n) => put(name, count(name) + n);
  const reserve = put(iron, 1, 35), tool = put(stone, 1, 28);
  reserve.maxDurability = 250; tool.maxDurability = 131;
  put("shield", 1, 45); put("cooked_beef", 2); put("bucket"); put("coal", 3);
  if (worn) put(worn, 1, worn === chest ? 6 : 7);
  put(bar, ingots); put(raw, input);
  const set = (p, name) => blocks.set(key(p), { name, position: p.floored() });
  const open = p => { set(p, "air"); set(p.offset(0, 1, 0), "air"); };
  open(cell(0)); set(cell(0, -1), kiln);
  const f = { bot, state, ctx, slots, put, count, set, open, actions, cuts, tool, reserve, used: 0 };
  function directGoal(goal) {
    if (goal) { actions.push({ type: "goto", goal }); ctx.gotoBudget.count++; faults.push("unexpected direct goal"); }
  }
  const entity = { position: center(cell(0)), onGround: true, height: 1.8, eyeHeight: 1.62, width: .6 };
  Object.assign(bot, { entity, entities: {}, health: 20, food: 20, oxygenLevel: 20, game: { dimension: "overworld" },
    inventory: { slots, items }, heldItem: tool, _toolLock: false,
    pathfinder: { movements: { canDig: true }, setGoal: directGoal, goto: async g => directGoal(g) },
    lookAt: async () => {}, equip: async (it, dest) => {
      if (dest === "hand") bot.heldItem = it;
      else { slots[it.slot] = null; put(it.name, 1, { torso: 6, legs: 7, "off-hand": 45 }[dest]); }
    } });
  bot.blockAt = p => {
    const name = blocks.get(key(p))?.name ?? (f.sky && p.y >= 44 ? "air" : "stone");
    return { position: p.floored(), name, boundingBox: name === "air" || wet.test(name) ? "empty" : "block",
      skyLight: f.sky ? 15 : 0 };
  };
  bot.findBlocks = ({ matching, useExtraInfo, maxDistance = 32, count = 64 }) => [...blocks.values()]
    .map(b => b.position).filter(p => p.distanceTo(entity.position) <= maxDistance && matching(bot.blockAt(p)) &&
      (typeof useExtraInfo !== "function" || useExtraInfo(bot.blockAt(p)))).slice(0, count);
  bot.findBlock = o => { const p = bot.findBlocks(o)[0]; return p ? bot.blockAt(p) : null; };
  bot.world = { raycast(from, dir, range) {
    for (let d = .02; d <= range; d += .02) {
      const hit = bot.blockAt(from.plus(dir.scaled(d)));
      if (hit.boundingBox === "block") return hit;
    }
    return null;
  } };
  function dry(p) {
    if ([0, 1].some(h => wet.test(bot.blockAt(p.offset(0, h, 0)).name))) faults.push("wet " + p);
  }
  function move(p) {
    const from = entity.position;
    for (let i = 1; i <= 32; i++) dry(from.plus(p.minus(from).scaled(i / 32)));
    entity.position = p;
  }
  f.move = move;
  function strike(b) {
    const hand = bot.heldItem;
    if (hand?.name === iron) f.used++;
    if (hand) hand.durabilityUsed++;
    if (hand?.name !== stone || wet.test(b.name) || b.name === "gravel") faults.push([b.name, hand?.name]);
    set(b.position, "air");
  }
  bot.dig = async b => {
    if (!bot._toolLock) faults.push("unguarded dig");
    strike(b); cuts.push(key(b.position));
    if (b.name === ore && !f.delay) add(raw, 1);
    f.afterCut?.(b);
  };
  ctx.executeAction = async (_, a) => {
    actions.push(a);
    const p = new Vec3(a.x, a.y, a.z), here = bot.blockAt(p).name;
    if (a.type === "goto") {
      ctx.gotoBudget.count++;
      move(Number.isInteger(p.x) && Number.isInteger(p.z) ? center(p) : p);
      if (bot.blockAt(entity.position.offset(0, -1, 0)).boundingBox !== "block") faults.push("no support");
      if (f.delay && key(p) === cuts[0] && a.range === .5) { add(raw, 1); f.delay = false; }
    } else if (a.type === "equip") await bot.equip(get(a.item), "hand");
    else if (a.type === "craft") {
      if (a.item === kiln) add("cobblestone", -8 * a.count);
      else if (cost[a.item]) add(bar, -cost[a.item]);
      else faults.push(a);
      add(a.item, a.count);
      if (f.shift) move(f.shift);
    } else if (a.type === "place" && a.item === kiln && here === "air") {
      add(kiln, -1); set(p, kiln);
    } else if (a.type === "smelt" && here === kiln && a.input === raw && a.fuel === "coal" && a.output === bar) {
      if (f.fail) return { ok: false, message: "window refused" };
      add(raw, -a.count); add(bar, a.count); add("coal", -1);
    } else if (a.type === "dig" && here === kiln) {
      strike(bot.blockAt(p)); add(kiln, 1);
    } else { faults.push(a); return { ok: false }; }
    return { ok: true };
  };
  f.by = type => actions.filter(a => a.type === type);
  f.batches = () => f.by("smelt").map(a => a.count);
  f.crafts = () => f.by("craft").map(a => a.item);
  f.snap = () => collectSnapshot(bot, state);
  f.vein = (n = 1) => {
    for (let x = -2; x <= 3; x++) for (const z of [0, -1, 1]) open(cell(x, z));
    set(cell(0, -1), kiln);
    for (let i = 0; i < n; i++) set(cell(2 + Math.floor(i / 3), [0, -1, 1][i % 3]), ore);
    return bot.blockAt(cell(2));
  };
  f.step = async (run = equipmentStep) => {
    const budget = ctx.gotoBudget = { count: 0, max: 2 }, before = f.by("goto").length;
    const lock = bot._toolLock, used = f.used, damage = reserve.durabilityUsed;
    ctx.snapshot = f.snap();
    let done = false;
    const result = run(bot, ctx);
    result.then(() => { done = true; }, () => { done = true; });
    for (let i = 0; !done && i < 500; i++) { await flush(); if (!done) t.mock.timers.tick(50); }
    assert.ok(done, "virtual deadline");
    const out = await result;
    dry(entity.position);
    eq([f.used - used, reserve.durabilityUsed - damage, bot._toolLock, faults], [0, 0, lock, []]);
    const calls = f.by("goto").length - before;
    assert.ok(budget.count <= 2 && calls <= 2, `${out?.reason}: goto=${calls}, budget=${budget.count}/2`);
    return out;
  };
  return f;
}

describe("m2b32-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
test("[QA-1] reserve eight, preserve shield, Nether and zero-deficit boundaries", async t => {
  clock(t);
  const hunt = scene(t, 7);
  hunt.vein();
  eq((await hunt.step()).reason, "mine-iron-ore");
  eq([hunt.crafts(), hunt.count(bar), hunt.count(raw)], [[], 7, 1]);
  for (const n of [1, 4, 0]) {
    const f = scene(t, 8 - n, n);
    if (n) {
      assert.ok(computeIronAndFuelPlan(f.bot).minStart > n);
      eq((await f.step()).reason, "smelt-iron");
      eq([f.batches(), f.crafts(), f.count(bar)], [[n], [], 8]);
    }
    f.vein();
    eq((await f.step()).reason, "craft-armor");
    eq([f.crafts(), f.snap().armor.points, f.count(bar), f.cuts], [[chest], 6, 0, []]);
  }
  for (const mode of ["worn", "nether", "unknown item", "missing shield"]) {
    const f = scene(t, 7, 0, mode === "worn" ? chest : null);
    if (mode === "nether") f.bot.game.dimension = "the_nether";
    if (mode === "unknown item") delete f.ctx.mcData.itemsByName[chest];
    if (mode === "missing shield") f.slots[45] = null;
    eq((await f.step()).reason, "craft-armor", mode);
    eq([f.crafts(), f.slots[7]?.name, f.count(bar)], [[legs], legs, 0], mode);
  }
  const shield = scene(t, 1);
  shield.slots[45] = null; shield.put("oak_planks", 6);
  eq((await shield.step()).reason, "craft-shield");
  eq(shield.crafts(), ["shield"]);
  const full = scene(t, 7, 8), target = full.vein();
  eq(computeIronAndFuelPlan(full.bot).ironNeed, 0);
  eq((await full.step((b, c) => mineOreStep(b, c, target, "iron-ore"))).reason, "iron-deficit-covered");
  eq((await full.step()).reason, "smelt-iron");
  eq([full.batches(), full.cuts], [[8], []]);
  // No vein in sight. Count the nested descent actions, even on dry stone.
  const search = scene(t, 7);
  const descent = await search.step().then(r => r.reason, err => ({ failure: err.message }));
  eq([search.count(bar), search.crafts()], [7, []]);
  assert.ok(search.by("goto").length > 0);

  // Distinguish a known item with no recipe from an unaffordable recipe.
  const f = scene(t, 7, 1), data = minecraftData("1.21.1");
  const recipes = { ...data.recipes }, id = name => data.itemsByName[name].id;
  delete recipes[id(chest)];
  f.ctx.mcData = { itemsByName: data.itemsByName, recipes };
  f.set(cell(-1), "crafting_table");
  f.bot.recipesAll = (type, meta, table) => table ? recipes[type] || [] : [];
  eq(f.bot.recipesAll(id(chest), null, true), []);
  assert.ok(f.bot.recipesAll(id(legs), null, true).length);
  const noRecipe = (await f.step()).reason;
  eq({ descent, noRecipe, crafts: f.crafts(), batches: f.batches() },
    { descent: "descend-iron-band", noRecipe: "craft-armor", crafts: [legs], batches: [] });
});

function fill(f) {
  for (let i = 9; i < 45; i++) if (!f.slots[i]) f.put("granite", 64, i);
  f.bot.tossStack = async it => { f.slots[it.slot] = null; };
}

function bank(t, n) {
  const f = scene(t, 1, n, chest);
  f.slots[28] = f.slots[35] = f.bot.heldItem = null;
  return f;
}

test("[QA-2] fullTripGather, 3→0→3, 5/6 limits and success-only cleanup", async t => {
  clock(t);
  for (const blocked of [false, true]) {
    const f = scene(t, 1, 13);
    f.vein(2);
    assert.ok(findSafeIronOre(f.bot, 32, f.state));
    if (blocked) f.state._oreRouteBan = { x: 2, y: 44, z: 0, radius: 8, until: T + 90000 };
    eq((await f.step()).reason, blocked ? "smelt-iron" : "mine-iron-ore");
    eq([f.count(raw), f.cuts.length, f.batches()], blocked ? [5, 0, [8]] : [14, 1, []]);
  }
  const empty = bank(t, 3);
  await empty.step();
  eq(empty.state._ironBankWait.beats, 1);
  empty.put(raw, 0); empty.ctx.now += 45000;
  await empty.step();
  assert.ok(!("_ironBankWait" in empty.state));
  empty.put(raw, 3);
  await empty.step();
  eq([empty.state._ironBankWait.beats, empty.state._ironBankWait.since, empty.batches()], [1, T + 45000, []]);
  for (const timed of [false, true]) {
    const f = bank(t, 5);
    for (let i = 1; i <= (timed ? 2 : 7); i++) {
      if (timed && i === 2) f.ctx.now += 44999;
      eq((await f.step()).reason, "iron-pick-missing");
      eq([f.state._ironBankWait, f.batches()], [{ raw: 5, start: 6, since: T, beats: i }, []]);
    }
    if (timed) f.ctx.now++;
    eq((await f.step()).reason, "smelt-iron");
    eq([f.batches(), "_ironBankWait" in f.state], [[5], false]);
  }
  const placed = bank(t, 5);
  placed.set(cell(0, -1), "air"); placed.put(kiln);
  placed.state._ironBankWait = { raw: 5, start: 6, beats: 7, since: T };
  for (const [beats, reason] of [[8, "craft-furnace"], [9, "iron-smelt-failed"]]) {
    placed.fail = true;
    eq((await placed.step()).reason, reason);
    eq(placed.state._ironBankWait, { raw: 5, start: 6, beats, since: T });
  }
  placed.fail = false;
  placed.slots[28] = placed.bot.heldItem = placed.tool;
  eq((await placed.step()).reason, "smelt-iron");
  eq([placed.count(kiln), placed.count(raw), placed.count(bar)], [1, 0, 6]);
  assert.ok(!("_ironBankWait" in placed.state) && !("_plannerTemporaryFurnace" in placed.state));
  for (const n of [0, 6]) {
    const f = bank(t, n);
    delete f.ctx.state;
    eq((await f.step()).reason, n ? "smelt-iron" : "iron-pick-missing");
  }
  // Recover the same amount during the empty beat itself. The new ore must
  // not inherit the 45 seconds that elapsed before this vein became visible.
  const observed = [];
  for (const [worn, start] of [[chest, 6], [null, 7]]) {
    const f = scene(t, 1, 3, worn);
    fill(f);
    eq((await f.step()).reason, "drop-junk");
    eq(f.state._ironBankWait, { raw: 3, start, since: T, beats: 1 });
    f.put(raw, 0); f.ctx.now += 45000; t.mock.timers.tick(45000);
    f.vein(3);
    eq((await f.step()).reason, "mine-iron-ore");
    eq([f.ctx.snapshot.inventory.exact[raw] || 0, f.count(raw), f.cuts.length], [0, 3, 3]);
    const stale = f.state._ironBankWait;
    await f.step();
    observed.push([stale, f.batches(), f.state._ironBankWait]);
  }
  eq(observed, [6, 7].map(start => [undefined, [], { raw: 3, start, since: T + 45000, beats: 1 }]));
});

test("[QA-3] core, 20 beats / 210s, TTL, bucket, 40/96 and portal cooldown", async t => {
  clock(t);
  for (const [worn, n] of [[chest, 7], [chest, 3], [legs, 8]]) {
    const f = scene(t, n, 0, worn);
    f.put("bucket", 0);
    eq((await f.step()).reason, "supply-bucket");
    eq([f.crafts(), f.count(bar), f.count("bucket")], [["bucket"], n - 3, 1]);
  }
  const lacksArmor = f => [equipmentDeficits(f.snap(), f), portalSupplyDeficits(f.bot, f.snap(), f)]
    .map(r => r.missing.includes("armor"));
  for (const missing of [legs, "shield", "bucket", iron, "food"]) {
    const f = scene(t, 0, 8, missing === legs ? legs : chest);
    if (missing === "shield") f.slots[45] = null;
    if (missing === "bucket" || missing === iron) f.put(missing, 0);
    if (missing === "food") f.put("cooked_beef", 1);
    eq(f.snap().armor.points, missing === legs ? 5 : 6);
    f.state._armorBailoutTiming = { beats: 19, since: T - 210000 };
    assert.notEqual((await f.step()).reason, "armor-soft-bailout");
    eq(f.state.memory.armorSoftBypass, undefined);
    f.state.memory.armorSoftBypass = { until: T + 1800000 };
    eq(lacksArmor(f), [true, true], missing);
  }
  for (const timed of [true, false]) {
    const f = scene(t, 0, 7, chest);
    f.fail = true;
    for (let i = 1; i <= (timed ? 2 : 19); i++) {
      if (timed && i === 2) f.ctx.now += 209999;
      eq((await f.step()).reason, "iron-smelt-failed");
      eq(f.state._armorBailoutTiming.beats, i);
    }
    if (timed) f.ctx.now++;
    eq((await f.step()).reason, "armor-soft-bailout");
    eq(f.state.memory.armorSoftBypass.until, Date.now() + 1800000);
    t.mock.timers.tick(1799999);
    eq(lacksArmor(f), [false, false]);
    t.mock.timers.tick(1);
    eq(lacksArmor(f), [true, true]);
  }
  for (const live of [true, false]) {
    const f = scene(t, 0, 0, chest), { bot, state, ctx } = f;
    state.memory.armorSoftBypass = { until: Date.now() + 1800000 };
    for (const name of ["water_bucket", "flint_and_steel", "crafting_table"]) f.put(name);
    f.put("oak_log", 2); f.put("stick", 4); f.put("cobblestone", 64);
    for (const [sky, floor] of [[false, 96], [true, 40]]) for (const uses of [floor - 1, floor]) {
      f.sky = sky; f.tool.durabilityUsed = 131 - uses;
      const s = portalSupplyDeficits(bot, f.snap(), { state });
      eq([s.stonePickEntryUses, s.ready], [floor, uses === floor]);
    }
    const exp = { ...createNetherExpeditionStage(), canRun: () => true,
      estimate: () => ({ deficit: 1, cost: 20, utility: .05, goal: "armor_shield_food" }) };
    const portal = { ...createOverworldPortalStage(), step: async () => acted("portal", { reason: "entered" }) };
    const planner = createUtilityPlanner({ modules: live ? [exp, portal] : [exp], detectPhase: () => "diamond",
      now: Date.now, progressionStep: async () => assert.fail("legacy fallback") });
    planner.attach({ bot, state, mcData: ctx.mcData, generation: 1 });
    planner.lastModuleId = exp.id;
    try {
      eq((await f.step(() => planner.step())).reason, "enter-nether-next");
      eq(planner._routeCooldowns.size, live ? 0 : 1);
      if (!live) eq(planner._routeCooldowns.get(exp.id + ":enter-nether-next"), Date.now() + 5000);
      t.mock.timers.tick(1000);
      const next = await f.step(() => planner.step());
      if (live) eq([next.reason, planner.lastModuleId, planner._routeFailures.size], ["entered", portal.id, 0]);
      else eq(next.status, "yielded");
    } finally { planner.fireTracker.detach(); }
  }
});

test("[QA-4] turbo, junk, pick swaps at 1/6 and 0/6, tool loss and dry escape", async t => {
  clock(t);
  const base = cell(0, -1), a = cell(1, -1), b = cell(2, -1);
  for (const [mode, parts, placed, crafted] of [
    ["three", [4, 4, 4], [a, b], 2], ["shift", [6, 6], [b], 2],
    ["head", [6, 6], [b], 1], ["tight", [8], [], 0], ["failed", [4, 4, 4], [a, b], 2],
    ["stateless", [4, 4, 4], [a, b], 2], ["shift-single", [8], [], 1],
  ]) {
    const f = scene(t, 0, 12);
    f.put("cobblestone", 32);
    const prev = f.state._ironBankWait = { raw: 3, start: 7, beats: 4, since: T };
    if (mode === "stateless") delete f.ctx.state;
    f.fail = mode === "failed";
    f.open(a);
    if (mode !== "shift-single") f.open(b);
    // When starting in the niche, seal the default spawn so it cannot
    // accidentally provide an extra, perfectly legal furnace site.
    if (mode === "head" || mode === "tight") f.set(cell(0), "stone");
    if (mode.startsWith("shift")) f.shift = center(a);
    if (mode === "head") f.bot.entity.position = center(a).offset(0, -1.79, 0);
    if (mode === "tight") {
      f.bot.entity.position = center(a);
      f.set(b.offset(0, 0, 1), "water"); f.set(b.offset(0, 0, -1), "lava");
    }
    eq((await f.step()).reason, f.fail ? "iron-smelt-failed" : "smelt-iron", mode);
    eq(f.batches(), parts, mode);
    if (f.shift) eq(f.bot.entity.position, f.shift);
    eq(f.by("craft").map(c => [c.item, c.count]), crafted ? [[kiln, crafted]] : []);
    eq(f.by("smelt").map(key), [base, ...placed].map(key), mode);
    for (const op of ["place", "dig"]) eq(f.by(op).map(key), placed.map(key), mode);
    eq([f.count(kiln), f.count("cobblestone"), f.bot.blockAt(base).name], [crafted, 32 - 8 * crafted, kiln]);
    const total = f.fail ? 0 : parts.reduce((s, n) => s + n);
    eq([f.count(raw), f.count(bar), f.count("coal")], [12 - total, total, f.fail ? 3 : 3 - parts.length]);
    if (f.fail) eq(f.state._ironBankWait, prev);
    else if (f.ctx.state) assert.ok(!("_ironBankWait" in f.state));
  }
  const source = readFileSync(new URL("../src/clear-run.js", import.meta.url), "utf8");
  const snapshot = new Function("countItem", source.match(/function inventorySnapshot\(bot\) \{[\s\S]*?\n\}/)[0] +
    "\nreturn inventorySnapshot;")(countItem);
  for (const swap of [true, false]) {
    const f = scene(t, 7);
    if (swap) {
      f.slots[28] = f.reserve; f.reserve.slot = 28;
      f.slots[35] = f.tool; f.tool.slot = 35;
    }
    fill(f); f.vein();
    eq((await f.step()).reason, "drop-junk");
    eq([f.count("granite"), f.cuts, f.count(iron), f.count(stone)], [0, [], 1, 1]);
    eq([pickBestPickaxe(f.bot), snapshot(f.bot).bestPick], [iron, iron]);
  }
  for (const n of [1, 0]) {
    const f = scene(t), target = f.vein(6), { bot, state } = f;
    bot._toolLock = n === 0;
    f.delay = n === 1; // Unnamed drop. Only walking the cut cell can bank it.
    if (!n) state._oreRouteFail = { x: 2, y: 44, z: 0, n: 2, at: Date.now() };
    bot.digTime = () => {
      if (bot._toolLock && f.cuts.length === n) {
        delete bot.digTime;
        bot.heldItem = { name: "dirt" };
        // Drift into the 3.6..4.2 m band where a second approach could run.
        if (n) f.move(cell(-1).offset(0, 0, .5));
      }
      return 750;
    };
    const r = await f.step((b, c) => mineOreStep(b, c, target, "iron-ore"));
    eq([bot.heldItem.name, f.cuts.length, f.count(raw)], ["dirt", n, n]);
    if (n) {
      assert.match(r.message, /vein=1\/6 raw_iron_pickups=1\/1/);
      eq(f.by("goto").map(g => [key(g), g.range]), [[key(cell(2)), .5]]);
      eq([state._oreFailBan ?? {}, state.memory.unreachableIronOres ?? {}], [{}, {}]);
      assert.ok(!state._oreRouteBan && !state._oreRouteFail && findSafeIronOre(bot, 32, state));
      assert.match((await f.step()).message, /vein=5\/5 raw_iron_pickups=5\/5/);
      eq([f.count(raw), f.by("equip").map(a => a.item)], [6, [stone]]);
    } else {
      eq(r.reason, "iron-ore-unreachable");
      assert.match(r.message, /held dirt/);
      eq(state._oreFailBan[key(cell(2))], Date.now() + 170000);
      eq(Object.values(state.memory.unreachableIronOres), Array(6).fill(Date.now() + 300000));
      eq([state._oreRouteBan.radius, state._oreRouteBan.until], [8, Date.now() + 90000]);
      eq(findSafeIronOre(bot, 32, state), null);
    }
  }
  for (const peel of [true, false]) {
    const f = scene(t);
    f.afterCut = () => { f.slots[28] = f.bot.heldItem = null; };
    if (peel) {
      f.set(cell(2, 0, 1), ore);
      eq((await f.step((b, c) => guardedDig(b, c, cell(2, 0, 1), { stoneOnly: true }))).ok, false);
    } else {
      f.vein(6);
      eq((await f.step()).reason, "stone-pick-missing");
    }
    eq([f.cuts, f.by("equip")], [[key(peel ? cell(1, 0, 1) : cell(2))], []]);
  }
  const dry = scene(t);
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) dry.open(cell(x, z));
  dry.set(cell(1), "lava"); dry.set(cell(0, 1), "water"); dry.set(cell(0, 0, 2), "gravel");
  dry.state.memory.ironTunnel = { _aquiferEscalate: { center: cell(-2, 0, -1), radius: 16,
    x: -2, y: 43, z: 0, escalatedAt: T - 1000, until: T + 299000, escapeY: 48, oldCells: { "1,44,0": 1 } } };
  eq((await dry.step(ironTunnelBandStep)).reason, "aquifer-escape");
  eq([key(dry.bot.entity.position), dry.cuts], [key(cell(-1)), []]);
});

test("[QA-5] pinned author patch, frozen paths, coordinates, EOF and listeners", async () => {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const src = "agent/src/", turbo = src + "stages/nether/economy-turbo.js";
  const diff = (flags, ...paths) => git("diff", ...flags, "38edc8e", "6ca9963", "--", ...paths);
  const rows = diff(["--numstat"], src).trim().split("\n").map(row => row.split("\t"));
  eq(rows, [["10", "1", src + "stages/nether/equipment.js"]]);
  const net = Number(rows[0][0]) - Number(rows[0][1]);
  assert.ok(net === 9 && net <= 18);
  eq(diff([], turbo, "agent/test/"), "");
  const lines = s => s.split("\n").length - 1;
  eq(lines(git("show", "6ca9963:" + turbo)), 350);
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const rev of ["875ed33", "38edc8e"]) eq(git("diff", rev, "6ca9963", "--", ...frozen), "");
  const added = diff(["-U0"], src).split("\n").filter(l => /^\+(?!\+\+)/.test(l));
  eq(added.length, 10);
  eq(added.filter(l => /\b[xyz]\s*[:=]\s*[+-]?(?:\d|\.\d)|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/.test(l)), []);
  eq(diff(["--check"], src), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 500 && /\S\n$/.test(self));
  assert.doesNotMatch(self, /[ \t]+$|\bsetTimeout\s*\(/m);
  await flush();
  eq(warnings, []);
}); });
