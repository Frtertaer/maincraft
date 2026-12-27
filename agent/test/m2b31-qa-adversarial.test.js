// #20E. Exercise the private placement filters through the public smelter.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";
import { smeltIronTurbo } from "../src/stages/nether/economy-turbo.js";
import { equipmentStep } from "../src/stages/nether/equipment.js";
import { collectSnapshot } from "../src/planner/snapshot.js";
import { countItem } from "../src/progression.js";
import * as clear from "../src/clear-run.js";

const warnings = [];
function watch(w) {
  if (w.name === "MaxListenersExceededWarning") warnings.push(w.message);
}

const base = new Vec3(209, 13, 84), target = base.offset(0, 0, 1);
const spare = base.offset(2, 0, 0), west = target.offset(-1, 0, 0);
const key = p => [p.x, p.y, p.z].join(",");
const center = p => p.offset(0.5, 0, 0.5);
const planks = "birch_planks";

function site({ cells = [target, spare], raw = 8, move, reserve = false } = {}) {
  const blocks = new Map(), actions = [], faults = [];
  const set = (p, name) => blocks.set(key(p), name);
  const open = (p, name = "air") => {
    set(p, name);
    set(p.offset(0, 1, 0), "air");
  };
  // Solid walls and ceiling exclude accidental candidates at dy = +/-1.
  set(base, "furnace");
  open(base.offset(0, 1, 0));
  if (move && !cells.includes(west)) {
    // Let the player straddle the western edge without clipping a wall.
    // A two-block drop leaves no support at any eligible height.
    open(west);
    open(west.offset(0, -2, 0));
  }
  for (const cell of cells) open(cell);
  const slots = Array(46).fill(null), stock = {};
  function stack(slot, name, count) {
    slots[slot] = stock[name] = { slot, name, count, type: slot, metadata: 0 };
  }
  if (raw === 8) stack(7, "iron_leggings", 1);
  stack(45, "shield", 1);
  stack(9, "cobblestone", 32);
  stack(10, "raw_iron", raw);
  stack(11, planks, Math.ceil(raw / 1.5));
  stack(12, "furnace", 0);
  stack(13, "iron_ingot", 0);
  stack(14, "cooked_beef", 2);
  if (reserve) stack(15, "oak_log", 1); // equipmentStep protects four plank equivalents
  const bot = {
    entity: { position: center(base).offset(0, 1, 0), height: 1.8, width: 0.6 },
    game: { dimension: "minecraft:overworld" }, health: 20, food: 20,
    inventory: { slots, items: () => slots.slice(9, 45).filter(it => it?.count > 0) },
    blockAt(p) {
      const position = p.floored(), name = blocks.get(key(position)) ?? "stone";
      return { position, name, boundingBox: /^(air|water|lava)$/.test(name) ? "empty" : "block" };
    },
    findBlock({ matching }) {
      const f = bot.blockAt(base);
      return matching(f) ? f : null;
    },
  };
  const byType = type => actions.filter(a => a.type === type);
  // runAction catches exceptions. Retain every attempted action and any
  // simulator fault outside its catch, including rejected placements.
  const executeAction = async (_, a) => {
    actions.push({ ...a });
    const here = a.x == null ? null : bot.blockAt(new Vec3(a.x, a.y, a.z)).name;
    if (a.type === "craft" && a.item === "furnace") {
      stock.cobblestone.count -= 8 * a.count;
      stock.furnace.count += a.count;
      await Promise.resolve();
      if (move) bot.entity.position = move.clone();
    } else if (a.type === "place" && a.item === "furnace" && here === "air") {
      stock.furnace.count--;
      set(a, "furnace");
    } else if (a.type === "smelt" && here === "furnace" && a.fuel === planks &&
               a.input === "raw_iron" && a.output === "iron_ingot") {
      stock.raw_iron.count -= a.count;
      stock[planks].count -= Math.ceil(a.count / 1.5);
      stock.iron_ingot.count += a.count;
    } else if (a.type === "dig" && here === "furnace") {
      stock.furnace.count++;
      set(a, "air");
    } else {
      faults.push({ action: a, here });
      return { ok: false };
    }
    return { ok: true };
  };
  const ctx = { state: {}, executeAction };
  const turbo = () => smeltIronTurbo(bot, ctx, {
    baseFurnace: base, rawCount: raw, fuel: { name: planks, cap: 1.5, count: stock[planks].count },
    craftFurnace: count => executeAction(bot, { type: "craft", item: "furnace", count }),
  });
  async function step() {
    ctx.snapshot = collectSnapshot(bot, ctx.state);
    const result = await equipmentStep(bot, ctx);
    assert.deepEqual([result.status, result.reason], ["acted", "smelt-iron"], JSON.stringify(result));
  }
  function verify(places, parts, crafts) {
    assert.deepEqual(byType("place").map(key), places.map(key), "all place attempts");
    assert.deepEqual(byType("craft").map(a => a.count), crafts);
    assert.deepEqual(byType("dig").map(key), places.map(key));
    assert.deepEqual(byType("smelt").map(a => [key(a), a.count]),
      parts.map((n, i) => [key([base, ...places][i]), n]));
    assert.deepEqual(faults, []);
    assert.equal(bot.blockAt(base).name, "furnace");
    assert.equal(stock.furnace.count, crafts[0] ?? 0);
    assert.equal(stock.cobblestone.count, 32 - 8 * stock.furnace.count);
    assert.equal(stock.raw_iron.count + stock.iron_ingot.count, raw);
    if (reserve) assert.equal(stock.oak_log.count, 1);
  }
  return { bot, stock, open, byType, turbo, step, verify };
}

describe("m2b31-qa", () => { before(() => process.on("warning", watch)); after(() => process.off("warning", watch));
test("[QA-1] #20E body, head, grazing faces, clear floor and absent position", async () => {
  // Offsets from the minimum corner of the first dry cell. The next one
  // is on ring two, outside every tested hitbox.
  const cases = [
    ["feet", 0.5, 0, 0.5, spare], ["head", 0.5, -1, 0.5, spare],
    ["head tangent", 0.5, -1.8, 0.5, target],
    ["head tip", 0.5, -1.79, 0.5, spare], ["above head", 0.5, -1.81, 0.5, target],
    ["floor", 0.5, 1, 0.5, target], ["heel", 0.5, 0.99, 0.5, spare],
    ["corner", -0.29, 0, 1.29, spare], ["outside corner", -0.31, 0, 1.29, target],
  ];
  for (const edge of [-0.29, 1.29, -0.30, 1.30, -0.31, 1.31]) {
    const expected = edge === -0.29 || edge === 1.29 ? spare : target;
    cases.push(["X", edge, 0, 0.5, expected], ["Z", 0.5, 0, edge, expected]);
  }
  cases.push(["no position", 0, 0, 0, target], ["no entity", 0, 0, 0, target]);
  for (const [label, dx, dy, dz, expected] of cases) {
    const f = site();
    f.bot.entity.position = target.offset(dx, dy, dz);
    if (label === "no position") delete f.bot.entity.position;
    if (label === "no entity") delete f.bot.entity;
    const r = await f.turbo();
    const why = [label, dx, dy, dz, r.message].join(" ");
    assert.deepEqual(f.byType("place").map(key), [key(expected)], why);
    assert.deepEqual([r.handled, r.ok, r.parts, r.fuelUsed], [true, true, [4, 4], 6], why);
    f.verify([expected], [4, 4], [1]);
  }
});

test("[QA-2] craft moves the player onto spots[0], retry spots[1] or finish on the base", async () => {
  const edge = target.offset(-0.25, 0, 0.5);
  // With 8 ore the planner requests just one candidate. Test actual
  // single-furnace processing, not just the turbo handled flag.
  for (const move of [edge, center(target)]) {
    const f = site({ cells: [target], move, reserve: true });
    await f.step();
    assert.deepEqual(f.bot.entity.position, move);
    f.verify([], [8], [1]);
    assert.deepEqual([f.stock.iron_ingot.count, f.stock[planks].count], [8, 0]);
  }
  // At 12 ore, two candidates are selected before crafting. A break in
  // place of continue loses the second, still usable, furnace.
  const retry = site({ raw: 12, move: edge });
  const r = await retry.turbo();
  retry.verify([spare], [6, 6], [2]);
  assert.deepEqual([r.handled, r.ok, r.total, r.fuelUsed, r.reclaimed], [true, true, 12, 8, true]);
  assert.equal(retry.stock.iron_ingot.count, 12);

  // The same move straddles both selected cells. Eight is the single
  // batch limit, the remaining four must stay in the inventory.
  const both = site({ cells: [target, west], raw: 12, move: edge, reserve: true });
  await both.step();
  both.verify([], [8], [2]);
  assert.deepEqual([both.stock.iron_ingot.count, both.stock.raw_iron.count], [8, 4]);
});

test("[QA-3] blocked cave uses one furnace, two dry windows load 4+4 before either pays out", async t => {
  const tight = site({ cells: [target], reserve: true });
  tight.bot.entity.position = center(target);
  tight.open(base.offset(-1, 0, 0), "water");
  tight.open(base.offset(0, 0, -1), "lava");
  tight.open(base.offset(-2, 0, 0)); // air with water on just one side
  tight.open(base.offset(0, 0, -2)); // air with lava on just one side
  assert.deepEqual(await tight.turbo(), { handled: false, message: "tight site fallback" });
  await tight.step();
  tight.verify([], [8], []);
  assert.deepEqual([tight.stock.iron_ingot.count, tight.stock[planks].count], [8, 0]);

  const f = site();
  f.bot.entity.position = center(target);
  const { bot, stock } = f;
  assert.deepEqual([stock.raw_iron.count, stock[planks].count], [8, 6]);
  // Drive smeltViaRealFurnaces with a virtual clock. Output cannot appear
  // until the window has received both a full batch and sufficient fuel.
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const loads = new Map(), events = [], windows = new Set();
  bot.openFurnace = async block => {
    assert.equal(block.name, "furnace");
    const id = key(block.position);
    if (!loads.has(id)) loads.set(id, { fuel: 0, input: 0 });
    const load = loads.get(id);
    const win = {
      async putFuel(type, meta, n) {
        assert.equal(type, stock[planks].type);
        stock[planks].count -= n;
        load.fuel += n;
      },
      async putInput(type, meta, n) {
        assert.equal(type, stock.raw_iron.type);
        stock.raw_iron.count -= n;
        load.input += n;
        load.ready = Date.now() + n * 10000;
        events.push(["load", id, n, load.fuel]);
      },
      outputItem() {
        if (load.input && Date.now() >= load.ready && load.input <= load.fuel * 1.5)
          return { name: "iron_ingot", count: load.input };
        return null;
      },
      async takeOutput() {
        const out = this.outputItem();
        stock.iron_ingot.count += out.count;
        load.input = 0;
        events.push(["take", id, out.count]);
        return out;
      },
    };
    windows.add(win);
    return win;
  };
  bot.closeWindow = win => windows.delete(win);
  let done = false;
  const pending = f.turbo().finally(() => { done = true; });
  for (let tick = 0; tick < 80 && !done; tick++) {
    await flush();
    t.mock.timers.tick(800);
  }
  assert.ok(done, "parallel smelting stalled past the virtual deadline");
  const r = await pending;
  assert.deepEqual([r.handled, r.ok, r.parts, r.total, r.fuelUsed], [true, true, [4, 4], 8, 6]);
  assert.deepEqual(r.furnaces.map(key), [key(base), key(spare)]);
  assert.deepEqual(events, [
    ["load", key(base), 4, 3], ["load", key(spare), 4, 3],
    ["take", key(base), 4], ["take", key(spare), 4],
  ]);
  assert.deepEqual([stock.raw_iron.count, stock[planks].count, stock.iron_ingot.count, windows.size], [0, 0, 8, 0]);
  f.verify([spare], [], [1]);
});

function snapshots(source) {
  // Reuse iter202's extraction code, local countItem202 and Function
  // constructor verbatim. Omit its catch so a missing binding surfaces.
  const frozen = readFileSync(new URL("../src/selftest.js", import.meta.url), "utf8");
  const start = frozen.indexOf("const m202 = /function inventorySnapshot");
  const end = frozen.indexOf("let snap202 = null;", start);
  const build = frozen.indexOf("const fn202 = new Function(", end);
  const stop = frozen.indexOf("snap202 = fn202(", build);
  assert.ok(start >= 0 && start < end && end < build && build < stop);
  const extract = new Function("crSrc202", frozen.slice(start, end) + frozen.slice(build, stop) +
    "\nreturn { slice202, fn202 };");
  const { slice202, fn202 } = extract(source);
  assert.match(slice202, /^function inventorySnapshot\s*\(/);
  const snapshot = new Function("countItem", slice202 + "\nreturn inventorySnapshot;")(countItem);
  return [snapshot, fn202];
}

test("[QA-4] slot 28/35, six tiers, isolated iter202 slice and import-safe m2b30 exports", () => {
  const source = readFileSync(new URL("../src/clear-run.js", import.meta.url), "utf8");
  const [snapshot, isolated] = snapshots(source);
  const tiers = ["netherite", "diamond", "iron", "stone", "golden", "wooden"].map(t => t + "_pickaxe");
  function check(names, expected) {
    const slots = Array(46).fill(null);
    names.forEach((name, i) => {
      const slot = [28, 35, 36, 37, 40, 44][i];
      slots[slot] = Object.freeze({ slot, name, count: 1 });
    });
    const items = Object.freeze(slots.filter(Boolean));
    const bot = { inventory: { slots: Object.freeze(slots), items: () => items } };
    assert.deepEqual([clear.pickBestPickaxe(bot), snapshot(bot).bestPick, isolated(bot).bestPick],
      [expected, expected, expected], names.join(","));
  }
  check(["stone_pickaxe", "iron_pickaxe"], "iron_pickaxe");
  check(["iron_pickaxe", "stone_pickaxe"], "iron_pickaxe");
  check(["iron_sword", "stone", "wooden_axe"], null);
  check([], null);
  // Every nonempty ordered subset, with an independent numeric maximum.
  function visit(names, remaining, best) {
    for (const rank of remaining) {
      const next = [...names, tiers[rank]], top = Math.min(best, rank);
      check(next, tiers[top]);
      visit(next, remaining.filter(i => i !== rank), top);
    }
  }
  visit([], [...tiers.keys()], Infinity);
  const food = [{ name: "bread", count: 3 }, { name: "cooked_beef", count: 2 },
    { name: "rotten_flesh", count: 4 }, { name: "iron_pickaxe", count: 1 }, { name: "stone", count: 9 }];
  const snap = isolated({ inventory: { items: () => food }, entity: { position: center(target) } });
  assert.deepEqual([snap.food_items, snap.iron_ingot, snap.bestPick], [9, 0, "iron_pickaxe"]);

  assert.match(source, /const isMainModule = Boolean\(process\.argv\[1\]\) && path\.resolve\(process\.argv\[1\]\) === fileURLToPath\(import\.meta\.url\);\s*if \(isMainModule\) \{\s*main\(\)\.catch/);
  for (const name of ["shouldBlockShelterInWater", "createLavaReflex", "isOverworldLavaContact",
    "lavaBodyDry", "lavaColumnTop", "lavaCorridorFree", "pickLavaShore", "lavaWaterAim"])
    assert.equal(typeof clear[name], "function", name);
  const bot = new EventEmitter();
  bot.entity = { position: center(target) };
  bot.blockAt = p => ({ name: p.y === target.y + 1 ? "water" : "air" });
  assert.equal(clear.shouldBlockShelterInWater(bot), true);
  bot.blockAt = () => ({ name: "air" });
  assert.equal(clear.shouldBlockShelterInWater(bot), false);
  const reflex = clear.createLavaReflex({ bot });
  reflex.attach().attach();
  assert.equal(bot.listenerCount("physicsTick"), 1);
  bot.emit("physicsTick");
  assert.equal(reflex.isActive(), false);
  bot.emit("end");
  assert.deepEqual(bot.eventNames(), []);
});

test("[QA-5] immutable b8710b3..b7ec046 budgets, frozen files, coordinates and hygiene", async () => {
  const git = (...args) => execFileSync("git", args, { cwd: new URL("../../", import.meta.url), encoding: "utf8" });
  const parent = "b8710b3", author = "b7ec046", src = "agent/src/";
  const diff = (flags, ...paths) => git("diff", ...flags, parent, author, "--", ...paths);
  const turbo = src + "stages/nether/economy-turbo.js";
  const rows = diff(["--numstat"], src).trim().split("\n").map(row => row.split("\t"));
  assert.deepEqual(rows, [["6", "1", src + "clear-run.js"], ["4", "3", turbo]]);
  const [runnerNet, turboNet] = rows.map(([plus, minus]) => Number(plus) - Number(minus));
  assert.ok(runnerNet <= 8 && turboNet <= 1 && runnerNet + turboNet <= 9);
  assert.equal(runnerNet + turboNet, 6);
  const lines = s => s.split("\n").length - 1;
  assert.ok(lines(git("show", author + ":" + turbo)) <= 350);
  assert.equal(diff([], "agent/test/"), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const from of ["875ed33", parent]) assert.equal(git("diff", from, author, "--", ...frozen), "");
  const added = diff(["-U0"], src).split("\n").filter(line => /^\+(?!\+\+)/.test(line));
  assert.equal(added.length, 10);
  const coords = /\b[xyz]\s*[:=]\s*[-+]?(?:\d|\.\d)|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/;
  assert.deepEqual(added.filter(line => coords.test(line)), []);
  assert.equal(diff(["--check"], src), "");
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 450 && /\S\n$/.test(self));
  assert.doesNotMatch(self, /[ \t]+$|\bsetTimeout\s*\(/m);
  await flush();
  assert.deepEqual(warnings, []);
}); });
